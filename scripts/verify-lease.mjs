// Run only against a disposable local demo with an active worker.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { createPgPool } from "../packages/database/dist/index.js";

const url = process.env.DATABASE_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  throw new Error("Set DATABASE_URL for a disposable loopback database");
}
const pool = createPgPool(url, 3);
const tenant = "test-" + randomUUID();
const id = randomUUID();
const blocker = await pool.connect();
async function until(sql, value) {
  for (let n = 0; n < 100; n++) {
    if ((await pool.query(sql, [value])).rowCount === 1) return;
    await delay(100);
  }
  throw new Error("Worker did not reach expected state");
}
try {
  await blocker.query("BEGIN");
  await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 734))", [tenant]);
  await pool.query("INSERT INTO background_jobs(id,tenant,job_type) VALUES($1,$2,'reconciliation.run')", [id,tenant]);
  await until("SELECT FROM background_jobs WHERE id=$1 AND status='running'", id);
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  await until("SELECT FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))", pid);
  // Replace the claim while its transaction waits on this merchant only.
  const change = await pool.query("UPDATE background_jobs SET locked_by='replacement' WHERE id=$1 AND status='running'", [id]);
  assert.equal(change.rowCount,1);
  await blocker.query("COMMIT");
  await blocker.query("BEGIN");
  await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 734))", [tenant]);
  const runs = async () => (await pool.query("SELECT FROM reconciliation_runs WHERE tenant=$1",[tenant])).rowCount;
  assert.equal(await runs(), 0, "Displaced worker committed financial work");
  const requeued = await pool.query("UPDATE background_jobs SET status='queued', locked_by=NULL, locked_at=NULL WHERE id=$1 AND locked_by='replacement'", [id]);
  assert.equal(requeued.rowCount, 1);
  await blocker.query("COMMIT");
  await until("SELECT FROM background_jobs WHERE id=$1 AND status='completed' AND attempts=2",id);
  assert.equal(await runs(), 1);
  console.log("Displaced lease rolled back. Replacement completed exactly one reconciliation.");
} finally {
  await blocker.query("ROLLBACK");
  blocker.release();
  await pool.end();
}
