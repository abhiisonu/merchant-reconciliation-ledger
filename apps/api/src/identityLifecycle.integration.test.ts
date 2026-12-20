import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as application from "@rupeetrace/application";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { provision, registerAccess } from "./access.js";
import { demoPassword } from "./credentials.js";
import { totpAt } from "./identityLifecycle.js";

const dbUrl =
  process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace";

function cookieOf(res: { headers: Record<string, unknown> }) {
  const raw = res.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first ?? "").split(";")[0] ?? "";
}

describe("Identity lifecycle: TOTP MFA, ownership transfer, and account closure", () => {
  let pool: Pool;
  let app: ReturnType<typeof buildApp>;
  const tenant = `id-${randomUUID().slice(0, 8)}`;
  const otherTenant = `id-${randomUUID().slice(0, 8)}`;
  const adminLogin = `adm-${randomUUID().slice(0, 6)}`;
  const analystLogin = `ana-${randomUUID().slice(0, 6)}`;
  const outsiderLogin = `out-${randomUUID().slice(0, 6)}`;
  let spareRecoveryCode = "";

  beforeAll(async () => {
    pool = new Pool({ connectionString: dbUrl });
    app = buildApp(pool);
    registerAccess(app, pool);
    await provision(pool, adminLogin, demoPassword, tenant, "admin");
    await provision(pool, analystLogin, demoPassword, tenant, "analyst");
    await provision(pool, outsiderLogin, demoPassword, otherTenant, "analyst");
  });

  afterAll(async () => {
    const logins = [adminLogin, analystLogin, outsiderLogin];
    await pool.query("DELETE FROM sessions WHERE login = ANY($1::text[])", [logins]);
    await pool.query("DELETE FROM members WHERE login = ANY($1::text[])", [logins]);
    await app.close();
    await pool.end();
  });

  it("excludes persisted demo accounts from ownership and last-admin checks", async () => {
    const hiddenAdmin = `hidden-${randomUUID().slice(0, 8)}`;
    const restricted = buildApp(pool);
    registerAccess(restricted, pool, new Set([hiddenAdmin, analystLogin]));
    await provision(pool, hiddenAdmin, demoPassword, tenant, "admin");
    try {
      const signedIn = await restricted.inject({
        method: "POST", url: "/api/v1/login",
        headers: { "x-rupeetrace-client": "local" },
        payload: { login: adminLogin, password: demoPassword },
      });
      expect(signedIn.statusCode).toBe(200);
      const headers = { "x-rupeetrace-client": "local", cookie: cookieOf(signedIn) };
      const status = await restricted.inject({ url: "/api/v1/identity/status", headers });
      expect(status.json().workspaceMembers).toEqual([{ login: adminLogin, role: "admin" }]);
      const transfer = await restricted.inject({
        method: "POST", url: "/api/v1/identity/ownership/transfer", headers,
        payload: { targetLogin: analystLogin, password: demoPassword },
      });
      expect(transfer.statusCode).toBe(422);
      const close = await restricted.inject({
        method: "POST", url: "/api/v1/identity/account/close", headers,
        payload: { password: demoPassword, confirmation: "CLOSE" },
      });
      expect(close.statusCode).toBe(409);
    } finally {
      await restricted.close();
      await pool.query("DELETE FROM members WHERE login = $1", [hiddenAdmin]);
    }
  });

  it("allows one concurrent password rotation and invalidates outstanding recovery grants", async () => {
    const owner = `owner-${randomUUID().slice(0, 8)}`;
    await provision(pool, owner, demoPassword, otherTenant, "admin");
    const signIn = async (login: string) => {
      const response = await app.inject({
        method: "POST", url: "/api/v1/login",
        headers: { "x-rupeetrace-client": "local" },
        payload: { login, password: demoPassword },
      });
      expect(response.statusCode).toBe(200);
      return { cookie: cookieOf(response), "x-rupeetrace-client": "local" };
    };
    try {
      const grant = await app.inject({
        method: "POST", url: "/api/v1/account-recovery",
        headers: await signIn(owner), payload: { login: outsiderLogin },
      });
      expect(grant.statusCode).toBe(201);
      const first = await signIn(outsiderLogin);
      const second = await signIn(outsiderLogin);
      const changes = await Promise.all([first, second].map((headers, index) =>
        app.inject({
          method: "POST", url: "/api/v1/identity/password/change", headers,
          payload: { currentPassword: demoPassword, newPassword: `updated-synthetic-secret-${index}` },
        }),
      ));
      expect(changes.map((r) => r.statusCode).sort()).toEqual([200, 401]);
      const reset = await app.inject({
        method: "POST", url: "/api/v1/account-recovery/redeem",
        headers: { "x-rupeetrace-client": "local" },
        payload: { login: outsiderLogin, token: grant.json().token, password: "synthetic-password-changed" },
      });
      expect(reset.statusCode).toBe(404);
      const events = await pool.query(
        "SELECT action FROM audit_events WHERE tenant = $1 AND action = 'identity.password_changed'",
        [otherTenant],
      );
      expect(events.rowCount).toBe(1);
    } finally {
      await pool.query("DELETE FROM sessions WHERE login = $1", [owner]);
      await pool.query("DELETE FROM members WHERE login = $1", [owner]);
    }
  });

  it("enforces TOTP MFA at login and consumes single-use recovery codes", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = cookieOf(loginRes);

    const oldSession = await app.inject({
      method: "POST", url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword },
    });
    expect(oldSession.statusCode).toBe(200);
    const setup = await app.inject({
      method: "POST",
      url: "/api/v1/identity/mfa/setup",
      headers: { cookie, "x-rupeetrace-client": "local" },
    });
    expect(setup.statusCode).toBe(200);
    const { secret } = setup.json<{ secret: string }>();

    const validTotp = totpAt(secret, Math.floor(Date.now() / 30_000));

    const enable = await app.inject({
      method: "POST",
      url: "/api/v1/identity/mfa/enable",
      headers: { cookie, "x-rupeetrace-client": "local" },
      payload: { password: demoPassword, secret, code: validTotp },
    });
    expect(enable.statusCode).toBe(200);
    const { recoveryCodes } = enable.json<{ recoveryCodes: string[] }>();
    expect(recoveryCodes).toHaveLength(8);
    spareRecoveryCode = recoveryCodes[1]!;
    const stale = await app.inject({
      url: "/api/v1/sessions", headers: { cookie: cookieOf(oldSession) },
    });
    expect(stale.statusCode).toBe(401);
    const replace = await app.inject({
      method: "POST", url: "/api/v1/identity/mfa/enable",
      headers: { cookie, "x-rupeetrace-client": "local" },
      payload: { password: demoPassword, secret, code: validTotp },
    });
    expect(replace.statusCode).toBe(409);

    // Login without MFA code is rejected with mfaRequired
    const noMfa = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword },
    });
    expect(noMfa.statusCode).toBe(401);
    expect(noMfa.json<{ mfaRequired?: boolean }>().mfaRequired).toBe(true);

    // Enrollment spends its own step. Only one concurrent request may use a newer step.
    const signInWithCode = (mfaCode: string) => app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword, mfaCode },
    });
    expect((await signInWithCode(validTotp)).statusCode).toBe(401);
    const nextTotp = totpAt(secret, Math.floor(Date.now() / 30_000) + 1);
    const attempts = await Promise.all([signInWithCode(nextTotp), signInWithCode(nextTotp)]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([200, 401]);

    const sessions = async () => (await pool.query(
      "SELECT id FROM sessions WHERE login = $1 ORDER BY id", [analystLogin],
    )).rows;
    const beforeFailure = await sessions();
    const setupFailure = vi.spyOn(application, "ensureAccounts")
      .mockRejectedValueOnce(new Error("Synthetic account setup failure"));
    try {
      const failed = await signInWithCode(recoveryCodes[0]!);
      expect(failed.statusCode).toBe(500);
      expect(failed.headers["set-cookie"]).toBeUndefined();
      expect(await sessions()).toEqual(beforeFailure);
    } finally {
      setupFailure.mockRestore();
    }

    // The failed setup left this code usable exactly once.
    const withRec = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword, mfaCode: recoveryCodes[0] },
    });
    expect(withRec.statusCode).toBe(200);

    const replayRec = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, password: demoPassword, mfaCode: recoveryCodes[0] },
    });
    expect(replayRec.statusCode).toBe(401);
  });

  it("blocks closing the last admin, transfers ownership within tenant, and closes accounts cleanly", async () => {
    const adminLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: adminLogin, password: demoPassword },
    });
    const adminCookie = cookieOf(adminLoginRes);

    // Last admin cannot close account
    const lastClose = await app.inject({
      method: "POST",
      url: "/api/v1/identity/account/close",
      headers: { cookie: adminCookie, "x-rupeetrace-client": "local" },
      payload: { password: demoPassword, confirmation: "CLOSE" },
    });
    expect(lastClose.statusCode).toBe(409);

    // Cross-tenant ownership transfer is rejected
    const crossTransfer = await app.inject({
      method: "POST",
      url: "/api/v1/identity/ownership/transfer",
      headers: { cookie: adminCookie, "x-rupeetrace-client": "local" },
      payload: { targetLogin: outsiderLogin, password: demoPassword },
    });
    expect(crossTransfer.statusCode).toBe(422);

    const grant = await app.inject({
      method: "POST", url: "/api/v1/account-recovery",
      headers: { cookie: adminCookie, "x-rupeetrace-client": "local" },
      payload: { login: analystLogin },
    });
    expect(grant.statusCode).toBe(201);

    // Same-tenant ownership transfer promotes analystLogin to admin and demotes adminLogin
    const okTransfer = await app.inject({
      method: "POST",
      url: "/api/v1/identity/ownership/transfer",
      headers: { cookie: adminCookie, "x-rupeetrace-client": "local" },
      payload: { targetLogin: analystLogin, password: demoPassword },
    });
    expect(okTransfer.statusCode).toBe(200);
    const reset = await app.inject({
      method: "POST", url: "/api/v1/account-recovery/redeem",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: analystLogin, token: grant.json().token, password: "synthetic-password-changed" },
    });
    expect(reset.statusCode).toBe(404);

    // Previous admin (now analyst) can now close their own account
    const closed = await app.inject({
      method: "POST",
      url: "/api/v1/identity/account/close",
      headers: { cookie: adminCookie, "x-rupeetrace-client": "local" },
      payload: { password: demoPassword, confirmation: "CLOSE" },
    });
    expect(closed.statusCode).toBe(200);

    // Existing session cookie is immediately invalidated and re-login is denied
    const afterMe = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: adminCookie },
    });
    expect(afterMe.statusCode).toBe(401);

    const afterLogin = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: { login: adminLogin, password: demoPassword },
    });
    expect(afterLogin.statusCode).toBe(401);
  });

  it("supports self-service password change, security event history, and invitation management", async () => {
    const newPassword = "updated-synthetic-secret-99";
    const freshLogin = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" },
      payload: {
        login: analystLogin,
        password: demoPassword,
        mfaCode: spareRecoveryCode,
      },
    });
    expect(freshLogin.statusCode).toBe(200);
    const cookie = cookieOf(freshLogin);

    // Issue and list invitation, then revoke it
    const invCreate = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { cookie, "x-rupeetrace-client": "local" },
      payload: { role: "auditor" },
    });
    expect(invCreate.statusCode).toBe(201);
    const invList = await app.inject({
      method: "GET",
      url: "/api/v1/invitations",
      headers: { cookie },
    });
    expect(invList.statusCode).toBe(200);
    const invRows = invList.json<{ id: string }[]>();
    expect(invRows.length).toBeGreaterThanOrEqual(1);
    const invRevoke = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${invRows[0]!.id}/revoke`,
      headers: { cookie, "x-rupeetrace-client": "local" },
    });
    expect(invRevoke.statusCode).toBe(200);

    // Password change rotates credentials and emits identity.password_changed security event
    const pwChange = await app.inject({
      method: "POST",
      url: "/api/v1/identity/password/change",
      headers: { cookie, "x-rupeetrace-client": "local" },
      payload: { currentPassword: demoPassword, newPassword },
    });
    expect(pwChange.statusCode).toBe(200);

    const events = await app.inject({
      method: "GET",
      url: "/api/v1/identity/security-events",
      headers: { cookie },
    });
    expect(events.statusCode).toBe(200);
    expect(events.json<{ action: string }[]>().some((e) => e.action === "identity.password_changed")).toBe(true);
  });
});
