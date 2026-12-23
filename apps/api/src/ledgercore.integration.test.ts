import { isolatedTestDatabaseUrl } from "./testDatabase.js";
import { streamLedgerCsv } from "./routes/exports.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  ConflictError,
  ValidationError,
  allocatePayment,
  createAccount,
  getTrialBalance,
  importCsv,
  previewReconciliation,
  listAuditEvents,
  listAccounts,
  listInvoicesCursor,
  listJournalsCursor,
  listProposals,
  listSettlements,
  postJournal,
  reviewProposal,
  rollbackImportBatch,
  runReconciliation,
  setAccountingPeriodStatus,
  unallocatePayment,
  verifyIntegrity,
} from "@rupeetrace/application";
import {
  IdempotencyConflictError,
  canonicalRequestHash,
  claimIdempotency,
  completeIdempotency,
  createPgPool,
  withTransaction,
} from "@rupeetrace/database";
import { afterAll, describe, expect, it } from "vitest";

const DATABASE_URL =
  isolatedTestDatabaseUrl();

const pool = createPgPool(DATABASE_URL, 8);
const runId = randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.end();
});

describe("LedgerCore PostgreSQL invariants, RLS & concurrency", () => {
  it("invalidates stale reviews after new evidence and restores pending bookings on rerun", async () => {
    const ctx = { tenant: `refresh-${runId}`, actor: "reviewer" };
    const addRow = (row: string) => withTransaction(pool, ctx, {write:true}, c =>
      importCsv(c, {csv: "kind,id,reference,date,amount_paise,fee_paise\n" + row,
        filename:"changes.csv", autoReconcile:false}));
    const run = () => withTransaction(pool, ctx, {write:true}, c=>runReconciliation(c));
    const pending = () => withTransaction(pool, ctx, {write:false}, c=>listProposals(c,"pending"));
    await addRow("invoice,INV-A,ORDER-A,2026-12-01,1200,0");
    await run();
    const [old] = await pending();
    expect(old).toBeDefined();
    await addRow("payment,PAY-A,ORDER-A,2026-12-01,1200,0");
    expect(await pending()).toHaveLength(0);
    await expect(withTransaction(pool, ctx, {write:true}, c =>
      reviewProposal(c, old!.key, "approved", old!.evidence))).rejects.toThrow(ConflictError);
    await Promise.all([run(), run()]);
    expect(await pending()).toHaveLength(2);
  });

  it("enforces immutability, sealed journals, and balanced postings under rupeetrace_workspace", async () => {
    const tenant = `tamper-${runId}`;
    const ctx = { tenant, actor: "qa-tester" };

    const journalId = await withTransaction(pool, ctx, { write: true }, (c) =>
      postJournal(c, {
        source: `test-init-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "test",
        legs: [
          { account: "Receivables", amountPaise: "50000" },
          { account: "Revenue", amountPaise: "-50000" },
        ],
      }),
    );

    // 1. Direct UPDATE on journals must fail
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        c.query("UPDATE journals SET source = 'tampered' WHERE id = $1", [journalId]),
      ),
    ).rejects.toThrow();

    // 2. Direct DELETE on postings must fail
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        c.query("DELETE FROM postings WHERE journal_id = $1", [journalId]),
      ),
    ).rejects.toThrow();

    // 3. Appending legs to finalized journal in a new transaction must fail
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        c.query("INSERT INTO postings(journal_id, account, amount) VALUES ($1, 'Bank', 100)", [
          journalId,
        ]),
      ),
    ).rejects.toThrow(/finalized/i);

    // 4. Unbalanced post_journal must fail
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        c.query(
          `SELECT post_journal('unbal', '2026-12-01', 'test', '[{"account":"Bank","amount":"100"},{"account":"Revenue","amount":"-50"}]'::jsonb)`,
        ),
      ),
    ).rejects.toThrow(/balance/i);

    // 5. Unknown account must fail
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        c.query(
          `SELECT post_journal('unk', '2026-12-01', 'test', '[{"account":"FakeAccount","amount":"100"},{"account":"Revenue","amount":"-100"}]'::jsonb)`,
        ),
      ),
    ).rejects.toThrow(/Unknown account/i);
  });

  it("enforces strict tenant RLS isolation", async () => {
    const tenantA = `iso-a-${runId}`;
    const tenantB = `iso-b-${runId}`;

    await withTransaction(pool, { tenant: tenantA, actor: "user-a" }, { write: true }, (c) =>
      createAccount(c, {
        code: "9901",
        name: "TenantA Secret Account",
        accountType: "expense",
        normalBalance: "debit",
      }),
    );

    const accountsB = await withTransaction(
      pool,
      { tenant: tenantB, actor: "user-b" },
      { write: true },
      listAccounts,
    );
    expect(accountsB.some((a) => a.name === "TenantA Secret Account")).toBe(false);
  });

  it("enforces idempotency replay and rejects payload mismatch", async () => {
    const tenant = `idem-${runId}`;
    const ctx = { tenant, actor: "idem-user" };
    const key = `key-${runId}`;
    const hash1 = canonicalRequestHash("POST", "/api/v1/test", { a: 1, b: 2 });
    const hash2 = canonicalRequestHash("POST", "/api/v1/test", { a: 1, b: 3 });

    await withTransaction(pool, ctx, { write: true }, async (c) => {
      const claim = await claimIdempotency(c, tenant, key, "POST", "/api/v1/test", hash1);
      expect(claim.kind).toBe("claimed");
      await completeIdempotency(c, tenant, key, 201, { ok: true });
    });

    await withTransaction(pool, ctx, { write: true }, async (c) => {
      const replay = await claimIdempotency(c, tenant, key, "POST", "/api/v1/test", hash1);
      expect(replay).toEqual({ kind: "replay", statusCode: 201, body: { ok: true } });
    });

    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        claimIdempotency(c, tenant, key, "POST", "/api/v1/test", hash2),
      ),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it("prevents over-allocation under concurrent transactions on separate connections", async () => {
    const tenant = `conc-${runId}`;
    const ctx = { tenant, actor: "conc-user" };

    const { invoiceId, paymentId } = await withTransaction(pool, ctx, { write: true }, async (c) => {
      const jInv = await postJournal(c, {
        source: `inv-conc-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "invoice",
        legs: [
          { account: "Receivables", amountPaise: "100000" },
          { account: "Revenue", amountPaise: "-100000" },
        ],
      });
      const jPay = await postJournal(c, {
        source: `pay-conc-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "payment",
        legs: [
          { account: "Gateway clearing", amountPaise: "100000" },
          { account: "Unapplied receipts", amountPaise: "-100000" },
        ],
      });
      const inv = await c.query<{ id: string }>(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-CONC', '2026-12-01', 100000, $2::bigint) RETURNING id::text`,
        [`INV-C-${runId}`, jInv],
      );
      const pay = await c.query<{ id: string }>(
        `INSERT INTO payments (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-CONC', '2026-12-01', 100000, $2::bigint) RETURNING id::text`,
        [`PAY-C-${runId}`, jPay],
      );
      return { invoiceId: inv.rows[0]!.id, paymentId: pay.rows[0]!.id };
    });

    // Fire two concurrent 80,000p allocations against 100,000p payment/invoice
    const [r1, r2] = await Promise.allSettled([
      withTransaction(pool, ctx, { write: true }, (c) =>
        allocatePayment(c, {
          paymentId,
          allocations: [{ invoiceId, amountPaise: "80000" }],
        }),
      ),
      withTransaction(pool, ctx, { write: true }, (c) =>
        allocatePayment(c, {
          paymentId,
          allocations: [{ invoiceId, amountPaise: "80000" }],
        }),
      ),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    const integrity = await withTransaction(pool, ctx, { write: false }, verifyIntegrity);
    expect(integrity.healthy).toBe(true);
    expect(integrity.checks.find((c) => c.name === "audit_hash_chain")?.passed).toBe(true);
  });

  it("enforces accounting period locks and concurrent unallocation safety", async () => {
    const tenant = `period-${runId}`;
    const ctx = { tenant, actor: "period-admin" };

    // Close 2026-11 and verify posting into 2026-11 is rejected
    await withTransaction(pool, ctx, { write: true }, (c) =>
      setAccountingPeriodStatus(c, "2026-11", "closed"),
    );

    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        postJournal(c, {
          source: `closed-period-${runId}`,
          bookedOn: "2026-11-15",
          eventType: "test",
          legs: [
            { account: "Receivables", amountPaise: "5000" },
            { account: "Revenue", amountPaise: "-5000" },
          ],
        }),
      ),
    ).rejects.toThrow(/closed/i);

    // Reopen 2026-11 and verify allocation + concurrent unallocation race
    await withTransaction(pool, ctx, { write: true }, (c) =>
      setAccountingPeriodStatus(c, "2026-11", "open"),
    );

    const { allocationId } = await withTransaction(pool, ctx, { write: true }, async (c) => {
      const jInv = await postJournal(c, {
        source: `inv-un-${runId}`,
        bookedOn: "2026-11-15",
        eventType: "invoice",
        legs: [
          { account: "Receivables", amountPaise: "60000" },
          { account: "Revenue", amountPaise: "-60000" },
        ],
      });
      const jPay = await postJournal(c, {
        source: `pay-un-${runId}`,
        bookedOn: "2026-11-15",
        eventType: "payment",
        legs: [
          { account: "Gateway clearing", amountPaise: "60000" },
          { account: "Unapplied receipts", amountPaise: "-60000" },
        ],
      });
      const inv = await c.query<{ id: string }>(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-UN', '2026-11-15', 60000, $2::bigint) RETURNING id::text`,
        [`INV-U-${runId}`, jInv],
      );
      const pay = await c.query<{ id: string }>(
        `INSERT INTO payments (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-UN', '2026-11-15', 60000, $2::bigint) RETURNING id::text`,
        [`PAY-U-${runId}`, jPay],
      );
      const alloc = await allocatePayment(c, {
        paymentId: pay.rows[0]!.id,
        allocations: [{ invoiceId: inv.rows[0]!.id, amountPaise: "60000" }],
      });
      return { allocationId: alloc.allocationIds[0]! };
    });

    const [u1, u2] = await Promise.allSettled([
      withTransaction(pool, ctx, { write: true }, (c) =>
        unallocatePayment(c, allocationId, "Concurrent unalloc 1"),
      ),
      withTransaction(pool, ctx, { write: true }, (c) =>
        unallocatePayment(c, allocationId, "Concurrent unalloc 2"),
      ),
    ]);
    expect([u1, u2].filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect([u1, u2].filter((r) => r.status === "rejected")).toHaveLength(1);

    const integrity = await withTransaction(pool, ctx, { write: false }, verifyIntegrity);
    expect(integrity.healthy).toBe(true);
    expect(integrity.checks.find((c) => c.name === "balance_projection_drift")?.passed).toBe(true);
  });

  it("bulk-ingests 2000 CSV rows via UNNEST with conflict detection and zero projection drift", async () => {
    const tenant = `bulk-${runId}`;
    const ctx = { tenant, actor: "bulk-ingestor" };
    const csv = await readFile("../../fixtures/scale-2000.csv", "utf8");

    const res1 = await withTransaction(pool, ctx, { write: true }, (c) =>
      importCsv(c, { csv, filename: "scale-2000.csv", autoReconcile: false }),
    );
    expect(res1.inserted).toBe(2000);
    expect(res1.duplicates).toBe(0);
    expect(res1.errors).toHaveLength(0);

    // Replay identical 2000 rows -> all 2000 detected as duplicates
    const res2 = await withTransaction(pool, ctx, { write: true }, (c) =>
      importCsv(c, { csv, filename: "scale-2000.csv", autoReconcile: false }),
    );
    expect(res2.inserted).toBe(0);
    expect(res2.duplicates).toBe(2000);

    // Mutate one row's amount -> quarantined as conflicting payload
    const conflictCsv = [
      "kind,id,reference,date,amount_paise,fee_paise",
      "invoice,SC-INV-1,SC-ORD-1,2026-12-01,999999,0",
    ].join("\n");
    const res3 = await withTransaction(pool, ctx, { write: true }, (c) =>
      importCsv(c, { csv: conflictCsv, filename: "conflict.csv", autoReconcile: false }),
    );
    expect(res3.errors).toHaveLength(1);

    const recon = await withTransaction(pool, ctx, { write: true }, (c) =>
      runReconciliation(c),
    );
    expect(recon.proposalsCreated).toBe(1000);

    const tb = await withTransaction(pool, ctx, { write: false }, getTrialBalance);
    expect(Array.isArray(tb)).toBe(true);

    const integrity = await withTransaction(pool, ctx, { write: false }, verifyIntegrity);
    expect(integrity.healthy).toBe(true);
    expect(integrity.checks.find((c) => c.name === "balance_projection_drift")?.passed).toBe(true);
  });

  it("handles duplicate account legs, duplicate allocation IDs, malformed cursors, and full proposal-to-subledger sync", async () => {
    const tenant = `edge-${runId}`;
    const ctx = { tenant, actor: "edge-qa" };

    // 1. Duplicate account leg throws ValidationError (not misleading ConflictError)
    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        postJournal(c, {
          source: `dup-leg-${runId}`,
          bookedOn: "2026-12-01",
          eventType: "test",
          legs: [
            { account: "Bank", amountPaise: "500" },
            { account: "Bank", amountPaise: "500" },
            { account: "Revenue", amountPaise: "-1000" },
          ],
        }),
      ),
    ).rejects.toThrow(ValidationError);

    // 2. Malformed cursors throw ValidationError (400 instead of 500)
    await expect(
      withTransaction(pool, ctx, { write: false }, (c) =>
        listJournalsCursor(c, { limit: 10, cursor: "not-base64-json" }),
      ),
    ).rejects.toThrow(ValidationError);
    await expect(
      withTransaction(pool, ctx, { write: false }, (c) =>
        listInvoicesCursor(c, { limit: 10, cursor: "not-a-uuid" }),
      ),
    ).rejects.toThrow(ValidationError);

    // 3. Duplicate invoiceId in allocatePayment merges amounts cleanly and rejects over-allocation
    const { invId, payId } = await withTransaction(pool, ctx, { write: true }, async (c) => {
      const jInv = await postJournal(c, {
        source: `inv-dup-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "invoice",
        legs: [
          { account: "Receivables", amountPaise: "100000" },
          { account: "Revenue", amountPaise: "-100000" },
        ],
      });
      const jPay = await postJournal(c, {
        source: `pay-dup-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "payment",
        legs: [
          { account: "Gateway clearing", amountPaise: "100000" },
          { account: "Unapplied receipts", amountPaise: "-100000" },
        ],
      });
      const inv = await c.query<{ id: string }>(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-DUP', '2026-12-01', 100000, $2::bigint) RETURNING id::text`,
        [`INV-D-${runId}`, jInv],
      );
      const pay = await c.query<{ id: string }>(
        `INSERT INTO payments (external_id, reference, business_date, amount_paise, journal_id)
         VALUES ($1, 'REF-DUP', '2026-12-01', 100000, $2::bigint) RETURNING id::text`,
        [`PAY-D-${runId}`, jPay],
      );
      return { invId: inv.rows[0]!.id, payId: pay.rows[0]!.id };
    });

    await expect(
      withTransaction(pool, ctx, { write: true }, (c) =>
        allocatePayment(c, {
          paymentId: payId,
          allocations: [
            { invoiceId: invId, amountPaise: "60000" },
            { invoiceId: invId, amountPaise: "60000" },
          ],
        }),
      ),
    ).rejects.toThrow(ConflictError);

    // 4. Proposal approval syncs sub-ledger invoices, payments, allocations, and settlements
    const syncTenant = `sync-${runId}`;
    const syncCtx = { tenant: syncTenant, actor: "sync-qa" };
    const syncCsv = [
      "kind,id,reference,date,amount_paise,fee_paise",
      "invoice,S-INV-1,S-ORD-1,2026-12-01,100000,0",
      "payment,S-PAY-1,S-ORD-1,2026-12-01,100000,0",
      "payout,S-SET-1,S-PAY-1,2026-12-02,100000,2000",
      "bank,S-BNK-1,S-SET-1,2026-12-02,98000,0",
    ].join("\n");

    await withTransaction(pool, syncCtx, { write: true }, (c) =>
      importCsv(c, { csv: syncCsv, filename: "sync.csv", autoReconcile: false }),
    );
    await withTransaction(pool, syncCtx, { write: true }, (c) => runReconciliation(c));
    const bookProps = await withTransaction(pool, syncCtx, { write: false }, (c) =>
      listProposals(c, "pending"),
    );
    for (const p of bookProps) {
      await withTransaction(pool, syncCtx, { write: true }, (c) =>
        reviewProposal(c, p.key, "approved", p.evidence),
      );
    }

    await withTransaction(pool, syncCtx, { write: true }, (c) => runReconciliation(c));
    const matchProps = await withTransaction(pool, syncCtx, { write: false }, (c) =>
      listProposals(c, "pending"),
    );
    expect(matchProps.length).toBe(2);
    for (const p of matchProps) {
      await withTransaction(pool, syncCtx, { write: true }, (c) =>
        reviewProposal(c, p.key, "approved", p.evidence),
      );
    }

    const invPage = await withTransaction(pool, syncCtx, { write: false }, (c) =>
      listInvoicesCursor(c, { limit: 10 }),
    );
    expect(invPage.items[0]?.status).toBe("paid");
    expect(invPage.items[0]?.remainingPaise).toBe("0");

    const settlements = await withTransaction(pool, syncCtx, { write: false }, (c) =>
      listSettlements(c),
    );
    expect(settlements).toHaveLength(1);
    expect(settlements[0]?.netPaise).toBe("98000");

  });

  it("recovers automatically from PostgreSQL 40P01 deadlock and 40001 SERIALIZABLE write-skew", async () => {
    const tenant = `dl-${runId}`;
    const ctx = { tenant, actor: "dl-tester" };

    // Seed two invoices to provoke an opposing-order lock deadlock (40P01)
    const { idA, idB } = await withTransaction(pool, ctx, { write: true }, async (c) => {
      const rA = await c.query<{ id: string }>(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise)
         VALUES ($1, 'DL-1', '2026-12-01', 50000) RETURNING id::text`,
        [`DL-A-${runId}`],
      );
      const rB = await c.query<{ id: string }>(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise)
         VALUES ($1, 'DL-2', '2026-12-01', 50000) RETURNING id::text`,
        [`DL-B-${runId}`],
      );
      return { idA: rA.rows[0]!.id, idB: rB.rows[0]!.id };
    });

    // Coordinate barrier only on first attempt so retry proceeds cleanly without re-deadlocking
    let barrierCount = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const waitOnce = async (attemptFlag: { hit: boolean }) => {
      if (attemptFlag.hit) return;
      attemptFlag.hit = true;
      barrierCount++;
      if (barrierCount === 2) releaseBarrier();
      await barrier;
    };

    const flag1 = { hit: false };
    const flag2 = { hit: false };

    const [t1, t2] = await Promise.all([
      withTransaction(pool, ctx, { write: true, maxRetries: 4 }, async (c) => {
        await c.query(`SELECT id FROM invoices WHERE id = $1::uuid FOR UPDATE`, [idA]);
        await waitOnce(flag1);
        await c.query(`SELECT id FROM invoices WHERE id = $1::uuid FOR UPDATE`, [idB]);
        return "ok-1";
      }),
      withTransaction(pool, ctx, { write: true, maxRetries: 4 }, async (c) => {
        await c.query(`SELECT id FROM invoices WHERE id = $1::uuid FOR UPDATE`, [idB]);
        await waitOnce(flag2);
        await c.query(`SELECT id FROM invoices WHERE id = $1::uuid FOR UPDATE`, [idA]);
        return "ok-2";
      }),
    ]);

    expect(t1).toBe("ok-1");
    expect(t2).toBe("ok-2");

    // Provoke SERIALIZABLE (40001) SSI rw-antidependency conflict and verify clean retry
    const ssiTenant = `ssi-${runId}`;
    const ssiCtx = { tenant: ssiTenant, actor: "ssi-tester" };
    await withTransaction(pool, ssiCtx, { write: true }, (c) =>
      c.query(
        `INSERT INTO invoices (external_id, reference, business_date, amount_paise)
         VALUES ($1, 'SSI-SEED', '2026-12-01', 10000)`,
        [`SSI-0-${runId}`],
      ),
    );

    let ssiBarrier = 0;
    let releaseSsi!: () => void;
    const ssiGate = new Promise<void>((r) => {
      releaseSsi = r;
    });
    const ssiFlag1 = { hit: false };
    const ssiFlag2 = { hit: false };

    const [s1, s2] = await Promise.all([
      withTransaction(
        pool,
        ssiCtx,
        { write: true, isolation: "SERIALIZABLE", maxRetries: 5 },
        async (c) => {
          const sumRes = await c.query<{ s: string }>(
            `SELECT COALESCE(SUM(amount_paise), 0)::text AS s FROM invoices`,
          );
          if (!ssiFlag1.hit) {
            ssiFlag1.hit = true;
            if (++ssiBarrier === 2) releaseSsi();
            await ssiGate;
          }
          if (BigInt(sumRes.rows[0]!.s) <= 20000n) {
            await c.query(
              `INSERT INTO invoices (external_id, reference, business_date, amount_paise)
               VALUES ($1, 'SSI-1', '2026-12-01', 15000) ON CONFLICT DO NOTHING`,
              [`SSI-1-${runId}`],
            );
            return "inserted-1";
          }
          return "skipped-1";
        },
      ),
      withTransaction(
        pool,
        ssiCtx,
        { write: true, isolation: "SERIALIZABLE", maxRetries: 5 },
        async (c) => {
          const sumRes = await c.query<{ s: string }>(
            `SELECT COALESCE(SUM(amount_paise), 0)::text AS s FROM invoices`,
          );
          if (!ssiFlag2.hit) {
            ssiFlag2.hit = true;
            if (++ssiBarrier === 2) releaseSsi();
            await ssiGate;
          }
          if (BigInt(sumRes.rows[0]!.s) <= 20000n) {
            await c.query(
              `INSERT INTO invoices (external_id, reference, business_date, amount_paise)
               VALUES ($1, 'SSI-2', '2026-12-01', 15000) ON CONFLICT DO NOTHING`,
              [`SSI-2-${runId}`],
            );
            return "inserted-2";
          }
          return "skipped-2";
        },
      ),
    ]);

    const finalSum = await withTransaction(pool, ssiCtx, { write: false }, async (c) =>
      Number((await c.query<{ s: string }>(`SELECT SUM(amount_paise)::text AS s FROM invoices`)).rows[0]!.s),
    );
    expect([s1, s2].some((x) => x.startsWith("inserted"))).toBe(true);
    expect([s1, s2].some((x) => x.startsWith("skipped"))).toBe(true);
    expect(finalSum).toBe(25000);
  });

  it("supports safe unposted batch rollback while blocking rollback once downstream proposals are approved", async () => {
    const rbCtx = { tenant: `rb-${runId}`, actor: "rb-tester" };
    // 1) Import unposted batch -> run reconciliation -> roll back cleanly -> proposals become stale
    const unpostedCsv = [
      "kind,id,reference,date,amount_paise,fee_paise",
      `invoice,INV-RB-${runId},ORD-RB,2026-12-03,25000,0`,
      `payment,PAY-RB-${runId},ORD-RB,2026-12-03,25000,0`,
    ].join("\n");

    const { batchId } = await withTransaction(pool, rbCtx, { write: true }, (c) =>
      importCsv(c, { csv: unpostedCsv, filename: "rb.csv", autoReconcile: false }),
    );

    await withTransaction(pool, rbCtx, { write: true }, (c) => runReconciliation(c, 0n));
    const beforeRb = await withTransaction(pool, rbCtx, { write: false }, (c) =>
      listProposals(c, "pending"),
    );
    expect(beforeRb.length).toBeGreaterThanOrEqual(1);

    const rbRes = await withTransaction(pool, rbCtx, { write: true }, (c) =>
      rollbackImportBatch(c, batchId),
    );
    expect(rbRes.rolledBack).toBe(true);
    expect(rbRes.compensatedCount).toBe(2);

    const afterRbPending = await withTransaction(pool, rbCtx, { write: false }, (c) =>
      listProposals(c, "pending"),
    );
    expect(afterRbPending).toHaveLength(0);

    // Repeating rollback fails with ConflictError
    await expect(
      withTransaction(pool, rbCtx, { write: true }, (c) => rollbackImportBatch(c, batchId)),
    ).rejects.toThrow(ConflictError);

    // 2) Posted/approved batch cannot be rolled back
    const postedCsv = [
      "kind,id,reference,date,amount_paise,fee_paise",
      `invoice,INV-RBP-${runId},ORD-RBP,2026-12-04,30000,0`,
      `payment,PAY-RBP-${runId},ORD-RBP,2026-12-04,30000,0`,
    ].join("\n");

    const { batchId: postedBatchId } = await withTransaction(pool, rbCtx, { write: true }, (c) =>
      importCsv(c, { csv: postedCsv, filename: "rb-posted.csv", autoReconcile: false }),
    );
    await withTransaction(pool, rbCtx, { write: true }, (c) => runReconciliation(c, 0n));
    const pend = await withTransaction(pool, rbCtx, { write: false }, (c) =>
      listProposals(c, "pending"),
    );
    for (const p of pend) {
      await withTransaction(pool, rbCtx, { write: true }, (c) =>
        reviewProposal(c, p.key, "approved", p.evidence),
      );
    }

    await expect(
      withTransaction(pool, rbCtx, { write: true }, (c) => rollbackImportBatch(c, postedBatchId)),
    ).rejects.toThrow(ConflictError);
  });
});

