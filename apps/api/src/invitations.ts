import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { Member } from "./access.js";

export const invitationRedemptionPath = "/api/v1/invitations/redeem";

const invitationPayload = z.strictObject({
  role: z.enum(["analyst", "auditor"]),
});
const redemptionPayload = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  login: z.string().regex(/^[\w-]{1,50}$/),
  password: z.string().min(12).max(200),
});
const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export function registerInvitations(
  app: FastifyInstance,
  pool: Pool,
  member: (request: FastifyRequest) => Member,
  passwordCredentials: (
    password: string,
  ) => Promise<{ salt: string; digest: string }>,
) {
  app.get("/api/v1/invitations", async (req, reply) => {
    const { tenant, role } = member(req);
    if (role !== "admin") {
      return reply.code(403).send({ message: "Administrator access required" });
    }
    const { rows } = await pool.query(
      `SELECT left(token_hash, 12) AS id, role, created_by AS "createdBy",
              created_at AS "createdAt", expires_at AS "expiresAt",
              redeemed_by AS "redeemedBy", redeemed_at AS "redeemedAt"
       FROM workspace_invitations
       WHERE tenant = $1
       ORDER BY created_at DESC LIMIT 50`,
      [tenant],
    );
    return rows;
  });

  app.post("/api/v1/invitations/:id/revoke", async (req, reply) => {
    const { tenant, role } = member(req);
    if (role !== "admin") {
      return reply.code(403).send({ message: "Administrator access required" });
    }
    const id = z.object({ id: z.string().regex(/^[a-f0-9]{12}$/) }).safeParse(req.params);
    if (!id.success) return reply.code(400).send({ message: "Invalid invitation id" });
    const res = await pool.query<{ revoked: boolean }>(
      "SELECT public.revoke_invitation($1, $2, $3) AS revoked",
      [member(req).login, tenant, id.data.id],
    );
    if (!res.rows[0]?.revoked) {
      return reply.code(404).send({ message: "Pending invitation not found" });
    }
    return { revoked: true };
  });

  app.post("/api/v1/invitations", async (req, reply) => {
    const { login, tenant, role } = member(req);
    if (role !== "admin") {
      return reply.code(403).send({ message: "Administrator access required" });
    }

    const parsed = invitationPayload.safeParse(req.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ message: "Select an analyst or auditor role" });
    }

    const token = randomBytes(32).toString("hex");
    const { rows } = await pool.query<{ expiresAt: Date }>(
      `INSERT INTO workspace_invitations (token_hash, tenant, role, created_by, expires_at)
       SELECT $1, $2, $3, $4, now() + interval '24 hours' FROM members
       WHERE login = $4 AND tenant = $2 AND role = 'admin' AND disabled_at IS NULL FOR SHARE
       RETURNING expires_at AS "expiresAt"`,
      [hashToken(token), tenant, parsed.data.role, login],
    );
    if (!rows[0]) return reply.code(403).send({ message: 'Administrator access required' });
    return reply
      .code(201)
      .send({ token, role: parsed.data.role, expiresAt: rows[0]!.expiresAt });
  });

  app.post(invitationRedemptionPath, async (req, reply) => {
    const parsed = redemptionPayload.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: "Invalid join details" });
    }

    const { token, login, password } = parsed.data;
    const tokenHash = hashToken(token);
    const unavailable = { message: "Invitation expired or unavailable" };
    const available = await pool.query(
      `SELECT 1 FROM workspace_invitations
       WHERE token_hash = $1 AND redeemed_at IS NULL AND expires_at > now()`,
      [tokenHash],
    );
    if (!available.rowCount) return reply.code(404).send(unavailable);

    const { salt, digest } = await passwordCredentials(password);
    // Lock the invitation until this statement has created the member and recorded redemption.
    const { rows } = await pool.query<{
      available: boolean;
      redeemed: boolean;
    }>(
      `WITH invitation AS (
         SELECT tenant, role FROM workspace_invitations
         WHERE token_hash = $1 AND redeemed_at IS NULL AND expires_at > clock_timestamp()
         FOR UPDATE
       ), new_member AS (
         INSERT INTO members (login, tenant, role, salt, digest)
         SELECT $2, tenant, role, $3, $4 FROM invitation
         ON CONFLICT (login) DO NOTHING
         RETURNING login
       ), redemption AS (
         UPDATE workspace_invitations
         SET redeemed_by = new_member.login, redeemed_at = clock_timestamp()
         FROM new_member WHERE token_hash = $1
         RETURNING token_hash
       )
       SELECT EXISTS (SELECT 1 FROM invitation) AS available,
              EXISTS (SELECT 1 FROM redemption) AS redeemed`,
      [tokenHash, login, salt, digest],
    );
    if (!rows[0]?.available) return reply.code(404).send(unavailable);
    if (!rows[0].redeemed) {
      return reply.code(409).send({ message: "Username already in use" });
    }
    return reply.code(201).send({ login });
  });
}
