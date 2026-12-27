import { isolatedTestDatabaseUrl } from "./testDatabase.js";
import { randomUUID } from "node:crypto";
import {
  MAX_EXACT_APPROVALS,
  importCsv,
  listExceptions,
  listProposals,
  resolveException,
  reviewProposal,
  runReconciliation,
} from "@rupeetrace/application";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { afterAll, expect, it } from "vitest";
import { registerAccess, provision } from "./access.js";
import { buildApp } from "./app.js";
import { registerApiRoutes } from "./routes.js";
import { registerWorkbench } from "./workbench.js";

const pool = createPgPool(
  isolatedTestDatabaseUrl(),
  4,
);
const app = buildApp(pool);
registerAccess(app, pool);
registerApiRoutes(app, pool);
registerWorkbench(app, pool);

afterAll(async () => {
  await app.close();
  await pool.end();
});

async function workspace(role: "auditor" | "analyst") {
  const login = `batch-${randomUUID()}`;
  const ctx = { tenant: login, actor: login };
  const password = randomUUID();
  await provision(pool, login, password, ctx.tenant, role);
  const session = await app.inject({
    method: "POST",
    url: "/api/v1/login",
    headers: { "x-rupeetrace-client": "local" },
    payload: { login, password },
  });
  expect(session.statusCode).toBe(200);
  const cookie = String(session.headers["set-cookie"]).split(";")[0]!;
  return { cookie, ctx };
}

it("filters reversal candidates before the history limit and within the current tenant", async () => {
  const { cookie, ctx } = await workspace("analyst");
  const other = await workspace("analyst");
  await withTransaction(pool, other.ctx, { write: true }, c =>
    c.query("INSERT INTO decisions(key, outcome, detail) VALUES ('reverse/book/old', 'approved', '{}')"),
  );
  await withTransaction(pool, ctx, { write: true }, async c => {
    await c.query(`INSERT INTO decisions(key, outcome, detail, created_at) VALUES
      ('book/old', 'approved', '{}', '2025-01-01'),
      ('book/reversed', 'approved', '{}', '2025-01-01'),
      ('reverse/book/reversed', 'approved', '{}', '2025-01-02'),
      ('allocate/one', 'approved', '{}', '2025-01-02')`);
    await c.query(`INSERT INTO decisions(key, outcome, detail)
      SELECT 'book/' || n, 'rejected', '{}' FROM generate_series(1, 201) n`);
  });
  const read = (query: string) => app.inject({ url: "/api/v1/workspace" + query, headers: { cookie } });
  const history = await read("");
  expect(history.json().audit).toHaveLength(200);
  const candidates = await read("?reversible=1");
  expect(candidates.statusCode).toBe(200);
  expect(candidates.json().audit.map((row: { key: string }) => row.key)).toEqual(["book/old"]);
});

it("queues the requested fee tolerance and defaults omitted options to zero", async () => {
  const { cookie, ctx } = await workspace("analyst");
  const queue = (payload: Record<string, unknown>) => app.inject({
    method: "POST", url: "/api/v1/reconciliation/run-async",
    headers: { cookie, "x-rupeetrace-client": "local" }, payload,
  });
  expect((await queue({ tolerancePaise: "01" })).statusCode).toBe(400);
  for (const tolerancePaise of [undefined, "17"]) {
    const response = await queue({ tolerancePaise });
    expect(response.statusCode).toBe(200);
    const job = await withTransaction(pool, ctx, { write: false }, async c =>
      (await c.query("SELECT payload FROM background_jobs WHERE id=$1", [response.json().jobId])).rows[0],
    );
    expect(job.payload.tolerancePaise).toBe(tolerancePaise ?? "0");
  }
});

it("previews changes for auditors without saving a run or mutating the job queue", async () => {
  const { cookie, ctx } = await workspace("auditor");
  await withTransaction(pool, ctx, { write: true }, (c) =>
    importCsv(c, {
      filename: "preview.csv",
      autoReconcile: false,
      csv: [
        "kind,id,reference,date,amount_paise,fee_paise",
        "invoice,I-A,REF-A,2026-12-01,1000,0",
        "payment,P-A,REF-A,2026-12-01,1000,0",
        "payout,S-A,P-A,2026-12-02,1000,20",
        "bank,B-A,S-A,2026-12-02,981,0",
        "bank,B-B,OTHER,2026-12-03,3000,0",
      ].join("\n"),
    }),
  );
  const dryRun = (tolerance: string) =>
    app.inject({
      method: "GET",
      url: `/api/v1/reconciliation/dry-run?tolerancePaise=${tolerance}`,
      headers: { cookie },
    });
  const snapshot = () =>
    withTransaction(pool, ctx, { write: false }, async (c) => ({
      proposals: await listProposals(c),
      exceptions: await listExceptions(c),
      counts: (
        await c.query(`SELECT
      (SELECT count(*) FROM reconciliation_runs) AS runs,
      (SELECT count(*) FROM audit_events) AS audit,
      (SELECT count(*) FROM decisions) AS decisions,
      (SELECT count(*) FROM background_jobs) AS jobs,
      (SELECT count(*) FROM journals) AS journals`)
      ).rows[0],
    }));
  const before = await snapshot();
  expect((await dryRun("-1")).statusCode).toBe(400);
  const initial = await dryRun("0");
  expect(initial.statusCode).toBe(200);
  expect(initial.json()).toMatchObject({
    proposals: { before: 0, after: 2, added: 2 },
    exceptions: { before: 0, after: 2, added: 2 },
  });
  expect(await snapshot()).toEqual(before);

  await withTransaction(pool, ctx, { write: true }, async (c) => {
    const run = await runReconciliation(c);
    expect(run.proposalsCreated).toBe(initial.json().proposals.after);
    expect(run.exceptionsCreated).toBe(initial.json().exceptions.after);
    const ignored = (await listExceptions(c)).find((e) => e.record === "B-B")!;
    await resolveException(c, ignored.id, "ignored", "Synthetic test credit");
  });
  const saved = await snapshot();
  expect((await dryRun("1")).json()).toMatchObject({
    tolerancePaise: "1",
    proposals: { before: 2, after: 2, added: 0, updated: 0, removed: 0 },
    exceptions: { before: 1, after: 1, removed: 0 },
    keptClosed: 1,
  });
  expect(await snapshot()).toEqual(saved);
  await withTransaction(pool, ctx, { write: true }, (c) =>
    runReconciliation(c, 1n),
  );
  expect(
    (await snapshot()).exceptions.filter((e) => e.status === "open"),
  ).toHaveLength(1);
});

