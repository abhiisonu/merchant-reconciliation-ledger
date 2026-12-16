import { Pool } from "pg";
import { provision } from "./access.js";
import { config } from "./config.js";
const [login, tenant, role] = process.argv.slice(2);
if (
  !login ||
  !tenant ||
  !role ||
  !["admin", "analyst", "auditor"].includes(role) ||
  !process.env.MEMBER_PASSWORD
)
  throw Error("Supply login, tenant, role and MEMBER_PASSWORD");
const pool = new Pool({ connectionString: config().DATABASE_URL });
try {
  await provision(pool, login, process.env.MEMBER_PASSWORD, tenant, role);
} finally {
  await pool.end();
}
