import { Pool } from "pg";
import { migrate } from "./migrations.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { rotateHostedCredentials } from "./hostedCredentials.js";
import { prepareHostedProfile, readHostedProfile } from "./hostedProfile.js";

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
function servicePassword(value: string | undefined) {
  if (!value || value.length < 32) return undefined;
  return /^[a-f0-9]{48,128}$/.test(value)
    ? value
    : createHash("sha256").update(value).digest("hex");
}
const apiPassword = servicePassword(process.env.DEMO_API_PASSWORD);
const workerPassword = servicePassword(process.env.DEMO_WORKER_PASSWORD);
if (
  !ownerUrl ||
  !apiPassword ||
  !workerPassword ||
  !/^[a-f0-9]{48,128}$/.test(apiPassword) ||
  !/^[a-f0-9]{48,128}$/.test(workerPassword) ||
  apiPassword === workerPassword
)
  throw new Error(
    "Configure a migration URL and distinct generated service secrets.",
  );
const profile = readHostedProfile(process.env);

const baseEnv = { ...process.env };
delete baseEnv.MIGRATION_DATABASE_URL;
delete baseEnv.DEMO_API_PASSWORD;
delete baseEnv.DEMO_WORKER_PASSWORD;
delete baseEnv.DATABASE_URL_FILE;
delete baseEnv.HOSTED_ADMIN_PASSWORD;
const providerEnv: NodeJS.ProcessEnv = {};
for (const key of Object.keys(baseEnv)) {
  if (key.startsWith("RAZORPAY_") || key.startsWith("RAZORPAYX_")) {
    if (profile.mode === "merchant") providerEnv[key] = baseEnv[key];
    delete baseEnv[key];
  }
}
function child(path: string, env: NodeJS.ProcessEnv) {
  return spawn(process.execPath, [path], { env, stdio: "inherit" });
}
// Share one owner connection for startup only. Close it before spawning
// the restricted services, which never receive the migration credentials.
const owner = new Pool({ connectionString: ownerUrl, max: 1 });
try {
  await migrate(owner);
  await prepareHostedProfile(owner, profile);
  await rotateHostedCredentials(owner, apiPassword, workerPassword);
} finally {
  await owner.end();
}
function serviceUrl(login: string, password: string) {
  const url = new URL(ownerUrl!);
  url.username = login;
  url.password = password;
  return url.href;
}
const common = {
  ...baseEnv,
  RATE_LIMIT_STORE: "postgres",
  PUBLIC_DEMO_MODE: profile.mode === "guest" ? "true" : "false",
  DEMO_MODE: "false",
  COOKIE_SECURE: "true",
};
const worker = child("apps/worker/dist/worker.js", {
  ...common,
  DATABASE_URL: serviceUrl("merchant_worker_login", workerPassword),
  WORKER_CONCURRENCY: "1",
  WORKER_POLL_MS: "5000",
});
const api = child("apps/api/dist/server.js", {
  ...common,
  ...providerEnv,
  DATABASE_URL: serviceUrl("merchant_api_login", apiPassword),
  HOST: "0.0.0.0",
});
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  worker.kill("SIGTERM");
  api.kill("SIGTERM");
  process.exitCode = code;
}
for (const processChild of [worker, api]) {
  processChild.once("error", () => stop(1));
  processChild.once("exit", (code) => stop(code ?? 1));
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
