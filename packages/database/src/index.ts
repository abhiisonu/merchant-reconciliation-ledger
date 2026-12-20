import { Pool } from "pg";

export {
  CircuitBreaker,
  CircuitOpenError,
  encodeResp,
  getOrCreatePoolBreaker,
  MAX_RESP_BYTES,
  type CircuitState,
} from "./circuitBreaker.js";
export {
  getTxMetricsSnapshot,
  withTransaction,
  type TxContext,
  type TxOptions,
} from "./tx.js";
export {
  canonicalRequestHash,
  claimIdempotency,
  completeIdempotency,
  IdempotencyConflictError,
  IdempotencyInFlightError,
  type IdempotencyClaim,
} from "./idempotency.js";

export function createPgPool(databaseUrl: string, max = 10): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    idleTimeoutMillis: 30000,
  });
}
