import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import {
  importCsv,
  postJournal,
  listProposals,
  reviewProposal,
  runReconciliation,
  verifyIntegrity,
  traceCredit,
  rollbackImportBatch,
} from "@rupeetrace/application";
import { provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import {
  processRazorpayInbox,
  registerRazorpayRoutes,
} from "./routes/razorpayRoutes.js";
import {
  RazorpayApi,
  razorpayConfig,
  razorpayBankConfig,
  BankWindowTooLarge,
} from "./razorpay.js";
import { fetchBankWindow, runGatewaySyncCycle } from "./gatewaySync.js";
import { PostgresRateLimitStore } from "./rateLimit.js";
import { registerFxRoutes } from "./routes/fxRoutes.js";
import { isolatedTestDatabaseUrl } from "./testDatabase.js";

const tenant = "finance-" + randomUUID().slice(0, 8),
  login = tenant + "-admin";
const pool = createPgPool(isolatedTestDatabaseUrl()),
  app = buildApp(pool);
const original = { ...process.env };
const secret = "fixture-signature-only";
const account = "RXTEST123456";
const timestamp = Date.parse("2026-05-30T12:00:00+05:30") / 1000;
const base = {
  currency: "INR",
  settled: true,
  on_hold: false,
  settled_at: timestamp,
  settlement_id: "setl_Test",
  settlement_utr: "BANK123456",
  tax: 0,
};
const report = [
  {
    ...base,
    entity_id: "pay_new",
    type: "payment",
    amount: 10000,
    credit: 9800,
    debit: 0,
    fee: 200,
    order_id: "order_new",
  },
  {
    ...base,
    entity_id: "rfnd_old",
    type: "refund",
    amount: 3000,
    credit: 0,
    debit: 3000,
    fee: 0,
    payment_id: "pay_old",
  },
  {
    ...base,
    entity_id: "disp_loss",
    type: "adjustment",
    amount: 1000,
    credit: 0,
    debit: 1100,
    fee: 100,
    payment_id: "pay_old",
    dispute_id: "disp_loss",
  },
];
const disputes = new Map<string, Record<string, unknown>>([
  [
    "disp_loss",
    {
      id: "disp_loss",
      payment_id: "pay_old",
      amount: 1000,
      currency: "INR",
      status: "open",
      phase: "chargeback",
      respond_by: Math.floor(Date.now() / 1000) + 86400,
      reason_code: "fraud",
      amount_deducted: 0,
      is_balance_sufficient: true,
      fee: { amount: 100, currency: "INR", reversed: false },
    },
  ],
  [
    "disp_contest",
    {
      id: "disp_contest",
      payment_id: "pay_new",
      amount: 900,
      currency: "INR",
      status: "open",
      phase: "chargeback",
      respond_by: Math.floor(Date.now() / 1000) + 86400,
      reason_code: "not_received",
      is_balance_sufficient: false,
    },
  ],
]);
const recoveryReports: Record<string, unknown>[] = [];
const holdReports: Record<string, unknown>[] = [];
const releaseReports: Record<string, unknown>[] = [];
const recoveryTransfers = new Map<
  string,
  { id: string; status: string; amount: number; utr: string }
>();
let accepts = 0,
  submits = 0,
  uploads = 0,
  alterBank = false;
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input)),
    path = url.pathname;
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status });
  const auth = new Headers(init?.headers).get("Authorization");
  if (path === "/v1/transactions") {
    expect(auth).toBe(
      "Basic " +
        Buffer.from("rzp_test_Bank123:fixture-bank-secret").toString("base64"),
    );
    expect(url.searchParams.get("account_number")).toBe(account);
    return json({
      items: [
        {
          id: "txn_credit",
          account_number: account,
          currency: "INR",
          credit: alterBank ? 5701 : 5700,
          debit: 0,
          created_at: timestamp,
          source: { entity: "bank_transfer", bank_reference: "BANK123456" },
        },
        {
          id: "txn_debit",
          account_number: account,
          currency: "INR",
          credit: 0,
          debit: 2000,
          created_at: timestamp,
          source: { entity: "payout", utr: "DEBIT123" },
        },
      ],
    });
  }
  expect(auth).toBe(
    "Basic " +
      Buffer.from("rzp_test_Gateway123:fixture-api-secret").toString("base64"),
  );
  if (path === "/v1/settlements/recon/combined")
    return json({
      items:
        url.searchParams.get("day") === "31"
          ? recoveryReports
          : url.searchParams.get("day") === "01"
            ? holdReports
            : url.searchParams.get("day") === "02"
              ? releaseReports
              : report,
    });
  if (path === "/v1/settlements/setl_Test")
    return json({
      id: "setl_Test",
      status: "processed",
      amount: 5700,
      utr: "BANK123456",
    });
  if (
    path.startsWith("/v1/settlements/setl_Recovery") ||
    path.startsWith("/v1/settlements/setl_Review") ||
    path.startsWith("/v1/settlements/setl_Hold")
  )
    return json(recoveryTransfers.get(path.split("/").at(-1)!));

  if (path === "/v1/payments/pay_old/refunds/rfnd_old")
    return json({
      id: "rfnd_old",
      payment_id: "pay_old",
      amount: 3000,
      currency: "INR",
      status: "processed",
      receipt: null,
    });
  if (path === "/v1/disputes")
    return json({
      entity: "collection",
      items: [...disputes.values()],
      has_more: false,
    });
  if (path === "/v1/documents") {
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init!.body as FormData).get("purpose")).toBe("dispute_evidence");
    uploads++;
    return json({ id: "doc_Proof1", purpose: "dispute_evidence" });
  }
  const match = /^\/v1\/disputes\/([^/]+)(?:\/(accept|contest))?$/.exec(path);
  if (match) {
    const row = disputes.get(match[1]!)!;
    if (match[2] === "accept") {
      accepts++;
      row.status = "lost";
      row.amount_deducted = row.amount;
    }
    if (match[2] === "contest") {
      expect(init?.method).toBe("PATCH");
      const body = JSON.parse(String(init?.body));
      expect(body.billing_proof).toEqual(["doc_Proof1"]);
      if (body.action === "submit") {
        submits++;
        row.status = "under_review";
      }
    }
    return json(row);
  }
  return json({}, 404);
};
let cookie: string;
const ctx = { tenant, actor: login };
beforeAll(async () => {
  Object.assign(process.env, {
    RAZORPAY_TENANT: tenant,
    RAZORPAY_KEY_ID: "rzp_test_Gateway123",
    RAZORPAY_KEY_SECRET: "fixture-api-secret",
    RAZORPAY_WEBHOOK_SECRET: secret,
    RAZORPAYX_KEY_ID: "rzp_test_Bank123",
    RAZORPAYX_KEY_SECRET: "fixture-bank-secret",
    RAZORPAYX_ACCOUNT_NUMBER: account,
  });
  delete process.env.PUBLIC_DEMO_MODE;
  delete process.env.DEMO_MODE;
  await provision(pool, login, "synthetic-finance-password", tenant, "admin");
  registerAccess(app, pool);
  registerRazorpayRoutes(app, pool, (cfg) => new RazorpayApi(cfg, fakeFetch));
  registerFxRoutes(app, pool);
  await app.ready();
  const session = await app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: { "x-rupeetrace-client": "local" },
    payload: { login, password: "synthetic-finance-password" },
  });
  expect(session.statusCode).toBe(200);
  cookie = String(session.headers["set-cookie"]).split(";")[0]!;
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    await importCsv(client, {
      filename: "offset.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "payment,pay_old,order_old,2026-05-28,5000,0",
        "payment,pay_new,order_new,2026-05-29,10000,0",
      ].join("\n"),
    });
    await runReconciliation(client);
    for (const proposal of await listProposals(client, "pending"))
      await reviewProposal(client, proposal.key, "approved", proposal.evidence);
  });
});
afterAll(async () => {
  for (const key of [
    "RAZORPAY_TENANT",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "RAZORPAYX_KEY_ID",
    "RAZORPAYX_KEY_SECRET",
    "RAZORPAYX_ACCOUNT_NUMBER",
    "DEMO_MODE",
    "PUBLIC_DEMO_MODE",
  ]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  await app.close();
  await pool.end();
});
let requestAddress = "127.0.0.1";
const post = (path: string, payload: object) =>
  app.inject({
    method: "POST",
    url: "/api/v1/razorpay/" + path,
    remoteAddress: requestAddress,
    payload,
    headers: { cookie, "x-rupeetrace-client": "local" },
  });
const get = (path: string) =>
  app.inject({
    url: "/api/v1/razorpay/" + path,
    remoteAddress: requestAddress,
    headers: { cookie },
  });
it("synchronizes independent bank evidence, resolves disputes and atomically posts mixed payout offsets", async () => {
  expect((await get("finance/status")).json()).toMatchObject({
    bankEnabled: true,
    canManage: true,
  });
  const dates = { from: "2026-05-30", to: "2026-05-30" };
  const first = await post("bank/sync", dates);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json()).toEqual({ inserted: 2, credits: 1, received: 2 });
  expect((await post("bank/sync", dates)).json().inserted).toBe(0);
  expect((await get("bank/transactions")).json()).toHaveLength(2);
  alterBank = true;
  expect((await post("bank/sync", dates)).statusCode).toBe(409);
  alterBank = false;
  expect((await post("disputes/sync", {})).json().received).toBe(2);
  expect(
    (
      await post("disputes/disp_loss/respond", {
        action: "accept",
        confirm: "wrong",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post("disputes/disp_loss/respond", {
        action: "accept",
        confirm: "disp_loss",
      })
    ).json().status,
  ).toBe("lost");
  expect(
    (
      await post("disputes/disp_loss/respond", {
        action: "accept",
        confirm: "disp_loss",
      })
    ).statusCode,
  ).toBe(200);
  expect(accepts).toBe(1);
  const proof = {
    name: "invoice.pdf",
    mime: "application/pdf",
    base64: Buffer.from("%PDF-1.4\nfixture").toString("base64"),
  };
  expect(
    (await post("disputes/disp_contest/evidence", { ...proof, base64: "eA==" }))
      .statusCode,
  ).toBe(409);
  const uploaded = await post("disputes/disp_contest/evidence", proof);
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  expect(uploads).toBe(1);
  const contest = {
    action: "draft",
    amount: 900,
    summary: "Delivery evidence",
    proofType: "billing_proof",
    documents: [uploaded.json().id],
  };
  expect(
    (await post("disputes/disp_contest/respond", contest)).json().status,
  ).toBe("open");
  expect(
    (
      await post("disputes/disp_contest/respond", {
        ...contest,
        action: "submit",
      })
    ).json().status,
  ).toBe("under_review");
  expect(submits).toBe(1);
  const raw = JSON.stringify({
    event: "payment.dispute.under_review",
    payload: { dispute: { entity: { id: "disp_contest" } } },
  });
  const signed = () =>
    app.inject({
      method: "POST",
      url: "/api/v1/webhooks/razorpay",
      payload: raw,
      headers: {
        "content-type": "application/json",
        "x-razorpay-event-id": "evt-dispute1",
        "x-razorpay-signature": createHmac("sha256", secret)
          .update(raw)
          .digest("hex"),
      },
    });
  expect((await signed()).statusCode).toBe(200);
  expect((await signed()).json().status).toBe("duplicate");
  const cfg = razorpayConfig()!;
  expect(
    await processRazorpayInbox(pool, cfg, new RazorpayApi(cfg, fakeFetch)),
  ).toEqual({ completed: 1, failed: 0 });
  const input = { date: "2026-05-30", utr: "BANK123456" };
  const preview = await post("offsets/preview", input);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().group.returns).toHaveLength(2);
  expect(
    (await post("offsets/post", { ...input, bankId: "txn_debit" })).statusCode,
  ).toBe(409);
  const posted = await post("offsets/post", { ...input, bankId: "txn_credit" });
  expect(posted.statusCode, posted.body).toBe(200);
  expect(
    (await post("offsets/post", { ...input, bankId: "txn_credit" })).json()
      .journalId,
  ).toBe(posted.json().journalId);
  await withTransaction(pool, ctx, { write: false }, async (client) => {
    const balances = (
      await client.query(
        "SELECT account,net_balance_paise::text AS balance FROM account_balances WHERE account IN ('Bank','Gateway clearing','Processing fees','Unapplied receipts') ORDER BY account",
      )
    ).rows;
    expect(balances).toEqual([
      { account: "Bank", balance: "5700" },
      { account: "Gateway clearing", balance: "5000" },
      { account: "Processing fees", balance: "300" },
      { account: "Unapplied receipts", balance: "-11000" },
    ]);
    const returns = (
      await client.query(
        "SELECT kind,amount_paise::text AS amount,funding_account FROM payment_returns ORDER BY kind",
      )
    ).rows;
    expect(returns).toEqual([
      {
        kind: "chargeback",
        amount: "1000",
        funding_account: "Gateway clearing",
      },
      { kind: "refund", amount: "3000", funding_account: "Gateway clearing" },
    ]);
    const credit = await traceCredit(client, "txn_credit");
    expect(credit.credit.status).toBe("settled");
    const integrity = await verifyIntegrity(client);
    expect(integrity.checks.filter((check) => !check.passed)).toEqual([]);
  });
});

it("posts a won-dispute principal and a standalone fee reversal from independently confirmed credits", async () => {
  const original = disputes.get("disp_loss")!;
  original.status = "won";
  original.amount_deducted = 0;
  const settledAt = Date.parse("2026-05-31T12:00:00+05:30") / 1000;
  const row = {
    currency: "INR",
    settled: true,
    on_hold: false,
    settled_at: settledAt,
    tax: 0,
    type: "adjustment",
    debit: 0,
    fee: 0,
    payment_id: "pay_old",
    dispute_id: "disp_loss",
  };
  recoveryReports.push(
    {
      ...row,
      entity_id: "adj_RecoveryPrincipal",
      settlement_id: "setl_Recovery1",
      settlement_utr: null,
      credit: 1000,
      amount: 1000,
    },
    {
      ...row,
      entity_id: "adj_RecoveryFee",
      settlement_id: "setl_Recovery2",
      settlement_utr: "RECOVERY002",
      credit: 100,
      amount: 100,
    },
    {
      ...row,
      entity_id: "adj_RecoveryDuplicate",
      settlement_id: "setl_Recovery3",
      settlement_utr: "RECOVERY003",
      credit: 100,
      amount: 100,
    },
  );
  recoveryTransfers.set("setl_Recovery1", {
    id: "setl_Recovery1",
    status: "processed",
    amount: 1000,
    utr: "RECOVERY001",
  });
  for (const [id, utr] of [
    ["setl_Recovery2", "RECOVERY002"],
    ["setl_Recovery3", "RECOVERY003"],
  ] as const)
    recoveryTransfers.set(id, { id, utr, status: "processed", amount: 100 });

  await withTransaction(pool, ctx, { write: true }, (client) =>
    importCsv(client, {
      filename: "recoveries.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "bank,rec_bank1,RECOVERY001,2026-05-31,1000,0",
        "bank,rec_bank2,RECOVERY002,2026-05-31,100,0",
        "bank,rec_bank3,RECOVERY003,2026-05-31,100,0",
      ].join("\n"),
    }),
  );
  const first = {
    date: "2026-05-31",
    utr: "RECOVERY001",
    settlementId: "setl_Recovery1",
    bankId: "rec_bank1",
  };
  expect(
    (await post("offsets/preview", { date: first.date, utr: first.utr }))
      .statusCode,
  ).toBe(409);
  recoveryTransfers.get("setl_Recovery1")!.amount = 999;
  expect((await post("offsets/preview", first)).statusCode).toBe(409);
  recoveryTransfers.get("setl_Recovery1")!.amount = 1000;
  const preview = await post("offsets/preview", first);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().group.recoveries).toHaveLength(1);
  const posted = await post("offsets/post", first);
  expect(posted.statusCode, posted.body).toBe(200);
  // Fee reverses after the principal was recovered. Replaying earlier bank credit is still safe.
  original.fee = { amount: 100, currency: "INR", reversed: true };
  expect((await post("offsets/post", first)).json().journalId).toBe(
    posted.json().journalId,
  );
  const fee = await post("offsets/post", {
    date: "2026-05-31",
    utr: "RECOVERY002",
    bankId: "rec_bank2",
  });
  expect(fee.statusCode, fee.body).toBe(200);
  const repeatedCredit = await post("offsets/post", {
    date: "2026-05-31",
    utr: "RECOVERY003",
    bankId: "rec_bank3",
  });
  expect(repeatedCredit.statusCode, repeatedCredit.body).toBe(409);
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    const balances = (
      await client.query(
        "SELECT account,net_balance_paise::text AS balance FROM account_balances WHERE account IN ('Bank','Gateway clearing','Processing fees','Unapplied receipts') ORDER BY account",
      )
    ).rows;
    expect(balances).toEqual([
      { account: "Bank", balance: "6800" },
      { account: "Gateway clearing", balance: "5000" },
      { account: "Processing fees", balance: "200" },
      { account: "Unapplied receipts", balance: "-12000" },
    ]);
    expect(
      (
        await client.query(
          "SELECT returned_paise::text FROM payments WHERE external_id='pay_old'",
        )
      ).rows[0]?.returned_paise,
    ).toBe("3000");
    expect(
      (
        await client.query(
          "SELECT provider_id,principal::text,fee::text FROM gateway_recovery_items ORDER BY provider_id",
        )
      ).rows,
    ).toEqual([
      { provider_id: "adj_RecoveryFee", principal: "0", fee: "100" },
      { provider_id: "adj_RecoveryPrincipal", principal: "1000", fee: "0" },
    ]);
    const credit = await traceCredit(client, "rec_bank1");
    expect(credit.credit.status).toBe("settled");
    expect(credit.recoveries).toHaveLength(1);
    await runReconciliation(client);
    const proposals = await listProposals(client, "pending");
    expect(
      proposals.some(
        (row) =>
          row.evidence.includes("bank/rec_bank1") ||
          row.evidence.includes("bank/rec_bank2"),
      ),
    ).toBe(false);
    const report = await verifyIntegrity(client);
    expect(report.checks.filter((check) => !check.passed)).toEqual([]);
  });
});