it("quarantines both conflicting occurrences regardless of input order and rejects stale run identity", async () => {
  const header = "kind,id,reference,date,amount_paise,fee_paise\n";
  const lines = ["invoice,I,ORDER,2026-12-01,100,0", "invoice,I,ORDER,2026-12-01,200,0"];
  for (const rows of [lines, [...lines].reverse()]) {
    const ctx = {tenant:"csv-conflict-"+randomUUID(),actor:"reviewer"};
    const result = await withTransaction(pool,ctx,{write:true},c=>importCsv(c,{
      filename:"conflict.csv",csv:header+rows.join("\n"),autoReconcile:false,
    }));
    expect(result.inserted).toBe(0);
    expect(result.duplicates).toBe(0);
    expect(result.errors).toHaveLength(2);
    const valid = await withTransaction(pool,ctx,{write:true},c=>importCsv(c,{
      filename:"correct.csv",csv:header+lines[0],autoReconcile:false
    }));
    expect(valid.inserted).toBe(1);
    await withTransaction(pool,ctx,{write:true},runReconciliation);
    const [old] = await withTransaction(pool,ctx,{write:false},c=>listProposals(c,"pending"));
    await withTransaction(pool,ctx,{write:true},runReconciliation);
    const [current] = await withTransaction(pool,ctx,{write:false},c=>listProposals(c,"pending"));
    expect(current!.runId).not.toBe(old!.runId);
    await expect(withTransaction(pool,ctx,{write:true},c=>reviewProposal(c,old!.key,"approved",old!.evidence,old!.runId!))).rejects.toThrow("newer run");
    await withTransaction(pool,ctx,{write:true},c=>reviewProposal(c,current!.key,"approved",current!.evidence,current!.runId!));
  }
});

