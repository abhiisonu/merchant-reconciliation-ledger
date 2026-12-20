import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgPool } from "@rupeetrace/database";
import { provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import { InMemoryLruRateLimitStore } from "./rateLimit.js";
import { registerApiRoutes } from "./routes.js";
import { registerWorkbench } from "./workbench.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace";

const SECRET = "test-webhook-secret-9988";

function signBody(body: string, tsSec: number, secret = SECRET): string {
  return createHmac("sha256", secret).update(`${tsSec}.${body}`).digest("hex");
}

describe("Webhooks, Streaming CSV Export & Rate-Limit LRU", () => {
  const pool = createPgPool(DATABASE_URL);
  const app = buildApp(pool);
  const prevTenant = process.env.WEBHOOK_TENANT;
  const prevSecret = process.env.WEBHOOK_SECRET;

  const runId = randomUUID().slice(0, 8);
  const tenant = `wh-${runId}`;
  const login = `wh-usr-${runId}`;

  beforeAll(async () => {
    process.env.WEBHOOK_TENANT = tenant;
    process.env.WEBHOOK_SECRET = SECRET;
    await provision(pool, login, "strong-synth-pass-1", tenant, "admin");
    registerAccess(app, pool);
    registerApiRoutes(app, pool);
    registerWorkbench(app, pool);
    await app.ready();
  });

  afterAll(async () => {
    if (prevTenant === undefined) delete process.env.WEBHOOK_TENANT;
    else process.env.WEBHOOK_TENANT = prevTenant;
    if (prevSecret === undefined) delete process.env.WEBHOOK_SECRET;
    else process.env.WEBHOOK_SECRET = prevSecret;
    await app.close();
    await pool.end();
  });

  it("enforces HMAC-SHA256 signature, replay window, and idempotent event deduplication", async () => {
    const eventId = `evt_${Date.now()}`;
    const extId = `PAY-WH-${Date.now()}`;
    const payload = JSON.stringify({
      provider: "razorpay",
      eventId,
      eventType: "payout.settled",
      externalId: extId,
      reference: `UTR-${Date.now()}`,
      businessDate: "2026-12-18",
      amountPaise: "250000",
      feePaise: "5000",
    });
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Tampered signature -> 401
    const badSig = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/gateway",
      headers: {
        "content-type": "application/json",
        "x-rupeetrace-tenant": tenant,
        "x-rupeetrace-timestamp": String(nowSec),
        "x-rupeetrace-signature": "0".repeat(64),
      },
      payload,
    });
    expect(badSig.statusCode).toBe(401);

    // 2. Stale timestamp (> 300s) -> 401
    const staleTs = nowSec - 600;
    const expired = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/gateway",
      headers: {
        "content-type": "application/json",
        "x-rupeetrace-tenant": tenant,
        "x-rupeetrace-timestamp": String(staleTs),
        "x-rupeetrace-signature": signBody(payload, staleTs),
      },
      payload,
    });
    expect(expired.statusCode).toBe(401);

    const redirected = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/gateway",
      headers: {
        "content-type": "application/json",
        "x-rupeetrace-tenant": tenant + "-other",
        "x-rupeetrace-timestamp": String(nowSec),
        "x-rupeetrace-signature": signBody(payload, nowSec),
      },
      payload,
    });
    expect(redirected.statusCode).toBe(403);

    // 3. Valid signed webhook -> 201 processed
    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/gateway",
      headers: {
        "content-type": "application/json",
        "x-rupeetrace-tenant": tenant,
        "x-rupeetrace-timestamp": String(nowSec),
        "x-rupeetrace-signature": signBody(payload, nowSec),
      },
      payload,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({
      status: "processed",
      provider: "razorpay",
      eventId,
      evidenceExternalId: extId,
    });

    // 4. Duplicate delivery -> 200 duplicate without side effects
    const dup = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/gateway",
      headers: {
        "content-type": "application/json",
        "x-rupeetrace-tenant": tenant,
        "x-rupeetrace-timestamp": String(nowSec),
        "x-rupeetrace-signature": signBody(payload, nowSec),
      },
      payload,
    });
    expect(dup.statusCode).toBe(200);
    expect(dup.json()).toMatchObject({ status: "duplicate", eventId });
  });

  it("serializes duplicate deliveries and rejects changed payloads and conflicting evidence", async () => {
    const eventId = randomUUID();
    const externalId = randomUUID();
    const send = (id: string, amountPaise: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const payload = JSON.stringify({
        provider: "processor", eventId: id, externalId, eventType: "bank.credit",
        reference: "Bank-1", businessDate: "2026-12-18", amountPaise,
      });
      return app.inject({
        method: "POST", url: "/api/v1/webhooks/gateway",
        headers: {
          "content-type": "application/json",
          "x-rupeetrace-tenant": tenant,
          "x-rupeetrace-timestamp": String(ts),
          "x-rupeetrace-signature": signBody(payload, ts),
        },
        payload,
      });
    };
    expect((await send(eventId, "0121")).statusCode).toBe(400);
    const deliveries = await Promise.all([send(eventId, "121"), send(eventId, "121")]);
    expect(deliveries.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect((await send(eventId, "122")).statusCode).toBe(409);
    const retry = randomUUID();
    expect((await send(retry, "122")).statusCode).toBe(409);
    expect((await send(retry, "121")).json()).toMatchObject({ status: "duplicate", evidenceExternalId: externalId });
    const counts = await pool.query(
      `SELECT (SELECT count(*) FROM evidence WHERE tenant=$1 AND external_id=$2 AND amount=121) AS receipts,
              (SELECT count(*) FROM audit_events WHERE tenant=$1 AND entity_id=$3 AND action='webhook.processed') AS events`,
      [tenant, externalId, "bank/" + externalId],
    );
    expect(counts.rows[0]).toEqual({ receipts: "1", events: "1" });
  });

  async function sessionHeaders() {
    const signedIn = await app.inject({
      method: "POST", url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login, password: "strong-synth-pass-1" },
    });
    expect(signedIn.statusCode).toBe(200);
    return { cookie: String(signedIn.headers["set-cookie"]).split(";")[0]!, "x-rupeetrace-client": "local" };
  }

  it("accepts payout fees only and keeps long gateway bank IDs accessible", async () => {
    const externalId = "ref:/" + "a".repeat(115);
    const send = (eventType: string, feePaise: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const payload = JSON.stringify({
        provider: "processor", eventId: randomUUID(), externalId, eventType,
        reference: "Bank-2", businessDate: "2026-12-18", amountPaise: "121", feePaise,
      });
      return app.inject({
        method: "POST", url: "/api/v1/webhooks/gateway", payload,
        headers: {
          "content-type": "application/json", "x-rupeetrace-tenant": tenant,
          "x-rupeetrace-timestamp": String(ts), "x-rupeetrace-signature": signBody(payload, ts),
        },
      });
    };
    for (const type of ["payment.captured", "bank.credit"]) {
      expect((await send(type, "1")).statusCode).toBe(400);
      expect((await send(type, "0")).statusCode).toBe(201);
    }
    const headers = await sessionHeaders();
    const url = "/api/v1/credits/" + encodeURIComponent(externalId);
    const detail = await app.inject({ url, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().credit.id).toBe(externalId);
    const settlement = await app.inject({
      method: "POST", url: url + "/settle", headers,
      payload: { payout: externalId, reason: "No eligible payout" },
    });
    expect(settlement.statusCode).toBe(409);
  });

  it("round trips Unicode journal cursors and rejects invalid periods and out-of-range IDs", async () => {
    const headers = await sessionHeaders();
    const journal = "/api/v1/ledger/journals";
    for (const period of ["0000-01", "2026-00", "2026-13"]) {
      const result = await app.inject({
        method: "POST", url: "/api/v1/periods/" + period + "/status", headers, payload: { status: "closed" },
      });
      expect(result.statusCode).toBe(400);
    }
    expect((await app.inject({ url: journal + "/9223372036854775808", headers })).statusCode).toBe(400);
    const names = ["A", "B"].map(letter => letter + "\u0915".repeat(50));
    for (const [index, name] of names.entries()) {
      const result = await app.inject({
        method: "POST", url: "/api/v1/accounts", headers,
        payload: { code: "TEST" + index, name, accountType: "asset", normalBalance: "debit" },
      });
      expect(result.statusCode).toBe(201);
    }
    const posted = await app.inject({
      method: "POST", url: journal, headers,
      payload: {
        source: "cursor-round-trip", bookedOn: "2026-12-18",
        legs: names.map((account, i) => ({ account, amountPaise: i ? "-1" : "1" })),
      },
    });
    expect(posted.statusCode).toBe(201);
    const page = journal + "?limit=1";
    const first = (await app.inject({ url: page, headers })).json();
    expect(first.nextCursor.length).toBeGreaterThan(128);
    const second = await app.inject({ url: page + "&cursor=" + first.nextCursor, headers });
    expect(second.statusCode).toBe(200);
    expect([first.items[0].account, second.json().items[0].account].sort()).toEqual(names);
  });

  it("streams ledger CSV export with formula-safe headers and attachment disposition", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login, password: "strong-synth-pass-1" },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = loginRes.headers["set-cookie"] as string;

    const csvRes = await app.inject({
      method: "GET",
      url: "/api/v1/exports/ledger.csv",
      headers: { cookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers["content-disposition"]).toContain("rupeetrace-ledger.csv");
    expect(csvRes.body.startsWith("journal_id,source,event_type,booked_on,account,amount_paise\n")).toBe(true);
  });

  it("evicts least-recently-used buckets when capacity is reached", async () => {
    const store = new InMemoryLruRateLimitStore(2);
    const rule = { prefix: "/test", capacity: 2, refillPerSec: 0.1 };
    const t0 = 1_000_000;
    await store.consume("ip1", rule, t0); // ip1: 1 left
    await store.consume("ip2", rule, t0 + 10); // ip2: 1 left
    await store.consume("ip1", rule, t0 + 20); // ip1 touched -> ip2 is now LRU
    await store.consume("ip3", rule, t0 + 30); // evicts ip2, keeps ip1
    const ip1After = await store.consume("ip1", rule, t0 + 40);
    expect(ip1After.allowed).toBe(false); // ip1 was preserved (had 0 tokens left)
    const ip2After = await store.consume("ip2", rule, t0 + 40);
    expect(ip2After.allowed).toBe(true); // ip2 was evicted and reset to capacity
  });
});
