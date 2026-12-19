import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const base = process.env.PROOF_URL || "http://127.0.0.1:8080/api/v1/";
async function request(path, cookie = "", body) {
  const r = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: {
      cookie,
      "X-RupeeTrace-Client": "local",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    code: r.status,
    data: await r.json(),
    cookie: r.headers.get("set-cookie")?.split(";")[0],
  };
}
async function login(login, password) {
  const r = await request("login", "", { login, password });
  assert.equal(r.code, 200);
  return r.cookie;
}
assert.equal((await request("workspace")).code, 401);
const auditor = await login("auditor", "synthetic-demo");
assert.equal((await request("imports", auditor, { csv: "" })).code, 403);
const account = await login(
  process.env.PROOF_LOGIN || "analyst",
  process.env.PROOF_PASSWORD || "synthetic-demo",
);
const state = (await request("workspace", account)).data;
const settlement = state.audit.find((a) => a.key.startsWith("settle/"));
const receipt = state.audit.find(
  (a) => a.key.startsWith("book/") && a.detail.evidence.includes("payment/P1"),
);
assert.equal(
  (
    await request("reverse", account, {
      key: receipt.key,
      reason: "Blocked while allocated",
    })
  ).code,
  409,
);
assert.equal(
  (
    await request("reverse", account, {
      key: settlement.key,
      reason: "Synthetic bank correction",
    })
  ).code,
  200,
);
assert.equal(
  (
    await request("reverse", account, {
      key: settlement.key,
      reason: "Duplicate correction",
    })
  ).code,
  409,
);
const balances = (await request("ledger/trial-balance", account)).data;
assert.equal(balances.find(a=>a.account==="Bank").netBalancePaise, "0");
const other = await login("other-analyst", "synthetic-demo");
const id = randomUUID();
const csv = "kind,id,reference,date,amount_paise,fee_paise\nbank," + id + ",NO-PAYOUT,2026-12-01,1,0";
const imported = await request("imports",account,{csv,filename:"access-proof.csv",autoReconcile:false});
assert.equal(imported.data.inserted,1);
const visible = async cookie => (await request("imports/batches",cookie)).data.some(row=>row.id===imported.data.batchId);
assert.equal(await visible(account),true);
assert.equal(await visible(other),false);
await request("logout", account, {});
assert.equal((await request("workspace", account)).code, 401);
console.log(
  "Verified login, auditor write denial, tenant isolation, logout, dependent reversal rejection, compensation and duplicate reversal rejection.",
);
