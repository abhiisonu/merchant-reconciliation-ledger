export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitOpenError extends Error {
  constructor(message = "Database circuit breaker is OPEN; rejecting request fast") {
    super(message);
    this.name = "CircuitOpenError";
  }
}

/**
 * 3-state (CLOSED -> OPEN -> HALF_OPEN) Circuit Breaker for fault isolation
 * and fast-fail backpressure during PostgreSQL unavailability or saturation.
 */
export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private failureCount = 0;
  private openedAtMs = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly resetTimeoutMs = 15_000,
  ) {}

  getState(): CircuitState {
    if (this.state === "OPEN" && Date.now() - this.openedAtMs >= this.resetTimeoutMs) {
      this.state = "HALF_OPEN";
    }
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.getState();
    if (current === "OPEN") {
      throw new CircuitOpenError();
    }
    try {
      const res = await fn();
      this.onSuccess();
      return res;
    } catch (err) {
      this.onFailure(err);
      throw err;
    }
  }

  private onSuccess(): void {
    this.failureCount = 0;
    this.state = "CLOSED";
  }

  private onFailure(err: unknown): void {
    // Only trip breaker on infrastructure/connectivity failures, not business 4xx conflicts
    const code = typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;
    const isInfra =
      code === "ECONNREFUSED" ||
      code === "ETIMEDOUT" ||
      code === "57P01" ||
      code === "57P03" ||
      code === "53300" ||
      (err instanceof Error && /Connection terminated|connection timeout/i.test(err.message));

    if (!isInfra) return;

    this.failureCount++;
    if (this.state === "HALF_OPEN" || this.failureCount >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAtMs = Date.now();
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
    breaker = new CircuitBreaker(failureThreshold, resetTimeoutMs);
    poolBreakers.set(pool, breaker);
  }
  return breaker;
}
