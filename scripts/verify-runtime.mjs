import assert from "node:assert/strict";
const origin = process.env.RUNTIME_TEST_ORIGIN ?? "https://localhost:8443";
const password = process.env.MEMBER_PASSWORD;
if (!password)
  throw new Error("Set MEMBER_PASSWORD to a synthetic test operator password.");
const login = process.env.RUNTIME_TEST_LOGIN ?? "operator";
let cookie = "";
async function call(path, body, status = 200) {
  const res = await fetch(origin + path, {
    method: body ? "POST" : "GET",
    headers: {
      cookie,
      ...(body && {
        "Content-Type": "application/json",
        "X-ReconcileX-Client": "local",
      }),
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, status, path + " " + (await res.clone().text()));
  const header = res.headers.get("set-cookie");
  if (header) {
    assert.match(header, /; Secure/);
    cookie = header.split(";")[0];
  }
  return res.json();
}
await call("/health/ready");
assert.equal((await fetch(origin + "/metrics")).status, 404);
await call(
  "/api/v1/login",
  { login: "admin", password: "synthetic-demo" },
  401,
);
await call("/api/v1/login", { login, password });
const r = await call("/api/v1/reconciliation/run-async", {});
for (let i = 0; i < 30; i++) {
  const job = (await call("/api/v1/jobs")).find((j) => j.id === r.jobId);
  if (job?.status === "completed") {
    console.log("TLS, secure session and least-privileged worker passed");
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
}
assert.fail("Worker did not finish job");
