import { registerFxRoutes } from "./routes/fxRoutes.js";
import { describeOperations } from "./operations.js";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { member } from "./access.js";
import { registerExportRoutes } from "./routes/exports.js";
import { registerIngestionRoutes } from "./routes/ingestionRoutes.js";
import { registerLedgerRoutes } from "./routes/ledgerRoutes.js";
import { registerReconciliationRoutes } from "./routes/reconciliationRoutes.js";
import { mapError } from "./routes/shared.js";
import { registerRazorpayRoutes } from "./routes/razorpayRoutes.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";

export function registerApiRoutes(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/me", async (req) => {
    const m = member(req);
    return { login: m.login, tenant: m.tenant, role: m.role };
  });

  registerLedgerRoutes(app, pool);
  registerIngestionRoutes(app, pool);
  registerReconciliationRoutes(app, pool);
  registerExportRoutes(app, pool, mapError);
  registerWebhookRoutes(app, pool, mapError);
  registerRazorpayRoutes(app,pool);
  registerFxRoutes(app,pool);

  app.get("/api/v1/openapi.json", async (req) => {
    member(req);
    return describeOperations(app);
  });
}
