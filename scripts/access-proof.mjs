import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const base = process.env.PROOF_URL || "http://127.0.0.1:3001/api/v1/";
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
assert.equal((await request("import", auditor, { csv: "" })).code, 403);
const account = await login(
  process.env.PROOF_LOGIN,
  process.env.PROOF_PASSWORD,
);
let state = (await request("workspace", account)).data;
const settlement = state.audit.find((a) => a.key.startsWith("settle/"));
const receipt = state.audit.find(
  (a) => a.detail.title === "Recognize gateway receipt",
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
state = (await request("workspace", account)).data;
assert.equal(state.balances.find((a) => a.account === "Bank").balance, "0");
const id = randomUUID();
const csv =
  "kind,id,reference,date,amount_paise,fee_paise\nbank," +
  id +
  ",NO-PAYOUT,2026-12-01,1,0";
assert.equal((await request("import", account, { csv })).data.inserted, 1);
assert.equal(
  (await request("workspace", auditor)).data.rows.some(
    (r) => r.external_id === id,
  ),
  false,
);
await request("logout", account, {});
assert.equal((await request("workspace", account)).code, 401);
console.log(
  "Verified login, auditor write denial, tenant isolation, logout, dependent reversal rejection, compensation and duplicate reversal rejection.",
);
