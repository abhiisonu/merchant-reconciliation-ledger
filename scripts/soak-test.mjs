import { execFileSync } from "node:child_process";

const BASE = process.env.E2E_URL || "http://127.0.0.1:8080";
const DURATION_SEC = Number(process.env.SOAK_SECONDS || "90");
const CONCURRENCY = Number(process.env.SOAK_CONCURRENCY || "6");
const PACE_MS = Number(process.env.SOAK_PACE_MS || "40");
const INJECT_WORKER_RESTART = process.env.SKIP_RESTART !== "1";

function sampleStats() {
  try {
    return execFileSync(
      "docker",
      ["stats", "--no-stream", "--format", "{{.Name}}={{.MemUsage}}", ...execFileSync("docker", ["compose", "--profile", "demo", "ps", "-q"], {encoding:"utf8"}).trim().split(/\s+/)],
      { encoding: "utf8" },
    )
      .trim()
      .split(/\r?\n/);
  } catch {
    return [];
  }
}

const login = await fetch(`${BASE}/api/v1/login`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-rupeetrace-client": "local" },
  body: JSON.stringify({ login: "analyst", password: "synthetic-demo" }),
});
if (!login.ok) throw new Error(`Login failed: ${login.status}`);
const cookie = login.headers.get("set-cookie").split(";")[0];

const startMs = Date.now();
const memBefore = sampleStats();
const memSamples = [{ elapsedSec: 0, stats: memBefore }];
const deadline = startMs + DURATION_SEC * 1000;
const midpoint = startMs + Math.floor((DURATION_SEC * 1000) / 2);
let restarted = false;
let queuedJobId = null;
let queuedJobCompletedAfterRestart = false;

const sampleTimer = setInterval(() => {
  memSamples.push({ elapsedSec: Math.round((Date.now() - startMs) / 1000), stats: sampleStats() });
}, Math.max(30_000, Math.floor((DURATION_SEC * 1000) / 5)));

const latencies = [];
let readOk = 0;
let writeOk = 0;
let clientErrors = 0;
let serverErrors = 0;

async function worker(workerIdx) {
  let iter = 0;
  while (Date.now() < deadline) {
    iter++;
    const op = iter % 5;
    const t0 = performance.now();
    try {
      let res;
      if (op === 0 || op === 1) {
        res = await fetch(`${BASE}/api/v1/ledger/journals`, { headers: { cookie } });
      } else if (op === 2) {
        res = await fetch(`${BASE}/api/v1/dashboard`, { headers: { cookie } });
      } else if (op === 3) {
        res = await fetch(`${BASE}/api/v1/ledger/journals`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "x-rupeetrace-client": "local",
            "idempotency-key": `soak-${workerIdx}-${iter}-${Date.now()}`,
          },
          body: JSON.stringify({
            source: `soak-${workerIdx}-${iter}-${Date.now()}`,
            bookedOn: "2026-12-17",
            eventType: "manual",
            legs: [
              { account: "Bank", amountPaise: "100" },
              { account: "Revenue", amountPaise: "-100" },
            ],
          }),
        });
      } else {
        res = await fetch(`${BASE}/api/v1/reconciliation/dry-run`, { headers: { cookie } });
      }
      await res.arrayBuffer();
      if (res.status >= 500) serverErrors++;
      else if (res.status >= 400) clientErrors++;
      else if (op === 3 && res.ok) writeOk++;
      else if (res.ok) readOk++;
    } catch {
      serverErrors++;
    }
    latencies.push(performance.now() - t0);

    if (workerIdx === 0 && INJECT_WORKER_RESTART && !restarted && Date.now() >= midpoint) {
      restarted = true;
      const qRes = await fetch(`${BASE}/api/v1/reconciliation/run-async`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", "x-rupeetrace-client": "local" },
        body: "{}",
      });
      if (qRes.ok) {
        queuedJobId = (await qRes.json()).jobId;
      }
      execFileSync("docker", ["compose", "--profile", "demo", "restart", "worker"], { stdio: "ignore" });
    }
    if (PACE_MS > 0) await new Promise((r) => setTimeout(r, PACE_MS));
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
clearInterval(sampleTimer);

if (queuedJobId) {
  for (let i = 0; i < 30; i++) {
    const jr = await fetch(`${BASE}/api/v1/jobs`, { headers: { cookie } });
    if (jr.ok) {
      const jobs = await jr.json();
      if (jobs.find((j) => j.id === queuedJobId)?.status === "completed") {
        queuedJobCompletedAfterRestart = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

const integrityRes = await fetch(`${BASE}/api/v1/integrity`, { headers: { cookie } });
const integrity = await integrityRes.json();
const memAfter = sampleStats();

latencies.sort((a, b) => a - b);
const p = (q) =>
  latencies.length === 0
    ? "0.00"
    : latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))].toFixed(2);
const totalOps = latencies.length;

const report = {
  durationSeconds: DURATION_SEC,
  concurrency: CONCURRENCY,
  workerRestartInjected: restarted,
  queuedJobId,
  queuedJobCompletedAfterRestart,
  totalRequests: totalOps,
  rps: Number((totalOps / DURATION_SEC).toFixed(1)),
  readOk,
  writeOk,
  clientErrors,
  serverErrors,
  p50Ms: Number(p(0.5)),
  p95Ms: Number(p(0.95)),
  p99Ms: Number(p(0.99)),
  integrityHealthy: Boolean(integrity.healthy),
  memSamples,
  memAfter,
};

console.log(JSON.stringify(report, null, 2));
if ((INJECT_WORKER_RESTART && (!restarted || !queuedJobId)) || !readOk || !writeOk || serverErrors > 0 || clientErrors > 0 || !integrity.healthy || (queuedJobId && !queuedJobCompletedAfterRestart)) {
  throw new Error(`Soak check failed: serverErrors=${serverErrors} clientErrors=${clientErrors} healthy=${integrity.healthy} jobRecovered=${queuedJobCompletedAfterRestart}`);
}
