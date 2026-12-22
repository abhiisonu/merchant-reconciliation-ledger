import {
  CircuitOpenError,
  getOrCreatePoolBreaker,
  getTxMetricsSnapshot,
} from "@rupeetrace/database";
import Fastify from "fastify";
import type { Pool } from "pg";
import { captureOperations } from "./operations.js";
import { registerRateLimiter,PostgresRateLimitStore,type RateLimitStore } from "./rateLimit.js";

const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000] as const;

const rawTrustProxy = process.env.TRUST_PROXY?.trim();
const trustProxy: boolean | string[] | ((address: string, hop: number) => boolean) =
  !rawTrustProxy || rawTrustProxy === "false"
    ? false
    : rawTrustProxy === "true"
      ? true
      : /^\d+$/.test(rawTrustProxy)
        ? (_addr: string, hop: number) => hop < Number(rawTrustProxy)
        : rawTrustProxy.split(",").map((s) => s.trim()).filter(Boolean);

export function buildApp(
  pool: Pick<Pool, "query"> & { totalCount?: number; idleCount?: number },
  rateStore?: RateLimitStore,
) {
  const dbBreaker = getOrCreatePoolBreaker(pool, 5, 15_000);
  const app = Fastify({
    // Gateway identifiers can be 120 characters, idempotency keys up to 128.
    routerOptions: { maxParamLength: 128 },
    trustProxy,
    logger: {
      serializers: {
        req(request) {
          return { method: request.method, route: request.routeOptions?.url ?? "unmatched" };
        },
      },
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        "body.password",
        "body.currentPassword",
        "body.newPassword",
        "body.mfaCode",
        "body.code",
        "body.secret",
        "body.token",
      ],
    },
    requestIdHeader: "x-request-id",
    bodyLimit: process.env.PUBLIC_DEMO_MODE === "true" ? 200_000 : 2_500_000,
  });

  captureOperations(app);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CircuitOpenError) {
      return reply.code(503).send({ message: err.message });
    }
    const status = (err as { statusCode?: number })?.statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(status).send({ message: (err as Error).message });
    }
    reply.log.error({ err }, "Unhandled request error");
    return reply.code(500).send({ message: "Internal server error" });
  });

  registerRateLimiter(app, [
    { prefix: "/api/v1/demo/session", capacity: 10, refillPerSec: 0.05 },
    { prefix: "/api/v1/webhooks/gateway", capacity: 120, refillPerSec: 10 },
    { prefix: "/api/v1/webhooks/razorpay", capacity: 120, refillPerSec: 10 },
    { prefix: "/api/v1/razorpay", capacity: 30, refillPerSec: 1 },
    { prefix: "/api/v1/invitations/redeem", capacity: 20, refillPerSec: 0.5 },
    { prefix: "/api/v1/account-recovery/redeem", capacity: 20, refillPerSec: 0.5 },
    { prefix: "/api/v1/account-recovery", capacity: 20, refillPerSec: 0.5 },
    { prefix: "/api/v1/identity/mfa", capacity: 12, refillPerSec: 0.25 },
    { prefix: "/api/v1/identity/password", capacity: 8, refillPerSec: 0.25 },
    { prefix: "/api/v1/identity/ownership", capacity: 8, refillPerSec: 0.25 },
    { prefix: "/api/v1/identity/account", capacity: 8, refillPerSec: 0.25 },
    { prefix: "/api/v1/login", capacity: 30, refillPerSec: 0.5 },
    { prefix: "/api/v1/imports", capacity: 30, refillPerSec: 2 },
    { prefix: "/api/v1/reconciliation/run", capacity: 30, refillPerSec: 2 },
    { prefix: "/api/v1/reconciliation/run-async", capacity: 30, refillPerSec: 2 },
    ...(process.env.PUBLIC_DEMO_MODE === "true" ? [{prefix:"/api/v1",capacity:150,refillPerSec:5}] : []),
  ],rateStore??(process.env.RATE_LIMIT_STORE==="postgres"?new PostgresRateLimitStore(pool):undefined));

  let requestsTotal = 0;
  let errorsTotal = 0;
  let durationSumMs = 0;
  let durationCount = 0;
  const bucketCounts = Array.from({length: LATENCY_BUCKETS_MS.length + 1}, () => 0);
  const startTimes = new WeakMap<object, bigint>();

  app.addHook("onRequest", async (req) => {
    requestsTotal++;
    startTimes.set(req, process.hrtime.bigint());
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const startNs = startTimes.get(req);
    if (startNs !== undefined) {
      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      durationSumMs += elapsedMs;
      durationCount += 1;
      for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
        if (elapsedMs <= LATENCY_BUCKETS_MS[i]!) bucketCounts[i]! += 1;
      }
      bucketCounts[LATENCY_BUCKETS_MS.length]! += 1;
    }

    if (reply.statusCode >= 500) errorsTotal++;
    const safeReqId = /^[A-Za-z0-9._-]{1,64}$/.test(String(req.id)) ? String(req.id) : "invalid";
    reply.header("x-request-id", safeReqId);
    const traceparent = req.headers.traceparent;
    if (
      typeof traceparent === "string" &&
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(traceparent)
    ) {
      reply.header("traceparent", traceparent);
    }
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "strict-origin-when-cross-origin");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    reply.header("cross-origin-opener-policy", "same-origin");
    reply.header("cross-origin-resource-policy", "same-origin");
    if (
      req.url.startsWith("/api/") ||
      req.url.startsWith("/health/") ||
      req.url.startsWith("/metrics") ||
      req.url.startsWith("/?")
    ) {
      reply.header("x-robots-tag", "noindex, nofollow");
    }
    reply.header(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    return payload;
  });

  app.get("/health/live", async () => ({ status: "live" as const }));

  app.get("/health/ready", async (_req, reply) => {
    try {
      await dbBreaker.execute(() => pool.query("SELECT 1"));
      return { status: "ready" as const, circuit: dbBreaker.getState() };
    } catch (err) {
      reply.code(503);
      return {
        status: "unavailable" as const,
        circuit: err instanceof CircuitOpenError ? "OPEN" : dbBreaker.getState(),
      };
    }
  });

  app.get("/metrics", async (_req, reply) => {
    if (process.env.PUBLIC_DEMO_MODE === "true") return reply.code(404).send();
    reply.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    const circuitNumeric =
      dbBreaker.getState() === "CLOSED" ? 0 : dbBreaker.getState() === "HALF_OPEN" ? 1 : 2;
    const txSnap = getTxMetricsSnapshot();
    const lines = [
      "# HELP rupeetrace_http_requests_total Total HTTP requests handled",
      "# TYPE rupeetrace_http_requests_total counter",
      `rupeetrace_http_requests_total ${requestsTotal}`,
      "# HELP rupeetrace_http_errors_total Total HTTP 5xx responses",
      "# TYPE rupeetrace_http_errors_total counter",
      `rupeetrace_http_errors_total ${errorsTotal}`,
      "# HELP rupeetrace_http_request_duration_ms HTTP request latency distribution",
      "# TYPE rupeetrace_http_request_duration_ms histogram",
      ...LATENCY_BUCKETS_MS.map(
        (bound, idx) =>
          `rupeetrace_http_request_duration_ms_bucket{le="${bound}"} ${bucketCounts[idx]}`,
      ),
      `rupeetrace_http_request_duration_ms_bucket{le="+Inf"} ${bucketCounts[LATENCY_BUCKETS_MS.length]}`,
      `rupeetrace_http_request_duration_ms_sum ${durationSumMs.toFixed(3)}`,
      `rupeetrace_http_request_duration_ms_count ${durationCount}`,
      "# HELP rupeetrace_pg_pool_total PostgreSQL pool total connections",
      "# TYPE rupeetrace_pg_pool_total gauge",
      `rupeetrace_pg_pool_total ${pool.totalCount ?? 0}`,
      "# HELP rupeetrace_pg_pool_idle PostgreSQL pool idle connections",
      "# TYPE rupeetrace_pg_pool_idle gauge",
      `rupeetrace_pg_pool_idle ${pool.idleCount ?? 0}`,
      "# HELP rupeetrace_db_circuit_state Circuit breaker state (0=CLOSED, 1=HALF_OPEN, 2=OPEN)",
      "# TYPE rupeetrace_db_circuit_state gauge",
      `rupeetrace_db_circuit_state ${circuitNumeric}`,
      "# HELP rupeetrace_db_tx_retries_total Database transaction retries by SQLSTATE",
      "# TYPE rupeetrace_db_tx_retries_total counter",
      `rupeetrace_db_tx_retries_total{code="40P01"} ${txSnap.txRetriesTotal["40P01"] ?? 0}`,
      `rupeetrace_db_tx_retries_total{code="40001"} ${txSnap.txRetriesTotal["40001"] ?? 0}`,
      "# HELP rupeetrace_db_tx_failures_total Database transaction terminal failures",
      "# TYPE rupeetrace_db_tx_failures_total counter",
      `rupeetrace_db_tx_failures_total ${txSnap.txFailuresTotal}`,
    ];
    return lines.join("\n") + "\n";
  });

  return app;
}
