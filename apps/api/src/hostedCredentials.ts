import { Pool } from "pg";

/** Bootstrap and rotate the two login credentials without replacing their memberships. */
export async function rotateHostedCredentials(
  owner: string | Pool,
  apiPassword: string,
  workerPassword: string,
): Promise<void> {
  if (
    apiPassword === workerPassword ||
    ![apiPassword, workerPassword].every((password) =>
      /^[a-f0-9]{48,128}$/.test(password),
    )
  ) {
    throw new Error("Distinct hexadecimal service passwords are required");
  }
  const pool =
    typeof owner === "string"
      ? new Pool({ connectionString: owner, max: 1 })
      : owner;
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(7132403)");
      await client.query("SET LOCAL password_encryption = 'scram-sha-256'");
      for (const [login, role, password] of [
        ["merchant_api_login", "merchant_api", apiPassword],
        ["merchant_worker_login", "merchant_worker", workerPassword],
      ] as const) {
        const existing = await client.query<{ safe: boolean }>(
          `SELECT rolcanlogin AND rolinherit AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
             AND pg_has_role(rolname, $2, 'USAGE') AS safe FROM pg_roles WHERE rolname=$1`,
          [login, role],
        );
        // DDL cannot bind the password. Identifiers are constants and passwords are validated above.
        if (!existing.rowCount) {
          await client.query(
            `CREATE ROLE ${login} LOGIN INHERIT IN ROLE ${role} PASSWORD '${password}'`,
          );
        } else {
          if (!existing.rows[0]?.safe)
            throw new Error("Unexpected existing service role configuration");
          await client.query(`ALTER ROLE ${login} PASSWORD '${password}'`);
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    if (typeof owner === "string") await pool.end();
  }
}
