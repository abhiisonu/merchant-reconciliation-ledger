import {
  importCsv,
  listImportBatches,
  listImportErrors,
  previewCsv,
  rollbackImportBatch,
} from "@rupeetrace/application";
import { importCsvSchema } from "@rupeetrace/contracts";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { member } from "../access.js";
import { mapError, withIdempotency } from "./shared.js";

export function registerIngestionRoutes(app: FastifyInstance, pool: Pool) {
  app.post("/api/v1/imports/preview", async (req, reply) => {
    try {
      member(req);
      const { csv } = z.object({ csv: z.string().max(2_000_000) }).parse(req.body);
      return previewCsv(csv);
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/imports", async (req, reply) => {
    try {
      const m = member(req);
      const body = importCsvSchema.parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) =>
          withIdempotency(req, reply, client, m.tenant, body, async () => ({
            data: await importCsv(client, body),
          })),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/imports/batches", async (req, reply) => {
    try {
      const m = member(req);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listImportBatches(client),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.post("/api/v1/imports/batches/:id/rollback", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: true },
        (client) => withIdempotency(req,reply,client,m.tenant,{id},async()=>({data:await rollbackImportBatch(client,id)})),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });

  app.get("/api/v1/imports/batches/:id/errors", async (req, reply) => {
    try {
      const m = member(req);
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: false },
        (client) => listImportErrors(client, id),
      );
    } catch (err) {
      return mapError(err, reply);
    }
  });
}
