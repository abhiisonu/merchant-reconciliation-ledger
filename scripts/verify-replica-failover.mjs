import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";

const primary=process.env.E2E_URL??"http://127.0.0.1:8080";
const replica=process.env.REPLICA_URL??"http://127.0.0.1:8081";
for(const value of [primary,replica])if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(value))throw new Error("Failover test only supports the disposable loopback demo");
const compose=(...args)=>execFileSync("docker",["compose","-f","compose.yaml","-f","compose.multi.yaml","--profile","demo",...args],{stdio:"inherit"});
const login=await fetch(replica+"/api/v1/login",{method:"POST",headers:{"content-type":"application/json","x-rupeetrace-client":"local"},body:JSON.stringify({login:"analyst",password:"synthetic-demo"})});
assert.equal(login.status,200);
const cookie=login.headers.get("set-cookie")?.split(";")[0];assert.ok(cookie);
const verify=async url=>{const response=await fetch(url+"/api/v1/me",{headers:{cookie}});assert.equal(response.status,200);assert.equal((await response.json()).login,"analyst");};
await verify(primary);
let stopped=false;
try{
  stopped=true;
  compose("stop","replica");
  await verify(primary);
  const ready=await fetch(primary+"/health/ready");assert.equal(ready.status,200);
  const job=await fetch(primary+"/api/v1/reconciliation/run-async",{method:"POST",headers:{cookie,"content-type":"application/json","x-rupeetrace-client":"local"},body:"{}"});
  assert.equal(job.status,200);const {jobId}=await job.json();assert.ok(jobId);
  let complete=false;
  for(let i=0;i<40;i++){
    const jobs=await fetch(primary+"/api/v1/jobs",{headers:{cookie}});
    const rows=await jobs.json();if(rows.some(row=>row.id===jobId&&row.status==="completed")){complete=true;break;}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.ok(complete);
}finally{
  if(stopped){
    compose("start","replica");
    let ready=false;
    for(let i=0;i<60;i++){try{ready=(await fetch(replica+"/health/ready",{signal:AbortSignal.timeout(1000)})).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,500));}
    assert.ok(ready,"Replica did not recover");
  }
}
await verify(replica);
console.log("Replica stopped and restarted; shared session and survivor worker completion verified.");
