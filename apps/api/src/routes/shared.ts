import { ConflictError, NotFoundError, ValidationError } from "@rupeetrace/application";
import {
  CircuitOpenError,
  IdempotencyConflictError,
  IdempotencyInFlightError,
  canonicalRequestHash,
  claimIdempotency,
  completeIdempotency,
} from "@rupeetrace/database";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";

export function mapError(err: unknown, reply: FastifyReply) {
  if (err instanceof CircuitOpenError) {
    return reply.code(503).send({ message: err.message });
  }
  if (
    err instanceof ConflictError ||
    err instanceof IdempotencyConflictError ||
    err instanceof IdempotencyInFlightError
  ) {
    return reply.code(409).send({ message: err.message });
  }
  if (err instanceof NotFoundError) {
    return reply.code(404).send({ message: err.message });
  }
  if ((err as {code?: string})?.code === "23514") {
    return reply.code(409).send({message:"The operation conflicts with a financial integrity constraint"});
  }
  if (err instanceof ValidationError || err instanceof z.ZodError) {
    return reply.code(400).send({
      message: err instanceof z.ZodError ? "Invalid request payload" : err.message,
    });
  }
  reply.log.error(
    { code: (err as { code?: string })?.code, errName: err instanceof Error ? err.name : undefined },
    "Internal workspace error",
  );
  return reply.code(500).send({ message: "Internal workspace error" });
}

export async function withIdempotency<T>(
  req: FastifyRequest,
  reply: FastifyReply,
  client: PoolClient,
  tenant: string,
  body: unknown,
  fn: () => Promise<{ statusCode?: number; data: T }>,
) {
  const idemKey = req.headers["idempotency-key"];
  if (typeof idemKey !== "string" || idemKey.trim().length === 0) {
    const out = await fn();
    if (out.statusCode) reply.code(out.statusCode);
    return out.data;
  }
  if (idemKey.length > 128) {
    throw new ValidationError("Idempotency-Key too long");
  }
  const hash = canonicalRequestHash(req.method, req.url, body);
  const claim = await claimIdempotency(
    client,
    tenant,
    idemKey,
    req.method,
    req.url,
    hash,
  );
  if (claim.kind === "replay") {
    reply.code(claim.statusCode);
    return claim.body;
  }
  const out = await fn();
  const statusCode = out.statusCode ?? 200;
  await completeIdempotency(client, tenant, idemKey, statusCode, out.data);
  reply.code(statusCode);
  return out.data;
}