it("reconciles unclassified credit and debit adjustments to suspense, then classifies them with controlled immutable reviews", async () => {
  requestAddress = "127.0.0.3";
  const settledAt = Date.parse("2026-05-31T12:00:00+05:30") / 1000;
  const base = {
    currency: "INR",
    settled: true,
    on_hold: false,
    settled_at: settledAt,
    tax: 0,
    fee: 0,
    type: "adjustment",
    settlement_id: "setl_Review1",
    payment_id: null,
    dispute_id: null,
  };
  recoveryReports.push(
    {
      ...base,
      entity_id: "adj_ReviewedCredit",
      settlement_utr: "ADJUST0001",
      credit: 1000,
      debit: 0,
      amount: 1000,
      description: "Provider credit",
    },
    {
      ...base,
      entity_id: "adj_ReviewedDebit",
      settlement_utr: null,
      credit: 0,
      debit: 250,
      amount: 250,
      description: "Provider debit",
    },
  );
  recoveryTransfers.set("setl_Review1", {
    id: "setl_Review1",
    status: "processed",
    amount: 750,
    utr: "ADJUST0001",
  });
  await withTransaction(pool, ctx, { write: true }, (client) =>
    importCsv(client, {
      filename: "adjustment-bank.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "bank,adj_bank,ADJUST0001,2026-05-31,750,0",
      ].join("\n"),
    }),
  );
  const input = { date: "2026-05-31", utr: "ADJUST0001", bankId: "adj_bank" };
  const preview = await post("offsets/preview", input);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().group.adjustments).toHaveLength(2);
  expect((await post("offsets/post", input)).statusCode).toBe(409);
  const posted = await post("offsets/post", {
    ...input,
    confirmAdjustments: true,
  });
  expect(posted.statusCode, posted.body).toBe(200);
  expect(
    (await post("offsets/post", { ...input, confirmAdjustments: true })).json()
      .journalId,
  ).toBe(posted.json().journalId);
  const list = await get("adjustments");
  expect(list.statusCode, list.body).toBe(200);
  expect(list.json().items).toHaveLength(2);
  expect(
    list
      .json()
      .items.every(
        (item: { reviewJournalId: string | null }) =>
          item.reviewJournalId === null,
      ),
  ).toBe(true);
  expect(
    list
      .json()
      .accounts.some((account: { name: string }) => account.name === "Bank"),
  ).toBe(false);
  await withTransaction(pool, ctx, { write: false }, async (client) => {
    expect(
      (
        await client.query(
          "SELECT net_balance_paise::text AS balance FROM account_balances WHERE account='Gateway adjustment suspense'",
        )
      ).rows[0]?.balance,
    ).toBe("-750");
    const credit = await traceCredit(client, "adj_bank");
    expect(credit.credit.status).toBe("settled");
    expect(credit.adjustments).toHaveLength(2);
    expect(
      (await verifyIntegrity(client)).checks.filter((check) => !check.passed),
    ).toEqual([]);
  });
  await provision(
    pool,
    tenant + "-analyst",
    "synthetic-analyst-password",
    tenant,
    "analyst",
  );
  const session = await app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: { "x-rupeetrace-client": "local" },
    payload: {
      login: tenant + "-analyst",
      password: "synthetic-analyst-password",
    },
  });
  const analystCookie = String(session.headers["set-cookie"]).split(";")[0]!;
  const review = {
    account: "Revenue",
    date: "2026-05-31",
    reason: "Verified provider merchant rebate statement",
  };
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/razorpay/adjustments/adj_ReviewedCredit/review",
        payload: review,
        headers: { cookie: analystCookie, "x-rupeetrace-client": "local" },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await post("adjustments/adj_ReviewedCredit/review", {
        ...review,
        account: "Bank",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post("adjustments/adj_ReviewedCredit/review", {
        ...review,
        date: "2026-05-30",
      })
    ).statusCode,
  ).toBe(409);
  const concurrent = await Promise.all([
    post("adjustments/adj_ReviewedCredit/review", review),
    post("adjustments/adj_ReviewedCredit/review", review),
  ]);
  expect(concurrent.map((response) => response.statusCode)).toEqual([200, 200]);
  expect(concurrent[0]!.json().journalId).toBe(concurrent[1]!.json().journalId);
  expect(
    (
      await post("adjustments/adj_ReviewedCredit/review", {
        ...review,
        reason: "Changed classification",
      })
    ).statusCode,
  ).toBe(409);
  const debit = await post("adjustments/adj_ReviewedDebit/review", {
    account: "Processing fees",
    date: "2026-05-31",
    reason: "Verified provider fee debit",
  });
  expect(debit.statusCode, debit.body).toBe(200);
  // Even a direct journal using the reserved event type cannot bypass the deferred control.
  await expect(
    withTransaction(pool, ctx, { write: true }, (client) =>
      postJournal(client, {
        source: "unauthorized-suspense",
        bookedOn: "2026-05-31",
        eventType: "gateway_adjustment",
        legs: [
          { account: "Gateway adjustment suspense", amountPaise: "100" },
          { account: "Bank", amountPaise: "-100" },
        ],
      }),
    ),
  ).rejects.toThrow("Gateway suspense requires");
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    const balances = (
      await client.query(
        "SELECT account,net_balance_paise::text AS balance FROM account_balances WHERE account IN ('Bank','Gateway clearing','Processing fees','Unapplied receipts','Revenue','Gateway adjustment suspense') ORDER BY account",
      )
    ).rows;
    expect(balances).toEqual([
      { account: "Bank", balance: "7550" },
      { account: "Gateway adjustment suspense", balance: "0" },
      { account: "Gateway clearing", balance: "5000" },
      { account: "Processing fees", balance: "450" },
      { account: "Revenue", balance: "-1000" },
      { account: "Unapplied receipts", balance: "-12000" },
    ]);
    const detail = await traceCredit(client, "adj_bank");
    expect(
      detail.adjustments.every(
        (row: { account: string | null }) => row.account !== null,
      ),
    ).toBe(true);
    await runReconciliation(client);
    expect(
      (await listProposals(client, "pending")).some((row) =>
        row.evidence.includes("bank/adj_bank"),
      ),
    ).toBe(false);
    expect(
      (await verifyIntegrity(client)).checks.filter((check) => !check.passed),
    ).toEqual([]);
  });
});

