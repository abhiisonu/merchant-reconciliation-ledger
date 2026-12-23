import { Readable } from "node:stream";
import { fetchLedgerCsvBatch } from "@rupeetrace/application";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { member } from "../access.js";

export async function* streamLedgerCsv(pool: Pool, m: { tenant: string; login: string }): AsyncGenerator<string> {
  const client = await pool.connect();
  let discard = false;
  const onError = () => { discard = true; };
  client.on("error", onError);
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // Bound idle snapshots if the client stops reading the response.
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '15s'");
    const timeout = await client.query<{supported:boolean}>("SELECT current_setting('transaction_timeout',true) IS NOT NULL AS supported");
    if (timeout.rows[0]?.supported) await client.query("SET LOCAL transaction_timeout = '60s'");
    await client.query("SET LOCAL ROLE rupeetrace_workspace");
    await client.query("SELECT set_config('app.tenant',$1,true), set_config('app.actor',$2,true)", [m.tenant,m.login]);
    yield "journal_id,source,event_type,booked_on,account,amount_paise\n";
    let cursor: string | null = null;
    while (true) {
      const batch = await fetchLedgerCsvBatch(client, cursor, 1000);
      if (batch.chunk) yield batch.chunk;
      if (!batch.hasMore || !batch.lastJournalId) break;
      cursor = batch.lastJournalId;
    }
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    client.removeListener("error", onError);
    client.release(discard);
  }
}

/**
 * Registers O(1)-memory keyset-paginated streaming exports.
 */
export function registerExportRoutes(
  app: FastifyInstance,
  pool: Pool,
  mapError: (err: unknown, reply: FastifyReply) => unknown,
) {
  let activeExports = 0;
  app.get("/api/v1/exports/ledger.csv", async (req, reply) => {
    try {
      const m = member(req);
      if (activeExports >= 2) return reply.code(429).header("retry-after","5").send({message:"Too many concurrent ledger exports. Retry shortly."});
      activeExports++;
      reply.header("content-type", "text/csv; charset=utf-8");
      reply.header("content-disposition", 'attachment; filename="rupeetrace-ledger.csv"');
      const stream = Readable.from(streamLedgerCsv(pool, m));
      const deadline = setTimeout(() => stream.destroy(new Error("Ledger export exceeded its deadline")),60000);
      deadline.unref();
      stream.once("close",()=>{clearTimeout(deadline);activeExports--;});
      reply.raw.once("close", () => stream.destroy());
      return reply.send(stream);
    } catch (err) {
      return mapError(err, reply);
    }
  });
}
