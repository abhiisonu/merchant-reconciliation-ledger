import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  ensureAccounts,
  importCsv,
  listProposals,
  recordPaymentReturn,
  reviewProposal,
  runReconciliation,
  verifyIntegrity,
} from "@rupeetrace/application";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import {
  processRazorpayInbox,
  registerRazorpayRoutes,
} from "./routes/razorpayRoutes.js";
import { RazorpayApi, razorpayConfig } from "./razorpay.js";
import { isolatedTestDatabaseUrl } from "./testDatabase.js";

const pool = createPgPool(isolatedTestDatabaseUrl());
const app = buildApp(pool);
const tenant = "rzp-" + randomUUID().slice(0, 8),
  login = tenant + "-admin",
  outsider = tenant + "-other";
const secret = "synthetic-webhook-secret";
const links = new Map<string, Record<string, unknown>>();
const refunds = new Map<string, Record<string, unknown>>();
let createCount = 0,
  refundCount = 0,
  loseCreateResponse = false,
  loseRefundResponse = false;
const payment = {
  id: "pay_Example1",
  order_id: "order_Example1",
  amount: 10000,
  currency: "INR",
  status: "captured",
  created_at: 1780000000,
};
const mockFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input)),
    path = url.pathname;
  expect(url.origin).toBe("https://api.razorpay.com");
  expect(new Headers(init?.headers).get("Authorization")).toMatch(/^Basic /);
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status });
  if (path === "/v1/payment_links/" && init?.method === "GET")
    return json({
      payment_links: [...links.values()].filter(
        (row) =>
          row.reference_id === url.searchParams.get("reference_id") ||
          (Array.isArray(row.payments) &&
            row.payments.some(
              (payment: { payment_id: string }) =>
                payment.payment_id === url.searchParams.get("payment_id"),
            )),
      ),
    });
  if (path === "/v1/payment_links" && init?.method === "POST") {
    if (
      [...links.values()].some(
        (link) => link.reference_id === body.reference_id,
      )
    )
      return json({}, 400);
    createCount++;
    const id = "plink_Example" + createCount;
    const row = {
      id,
      reference_id: body.reference_id,
      amount: body.amount,
      amount_paid: 0,
      currency: "INR",
      status: "created",
      short_url: "https://rzp.io/rzp/" + id,
      payments: null,
    };
    links.set(id, row);
    if (loseCreateResponse) {
      loseCreateResponse = false;
      throw new Error("Synthetic lost response");
    }
    return json(row);
  }
  if (path.endsWith("/cancel")) {
    const row = links.get(path.split("/")[3]!)!;
    row.status = "cancelled";
    return json(row);
  }
  if (path.startsWith("/v1/payment_links/"))
    return json(
      links.get(path.split("/")[3]!) ?? {},
      links.has(path.split("/")[3]!) ? 200 : 404,
    );
  if (path === "/v1/payments/pay_Example1") return json(payment);
  if (path === "/v1/payments/pay_Example1/refund") {
    const key = new Headers(init?.headers).get("X-Refund-Idempotency")!;
    expect(key).toBe(body.receipt);
    let row = refunds.get(key);
    if (!row) {
      refundCount++;
      row = {
        id: "rfnd_Example" + refundCount,
        payment_id: payment.id,
        currency: "INR",
        amount: body.amount,
        status: "pending",
        receipt: key,
      };
      refunds.set(key, row);
    }
    if (loseRefundResponse) {
      loseRefundResponse = false;
      throw new Error("Synthetic lost refund response");
    }
    return json(row);
  }
  if (path === "/v1/payments/pay_Example1/refunds")
    return json({ items: [...refunds.values()] });
  if (path.startsWith("/v1/payments/pay_Example1/refunds/"))
    return json(
      [...refunds.values()].find((row) => row.id === path.split("/").at(-1)) ??
        {},
      200,
    );
  if (path === "/v1/settlements/recon/combined")
    return json({ items: [{ entity_id: payment.id, type: "payment" }] });
  return json({}, 404);
};
let cookie: string, otherCookie: string, analystCookie: string;
const originalEnv = { ...process.env };
beforeAll(async () => {
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: "rzp_test_Example123",
    RAZORPAY_KEY_SECRET: "synthetic-api-secret",
    RAZORPAY_WEBHOOK_SECRET: secret,
    RAZORPAY_TENANT: tenant,
  });
  delete process.env.PUBLIC_DEMO_MODE;
  delete process.env.DEMO_MODE;
  await provision(pool, login, "synthetic-password-1", tenant, "admin");
  await provision(pool, outsider, "synthetic-password-2", outsider, "admin");
  await provision(
    pool,
    tenant + "-analyst",
    "synthetic-password-3",
    tenant,
    "analyst",
  );
  registerAccess(app, pool);
  registerRazorpayRoutes(app, pool, (cfg) => new RazorpayApi(cfg, mockFetch));
  await app.ready();
  async function signin(login: string, password: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login, password },
    });
    expect(res.statusCode).toBe(200);
    return String(res.headers["set-cookie"]).split(";")[0]!;
  }
  cookie = await signin(login, "synthetic-password-1");
  otherCookie = await signin(outsider, "synthetic-password-2");
  analystCookie = await signin(tenant + "-analyst", "synthetic-password-3");
});
afterAll(async () => {
  for (const key of [
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "RAZORPAY_TENANT",
    "PUBLIC_DEMO_MODE",
    "DEMO_MODE",
  ]) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  await app.close();
  await pool.end();
});
const post = (path: string, payload: object, session = cookie) =>
  app.inject({
    method: "POST",
    url: "/api/v1/razorpay/" + path,
    headers: { cookie: session, "x-rupeetrace-client": "local" },
    payload,
  });
