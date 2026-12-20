import { createHash, randomUUID } from "node:crypto";
import { createPgPool } from "@rupeetrace/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { provision, registerAccess } from "./access.js";
import { registerDocumentArchive } from "./documentArchive.js";
import { registerDocuments } from "./documents.js";
import { registerApiRoutes } from "./routes.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace";

const pool = createPgPool(DATABASE_URL, 8);
const runId = randomUUID().slice(0, 8);
const app = buildApp(pool);

registerAccess(app, pool);
registerApiRoutes(app, pool);
registerDocuments(app);
registerDocumentArchive(app, pool);

async function loginAs(login: string, password: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: { "x-rupeetrace-client": "local" },
    payload: { login, password },
  });
  expect(res.statusCode).toBe(200);
  return String(res.headers["set-cookie"]).split(";")[0]!;
}

beforeAll(async () => {
  await provision(
    pool,
    `adm-${runId}`,
    "strong-synth-pass-1",
    `sec-a-${runId}`,
    "admin",
  );
  await provision(
    pool,
    `ana-${runId}`,
    "strong-synth-pass-1",
    `sec-a-${runId}`,
    "analyst",
  );
  await provision(
    pool,
    `aud-${runId}`,
    "strong-synth-pass-1",
    `sec-a-${runId}`,
    "auditor",
  );
  await provision(
    pool,
    `oth-${runId}`,
    "strong-synth-pass-1",
    `sec-b-${runId}`,
    "analyst",
  );
  await provision(
    pool,
    `brk-${runId}`,
    "strong-synth-pass-1",
    `sec-a-${runId}`,
    "analyst",
  );
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("Security hardening, RBAC, CSRF, Brute-Force Lockout & Formula Injection", () => {
  it("lets auditors revoke their own other sessions without affecting another account", async () => {
    const name = `aud-${runId}`;
    const active = await loginAs(name, "strong-synth-pass-1");
    const other = await loginAs(name, "strong-synth-pass-1");
    const outside = await loginAs(`oth-${runId}`, "strong-synth-pass-1");
    const sessions = async (cookie: string) =>
      (
        await app.inject({ url: "/api/v1/sessions", headers: { cookie } })
      ).json();
    const outsideId = (await sessions(outside)).find(
      (s: { current: boolean }) => s.current,
    ).id;
    const otherId = (await sessions(active)).find(
      (s: { current: boolean }) => !s.current,
    ).id;
    const revoke = async (id: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/sessions/${id}/revoke`,
        headers: { cookie: active, "x-rupeetrace-client": "local" },
        payload: {},
      });
    expect((await revoke(outsideId)).statusCode).toBe(404);
    expect((await revoke(otherId)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          url: "/api/v1/sessions",
          headers: { cookie: other },
        })
      ).statusCode,
    ).toBe(401);
    expect(await sessions(active)).toHaveLength(1);
  });

  it("enforces CSP/nosniff/DENY headers, CSRF guards, and OpenAPI schema discovery", async () => {
    const cookie = await loginAs(`ana-${runId}`, "strong-synth-pass-1");

    const spec = await app.inject({
      method: "GET",
      url: "/api/v1/openapi.json",
      headers: { cookie },
    });
    expect(spec.statusCode).toBe(200);
    expect(spec.headers["x-content-type-options"]).toBe("nosniff");
    expect(spec.headers["x-frame-options"]).toBe("DENY");
    expect(spec.headers["cache-control"]).toBe("no-store");
    expect(spec.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(String(spec.headers["content-security-policy"])).toContain(
      "frame-ancestors 'none'",
    );
    expect(spec.json().openapi).toBe("3.1.0");

    // Missing CSRF custom header must return 403
    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/reconciliation/run",
      headers: { cookie },
      payload: {},
    });
    expect(noCsrf.statusCode).toBe(403);

    // Cross-site Fetch Metadata must return 403 even with custom header
    const crossSite = await app.inject({
      method: "POST",
      url: "/api/v1/reconciliation/run",
      headers: {
        cookie,
        "x-rupeetrace-client": "local",
        "sec-fetch-site": "cross-site",
      },
      payload: {},
    });
    expect(crossSite.statusCode).toBe(403);
  });

  it("blocks RBAC escalation and cross-tenant data access", async () => {
    const auditorCookie = await loginAs(`aud-${runId}`, "strong-synth-pass-1");
    const analystCookie = await loginAs(`ana-${runId}`, "strong-synth-pass-1");
    const otherCookie = await loginAs(`oth-${runId}`, "strong-synth-pass-1");

    // Auditor cannot invoke write endpoints
    const audPost = await app.inject({
      method: "POST",
      url: "/api/v1/ledger/journals",
      headers: { cookie: auditorCookie, "x-rupeetrace-client": "local" },
      payload: {
        source: `aud-illegal-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "manual",
        legs: [
          { account: "Bank", amountPaise: "100" },
          { account: "Revenue", amountPaise: "-100" },
        ],
      },
    });
    expect(audPost.statusCode).toBe(403);

    // Analyst cannot close accounting periods (admin only)
    const anaPeriod = await app.inject({
      method: "POST",
      url: "/api/v1/periods/2026-12/status",
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local" },
      payload: { status: "closed" },
    });
    expect(anaPeriod.statusCode).toBe(403);

    // Tenant A posts a journal; Tenant B cannot read it by numeric ID or SQL injection search
    const jPost = await app.inject({
      method: "POST",
      url: "/api/v1/ledger/journals",
      headers: {
        cookie: analystCookie,
        "x-rupeetrace-client": "local",
        "idempotency-key": `sec-idem-${runId}`,
      },
      payload: {
        source: `=CMD|'/C calc'!A0-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "manual",
        legs: [
          { account: "Bank", amountPaise: "50000" },
          { account: "Revenue", amountPaise: "-50000" },
        ],
      },
    });
    expect(jPost.statusCode).toBe(201);
    const { journalId } = jPost.json() as { journalId: string };

    // Tenant B must receive 404 for Tenant A's journal ID and 404 for Tenant A's idempotency key
    const crossJournal = await app.inject({
      method: "GET",
      url: `/api/v1/ledger/journals/${journalId}`,
      headers: { cookie: otherCookie },
    });
    expect(crossJournal.statusCode).toBe(404);

    const crossIdem = await app.inject({
      method: "GET",
      url: `/api/v1/operations/idempotency/sec-idem-${runId}`,
      headers: { cookie: otherCookie },
    });
    expect(crossIdem.statusCode).toBe(404);

    const otherReplay = await app.inject({
      method: "POST",
      url: "/api/v1/ledger/journals",
      headers: {
        cookie: otherCookie,
        "x-rupeetrace-client": "local",
        "idempotency-key": `sec-idem-${runId}`,
        "x-tenant": `sec-a-${runId}`,
      },
      payload: {
        source: `other-${runId}`,
        bookedOn: "2026-12-01",
        eventType: "manual",
        legs: [
          { account: "Bank", amountPaise: "100" },
          { account: "Revenue", amountPaise: "-100" },
        ],
      },
    });
    expect(otherReplay.statusCode).toBe(201);
    expect(otherReplay.json().journalId).not.toBe(journalId);
    for (const [cookie, expected] of [
      [analystCookie, journalId],
      [otherCookie, otherReplay.json().journalId],
    ] as const) {
      const lookup = await app.inject({
        method: "GET",
        url: `/api/v1/operations/idempotency/sec-idem-${runId}`,
        headers: { cookie },
      });
      expect(lookup.json().responseBody.journalId).toBe(expected);
    }

    // SQL injection payload in search must be safely parameterized
    const sqliSearch = await app.inject({
      method: "GET",
      url: `/api/v1/ledger/journals?search=${encodeURIComponent("' OR '1'='1' --")}`,
      headers: { cookie: analystCookie },
    });
    expect(sqliSearch.statusCode).toBe(200);
    expect(sqliSearch.json().items).toHaveLength(0);

    // Exported CSV must neutralize formula injection payloads (=, +, -, @)
    const csvRes = await app.inject({
      method: "GET",
      url: "/api/v1/exports/ledger.csv",
      headers: { cookie: analystCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain(`"'=CMD|'/C calc'!A0-${runId}"`);
  });

  it("counts concurrent failures and resets the counter after lockout expiry", async () => {
    const login = `adm-${runId}`;
    const fail = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/login",
        headers: { "x-rupeetrace-client": "local" },
        payload: { login, password: "wrong-password" },
      });
    const results = await Promise.all(Array.from({ length: 5 }, fail));
    expect(results.map((r) => r.statusCode).sort()).toEqual([
      401, 401, 401, 401, 423,
    ]);
    await pool.query(
      "UPDATE auth_lockouts SET locked_until = now() - interval '1 second' WHERE login = $1",
      [login],
    );
    expect((await fail()).statusCode).toBe(401);
    await loginAs(login, "strong-synth-pass-1");
  });

  it("enforces per-account brute-force lockout after 5 consecutive failed logins", async () => {
    for (let i = 0; i < 4; i++) {
      const fail = await app.inject({
        method: "POST",
        url: "/api/v1/login",
        headers: { "x-rupeetrace-client": "local" },
        payload: { login: `brk-${runId}`, password: "wrong-password" },
      });
      expect(fail.statusCode).toBe(401);
    }

    const locked = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: `brk-${runId}`, password: "wrong-password" },
    });
    expect(locked.statusCode).toBe(423);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);

    // Even valid password is rejected while locked
    const duringLockout = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: `brk-${runId}`, password: "strong-synth-pass-1" },
    });
    expect(duringLockout.statusCode).toBe(423);
  });

  it("blocks polyglot uploads, digest tampering, control filenames, non-admin deletion, and cross-tenant archive reads", async () => {
    const analystCookie = await loginAs(`ana-${runId}`, "strong-synth-pass-1");
    const otherCookie = await loginAs(`oth-${runId}`, "strong-synth-pass-1");

    // Minimal valid 1x1 PNG
    const validPng = Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cf0000000300010005fe2a940000000049454e44ae426082",
      "hex",
    );
    const digest = createHash("sha256").update(validPng).digest("hex");

    // 1) Polyglot SVG pretending to be image/png must fail magic-byte detection
    const svgPayload = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    const svgDigest = createHash("sha256").update(svgPayload).digest("hex");
    const polyglot = await app.inject({
      method: "POST",
      url: `/api/v1/documents/archive/${svgDigest}?filename=evil.png`,
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local", "content-type": "image/png" },
      payload: svgPayload,
    });
    expect(polyglot.statusCode).toBe(422);

    // 2) Digest mismatch must be rejected
    const wrongDigest = await app.inject({
      method: "POST",
      url: `/api/v1/documents/archive/${"0".repeat(64)}?filename=inv.png`,
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local", "content-type": "image/png" },
      payload: validPng,
    });
    expect(wrongDigest.statusCode).toBe(422);

    // 3) Control character in filename rejected
    const ctrlName = await app.inject({
      method: "POST",
      url: `/api/v1/documents/archive/${digest}?filename=${encodeURIComponent("bad\nname.png")}`,
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local", "content-type": "image/png" },
      payload: validPng,
    });
    expect(ctrlName.statusCode).toBe(400);

    // 4) Valid upload succeeds, served as octet-stream attachment, isolated across tenants, and protected against analyst removal
    const stored = await app.inject({
      method: "POST",
      url: `/api/v1/documents/archive/${digest}?filename=inv.png`,
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local", "content-type": "image/png" },
      payload: validPng,
    });
    expect(stored.statusCode).toBe(200);

    const download = await app.inject({
      method: "GET",
      url: `/api/v1/documents/archive/${digest}`,
      headers: { cookie: analystCookie },
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-type"]).toContain("application/octet-stream");
    expect(download.headers["content-disposition"]).toContain("attachment");

    const crossDownload = await app.inject({
      method: "GET",
      url: `/api/v1/documents/archive/${digest}`,
      headers: { cookie: otherCookie },
    });
    expect(crossDownload.statusCode).toBe(404);

    const analystDelete = await app.inject({
      method: "POST",
      url: `/api/v1/documents/archive/${digest}/remove`,
      headers: { cookie: analystCookie, "x-rupeetrace-client": "local" },
    });
    expect(analystDelete.statusCode).toBe(403);
  });
});

it("refuses a stale workspace write after another tab changes the session", async () => {
  const name = "ana-" + runId;
  const cookie = await loginAs(name, "strong-synth-pass-1");
  const logout = (tenant: string, login: string, role: string) => app.inject({
    method: "POST", url: "/api/v1/logout",
    headers: {
      cookie, "x-rupeetrace-client": "local",
      "x-rupeetrace-session": encodeURIComponent(JSON.stringify([tenant, login, role])),
    },
  });
  expect((await logout("sec-b-" + runId, "oth-" + runId, "analyst")).statusCode).toBe(401);
  expect((await logout("sec-a-" + runId, name, "admin")).statusCode).toBe(401);
  expect((await logout("sec-a-" + runId, name, "analyst")).statusCode).toBeLessThan(300);
});
