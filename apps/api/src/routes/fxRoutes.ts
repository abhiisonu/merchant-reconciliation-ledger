import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  bookFxInvoice,
  settleFxInvoice,
  listFxInvoices,
  FX_CURRENCIES,
} from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import { member } from "../access.js";
import { mapError } from "./shared.js";
const positive = z.string().regex(/^[1-9]\d{0,17}$/);
const nonnegative = z.string().regex(/^(0|[1-9]\d{0,17})$/);
export function registerFxRoutes(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/fx", async (req, reply) => {
    const m = member(req);
    try {
      return {
        ...(await withTransaction(
          pool,
          { tenant: m.tenant, actor: m.login },
          { write: false },
          listFxInvoices,
        )),
        canManage: m.role === "admin",
      };
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/fx/invoices", async (req, reply) => {
    const m = member(req);
    if (m.role !== "admin")
      return reply.code(403).send({ message: "Administrator access required" });
    try {
      const input = z
        .object({
          id: z.string().uuid(),
          reference: z.string().trim().min(1).max(100),
          currency: z.enum(FX_CURRENCIES),
          foreignMinor: positive,
          quoteNumerator: positive,
          quoteDenominator: positive,
          quoteSource: z.string().trim().min(3).max(200),
          date: z.iso.date(),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => bookFxInvoice(client, input),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/fx/invoices/:id/settlements", async (req, reply) => {
    const m = member(req);
    if (m.role !== "admin")
      return reply.code(403).send({ message: "Administrator access required" });
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const input = z
        .object({
          id: z.string().uuid(),
          bankId: z.string().min(1).max(120),
          foreignMinor: positive,
          feePaise: nonnegative,
          evidenceReference: z.string().trim().min(3).max(200),
        })
        .parse(req.body);
      return await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        (client) => settleFxInvoice(client, id, input),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
}
