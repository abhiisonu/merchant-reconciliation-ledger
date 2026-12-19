import { Pool } from "pg";
import { config } from "./config.js";
import { accountName, issueRecoveryCode } from "./recovery.js";

const [tenant, login, ...extra] = process.argv.slice(2);
if (
  !accountName.safeParse(tenant).success ||
  !accountName.safeParse(login).success ||
  extra.length
) {
  console.error("Usage: node apps/api/dist/recover-admin.js TENANT USERNAME");
  process.exitCode = 2;
} else {
  let pool: Pool | undefined;
  try {
    pool = new Pool({
      connectionString: config().DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    const issued = await issueRecoveryCode(
      pool,
      { ownerTenant: tenant! },
      login!,
    );
    if (issued) {
      console.log(JSON.stringify(issued));
    } else {
      console.error("Administrator unavailable for recovery in this tenant.");
      process.exitCode = 1;
    }
  } catch {
    console.error(
      "Could not issue recovery code. Check the database-owner connection and schema migration.",
    );
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
