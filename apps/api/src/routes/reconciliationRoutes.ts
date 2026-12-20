import {
  MAX_EXACT_APPROVALS,
  NotFoundError,
  approveExactProposals,
  computeOptimalAllocationFlow,
  enqueueJob,
  getAuditMerkleSnapshot,
  listAuditEvents,
  listExceptions,
  listJobs,
  listOutboxSummary,
  listProposals,
  previewReconciliation,
  resolveException,
  retryDeadLetterJob,
  reviewProposal,
  runReconciliation,
  verifyIntegrity,
} from "@rupeetrace/application";
import {
  getOrCreatePoolBreaker,
  getTxMetricsSnapshot,
  withTransaction,
} from "@rupeetrace/database";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { member } from "../access.js";
import { mapError, withIdempotency } from "./shared.js";

const reconciliationOptions = z.object({
  tolerancePaise: z.string().regex(/^(0|[1-9]\d{0,6})$/).optional(),
});

export function registerReconciliationRoutes(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/reconciliation/dry-run", async (req, reply) => {
    try {
      const m = member(req);
      const { tolerancePaise } = reconciliationOptions.strict().parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false, isolation: "REPEATABLE READ" },
        (client) => previewReconciliation(client, BigInt(tolerancePaise ?? "0")),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/run", async (req, reply) => {
    try {
      const m = member(req);
      const body = reconciliationOptions.strict().optional().parse(req.body);
      const tolerance = body?.tolerancePaise ? BigInt(body.tolerancePaise) : 0n;
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => runReconciliation(client, tolerance),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/run-async", async (req, reply) => {
    try {
      const m = member(req);
      const body = reconciliationOptions.strict().optional().parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (client) => ({
          jobId: await enqueueJob(client, "reconciliation.run", {
            trigger: "manual",
            tolerancePaise: body?.tolerancePaise ?? "0",
          }),
        }),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/flow-solve", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        computeOptimalAllocationFlow,
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/reconciliation/proposals", async (req, reply) => {
    try {
      const m = member(req);
      const { status } = z
        .object({ status: z.enum(["pending", "approved", "rejected", "stale"]).optional() })
        .parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listProposals(client, status),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/proposals/approve-exact", async (req, reply) => {
    try {
      const m = member(req);
      const proposal = z.strictObject({
        key: z.string().min(1).max(120),
        runId: z.string().uuid(),
        evidence: z.array(z.string().min(1)).min(1).max(2000),
      });
      const body = z
        .strictObject({
          proposals: z.array(proposal).min(1).max(MAX_EXACT_APPROVALS),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            data: await approveExactProposals(client, body.proposals),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/proposals/review", async (req, reply) => {
    try {
      const m = member(req);
      const body = z
        .object({
          key: z.string().min(1).max(120),
          runId: z.string().uuid(),
          outcome: z.enum(["approved", "rejected"]),
          evidence: z.array(z.string().min(1)).min(1).max(2000),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => reviewProposal(client, body.key, body.outcome, body.evidence, body.runId),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/reconciliation/exceptions", async (req, reply) => {
    try {
      const m = member(req);
      const { status } = z
        .object({ status: z.enum(["open", "resolved", "ignored"]).optional() })
        .parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listExceptions(client, status),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/reconciliation/exceptions/:id/resolve", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const body = z
        .object({
          status: z.enum(["resolved", "ignored"]),
          note: z.string().trim().min(2).max(300),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (client) => {
          await resolveException(client, id, body.status, body.note);
          return { ok: true };
        },
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/jobs", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listJobs(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/jobs/:id/retry", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (client) => {
          await retryDeadLetterJob(client, id, m.role === "admin" && Boolean(process.env.DOCUMENT_OCR_URL));
          return { ok: true };
        },
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/integrity", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        verifyIntegrity,
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/audit", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listAuditEvents(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/audit/merkle", async (req, reply) => {
    try {
      const m = member(req);
      const { leafIndex } = z
        .object({ leafIndex: z.coerce.number().int().min(0).optional() })
        .parse(req.query);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: false },
        (client) => getAuditMerkleSnapshot(client, leafIndex, false),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/audit/merkle/checkpoint", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: true },
        (client) => getAuditMerkleSnapshot(client, undefined, true),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/operations/idempotency/:key", async (req, reply) => {
    try {
      const m = member(req);
      const { key } = z.object({ key: z.string().min(1).max(128) }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        async (client) => {
          const res = await client.query<{
            status: string;
            response_code: number | null;
            response_body: unknown;
            created_at: Date;
          }>(
            `SELECT status, response_code, response_body, created_at
             FROM idempotency_keys WHERE idempotency_key = $1 AND tenant = $2`,
            [key, m.tenant],
          );
          if (res.rowCount === 0) throw new NotFoundError("Idempotency key not found");
          const row = res.rows[0]!;
          return {
            key,
            status: row.status,
            responseCode: row.response_code,
            responseBody: row.response_body,
            createdAt: row.created_at.toISOString(),
          };
        },
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/operations/telemetry", async (req, reply) => {
    try {
      const m = member(req);
      const isAdmin = m.role === "admin";
      const [outboxData, workersRes] = await Promise.all([
        withTransaction(
          pool,
          { tenant: m.tenant, actor: m.login, traceId: req.id },
          { write: false },
          listOutboxSummary,
        ),
        isAdmin
          ? getOrCreatePoolBreaker(pool).execute(() =>
              pool.query<{
                worker_id: string;
                concurrency: number;
                processed_total: string;
                failed_total: string;
                outbox_relayed_total: string;
                started_at: Date;
                last_heartbeat_at: Date;
              }>(
                `SELECT worker_id, concurrency, processed_total::text, failed_total::text,
                        outbox_relayed_total::text, started_at, last_heartbeat_at
                 FROM worker_heartbeats
                 WHERE last_heartbeat_at >= now() - interval '1 day'
                 ORDER BY last_heartbeat_at DESC
                 LIMIT 20`,
              ),
            )
          : Promise.resolve(null),
      ]);

      const txSnap = getTxMetricsSnapshot();
      return {
        circuitState: getOrCreatePoolBreaker(pool).getState(),
        ...(isAdmin
          ? {
              txRetriesTotal: txSnap.txRetriesTotal,
              txFailuresTotal: txSnap.txFailuresTotal,
              workers: (workersRes?.rows ?? []).map((w) => ({
                workerId: w.worker_id,
                concurrency: w.concurrency,
                processedTotal: w.processed_total,
                failedTotal: w.failed_total,
                outboxRelayedTotal: w.outbox_relayed_total,
                startedAt: w.started_at.toISOString(),
                lastHeartbeatAt: w.last_heartbeat_at.toISOString(),
              })),
            }
          : { workers: [] }),
        ...outboxData,
      };
    } catch (err) {
      return mapError(err, reply);
    }
  });
}
