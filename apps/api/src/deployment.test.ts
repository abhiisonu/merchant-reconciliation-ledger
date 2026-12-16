import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { configureDemo, provision, registerAccess } from "./access.js";
import { buildApp } from "./app.js";
import { registerStatic } from "./static.js";

it("serves bundled WOFF2 fonts without caching missing assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "rx-assets-"));
  const app = buildApp({ query: async () => ({ rows: [] }) } as never);
  try {
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "inter-hash.woff2"), "wOF2");
    registerStatic(app, root);
    const font = await app.inject("/assets/inter-hash.woff2");
    expect(font.statusCode).toBe(200);
    expect(font.headers["content-type"]).toBe("font/woff2");
    expect(font.headers["content-security-policy"]).toContain("font-src 'self'");
    const missing = await app.inject("/assets/missing.woff2");
    expect(missing.statusCode).toBe(404);
    expect(missing.headers["cache-control"]).toBeUndefined();
    expect((await app.inject("/assets/a.txt")).statusCode).toBe(404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("disables persisted demo logins and sessions while preserving independent members", async () => {
  const rows = new Map<string, object>();
  const pool = {
    async query(sql: string, params: string[]) {
      const [login, tenant, role, salt, digest] = params;
      if (sql.startsWith("INSERT INTO members") && !rows.has(login!)) {
        rows.set(login!, { login, tenant, role, salt, digest });
      }
      if (sql.includes("ANY(")) return { rows: [...rows.values()] };
      if (sql.includes("FROM sessions") || sql.includes("FROM members")) {
        return { rows: [rows.get("admin")] };
      }
      return { rows: [{ locked_until: null }] };
    },
  } as unknown as Pool;
  await provision(pool, "analyst", "separate-password", "independent", "analyst");
  expect((await configureDemo(pool, true)).size).toBe(0);
  const disabled = await configureDemo(pool, false);
  expect([...disabled]).toEqual(["admin", "auditor", "other-analyst"]);
  const app = buildApp(pool);
  try {
    registerAccess(app, pool, disabled);
    app.get("/api/v1/me", async () => ({}));
    expect((await app.inject({
      url: "/api/v1/me",
      headers: { cookie: "rx=" + "a".repeat(64) },
    })).statusCode).toBe(401);
    expect((await app.inject({
      method: "POST",
      url: "/api/v1/login",
      headers: { "x-reconcilex-client": "local" },
      payload: { login: "admin", password: "synthetic-demo" },
    })).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
