import { performance } from "node:perf_hooks";
import { createPgPool } from "../packages/database/dist/index.js";
import { runDeterministicReconciliation } from "../packages/domain/dist/index.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).hostname !== "127.0.0.1") {
  throw new Error("Use a disposable loopback PostgreSQL database.");
}
const pool = createPgPool(databaseUrl, 1);
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query(`CREATE TEMP TABLE bench_evidence AS
    SELECT i AS id, (i % 100)::int AS merchant, ('PAY-' || i)::text AS reference
    FROM generate_series(1,100000) i`);
  await client.query("ANALYZE bench_evidence");
  async function measure() {
    const result = [];
    for (let i = 0; i < 5; i++) {
      const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT id FROM bench_evidence WHERE merchant=42 AND reference='PAY-50042'`);
      const plan = rows[0]["QUERY PLAN"][0];
      result.push({ executionMs: plan["Execution Time"], scan: plan.Plan["Node Type"], rows: plan.Plan["Actual Rows"] });
    }
    return result;
  }
  const before = await measure();
  await client.query("CREATE INDEX ON bench_evidence (merchant,reference)");
  await client.query("ANALYZE bench_evidence");
  const after = await measure();
  await client.query("ROLLBACK");
  const matching = [];
  for (const count of [100, 1000, 5000]) {
    const records = Array.from({length: count}, (_, i) => [
      {id:"i"+i,kind:"invoice",externalId:"INV"+i,reference:"ORD"+i,businessDate:"2026-12-01",amountPaise:"100000",feePaise:"0"},
      {id:"p"+i,kind:"payment",externalId:"PAY"+i,reference:"ORD"+i,businessDate:"2026-12-01",amountPaise:"100000",feePaise:"0"},
    ]).flat();
    const decided = new Map(records.map(r=>["book/"+r.id,"approved"]));
    const start = performance.now();
    const result = runDeterministicReconciliation(records, decided);
    if(result.proposals.length!==count) throw new Error("Unexpected allocation count");
    matching.push({records:records.length, milliseconds:Number((performance.now()-start).toFixed(2)),proposals:result.proposals.length});
  }
  console.log(JSON.stringify({before,after,matching,processRssMiB:Math.round(process.memoryUsage().rss/1048576)},null,2));
} finally {
  client.release();
  await pool.end();
}
