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

/**
 * Bounded in-memory token-bucket rate limiter with periodic stale-bucket eviction.
 * Prevents unbounded Map growth while enforcing per-IP & per-route budgets.
 */
export function registerRateLimiter(
  app: FastifyInstance,
  rules: RateLimitRule[],
  maxBuckets = 10000,
) {
  const buckets = new Map<string, Bucket>();

  function evictIfNeeded(now: number) {
    if (buckets.size < maxBuckets) return;
    for (const [k, b] of buckets.entries()) {
      if (now - b.lastRefillMs > 120_000) {
        buckets.delete(k);
      }
    }
    if (buckets.size >= maxBuckets) {
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
  }

  app.addHook("onRequest", async (req, reply) => {
    const path = req.routeOptions.url ?? req.url;
    const rule = rules.find((r) => path.startsWith(r.prefix));
    if (!rule) return;

    const now = Date.now();
    const key = `${rule.prefix}:${req.ip}`;
    const existing = buckets.get(key);
    if (!existing) evictIfNeeded(now);
    let tokens = rule.capacity;
    let lastRefillMs = now;

    if (existing) {
      const elapsedSec = (now - existing.lastRefillMs) / 1000;
      tokens = Math.min(rule.capacity, existing.tokens + elapsedSec * rule.refillPerSec);
      lastRefillMs = now;
    }

    if (tokens < 1) {
      const retrySec = Math.ceil((1 - tokens) / rule.refillPerSec);
      reply.header("retry-after", String(retrySec));
      reply.header("x-ratelimit-limit", String(rule.capacity));
      reply.header("x-ratelimit-remaining", "0");
      return reply.code(429).send({ message: "Rate limit exceeded; retry shortly" });
    }

    tokens -= 1;
    buckets.set(key, { tokens, lastRefillMs });
    reply.header("x-ratelimit-limit", String(rule.capacity));
    reply.header("x-ratelimit-remaining", String(Math.floor(tokens)));
  });
}