it("pins one export snapshot and releases cancelled readers", async () => {
  const ctx = { tenant: `export-${runId}`, actor: "reviewer" };
  const reader = () => streamLedgerCsv(pool, { tenant: ctx.tenant, login: ctx.actor });
  const post = (source: string) => withTransaction(pool, ctx, { write: true }, c =>
    postJournal(c, {
      source, bookedOn: "2026-12-01", eventType: "test",
      legs: [
        { account: "Receivables", amountPaise: "50000" },
        { account: "Revenue", amountPaise: "-50000" },
      ],
    }));
  await post("before-export");
  const csv = reader();
  expect((await csv.next()).value).toContain("journal_id");
  await post("during-export");
  let body = "";
  for await (const chunk of csv) body += chunk;
  expect(body).toContain("before-export");
  expect(body).not.toContain("during-export");
  const next = reader();
  await next.next();
  expect((await next.next()).value).toContain("during-export");
  await next.return(undefined);
  expect(pool.idleCount).toBe(pool.totalCount);
});

it("reclaims only abandoned empty guest templates in a guest-hosted database", async()=>{
  const client=await pool.connect();
  const empty="guest-"+randomUUID().replaceAll("-","").slice(0,24);
  const active="guest-"+randomUUID().replaceAll("-","").slice(0,24);
  const populated="guest-"+randomUUID().replaceAll("-","").slice(0,24);
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO hosted_profile(mode) VALUES('guest')");
    for(const id of [empty,active,populated]) {
      await client.query("INSERT INTO members(login,tenant,role,salt,digest) VALUES($1,$1,'analyst','fixture','fixture')",[id]);
      await client.query("INSERT INTO accounts(tenant,code,name,account_type,normal_balance,is_system,created_at) VALUES($1,'1100','Bank','asset','debit',true,now()-interval '25 hours')",[id]);
    }
    await client.query("INSERT INTO sessions(token,login,expires_at) VALUES($1,$2,now()+interval '1 hour')",[randomUUID(),active]);
    await client.query("INSERT INTO evidence(tenant,kind,external_id,reference,business_date,amount,fee,raw_row,file_hash,row_number) VALUES($1,'invoice','fixture','fixture','2026-12-01',100,0,'fixture','fixture',1)",[populated]);
    expect((await client.query("SELECT prune_empty_guest_workspaces() AS removed")).rows[0].removed).toBe(1);
    expect((await client.query("SELECT login FROM members WHERE login=ANY($1::text[]) ORDER BY login",[[empty,active,populated]])).rows.map(r=>r.login)).toEqual([active,populated].sort());
  } finally { await client.query("ROLLBACK");client.release(); }
});