it("reserves a temporary dispute deduction and releases or resolves it using verified provider outcomes", async () => {
  requestAddress = "127.0.0.4";
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    await importCsv(client, {
      filename: "holds.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "payment,pay_holdfund,order_holdfund,2026-05-31,2000,0",
        "payment,pay_holdfund2,order_holdfund2,2026-05-31,1000,0",
        "bank,hold_bank1,HOLD123456,2026-06-01,1350,0",
        "bank,hold_bank2,HOLD123457,2026-06-01,580,0",
        "bank,hold_release,HOLDREC123,2026-06-02,550,0",
      ].join("\n"),
    });
    await runReconciliation(client);
    for (const proposal of (await listProposals(client, "pending")).filter(
      (row) => row.key.startsWith("book/"),
    ))
      await reviewProposal(client, proposal.key, "approved", proposal.evidence);
  });
  const common = {
    currency: "INR",
    settled: true,
    on_hold: false,
    settled_at: Date.parse("2026-06-01T12:00:00+05:30") / 1000,
    tax: 0,
  };
  for (const [suffix, principal, fee, gross, payoutFee, utr, id] of [
    ["", 500, 50, 2000, 100, "HOLD123456", "disp_hold"],
    ["2", 400, 0, 1000, 20, "HOLD123457", "disp_holdloss"],
  ] as const) {
    const settlementId = "setl_Hold" + (suffix || "1");
    disputes.set(id, {
      id,
      payment_id: "pay_old",
      amount: principal,
      currency: "INR",
      status: "open",
      phase: "chargeback",
      respond_by: Math.floor(Date.now() / 1000) + 86400,
      reason_code: "fraud",
      amount_deducted: principal,
      deduct_at_onset: true,
      fee: { amount: fee, currency: "INR", reversed: false },
    });
    holdReports.push({
      ...common,
      settlement_id: settlementId,
      settlement_utr: utr,
      entity_id: "pay_holdfund" + suffix,
      type: "payment",
      amount: gross,
      credit: gross - payoutFee,
      debit: 0,
      fee: payoutFee,
    });
    holdReports.push({
      ...common,
      settlement_id: settlementId,
      settlement_utr: utr,
      entity_id: "adj_Hold" + (suffix || "1"),
      type: "adjustment",
      amount: principal,
      credit: 0,
      debit: principal + fee,
      fee,
      payment_id: "pay_old",
      dispute_id: id,
    });
    recoveryTransfers.set(settlementId, {
      id: settlementId,
      status: "processed",
      amount: gross - payoutFee - principal - fee,
      utr,
    });
  }
  for (const [utr, bankId] of [
    ["HOLD123456", "hold_bank1"],
    ["HOLD123457", "hold_bank2"],
  ]) {
    const response = await post("offsets/post", {
      date: "2026-06-01",
      utr,
      bankId,
    });
    expect(response.statusCode, response.body).toBe(200);
  }
  const holds = await get("holds");
  expect(holds.json()).toHaveLength(2);
  await withTransaction(pool, ctx, { write: false }, async (client) => {
    expect(
      (
        await client.query(
          "SELECT held_paise::text FROM payments WHERE external_id='pay_old'",
        )
      ).rows[0]?.held_paise,
    ).toBe("900");
    expect(
      (await verifyIntegrity(client)).checks.filter((check) => !check.passed),
    ).toEqual([]);
  });
  const won = disputes.get("disp_hold")!;
  won.status = "won";
  won.amount_deducted = 0;
  won.fee = { amount: 50, currency: "INR", reversed: true };
  releaseReports.push({
    ...common,
    settled_at: Date.parse("2026-06-02T12:00:00+05:30") / 1000,
    settlement_id: "setl_HoldRelease",
    settlement_utr: "HOLDREC123",
    entity_id: "adj_HoldRelease",
    type: "adjustment",
    amount: 550,
    credit: 550,
    debit: 0,
    fee: 0,
    payment_id: "pay_old",
    dispute_id: "disp_hold",
  });
  recoveryTransfers.set("setl_HoldRelease", {
    id: "setl_HoldRelease",
    status: "processed",
    amount: 550,
    utr: "HOLDREC123",
  });
  const release = await post("offsets/post", {
    date: "2026-06-02",
    utr: "HOLDREC123",
    bankId: "hold_release",
  });
  expect(release.statusCode, release.body).toBe(200);
  disputes.get("disp_holdloss")!.status = "lost";
  const loss = await post("holds/disp_holdloss/loss", {
    date: "2026-06-03",
    confirm: "disp_holdloss",
  });
  expect(loss.statusCode, loss.body).toBe(200);
  await withTransaction(pool, ctx, { write: false }, async (client) => {
    expect(
      (
        await client.query(
          "SELECT held_paise::text,returned_paise::text FROM payments WHERE external_id='pay_old'",
        )
      ).rows[0],
    ).toEqual({ held_paise: "0", returned_paise: "3400" });
    expect(
      (await verifyIntegrity(client)).checks.filter((check) => !check.passed),
    ).toEqual([]);
  });
});

