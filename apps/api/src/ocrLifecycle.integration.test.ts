import { createHash, randomUUID } from "node:crypto";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { retryDeadLetterJob } from "@rupeetrace/application";
import { afterAll, expect, test } from "vitest";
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
     VALUES ($1,'document.ocr',$3,'completed','{"text":"synthetic"}',NULL,NULL),
            ($2,'document.ocr',$3,'running',NULL,'fixture-worker',now())`,
    [completed, running, JSON.stringify({ digest })],
  ));
  expect((await read(completed, analyst)).statusCode).toBe(403);
  expect((await read(completed, other)).statusCode).toBe(404);
  const found = await read(completed);
  expect(found.headers["cache-control"]).toBe("no-store");
  expect(found.json()).toEqual({ jobId: completed, status: "completed", result: { text: "synthetic" } });
  expect((await read(running)).json()).toEqual({ jobId: running, status: "running", result: null });
  expect((await app.inject(submit)).statusCode).toBe(202);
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
    expect(jobs.rows).toEqual(Array(3).fill({ status: "dead_letter", payload: {}, result: null, locked_by: null }));
  });
  await expect(tx((c) => retryDeadLetterJob(c, running, true))).rejects.toThrow("Dead-letter job not found");
});
