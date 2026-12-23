import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export class IdempotencyConflictError extends Error {
  constructor(message = "Idempotency key reused with different payload") {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

export class IdempotencyInFlightError extends Error {
  constructor(message = "Request with this Idempotency-Key is already in progress") {
    super(message);
    this.name = "IdempotencyInFlightError";
  }
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableStringify).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(key => obj[key] !== undefined).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k]))
      .join(",") +
    "}"
  );
}

export function canonicalRequestHash(
  method: string,
  path: string,
  body: unknown,
): string {
  return createHash("sha256")
    .update(`${method.toUpperCase()}:${path}:${stableStringify(body)}`)
    .digest("hex");
}

export type IdempotencyClaim =
  | { kind: "claimed" }
  | { kind: "replay"; statusCode: number; body: unknown };

export async function claimIdempotency(
  client: PoolClient,
  tenant: string,
  key: string,
  method: string,
  path: string,
  requestHash: string,
): Promise<IdempotencyClaim> {
  const inserted = await client.query(
    `INSERT INTO idempotency_keys (tenant, idempotency_key, method, path, request_hash, status)
     VALUES ($1, $2, $3, $4, $5, 'pending')
     ON CONFLICT (tenant, idempotency_key) DO NOTHING
     RETURNING idempotency_key`,
    [tenant, key, method, path, requestHash],
  );

  if (inserted.rowCount && inserted.rowCount > 0) {
    return { kind: "claimed" };
  }

  const existing = await client.query<{
    request_hash: string;
    status: string;
    response_code: number | null;
    response_body: unknown;
  }>(
    `SELECT request_hash, status, response_code, response_body
     FROM idempotency_keys
     WHERE tenant = $1 AND idempotency_key = $2
     FOR UPDATE`,
    [tenant, key],
  );

  const row = existing.rows[0];
  if (!row) {
    throw new IdempotencyConflictError("Idempotency state unavailable");
  }
  if (row.request_hash !== requestHash) {
    throw new IdempotencyConflictError();
  }
  if (row.status === "completed") {
    return {
      kind: "replay",
      statusCode: row.response_code ?? 200,
      body: row.response_body,
    };
  }
  throw new IdempotencyInFlightError();
}

export async function completeIdempotency(
  client: PoolClient,
  tenant: string,
  key: string,
  statusCode: number,
  body: unknown,
): Promise<void> {
  await client.query(
    `UPDATE idempotency_keys
     SET status = 'completed', response_code = $3, response_body = $4
     WHERE tenant = $1 AND idempotency_key = $2`,
    [tenant, key, statusCode, JSON.stringify(body)],
  );
}
