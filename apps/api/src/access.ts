import { ensureAccounts } from "@rupeetrace/application";
import { getOrCreatePoolBreaker } from "@rupeetrace/database";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  invitationRedemptionPath,
  registerInvitations,
} from "./invitations.js";
import { recoveryRedemptionPath, registerRecovery } from "./recovery.js";
import {
  registerIdentityLifecycle,
  verifyAndConsumeMfa,
} from "./identityLifecycle.js";
import {
  demoMembers,
  demoPassword,
  matchesPassword,
  passwordCredentials,
} from "./credentials.js";

export type Member = { login: string; tenant: string; role: string };
const context = new WeakMap<FastifyRequest, Member>();

export function member(req: FastifyRequest): Member {
  const m = context.get(req);
  if (!m) throw new Error("Session missing");
  return m;
}

const tokenHash = (r: FastifyRequest) =>
  createHash("sha256")
    .update(
      (r.headers.cookie || "").match(/(?:^|; )rx=([a-f0-9]{64})(?:;|$)/)?.[1] ||
        "",
    )
    .digest("hex");

export async function provision(
  pool: Pool,
  login: string,
  password: string,
  tenant: string,
  role: string,
): Promise<void> {
  if (
    !/^[\w-]{1,50}$/.test(login) ||
    !/^[\w-]{1,50}$/.test(tenant) ||
    password.length < 12 ||
    password.length > 200
  ) {
    throw new Error("Invalid member configuration");
  }
  const { salt, digest } = await passwordCredentials(password);
  await pool.query(
    "INSERT INTO members VALUES($1,$2,$3,$4,$5) ON CONFLICT(login) DO NOTHING",
    [login, tenant, role, salt, digest],
  );
}

export async function configureDemo(pool: Pool, enabled: boolean) {
  const disabled = new Set<string>();
  if (enabled) {
    for (const [login, tenant, role] of demoMembers) {
      await provision(pool, login, demoPassword, tenant, role);
    }
    return disabled;
  }
  // A persistent demo volume may still contain seeded accounts and live sessions.
  // Preserve independently provisioned accounts with the same names.
  const { rows } = await pool.query<{
    login: string;
    salt: string;
    digest: string;
  }>("SELECT login, salt, digest FROM members WHERE login = ANY($1::text[])", [
    demoMembers.map(([login]) => login),
  ]);
  for (const row of rows) {
    if (await matchesPassword(demoPassword, row)) disabled.add(row.login);
  }
  return disabled;
}

