import { randomUUID } from "node:crypto";
import {
  importCsv,
  listProposals,
  postJournal,
  reviewProposal,
  runReconciliation,
  settleCredit,
  unallocatePayment,
  verifyIntegrity,
} from "@rupeetrace/application";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import type { PoolClient } from "pg";
import { afterAll, describe, expect, it } from "vitest";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace",
  2,
);
afterAll(async () => {
  await pool.end();
});

// Roll back fixtures and induced discrepancies even on a successful test.
async function scenario(
  rows: string[],
  check: (client: PoolClient) => Promise<void>,
) {
  const ctx = {
    tenant: `projection-${randomUUID()}`,
    actor: "projection-test",
  };
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    await client.query("SAVEPOINT fixture");
    const csv = ["kind,id,reference,date,amount_paise,fee_paise", ...rows].join(
      "\n",
    );
    const result = await importCsv(client, {
      csv,
      filename: "projection.csv",
      autoReconcile: false,
    });
    expect(result.inserted).toBe(rows.length);
    for (let round = 0; round < 2; round++) {
      await runReconciliation(client, 1n);
      for (const proposal of await listProposals(client, "pending")) {
        await reviewProposal(
          client,
          proposal.key,
          "approved",
          proposal.evidence,
        );
      }
    }
    expect(
      (await verifyIntegrity(client)).checks.filter((c) => !c.passed),
    ).toEqual([]);
    await check(client);
    await client.query("ROLLBACK TO SAVEPOINT fixture");
  });
}

const single = [
  "invoice,I-1,ORDER-1,2026-12-01,10000,0",
  "payment,P-1,ORDER-1,2026-12-01,10000,0",
  "payout,S-1,P-1,2026-12-02,10000,100",
  "bank,B-1,S-1,2026-12-02,9901,0",
];

async function failedChecks(client: PoolClient) {
  const report = await verifyIntegrity(client);
  expect(report.healthy).toBe(false);
  return report.checks.filter((c) => !c.passed).map((c) => c.name);
}

async function asOwner(client: PoolClient, sql: string, params: unknown[] = []) {
  await client.query("RESET ROLE");
  let failed = false;
  try {
    return await client.query(sql, params);
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    if (!failed) await client.query("SET LOCAL ROLE rupeetrace_workspace");
  }
}

