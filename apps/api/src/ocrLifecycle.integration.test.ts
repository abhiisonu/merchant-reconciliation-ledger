import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { retryDeadLetterJob } from "@rupeetrace/application";
import { afterAll, expect, test, vi } from "vitest";
import { buildApp } from "./app.js";
import { provision, registerAccess } from "./access.js";
import { registerDocumentArchive } from "./documentArchive.js";
import { registerDocuments } from "./documents.js";

const pool = createPgPool(process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace");
function server(url: string) {
  const app = buildApp(pool);
  registerAccess(app, pool);
  registerDocuments(app, pool, url);
  registerDocumentArchive(app, pool);
  return app;
}
const app = server("http://127.0.0.1:1");
const disabled = server("");
afterAll(async () => {
  await Promise.all([app.close(), disabled.close()]);
  await pool.end();
});

test("OCR results follow archive ownership and removal revokes worker completion", async () => {
  const tenant = "ocr-" + randomUUID().slice(0, 12);
  async function login(workspace: string, role: string) {
    const login = workspace + "-" + role;
    const password = "synthetic-password-77";
    await provision(pool, login, password, workspace, role);
    const response = await app.inject({
      method: "POST", url: "/api/v1/login",
      headers: { "x-rupeetrace-client": "local" }, payload: { login, password },
    });
    expect(response.statusCode).toBe(200);
    return String(response.headers["set-cookie"]).split(";")[0]!;
  }
  const admin = await login(tenant, "admin");
  const analyst = await login(tenant, "analyst");
  const other = await login(tenant + "-other", "admin");
  const headers = { cookie: admin, "x-rupeetrace-client": "local" };
  const bytes = Buffer.from("%PDF-1.4 synthetic fixture");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const recognize = () => app.inject({
    method: "POST", url: "/api/v1/documents/recognize",
    headers: { ...headers, "content-type": "application/pdf" }, payload: bytes,
  });
  const fetchMock = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ digest: "0".repeat(64), pages: [{ preview: "wrong" }] }))
    .mockResolvedValueOnce(Response.json({ digest, pages: [{ preview: "right" }] }));
  try {
    const mismatch = await recognize();
    expect(mismatch.statusCode).toBe(503);
    expect(mismatch.body).not.toContain("wrong");
    expect((await recognize()).json()).toEqual({ digest, pages: [{ preview: "right" }] });
  } finally {
    fetchMock.mockRestore();
  }
  const archive = "/api/v1/documents/archive/" + digest;
  const store = () => app.inject({
    method: "POST", url: archive + "?filename=synthetic.pdf",
    headers: { ...headers, "content-type": "application/pdf" }, payload: bytes,
  });
  expect((await store()).statusCode).toBe(200);
  const queue = "/api/v1/documents/recognize-async";
  const submit = { method: "POST" as const, url: queue, headers, payload: { digest } };
  expect((await disabled.inject(submit)).statusCode).toBe(503);
  expect((await app.inject({ ...submit, headers: { ...headers, cookie: analyst } })).statusCode).toBe(403);
  const read = (id: string, cookie = admin) => app.inject({ url: queue + "/" + id, headers: { cookie } });
  // Insert deterministic worker states without racing the active queue consumer.
  const tx = <T>(work: Parameters<typeof withTransaction<T>>[3]) =>
    withTransaction(pool, { tenant, actor: "fixture" }, { write: true }, work);
  const completed = randomUUID();
  const running = randomUUID();
  await tx((c) => c.query(
    `INSERT INTO background_jobs (id,job_type,payload,status,result,locked_by,locked_at)
     VALUES ($1,'document.ocr',$3,'completed','{"preview":"image","pages":[{"preview":"page","words":[]}]}',NULL,NULL),
            ($2,'document.ocr',$3,'running',NULL,'fixture-worker',now())`,
    [completed, running, JSON.stringify({ digest })],
  ));
  expect((await read(completed, analyst)).statusCode).toBe(403);
  expect((await read(completed, other)).statusCode).toBe(404);
  const found = await read(completed);
  expect(found.headers["cache-control"]).toBe("no-store");
  expect(found.json()).toEqual({ jobId: completed, status: "completed", result: { pages: [{ words: [] }] } });
  expect((await read(running)).json()).toEqual({ jobId: running, status: "running", result: null });
  const dedup = await app.inject(submit);
  expect(dedup.statusCode).toBe(202);
  expect(dedup.json().jobId).toBe(running);
  expect((await app.inject({ method: "POST", url: archive + "/remove", headers })).statusCode).toBe(200);
  expect((await read(completed)).statusCode).toBe(404);
  expect((await app.inject(submit)).statusCode).toBe(404);
  expect((await store()).statusCode).toBe(200);
  expect((await read(completed)).statusCode).toBe(404);
  await tx(async (c) => {
    const late = await c.query(
      `UPDATE background_jobs SET result='{"text":"late"}' WHERE id=$1 AND locked_by='fixture-worker'`,
      [running],
    );
    expect(late.rowCount).toBe(0);
    const jobs = await c.query("SELECT status,payload,result,locked_by FROM background_jobs");
    expect(jobs.rows).toEqual(Array(2).fill({ status: "dead_letter", payload: {}, result: null, locked_by: null }));
  });
  await expect(tx((c) => retryDeadLetterJob(c, running, true))).rejects.toThrow("Dead-letter job not found");
});

test("OCR upgrade removes historical rasters and parser excerpts only from recognition jobs", async () => {
  const sql = await readFile(new URL("../migrations/031_ocr_previews.sql", import.meta.url), "utf8");
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL search_path = pg_temp, pg_catalog");
    await c.query("CREATE TEMP TABLE background_jobs(id int, job_type text, result jsonb, last_error text)");
    await c.query(`INSERT INTO background_jobs VALUES
      (1,'document.ocr','{"preview":"image","words":["example"]}',NULL),
      (2,'document.ocr','{"pages":[{"page":1,"preview":"a","dimensions":[10,20]},{"page":2,"preview":"b"}]}',NULL),
      (3,'document.ocr',NULL,'synthetic excerpt'),
      (4,'other','{"preview":"keep"}','other error')`);
    await c.query(sql);
    await c.query(sql);
    expect((await c.query("SELECT result,last_error FROM background_jobs ORDER BY id")).rows).toEqual([
      { result: { words: ["example"] }, last_error: null },
      { result: { pages: [{ page: 1, dimensions: [10, 20] }, { page: 2 }] }, last_error: null },
      { result: null, last_error: "Document recognition failed" },
      { result: { preview: "keep" }, last_error: "other error" },
    ]);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
