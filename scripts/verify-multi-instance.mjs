import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";

const urls=[process.env.E2E_URL??"http://127.0.0.1:8080",process.env.REPLICA_URL??"http://127.0.0.1:8081"];
const seconds=Number(process.env.LOAD_SECONDS??20);
const concurrency=Number(process.env.LOAD_CONCURRENCY??20);
if(!Number.isInteger(seconds)||seconds<5||seconds>120||!Number.isInteger(concurrency)||concurrency<1||concurrency>100)throw new Error("Invalid benchmark duration or concurrency");
for(const url of urls)if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(url))throw new Error("Benchmark requires disposable loopback demo endpoints");
const headers={"content-type":"application/json","x-rupeetrace-client":"local"};
const login=await fetch(urls[0]+"/api/v1/login",{method:"POST",headers,body:JSON.stringify({login:"analyst",password:"synthetic-demo"})});
assert.equal(login.status,200);
const cookie=login.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie);
const auth={...headers,cookie};
for(const url of urls){
  const me=await fetch(url+"/api/v1/me",{headers:auth});assert.equal(me.status,200);assert.equal((await me.json()).login,"analyst");
}
const limited=await Promise.all(Array.from({length:16},(_,i)=>fetch(urls[i%2]+"/api/v1/identity/password/change",{method:"POST",headers:auth,body:"{}"}).then(response=>response.status)));
assert.ok(limited.filter(status=>status===429).length>=7,"Expected a single shared eight-token bucket across replicas");
assert.ok(limited.every(status=>status===400||status===429));
const jobResponse=await fetch(urls[1]+"/api/v1/reconciliation/run-async",{method:"POST",headers:auth,body:"{}"});
assert.equal(jobResponse.status,200);
const {jobId}=await jobResponse.json();
assert.ok(jobId);
let done=false;
for(let attempt=0;attempt<40;attempt++){
  const jobs=await fetch(urls[0]+"/api/v1/jobs",{headers:auth});
  const rows=await jobs.json();
  if(Array.isArray(rows)&&rows.some(row=>row.id===jobId&&row.status==="completed")){done=true;break;}
  await new Promise(resolve=>setTimeout(resolve,250));
}
assert.ok(done,"Job submitted to replica must complete and be visible on the first instance");
const routes=["/health/ready","/api/v1/dashboard?summary=1","/api/v1/ledger/journals?limit=20"];
const durations=[];
let requests=0,errors=0;
const start=performance.now(),deadline=start+seconds*1000;
await Promise.all(Array.from({length:concurrency},async(_,worker)=>{
  let index=worker;
  while(performance.now()<deadline){
    const target=urls[index%2]+routes[index%routes.length];index++;
    const begin=performance.now();
    try{
      const response=await fetch(target,{headers:auth,signal:AbortSignal.timeout(5000)});
      if(!response.ok)errors++;
      await response.arrayBuffer();
    }catch{errors++;}
    requests++;durations.push(performance.now()-begin);
  }
}));
durations.sort((a,b)=>a-b);
const elapsed=(performance.now()-start)/1000;
const percentile=p=>Number(durations[Math.min(durations.length-1,Math.floor(durations.length*p))]?.toFixed(2)??0);
const report={durationSeconds:Number(elapsed.toFixed(2)),concurrency,instances:2,requests,errors,requestsPerSecond:Number((requests/elapsed).toFixed(1)),p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),sharedRateLimit429:limited.filter(status=>status===429).length,workerJobCompleted:done};
console.log(JSON.stringify(report,null,2));
assert.ok(requests>=100);
assert.ok(errors/requests<0.01,"Error rate exceeded 1%");
assert.ok(report.p95Ms<1000,"P95 exceeded one second on the disposable benchmark");
