import {
  listCredits,
  listPaymentReturns,
  recordPaymentReturn,
  reversePaymentReturn,
  traceCredit,
  settleCredit,
  NotFoundError,
} from "@rupeetrace/application";
import {
  ConflictError,
  lockReconciliation,
  postJournal,
} from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { member } from "./access.js";
import { mapError, withIdempotency } from "./routes/shared.js";

import { readFile } from "node:fs/promises";

async function snapshot(db: PoolClient) {
  const audit = (
    await db.query<{
      key: string;
      outcome: string;
      detail: { title: string; evidence: string[]; legs?: [string, string][] };
      actor: string;
      created_at: Date;
    }>(
      `SELECT key, outcome, detail, actor, created_at
       FROM decisions
       ORDER BY created_at DESC, key
       LIMIT 200`,
    )
  ).rows;

  return { audit };
}

function handleErr(err: unknown, reply: FastifyReply) {
  if (err instanceof NotFoundError)
    return reply.code(404).send({ message: err.message });
  if (err instanceof ConflictError) {
    return reply.code(409).send({ message: err.message });
  }
  if (err instanceof z.ZodError) {
    return reply.code(400).send({ message: "Invalid request" });
  }
  if ((err as { name?: string })?.name === "ValidationError") {
    return reply.code(400).send({ message: (err as Error).message });
  }
  if ((err as { name?: string })?.name === "CircuitOpenError") {
    return reply.code(503).send({ message: (err as Error).message });
  }
  reply.log.error(
    { code: (err as { code?: string })?.code },
    "Workspace operation failed",
  );
  return reply.code(500).send({ message: "Workspace operation failed" });
}

