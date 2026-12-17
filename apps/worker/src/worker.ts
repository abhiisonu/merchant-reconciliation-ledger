import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { runReconciliation, verifyIntegrity } from "@reconcilex/application";
import { createPgPool, withTransaction } from "@reconcilex/database";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  WORKER_POLL_MS: z.coerce.number().int().min(200).max(30000).default(1000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
});

const urlFile = process.env.DATABASE_URL_FILE;
const env = envSchema.parse(urlFile ? {...process.env,DATABASE_URL:readFileSync(urlFile,"utf8").trim()} : process.env);
const workerId = `${hostname()}-${process.pid}`;
const pool = createPgPool(env.DATABASE_URL, Math.max(6, env.WORKER_CONCURRENCY + 3));
pool.on("error", (err) => {
  console.error(JSON.stringify({ msg: "Worker pool error", err: String(err) }));
});

let processedTotal = 0n;
let failedTotal = 0n;
let outboxRelayedTotal = 0n;

async function pruneExpiredState(): Promise<void> {
  await pool.query(`DELETE FROM idempotency_keys WHERE expires_at < now()`);
  await pool.query(`DELETE FROM sessions WHERE expires_at < now()`);
  await pool.query(
    `DELETE FROM auth_lockouts WHERE last_failed_at < now() - interval '24 hours'`,
  );
}

