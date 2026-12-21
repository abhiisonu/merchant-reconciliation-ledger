import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const base = process.env.PUBLIC_DEMO_URL;
if (!base) throw new Error("Set PUBLIC_DEMO_URL to the guest sandbox origin");
const root = new URL(base).origin;
async function request(path, cookie="", body) {
  const response=await fetch(root+"/api/v1/"+path,{
    method:body===undefined?"GET":"POST",
    headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{
      "Content-Type":"application/json","X-RupeeTrace-Client":"local","Origin":root,
    })},
    body:body===undefined?undefined:JSON.stringify(body),
    signal:AbortSignal.timeout(60_000),
  });
  return {status:response.status,data:await response.json(),cookie:response.headers.get("set-cookie")};
}
const options=await request("login-options");
assert.equal(options.data.publicDemo,true);
assert.equal(options.data.demo,false);
assert.equal((await request("login","",{login:"admin",password:"synthetic-demo"})).status,403);
const guest=await request("demo/session","",{});
const outside=await request("demo/session","",{});
assert.equal(guest.status,200);
assert.equal(outside.status,200);
assert.notEqual(guest.data.tenant,outside.data.tenant);
assert.match(guest.cookie,/HttpOnly.*SameSite=Strict.*Max-Age=3600.*Secure/);
const cookie=guest.cookie.split(";")[0];
const foreign=outside.cookie.split(";")[0];
assert.equal((await request("identity/password/change",cookie,{})).status,403);
const oversized="kind,id,reference,date,amount_paise,fee_paise\n"+"x".repeat(600);
assert.equal((await request("imports",cookie,{csv:oversized,filename:"oversized.csv",autoReconcile:false})).status,400);
const csv=[
 "kind,id,reference,date,amount_paise,fee_paise",
 "invoice,I,O,2026-12-01,100000,0",
 "payment,P,O,2026-12-01,100000,0",
 "payout,S,P,2026-12-02,100000,2000",
 "bank,B,S,2026-12-03,98000,0",
].join("\n");
assert.equal((await request("imports",cookie,{csv,filename:"public-proof.csv",autoReconcile:false})).status,200);
assert.equal((await request("dashboard",foreign)).data.stats.evidence_count,"0");
const queued=await request("reconciliation/run-async",cookie,{});
assert.equal(queued.status,200);
let completed=false;
for(let i=0;i<30;i++){
 const jobs=await request("jobs",cookie);
 if(jobs.data.find(j=>j.id===queued.data.jobId)?.status==="completed"){completed=true;break;}
 await delay(1000);
}
assert.ok(completed,"Worker did not complete the reconciliation");
for(let round=0;round<2;round++){
 if(round) assert.equal((await request("reconciliation/run",cookie,{})).status,200);
 const proposals=await request("reconciliation/proposals?status=pending",cookie);
 for(const p of proposals.data){
  const result=await request("reconciliation/proposals/review",cookie,{key:p.key,runId:p.runId,evidence:p.evidence,outcome:"approved"});
  assert.equal(result.status,200,JSON.stringify(result.data));
 }
}
const balance=await request("ledger/trial-balance",cookie);
assert.equal(balance.data.find(r=>r.account==="Bank").netBalancePaise,"98000");
assert.equal(balance.data.reduce((sum,row)=>sum+BigInt(row.netBalancePaise),0n),0n);
assert.equal((await request("integrity",cookie)).data.healthy,true);
assert.equal((await request("dashboard",foreign)).data.stats.evidence_count,"0");
assert.equal((await request("logout",cookie,{})).status,200);
assert.equal((await request("me",cookie)).status,401);
await request("logout",foreign,{});
console.log("Guest isolation, secure cookies, import, durable job, approval, reconciled bank, balanced ledger and logout passed.");
