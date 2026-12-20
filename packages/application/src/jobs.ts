import type {
  AuditEventDto,
  BackgroundJobDto,
} from "@rupeetrace/contracts";
import type { PoolClient } from "pg";
import { NotFoundError } from "./errors.js";

export async function enqueueJob(
  client: PoolClient,
  jobType: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO background_jobs (job_type, payload)
     VALUES ($1, $2::jsonb)
     RETURNING id::text`,
    [jobType, JSON.stringify(payload)],
  );
  return res.rows[0]!.id;
}

export async function listJobs(
  client: PoolClient,
  limit = 50,
): Promise<BackgroundJobDto[]> {
  const res = await client.query<{
    id: string;
    job_type: string;
    status: BackgroundJobDto["status"];
    attempts: number;
    max_attempts: number;
    last_error: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id::text, job_type, status, attempts, max_attempts, last_error, created_at, updated_at
     FROM background_jobs
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    jobType: r.job_type,
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function retryDeadLetterJob(
  client: PoolClient,
  id: string,
  allowDocumentOcr = false,
): Promise<void> {
  const res = await client.query(
    `UPDATE background_jobs
     SET status = 'queued', attempts = 0, next_run_at = now(), last_error = NULL, updated_at = now()
     WHERE id = $1::uuid AND status = 'dead_letter'
       AND (job_type <> 'document.ocr' OR ($2::boolean AND EXISTS (
         SELECT FROM preserved_documents d WHERE d.digest=background_jobs.payload->>'digest'
       )))
     RETURNING id`,
    [id, allowDocumentOcr],
  );
  if (res.rowCount === 0) {
    throw new NotFoundError("Dead-letter job not found");
  }
}

export async function listAuditEvents(
  client: PoolClient,
  limit = 100,
): Promise<AuditEventDto[]> {
  const res = await client.query<{
    id: string;
    actor: string;
    action: string;
    entity_type: string;
    entity_id: string;
    detail: Record<string, unknown>;
    chain_index: string;
    lamport_ts: string;
    prev_hash: string;
    entry_hash: string;
    created_at: Date;
  }>(
    `SELECT id::text, actor, action, entity_type, entity_id, detail,
            chain_index::text, lamport_ts::text, prev_hash, entry_hash, created_at
     FROM audit_events
     ORDER BY audit_events.chain_index DESC, seq DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    key: `${r.entity_type}/${r.entity_id}`,
    outcome: r.action,
    actor: r.actor,
    createdAt: r.created_at.toISOString(),
    chainIndex: r.chain_index,
    lamportTs: r.lamport_ts,
    prevHash: r.prev_hash,
    entryHash: r.entry_hash,
    detail: r.detail,
  }));
}
