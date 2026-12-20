import { encodeResp, MAX_RESP_BYTES } from "@rupeetrace/database";
import { createConnection } from "node:net";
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
  consume(key: string, rule: RateLimitRule, nowMs: number): Promise<RateLimitDecision>;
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

  async consume(key: string, rule: RateLimitRule, nowMs: number): Promise<RateLimitDecision> {
    const existing = this.buckets.get(key);
    if (!existing) this.evictIfNeeded();
    let tokens = rule.capacity;
    const lastRefillMs = nowMs;

    if (existing) {
      const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
      tokens = Math.min(rule.capacity, existing.tokens + elapsedSec * rule.refillPerSec);
    }

    if (tokens < 1) {
      // Refresh LRU position so exhausted attacker buckets cannot be evicted back to full capacity.
      if (existing) {
        this.buckets.delete(key);
        this.buckets.set(key, { tokens, lastRefillMs });
      }
      const retryAfterSec = Math.max(1, Math.ceil((1 - tokens) / rule.refillPerSec));
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    tokens -= 1;
    if (existing) this.buckets.delete(key);
    this.buckets.set(key, { tokens, lastRefillMs });
    return { allowed: true, remaining: Math.floor(tokens), retryAfterSec: 0 };
  }
}

const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local cap = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local ttl_sec = math.max(60, math.ceil(cap / rate) * 2)
local vals = redis.call('HMGET', key, 't', 'ts')
local tokens = cap
local ts = now_ms
if vals[1] and vals[2] then
  local elapsed = math.max(0, (now_ms - tonumber(vals[2])) / 1000.0)
  tokens = math.min(cap, tonumber(vals[1]) + elapsed * rate)
end
if tokens < 1.0 then
  local retry = math.max(1, math.ceil((1.0 - tokens) / rate))
  return {0, 0, retry}
end
tokens = tokens - 1.0
redis.call('HSET', key, 't', tostring(tokens), 'ts', tostring(ts))
redis.call('EXPIRE', key, ttl_sec)
return {1, math.floor(tokens), 0}
`;

function parseRespIntArray(buf: string, skipOkPrefix: boolean): [number, number, number] | "error" | null {
  let payload = buf;
  if (payload.startsWith("-")) return "error";
  if (skipOkPrefix) {
    if (!payload.startsWith("+OK\r\n")) {
      return payload.length >= 5 || !"+OK\r\n".startsWith(payload) ? "error" : null;
    }
    payload = payload.slice(5);
    if (payload.startsWith("-")) return "error";
  }
  if (!payload.startsWith("*3\r\n")) {
    return payload.length > 0 && !"*3\r\n".startsWith(payload) ? "error" : null;
  }
  if (!payload.endsWith("\r\n")) return null;
  const parts = payload.slice(4, -2).split("\r\n");
  if (parts.length < 3) return null;
  if (parts.length > 3) return "error";
  const nums: number[] = [];
  for (const part of parts) {
    if (!part.startsWith(":")) return "error";
    const numStr = part.slice(1);
    if (!/^(?:0|-?[1-9]\d*)$/.test(numStr)) return "error";
    const n = Number(numStr);
    if (!Number.isSafeInteger(n)) return "error";
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!];
}

/**
 * Zero-dependency Redis RESP2 atomic Lua token-bucket store with fail-open fallback
 * to local LRU when Redis is unavailable. Enables horizontal multi-pod rate limiting.
 */
export class RedisLuaRateLimitStore implements RateLimitStore {
  private readonly fallback = new InMemoryLruRateLimitStore();
  private readonly host: string;
  private readonly port: number;
  private readonly password: string | undefined;

  constructor(redisUrl: string) {
    const parsed = new URL(redisUrl);
    if (parsed.protocol !== "redis:" || parsed.username || !["", "/", "/0"].includes(parsed.pathname)) {
      throw new Error("Expected redis:// with the default user and database on a private network");
    }
    this.host = parsed.hostname || "127.0.0.1";
    this.port = parsed.port ? Number(parsed.port) : 6379;
    this.password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  }

  async consume(key: string, rule: RateLimitRule, nowMs: number): Promise<RateLimitDecision> {
    try {
      const res = await this.evalLua(key, rule, nowMs);
      if (res) {
        return { allowed: res[0] === 1, remaining: res[1], retryAfterSec: res[2] };
      }
    } catch {
      // Fail-open to local LRU bucket so transient Redis blips never take down login/API.
    }
    return this.fallback.consume(key, rule, nowMs);
  }

  private evalLua(key: string, rule: RateLimitRule, nowMs: number): Promise<[number, number, number] | null> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: this.port });
      socket.setTimeout(350);
      let raw = "";
      socket.on("connect", () => {
        const cmds: Buffer[] = [];
        if (this.password) cmds.push(encodeResp(["AUTH", this.password]));
        cmds.push(
          encodeResp([
            "EVAL",
            TOKEN_BUCKET_LUA,
            "1",
            `rl:${key}`,
            String(rule.capacity),
            String(rule.refillPerSec),
            String(nowMs),
          ]),
        );
        socket.write(Buffer.concat(cmds));
      });
      socket.on("data", (chunk) => {
        raw += chunk.toString("utf8");
        if (raw.length > MAX_RESP_BYTES) {
          socket.destroy();
          reject(new Error("Redis rate-limit reply exceeded maximum size"));
          return;
        }
        const parsed = parseRespIntArray(raw, Boolean(this.password));
        if (parsed === "error") {
          socket.destroy();
          reject(new Error("Redis rate-limit returned error reply"));
          return;
        }
        if (parsed) {
          socket.destroy();
          resolve(parsed);
        }
      });
      socket.once("close", () => reject(new Error("Redis connection closed before reply")));
      socket.on("timeout", () => {
        socket.destroy();
        reject(new Error("Redis rate-limit timeout"));
      });
      socket.on("error", (err) => {
        socket.destroy();
        reject(err);
      });
    });
  }
}

export function createRateLimitStore(): RateLimitStore {
  const redisUrl = process.env.REDIS_URL?.trim();
  return redisUrl ? new RedisLuaRateLimitStore(redisUrl) : new InMemoryLruRateLimitStore();
}

export function registerRateLimiter(
  app: FastifyInstance,
  rules: RateLimitRule[],
  store: RateLimitStore = createRateLimitStore(),
) {
  app.addHook("onRequest", async (req, reply) => {
    const path = (req.routeOptions.url ?? req.url).split("?")[0] ?? "";
    const rule = rules.find((r) => path === r.prefix || path.startsWith(`${r.prefix}/`));
    if (!rule) return;

    const now = Date.now();
    const key = `${rule.prefix}:${req.ip}`;
    const decision = await store.consume(key, rule, now);

    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSec));
      reply.header("x-ratelimit-limit", String(rule.capacity));
      reply.header("x-ratelimit-remaining", "0");
      return reply.code(429).send({ message: "Rate limit exceeded; retry shortly" });
    }

    reply.header("x-ratelimit-limit", String(rule.capacity));
    reply.header("x-ratelimit-remaining", String(decision.remaining));
  });
}
