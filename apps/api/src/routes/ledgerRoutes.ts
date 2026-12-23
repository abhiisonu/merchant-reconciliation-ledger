import {
  NotFoundError,
  allocatePayment,
  createAccount,
  getJournalDetail,
  getTrialBalance,
  listAccountingPeriods,
  listAccounts,
  listAllocations,
  listInvoicesCursor,
  listJournalsCursor,
  listPaymentsCursor,
  listSettlements,
  postAdjustment,
  postJournal,
  setAccountingPeriodStatus,
  unallocatePayment,
  verifyIntegrity,
} from "@rupeetrace/application";
import {
  adjustmentRequestSchema,
  allocatePaymentSchema,
  createAccountSchema,
  cursorQuerySchema,
  journalCursorQuerySchema,
  postJournalSchema,
} from "@rupeetrace/contracts";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { member } from "../access.js";
import { mapError, withIdempotency } from "./shared.js";

export function registerLedgerRoutes(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/dashboard", async (req, reply) => {
    try {
      const m = member(req);
      const query = req.query as { summary?: string; integrity?: string } | undefined;
      const summaryOnly = query?.summary === "1";
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: false },
        async (client) => {
          const statsRes = await client.query<{
            evidence_count: string;
            pending_proposals: string;
            open_exceptions: string;
            invoice_count: string;
            payment_count: string;
            settlement_count: string;
            queued_jobs: string;
          }>(
            `SELECT
               (SELECT count(*)::text FROM evidence) AS evidence_count,
               (SELECT count(*)::text FROM match_proposals WHERE status = 'pending') AS pending_proposals,
               (SELECT count(*)::text FROM reconciliation_exceptions WHERE status = 'open') AS open_exceptions,
               (SELECT count(*)::text FROM invoices) AS invoice_count,
               (SELECT count(*)::text FROM payments) AS payment_count,
               (SELECT count(*)::text FROM settlements WHERE status = 'settled') AS settlement_count,
               (SELECT count(*)::text FROM background_jobs WHERE status IN ('queued','running')) AS queued_jobs`,
          );
          if (summaryOnly) {
            return { stats: statsRes.rows[0] };
          }
          const trialBalance = await getTrialBalance(client);
          const integrity = query?.integrity === "1" ? await verifyIntegrity(client) : undefined;
          const recentRuns = await client.query<{
            id: string;
            proposals_created: number;
            exceptions_created: number;
            ambiguous_count: number;
            duration_ms: number;
            created_at: Date;
          }>(
            `SELECT id::text, proposals_created, exceptions_created, ambiguous_count, duration_ms, created_at
             FROM reconciliation_runs ORDER BY created_at DESC LIMIT 5`,
          );
          return {
            stats: statsRes.rows[0],
            trialBalance,
            integrity,
            recentRuns: recentRuns.rows.map((r) => ({
              id: r.id,
              proposalsCreated: r.proposals_created,
              exceptionsCreated: r.exceptions_created,
              ambiguousCount: r.ambiguous_count,
              durationMs: r.duration_ms,
              createdAt: r.created_at.toISOString(),
            })),
          };
        },
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/accounts", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: false },
        listAccounts,
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/accounts", async (req, reply) => {
    try {
      const m = member(req);
      const body = createAccountSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            statusCode: 201,
            data: await createAccount(client, body),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/ledger/trial-balance", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: false },
        getTrialBalance,
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/ledger/journals", async (req, reply) => {
    try {
      const m = member(req);
      const query = journalCursorQuerySchema.parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listJournalsCursor(client, query),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/ledger/journals/:id", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({
        id: z.string().refine(value => /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n),
      }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        async (client) => {
          const detail = await getJournalDetail(client, id);
          if (!detail) throw new NotFoundError("Journal not found");
          return detail;
        },
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/ledger/journals", async (req, reply) => {
    try {
      const m = member(req);
      const body = postJournalSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            statusCode: 201,
            data: { journalId: await postJournal(client, body) },
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/invoices", async (req, reply) => {
    try {
      const m = member(req);
      const query = cursorQuerySchema.parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listInvoicesCursor(client, query),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/payments", async (req, reply) => {
    try {
      const m = member(req);
      const query = cursorQuerySchema.parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listPaymentsCursor(client, query),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/payments/allocate", async (req, reply) => {
    try {
      const m = member(req);
      const body = allocatePaymentSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            data: await allocatePayment(client, body),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/allocations", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listAllocations(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/allocations/:id/unallocate", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const { reason } = z
        .object({ reason: z.string().trim().min(3).max(200) })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => withIdempotency(req,reply,client,m.tenant,{id,reason},async()=>({data:await unallocatePayment(client,id,reason)})),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/settlements", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listSettlements(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/adjustments", async (req, reply) => {
    try {
      const m = member(req);
      const body = adjustmentRequestSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            statusCode: 201,
            data: await postAdjustment(client, body),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/periods", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        listAccountingPeriods,
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/periods/:period/status", async (req, reply) => {
    try {
      const m = member(req);
      if (m.role !== "admin") {
        return reply.code(403).send({ message: "Admin role required to close or open periods" });
      }
      const { period } = z
        .object({ period: z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/) })
        .parse(req.params);
      const { status } = z
        .object({ status: z.enum(["open", "closed"]) })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => setAccountingPeriodStatus(client, period, status),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });
}
