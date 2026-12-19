import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { Member } from "./access.js";
import {
  demoMembers,
  demoPassword,
  matchesPassword,
  passwordCredentials,
} from "./credentials.js";

export const recoveryRedemptionPath = "/api/v1/account-recovery/redeem";
export const accountName = z.string().regex(/^[\w-]{1,50}$/);
const recoveryPayload = z.strictObject({
  login: accountName,
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().min(12).max(200),
});
const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const hasDemoUsername = (login: string) =>
  demoMembers.some(([demoLogin]) => demoLogin === login);

export async function issueRecoveryCode(
  pool: Pool,
  issuer: { adminLogin: string } | { ownerTenant: string },
  login: string,
) {
  if (hasDemoUsername(login)) {
    const { rows } = await pool.query<{ salt: string; digest: string }>(
      "SELECT salt, digest FROM members WHERE login = $1",
      [login],
    );
    if (await matchesPassword(demoPassword, rows[0])) return null;
  }
  const token = randomBytes(32).toString("hex");
  const hash = hashToken(token);
  const { rows } =
    "adminLogin" in issuer
      ? await pool.query<{ expiresAt: Date | null }>(
          'SELECT public.issue_member_recovery($1, $2, $3) AS "expiresAt"',
          [issuer.adminLogin, login, hash],
        )
      : await pool.query<{ expiresAt: Date | null }>(
          'SELECT public.issue_owner_recovery($1, $2, $3) AS "expiresAt"',
          [issuer.ownerTenant, login, hash],
        );
  const expiresAt = rows[0]?.expiresAt;
  return expiresAt ? { login, token, expiresAt } : null;
}

export function registerRecovery(
  app: FastifyInstance,
  pool: Pool,
  member: (request: FastifyRequest) => Member,
  disabled: ReadonlySet<string>,
) {
  app.post("/api/v1/account-recovery", async (req, reply) => {
    const actor = member(req);
    if (actor.role !== "admin")
      return reply.code(403).send({ message: "Administrator access required" });

    const parsed = z.strictObject({ login: accountName }).safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ message: "Enter a valid username" });

    const login = parsed.data.login;
    const issued = disabled.has(login)
      ? null
      : await issueRecoveryCode(pool, { adminLogin: actor.login }, login);
    if (!issued)
      return reply
        .code(404)
        .send({ message: "Workspace member unavailable for recovery" });
    return reply.code(201).send(issued);
  });

  app.post(recoveryRedemptionPath, async (req, reply) => {
    const parsed = recoveryPayload.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ message: "Invalid recovery details" });

    const unavailable = { message: "Recovery code expired or unavailable" };
    const { login, token, password } = parsed.data;
    if (disabled.has(login)) return reply.code(404).send(unavailable);
    if (hasDemoUsername(login) && password === demoPassword)
      return reply
        .code(400)
        .send({
          message: "Choose a password different from the demo password",
        });

    const tokenHash = hashToken(token);
    const available = await pool.query<{ valid: boolean }>(
      "SELECT public.member_recovery_available($1, $2) AS valid",
      [login, tokenHash],
    );
    if (!available.rows[0]?.valid) return reply.code(404).send(unavailable);

    const { salt, digest } = await passwordCredentials(password);
    const redeemed = await pool.query<{ valid: boolean }>(
      "SELECT public.redeem_member_recovery($1, $2, $3, $4) AS valid",
      [login, tokenHash, salt, digest],
    );
    if (!redeemed.rows[0]?.valid) return reply.code(404).send(unavailable);
    return { login };
  });
}
