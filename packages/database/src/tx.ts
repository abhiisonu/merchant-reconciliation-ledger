import type { Pool, PoolClient } from "pg";
import { type CircuitBreaker, getOrCreatePoolBreaker } from "./circuitBreaker.js";

export interface TxContext {
  tenant: string;
  actor: string;
  traceId?: string;
}

export interface TxOptions {
  write: boolean;
  isolation?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
  maxRetries?: number;
  statementTimeoutMs?: number;
  breaker?: CircuitBreaker;
}

const RETRYABLE_PG_CODES = new Set(["40P01", "40001"]);
const txRetriesTotal: Record<string, number> = { "40P01": 0, "40001": 0 };
let txFailuresTotal = 0;

export function getTxMetricsSnapshot() {
  return {
    txRetriesTotal: { ...txRetriesTotal },
    txFailuresTotal,
  };
}

function isRetryableError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: string }).code;
  return typeof code === "string" && RETRYABLE_PG_CODES.has(code);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransaction<T>(
  pool: Pool,
  ctx: TxContext,
  options: TxOptions,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const maxRetries = options.write ? (options.maxRetries ?? 3) : 1;
  const isolation =
    options.isolation ?? (options.write ? "READ COMMITTED" : "REPEATABLE READ");
  const timeoutMs = options.statementTimeoutMs ?? 5000;
  const breaker = options.breaker ?? getOrCreatePoolBreaker(pool);

  return breaker.execute(async () => {
    let attempt = 0;
    while (true) {
      attempt++;
      const client = await pool.connect();
      let committed = false;
      try {
        const mode = options.write ? "" : " READ ONLY";
        await client.query(`BEGIN ISOLATION LEVEL ${isolation}${mode}`);
        await client.query(`SET LOCAL statement_timeout = ${Math.max(100, Math.floor(timeoutMs))}`);
        await client.query("SET LOCAL ROLE reconcilex_workspace");
        await client.query(
          "SELECT set_config('app.tenant', $1, true), set_config('app.actor', $2, true), set_config('app.trace_id', $3, true)",
          [ctx.tenant, ctx.actor, ctx.traceId ?? ""],
        );
        const result = await fn(client);
        await client.query("COMMIT");
        committed = true;
        return result;
      } catch (err) {
        if (!committed) {
          try {
            await client.query("ROLLBACK");
          } catch {
            // Ignore rollback failure on broken connection
          }
        }
        if (attempt < maxRetries && isRetryableError(err)) {
          const pgCode = (err as { code?: string }).code ?? "unknown";
          txRetriesTotal[pgCode] = (txRetriesTotal[pgCode] ?? 0) + 1;
          const jitterMs = 15 + Math.floor(Math.random() * 35 * attempt);
          await sleep(jitterMs);
          continue;
        }
        txFailuresTotal += 1;
        throw err;
      } finally {
        client.release();
      }
    }
  });
}
