import { Readable } from "node:stream";
import { fetchLedgerCsvBatch } from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { member } from "../access.js";

/**
 * Registers O(1)-memory keyset-paginated streaming exports.
 */
export function registerExportRoutes(
  app: FastifyInstance,
  pool: Pool,
  mapError: (err: unknown, reply: FastifyReply) => unknown,
) {
  app.get("/api/v1/exports/ledger.csv", async (req, reply) => {
    try {
      const m = member(req);
      async function* generateCsv(): AsyncGenerator<string> {
        yield "journal_id,source,event_type,booked_on,account,amount_paise\n";
        let cursor: string | null = null;
        while (true) {
          const batch = await withTransaction(
            pool,
            { tenant: m.tenant, actor: m.login },
            { write: false },
            (client) => fetchLedgerCsvBatch(client, cursor, 1000),
          );
          if (batch.chunk) yield batch.chunk;
          if (!batch.hasMore || !batch.lastJournalId) break;
          cursor = batch.lastJournalId;
        }
      }

      reply.header("content-type", "text/csv; charset=utf-8");
      reply.header("content-disposition", 'attachment; filename="rupeetrace-ledger.csv"');
      return reply.send(Readable.from(generateCsv()));
    } catch (err) {
      return mapError(err, reply);
    }
  });
}
