import { createHash, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { createPgPool } from "@rupeetrace/database";
import { afterAll, beforeAll, expect, it } from "vitest";
import { member, provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import { passwordCredentials } from "./credentials.js";
import { issueRecoveryCode, recoveryRedemptionPath } from "./recovery.js";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace",
  8,
);
const app = buildApp(pool);
registerAccess(app, pool);
app.get("/api/v1/me", (req) => member(req));
const run = randomUUID().slice(0, 8);
const tenant = "recovery-" + run;
const admin = "admin-" + run;
const analyst = "analyst-" + run;
const auditor = "auditor-" + run;
const other = "other-" + run;
const oldPassword = "synthetic-before-recovery";
const password = "synthetic-after-recovery";
const local = { "x-rupeetrace-client": "local" };
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function login(login: string, password = oldPassword) {
  return app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: local,
    payload: { login, password },
  });
}

const cookie = (response: Awaited<ReturnType<typeof login>>) =>
  String(response.headers["set-cookie"]).split(";")[0]!;

let adminCookie: string;
function issue(login: string, cookie = adminCookie) {
  return app.inject({
    method: "POST",
    url: "/api/v1/account-recovery",
    headers: { ...local, cookie },
    payload: { login },
  });
}

function redeem(login: string, token: string, headers = local) {
  return app.inject({
    method: "POST",
    url: recoveryRedemptionPath,
    headers,
    payload: { login, token, password },
  });
}

const me = (cookie: string) =>
  app.inject({ url: "/api/v1/me", headers: { cookie } });

beforeAll(async () => {
  await provision(pool, admin, oldPassword, tenant, "admin");
  await provision(pool, analyst, oldPassword, tenant, "analyst");
  await provision(pool, auditor, oldPassword, tenant, "auditor");
  await provision(pool, other, oldPassword, "outside-" + run, "analyst");
  const signedIn = await login(admin);
  expect(signedIn.statusCode).toBe(200);
  adminCookie = cookie(signedIn);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

it("scope-checks issuance, replaces older codes, and consumes one code while revoking all sessions", async () => {
  const sessions = await Promise.all([login(analyst), login(analyst)]);
  const cookies = sessions.map(cookie);
  expect((await issue(analyst, "")).statusCode).toBe(401);
  expect((await issue(analyst, cookies[0])).statusCode).toBe(403);
  expect((await issue(analyst, cookie(await login(auditor)))).statusCode).toBe(
    403,
  );
  for (const target of [other, admin, "missing-" + run]) {
    expect((await issue(target)).statusCode).toBe(404);
  }

  const first = (await issue(analyst)).json<{ token: string }>();
  const issued = await issue(analyst);
  expect(issued.statusCode).toBe(201);
  expect(issued.headers["cache-control"]).toBe("no-store");
  const { token } = issued.json<{ token: string }>();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  const stored = await pool.query(
    `SELECT token_hash, issued_by, expires_at - issued_at = interval '30 minutes' AS ttl
     FROM account_recovery_codes WHERE login = $1`,
    [analyst],
  );
  expect(stored.rows).toEqual([
    { token_hash: hash(token), issued_by: admin, ttl: true },
  ]);
  expect((await redeem(analyst, first.token)).statusCode).toBe(404);
  expect((await redeem(other, token)).statusCode).toBe(404);
  expect(
    (await redeem(analyst, token, { "x-rupeetrace-client": "foreign" }))
      .statusCode,
  ).toBe(403);
  for (let attempt = 0; attempt < 5; attempt++) await login(analyst, "wrong");
  expect((await login(analyst)).statusCode).toBe(423);
  const outcomes = await Promise.all([
    redeem(analyst, token),
    redeem(analyst, token),
  ]);
  expect(outcomes.map((response) => response.statusCode).sort()).toEqual([
    200, 404,
  ]);
  expect(
    outcomes.find((response) => response.statusCode === 200)!.headers[
      "set-cookie"
    ],
  ).toBeUndefined();
  for (const session of cookies)
    expect((await me(session)).statusCode).toBe(401);
  expect((await login(analyst)).statusCode).toBe(401);
  const resumed = await login(analyst, password);
  expect((await me(cookie(resumed))).json()).toEqual({
    login: analyst,
    tenant,
    role: "analyst",
  });
  expect((await me(adminCookie)).statusCode).toBe(200);
});

it("rejects expired codes and permits administrator issuance only using an owner principal", async () => {
  const expired = (await issue(auditor)).json<{ token: string }>();
  await pool.query(
    `UPDATE account_recovery_codes SET issued_at = now() - interval '2 hours',
     expires_at = now() - interval '1 hour' WHERE login = $1`,
    [auditor],
  );
  expect((await redeem(auditor, expired.token)).statusCode).toBe(404);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL SESSION AUTHORIZATION merchant_api");
    await expect(
      client.query("SELECT public.issue_owner_recovery($1, $2, $3)", [
        tenant,
        admin,
        "a".repeat(64),
      ]),
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
  expect(
    await issueRecoveryCode(pool, { ownerTenant: "outside-" + run }, admin),
  ).toBeNull();
  expect(
    await issueRecoveryCode(pool, { ownerTenant: tenant }, auditor),
  ).toBeNull();
  const issued = await issueRecoveryCode(pool, { ownerTenant: tenant }, admin);
  expect(issued).not.toBeNull();
  expect((await redeem(admin, issued!.token)).statusCode).toBe(200);
  expect((await me(adminCookie)).statusCode).toBe(401);
  const result = await login(admin, password);
  expect((await me(cookie(result))).json()).toEqual({
    login: admin,
    tenant,
    role: "admin",
  });
});

it("rejects an old-password login that checked its password before the reset committed", async () => {
  const loginName = "race-" + run;
  await provision(pool, loginName, oldPassword, tenant, "analyst");
  const { salt, digest } = await passwordCredentials(password);
  const issued = await issueRecoveryCode(
    pool,
    { adminLogin: admin },
    loginName,
  );
  const client = await pool.connect();
  let pending: ReturnType<typeof login> | undefined;
  try {
    await client.query("BEGIN");
    const {
      rows: [holder],
    } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    await client.query("SELECT pg_advisory_xact_lock(9281734, hashtext($1))", [
      loginName,
    ]);
    pending = login(loginName);

    // Wait until the in-flight login reaches its final credential check.
    let waiting = false;
    for (let attempt = 0; attempt < 60 && !waiting; attempt++) {
      const result = await pool.query(
        `SELECT 1 FROM pg_locks AS waiter JOIN pg_locks AS holder
           USING (locktype, database, classid, objid, objsubid)
         WHERE waiter.locktype = 'advisory' AND NOT waiter.granted
           AND holder.pid = $1 AND holder.granted`,
        [holder!.pid],
      );
      waiting = Boolean(result.rowCount);
      if (!waiting) await setTimeout(25);
    }
    expect(waiting).toBe(true);

    const reset = await client.query(
      "SELECT public.redeem_member_recovery($1, $2, $3, $4) AS valid",
      [loginName, hash(issued!.token), salt, digest],
    );
    expect(reset.rows).toEqual([{ valid: true }]);
    await client.query("COMMIT");
    const response = await pending;
    expect(response.statusCode).toBe(401);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect((await login(loginName, password)).statusCode).toBe(200);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pending;
  }
});
