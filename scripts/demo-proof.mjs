// Run against a fresh synthetic instance. Uses the same HTTP routes as the browser.
import assert from "node:assert/strict";
const base = process.env.PROOF_URL || "http://127.0.0.1:8080/api/v1/";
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
const before = await call("dashboard");
assert.equal(before.status, 200);
assert.equal(before.data.stats.evidence_count, "0", "Use an empty synthetic workspace for this proof");
const sample = {
  csv: [
    "kind,id,reference,date,amount_paise,fee_paise",
    "invoice,I1,ORDER1,2026-12-01,50000,0",
    "invoice,I2,ORDER1,2026-12-01,70000,0",
    "payment,P1,ORDER1,2026-12-01,120000,0",
    "payout,S1,P1,2026-12-02,120000,2000",
    "bank,B1,S1,2026-12-02,118000,0",
    "bank,B2,UNMATCHED,2026-12-02,45000,0",
  ].join("\n"),
  filename: "proof.csv",
  autoReconcile: false,
};
assert.equal((await call("imports", sample)).data.inserted, 6);
assert.equal((await call("imports", sample)).data.duplicates, 6);
let n = 0;
for (const pass of ["book", "dependent"]) {
  assert.equal((await call("reconciliation/run", {})).status, 200);
  const pending = await call("reconciliation/proposals?status=pending");
  assert.equal(pending.status, 200);
  assert.equal(pending.data.length, pass === "book" ? 3 : 2);
  for (const {key,evidence,runId} of pending.data) {
    const body = {key,evidence,runId,outcome:"approved"};
    const submit = () => call("reconciliation/proposals/review",body);
    const pair = await Promise.all([submit(),submit()]);
    assert.deepEqual(pair.map(r=>r.status).sort(), [200,409]);
    n++;
  }
}
assert.equal(n,5);
assert.equal((await call("workspace")).data.audit.length,5);
assert.equal((await call("reconciliation/exceptions?status=open")).data.length,1);
const rows = (await call("ledger/trial-balance")).data;
const balances = Object.fromEntries(rows.map(x=>[x.account,x.netBalancePaise]));
assert.ok(rows.every(r=>r.netBalancePaise==="0" || ["Bank","Processing fees","Revenue"].includes(r.account)));
for (const [account, expected] of Object.entries({
  Bank:"118000", "Gateway clearing":"0", "Processing fees":"2000",
  Receivables:"0", Revenue:"-120000", "Unapplied receipts":"0",
})) assert.equal(balances[account], expected, account);
assert.equal((await call("integrity")).data.healthy,true);
console.log(
  "Verified 6 source rows, 6 duplicate retries, 5 competing approval pairs, 1 unmatched bank line and all 6 account balances.",
);
