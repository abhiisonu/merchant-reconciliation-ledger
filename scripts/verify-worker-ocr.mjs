// Destructive service interruptions are confined to a disposable local Compose stack.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { createPgPool } from "../packages/database/dist/index.js";

const project = process.env.COMPOSE_PROJECT_NAME;
assert.match(project ?? "", /^rtverify[a-z0-9_-]*$/);
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const service = name => {
  const id = docker("compose", "-p", project, "-f", "compose.yaml", "-f", "compose.ocr.yaml",
    "--profile", "demo", "ps", "-q", name);
  assert.match(id, /^[a-f0-9]{12,64}$/);
  return id;
};
const db = service("db");
const worker = service("worker");
const ocr = service("ocr");
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(docker("port", db, "5432/tcp"), url.host);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
let content;
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 160 } });
  await page.setContent('<p style="font: 44px Arial">INVOICE 123456</p>');
  content = await page.screenshot();
} finally {
  await browser.close();
}
const digest = createHash("sha256").update(content).digest("hex");
const tenant = "ocr-drill-" + randomUUID();
const id = randomUUID();
const started = () => docker("inspect", "-f", "{{.State.StartedAt}} {{.State.Running}}", worker);
let cold;
try {
  docker("stop", db);
  docker("restart", worker);
  cold = started();
  await delay(5500);
  assert.match(cold, / true$/);
  assert.equal(started(), cold);
} finally {
  docker("start", db);
}
for (let i = 0; i < 60; i++) {
  if (docker("inspect", "-f", "{{.State.Health.Status}}", db) === "healthy") break;
  await delay(1000);
}
const pool = createPgPool(url.href, 2);
async function waitFor(status, seconds) {
  for (let i = 0; i < seconds; i++) {
    const { rows: [row] } = await pool.query(
      "SELECT status,attempts,result FROM background_jobs WHERE id=$1", [id]);
    if (row.status === status) return row;
    assert.notEqual(row.status, "dead_letter");
    await delay(1000);
  }
  throw new Error("Timed out waiting for " + status);
}
try {
  await pool.query(`INSERT INTO preserved_documents(tenant,digest,filename,media_type,content,actor)
    VALUES ($1,$2,'test.png','image/png',$3,'drill')`, [tenant, digest, content]);
  docker("pause", ocr);
  try {
    await pool.query(`INSERT INTO background_jobs(id,tenant,job_type,payload)
      VALUES($1,$2,'document.ocr',$3)`, [id, tenant, JSON.stringify({ digest })]);
    assert.equal((await waitFor("running", 45)).attempts, 1);
    await delay(2000);
    assert.equal(started(), cold);
    assert.equal((await waitFor("running", 1)).attempts, 1);
    docker("kill", worker);
    console.log("Cold worker recovered. Killed first claimant with OCR paused.");
  } finally {
    docker("unpause", ocr);
    docker("start", worker);
  }
  const job = await waitFor("completed", 185);
  assert.equal(job.attempts, 2);
  assert.ok(job.result.words.some(w => w.text.includes("123456")));
  assert.equal(Object.hasOwn(job.result, "preview"), false);
  console.log("Lease expired naturally. Attempt two recovered invoice text without storing an image.");
} finally {
  await pool.end();
}