it("books foreign invoices and exact partial INR settlements with realized FX differences", async () => {
  requestAddress = "127.0.0.5";
  const fxPost = (path: string, payload: object) =>
    app.inject({
      method: "POST",
      url: "/api/v1/fx/" + path,
      headers: { cookie, "x-rupeetrace-client": "local" },
      remoteAddress: requestAddress,
      payload,
    });
  const bankImport = await withTransaction(
    pool,
    ctx,
    { write: true },
    (client) =>
      importCsv(client, {
        filename: "fx-bank.csv",
        autoReconcile: false,
        csv: [
          "kind,id,reference,date,amount_paise,fee_paise",
          "bank,fx_bank1,FXBANK111,2026-06-01,42500,0",
          "bank,fx_bank2,FXBANK222,2026-06-02,40500,0",
        ].join("\n"),
      }),
  );
  const id = randomUUID(),
    invoice = {
      id,
      reference: "USD-INVOICE-1",
      currency: "USD",
      foreignMinor: "1000",
      quoteNumerator: "83",
      quoteDenominator: "1",
      quoteSource: "Verified invoice-date quote",
      date: "2026-05-31",
    };
  const booked = await fxPost("invoices", invoice);
  expect(booked.statusCode, booked.body).toBe(200);
  expect((await fxPost("invoices", invoice)).json().journalId).toBe(
    booked.json().journalId,
  );
  const first = {
    id: randomUUID(),
    bankId: "fx_bank1",
    foreignMinor: "500",
    feePaise: "100",
    evidenceReference: "FX conversion statement 1",
  };
  const settled = await fxPost("invoices/" + id + "/settlements", first);
  expect(settled.statusCode, settled.body).toBe(200);
  const second = {
    id: randomUUID(),
    bankId: "fx_bank2",
    foreignMinor: "500",
    feePaise: "100",
    evidenceReference: "FX conversion statement 2",
  };
  const final = await fxPost("invoices/" + id + "/settlements", second);
  expect(final.statusCode, final.body).toBe(200);
  await expect(
    withTransaction(pool, ctx, { write: true }, (client) =>
      rollbackImportBatch(client, bankImport.batchId),
    ),
  ).rejects.toThrow("already has posted ledger or subledger activity");
  await expect(
    withTransaction(pool, ctx, { write: true }, (client) =>
      client.query(
        "INSERT INTO rolled_back_evidence(kind,external_id,batch_id) VALUES('bank','fx_bank1',$1)",
        [bankImport.batchId],
      ),
    ),
  ).rejects.toThrow("Cannot invalidate bank evidence used for FX settlement");
  await expect(
    withTransaction(
      pool,
      ctx,
      { write: true, isolation: "REPEATABLE READ" },
      (client) =>
        client.query(
          "INSERT INTO rolled_back_evidence(kind,external_id,batch_id) VALUES('bank','fx_bank1',$1)",
          [bankImport.batchId],
        ),
    ),
  ).rejects.toThrow("Bank evidence rollback requires READ COMMITTED");
  expect(
    (
      await fxPost("invoices/" + id + "/settlements", {
        ...second,
        id: randomUUID(),
      })
    ).statusCode,
  ).toBe(409);
  await withTransaction(pool, ctx, { write: false }, async (client) => {
    expect(
      (
        await client.query(
          "SELECT account,net_balance_paise::text AS balance FROM account_balances WHERE account IN ('FX receivables','Realized FX gain','Realized FX loss') ORDER BY account",
        )
      ).rows,
    ).toEqual([
      { account: "FX receivables", balance: "0" },
      { account: "Realized FX gain", balance: "-1100" },
      { account: "Realized FX loss", balance: "900" },
    ]);
    expect(
      (await verifyIntegrity(client)).checks.filter((check) => !check.passed),
    ).toEqual([]);
  });
});