async function webhook(
  event: string,
  payload: object,
  id: string,
  valid = true,
) {
  const raw = JSON.stringify({ event, payload });
  return app.inject({
    method: "POST",
    url: "/api/v1/webhooks/razorpay",
    headers: {
      "content-type": "application/json",
      "x-razorpay-event-id": id,
      "x-razorpay-signature": createHmac("sha256", valid ? secret : "wrong")
        .update(raw)
        .digest("hex"),
    },
    payload: raw,
  });
}
it("recovers creation and refund responses; verifies capture, replay, tenant scope, and settlement download", async () => {
  expect(razorpayConfig()?.mode).toBe("test");
  expect(
    razorpayConfig({ ...process.env, PUBLIC_DEMO_MODE: "true" }),
  ).toBeUndefined();
  expect(
    razorpayConfig({
      ...process.env,
      RAZORPAY_KEY_ID: "rzp_live_abc",
      RAZORPAY_ALLOW_LIVE: "false",
    }),
  ).toBeUndefined();
  const id = randomUUID(),
    body = { id, amountPaise: 10000, description: "Invoice collection" };
  expect((await post("links", body, otherCookie)).statusCode).toBe(503);
  expect((await post("links", body, analystCookie)).statusCode).toBe(403);
  loseCreateResponse = true;
  const first = await post("links", body);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().status).toBe("created");
  expect((await post("links", body)).statusCode).toBe(200);
  expect(createCount).toBe(1);
  expect(
    (await post("links", { ...body, amountPaise: 20000 })).statusCode,
  ).toBe(409);
  const provider = first.json().provider_id;
  const remote = links.get(provider)!;
  remote.status = "paid";
  remote.amount_paid = 10000;
  remote.payments = [{ payment_id: payment.id }];
  const event = {
    payment_link: { entity: { id: provider, reference_id: id } },
  };
  expect(
    (await webhook("payment_link.paid", event, "evt-capture", false))
      .statusCode,
  ).toBe(401);
  expect(
    (await webhook("refund.processed", {}, "evt-malformed")).statusCode,
  ).toBe(400);
  // Simulate an independently initiated refund arriving before the payment notification.
  refunds.set("external-refund", {
    id: "rfnd_External",
    payment_id: payment.id,
    currency: "INR",
    amount: 1000,
    status: "processed",
    receipt: null,
  });
  const early = await webhook(
    "refund.processed",
    { refund: { entity: { id: "rfnd_External", payment_id: payment.id } } },
    "evt-early-refund",
  );
  expect(early.statusCode, early.body).toBe(200);
  const cfg = razorpayConfig()!;
  const inboxApi = new RazorpayApi(cfg, mockFetch);
  const failed = await processRazorpayInbox(
    pool,
    cfg,
    new RazorpayApi(cfg, async () => {
      throw new Error("simulated transport outage");
    }),
  );
  expect(failed).toEqual({ completed: 0, failed: 1 });
  expect(
    (
      await pool.query(
        "SELECT status,attempts FROM razorpay_events WHERE tenant=$1 AND id='evt-early-refund'",
        [tenant],
      )
    ).rows[0],
  ).toEqual({ status: "pending", attempts: 1 });
  const status = await app.inject({
    url: "/api/v1/razorpay/webhook-status",
    headers: { cookie },
  });
  expect(status.statusCode).toBe(200);
  expect(status.json()).toMatchObject({ pending: 1, retrying: 1 });
  expect((await webhook("refund.processed",{refund:{entity:{id:"rfnd_External",payment_id:payment.id}}},"evt-terminal-retry")).statusCode).toBe(200);
  await pool.query("UPDATE razorpay_events SET attempts=7 WHERE tenant=$1 AND id='evt-terminal-retry'",[tenant]);
  expect(await processRazorpayInbox(pool,cfg,new RazorpayApi(cfg,async()=>{throw new Error("simulated transport outage");}))).toEqual({completed:0,failed:1});
  expect((await pool.query("SELECT status,attempts,last_error FROM razorpay_events WHERE tenant=$1 AND id='evt-terminal-retry'",[tenant])).rows[0]).toEqual({status:"dead_letter",attempts:8,last_error:"processing_failure"});
  expect(
    (
      await app.inject({
        url: "/api/v1/razorpay/webhook-status",
        headers: { cookie: analystCookie },
      })
    ).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE razorpay_events SET next_at=now() WHERE tenant=$1 AND id='evt-early-refund'",
    [tenant],
  );
  const processors = await Promise.all([
    processRazorpayInbox(pool, cfg, inboxApi),
    processRazorpayInbox(pool, cfg, inboxApi),
  ]);
  expect(processors.reduce((sum, result) => sum + result.completed, 0)).toBe(1);
  expect(
    (
      await pool.query(
        "SELECT status,payload FROM razorpay_events WHERE tenant=$1 AND id='evt-early-refund'",
        [tenant],
      )
    ).rows[0],
  ).toEqual({ status: "completed", payload: null });
  expect((await post("links/" + id + "/sync", {})).json().status).toBe("paid");
  const capture = await webhook("payment_link.paid", event, "evt-capture");
  expect(capture.statusCode, capture.body).toBe(200);
  expect(
    (await webhook("payment_link.paid", event, "evt-capture")).json().status,
  ).toBe("duplicate");
  expect(
    (await webhook("payment_link.expired", event, "evt-capture")).statusCode,
  ).toBe(409);
  expect(await processRazorpayInbox(pool, cfg, inboxApi)).toEqual({
    completed: 1,
    failed: 0,
  });
  expect((await post("links/" + id + "/sync", {})).json().status).toBe("paid");
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM evidence WHERE tenant=$1 AND external_id=$2",
        [tenant, payment.id],
      )
    ).rows[0]?.count,
  ).toBe(1);
  const ctx = { tenant, actor: login };
  const captureDate = new Date((payment.created_at + 19800) * 1000)
    .toISOString()
    .slice(0, 10);
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    await ensureAccounts(client);
    await importCsv(client, {
      filename: "settlement.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        `payment,${payment.id},${payment.order_id},${captureDate},10000,0`,
        "payout,SETTLE-1,pay_Example1,2026-05-30,10000,200",
        "bank,BANK-1,SETTLE-1,2026-05-30,9800,0",
      ].join("\n"),
    });
    for (const prefix of ["book/", "settle/"]) {
      await runReconciliation(client);
      const proposals = await listProposals(client, "pending");
      const proposal = proposals.find((row) => row.key.startsWith(prefix));
      expect(proposal, prefix).toBeDefined();
      await reviewProposal(
        client,
        proposal!.key,
        "approved",
        proposal!.evidence,
      );
    }
    const settled = (
      await client.query(
        "SELECT count(*)::int AS count FROM settlements WHERE payment_external_id=$1",
        [payment.id],
      )
    ).rows[0];
    expect(settled?.count).toBe(1);
  });
  const refundId = randomUUID();
  loseRefundResponse = true;
  expect(
    (
      await post("links/" + id + "/refunds", {
        id: refundId,
        amountPaise: 4000,
      })
    ).statusCode,
  ).toBe(200);
  expect((await post("refunds/" + refundId + "/sync", {})).statusCode).toBe(
    200,
  );
  expect(refundCount).toBe(1);
  expect(
    (
      await post("links/" + id + "/refunds", {
        id: randomUUID(),
        amountPaise: 7000,
      })
    ).statusCode,
  ).toBe(409);
  const remoteRefund = refunds.get(refundId)!;
  remoteRefund.status = "processed";
  expect(
    (
      await webhook(
        "refund.processed",
        { refund: { entity: { id: remoteRefund.id, payment_id: payment.id } } },
        "evt-refund",
      )
    ).statusCode,
  ).toBe(200);
  expect(await processRazorpayInbox(pool, cfg, inboxApi)).toEqual({
    completed: 1,
    failed: 0,
  });
  const list = await app.inject({
    url: "/api/v1/razorpay/links",
    headers: { cookie },
  });
  expect(list.json().refunds).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ status: "processed", amount: "4000" }),
      expect.objectContaining({ status: "processed", amount: "1000" }),
    ]),
  );
  await withTransaction(pool, ctx, { write: true }, async (client) => {
    const row = (
      await client.query<{ id: string; returned_paise: string }>(
        "SELECT id,returned_paise::text FROM payments WHERE external_id=$1",
        [payment.id],
      )
    ).rows[0]!;
    // A processed provider refund is not independent evidence of a bank debit.
    expect(row.returned_paise).toBe("0");
    await recordPaymentReturn(client, {
      paymentId: row.id,
      kind: "refund",
      reference: "BANK-DEBIT-1",
      amountPaise: "4000",
      feePaise: "0",
      date: "2026-05-31",
      reason: `Verified bank debit for ${remoteRefund.id}`,
    });
    const check = await verifyIntegrity(client);
    expect(check.checks.every((item) => item.passed)).toBe(true);
  });
  const report = await app.inject({
    url: "/api/v1/razorpay/settlements?date=2026-05-29",
    headers: { cookie },
  });
  expect(report.statusCode).toBe(200);
  expect(report.json().count).toBe(1);
  const competingRefunds = await Promise.all(
    [1, 2].map(() =>
      post("links/" + id + "/refunds", { id: randomUUID(), amountPaise: 3000 }),
    ),
  );
  expect(
    competingRefunds.map((response) => response.statusCode).sort(),
  ).toEqual([200, 409]);
  const second = randomUUID();
  const concurrentLink = {
    id: second,
    amountPaise: 100,
    description: "Cancel",
  };
  const concurrent = await Promise.all([
    post("links", concurrentLink),
    post("links", concurrentLink),
  ]);
  expect(concurrent.map((response) => response.statusCode)).toEqual([200, 200]);
  expect(concurrent[0]!.json().provider_id).toBe(
    concurrent[1]!.json().provider_id,
  );
  expect(createCount).toBe(2);
  expect((await post("links/" + second + "/cancel", {})).json().status).toBe(
    "cancelled",
  );
});
