import { randomUUID } from "node:crypto";
import { afterAll, expect, test } from "vitest";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import {
  importCsv,
  allocatePayment,
  computeOptimalAllocationFlow,
  unallocatePayment,
  recordPaymentReturn,
  reversePaymentReturn,
  verifyIntegrity,
  listProposals,
  reviewProposal,
  runReconciliation,
  settleCredit,
  traceCredit,
  rollbackImportBatch,
} from "@rupeetrace/application";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace",
  4,
);
afterAll(() => pool.end());

test("a newly imported competing batch blocks manual settlement before the next saved run", async () => {
  const tenant = "credit-competing-" + randomUUID();
  const tx = <T>(write: boolean, action: Parameters<typeof withTransaction<T>>[3]) =>
    withTransaction(pool, { tenant, actor: "reviewer" }, { write }, action);
  const load = (rows: string[]) => tx(true, c => importCsv(c, {
    filename: "credits.csv", autoReconcile: false,
    csv: ["kind,id,reference,date,amount_paise,fee_paise", ...rows].join("\n"),
  }));
  await load([
    "payment,P,ORDER,2026-12-01,100,0",
    "payout,S,P,2026-12-02,100,0",
    "bank,B,Unknown,2026-12-03,100,0",
  ]);
  await tx(true, c => runReconciliation(c));
  const [booking] = await tx(false, c => listProposals(c, "pending"));
  await tx(true, c => reviewProposal(c, booking!.key, "approved", booking!.evidence));
  await tx(true, c => runReconciliation(c));
  expect((await tx(false, c => traceCredit(c, "B"))).options).toHaveLength(1);
  const competing = await load([
    "payment,P2,ORDER2,2026-12-01,40,0",
    "payment,P3,ORDER3,2026-12-01,60,0",
    "payout,S2,P2,2026-12-02,40,0",
    "payout,S3,P3,2026-12-02,60,0",
  ]);
  expect(competing.inserted).toBe(4);
  expect((await tx(false, c => traceCredit(c, "B"))).options).toEqual([]);
  await expect(tx(true, c => settleCredit(c, "B", "S", "Synthetic review"))).rejects.toThrow("no longer eligible");
  await tx(true, c => rollbackImportBatch(c, competing.batchId));
  const trace = await tx(false, c => traceCredit(c, "B"));
  expect(trace.options).toHaveLength(1);
  expect(trace.entries).toEqual([]);
});

test("manual allocation and flow analysis exclude invoices issued after the payment", async () => {
  const tenant = "allocation-dates-" + randomUUID();
  const tx = <T>(write: boolean, action: Parameters<typeof withTransaction<T>>[3]) =>
    withTransaction(pool, { tenant, actor: "reviewer" }, { write }, action);
  await tx(true, async c => {
    await importCsv(c, {
      filename: "dates.csv", autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "payment,P,ORDER,2026-12-01,100,0",
        "invoice,Today,ORDER,2026-12-01,40,0",
        "invoice,Future,ORDER,2026-12-02,60,0",
      ].join("\n"),
    });
    await runReconciliation(c);
    for (const p of await listProposals(c, "pending")) await reviewProposal(c, p.key, "approved", p.evidence);
  });
  const { paymentId, today, future } = await tx(false, async c => (await c.query(
    `SELECT p.id AS "paymentId", i.id AS today, f.id AS future
     FROM payments p CROSS JOIN invoices i CROSS JOIN invoices f
     WHERE i.external_id='Today' AND f.external_id='Future'`,
  )).rows[0]);
  await expect(tx(true, c => allocatePayment(c, {
    paymentId, allocations: [{ invoiceId: today, amountPaise: "40" }, { invoiceId: future, amountPaise: "60" }],
  }))).rejects.toThrow("Payment predates invoice Future");
  expect(await tx(false, c => computeOptimalAllocationFlow(c))).toEqual({
    kind: "unique", totalFlowPaise: "40", edges: [{ paymentId, invoiceId: today, amountPaise: "40" }],
  });
});

