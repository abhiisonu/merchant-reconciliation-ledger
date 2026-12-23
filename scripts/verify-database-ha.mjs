import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const project = process.env.COMPOSE_PROJECT_NAME;
assert.match(
  project ?? "",
  /^rtverify[a-z0-9_-]*$/,
  "Use a disposable rtverify Compose project",
);
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 300000 }).trim();
const compose = (...args) =>
  docker(
    "compose",
    "-p",
    project,
    "-f",
    "compose.ha.yaml",
    "--profile",
    "application",
    ...args,
  );
const nodes = ["pg1", "pg2", "pg3"];

function sql(node, statement) {
  return compose(
    "exec",
    "-T",
    node,
    "psql",
    "-X",
    "-U",
    "rupeetrace",
    "-d",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-tAc",
    statement,
  );
}

async function waitFor(description, probe, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) {
      if (error?.message === "Multiple writable PostgreSQL nodes detected")
        throw error;
      // A recovering service can reject connections.
    }
    await delay(1000);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function primaryWithReplicas(minimum) {
  const primaries = [];
  for (const node of nodes) {
    try {
      if (sql(node, "SELECT NOT pg_is_in_recovery()") === "t")
        primaries.push(node);
    } catch {
      /* The crashed member is deliberately unavailable. */
    }
  }
  assert.ok(
    primaries.length <= 1,
    "Multiple writable PostgreSQL nodes detected",
  );
  const primary = primaries[0];
  if (!primary) return undefined;
  const sync = sql(
    primary,
    "SELECT count(*) FROM pg_stat_replication WHERE state='streaming' AND sync_state='sync'",
  );
  const streaming = sql(
    primary,
    "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'",
  );
  return Number(sync) >= 1 && Number(streaming) >= minimum
    ? primary
    : undefined;
}

const initialPrimary = await waitFor("primary and two streaming replicas", () =>
  primaryWithReplicas(2),
);
compose("up", "-d", "--build", "app", "worker");
const appId = compose("ps", "-q", "app");
const workerId = compose("ps", "-q", "worker");
const mapping = docker("port", appId, "3001/tcp");
assert.match(mapping, /^127\.0\.0\.1:\d+$/);
const base = `http://${mapping}`;
const ready = () =>
  fetch(`${base}/health/ready`, { signal: AbortSignal.timeout(5000) }).then(
    (response) => response.ok,
  );
await waitFor("application database readiness", ready);
const started = (id) =>
  docker("inspect", "-f", "{{.State.StartedAt}} {{.State.Running}}", id);
const initialProcesses = [started(appId), started(workerId)];

async function request(path, cookie = "", body) {
  const response = await fetch(base + "/api/v1/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined
        ? {}
        : {
            "content-type": "application/json",
            "x-rupeetrace-client": "local",
          }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, `${path}: ${response.status}`);
  return {
    data: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}

const { cookie } = await request("login", "", {
  login: "admin",
  password: "synthetic-demo",
});
assert.ok(cookie);
const id = randomUUID();
const invoice = {
  id,
  reference: `HA-${id}`,
  currency: "USD",
  foreignMinor: "1000",
  quoteNumerator: "83",
  quoteDenominator: "1",
  quoteSource: "Synthetic HA quote",
  date: "2026-12-05",
};
const booked = (await request("fx/invoices", cookie, invoice)).data;
assert.ok(booked.journalId);
const failureStarted = Date.now();
let restarted = false;
try {
  compose("stop", "etcd1");
  compose("kill", "-s", "SIGKILL", initialPrimary);
  const successor = await waitFor(
    "synchronous successor after primary crash",
    () => {
      const primary = primaryWithReplicas(1);
      return primary && primary !== initialPrimary ? primary : undefined;
    },
  );
  await waitFor("API reconnection without restart", ready);
  const recovered = await waitFor(
    "existing session and acknowledged invoice",
    async () => {
      const { data } = await request("fx", cookie);
      return data.invoices.some(
        (row) => row.id === id && row.journalId === booked.journalId,
      );
    },
  );
  assert.equal(recovered, true);
  const replay = (await request("fx/invoices", cookie, invoice)).data;
  assert.equal(replay.journalId, booked.journalId);
  const bank = `BANK-${id}`;
  await request("imports", cookie, {
    filename: "ha-bank.csv",
    csv: `kind,id,reference,date,amount_paise,fee_paise\nbank,${bank},${bank},2026-12-06,84000,0`,
    autoReconcile: false,
  });
  const settled = (
    await request(`fx/invoices/${id}/settlements`, cookie, {
      id: randomUUID(),
      bankId: bank,
      foreignMinor: "1000",
      feePaise: "100",
      evidenceReference: "Synthetic HA bank statement",
    })
  ).data;
  assert.ok(settled.journalId);
  const job = (await request("reconciliation/run-async", cookie, {})).data;
  await waitFor("worker job completion through promoted primary", async () =>
    (await request("jobs", cookie)).data.some(
      (row) => row.id === job.jobId && row.status === "completed",
    ),
  );
  assert.equal(
    (await request("dashboard", cookie)).data.integrity.healthy,
    true,
  );
  assert.deepEqual([started(appId), started(workerId)], initialProcesses);
  console.log(
    `Crash failover from ${initialPrimary} to ${successor}: acknowledged journal and session survived, new settlement and worker completed after ${((Date.now() - failureStarted) / 1000).toFixed(1)} seconds.`,
  );
  compose("start", "etcd1", initialPrimary);
  restarted = true;
  const finalPrimary = await waitFor(
    "former primary rejoining as a replica",
    () => primaryWithReplicas(2),
  );
  assert.equal(finalPrimary, successor);
  assert.equal(sql(initialPrimary, "SELECT pg_is_in_recovery()"), "t");
  console.log(
    "Former primary rejoined as a standby; all three PostgreSQL nodes restored.",
  );
} finally {
  if (!restarted) compose("start", "etcd1", initialPrimary);
}