it("shares rate tokens across instances and claims automatic synchronization once across concurrent schedulers", async () => {
  const stores = [
    new PostgresRateLimitStore(pool),
    new PostgresRateLimitStore(pool),
  ];
  const key = "fixture-" + randomUUID(),
    rule = { prefix: "test", capacity: 8, refillPerSec: 0.01 };
  const decisions = await Promise.all(
    Array.from({ length: 16 }, (_, i) => stores[i % 2]!.consume(key, rule)),
  );
  expect(decisions.filter((row) => row.allowed)).toHaveLength(8);
  const env = {
    ...process.env,
    RAZORPAY_SYNC_ENABLED: "true",
    RAZORPAY_SYNC_FROM: "2026-05-30",
  };
  const results = await Promise.all([
    runGatewaySyncCycle(pool, (cfg) => new RazorpayApi(cfg, fakeFetch), env),
    runGatewaySyncCycle(pool, (cfg) => new RazorpayApi(cfg, fakeFetch), env),
  ]);
  expect(results.reduce((total, row) => total + row.completed, 0)).toBe(3);
  expect(results.reduce((total, row) => total + row.failed, 0)).toBe(0);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM gateway_sync_state WHERE tenant=$1 AND last_success IS NOT NULL AND lease_token IS NULL",
        [tenant],
      )
    ).rows[0]?.count,
  ).toBe(3);
});