describe("Ledger projections against independent evidence and journal legs", () => {
  it("detects one paise of in-bounds drift and status-only errors on either side", () =>
    scenario(single, async (client) => {
      await client.query(
        "UPDATE invoices SET allocated_paise = 9999, status = 'partially_paid'",
      );
      await client.query("UPDATE payments SET status = 'unallocated'");
      const report = await verifyIntegrity(client);
      expect(report.healthy).toBe(false);
      expect(
        report.checks.find((c) => c.name === "allocation_bounds")?.passed,
      ).toBe(true);
      expect(
        report.checks.find((c) => c.name === "allocation_projection_drift"),
      ).toMatchObject({
        passed: false,
        detail: expect.stringContaining("1 invoice(s) and 1 payment(s)"),
      });
    }));

  it("preserves original journal totals on reversal and detects a missing reversal", () =>
    scenario(single, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM allocations",
      );
      expect(rows).toHaveLength(1);
      await client.query("SAVEPOINT active");
      await unallocatePayment(client, rows[0]!.id, "Synthetic reversal");
      expect((await verifyIntegrity(client)).healthy).toBe(true);
      await client.query("ROLLBACK TO SAVEPOINT active");
      await client.query("UPDATE allocations SET status = 'reversed'");
      expect(await failedChecks(client)).toEqual([
        "allocation_projection_drift",
        "allocation_journals",
      ]);
    }));

  it("detects missing links to booking and allocation journals", () =>
    scenario(single, async (client) => {
      await asOwner(client, "UPDATE invoices SET journal_id = NULL WHERE tenant = current_setting('app.tenant')");
      await asOwner(
        client,
        "UPDATE allocations SET journal_id = (SELECT journal_id FROM payments WHERE tenant = current_setting('app.tenant') LIMIT 1) WHERE tenant = current_setting('app.tenant')",
      );
      expect(await failedChecks(client)).toEqual([
        "booking_journals",
        "allocation_journals",
      ]);
    }));

  it("accepts a tolerance-adjusted fee but rejects changes that still net to gross", () =>
    scenario(single, async (client) => {
      const changed = await asOwner(
        client,
        "UPDATE settlements SET fee_paise = 100, net_paise = 9900 WHERE tenant = current_setting('app.tenant')",
      );
      expect(changed.rowCount).toBe(1);
      expect(await failedChecks(client)).toEqual(["settlement_integrity"]);
    }));

  it("allows a reviewed bank reference mismatch only for the approved bank credit", () =>
    scenario(
      [
        "payment,P-1,ORDER-1,2026-12-01,10000,0",
        "payout,S-1,P-1,2026-12-02,10000,0",
        "bank,B-1,TRANSFER-1,2026-12-02,10000,0",
        "bank,B-2,TRANSFER-2,2026-12-02,10000,0",
      ],
      async (client) => {
        await settleCredit(
          client,
          "B-1",
          "S-1",
          "Synthetic bank reference review",
        );
        expect((await verifyIntegrity(client)).healthy).toBe(true);
        await asOwner(client, "UPDATE settlements SET bank_external_id = 'B-2' WHERE tenant = current_setting('app.tenant')");
        expect(await failedChecks(client)).toEqual(["settlement_integrity"]);
      },
    ));

  it("requires an offsetting journal when a settlement is marked reversed", () =>
    scenario(single, async (client) => {
      await client.query("UPDATE settlements SET status = 'reversed'");
      expect(await failedChecks(client)).toEqual(["settlement_integrity"]);
      const result = await client.query<{ source: string }>(
        "SELECT source FROM journals WHERE event_type = 'settle'",
      );
      await postJournal(client, {
        source: `reverse/${result.rows[0]!.source}`,
        bookedOn: "2026-12-03",
        eventType: "reversal",
        legs: [
          { account: "Bank", amountPaise: "-9901" },
          { account: "Processing fees", amountPaise: "-99" },
          { account: "Gateway clearing", amountPaise: "10000" },
        ],
      });
      expect((await verifyIntegrity(client)).healthy).toBe(true);
    }));

  it("ties grouped payouts to a single bank credit and detects a swapped payment", () =>
    scenario(
      [
        "payment,P-1,ORDER-1,2026-12-01,10000,0",
        "payment,P-2,ORDER-2,2026-12-01,5000,0",
        "payout,S-1,P-1,2026-12-02,10000,100",
        "payout,S-2,P-2,2026-12-02,5000,50",
        "bank,B-1,BATCH-1,2026-12-02,14850,0",
      ],
      async (client) => {
        const changed = await asOwner(
          client,
          "UPDATE settlements SET payment_external_id = 'P-2' WHERE tenant = current_setting('app.tenant')",
        );
        expect(changed.rowCount).toBe(2);
        expect(await failedChecks(client)).toEqual(["settlement_integrity"]);
      },
    ));

  it("detects count drift, missing rows and extra zero balances", () =>
    scenario(single, async (client) => {
      await client.query("SAVEPOINT denied_tamper");
      await expect(
        client.query("UPDATE account_balances SET tx_count = 0 WHERE account = 'Bank'"),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK TO SAVEPOINT denied_tamper");
      await client.query("RELEASE SAVEPOINT denied_tamper");
      await asOwner(
        client,
        "UPDATE account_balances SET tx_count = 0 WHERE tenant = current_setting('app.tenant') AND account = 'Bank'",
      );
      expect(await failedChecks(client)).toEqual(["balance_projection_drift"]);
      await asOwner(
        client,
        "UPDATE account_balances SET tx_count = 1 WHERE tenant = current_setting('app.tenant') AND account = 'Bank'",
      );
      await asOwner(
        client,
        "INSERT INTO account_balances(tenant, account) VALUES (current_setting('app.tenant'), 'Extra')",
      );
      expect(await failedChecks(client)).toEqual(["balance_projection_drift"]);
      await asOwner(
        client,
        "UPDATE account_balances SET account = 'Missing' WHERE tenant = current_setting('app.tenant') AND account = 'Bank'",
      );
      const report = await verifyIntegrity(client);
      expect(
        report.checks.find((c) => c.name === "balance_projection_drift")
          ?.detail,
      ).toMatch(/^3 account/);
    }));
});

