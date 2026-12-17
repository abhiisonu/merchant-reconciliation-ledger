import { randomUUID } from "node:crypto";
import { afterAll, expect, test } from "vitest";
import { createPgPool, withTransaction } from "@reconcilex/database";
import {
  importCsv,
  listProposals,
  reviewProposal,
  runReconciliation,
  settleCredit,
  traceCredit,
} from "@reconcilex/application";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://reconcilex:local-synthetic-only@127.0.0.1:55432/reconcilex",
  4,
);
afterAll(() => pool.end());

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