it("shrinks dense bank windows without advancing past an oversized day", async () => {
  const config = razorpayBankConfig()!;
  const ends: number[] = [];
  const api = new RazorpayApi(config, async (input) => {
    const url = new URL(String(input));
    const from = Number(url.searchParams.get("from"));
    const to = Number(url.searchParams.get("to"));
    if (url.searchParams.get("skip") === "0") ends.push(to);
    const items =
      to - from < 86400
        ? []
        : Array.from({ length: 100 }, (_, i) => ({
            id: "txn_" + i,
            account_number: account,
            currency: "INR",
            credit: 100,
            debit: 0,
            created_at: from,
            source: { entity: "bank_transfer" },
          }));
    return Response.json({ items });
  });
  const result = await fetchBankWindow(
    api,
    account,
    "2026-05-30",
    "2026-06-01",
  );
  expect(result.through).toBe("2026-05-30");
  expect(ends).toHaveLength(3);
  expect(new Set(ends).size).toBe(3);
  const next = await fetchBankWindow(
    api,
    account,
    "2026-05-30",
    "2026-06-01",
    "2026-05-31",
  );
  expect(next.through).toBe("2026-06-01");
  const dense = new RazorpayApi(config, async () =>
    Response.json({
      items: Array.from({ length: 100 }, (_, i) => ({
        id: "txn_" + i,
        account_number: account,
        currency: "INR",
        credit: 100,
        debit: 0,
        created_at: timestamp,
        source: { entity: "bank_transfer" },
      })),
    }),
  );
  await expect(
    fetchBankWindow(dense, account, "2026-05-30", "2026-05-30"),
  ).rejects.toBeInstanceOf(BankWindowTooLarge);
});