it("rejects cross-tenant parent IDs at every subledger, import and review boundary", () =>
  scenario(single, async (client) => {
    const { rows } = await client.query<{
      invoice: string;
      payment: string;
      journal: string;
      batch: string;
      run: string;
    }>(`SELECT i.id AS invoice, p.id AS payment, i.journal_id AS journal,
               b.id AS batch, r.id AS run
        FROM invoices i CROSS JOIN payments p CROSS JOIN import_batches b
        CROSS JOIN reconciliation_runs r LIMIT 1`);
    const foreign = rows[0]!;
    // Keep the workspace role. Switch only the test tenant within this savepoint
    // so both sides of the relationship can be discarded together.
    await client.query("SELECT set_config('app.tenant', $1, true)", [
      `other-${randomUUID()}`,
    ]);
    expect(
      (await client.query("SELECT current_user")).rows[0].current_user,
    ).toBe("rupeetrace_workspace");
    expect((await client.query("SELECT id FROM invoices")).rowCount).toBe(0);

    const localInvoice = randomUUID();
    const localPayment = randomUUID();
    await client.query(
      "INSERT INTO invoices(id,external_id,reference,business_date,amount_paise) VALUES ($1,'I-2','REF','2026-12-01',100)",
      [localInvoice],
    );
    await client.query(
      "INSERT INTO payments(id,external_id,reference,business_date,amount_paise) VALUES ($1,'P-2','REF','2026-12-01',100)",
      [localPayment],
    );
    const reject = async (
      constraint: string,
      sql: string,
      params: (string | null)[],
    ) => {
      await client.query("SAVEPOINT attempt");
      await expect(client.query(sql, params)).rejects.toMatchObject({
        code: "23503",
        constraint,
      });
      await client.query("ROLLBACK TO SAVEPOINT attempt");
      await client.query("RELEASE SAVEPOINT attempt");
    };
    await reject(
      "invoices_tenant_journal_fk",
      "INSERT INTO invoices(id,external_id,reference,business_date,amount_paise,journal_id) VALUES (gen_random_uuid(),'I-CROSS','REF','2026-12-01',100,$1)",
      [foreign.journal],
    );
    await reject(
      "payments_tenant_journal_fk",
      "INSERT INTO payments(id,external_id,reference,business_date,amount_paise,journal_id) VALUES (gen_random_uuid(),'P-CROSS','REF','2026-12-01',100,$1)",
      [foreign.journal],
    );
    const allocation =
      "INSERT INTO allocations(invoice_id,payment_id,journal_id,amount_paise) VALUES ($1,$2,$3,100)";
    await reject("allocations_tenant_invoice_fk", allocation, [
      foreign.invoice,
      localPayment,
      null,
    ]);
    await reject("allocations_tenant_payment_fk", allocation, [
      localInvoice,
      foreign.payment,
      null,
    ]);
    await reject("allocations_tenant_journal_fk", allocation, [
      localInvoice,
      localPayment,
      foreign.journal,
    ]);
    const settlement = `INSERT INTO settlements(payout_external_id,bank_external_id,payment_external_id,
      business_date,gross_paise,fee_paise,net_paise,journal_id)
      VALUES ('S-2','B-2',$1,'2026-12-02',100,0,100,$2)`;
    await reject("settlements_tenant_journal_fk", settlement, [
      "P-2",
      foreign.journal,
    ]);
    await reject("settlements_tenant_payment_fk", settlement, ["P-1", null]);
    await reject(
      "import_errors_tenant_batch_fk",
      "INSERT INTO import_errors(batch_id,row_number,raw_row,error_message) VALUES ($1,1,'row','error')",
      [foreign.batch],
    );
    await reject(
      "match_proposals_tenant_run_fk",
      `INSERT INTO match_proposals(run_id,key,rule_id,rule_version,title,explanation,confidence,business_date,evidence,legs)
       VALUES ($1,'key','rule','1','title','reason','exact','2026-12-02','[]','[]')`,
      [foreign.run],
    );
    await reject(
      "reconciliation_exceptions_tenant_run_fk",
      "INSERT INTO reconciliation_exceptions(run_id,record,kind,category,reason) VALUES ($1,'B-2','bank','unmatched_bank','missing')",
      [foreign.run],
    );
  }));