export function registerWorkbench(app: FastifyInstance, pool: Pool): void {
  const bankId = z.object({ id: z.string().min(1).max(120) });
  app.get("/api/v1/credits", async (req, reply) => {
    try {
      const m = member(req);
      const q = z
        .object({
          filter: z.enum(["all", "open", "settled"]).default("all"),
          search: z.string().max(120).default(""),
          page: z.coerce.number().int().min(0).max(10000).default(0),
        })
        .parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (c) => listCredits(c, q.filter, q.search, q.page),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });
  app.get("/api/v1/credits/:id", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = bankId.parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (c) => traceCredit(c, id),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });
  app.post("/api/v1/credits/:id/settle", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = bankId.parse(req.params);
      const { payout, reason } = z
        .object({
          payout: z.string().min(1).max(120),
          reason: z.string().trim().min(10).max(300),
        })
        .parse(req.body);
      const rawBody = { payout, reason };
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (c) =>
          withIdempotency(req, reply, c, m.tenant, rawBody, async () => ({
            data: await settleCredit(c, id, payout, reason),
          })),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });

  const idParam = z.object({ id: z.uuid() });
  const returnFields = z.object({
    reference: z
      .string()
      .trim()
      .regex(/^[\w-]{1,64}$/),
    date: z.iso.date(),
    reason: z.string().trim().min(3).max(300),
  });
  app.get("/api/v1/payments/:id/returns", async (req, reply) => {
    try {
      const { id } = idParam.parse(req.params);
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (c) => listPaymentReturns(c, id),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });
  app.post("/api/v1/payments/:id/returns", async (req, reply) => {
    try {
      const { id } = idParam.parse(req.params);
      const m = member(req);
      const body = returnFields
        .extend({
          kind: z.enum(["refund", "chargeback"]),
          amountPaise: z.string().regex(/^[1-9]\d{0,13}$/),
          feePaise: z
            .string()
            .regex(/^(0|[1-9]\d{0,13})$/)
            .default("0"),
        })
        .refine((v) => v.kind === "chargeback" || v.feePaise === "0")
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (c) =>
          withIdempotency(req, reply, c, m.tenant, body, async () => ({
            data: await recordPaymentReturn(c, { ...body, paymentId: id }),
          })),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });
  app.post("/api/v1/payment-returns/:id/reverse", async (req, reply) => {
    try {
      const { id } = idParam.parse(req.params);
      const { reference, date, reason } = returnFields.parse(req.body);
      const m = member(req);
      const rawBody = { reference, date, reason };
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (c) =>
          withIdempotency(req, reply, c, m.tenant, rawBody, async () => ({
            data: await reversePaymentReturn(c, id, reference, date, reason),
          })),
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });

  app.get("/api/v1/workspace", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        snapshot,
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });

  app.get("/api/v1/example", async () => ({
    csv: await readFile(
      new URL("../../../fixtures/indian-merchant-worked.csv", import.meta.url),
      "utf8",
    ),
  }));

  app.post("/api/v1/reverse", async (req, reply) => {
    try {
      const m = member(req);
      const { key, reason } = z
        .object({
          key: z.string().max(100),
          reason: z.string().trim().min(3).max(200),
        })
        .parse(req.body);

      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (c) => {
          await lockReconciliation(c);
          const state = {
            audit: (
              await c.query<{
                key: string;
                outcome: string;
                detail: { title: string; evidence: string[] };
              }>(
                "SELECT key, outcome, detail FROM decisions WHERE key = ANY($1::text[])",
                [[key, `reverse/${key}`]],
              )
            ).rows,
          };
          const original = state.audit.find(
            (a) => a.key === key && a.outcome === "approved",
          );
          if (
            !original ||
            key.startsWith("reverse/") ||
            state.audit.some((a) => a.key === `reverse/${key}`)
          ) {
            throw new ConflictError("This event cannot be reversed");
          }

          // Allocation rows can be reversed separately, including individual
          // invoices in a bundle. Never compensate their parent journal twice.
          if (key.startsWith("allocate")) {
            throw new ConflictError(
              "Reverse individual allocations in the subledger",
            );
          }
          if (key.startsWith("book/")) {
            const payment = await c.query(
              `UPDATE payments SET status = 'reversed'
               WHERE journal_id = (SELECT id FROM journals WHERE source = $1)
               AND allocated_paise = 0 AND returned_paise = 0 AND status <> 'reversed' RETURNING external_id`,
              [key],
            );
            const invoice = await c.query(
              `UPDATE invoices SET status = 'reversed'
               WHERE journal_id = (SELECT id FROM journals WHERE source = $1)
               AND allocated_paise = 0 AND status <> 'reversed'`,
              [key],
            );
            if (!payment.rowCount && !invoice.rowCount) {
              throw new ConflictError("Reverse dependent allocations first");
            }
            if (
              payment.rowCount &&
              (
                await c.query(
                  "SELECT 1 FROM settlements WHERE payment_external_id = $1 AND status = 'settled'",
                  [payment.rows[0].external_id],
                )
              ).rowCount
            ) {
              throw new ConflictError("Reverse dependent settlements first");
            }
          } else if (key.startsWith("settle")) {
            const dependent = await c.query(
              `SELECT FROM settlements s JOIN payments p ON p.external_id=s.payment_external_id
               JOIN journals j ON j.id=s.journal_id WHERE j.source=$1 AND p.returned_paise>0`,
              [key],
            );
            if (dependent.rowCount)
              throw new ConflictError(
                "Reverse linked refunds and chargebacks first",
              );
            const changed = await c.query(
              `UPDATE settlements SET status = 'reversed'
               WHERE journal_id = (SELECT id FROM journals WHERE source = $1) AND status = 'settled'`,
              [key],
            );
            if (!changed.rowCount)
              throw new ConflictError("No active settlement");
          } else {
            throw new ConflictError("Unsupported decision type");
          }

          const reversed = `reverse/${key}`;
          const origPostings = (
            await c.query<{ account: string; amount: string }>(
              `SELECT p.account, (-p.amount)::text AS amount
               FROM postings p
               JOIN journals j ON j.id = p.journal_id
               WHERE j.source = $1`,
              [key],
            )
          ).rows;

          const todayIst = (
            await c.query<{ d: string }>(
              `SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`,
            )
          ).rows[0]!.d;

          await postJournal(c, {
            source: reversed,
            bookedOn: todayIst,
            eventType: "reversal",
            legs: origPostings.map((p) => ({
              account: p.account,
              amountPaise: p.amount,
            })),
          });

          await c.query(
            `INSERT INTO decisions(key, outcome, detail) VALUES($1, 'approved', $2)`,
            [
              reversed,
              JSON.stringify({
                title: `Reverse ${original.detail.title}`,
                reason,
                evidence: original.detail.evidence,
              }),
            ],
          );

          await c.query(
            `UPDATE match_proposals SET status = 'stale', updated_at = now()
             WHERE status = 'pending' AND evidence ?| $1::text[]`,
            [original.detail.evidence],
          );
          await c.query(
            `INSERT INTO audit_events(action, entity_type, entity_id, detail)
             VALUES ('journal.reversed', 'decision', $1, $2::jsonb)`,
            [key, JSON.stringify({ reason, reversal: reversed })],
          );
          return { outcome: "reversed" };
        },
      );
    } catch (err) {
      if (err instanceof Error && (err.name === "IdempotencyConflictError" || err.name === "IdempotencyInFlightError")) {
        return mapError(err, reply);
      }
      return handleErr(err, reply);
    }
  });
}
