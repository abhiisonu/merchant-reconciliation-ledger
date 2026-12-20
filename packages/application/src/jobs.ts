import type {
  AuditEventDto,
  BackgroundJobDto,
  OutboxEventDto,
} from "@rupeetrace/contracts";
import {
  buildMerkleProof,
  computeMerkleRoot,
  merkleLeafHash,
  verifyMerkleProof,
} from "@rupeetrace/domain";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError } from "./errors.js";

export async function emitOutboxEvent(
  client: PoolClient,
  topic: string,
  aggregateType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO outbox_events (topic, aggregate_type, aggregate_id, payload, trace_id)
     VALUES ($1, $2, $3, $4::jsonb, COALESCE(NULLIF(current_setting('app.trace_id', true), ''), ''))
     RETURNING id::text`,
    [topic, aggregateType, aggregateId, JSON.stringify(payload)],
  );
  return res.rows[0]!.id;
}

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

export async function getAuditMerkleSnapshot(
  client: PoolClient,
  targetIndex?: number,
  persistCheckpoint = false,
) {
  // A cursor pins the ordered event set without retaining every raw event in JS.
  // Refuse an oversized snapshot instead of certifying an incomplete prefix.
  await client.query(`DECLARE audit_snapshot NO SCROLL CURSOR FOR
    SELECT id::text, lamport_ts::text, actor, action, entity_type, entity_id, entry_hash
    FROM audit_events ORDER BY chain_index ASC, seq ASC`);
  const leaves: string[] = [];
  let maxLamportTs = "0";
  try {
    while (true) {
      const { rows } = await client.query<{
        id: string; lamport_ts: string; actor: string; action: string;
        entity_type: string; entity_id: string; entry_hash: string;
      }>("FETCH FORWARD 1000 FROM audit_snapshot");
      if (leaves.length + rows.length > 100_000)
        throw new ConflictError("Audit snapshot exceeds the 100,000 event limit.");
      for (const r of rows) {
        leaves.push(merkleLeafHash(`${r.lamport_ts}|${r.id}|${r.actor}|${r.action}|${r.entity_type}|${r.entity_id}|${r.entry_hash}`));
        if (BigInt(r.lamport_ts) > BigInt(maxLamportTs)) maxLamportTs = r.lamport_ts;
      }
      if (rows.length < 1000) break;
    }
  } finally {
    await client.query("CLOSE audit_snapshot");
  }
  if (targetIndex !== undefined &&
      (!Number.isSafeInteger(targetIndex) || targetIndex < 0 || targetIndex >= leaves.length))
    throw new NotFoundError("Audit event not found.");
  const sampleProof = leaves.length ? buildMerkleProof(leaves, targetIndex ?? leaves.length - 1) : null;
  const merkleRoot = sampleProof?.root ?? computeMerkleRoot([]);

  if (persistCheckpoint) {
    await client.query(
      `INSERT INTO merkle_checkpoints (leaf_count, merkle_root, max_lamport_ts)
       VALUES ($1, $2, $3::bigint)`,
      [leaves.length, merkleRoot, maxLamportTs],
    );
  }

  return {
    leafCount: leaves.length,
    merkleRoot,
    maxLamportTs,
    sampleProof,
    verified: sampleProof ? verifyMerkleProof(sampleProof) : true,
  };
}

export async function listOutboxSummary(client: PoolClient) {
  const [countsRes, recentRes, ckptRes] = await Promise.all([
    client.query<{ status: string; c: number }>(
      `SELECT status, count(*)::int AS c FROM outbox_events GROUP BY status`,
    ),
    client.query<{
      id: string;
      topic: string;
      aggregate_type: string;
      aggregate_id: string;
      status: OutboxEventDto["status"];
      attempts: number;
      max_attempts: number;
      delivery_digest: string | null;
      last_error: string | null;
      created_at: Date;
      delivered_at: Date | null;
    }>(
      `SELECT id::text, topic, aggregate_type, aggregate_id, status, attempts,
              max_attempts, delivery_digest, last_error, created_at, delivered_at
       FROM outbox_events
       ORDER BY created_at DESC
       LIMIT 25`,
    ),
    client.query<{
      leaf_count: number;
      merkle_root: string;
      max_lamport_ts: string;
      created_at: Date;
    }>(
      `SELECT leaf_count, merkle_root, max_lamport_ts::text, created_at
       FROM merkle_checkpoints
       ORDER BY created_at DESC
       LIMIT 1`,
    ),
  ]);

  const counts = { pending: 0, delivered: 0, deadLetter: 0 };
  for (const r of countsRes.rows) {
    if (r.status === "pending") counts.pending = r.c;
    else if (r.status === "delivered") counts.delivered = r.c;
    else if (r.status === "dead_letter") counts.deadLetter = r.c;
  }

  const ckpt = ckptRes.rows[0];
  return {
    outboxCounts: counts,
    recentOutbox: recentRes.rows.map((r) => ({
      id: r.id,
      topic: r.topic,
      aggregateType: r.aggregate_type,
      aggregateId: r.aggregate_id,
      status: r.status,
      attempts: r.attempts,
      maxAttempts: r.max_attempts,
      deliveryDigest: r.delivery_digest,
      lastError: r.last_error,
      createdAt: r.created_at.toISOString(),
      deliveredAt: r.delivered_at ? r.delivered_at.toISOString() : null,
    })),
    latestMerkleCheckpoint: ckpt
      ? {
          leafCount: ckpt.leaf_count,
          merkleRoot: ckpt.merkle_root,
          maxLamportTs: ckpt.max_lamport_ts,
          createdAt: ckpt.created_at.toISOString(),
        }
      : null,
  };
}