it("lists audit events in numeric order past 10,000", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE audit_events ON COMMIT DROP AS
      SELECT i AS id, i AS chain_index, i AS seq,
        'actor' AS actor, 'action' AS action, 'entry' AS entity_type,
        i::text AS entity_id, md5(i::text) AS entry_hash, '' AS prev_hash,
        now() AS created_at, '{}'::jsonb AS detail FROM generate_series(1,10001) i`);
    expect((await listAuditEvents(client, 1))[0]?.chainIndex).toBe("10001");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

it("compares all pending proposals beyond the display page", async () => {
  const ctx = { tenant: `preview-large-${runId}`, actor: "reviewer" };
  await withTransaction(pool, ctx, {write: true}, async client => {
    await client.query("SAVEPOINT large_preview");
    const csv = ["kind,id,reference,date,amount_paise,fee_paise",
      ...Array.from({length: 2001}, (_, i) => `invoice,INV-${i},REF-${i},2026-12-01,100,0`)].join("\n");
    await importCsv(client, { csv, filename: "large.csv", autoReconcile: false });
    await runReconciliation(client);
    const preview = await previewReconciliation(client);
    expect(preview.proposals).toMatchObject({before: 2001, after: 2001, added: 0, updated: 0, removed: 0});
    await client.query("ROLLBACK TO SAVEPOINT large_preview");
  });
});

it("preserves exact lifetime balances larger than a single journal leg", async () => {
  const ctx = { tenant: "wide-" + runId, actor: "reviewer" };
  await withTransaction(pool, ctx, { write: true }, async client => {
    await client.query("SAVEPOINT wide_balance");
    for (const amount of ["9223372036854775807", "1"]) {
      await postJournal(client, {
        source: "wide-" + amount, bookedOn: "2026-12-01", eventType: "test",
        legs: [
          { account: "Receivables", amountPaise: amount },
          { account: "Revenue", amountPaise: "-" + amount },
        ],
      });
    }
    const trial = await getTrialBalance(client);
    expect(trial.find(r => r.account === "Receivables")?.debitPaise).toBe("9223372036854775808");
    expect(trial.find(r => r.account === "Revenue")?.creditPaise).toBe("9223372036854775808");
    expect((await verifyIntegrity(client)).healthy).toBe(true);
    await client.query("ROLLBACK TO SAVEPOINT wide_balance");
  });
});


it("posts the complete UTR-linked gateway settlement from independent bank evidence", async () => {
  const ctx = { tenant: "native-utr-" + runId, actor: "reviewer" };
  await withTransaction(pool, ctx, {write: true}, async client => {
    await importCsv(client, { filename: "native.csv", autoReconcile: false, csv: [
      "kind,id,reference,date,amount_paise,fee_paise",
      "payment,P1,R1,2026-12-01,1000000,0",
      "payment,P2,R2,2026-12-01,500000,0",
      "payout,UTR_BANK123456--P1,P1,2026-12-02,1000000,23600",
      "payout,UTR_BANK123456--P2,P2,2026-12-02,500000,11800",
      "bank,B1,BANK123456,2026-12-03,1464600,0",
    ].join("\n") });
    for (let i=0;i<2;i++) {
      await runReconciliation(client);
      for (const proposal of await listProposals(client,"pending"))
        await reviewProposal(client,proposal.key,"approved",proposal.evidence);
    }
    expect((await listSettlements(client)).length).toBe(2);
    expect((await getTrialBalance(client)).find(r=>r.account==="Bank")?.debitPaise).toBe("1464600");
    expect((await verifyIntegrity(client)).healthy).toBe(true);
    await importCsv(client, { filename: "duplicate-transfer.csv", autoReconcile: false, csv: [
      "kind,id,reference,date,amount_paise,fee_paise",
      "payment,P3,R3,2026-12-04,100,0",
      "payout,UTR_BANK123456--P3,P3,2026-12-04,100,0",
      "bank,B2,BANK123456,2026-12-05,100,0",
    ].join("\n") });
    await runReconciliation(client);
    for (const proposal of await listProposals(client,"pending"))
      if (proposal.key.startsWith("book/")) await reviewProposal(client,proposal.key,"approved",proposal.evidence);
    await runReconciliation(client);
    expect((await listProposals(client,"pending")).some(p=>p.key.startsWith("settle-batch/"))).toBe(false);
    expect((await listSettlements(client)).length).toBe(2);

  });
});
