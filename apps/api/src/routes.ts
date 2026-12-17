import {
  ConflictError,
  MAX_EXACT_APPROVALS,
  NotFoundError,
  ValidationError,
  allocatePayment,
  approveExactProposals,
  computeOptimalAllocationFlow,
  createAccount,
  enqueueJob,
  exportLedgerCsv,
  getAuditMerkleSnapshot,
  getJournalDetail,
  getTrialBalance,
  importCsv,
  listAccountingPeriods,
  listAccounts,
  listAllocations,
  listAuditEvents,
  listExceptions,
  listImportBatches,
  listImportErrors,
  listInvoicesCursor,
  listJobs,
  listJournalsCursor,
  listOutboxSummary,
  listPaymentsCursor,
  listProposals,
  listSettlements,
  postAdjustment,
  postJournal,
  previewCsv,
  previewReconciliation,
  resolveException,
  retryDeadLetterJob,
  reviewProposal,
  runReconciliation,
  setAccountingPeriodStatus,
  unallocatePayment,
  verifyIntegrity,
} from "@reconcilex/application";
import {
  adjustmentRequestSchema,
  allocatePaymentSchema,
  createAccountSchema,
  cursorQuerySchema,
  importCsvSchema,
  postJournalSchema,
} from "@reconcilex/contracts";
import {
  CircuitOpenError,
  IdempotencyConflictError,
  IdempotencyInFlightError,
  canonicalRequestHash,
  claimIdempotency,
  completeIdempotency,
  getOrCreatePoolBreaker,
  getTxMetricsSnapshot,
  withTransaction,
} from "@reconcilex/database";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { member } from "./access.js";

function mapError(err: unknown, reply: FastifyReply) {
  if (err instanceof CircuitOpenError) {
    return reply.code(503).send({ message: err.message });
  }
  if (err instanceof ConflictError || err instanceof IdempotencyConflictError || err instanceof IdempotencyInFlightError) {
    return reply.code(409).send({ message: err.message });
  }
  if (err instanceof NotFoundError) {
    return reply.code(404).send({ message: err.message });
  }
  if (err instanceof ValidationError || err instanceof z.ZodError) {
    return reply.code(400).send({
      message: err instanceof z.ZodError ? "Invalid request payload" : err.message,
    });
  }
  return reply.code(500).send({ message: "Internal workspace error" });
}

async function withIdempotency<T>(
  req: FastifyRequest,
  reply: FastifyReply,
  client: PoolClient,
  tenant: string,
  body: unknown,
  fn: () => Promise<{ statusCode?: number; data: T }>,
) {
  const idemKey = req.headers["idempotency-key"];
  if (typeof idemKey !== "string" || idemKey.trim().length === 0) {
    const out = await fn();
    if (out.statusCode) reply.code(out.statusCode);
    return out.data;
  }
  if (idemKey.length > 128) {
    throw new ValidationError("Idempotency-Key too long");
  }
  const hash = canonicalRequestHash(req.method, req.url, body);
  const claim = await claimIdempotency(
    client,
    tenant,
    idemKey,
    req.method,
    req.url,
    hash,
  );
  if (claim.kind === "replay") {
    reply.code(claim.statusCode);
    return claim.body;
  }
  const out = await fn();
  const statusCode = out.statusCode ?? 200;
  await completeIdempotency(client, tenant, idemKey, statusCode, out.data);
  reply.code(statusCode);
  return out.data;
}

