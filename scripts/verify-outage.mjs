// Disruptive by design. Only an explicitly named loopback verification project.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const project = process.env.COMPOSE_PROJECT_NAME;
assert.match(project ?? "", /^rtverify[a-z0-9_-]*$/, "Use a disposable rtverify Compose project");
const docker = (...args) => execFileSync("docker", args, {encoding:"utf8"}).trim();
const service = name => {
  const id = docker("compose", "-p", project, "--profile", "demo", "ps", "-q", name);
  assert.match(id, /^[a-f0-9]{12,64}$/);
  return id;
};
const db = service("db");
const app = service("app");
const worker = service("worker");
const mapping = docker("port", app, "3001/tcp");
assert.match(mapping, /^127\.0\.0\.1:\d+$/);
const started = id => docker("inspect", "-f", "{{.State.StartedAt}} {{.State.Running}}", id);
const before = [started(app),started(worker)];
const probe = path => fetch("http://" + mapping + "/health/" + path, {signal:AbortSignal.timeout(5000)});
assert.equal((await probe("ready")).status,200);
try {
  docker("stop", db);
  assert.equal((await probe("live")).status,200);
  for(let i=0;i<6;i++) assert.equal((await probe("ready")).status,503);
  assert.equal((await (await probe("ready")).json()).circuit,"OPEN");
} finally {
  docker("start",db);
}
for (let i=0;i<60;i++) {
  if ((await probe("ready")).status===200) break;
  await delay(1000);
}
assert.equal((await probe("ready")).status,200);
assert.deepEqual([started(app),started(worker)],before);
console.log("Database outage returned live 200 and ready 503. Circuit opened and recovered without service restarts.");
