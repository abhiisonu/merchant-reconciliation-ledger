import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { FastifyInstance } from "fastify";

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export interface RateLimitRule {
  prefix: string;
  capacity: number;
  refillPerSec: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimitStore {
  consume(
    key: string,
    rule: RateLimitRule,
    nowMs: number,
  ): Promise<RateLimitDecision>;
}

/**
 * Bounded in-memory LRU token-bucket store.
 * Re-inserts active keys on hit so eviction removes the least-recently-used bucket.
 */
export class InMemoryLruRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly maxBuckets = 10_000) {}

  private evictIfNeeded() {
    while (this.buckets.size >= this.maxBuckets) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  async consume(
    key: string,
    rule: RateLimitRule,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    const existing = this.buckets.get(key);
    if (!existing) this.evictIfNeeded();
    let tokens = rule.capacity;
    const lastRefillMs = nowMs;

    if (existing) {
      const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
      tokens = Math.min(
        rule.capacity,
        existing.tokens + elapsedSec * rule.refillPerSec,
      );
    }

    if (tokens < 1) {
      // Refresh LRU position so exhausted attacker buckets cannot be evicted back to full capacity.
      if (existing) {
        this.buckets.delete(key);
        this.buckets.set(key, { tokens, lastRefillMs });
      }
      const retryAfterSec = Math.max(
        1,
        Math.ceil((1 - tokens) / rule.refillPerSec),
      );
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    tokens -= 1;
    if (existing) this.buckets.delete(key);
    this.buckets.set(key, { tokens, lastRefillMs });
    return { allowed: true, remaining: Math.floor(tokens), retryAfterSec: 0 };
  }
}

export class PostgresRateLimitStore implements RateLimitStore {
  constructor(private readonly pool: Pick<Pool, "query">) {}
  async consume(key: string, rule: RateLimitRule): Promise<RateLimitDecision> {
    const digest = createHash("sha256").update(key).digest("hex");
    const result = (
      await this.pool.query<{
        allowed: boolean;
        remaining: number;
        retry_after: number;
      }>(
        "SELECT allowed,remaining,retry_after FROM consume_shared_rate($1,$2,$3)",
        [digest, rule.capacity, rule.refillPerSec],
      )
    ).rows[0];
    if (!result) throw new Error("Shared rate limiter unavailable");
    return {
      allowed: result.allowed,
      remaining: result.remaining,
      retryAfterSec: result.retry_after,
    };
  }
}

export function createRateLimitStore(): RateLimitStore {
  return new InMemoryLruRateLimitStore();
}

export function registerRateLimiter(
  app: FastifyInstance,
  rules: RateLimitRule[],
  store: RateLimitStore = createRateLimitStore(),
) {
  app.addHook("onRequest", async (req, reply) => {
    const path = (req.routeOptions.url ?? req.url).split("?")[0] ?? "";
    const rule = rules.find(
      (r) => path === r.prefix || path.startsWith(`${r.prefix}/`),
    );
    if (!rule) return;

    const now = Date.now();
    const key = `${rule.prefix}:${req.ip}`;
    let decision: RateLimitDecision;
    try {
      decision = await store.consume(key, rule, now);
    } catch {
      return reply.code(503).send({ message: "Rate limiter unavailable" });
    }

    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSec));
      reply.header("x-ratelimit-limit", String(rule.capacity));
      reply.header("x-ratelimit-remaining", "0");
      return reply
        .code(429)
        .send({ message: "Rate limit exceeded; retry shortly" });
    }

    reply.header("x-ratelimit-limit", String(rule.capacity));
    reply.header("x-ratelimit-remaining", String(decision.remaining));
  });
}
