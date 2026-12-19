import { performance } from "node:perf_hooks";
import { createPgPool, withTransaction } from "../packages/database/dist/index.js";
import { getTrialBalance, listJournalsCursor, runReconciliation } from "../packages/application/dist/index.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace";
const BASE_URL = process.env.BENCH_URL ?? "http://127.0.0.1:8080";

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function benchHttp(name, concurrency, totalRequests, fn) {
  const latencies = [];
  let ok = 0;
  let err = 0;
  let nextIdx = 0;
  const start = performance.now();

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= totalRequests) break;
      const t0 = performance.now();
      try {
        const r = await fn();
        await r.arrayBuffer();
        if (r.ok) ok++;
        else err++;
      } catch {
        err++;
      } finally {
        latencies.push(performance.now() - t0);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const durationMs = performance.now() - start;
  latencies.sort((a, b) => a - b);
  return {
    name,
    concurrency,
    totalRequests,
    ok,
    err,
    rps: Number(((totalRequests / durationMs) * 1000).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };
}

async function main() {
  const results = [];
  results.push(
    await benchHttp("GET /health/ready", 10, 200, () =>
      fetch(`${BASE_URL}/health/ready`),
    ),
  );

  // Authenticate once for authenticated read benchmark
  const loginRes = await fetch(`${BASE_URL}/api/v1/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-RupeeTrace-Client": "local" },
    body: JSON.stringify({ login: "analyst", password: "synthetic-demo" }),
  });
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  if (!loginRes.ok || !cookie) throw new Error("Benchmark login failed");
  {
    results.push(
      await benchHttp("GET /api/v1/dashboard", 8, 120, () =>
        fetch(`${BASE_URL}/api/v1/dashboard`, { headers: { Cookie: cookie } }),
      ),
    );
    results.push(
      await benchHttp("GET /api/v1/ledger/journals?limit=50", 8, 120, () =>
        fetch(`${BASE_URL}/api/v1/ledger/journals?limit=50`, {
          headers: { Cookie: cookie },
        }),
      ),
    );
  }

  if (results.some(r => r.err > 0)) throw new Error(JSON.stringify(results));
  const pool = createPgPool(DATABASE_URL, 8);
  const t0 = performance.now();
  await withTransaction(pool, { tenant: "demo", actor: "bench" }, { write: true }, runReconciliation);
  const reconMs = Number((performance.now() - t0).toFixed(2));

  const t1 = performance.now();
  await withTransaction(pool, { tenant: "demo", actor: "bench" }, { write: false }, (c) =>
    listJournalsCursor(c, { limit: 50 }),
  );
  const cursorMs = Number((performance.now() - t1).toFixed(2));

  const t2 = performance.now();
  await withTransaction(pool, { tenant: "demo", actor: "bench" }, { write: false }, getTrialBalance);
  const trialBalanceProjectionMs = Number((performance.now() - t2).toFixed(2));

  const explain = await pool.query(
    `EXPLAIN (ANALYZE, BUFFERS) SELECT j.id, p.account, p.amount FROM journals j JOIN postings p ON p.journal_id = j.id WHERE j.tenant = 'demo' ORDER BY j.id DESC, p.account DESC LIMIT 50`,
  );
  await pool.end();

  console.log(
    JSON.stringify(
      {
        http: results,
        db: { reconMs, cursorMs, trialBalanceProjectionMs },
        explainPlan: explain.rows.map((r) => r["QUERY PLAN"]),
      },
      null,
      2,
    ),
  );
}

void main();