interface ClaimedJob {
  id: string;
  tenant: string;
  job_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

async function recoverStaleLocks(): Promise<number> {
  const res = await pool.query(
    `UPDATE background_jobs
     SET status = 'queued', locked_at = NULL, locked_by = NULL, updated_at = now()
     WHERE status = 'running' AND locked_at < now() - interval '2 minutes'`,
  );
  return res.rowCount ?? 0;
}

async function upsertHeartbeat(): Promise<void> {
  await pool.query(
    `INSERT INTO worker_heartbeats (
       worker_id, concurrency, processed_total, failed_total, outbox_relayed_total, last_heartbeat_at
     )
     VALUES ($1, $2, $3::bigint, $4::bigint, $5::bigint, now())
     ON CONFLICT (worker_id) DO UPDATE
     SET concurrency = EXCLUDED.concurrency,
         processed_total = EXCLUDED.processed_total,
         failed_total = EXCLUDED.failed_total,
         outbox_relayed_total = EXCLUDED.outbox_relayed_total,
         last_heartbeat_at = now()`,
    [
      workerId,
      env.WORKER_CONCURRENCY,
      processedTotal.toString(),
      failedTotal.toString(),
      outboxRelayedTotal.toString(),
    ],
  );
}

async function relayOutboxBatch(batchSize = 25): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const claimed = await client.query<{
      id: string;
      tenant: string;
      topic: string;
      aggregate_type: string;
      aggregate_id: string;
      payload: unknown;
      trace_id: string;
    }>(
      `SELECT id::text, tenant, topic, aggregate_type, aggregate_id, payload, trace_id
       FROM outbox_events
       WHERE status = 'pending' AND next_attempt_at <= now()
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    if (claimed.rows.length === 0) {
      await client.query("COMMIT");
      return 0;
    }

    const ids: string[] = [];
    const digests: string[] = [];
    for (const row of claimed.rows) {
      const digest = createHash("sha256")
        .update(`${row.id}|${row.tenant}|${row.topic}|${row.aggregate_type}|${row.aggregate_id}|${JSON.stringify(row.payload)}`)
        .digest("hex");
      ids.push(row.id);
      digests.push(digest);
    }

    await client.query(
      `UPDATE outbox_events o
       SET status = 'delivered',
           attempts = o.attempts + 1,
           delivery_digest = u.digest,
           delivered_at = now()
       FROM UNNEST($1::uuid[], $2::text[]) AS u(id, digest)
       WHERE o.id = u.id`,
      [ids, digests],
    );
    await client.query("COMMIT");
    outboxRelayedTotal += BigInt(claimed.rows.length);
    return claimed.rows.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function claimNextJob(): Promise<ClaimedJob | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const res = await client.query<ClaimedJob>(
      `WITH next_job AS (
         SELECT id
         FROM background_jobs
         WHERE status = 'queued' AND next_run_at <= now()
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE background_jobs j
       SET status = 'running',
           attempts = j.attempts + 1,
           locked_at = now(),
           locked_by = $1,
           updated_at = now()
       FROM next_job
       WHERE j.id = next_job.id
       RETURNING j.id::text, j.tenant, j.job_type, j.payload, j.attempts, j.max_attempts`,
      [workerId],
    );
    await client.query("COMMIT");
    return res.rows[0] ?? null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function processJob(job: ClaimedJob): Promise<void> {
  const leaseExtender = setInterval(() => {
    void pool
      .query(
        `UPDATE background_jobs SET locked_at = now() WHERE id = $1::uuid AND status = 'running'`,
        [job.id],
      )
      .catch(() => {});
  }, 20_000);

  try {
    const result = await withTransaction(
      pool,
      {
        tenant: job.tenant,
        actor: `worker:${workerId}`,
        traceId: typeof job.payload?.traceId === "string" ? job.payload.traceId : "",
      },
      { write: true, maxRetries: 3 },
      async (client) => {
        if (job.job_type === "reconciliation.run") {
          return await runReconciliation(client);
        }
        if (job.job_type === "integrity.verify") {
          return await verifyIntegrity(client);
        }
        throw new Error(`Unknown job type: ${job.job_type}`);
      },
    );

    await pool.query(
      `UPDATE background_jobs
       SET status = 'completed', result = $2::jsonb, locked_at = NULL, locked_by = NULL, updated_at = now()
       WHERE id = $1::uuid`,
      [job.id, JSON.stringify(result)],
    );
    processedTotal += 1n;
  } catch (err) {
    failedTotal += 1n;
    const message = err instanceof Error ? err.message : String(err);
    const deadLetter = job.attempts >= job.max_attempts;
    const backoffSeconds = Math.min(300, Math.pow(2, job.attempts));
    await pool.query(
      `UPDATE background_jobs
       SET status = $2,
           last_error = $3,
           next_run_at = now() + ($4 || ' seconds')::interval,
           locked_at = NULL,
           locked_by = NULL,
           updated_at = now()
       WHERE id = $1::uuid`,
      [
        job.id,
        deadLetter ? "dead_letter" : "queued",
        message.slice(0, 1000),
        String(backoffSeconds),
      ],
    );
  } finally {
    clearInterval(leaseExtender);
  }
}

let running = true;
const activeJobs = new Set<Promise<void>>();

async function shutdown() {
  if (!running) return;
  running = false;
  if (activeJobs.size > 0) {
    await Promise.race([
      Promise.allSettled(activeJobs),
      new Promise((r) => setTimeout(r, 10_000)),
    ]);
  }
  await upsertHeartbeat().catch(() => {});
  await pool.end();
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

async function main() {
  const recovered = await recoverStaleLocks();
  if (recovered > 0) {
    console.log(JSON.stringify({ msg: "Recovered stale locks", count: recovered }));
  }
  let cycles = 0;
  while (running) {
    try {
      cycles++;
      if (cycles % 120 === 0) {
        await pruneExpiredState();
      }
      await upsertHeartbeat();
      await relayOutboxBatch(25);

      while (running && activeJobs.size < env.WORKER_CONCURRENCY) {
        const job = await claimNextJob();
        if (!job) break;
        const p = processJob(job).finally(() => {
          activeJobs.delete(p);
        });
        activeJobs.add(p);
      }

      if (activeJobs.size >= env.WORKER_CONCURRENCY) {
        await Promise.race(activeJobs);
        continue;
      }
    } catch (err) {
      console.error(JSON.stringify({ msg: "Worker poll error", err: String(err) }));
    }
    await new Promise((r) => setTimeout(r, env.WORKER_POLL_MS));
  }
}

void main();
