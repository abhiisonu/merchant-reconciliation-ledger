import { createHash, randomUUID } from "node:crypto";
import { createPgPool } from "@reconcilex/database";
import { afterAll, beforeAll, expect, it } from "vitest";
import { provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import { invitationRedemptionPath } from "./invitations.js";
import { registerApiRoutes } from "./routes.js";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://reconcilex:local-synthetic-only@127.0.0.1:55432/reconcilex",
  8,
);
const app = buildApp(pool);
registerAccess(app, pool);
registerApiRoutes(app, pool);

const run = randomUUID().slice(0, 8);
const tenant = `invites-${run}`;
const outsideTenant = `invites-outside-${run}`;
const admin = `invite-admin-${run}`;
const outsideUser = `invite-other-${run}`;
const password = "synthetic-invitation-password";
const local = { "x-reconcilex-client": "local" };
let adminCookie: string;
let outsideCookie: string;

async function signIn(login: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: local,
    payload: { login, password },
  });
  expect(response.statusCode).toBe(200);
  return String(response.headers["set-cookie"]).split(";")[0]!;
}

function issue(payload: Record<string, string>, cookie = adminCookie) {
  return app.inject({
    method: "POST",
    url: "/api/v1/invitations",
    headers: { ...local, cookie },
    payload,
  });
}

function redeem(token: string, login: string, headers = local) {
  return app.inject({
    method: "POST",
    url: invitationRedemptionPath,
    headers,
    payload: { token, login, password },
  });
}

beforeAll(async () => {
  await provision(pool, admin, password, tenant, "admin");
  await provision(pool, outsideUser, password, outsideTenant, "analyst");
  adminCookie = await signIn(admin);
  outsideCookie = await signIn(outsideUser);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

it("limits issuance to administrators and binds the invitation to the issuer's tenant and selected role", async () => {
  expect((await issue({ role: "auditor" }, "")).statusCode).toBe(401);
  expect((await issue({ role: "auditor" }, outsideCookie)).statusCode).toBe(
    403,
  );
  expect((await issue({ role: "admin" })).statusCode).toBe(400);
  expect(
    (await issue({ role: "analyst", tenant: outsideTenant })).statusCode,
  ).toBe(400);

  const issued = await issue({ role: "auditor" });
  expect(issued.statusCode).toBe(201);
  expect(issued.headers["cache-control"]).toBe("no-store");
  const { token, role, expiresAt } = issued.json<{
    token: string;
    role: string;
    expiresAt: string;
  }>();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(role).toBe("auditor");

  const hash = createHash("sha256").update(token).digest("hex");
  const stored = await pool.query(
    `SELECT token_hash, tenant, role, created_by, expires_at,
            expires_at - created_at = interval '24 hours' AS lifetime_is_24h
     FROM workspace_invitations WHERE token_hash = $1`,
    [hash],
  );
  expect(stored.rows).toEqual([
    {
      token_hash: hash,
      tenant,
      role: "auditor",
      created_by: admin,
      expires_at: new Date(expiresAt),
      lifetime_is_24h: true,
    },
  ]);

  const login = `invited-auditor-${run}`;
  expect(
    (await redeem(token, login, { "x-reconcilex-client": "foreign" }))
      .statusCode,
  ).toBe(403);
  expect((await redeem(token, outsideUser)).statusCode).toBe(409);
  const claimed = await redeem(token, login);
  expect(claimed.statusCode).toBe(201);
  expect(claimed.json()).toEqual({ login });
  const whoAmI = (cookie: string) =>
    app.inject({ url: "/api/v1/me", headers: { cookie } });
  expect((await whoAmI(await signIn(login))).json()).toEqual({
    login,
    tenant,
    role: "auditor",
  });
  expect((await whoAmI(outsideCookie)).json()).toEqual({
    login: outsideUser,
    tenant: outsideTenant,
    role: "analyst",
  });
  expect((await redeem(token, `replay-${run}`)).statusCode).toBe(404);
});

it("allows only one concurrent redemption and rejects expired invitations", async () => {
  const issued = await issue({ role: "analyst" });
  expect(issued.statusCode).toBe(201);
  const { token } = issued.json<{ token: string }>();
  const candidates = [`invite-race-a-${run}`, `invite-race-b-${run}`];
  const outcomes = await Promise.all(
    candidates.map((login) => redeem(token, login)),
  );
  expect(outcomes.map((res) => res.statusCode).sort()).toEqual([201, 404]);
  const members = await pool.query(
    "SELECT login, tenant, role FROM members WHERE login = ANY($1::text[])",
    [candidates],
  );
  const successful = outcomes
    .find((res) => res.statusCode === 201)!
    .json<{ login: string }>();
  expect(members.rows).toEqual([
    { login: successful.login, tenant, role: "analyst" },
  ]);

  const expired = await issue({ role: "analyst" });
  expect(expired.statusCode).toBe(201);
  const expiredToken = expired.json<{ token: string }>().token;
  await pool.query(
    `UPDATE workspace_invitations
     SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
     WHERE token_hash = $1`,
    [createHash("sha256").update(expiredToken).digest("hex")],
  );
  expect((await redeem(expiredToken, `expired-invite-${run}`)).statusCode).toBe(
    404,
  );
});
