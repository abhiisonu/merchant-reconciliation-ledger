import { readFileSync, writeFileSync } from "node:fs";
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

// Retain searchable text and geometry only. Raster previews belong to interactive review.
const recognition = z.object({
  dimensions: z.tuple([z.int().positive(), z.int().positive()]),
  words: z.array(z.object({
    text: z.string(), line: z.string(), confidence: z.number(), box: z.array(z.number()).length(4),
  })),
  warning: z.string().optional(),
  preprocessed: z.boolean().optional(),
});
const archivedResult = z.union([
  recognition,
  z.object({ pages: z.array(recognition.extend({ page: z.number().int().positive() })).nonempty() }),
]);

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
let activeOcr = 0;

async function pruneExpiredState(): Promise<void> {
  await pool.query(`DELETE FROM idempotency_keys WHERE expires_at < now()`);
  await pool.query(`DELETE FROM sessions WHERE expires_at < now()`);
  await pool.query(
    `DELETE FROM auth_lockouts WHERE last_failed_at < now() - interval '24 hours'`,
  );
  await pool.query(
    `DELETE FROM worker_heartbeats WHERE last_heartbeat_at < now() - interval '1 day'`,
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
     SET status = 'queued',
         last_error = COALESCE(last_error, 'Requeued after stale worker lock expired'),
         next_run_at = now() + interval '5 seconds',
         locked_at = NULL,
         locked_by = NULL,
         updated_at = now()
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
  try {
    writeFileSync("/tmp/worker-heartbeat", String(Date.now()));
  } catch {
    // Non-fatal on platforms without /tmp (e.g., native Windows dev runs).
  }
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
            AND ($2::boolean OR job_type <> 'document.ocr')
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
      [workerId + ":" + randomUUID(), activeOcr < 2],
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
  const isOcr = job.job_type === "document.ocr";
  if (isOcr) activeOcr++;
  let ocrStatus: number | undefined;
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
    if (isOcr) {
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
        signal: AbortSignal.any([
          shutdownController.signal,
          AbortSignal.timeout(row.media_type === "application/pdf" ? 36_000 : 35_000),
        ]),
        redirect: "error",
      });
      if (res.status !== 200) {
        ocrStatus = res.status;
        await res.body?.cancel().catch(() => {});
        throw new Error(`OCR service responded ${res.status}`);
      }
      const data = await res.json();
      if (data?.digest !== digest) throw new Error("Unexpected OCR digest");
      await complete(pool, archivedResult.parse(data));
    } else {
      await withTransaction(
        pool,
        {
          tenant: job.tenant,
          actor: `worker:${workerId}`,
          traceId: typeof job.payload?.traceId === "string" ? job.payload.traceId : "",
        },
        { write: true, maxRetries: 3, statementTimeoutMs: 30_000 },
        async (client) => {
          if (job.job_type === "reconciliation.run") {
            // Existing and import-triggered jobs omit the tolerance.
            const tolerance = z.string().regex(/^(0|[1-9]\d{0,6})$/)
              .default("0").parse(job.payload?.tolerancePaise);
            return complete(client, await runReconciliation(client, BigInt(tolerance)));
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
    // Job errors are visible to workspace members. Parser diagnostics may quote source text.
    const abortedOnShutdown = isOcr && shutdownController.signal.aborted;
    const isTransient429 = ocrStatus === 429;
    const message = abortedOnShutdown
      ? "Requeued during worker shutdown"
      : isOcr
        ? (ocrStatus ? `OCR service responded ${ocrStatus}` : "Document recognition failed")
        : err instanceof Error ? err.message : String(err);
    const deadLetter = !abortedOnShutdown && !isTransient429 && job.attempts >= job.max_attempts;
    // Give the service a full PDF processing window before retrying a busy response,
    // and bound free 429 retries to 1 hour from creation so zombies cannot block dedup forever.
    const backoffSeconds = abortedOnShutdown ? 5 : isTransient429 ? 40 : Math.min(300, Math.pow(2, job.attempts));
    await pool.query(
      `UPDATE background_jobs
       SET status = CASE
             WHEN $6 AND now() - created_at >= interval '1 hour' AND attempts >= max_attempts THEN 'dead_letter'
             ELSE $2
           END,
           attempts = CASE
             WHEN $7 OR ($6 AND now() - created_at < interval '1 hour') THEN GREATEST(0, attempts - 1)
             ELSE attempts
           END,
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
        isTransient429,
        abortedOnShutdown,
      ],
    );
  } finally {
    clearInterval(leaseExtender);
    if (isOcr) activeOcr--;
  }
}

let running = true;
const shutdownController = new AbortController();
const activeJobs = new Set<Promise<void>>();
let wakeSleep: (() => void) | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let mainPromise: Promise<void> | null = null;

async function shutdown() {
  if (!running) return;
  running = false;
  shutdownController.abort();
  if (sleepTimer) {
    clearTimeout(sleepTimer);
    sleepTimer = null;
  }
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
  let lastRecovery = 0;
  let lastPrune = 0;
  while (running) {
    try {
      const now = Date.now();
      if (now - lastRecovery >= 30_000) {
        const count = await recoverStaleLocks();
        lastRecovery = now;
        if (count) console.log(JSON.stringify({ msg: "Recovered stale locks", count }));
      }
      if (now - lastPrune >= 120_000) {
        await pruneExpiredState();
        lastPrune = now;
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
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        wakeSleep = null;
        r();
      }, env.WORKER_POLL_MS);
      sleepTimer.unref?.();
    });
  }
}

mainPromise = main().catch((err) => {
  console.error(JSON.stringify({ msg: "Worker fatal error", err: String(err) }));
  process.exitCode = 1;
});
