import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const origin = process.env.RUNTIME_TEST_ORIGIN ?? "https://localhost:8443";
assert.equal(new URL(origin).protocol, "https:");
assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, "0");
const password = process.env.MEMBER_PASSWORD;
if (!password)
  throw new Error("Set MEMBER_PASSWORD to a synthetic test operator password.");
const login = process.env.RUNTIME_TEST_LOGIN ?? "operator";
let cookie = "";
async function call(path, body, status = 200) {
  const res = await fetch(origin + path, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    method: body ? "POST" : "GET",
    headers: {
      cookie,
      ...(body && {
        "Content-Type": "application/json",
        "X-RupeeTrace-Client": "local",
      }),
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, status, `${path} returned ${res.status}, expected ${status}`);
  assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=[1-9]/);
  assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/);
  if (path.startsWith("/api/")) assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  const header = res.headers.get("set-cookie");
  if (header) {
    for (const attribute of ["Secure", "HttpOnly", "SameSite=Strict"]) {
      assert.ok(header.split("; ").includes(attribute), `Missing cookie attribute ${attribute}`);
    }
    cookie = header.split(";")[0];
  }
  return res.json();
}
await call("/health/ready");
await call("/api/v1/jobs", undefined, 401);
const queryPage = await fetch(origin + "/?review=test");
assert.equal(queryPage.status, 200);
assert.match(queryPage.headers.get("x-robots-tag") ?? "", /noindex/);
if (process.env.PUBLIC_ORIGIN) {
  const canonical = process.env.PUBLIC_ORIGIN + "/";
  const home = await fetch(origin + "/");
  assert.equal(home.status, 200);
  assert.ok((await home.text()).includes(`rel="canonical" href="${canonical}"`));
  const sitemap = await fetch(origin + "/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.deepEqual((await sitemap.text()).match(/<loc>.*?<\/loc>/g), [`<loc>${canonical}</loc>`]);
}
assert.equal((await fetch(origin + "/metrics")).status, 404);
await call(
  "/api/v1/login",
  { login: "admin", password: "synthetic-demo" },
  401,
);
await call("/api/v1/login", { login, password });
assert.ok(cookie.startsWith("rx="), "Login did not issue a session");
const invite = await call("/api/v1/invitations", { role: "auditor" }, 201);
const invites = await call("/api/v1/invitations");
const id = createHash("sha256").update(invite.token).digest("hex").slice(0, 12);
const pending = invites.find((i) => i.createdBy === login && i.id === id);
assert.ok(pending, "New invitation was not listed");
await call(`/api/v1/invitations/${pending.id}/revoke`, {});
const r = await call("/api/v1/reconciliation/run-async", {});
for (let i = 0; i < 30; i++) {
  const job = (await call("/api/v1/jobs")).find((j) => j.id === r.jobId);
  if (job?.status === "completed") {
    const previous = cookie;
    await call("/api/v1/logout", {});
    cookie = previous;
    await call("/api/v1/jobs", undefined, 401);
    console.log("TLS, session revocation, invitation revocation and worker completion passed");
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
}
assert.fail("Worker did not finish job");
