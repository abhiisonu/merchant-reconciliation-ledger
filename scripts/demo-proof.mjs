// Run against a fresh synthetic instance. Uses the same HTTP routes as the browser.
import assert from "node:assert/strict";
const base = "http://127.0.0.1:3001/api/v1/";
let cookie = "";
async function call(path, body) {
  const r = await fetch(
    base + path,
    body
      ? {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
            "X-RupeeTrace-Client": "local",
          },
          body: JSON.stringify(body),
        }
      : { headers: { Cookie: cookie } },
  );
  if (r.headers.get("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  return { status: r.status, data: await r.json() };
}
assert.equal(
  (
    await call("login", {
      login: process.env.PROOF_LOGIN || "analyst",
      password: process.env.PROOF_PASSWORD || "synthetic-demo",
    })
  ).status,
  200,
);
const before = await call("workspace");
assert.equal(
  before.data.rows.length,
  0,
  "Use an empty synthetic workspace for this proof",
);
const sample = (await call("example")).data;
assert.equal((await call("import", sample)).data.inserted, 6);
assert.equal((await call("import", sample)).data.duplicates, 6);
let n = 0;
while (n < 6) {
  const p = (await call("workspace")).data.proposals[0];
  if (!p) break;
  const body = { key: p.key, evidence: p.evidence, outcome: "approved" };
  const pair = await Promise.all([call("review", body), call("review", body)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
  n++;
}
const result = (await call("workspace")).data;
assert.equal(n, 5);
assert.equal(result.audit.length, 5);
assert.equal(result.exceptions.length, 1);
const balances = Object.fromEntries(
  result.balances.map((x) => [x.account, x.balance]),
);
assert.deepEqual(balances, {
  Bank: "118000",
  "Gateway clearing": "0",
  "Processing fees": "2000",
  Receivables: "0",
  Revenue: "-120000",
  "Unapplied receipts": "0",
});
console.log(
  "Verified 6 source rows, 6 duplicate retries, 5 competing approval pairs, 1 unmatched bank line and all 6 account balances.",
);
