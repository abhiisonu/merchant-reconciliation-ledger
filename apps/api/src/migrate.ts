import { Pool } from "pg";
import { config } from "./config.js";
import { migrate } from "./migrations.js";

const pool = new Pool({ connectionString: config().DATABASE_URL });
try {
  await migrate(pool);
} finally {
  await pool.end();
}
