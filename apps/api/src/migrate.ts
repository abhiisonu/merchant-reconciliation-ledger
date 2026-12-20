import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { config } from "./config.js";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
const pool = new Pool({ connectionString: config().DATABASE_URL });
const client = await pool.connect();

try {
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(7132401)");
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );

  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Older installations may have stopped anywhere after 004. Resolve the
  // legacy role name before the first pending grant, including those before 018.
  const legacy = await client.query(
    "SELECT 1 FROM schema_migrations WHERE version = '004_access' AND to_regrole('reconcilex_workspace') IS NOT NULL",
  );
  if (legacy.rowCount) {
    const rename = "018a_workspace_role.sql";
    files.splice(files.indexOf(rename), 1);
    files.unshift(rename);
  }

  for (const file of files) {
    const version = file.replace(/\.sql$/, "");
    const existing = await client.query(
      "SELECT 1 FROM schema_migrations WHERE version = $1",
      [version],
    );
    if (existing.rowCount === 0) {
      const sql = await readFile(new URL(file, new URL("../migrations/", import.meta.url)), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version) VALUES ($1)", [version]);
    }
  }
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