export function registerApiRoutes(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/me", async (req) => {
    const m = member(req);
    return { login: m.login, tenant: m.tenant, role: m.role };
  });

  app.get("/api/v1/dashboard", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        async (client) => {
          const [trialBalance, integrity, statsRes, recentRuns] =
            await Promise.all([
              getTrialBalance(client),
              verifyIntegrity(client),
              client.query<{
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
              ),
              client.query<{
                id: string;
                proposals_created: number;
                exceptions_created: number;
                ambiguous_count: number;
                duration_ms: number;
                created_at: Date;
              }>(
                `SELECT id::text, proposals_created, exceptions_created, ambiguous_count, duration_ms, created_at
                 FROM reconciliation_runs ORDER BY created_at DESC LIMIT 5`,
              ),
            ]);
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

  // Chart of Accounts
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

  // Ledger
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
      const query = cursorQuerySchema.parse(req.query);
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

  // Sub-ledger workflows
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

  // Data ingestion
  app.post("/api/v1/imports/preview", async (req, reply) => {
    try {
      member(req);
      const { csv } = z.object({ csv: z.string().max(2_000_000) }).parse(req.body);
      return previewCsv(csv);
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/imports", async (req, reply) => {
    try {
      const m = member(req);
      const body = importCsvSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            data: await importCsv(client, body),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/imports/batches", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listImportBatches(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  // Reconciliation
  const reconciliationOptions = z.object({
    tolerancePaise: z.string().regex(/^(0|[1-9]\d{0,6})$/).optional(),
  });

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
      const body = reconciliationOptions.optional().parse(req.body);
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

  app.post("/api/v1/reconciliation/run-async", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (client) => ({
          jobId: await enqueueJob(client, "reconciliation.run", {
            trigger: "manual",
          }),
        }),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/reconciliation/proposals", async (req, reply) => {
    try {
      const m = member(req);
      const { status } = z
        .object({ status: z.string().optional() })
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
      const body = z.strictObject({
        proposals: z.array(proposal).min(1).max(MAX_EXACT_APPROVALS),
      }).parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => withIdempotency(req, reply, client, m.tenant, body, async () => ({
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
          key: z.string().max(120),
          outcome: z.enum(["approved", "rejected"]),
          evidence: z.array(z.string()).max(2000),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => reviewProposal(client, body.key, body.outcome, body.evidence),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/reconciliation/exceptions", async (req, reply) => {
    try {
      const m = member(req);
      const { status } = z
        .object({ status: z.string().optional() })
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

  // Jobs, Audit & Integrity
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
          await retryDeadLetterJob(client, id);
          return { ok: true };
        },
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

  app.get("/api/v1/operations/telemetry", async (req, reply) => {
    try {
      const m = member(req);
      const [outboxData, workersRes] = await Promise.all([
        withTransaction(
          pool,
          { tenant: m.tenant, actor: m.login, traceId: req.id },
          { write: false },
          listOutboxSummary,
        ),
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
           ORDER BY last_heartbeat_at DESC
           LIMIT 20`,
        ),
      ]);

      const txSnap = getTxMetricsSnapshot();
      return {
        circuitState: getOrCreatePoolBreaker(pool).getState(),
        txRetriesTotal: txSnap.txRetriesTotal,
        txFailuresTotal: txSnap.txFailuresTotal,
        workers: workersRes.rows.map((w) => ({
          workerId: w.worker_id,
          concurrency: w.concurrency,
          processedTotal: w.processed_total,
          failedTotal: w.failed_total,
          outboxRelayedTotal: w.outbox_relayed_total,
          startedAt: w.started_at.toISOString(),
          lastHeartbeatAt: w.last_heartbeat_at.toISOString(),
        })),
        ...outboxData,
      };
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/openapi.json", async (req) => {
    member(req);
    return {
      openapi: "3.1.0",
      info: {
        title: "ReconcileX + LedgerCore API",
        version: "2.1.0",
        description:
          "Double-entry financial ledger (INR paise bigint), PostgreSQL RLS multi-tenancy, Edmonds-Karp + Meet-in-the-Middle reconciliation, and Merkle/Lamport audit verification.",
      },
      paths: {
        "/health/live": { get: { summary: "Process liveness probe" } },
        "/health/ready": { get: { summary: "PostgreSQL & circuit-breaker readiness probe" } },
        "/metrics": { get: { summary: "Prometheus text metrics & latency histograms" } },
        "/api/v1/login": { post: { summary: "Authenticate with brute-force lockout protection" } },
        "/api/v1/accounts": { get: { summary: "List chart of accounts" }, post: { summary: "Create account (Idempotency-Key supported)" } },
        "/api/v1/ledger/trial-balance": { get: { summary: "O(accounts) projection trial balance" } },
        "/api/v1/ledger/journals": { get: { summary: "Opaque keyset cursor journal query" }, post: { summary: "Post balanced journal via post_journal()" } },
        "/api/v1/invoices": { get: { summary: "Cursor-paginated invoices" } },
        "/api/v1/payments": { get: { summary: "Cursor-paginated receipts" } },
        "/api/v1/payments/allocate": { post: { summary: "Deterministic lock-ordered payment allocation" } },
        "/api/v1/imports": { post: { summary: "UNNEST bulk CSV ingest + quarantine" } },
        "/api/v1/reconciliation/run": { post: { summary: "Deterministic multi-pass + flow reconciliation" } },
        "/api/v1/reconciliation/dry-run": { get: { summary: "Preview pending proposals and open exceptions without saving a run" } },
        "/api/v1/reconciliation/proposals/approve-exact": { post: { summary: `Approve up to ${MAX_EXACT_APPROVALS} exact proposals in one transaction` } },
        "/api/v1/reconciliation/flow-solve": { post: { summary: "Edmonds-Karp bipartite max-flow + cycle ambiguity solver" } },
        "/api/v1/audit/merkle": { get: { summary: "Binary Merkle root & O(log N) inclusion proof" } },
        "/api/v1/audit/merkle/checkpoint": { post: { summary: "Persist Merkle root epoch checkpoint" } },
        "/api/v1/integrity": { get: { summary: "SQL double-entry, hash-chain, drift & Merkle verifier" } },
        "/api/v1/operations/telemetry": { get: { summary: "Worker heartbeats, outbox delivery & circuit state" } },
      },
    };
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

  app.get("/api/v1/ledger/journals/:id", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().regex(/^\d+$/) }).parse(req.params);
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
        (client) => unallocatePayment(client, id, reason),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/imports/batches/:id/errors", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listImportErrors(client, id),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/exports/ledger.csv", async (req, reply) => {
    try {
      const m = member(req);
      const csv = await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        exportLedgerCsv,
      );
      reply.header("content-type", "text/csv; charset=utf-8");
      reply.header("content-disposition", 'attachment; filename="reconcilex-ledger.csv"');
      return csv;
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
        .object({ period: z.string().regex(/^\d{4}-\d{2}$/) })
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
