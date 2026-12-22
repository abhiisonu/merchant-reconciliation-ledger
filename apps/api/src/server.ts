import { registerStatic } from "./static.js";
import { registerAccess, configureDemo } from "./access.js";
import { registerApiRoutes } from "./routes.js";
import { registerWorkbench } from "./workbench.js";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { PostgresRateLimitStore } from "./rateLimit.js";
import { startGatewaySync } from "./gatewaySync.js";
import { config } from "./config.js";

const env = config();
const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 2000,
  statement_timeout: 5000,
});
const app = buildApp(pool,process.env.DEMO_MODE==="true"&&process.env.RATE_LIMIT_STORE!=="postgres"?undefined:new PostgresRateLimitStore(pool));
// pg removes failed idle clients before emitting this event. An unhandled
// event terminates Node and can print connection details to the process log.
pool.on("error", (error: Error & { code?: string }) => {
  app.log.warn({ code: error.code }, "Idle PostgreSQL connection lost");
});
const disabledMembers = await configureDemo(pool, process.env.DEMO_MODE === "true");
registerAccess(app, pool, disabledMembers);
registerApiRoutes(app, pool);
registerWorkbench(app, pool);
if (process.env.WEB_DIST) registerStatic(app, process.env.WEB_DIST);
const stopSync=startGatewaySync(pool,app.log);
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await stopSync();
  await app.close();
  await pool.end();
}
function handleSignal() {
  shutdown().catch((err) => {
    app.log.error({ err }, "Graceful shutdown failed");
    process.exitCode = 1;
  });
}
process.on("SIGINT", handleSignal);
process.on("SIGTERM", handleSignal);
await app.listen({ host: env.HOST, port: env.PORT });
