import { readdir, readFile } from "node:fs/promises";
import { Pool } from "pg";

const migrationsDir = new URL("../migrations/", import.meta.url);
export async function migrate(pool: Pool) {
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

    // Avoid one network round trip per migration on every hosted cold start.
    const applied = await client.query<{ version: string }>(
      "SELECT version FROM schema_migrations",
    );
    const versions = new Set(applied.rows.map((row) => row.version));
    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      if (!versions.has(version)) {
        const sql = await readFile(new URL(file, migrationsDir), "utf8");
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations(version) VALUES ($1)",
          [version],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