test("a reviewed missing reference posts once across competing reviewers", async () => {
  const tenant = "credit-" + randomUUID();
  const tx = <T>(
    write: boolean,
    work: Parameters<typeof withTransaction<T>>[3],
  ) => withTransaction(pool, { tenant, actor: "reviewer" }, { write }, work);
  await tx(true, (c) =>
    importCsv(c, {
      filename: "credit-investigation.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "payment,TestPay,ORDER-1,2026-12-01,10000,0",
        "payout,TestPayout,TestPay,2026-12-02,10000,200",
        "bank,TestBank,Unknown,2026-12-03,9800,0",
        "bank,WrongAmount,Unknown,2026-12-04,9700,0",
      ].join("\n"),
    }),
  );
  await tx(true, (c) => runReconciliation(c));
  const booking = (await tx(false, (c) => listProposals(c, "pending"))).find(
    (p) => p.key.startsWith("book/"),
  )!;
  await tx(true, (c) =>
    reviewProposal(c, booking.key, "approved", booking.evidence),
  );
  await tx(true, (c) => runReconciliation(c));
  expect(
    (await tx(false, (c) => traceCredit(c, "WrongAmount"))).options,
  ).toEqual([]);
  const isolated = withTransaction(
    pool,
    { tenant: tenant + "-other", actor: "other" },
    { write: false },
    (c) => traceCredit(c, "TestBank"),
  );
  await expect(isolated).rejects.toThrow("Bank entry not found");
  const attempts = await Promise.allSettled(
    [1, 2].map(() =>
      tx(true, (c) =>
        settleCredit(
          c,
          "TestBank",
          "TestPayout",
          "Confirmed processor statement",
        ),
      ),
    ),
  );
  expect(attempts.map((a) => a.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  const trace = await tx(false, (c) => traceCredit(c, "TestBank"));
  expect(trace.credit).toMatchObject({
    amount: "9800",
    booked: "9800",
    status: "settled",
  });
  expect(trace.payouts).toHaveLength(1);
  expect(trace.payouts[0]).toMatchObject({
    gross: "10000",
    fee: "200",
    actor: "reviewer",
  });
  expect(trace.entries.map((r) => [r.account, r.amount])).toEqual([
    ["Bank", "9800"],
    ["Gateway clearing", "-10000"],
    ["Processing fees", "200"],
  ]);
  expect(trace.issues[0]).toMatchObject({
    status: "resolved",
    note: "Confirmed processor statement",
  });
});

test("manual allocations invalidate pending matches and competing returns compensate exactly once", async () => {
  const tenant = "returns-" + randomUUID();
  const tx = <T>(write: boolean, work: Parameters<typeof withTransaction<T>>[3]) =>
    withTransaction(pool, { tenant, actor: "reviewer" }, { write }, work);
  await tx(true, (c) => importCsv(c, {
    filename: "returns.csv",
    autoReconcile: false,
    csv: [
      "kind,id,reference,date,amount_paise,fee_paise",
      "invoice,Invoice,ORDER,2026-12-01,10000,0",
      "payment,Payment,ORDER,2026-12-01,10000,0",
      "payout,Payout,Payment,2026-12-02,10000,200",
      "bank,Bank,Payout,2026-12-03,9800,0",
    ].join("\n"),
  }));
  const pending = () => tx(false, (c) => listProposals(c, "pending"));
  await tx(true, (c) => runReconciliation(c));
  for (const proposal of await pending()) {
    await tx(true, (c) => reviewProposal(c, proposal.key, "approved", proposal.evidence));
  }
  await tx(true, (c) => runReconciliation(c));
  const matches = await pending();
  expect(matches).toHaveLength(2);
  const settlement = matches.find((m) => m.key.startsWith("settle/"))!;
  const { paymentId, invoiceId } = await tx(false, async (c) => (
    await c.query<{paymentId: string; invoiceId: string}>(
      'SELECT p.id AS "paymentId", i.id AS "invoiceId" FROM payments p CROSS JOIN invoices i',
    )
  ).rows[0]!);
  const { allocationIds } = await tx(true, (c) => allocatePayment(c, {
    paymentId, allocations: [{ invoiceId, amountPaise: "1000" }],
  }));
  expect((await pending()).map((m) => m.key)).toEqual([settlement.key]);
  await tx(true, (c) => reviewProposal(c, settlement.key, "approved", settlement.evidence));
  await tx(true, (c) => runReconciliation(c));
  expect(await pending()).toHaveLength(1);
  await tx(true, (c) => unallocatePayment(c, allocationIds[0]!, "Customer dispute"));
  expect(await pending()).toEqual([]);
  const attempts = await Promise.allSettled(["A", "B"].map((reference) =>
    tx(true, (c) => recordPaymentReturn(c, {
      paymentId, kind: "chargeback", amountPaise: "6000", feePaise: "101",
      date: "2026-12-04", reference, reason: "Customer dispute",
    })),
  ));
  expect(attempts.map((a) => a.status).sort()).toEqual(["fulfilled", "rejected"]);
  const original = await tx(false, async (c) => (await c.query(
    "SELECT r.id, p.returned_paise::text AS amount FROM payment_returns r JOIN payments p ON p.id=r.payment_id",
  )).rows);
  expect(original).toEqual([{ id: expect.any(String), amount: "6000" }]);
  const reversals = await Promise.allSettled(["C", "D"].map((reference) =>
    tx(true, (c) => reversePaymentReturn(c, original[0].id, reference, "2026-12-05", "Dispute won")),
  ));
  expect(reversals.map((a) => a.status).sort()).toEqual(["fulfilled", "rejected"]);
  const totals = await tx(false, async (c) => (await c.query(
    `SELECT (SELECT returned_paise::text FROM payments) AS returned,
            (SELECT count(*) FROM payment_returns) AS events,
            (SELECT count(*) FROM journals WHERE source LIKE 'return/%') AS journals,
            (SELECT count(*) FROM (
               SELECT account FROM postings JOIN journals ON journals.id=postings.journal_id
               WHERE source LIKE 'return/%' GROUP BY account HAVING sum(amount)<>0
             ) drift) AS drift`,
  )).rows[0]);
  expect(totals).toEqual({ returned: "0", events: "2", journals: "2", drift: "0" });
  const report = await tx(false, (c) => verifyIntegrity(c));
  expect(report.checks.filter((check) => !check.passed)).toEqual([]);
});

test("rolled back bank evidence cannot be shown or booked through manual settlement", async () => {
  const tenant = "credit-rollback-" + randomUUID();
  const tx = <T>(write: boolean, action: Parameters<typeof withTransaction<T>>[3]) =>
    withTransaction(pool, {tenant, actor:"reviewer"}, {write}, action);
  const header = "kind,id,reference,date,amount_paise,fee_paise\n";
  await tx(true, c=>importCsv(c,{filename:"payment.csv",autoReconcile:false,csv:header+
    "payment,P,ORDER,2026-12-01,10000,0\npayout,S,P,2026-12-02,10000,200"}));
  const bank = await tx(true, c=>importCsv(c,{filename:"bank.csv",autoReconcile:false,csv:header+
    "bank,B,Unknown,2026-12-03,9800,0"}));
  await tx(true,c=>runReconciliation(c));
  const booking=(await tx(false,c=>listProposals(c,"pending"))).find(p=>p.key.startsWith("book/"))!;
  await tx(true,c=>reviewProposal(c,booking.key,"approved",booking.evidence));
  await tx(true,c=>runReconciliation(c));
  expect((await tx(false,c=>traceCredit(c,"B"))).options).toHaveLength(1);
  await tx(true,c=>rollbackImportBatch(c,bank.batchId));
  await expect(tx(false,c=>traceCredit(c,"B"))).rejects.toThrow("Bank entry not found");
  await expect(tx(true,c=>settleCredit(c,"B","S","Synthetic review"))).rejects.toThrow("no longer eligible");
});
