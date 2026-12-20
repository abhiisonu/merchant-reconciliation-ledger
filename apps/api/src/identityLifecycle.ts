import { withTransaction } from "@rupeetrace/database";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { matchesPassword, passwordCredentials } from "./credentials.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateBase32Secret(byteLen = 20): string {
  const bytes = randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let output = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpAt(secret: string, counter: number): string {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function matchingStep(secret: string, code: string, nowMs = Date.now()): number | undefined {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return undefined;
  const step = Math.floor(nowMs / 30_000);
  const inputBuf = Buffer.from(normalized, "utf8");
  // Choose the newest match when adjacent steps produce the same six digits.
  for (const delta of [1, 0, -1]) {
    const counter = step + delta;
    if (counter < 0) continue;
    const candidate = Buffer.from(totpAt(secret, counter), "utf8");
    if (timingSafeEqual(candidate, inputBuf)) return counter;
  }
  return undefined;
}

export function verifyTotp(secret: string, code: string, nowMs = Date.now()): boolean {
  return matchingStep(secret, code, nowMs) !== undefined;
}

export async function verifyAndConsumeMfa(
  client: PoolClient,
  login: string,
  code: string | undefined,
): Promise<{ required: boolean; verified: boolean }> {
  const row = (
    await client.query<{ secret: string; recovery_hashes: string[] }>(
      "SELECT secret, recovery_hashes FROM member_mfa WHERE login = $1 FOR UPDATE",
      [login],
    )
  ).rows[0];
  if (!row) return { required: false, verified: true };
  if (!code || !code.trim()) return { required: true, verified: false };

  const step = matchingStep(row.secret, code);
  if (step !== undefined) {
    const used = await client.query(
      `UPDATE member_mfa SET last_accepted_step = $2
       WHERE login = $1 AND (last_accepted_step IS NULL OR last_accepted_step < $2)`,
      [login, step],
    );
    return { required: true, verified: used.rowCount === 1 };
  }

  const normalizedRecovery = code.trim().toUpperCase();
  const hash = createHash("sha256").update(normalizedRecovery).digest("hex");
  const idx = row.recovery_hashes.indexOf(hash);
  if (idx >= 0) {
    const remaining = row.recovery_hashes.filter((_, i) => i !== idx);
    await client.query("UPDATE member_mfa SET recovery_hashes = $2 WHERE login = $1", [
      login,
      remaining,
    ]);
    return { required: true, verified: true };
  }
  return { required: true, verified: false };
}

export async function getLockoutRetrySeconds(
  db: Pool | PoolClient,
  login: string,
): Promise<number | null> {
  const row = (
    await db.query<{ retrySec: number }>(
      `SELECT ceil(extract(epoch FROM locked_until - now()))::int AS "retrySec"
       FROM auth_lockouts WHERE login = $1 AND locked_until > now()`,
      [login],
    )
  ).rows[0];
  return row ? Math.max(1, row.retrySec) : null;
}

export async function recordAuthFailure(
  db: Pool | PoolClient,
  login: string,
): Promise<boolean> {
  const failure = await db.query<{ locked_until: Date | null }>(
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
  return !failure.rows[0] || Boolean(failure.rows[0].locked_until);
}

export function registerIdentityLifecycle(
  app: FastifyInstance,
  pool: Pool,
  member: (req: FastifyRequest) => { login: string; tenant: string; role: string },
  currentTokenHash: (req: FastifyRequest) => string,
  disabled: ReadonlySet<string>,
) {
  type Rejection = { status: number; message: string; retryAfterSec?: number; countAuthFailure?: boolean };
  async function checkLockout(
    login: string,
    reply: { header: (k: string, v: string) => unknown; code: (n: number) => { send: (body: unknown) => unknown } },
  ) {
    const retrySec = await getLockoutRetrySeconds(pool, login);
    if (!retrySec) return undefined;
    reply.header("retry-after", String(retrySec));
    return reply.code(423).send({ message: `Account temporarily locked; retry in ${retrySec}s` });
  }
  async function rejectInvalidCredential(
    login: string,
    reply: { header: (k: string, v: string) => unknown; code: (n: number) => { send: (body: unknown) => unknown } },
    status: number,
    message: string,
  ) {
    if (await recordAuthFailure(pool, login)) {
      reply.header("retry-after", "600");
      return reply.code(423).send({ message: "Too many failed attempts; account locked for 10 minutes" });
    }
    return reply.code(status).send({ message });
  }
  // Credential derivation happens outside the critical section. Recheck the
  // credentials and session under the same lock as login and password reset.
  async function changeIdentity(
    req: FastifyRequest,
    digest: string,
    action: string,
    mutate: (client: PoolClient) => Promise<Rejection | undefined>,
    target?: string,
  ): Promise<Rejection | undefined> {
    const m = member(req);
    const token = currentTokenHash(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(9281734, hashtext($1))", [m.login]);
      const lockedSec = await getLockoutRetrySeconds(client, m.login);
      if (lockedSec) {
        await client.query("ROLLBACK");
        return { status: 423, message: `Account temporarily locked; retry in ${lockedSec}s`, retryAfterSec: lockedSec };
      }
      const current = await client.query(
        `SELECT 1 FROM members m JOIN sessions s USING(login)
         WHERE m.login = $1 AND m.tenant = $2 AND m.digest = $3 AND m.disabled_at IS NULL
           AND s.token = $4 AND s.expires_at > clock_timestamp()`,
        [m.login, m.tenant, digest, token],
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return { status: 401, message: "Sign in again to update your account." };
      }
      const failure = await mutate(client);
      if (failure) {
        await client.query("ROLLBACK");
        if (failure.countAuthFailure && (await recordAuthFailure(pool, m.login))) {
          return { status: 423, message: "Too many failed attempts; account locked for 10 minutes", retryAfterSec: 600 };
        }
        return failure;
      }
      await client.query("DELETE FROM auth_lockouts WHERE login = $1", [m.login]);
      if (action === "password_changed" || action === "mfa_enabled" || action === "mfa_disabled") {
        await client.query("DELETE FROM sessions WHERE login = $1 AND token <> $2", [m.login, token]);
      }
      // Enter the workspace role only for the tenant-bound audit insert.
      await client.query("SET LOCAL ROLE rupeetrace_workspace");
      await client.query(
        "SELECT set_config('app.tenant', $1, true), set_config('app.actor', $2, true), set_config('app.trace_id', $3, true)",
        [m.tenant, m.login, req.id],
      );
      await client.query(
        "INSERT INTO audit_events(action, entity_type, entity_id, detail) VALUES ($1, 'member', $2, $3)",
        [`identity.${action}`, target ?? m.login, JSON.stringify(target ? { previousAdmin: m.login } : {})],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  app.get("/api/v1/identity/status", async (req) => {
    const m = member(req);
    const mfaRow = (
      await pool.query<{ enabled_at: Date; recovery_count: number }>(
        "SELECT enabled_at, cardinality(recovery_hashes) AS recovery_count FROM member_mfa WHERE login = $1",
        [m.login],
      )
    ).rows[0];

    const workspaceMembers =
      m.role === "admin"
        ? (
            await pool.query<{ login: string; role: string }>(
              "SELECT login, role FROM members WHERE tenant = $1 AND disabled_at IS NULL ORDER BY login ASC",
              [m.tenant],
            )
          ).rows.filter(({ login }) => !disabled.has(login))
        : [];

    return {
      mfaEnabled: Boolean(mfaRow),
      mfaEnabledAt: mfaRow?.enabled_at ?? null,
      recoveryCodesRemaining: mfaRow?.recovery_count ?? 0,
      workspaceMembers,
    };
  });

  app.get("/api/v1/identity/security-events", async (req) => {
    const m = member(req);
    return withTransaction(
      pool,
      { tenant: m.tenant, actor: m.login, traceId: req.id },
      { write: false },
      async (c) =>
        (
          await c.query(
            `SELECT id, action, entity_id AS target, actor, created_at AS "createdAt"
             FROM audit_events
             WHERE action LIKE 'identity.%'
             ORDER BY created_at DESC LIMIT 25`,
          )
        ).rows,
    );
  });

  app.post("/api/v1/identity/password/change", async (req, reply) => {
    const m = member(req);
    const parsed = z
      .object({
        currentPassword: z.string().min(1).max(200),
        newPassword: z.string().min(12).max(200),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "New password must be 12–200 characters." });
    }
    const locked = await checkLockout(m.login, reply);
    if (locked) return locked;
    const creds = (
      await pool.query<{ salt: string; digest: string }>(
        "SELECT salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL",
        [m.login],
      )
    ).rows[0];
    if (!(await matchesPassword(parsed.data.currentPassword, creds))) {
      return rejectInvalidCredential(m.login, reply, 401, "Current password is incorrect");
    }
    const nextCreds = await passwordCredentials(parsed.data.newPassword);
    const failure = await changeIdentity(req, creds!.digest, "password_changed", async (client) => {
      await client.query("UPDATE members SET salt = $2, digest = $3 WHERE login = $1", [
        m.login, nextCreds.salt, nextCreds.digest,
      ]);
      return undefined;
    });
    if (failure) {
      if (failure.retryAfterSec) reply.header("retry-after", String(failure.retryAfterSec));
      return reply.code(failure.status).send({ message: failure.message });
    }
    return { changed: true };
  });

  app.post("/api/v1/identity/mfa/setup", async (req) => {
    const m = member(req);
    const secret = generateBase32Secret();
    const issuer = encodeURIComponent("RupeeTrace");
    const label = encodeURIComponent(`RupeeTrace:${m.login}`);
    return {
      secret,
      otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&digits=6&period=30`,
    };
  });

  app.post("/api/v1/identity/mfa/enable", async (req, reply) => {
    const m = member(req);
    const parsed = z
      .object({
        password: z.string().min(1).max(200),
        secret: z.string().regex(/^[A-Z2-7]{16,64}$/),
        code: z.string().regex(/^\d{6}$/),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Provide password, base32 secret, and 6-digit code." });
    }
    const locked = await checkLockout(m.login, reply);
    if (locked) return locked;
    const creds = (
      await pool.query<{ salt: string; digest: string }>(
        "SELECT salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL",
        [m.login],
      )
    ).rows[0];
    if (!(await matchesPassword(parsed.data.password, creds))) {
      return rejectInvalidCredential(m.login, reply, 401, "Invalid password");
    }
    const enrolledStep = matchingStep(parsed.data.secret, parsed.data.code);
    if (enrolledStep === undefined) {
      return rejectInvalidCredential(m.login, reply, 422, "Invalid 6-digit verification code");
    }
    const recoveryCodes = Array.from({ length: 8 }, () =>
      randomBytes(12).toString("hex").toUpperCase(),
    );
    const recoveryHashes = recoveryCodes.map((c) =>
      createHash("sha256").update(c).digest("hex"),
    );

    const failure = await changeIdentity(req, creds!.digest, "mfa_enabled", async (client) => {
      const inserted = await client.query(
        `INSERT INTO member_mfa (login, secret, recovery_hashes, last_accepted_step) VALUES ($1, $2, $3, $4)
         ON CONFLICT (login) DO NOTHING`,
        [m.login, parsed.data.secret, recoveryHashes, enrolledStep],
      );
      if (!inserted.rowCount) return { status: 409, message: "Disable the current authenticator before replacing it." };
      return undefined;
    });
    if (failure) {
      if (failure.retryAfterSec) reply.header("retry-after", String(failure.retryAfterSec));
      return reply.code(failure.status).send({ message: failure.message });
    }
    return { enabled: true, recoveryCodes };
  });

  app.post("/api/v1/identity/mfa/disable", async (req, reply) => {
    const m = member(req);
    const parsed = z
      .object({
        password: z.string().min(1).max(200),
        code: z.string().min(6).max(32),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Password and verification code required." });
    }
    const locked = await checkLockout(m.login, reply);
    if (locked) return locked;
    const creds = (
      await pool.query<{ salt: string; digest: string }>(
        "SELECT salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL",
        [m.login],
      )
    ).rows[0];
    if (!(await matchesPassword(parsed.data.password, creds))) {
      return rejectInvalidCredential(m.login, reply, 401, "Invalid password");
    }
    const failure = await changeIdentity(req, creds!.digest, "mfa_disabled", async (client) => {
      const mfa = await verifyAndConsumeMfa(client, m.login, parsed.data.code);
      if (!mfa.required) return { status: 409, message: "MFA is not enabled." };
      if (!mfa.verified) return { status: 422, message: "Invalid MFA or recovery code.", countAuthFailure: true };
      await client.query("DELETE FROM member_mfa WHERE login = $1", [m.login]);
      return undefined;
    });
    if (failure) {
      if (failure.retryAfterSec) reply.header("retry-after", String(failure.retryAfterSec));
      return reply.code(failure.status).send({ message: failure.message });
    }
    return { enabled: false };
  });

  app.post("/api/v1/identity/ownership/transfer", async (req, reply) => {
    const m = member(req);
    if (m.role !== "admin") {
      return reply.code(403).send({ message: "Administrator role required" });
    }
    const parsed = z
      .object({
        targetLogin: z.string().regex(/^[\w-]{1,50}$/),
        password: z.string().min(1).max(200),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Valid target username and password required." });
    }
    const locked = await checkLockout(m.login, reply);
    if (locked) return locked;
    const creds = (
      await pool.query<{ salt: string; digest: string }>(
        "SELECT salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL",
        [m.login],
      )
    ).rows[0];
    if (!(await matchesPassword(parsed.data.password, creds))) {
      return rejectInvalidCredential(m.login, reply, 401, "Invalid password");
    }
    const failure = await changeIdentity(req, creds!.digest, "ownership_transferred", async (client) => {
      if (disabled.has(parsed.data.targetLogin)) {
        return { status: 422, message: "Target must be an active member in your workspace." };
      }
      const result = await client.query<{ ok: boolean }>(
        "SELECT transfer_workspace_ownership($1, $2) AS ok",
        [m.login, parsed.data.targetLogin],
      );
      if (!result.rows[0]?.ok) return { status: 422, message: "Target must be an active member in your workspace." };
      return undefined;
    }, parsed.data.targetLogin);
    if (failure) {
      if (failure.retryAfterSec) reply.header("retry-after", String(failure.retryAfterSec));
      return reply.code(failure.status).send({ message: failure.message });
    }
    return { transferredTo: parsed.data.targetLogin };
  });

  app.post("/api/v1/identity/account/close", async (req, reply) => {
    const m = member(req);
    const parsed = z
      .object({
        password: z.string().min(1).max(200),
        confirmation: z.literal("CLOSE"),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Enter your password and type CLOSE to confirm." });
    }
    const locked = await checkLockout(m.login, reply);
    if (locked) return locked;
    const creds = (
      await pool.query<{ salt: string; digest: string }>(
        "SELECT salt, digest FROM members WHERE login = $1 AND disabled_at IS NULL",
        [m.login],
      )
    ).rows[0];
    if (!(await matchesPassword(parsed.data.password, creds))) {
      return rejectInvalidCredential(m.login, reply, 401, "Invalid password");
    }
    const failure = await changeIdentity(req, creds!.digest, "account_closed", async (client) => {
      if (disabled.size) {
        // The SQL function cannot see exclusions from configureDemo. Serialize
        // this additional check with transfers and closures using its tenant lock.
        await client.query("SELECT pg_advisory_xact_lock(9281735, hashtext($1))", [m.tenant]);
        const last = await client.query(
          `SELECT 1 FROM members WHERE login = $1 AND tenant = $2 AND role = 'admin'
           AND NOT EXISTS (
             SELECT 1 FROM members WHERE tenant = $2 AND role = 'admin' AND disabled_at IS NULL
               AND login <> $1 AND login <> ALL($3::text[])
           )`,
          [m.login, m.tenant, [...disabled]],
        );
        if (last.rowCount) return { status: 409, message: "Transfer workspace ownership to another member before closing the last admin account." };
      }
      const result = await client.query<{ outcome: string }>(
        "SELECT close_member_account($1) AS outcome", [m.login],
      );
      const outcome = result.rows[0]?.outcome;
      if (outcome === "last_admin") return { status: 409, message: "Transfer workspace ownership to another member before closing the last admin account." };
      if (outcome !== "closed") return { status: 404, message: "Account not found." };
      return undefined;
    });
    if (failure) {
      if (failure.retryAfterSec) reply.header("retry-after", String(failure.retryAfterSec));
      return reply.code(failure.status).send({ message: failure.message });
    }
    const secureFlag = process.env.COOKIE_SECURE === "true" ? "; Secure" : "";
    reply.header("set-cookie", `rx=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag}`);
    return { closed: true };
  });
}