export function registerAccess(
  app: FastifyInstance,
  pool: Pool,
  disabled: ReadonlySet<string> = new Set(),
): void {
  const publicDemo = process.env.PUBLIC_DEMO_MODE === "true";
  if (publicDemo && (process.env.COOKIE_SECURE !== "true" || process.env.DEMO_MODE === "true"))
    throw new Error("Public demo requires secure cookies and isolated guest mode");
  const secureFlag = process.env.COOKIE_SECURE === "true" ? "; Secure" : "";

  app.addHook("onRequest", async (req, reply) => {
    const pathname = req.routeOptions.url ?? req.url.split("?")[0] ?? req.url;
    if (!pathname.startsWith("/api/")) return;

    reply.header("cache-control", "no-store");

    if (
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      pathname !== "/api/v1/webhooks/gateway" &&
      pathname !== "/api/v1/webhooks/razorpay" &&
      (req.headers["x-rupeetrace-client"] !== "local" ||
        req.headers["sec-fetch-site"] === "cross-site")
    ) {
      return reply.code(403).send({ message: "Invalid origin" });
    }

    if (publicDemo && (pathname === invitationRedemptionPath || pathname === recoveryRedemptionPath))
      return reply.code(403).send({message:"Identity management is unavailable in the public sandbox."});

    if (
      (req.method === "GET" && pathname === "/api/v1/login-options") ||
      pathname === "/api/v1/login" ||
      (publicDemo && pathname === "/api/v1/demo/session" && req.method === "POST") ||
      pathname === "/api/v1/webhooks/gateway" ||
      pathname === "/api/v1/webhooks/razorpay" ||
      (req.method === "POST" &&
        (pathname === invitationRedemptionPath ||
          pathname === recoveryRedemptionPath))
    )
      return;

    if (!(req.headers.cookie || "").match(/(?:^|; )rx=[a-f0-9]{64}(?:;|$)/)) {
      return reply.code(401).send({ message: "Sign in to open your workspace" });
    }
    const m = (
      await getOrCreatePoolBreaker(pool).execute(() => pool.query<Member>(
        "SELECT m.login, m.tenant, m.role FROM sessions s JOIN members m USING(login) WHERE token = $1 AND expires_at > now() AND m.disabled_at IS NULL",
        [tokenHash(req)],
      ))
    ).rows[0];

    if (!m || disabled.has(m.login) || (publicDemo && !m.login.startsWith("guest-"))) {
      return reply
        .code(401)
        .send({ message: "Sign in to open your workspace" });
    }

    // The cookie authenticates the caller. A stale tab may only narrow that authority.
    const expected = req.headers["x-rupeetrace-session"];
    if (expected !== undefined && expected !== encodeURIComponent(JSON.stringify([m.tenant, m.login, m.role]))) {
      return reply.code(401).send({ message: "Workspace changed. Refresh before submitting again." });
    }
    if (publicDemo && m.login.startsWith("guest-")) {
      if (req.method !== "GET" && req.method !== "HEAD" && pathname !== "/api/v1/logout") {
        if (pathname.startsWith("/api/v1/identity/") || pathname.startsWith("/api/v1/account-recovery") ||
            pathname.startsWith("/api/v1/invitations"))
          return reply.code(403).send({message: "Guest workspaces do not manage identities."});
        const budget = await pool.query(
          "UPDATE sessions SET demo_write_count = demo_write_count + 1 WHERE token=$1 AND expires_at>now() AND demo_write_count<150 RETURNING token",
          [tokenHash(req)],
        );
        if (!budget.rowCount) return reply.code(429).send({message:"Guest workspace action limit reached."});
      }
    }
    context.set(req, m);

    if (
      m.role === "auditor" &&
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      pathname !== "/api/v1/logout" &&
      pathname !== "/api/v1/sessions/:id/revoke" &&
      pathname !== "/api/v1/identity/password/change" &&
      pathname !== "/api/v1/identity/mfa/setup" &&
      pathname !== "/api/v1/identity/mfa/enable" &&
      pathname !== "/api/v1/identity/mfa/disable"
    ) {
      return reply.code(403).send({ message: "Read-only account" });
    }
  });

  registerInvitations(app, pool, member, passwordCredentials);
  registerRecovery(app, pool, member, disabled);
  registerIdentityLifecycle(app, pool, member, tokenHash, disabled);

  app.get("/api/v1/login-options", async () => ({
    demo: process.env.DEMO_MODE === "true",
    publicDemo,
  }));

  if (publicDemo) app.post("/api/v1/demo/session", async (req, reply) => {
    const secret = randomBytes(32).toString("hex");
    const login = "guest-" + randomBytes(12).toString("hex");
    const credentials = await passwordCredentials(randomBytes(32).toString("hex"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(7132402)");
      await client.query("SELECT prune_empty_guest_workspaces()");
      const count = await client.query<{ count: string }>("SELECT count(*)::text AS count FROM members WHERE login LIKE 'guest-%'");
      // Limit lifetime allocation on a free database. Existing guests retain their sessions.
      if (Number(count.rows[0]?.count) >= 300) {
        await client.query("ROLLBACK");
        return reply.code(503).send({message:"The public demo has reached its workspace capacity. Please try the browser demonstration."});
      }
      await client.query("INSERT INTO members(login,tenant,role,salt,digest) VALUES($1,$1,'analyst',$2,$3)",
        [login, credentials.salt, credentials.digest]);
      await client.query("INSERT INTO sessions(token,login,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [createHash("sha256").update(secret).digest("hex"),login]);
      await client.query("SET LOCAL ROLE rupeetrace_workspace");
      await client.query("SELECT set_config('app.tenant',$1,true),set_config('app.actor',$1,true),set_config('app.trace_id',$2,true)", [login,req.id]);
      await ensureAccounts(client);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally { client.release(); }
    reply.header("set-cookie", "rx="+secret+"; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600; Secure");
    return {login,tenant:login,role:"analyst"};
  });

  app.post("/api/v1/login", async (req, reply) => {
    if (publicDemo) return reply.code(403).send({message:"Use an isolated guest workspace."});
    const parsed = z
      .object({
        login: z.string().regex(/^[\w-]{1,50}$/),
        password: z.string().min(1).max(200),
        mfaCode: z.string().max(32).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Invalid login payload" });
    }
    const { login, password, mfaCode } = parsed.data;

    // Brute-force lockout gate (5 failures within window -> 10 min lockout)
    const lockout = (
      await pool.query<{ locked_until: Date | null }>(
        `SELECT locked_until FROM auth_lockouts WHERE login = $1`,
        [login],
      )
    ).rows[0];
    if (lockout?.locked_until && lockout.locked_until.getTime() > Date.now()) {
      const retrySec = Math.max(
        1,
        Math.ceil((lockout.locked_until.getTime() - Date.now()) / 1000),
      );
      reply.header("retry-after", String(retrySec));
      return reply
        .code(423)
        .send({ message: `Account temporarily locked; retry in ${retrySec}s` });
    }

    const m = (
      await pool.query<{
        login: string;
        tenant: string;
        salt: string;
        digest: string;
      }>("SELECT login, tenant, salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL", [
        login,
      ])
    ).rows[0];

    const matched = await matchesPassword(password, m);
    if (!m || disabled.has(login))
      return reply.code(401).send({ message: "Invalid login" });

    const client = await pool.connect();
    const secret = randomBytes(32).toString("hex");
    try {
      await client.query("BEGIN");
      // Hold the same per-login lock as password reset until the session is committed.
      await client.query(
        "SELECT pg_advisory_xact_lock(9281734, hashtext($1))",
        [login],
      );
      const current = (
        await client.query<{ salt: string; digest: string; tenant: string }>(
          "SELECT salt, digest, tenant FROM members WHERE login = $1 AND disabled_at IS NULL",
          [login],
        )
      ).rows[0];
      if (current?.salt !== m?.salt || current?.digest !== m?.digest) {
        await client.query("ROLLBACK");
        return reply.code(401).send({ message: "Invalid login" });
      }

      if (!matched || !current) {
        // Count against the locked row so concurrent failures cannot overwrite one another.
        const failure = await client.query<{ locked_until: Date | null }>(
          `INSERT INTO auth_lockouts (login, failed_attempts, last_failed_at, locked_until)
         VALUES ($1, 1, now(), NULL)
         ON CONFLICT (login) DO UPDATE
         SET failed_attempts = CASE
               WHEN auth_lockouts.locked_until IS NOT NULL
                 OR auth_lockouts.last_failed_at <= now() - interval '10 minutes' THEN 1
               ELSE auth_lockouts.failed_attempts + 1 END,
             last_failed_at = now(),
             locked_until = CASE
               WHEN auth_lockouts.locked_until IS NULL AND auth_lockouts.failed_attempts >= 4
                 AND auth_lockouts.last_failed_at > now() - interval '10 minutes'
               THEN now() + interval '10 minutes' END
         WHERE auth_lockouts.locked_until IS NULL OR auth_lockouts.locked_until <= now()
         RETURNING locked_until`,
          [login],
        );
        await client.query("COMMIT");
        if (!failure.rows[0] || failure.rows[0].locked_until) {
          reply.header("retry-after", "600");
          return reply.code(423).send({
            message:
              "Too many failed login attempts; account locked for 10 minutes",
          });
        }
        return reply.code(401).send({ message: "Invalid login" });
      }
      const lock = (
        await client.query<{ retrySec: number }>(
          `SELECT ceil(extract(epoch FROM locked_until - now()))::int AS "retrySec"
         FROM auth_lockouts WHERE login = $1 AND locked_until > now()`,
          [login],
        )
      ).rows[0];
      if (lock) {
        await client.query("ROLLBACK");
        return reply
          .header("retry-after", String(lock.retrySec))
          .code(423)
          .send({
            message: `Account temporarily locked; retry in ${lock.retrySec}s`,
          });
      }
      const mfa = await verifyAndConsumeMfa(client, login, mfaCode);
      if (mfa.required && !mfa.verified) {
        if (mfaCode) {
          const failure = await client.query<{ locked_until: Date | null }>(
            `INSERT INTO auth_lockouts (login, failed_attempts, last_failed_at, locked_until)
             VALUES ($1, 1, now(), NULL)
             ON CONFLICT (login) DO UPDATE
             SET failed_attempts = CASE
                   WHEN auth_lockouts.locked_until IS NOT NULL
                     OR auth_lockouts.last_failed_at <= now() - interval '10 minutes' THEN 1
                   ELSE auth_lockouts.failed_attempts + 1 END,
                 last_failed_at = now(),
                 locked_until = CASE
                   WHEN auth_lockouts.locked_until IS NULL AND auth_lockouts.failed_attempts >= 4
                     AND auth_lockouts.last_failed_at > now() - interval '10 minutes'
                   THEN now() + interval '10 minutes' END
             WHERE auth_lockouts.locked_until IS NULL OR auth_lockouts.locked_until <= now()
             RETURNING locked_until`,
            [login],
          );
          await client.query("COMMIT");
          if (!failure.rows[0] || failure.rows[0].locked_until) {
            reply.header("retry-after", "600");
            return reply.code(423).send({
              message: "Too many failed login attempts; account locked for 10 minutes",
            });
          }
        } else {
          await client.query("ROLLBACK");
        }
        return reply.code(401).send({
          message: mfaCode
            ? "Invalid MFA or recovery code"
            : "MFA verification code required",
          mfaRequired: true,
        });
      }
      await client.query("DELETE FROM auth_lockouts WHERE login = $1", [login]);
      await client.query(
        "INSERT INTO sessions (token,login,expires_at) VALUES($1, $2, now() + interval '8 hours')",
        [createHash("sha256").update(secret).digest("hex"), login],
      );
      // Bootstrap in the same transaction so a failure also restores the MFA code.
      await client.query("SET LOCAL ROLE rupeetrace_workspace");
      await client.query(
        "SELECT set_config('app.tenant', $1, true), set_config('app.actor', $2, true), set_config('app.trace_id', $3, true)",
        [current.tenant, login, req.id],
      );
      await ensureAccounts(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    reply.header(
      "set-cookie",
      `rx=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${secureFlag}`,
    );
    return { login };
  });

  app.get("/api/v1/sessions", async (req) => {
    const { login } = member(req);
    const sessions = await pool.query(
      `SELECT id, issued_at AS "issuedAt", expires_at AS "expiresAt", token=$2 AS current
       FROM sessions WHERE login=$1 AND expires_at>now()
       ORDER BY (token=$2) DESC, issued_at DESC LIMIT 100`,
      [login, tokenHash(req)],
    );
    return sessions.rows;
  });

  app.post("/api/v1/sessions/:id/revoke", async (req, reply) => {
    const { login } = member(req);
    const params = z.object({ id: z.uuid() }).safeParse(req.params);
    if (!params.success)
      return reply.code(400).send({ message: "Invalid session identifier" });
    const deleted = await pool.query(
      "DELETE FROM sessions WHERE login=$1 AND id=$2 AND token<>$3",
      [login, params.data.id, tokenHash(req)],
    );
    if (!deleted.rowCount)
      return reply.code(404).send({
        message: "Session not found. Use Sign out to close this session.",
      });
    return { ok: true };
  });

  app.post("/api/v1/logout", async (req, reply) => {
    await pool.query("DELETE FROM sessions WHERE token = $1", [tokenHash(req)]);
    reply.header(
      "set-cookie",
      `rx=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secureFlag}`,
    );
    return { ok: true };
  });
}
