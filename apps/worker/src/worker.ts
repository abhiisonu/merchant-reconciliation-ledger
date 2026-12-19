import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { runReconciliation, verifyIntegrity } from "@rupeetrace/application";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  DOCUMENT_OCR_URL: z.string().url().optional(),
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
  locked_by: string;
  id: string;
  tenant: string;
  job_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

async function recoverStaleLocks(): Promise<number> {
  const dead = await pool.query(
    `UPDATE background_jobs
     SET status = 'dead_letter',
         last_error = COALESCE(last_error, 'Stale worker lock expired after max attempts'),
         locked_at = NULL,
         locked_by = NULL,
         updated_at = now()
     WHERE status = 'running' AND locked_at < now() - interval '2 minutes' AND attempts >= max_attempts`,
  );
  const res = await pool.query(
    `UPDATE background_jobs
     SET status = 'queued', locked_at = NULL, locked_by = NULL, updated_at = now()
     WHERE status = 'running' AND locked_at < now() - interval '2 minutes' AND attempts < max_attempts`,
  );
  return (dead.rowCount ?? 0) + (res.rowCount ?? 0);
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
       RETURNING j.id::text, j.tenant, j.job_type, j.payload, j.attempts, j.max_attempts, j.locked_by`,
      [workerId + ":" + randomUUID()],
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
        `UPDATE background_jobs SET locked_at = now() WHERE id = $1::uuid AND status = 'running' AND locked_by = $2`,
        [job.id, job.locked_by],
      )
      .catch(() => {});
  }, 20_000);

  try {
    const complete = async (db: Pick<typeof pool, "query">, result: unknown) => {
      const updated = await db.query(
        `UPDATE background_jobs
         SET status = 'completed', result = $2::jsonb, last_error = NULL,
             locked_at = NULL, locked_by = NULL, updated_at = now()
         WHERE id = $1::uuid AND status = 'running' AND locked_by = $3`,
        [job.id, JSON.stringify(result), job.locked_by],
      );
      if (updated.rowCount !== 1) throw new Error("Job lease lost");
    };
    if (job.job_type === "document.ocr") {
      if (!env.DOCUMENT_OCR_URL) throw new Error("DOCUMENT_OCR_URL is not configured on worker");
      const digest = String(job.payload?.digest ?? "");
      if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Invalid document digest");
      const row = await withTransaction(
        pool,
        {
          tenant: job.tenant,
          actor: `worker:${workerId}`,
          traceId: typeof job.payload?.traceId === "string" ? job.payload.traceId : "",
        },
        { write: false, maxRetries: 2 },
        async (client) => {
          const doc = await client.query<{ media_type: string; content: Buffer }>(
            `SELECT media_type, content FROM preserved_documents WHERE digest = $1 LIMIT 1`,
            [digest],
          );
          return doc.rows[0] ?? null;
        },
      );
      if (!row) throw new Error(`Archived document ${digest} not found`);
      const lang = job.payload?.lang === "eng+hin" ? "eng+hin" : "eng";
      const res = await fetch(env.DOCUMENT_OCR_URL, {
        method: "POST",
        headers: { "Content-Type": row.media_type, "x-ocr-lang": lang },
        body: Uint8Array.from(row.content),
        signal: AbortSignal.timeout(row.media_type === "application/pdf" ? 36_000 : 35_000),
        redirect: "error",
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`OCR service responded ${res.status}`);
      }
      await complete(pool, await res.json());
    } else {
      await withTransaction(
        pool,
        {
          tenant: job.tenant,
          actor: `worker:${workerId}`,
          traceId: typeof job.payload?.traceId === "string" ? job.payload.traceId : "",
        },
        { write: true, maxRetries: 3 },
        async (client) => {
          if (job.job_type === "reconciliation.run") {
            return complete(client, await runReconciliation(client));
          }
          if (job.job_type === "integrity.verify") {
            return complete(client, await verifyIntegrity(client));
          }
          throw new Error(`Unknown job type: ${job.job_type}`);
        },
      );
    }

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
       WHERE id = $1::uuid AND locked_by = $5`,
      [
        job.id,
        deadLetter ? "dead_letter" : "queued",
        message.slice(0, 1000),
        String(backoffSeconds),
        job.locked_by,
      ],
    );
  } finally {
    clearInterval(leaseExtender);
  }
}

let running = true;
const activeJobs = new Set<Promise<void>>();
let wakeSleep: (() => void) | null = null;
let mainPromise: Promise<void> | null = null;

async function shutdown() {
  if (!running) return;
  running = false;
  wakeSleep?.();
  if (mainPromise) {
    await Promise.race([mainPromise, new Promise((r) => setTimeout(r, 15_000).unref())]);
  }
  if (activeJobs.size > 0) {
    await Promise.race([
      Promise.allSettled(activeJobs),
      new Promise((r) => setTimeout(r, 38_000).unref()),
    ]);
  }
  await upsertHeartbeat().catch(() => {});
  await pool.end();
}
process.on("SIGINT", () => {
  shutdown().catch((err) => {
    console.error(JSON.stringify({ msg: "Worker shutdown error", err: String(err) }));
    process.exitCode = 1;
  });
});
process.on("SIGTERM", () => {
  shutdown().catch((err) => {
    console.error(JSON.stringify({ msg: "Worker shutdown error", err: String(err) }));
    process.exitCode = 1;
  });
});

async function main() {
  const recovered = await recoverStaleLocks();
  if (recovered > 0) {
    console.log(JSON.stringify({ msg: "Recovered stale locks", count: recovered }));
  }
  let cycles = 0;
  while (running) {
    try {
      cycles++;
      if (cycles % 30 === 0) {
        await recoverStaleLocks();
      }
      if (cycles % 120 === 0) {
        await pruneExpiredState();
      }
      await upsertHeartbeat();
      await relayOutboxBatch(25);

      while (running && activeJobs.size < env.WORKER_CONCURRENCY) {
        const job = await claimNextJob();
        if (!job) break;
        const p = processJob(job).catch(() => {
          // A failed status write leaves a recoverable lease. Keep polling other work.
          console.error(JSON.stringify({ msg: "Job status write failed", id: job.id }));
        }).finally(() => {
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
    if (!running) break;
    await new Promise<void>((r) => {
      wakeSleep = r;
      setTimeout(() => {
        wakeSleep = null;
        r();
      }, env.WORKER_POLL_MS);
    });
  }
}

mainPromise = main().catch((err) => {
  console.error(JSON.stringify({ msg: "Worker fatal error", err: String(err) }));
  process.exitCode = 1;
});
