import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { convertRazorpayApiExport, convertIndianExportCsv } from "../apps/web/src/lib/indianFormats.ts";
import { parseCsvDocument, runDeterministicReconciliation } from "../packages/domain/src/index.ts";

// Fixed cohort with independently assigned outcomes. Data is synthetic.
const groups = 400;
const items = [];
const bank = ["Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt."];
const expected = new Map();
const invoice = [];
const inr = p => (p / 100n).toString() + "." + (p % 100n).toString().padStart(2,"0");
for (let i=0;i<groups;i++) {
  const utr = "BANK" + String(i).padStart(12,"0");
  const status = i % 10;
  let net = 0n;
  for (let j=0;j<2+i%4;j++) {
    const id = "P"+i+"_"+j;
    const order = "O"+i+"_"+j;
    const amount = BigInt(45000 + ((i*7919+j*113) % 230000));
    const fee = amount * 2n / 100n;
    const tax = fee * 18n / 100n;
    net += amount-fee-tax;
    items.push({entity_id:id,type:"payment",order_id:order,settlement_id:"SET"+i,
      settlement_utr:utr,currency:"INR",created_at:1796083200,settled_at:1796169600,
      amount:Number(amount),fee:Number(fee+tax),tax:Number(tax),debit:0,credit:Number(amount-fee-tax),
      settled:true,on_hold:false});
    invoice.push("invoice,I"+i+"_"+j+","+order+",2026-12-01,"+amount+",0");
  }
  if(status===0) continue; // missing bank credit
  const bankId = "B"+i;
  const received = status===1 ? net-101n : net; // unexplained shortfall
  bank.push("03/12/2026,UTR "+utr+","+bankId+",0,"+inr(received));
  if(status===2) bank.push("03/12/2026,UTR "+utr+",DUP"+i+",0,"+inr(net));
  if(status>=3) expected.set(bankId,net);
}
const report = JSON.stringify({entity:"collection",count:items.length,items});
const timings=[];
for(let attempt=0;attempt<3;attempt++) {
  let t=performance.now();
  const gateway=convertRazorpayApiExport(report);
  const statement=convertIndianExportCsv(bank.join("\n"));
  assert.ok(gateway && statement);
  assert.equal(gateway.skippedRows,0);
  const csv=[gateway.csv,...invoice,...statement.csv.split("\n").slice(1)].join("\n");
  const parsed=parseCsvDocument(csv);
  assert.deepEqual(parsed.errors,[]);
  const rows=parsed.validRows.map(r=>({...r,id:r.kind+"/"+r.externalId}));
  const conversion=performance.now()-t;
  const decisions=new Map(rows.filter(r=>r.kind==="invoice"||r.kind==="payment").map(r=>["book/"+r.id,"approved"]));
  t=performance.now();
  const result=runDeterministicReconciliation(rows,decisions);
  const matching=performance.now()-t;
  const proposals=result.proposals.filter(p=>p.key.startsWith("settle-batch/"));
  assert.equal(proposals.length,expected.size);
  for(const p of proposals) {
    const bankId=p.evidence.find(e=>e.startsWith("bank/")).slice(5);
    assert.ok(expected.has(bankId), "Unexpected settlement "+bankId);
    assert.equal(p.legs.find(([a])=>a==="Bank")[1],expected.get(bankId).toString());
  }
  for(const i of Array.from({length:groups},(_,i)=>i).filter(i=>i%10===1||i%10===2)) {
    assert.ok(result.exceptions.some(e=>e.record==="B"+i));
  }
  timings.push({conversionMs:+conversion.toFixed(2),matchingMs:+matching.toFixed(2),records:rows.length,
    expectedSettlements:expected.size,actualSettlements:proposals.length,exceptions:result.exceptions.length,
    rssMiB:Math.round(process.memoryUsage().rss/1048576)});
}
console.log(JSON.stringify({groups,payments:items.length,bankCredits:bank.length-1,timings},null,2));