it("rolls back the whole exact batch on a stale last row and posts a fresh batch once", async () => {
  const { cookie, ctx } = await workspace("analyst");
  const approve = (proposals: unknown[], key: string = randomUUID()) =>
    app.inject({
      method: "POST",
      url: "/api/v1/reconciliation/proposals/approve-exact",
      headers: {
        cookie,
        "x-rupeetrace-client": "local",
        "idempotency-key": key,
      },
      payload: { proposals },
    });
  const ingest = (rows: string[]) =>
    withTransaction(pool, ctx, { write: true }, (c) =>
      importCsv(c, {
        filename: "batch.csv",
        csv: ["kind,id,reference,date,amount_paise,fee_paise", ...rows].join(
          "\n",
        ),
        autoReconcile: false,
      }),
    );
  const run = () =>
    withTransaction(pool, ctx, { write: true }, async (c) => {
      await runReconciliation(c);
      return (await listProposals(c, "pending")).map(
        ({ key, evidence, runId }) => ({ key, evidence, runId }),
      );
    });
  const counts = () =>
    withTransaction(
      pool,
      ctx,
      { write: false },
      async (c) =>
        (
          await c.query(`SELECT
      (SELECT count(*)::int FROM journals) AS journals,
      (SELECT count(*)::int FROM decisions) AS decisions,
      (SELECT count(*)::int FROM invoices) AS invoices,
      (SELECT count(*)::int FROM payments) AS payments,
      (SELECT count(*)::int FROM match_proposals WHERE status = 'pending') AS pending,
      (SELECT count(*)::int FROM audit_events WHERE action = 'proposal.approved') AS approvals`)
        ).rows[0],
    );

  await ingest([
    "invoice,I-A,REF-A,2026-12-01,1501,0",
    "payment,P-A,REF-A,2026-12-01,1201,0",
    "payout,S-A,P-A,2026-12-02,1201,20",
    "bank,B-A,S-A,2026-12-02,1181,0",
  ]);
  const old = await run();
  const fresh = await run();
  expect(fresh).toHaveLength(2);
  expect((await approve([])).statusCode).toBe(400);
  expect((await approve([fresh[0], fresh[0]])).statusCode).toBe(400);
  expect(
    (await approve(Array(MAX_EXACT_APPROVALS + 1).fill(fresh[0]))).statusCode,
  ).toBe(400);
  expect((await approve([fresh[0], old[1]])).statusCode).toBe(409);
  expect(
    (await approve([fresh[0], { ...fresh[1], evidence: ["invoice/changed"] }]))
      .statusCode,
  ).toBe(409);
  expect(await counts()).toEqual({
    journals: 0,
    decisions: 0,
    invoices: 0,
    payments: 0,
    pending: 2,
    approvals: 0,
  });

  const key = randomUUID();
  expect((await approve(fresh, key)).json()).toEqual({ approved: 2 });
  expect((await approve(fresh, key)).json()).toEqual({ approved: 2 });
  expect((await approve(fresh)).statusCode).toBe(409);
  expect(await counts()).toEqual({
    journals: 2,
    decisions: 2,
    invoices: 1,
    payments: 1,
    pending: 0,
    approvals: 2,
  });

  const matches = await run();
  expect(matches).toHaveLength(2);
  // Both a partial allocation and a fee-aware settlement require individual review.
  for (const match of matches)
    expect((await approve([match])).statusCode).toBe(409);
  const settle = (p: (typeof matches)[number]) =>
    withTransaction(pool, ctx, { write: true }, (c) =>
      reviewProposal(c, p.key, "approved", p.evidence),
    );
  await settle(matches.find((p) => p.key.startsWith("settle/"))!);
  await ingest([
    "payout,S-B,P-A,2026-12-03,1201,20",
    "bank,B-B,S-B,2026-12-03,1181,0",
  ]);
  const duplicate = (await run()).find((p) => p.key.startsWith("settle/"))!;
  await expect(settle(duplicate)).rejects.toThrow(/already settled/);
  expect(await counts()).toMatchObject({
    journals: 3,
    decisions: 3,
    approvals: 3,
  });
});
