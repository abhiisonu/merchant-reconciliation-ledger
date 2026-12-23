import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const BASE = process.env.E2E_URL ?? "http://127.0.0.1:8080";

async function req(path, cookie = "", body = undefined, idempotencyKey) {
  const r = await fetch(`${BASE}${path}`, {
    method: body !== undefined ? "POST" : "GET",
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...(body !== undefined
        ? { "Content-Type": "application/json", "X-RupeeTrace-Client": "local" }
        : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return {
    status: r.status,
    data,
    cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "",
  };
}

async function readData(path, cookie) {
  const response = await req(path, cookie);
  assert.equal(response.status, 200);
  return response.data;
}

async function snapshot(cookie) {
  const [workspace, proposals, balances, ledger] = await Promise.all(
    [
      "workspace",
      "reconciliation/proposals?status=pending",
      "ledger/trial-balance",
      "ledger/journals?limit=50",
    ].map((path) => readData("/api/v1/" + path, cookie)),
  );
  return { audit: workspace.audit, proposals, balances, ledger: ledger.items };
}

function balance(state, account) {
  return BigInt(
    state.balances.find((row) => row.account === account)?.netBalancePaise ?? 0,
  );
}

function checkJournal(state, source, amount) {
  const entries = state.ledger
    .filter((row) => row.source === source)
    .map((row) => [row.account, BigInt(row.amountPaise)])
    .sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(entries, [
    ["Receivables", amount],
    ["Revenue", -amount],
  ]);
}

async function waitForJob(cookie, jobId) {
  assert.ok(jobId);
  for (let i = 0; i < 25; i++) {
    const jobs = await req("/api/v1/jobs", cookie);
    assert.equal(jobs.status, 200);
    const job = jobs.data.find((x) => x.id === jobId);
    if (job?.status === "completed") return;
    assert.notEqual(
      job?.status,
      "dead_letter",
      `Reconciliation job ${jobId} dead-lettered`,
    );
    await delay(400);
  }
  assert.fail(`Reconciliation job ${jobId} did not complete`);
}

async function approve(cookie, proposals, prefix, record) {
  const proposal = proposals.find(
    (p) => p.key.startsWith(prefix) && p.evidence.includes(record),
  );
  assert.ok(proposal, `Missing ${prefix} proposal for ${record}`);
  const { key, evidence, runId } = proposal;
  const body = { key, evidence, runId, outcome: "approved" };
  const path = "/api/v1/reconciliation/proposals/review";
  const idempotencyKey=randomUUID();
  const result = await req(path, cookie, body,idempotencyKey);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.outcome, "approved");
  assert.ok(result.data.journalId);
  const replay=await req(path,cookie,body,idempotencyKey);
  assert.equal(replay.status,200);
  assert.equal(replay.data.journalId,result.data.journalId);
  assert.equal((await req(path, cookie, body)).status, 409);
  return key;
}

async function reverse(cookie, key, expected = 200) {
  const body = { key, reason: "Reverse synthetic E2E transaction" };
  const result = await req("/api/v1/reverse", cookie, body);
  assert.equal(result.status, expected, JSON.stringify(result.data));
  if (expected === 200) assert.equal(result.data.outcome, "reversed");
  return body.reason;
}

function checkBalances(before, state, changes = {}) {
  const accounts = new Set(
    [...before.balances, ...state.balances].map((row) => row.account),
  );
  for (const name of Object.keys(changes)) accounts.add(name);
  for (const account of accounts) {
    assert.equal(
      balance(state, account) - balance(before, account),
      changes[account] ?? 0n,
      account,
    );
  }
}

async function verifyBooking(cookie) {
  const id = `E2E-${randomUUID()}`;
  const amount = 12345n;
  const fee = 245n;
  const imported = await req("/api/v1/imports", cookie, {
    csv: [
      "kind,id,reference,date,amount_paise,fee_paise",
      `invoice,${id},${id},2026-12-01,${amount},0`,
      `payment,P-${id},${id},2026-12-01,${amount},0`,
      `payout,S-${id},P-${id},2026-12-02,${amount},${fee}`,
      `bank,B-${id},S-${id},2026-12-02,${amount - fee},0`,
    ].join("\n"),
    filename: "e2e-settlement.csv",
    autoReconcile: true,
  });
  assert.equal(imported.status, 200);
  assert.equal(imported.data.inserted, 4);
  await waitForJob(cookie, imported.data.jobId);
  const before = await snapshot(cookie);
  const invoice = await approve(
    cookie,
    before.proposals,
    "book/",
    `invoice/${id}`,
  );
  const payment = await approve(
    cookie,
    before.proposals,
    "book/",
    `payment/P-${id}`,
  );
  assert.equal(
    (await req("/api/v1/reconciliation/run", cookie, {})).status,
    200,
  );
  const booked = await snapshot(cookie);
  checkJournal(booked, invoice, amount);
  checkBalances(before, booked, {
    Receivables: amount,
    Revenue: -amount,
    "Gateway clearing": amount,
    "Unapplied receipts": -amount,
  });

  await approve(cookie, booked.proposals, "allocate/", `invoice/${id}`);
  const settlement = await approve(
    cookie,
    booked.proposals,
    "settle/",
    `payout/S-${id}`,
  );
  checkBalances(before, await snapshot(cookie), {
    Revenue: -amount,
    Bank: amount - fee,
    "Processing fees": fee,
  });
  const settlements = await readData("/api/v1/settlements", cookie);
  const settled = settlements.find((row) => row.payoutExternalId === `S-${id}`);
  assert.equal(settled?.status, "settled");
  assert.equal(BigInt(settled.feePaise), fee);
  assert.equal(BigInt(settled.netPaise), amount - fee);

  const receipts = await readData("/api/v1/payments?limit=50", cookie);
  const receipt = receipts.items.find((p) => p.externalId === `P-${id}`);
  assert.ok(receipt);
  const returnsPath = `/api/v1/payments/${receipt.id}/returns`;
  const refund = {
    kind: "refund",
    amountPaise: "3000",
    feePaise: "0",
    reference: `REF-${id}`,
    date: "2026-12-04",
    reason: "Confirmed bank debit",
  };
  const chargeback = {
    ...refund,
    kind: "chargeback",
    amountPaise: "4000",
    feePaise: "125",
    reference: `CB-${id}`,
  };
  assert.equal((await req(returnsPath, cookie, refund)).status, 409);
  await reverse(cookie, invoice, 409);
  const allocations = await readData("/api/v1/allocations", cookie);
  const allocation = allocations.find(
    (row) =>
      row.invoiceExternalId === id && row.paymentExternalId === `P-${id}`,
  );
  assert.equal(allocation?.status, "active");
  assert.equal(BigInt(allocation.amountPaise), amount);
  const undone = await req(
    `/api/v1/allocations/${allocation.id}/unallocate`,
    cookie,
    { reason: "Undo synthetic E2E allocation" },
  );
  assert.equal(undone.status, 200);
  assert.ok(undone.data.journalId);
  await reverse(cookie, payment, 409);
  const preReturn = await snapshot(cookie);
  const [refunded, charged] = await Promise.all([
    req(returnsPath, cookie, refund),
    req(returnsPath, cookie, chargeback),
  ]);
  assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
  assert.equal(charged.status, 200, JSON.stringify(charged.data));
  assert.equal((await req(returnsPath, cookie, refund)).status, 409);
  assert.equal(
    (
      await req(returnsPath, cookie, {
        ...refund,
        amountPaise: "6000",
        reference: `EXCESS-${id}`,
      })
    ).status,
    409,
  );
  checkBalances(preReturn, await snapshot(cookie), {
    Bank: -7125n,
    "Unapplied receipts": 7000n,
    "Processing fees": 125n,
  });
  await reverse(cookie, settlement, 409);
  for (const [result, tag] of [
    [refunded, "REF"],
    [charged, "CB"],
  ]) {
    const undo = await req(
      `/api/v1/payment-returns/${result.data.id}/reverse`,
      cookie,
      {
        reference: `REV-${tag}-${id}`,
        date: "2026-12-05",
        reason: "Confirmed bank credit",
      },
    );
    assert.equal(undo.status, 200, JSON.stringify(undo.data));
  }
  assert.equal(
    (await readData(returnsPath, cookie)).filter((row) => row.reversed).length,
    2,
  );
  const contested = await Promise.all(
    ["A", "B"].map((tag) =>
      req(returnsPath, cookie, {
        ...refund,
        amountPaise: "8000",
        reference: `RACE-${tag}-${id}`,
      }),
    ),
  );
  assert.deepEqual(contested.map((out) => out.status).sort(), [200, 409]);
  const posted = contested.find((out) => out.status === 200);
  assert.equal(
    (
      await req(`/api/v1/payment-returns/${posted.data.id}/reverse`, cookie, {
        date: "2026-12-05",
        reference: `RACE-UNDO-${id}`,
        reason: "Compensate synthetic return",
      })
    ).status,
    200,
  );
  checkBalances(preReturn, await snapshot(cookie));
  await reverse(cookie, settlement);
  checkBalances(booked, await snapshot(cookie));
  await reverse(cookie, payment);
  const reason = await reverse(cookie, invoice);
  await reverse(cookie, invoice, 409);
  const after = await snapshot(cookie);
  const invoices = await readData("/api/v1/invoices?limit=50", cookie);
  assert.equal(
    invoices.items.find((i) => i.externalId === id)?.status,
    "reversed",
  );
  checkJournal(after, invoice, amount);
  checkJournal(after, `reverse/${invoice}`, -amount);
  checkBalances(before, after);
  assert.equal(
    after.audit.find((a) => a.key === `reverse/${invoice}`)?.detail.reason,
    reason,
  );
  const replacement = await req("/api/v1/imports",cookie,{csv:["kind,id,reference,date,amount_paise,fee_paise",`invoice,NEW-${id},${id},2026-12-06,${amount},0`,`payment,NEW-P-${id},${id},2026-12-06,${amount},0`].join("\n"),filename:"replacement.csv",autoReconcile:false});
  assert.equal(replacement.status,200);
  assert.equal((await req("/api/v1/reconciliation/run",cookie,{})).status,200);
  const replacementProposals=(await snapshot(cookie)).proposals;
  await approve(cookie,replacementProposals,"book/",`invoice/NEW-${id}`);
  await approve(cookie,replacementProposals,"book/",`payment/NEW-P-${id}`);
  assert.equal((await req("/api/v1/reconciliation/run",cookie,{})).status,200);
  const allocationProposal=(await snapshot(cookie)).proposals.find(p=>p.key.startsWith("allocate/")&&p.evidence.includes(`payment/NEW-P-${id}`));
  assert.ok(allocationProposal,"Reversed evidence must not prevent allocation to replacement invoice");
  assert.ok(allocationProposal.evidence.includes(`invoice/NEW-${id}`));
}
async function main() {
  // 1. Health & HTML
  assert.equal((await req("/health/live")).status, 200);
  assert.equal((await req("/health/ready")).status, 200);
  const html = await req("/");
  assert.equal(html.status, 200);
  assert.ok(String(html.data).includes("RupeeTrace"));

  // 2. Unauthenticated denial
  assert.equal((await req("/api/v1/me")).status, 401);

  // 3. Login as analyst (demo) and auditor (demo) and other-analyst (other-merchant)
  const admin = await req("/api/v1/login", "", {
    login: "admin",
    password: "synthetic-demo",
  });
  assert.equal(admin.status, 200);
  const analyst = await req("/api/v1/login", "", {
    login: "analyst",
    password: "synthetic-demo",
  });
  assert.equal(analyst.status, 200);
  const auditor = await req("/api/v1/login", "", {
    login: "auditor",
    password: "synthetic-demo",
  });
  assert.equal(auditor.status, 200);
  const other = await req("/api/v1/login", "", {
    login: "other-analyst",
    password: "synthetic-demo",
  });
  assert.equal(other.status, 200);

  // 4. Auditor write denial
  assert.equal(
    (await req("/api/v1/reconciliation/run", auditor.cookie, {})).status,
    403,
  );

  // 5. Import Indian merchant worked dataset (idempotent across runs)
  const csv = await readFile("fixtures/indian-merchant-worked.csv", "utf8");
  const imp = await req("/api/v1/imports", analyst.cookie, {
    csv,
    filename: "indian-merchant-worked.csv",
    autoReconcile: true,
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.inserted + imp.data.duplicates, 12);

  // 6. Explicitly queue a background reconciliation job and wait for worker completion
  const telemetryPath = "/api/v1/operations/telemetry";
  const queued = await req(
    "/api/v1/reconciliation/run-async",
    analyst.cookie,
    {},
  );
  assert.equal(queued.status, 200);
  await waitForJob(analyst.cookie, queued.data.jobId);

  // 7. Verify proposals, dashboard, integrity, and cross-tenant isolation
  await verifyBooking(analyst.cookie);
  const fxId = randomUUID();
  const fxBankId = `FX-${fxId}`;
  const fxBankImport = await req("/api/v1/imports", admin.cookie, {
    csv: `kind,id,reference,date,amount_paise,fee_paise\nbank,${fxBankId},${fxBankId},2026-12-06,84000,0`,
    filename: "fx-settlement.csv",
    autoReconcile: false,
  });
  assert.equal(fxBankImport.status, 200);
  assert.equal(fxBankImport.data.inserted, 1);
  const fxInvoice = {id: fxId, reference: fxBankId, currency: "USD", foreignMinor: "1000", quoteNumerator: "83", quoteDenominator: "1", quoteSource: "Synthetic dated conversion quote", date: "2026-12-05"};
  assert.equal((await req("/api/v1/fx/invoices", analyst.cookie, fxInvoice)).status, 403);
  const fxBefore = await snapshot(admin.cookie);
  const fxBooked = await req("/api/v1/fx/invoices", admin.cookie, fxInvoice);
  assert.equal(fxBooked.status, 200, JSON.stringify(fxBooked.data));
  const fxSettlePath = `/api/v1/fx/invoices/${fxId}/settlements`;
  const fxSettlement = {id: randomUUID(), bankId: fxBankId, foreignMinor: "1000", feePaise: "100", evidenceReference: "Synthetic bank conversion statement"};
  const fxSettled = await req(fxSettlePath, admin.cookie, fxSettlement);
  assert.equal(fxSettled.status, 200, JSON.stringify(fxSettled.data));
  assert.equal((await req(fxSettlePath, admin.cookie, fxSettlement)).data.journalId, fxSettled.data.journalId);
  checkBalances(fxBefore, await snapshot(admin.cookie), {Bank: 84000n, Revenue: -83000n, "Processing fees": 100n, "Realized FX gain": -1100n});
  const fxView = await readData("/api/v1/fx", admin.cookie);
  assert.equal(fxView.invoices.find(row => row.id === fxId)?.remaining, "0");
  assert.equal((await readData("/api/v1/fx", other.cookie)).invoices.length, 0);
  const dash = await req("/api/v1/dashboard", analyst.cookie);
  assert.equal(dash.status, 200);
  assert.equal((await readData("/api/v1/integrity", analyst.cookie)).healthy, true);

  const otherDash = await req("/api/v1/dashboard", other.cookie);
  assert.equal(otherDash.status, 200);
  assert.equal(otherDash.data.stats.evidence_count, "0");

  // 8. Verify CS Foundations & observability endpoints
  const csvExport = await req("/api/v1/exports/ledger.csv", analyst.cookie);
  assert.equal(csvExport.status, 200);
  assert.ok(
    String(csvExport.data).startsWith(
      "journal_id,source,event_type,booked_on,",
    ),
  );

  const telemetry = await readData(telemetryPath, analyst.cookie);
  assert.equal(telemetry.circuitState, "CLOSED");
  assert.deepEqual(
    telemetry.workers,
    [],
    "Non-admin telemetry must not expose global worker heartbeats",
  );
  const adminTelemetry = await readData(telemetryPath, admin.cookie);
  assert.ok(
    Array.isArray(adminTelemetry.workers) && adminTelemetry.workers.length >= 1,
    "Live worker heartbeat expected for admin",
  );
  const openapi = await req("/api/v1/openapi.json", analyst.cookie);
  assert.equal(openapi.status, 200);
  assert.equal(openapi.data.openapi, "3.1.0");
  const paths = openapi.data.paths;
  assert.equal(paths["/api/v1/payments/{id}/returns"].post.parameters[0].name, "id");
  assert.deepEqual(paths["/api/v1/webhooks/gateway"].post.security, [{ signature: [] }]);
  assert.deepEqual(paths["/api/v1/webhooks/razorpay"].post.security, [{ razorpaySignature: [] }]);
  assert.deepEqual(paths["/api/v1/account-recovery/redeem"].post.security, []);
  assert.equal(paths["/assets/{file}"], undefined);

  const metrics = await req("/metrics");
  assert.equal(metrics.status, 200);
  assert.ok(String(metrics.data).includes("rupeetrace_db_circuit_state 0"));
  assert.ok(
    String(metrics.data).includes("rupeetrace_http_request_duration_ms_bucket"),
  );

  console.log(
    "E2E verification passed: health, SPA, auth, RBAC, CSV import, worker job, approval, allocation, settlement fees, refunds, chargebacks, foreign currency settlement, ledger balances, unallocation, reversal, OpenAPI, Prometheus histograms, integrity, and tenant isolation.",
  );
}

void main();
