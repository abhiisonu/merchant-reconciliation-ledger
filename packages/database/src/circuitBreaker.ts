import { createConnection } from "node:net";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitOpenError extends Error {
  constructor(message = "Database circuit breaker is OPEN; rejecting request fast") {
    super(message);
    this.name = "CircuitOpenError";
  }
}

export interface CircuitBreakerCoordinator {
  isRemoteOpen(): Promise<boolean>;
  notifyOpen(ttlMs: number): Promise<void>;
  notifyClosed(): Promise<void>;
}

export function encodeResp(args: string[]): Buffer {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const byteLen = Buffer.byteLength(arg, "utf8");
    parts.push(`$${byteLen}\r\n${arg}\r\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

export const MAX_RESP_BYTES = 16_384;

export function countCompleteRespFrames(buf: Buffer): number {
  let pos = 0;
  let frames = 0;
  while (pos < buf.length) {
    const crlf = buf.indexOf("\r\n", pos);
    if (crlf === -1) return -1;
    const prefix = buf[pos];
    if (prefix === 43 || prefix === 45 || prefix === 58) {
      // '+', '-', ':'
      pos = crlf + 2;
      frames++;
      continue;
    }
    if (prefix === 36) {
      // '$'
      const lenStr = buf.subarray(pos + 1, crlf).toString("ascii");
      if (!/^(?:-1|0|[1-9]\d*)$/.test(lenStr)) return -2;
      const len = Number(lenStr);
      if (!Number.isSafeInteger(len) || len < -1) return -2;
      if (len === -1) {
        pos = crlf + 2;
        frames++;
        continue;
      }
      const end = crlf + 2 + len + 2;
      if (buf.length < end) return -1;
      if (buf[end - 2] !== 13 || buf[end - 1] !== 10) return -2;
      pos = end;
      frames++;
      continue;
    }
    return -2;
  }
  return frames;
}

/**
 * Zero-dependency Redis RESP2 coordinator so multiple API pods share
 * PostgreSQL OPEN/CLOSED circuit state, failing open if Redis is unreachable.
 */
export class RedisCircuitCoordinator implements CircuitBreakerCoordinator {
  private readonly host: string;
  private readonly port: number;
  private readonly password: string | undefined;
  private remoteOpen = false;
  private checkedAt = 0;
  private refresh: Promise<boolean> | undefined;

  constructor(
    redisUrl: string,
    private readonly key = "cb:pg:open",
  ) {
    const parsed = new URL(redisUrl);
    if (parsed.protocol !== "redis:" || parsed.username || !["", "/", "/0"].includes(parsed.pathname)) {
      throw new Error("Expected redis:// with the default user and database on a private network");
    }
    this.host = parsed.hostname || "127.0.0.1";
    this.port = parsed.port ? Number(parsed.port) : 6379;
    this.password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  }

  private exec(args: string[]): Promise<string> {
    const expectedFrames = this.password ? 2 : 1;
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: this.port });
      socket.setTimeout(250);
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      socket.on("connect", () => {
        const cmds: Buffer[] = [];
        if (this.password) cmds.push(encodeResp(["AUTH", this.password]));
        cmds.push(encodeResp(args));
        socket.write(Buffer.concat(cmds));
      });
      socket.on("data", (chunk) => {
        const part = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        totalBytes += part.length;
        if (totalBytes > MAX_RESP_BYTES) {
          socket.destroy();
          reject(new Error("Redis response exceeded maximum size"));
          return;
        }
        chunks.push(part);
        const buf = Buffer.concat(chunks);
        const frames = countCompleteRespFrames(buf);
        if (frames === -2) {
          socket.destroy();
          reject(new Error("Malformed Redis RESP2 frame"));
          return;
        }
        if (frames >= expectedFrames) {
          socket.destroy();
          resolve(buf.toString("utf8"));
        }
      });
      socket.once("close", () => reject(new Error("Redis connection closed before reply")));
      socket.on("timeout", () => {
        socket.destroy();
        reject(new Error("Redis circuit coordinator timeout"));
      });
      socket.on("error", (err) => {
        socket.destroy();
        reject(err);
      });
    });
  }

  async isRemoteOpen(): Promise<boolean> {
    if (Date.now() - this.checkedAt < 1000) return this.remoteOpen;
    if (this.refresh) return this.refresh;
    this.refresh = this.refreshRemote().finally(() => { this.refresh = undefined; this.checkedAt = Date.now(); });
    return this.refresh;
  }

  private async refreshRemote(): Promise<boolean> {
    try {
      const reply = await this.exec(["GET", this.key]);
      const payload = this.password ? reply.slice(reply.indexOf("\r\n") + 2) : reply;
      this.remoteOpen = (!this.password || reply.startsWith("+OK\r\n")) && payload === "$1\r\n1\r\n";
    } catch {
      this.remoteOpen = false;
    }
    return this.remoteOpen;
  }

  async notifyOpen(ttlMs: number): Promise<void> {
    try {
      await this.exec(["SET", this.key, "1", "PX", String(Math.max(1000, ttlMs))]);
    } catch {
      // Fail-open when Redis is unavailable
    }
  }

  async notifyClosed(): Promise<void> {
    try {
      await this.exec(["DEL", this.key]);
    } catch {
      // Fail-open when Redis is unavailable
    }
  }
}

/**
 * 3-state (CLOSED -> OPEN -> HALF_OPEN) Circuit Breaker for fault isolation
 * and fast-fail backpressure during PostgreSQL unavailability or saturation.
 * Supports optional cross-pod coordination via CircuitBreakerCoordinator.
 */
export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private failureCount = 0;
  private openedAtMs = 0;
  private halfOpenInFlight = false;
  private generation = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly resetTimeoutMs = 15_000,
    private readonly coordinator?: CircuitBreakerCoordinator,
  ) {}

  getState(): CircuitState {
    if (this.state === "OPEN" && Date.now() - this.openedAtMs >= this.resetTimeoutMs) {
      this.state = "HALF_OPEN";
    }
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.getState();
    const generation = this.generation;
    if (current === "OPEN") {
      throw new CircuitOpenError();
    }
    let acquiredHalfOpenProbe = false;
    if (current === "HALF_OPEN") {
      if (this.halfOpenInFlight) {
        throw new CircuitOpenError();
      }
      this.halfOpenInFlight = true;
      acquiredHalfOpenProbe = true;
    }
    if (current === "CLOSED" && this.coordinator && (await this.coordinator.isRemoteOpen())) {
      if (this.state === "CLOSED" && generation === this.generation) this.open(false);
      throw new CircuitOpenError();
    }
    // A slow coordination request may complete after another operation opened the circuit.
    if (generation !== this.generation) throw new CircuitOpenError();
    try {
      const res = await fn();
      if (generation === this.generation) this.onSuccess();
      return res;
    } catch (err) {
      if (generation === this.generation) this.onFailure(err);
      throw err;
    } finally {
      if (acquiredHalfOpenProbe) {
        this.halfOpenInFlight = false;
      }
    }
  }

  private open(notify: boolean): void {
    this.state = "OPEN";
    this.openedAtMs = Date.now();
    this.generation++;
    if (notify && this.coordinator) void this.coordinator.notifyOpen(this.resetTimeoutMs);
  }

  private onSuccess(): void {
    const wasNonClosed = this.state !== "CLOSED";
    this.failureCount = 0;
    this.state = "CLOSED";
    if (wasNonClosed && this.coordinator) {
      void this.coordinator.notifyClosed();
    }
  }

  private onFailure(err: unknown): void {
    // Only trip breaker on infrastructure/connectivity failures, not business 4xx conflicts
    const code = typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;
    const isInfra =
      code === "ECONNREFUSED" ||
      code === "ECONNRESET" ||
      code === "EPIPE" ||
      code === "ENOTFOUND" ||
      code === "EAI_AGAIN" ||
      code === "ETIMEDOUT" ||
      code === "08001" ||
      code === "08003" ||
      code === "08004" ||
      code === "08006" ||
      code === "57P01" ||
      code === "57P02" ||
      code === "57P03" ||
      code === "53300" ||
      (err instanceof Error && /Connection terminated|connection timeout|timeout expired/i.test(err.message));

    if (!isInfra) {
      // A business-level failure during a trial indicates the database is reachable.
      if (this.state === "HALF_OPEN") this.onSuccess();
      return;
    }

    this.failureCount++;
    if (this.state === "HALF_OPEN" || this.failureCount >= this.failureThreshold) {
      this.open(true);
    }
  }
}

const poolBreakers = new WeakMap<object, CircuitBreaker>();

export function getOrCreatePoolBreaker(
  pool: object,
  failureThreshold = 5,
  resetTimeoutMs = 15_000,
): CircuitBreaker {
  let breaker = poolBreakers.get(pool);
  if (!breaker) {
    const redisUrl = process.env.REDIS_URL?.trim();
    const coordinator = redisUrl ? new RedisCircuitCoordinator(redisUrl) : undefined;
    breaker = new CircuitBreaker(failureThreshold, resetTimeoutMs, coordinator);
    poolBreakers.set(pool, breaker);
  }
  return breaker;
}
