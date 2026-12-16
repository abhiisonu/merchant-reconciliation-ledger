import { describe, expect, it } from "vitest";
import { CircuitBreaker, CircuitOpenError } from "./circuitBreaker.js";

describe("CircuitBreaker", () => {
  it("transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and ignores non-infra errors", async () => {
    const breaker = new CircuitBreaker(3, 40);
    expect(breaker.getState()).toBe("CLOSED");

    // Non-infra business errors must not trip the circuit breaker
    for (let i = 0; i < 5; i++) {
      await expect(
        breaker.execute(async () => {
          const err = new Error("duplicate key value violates unique constraint") as Error & {
            code?: string;
          };
          err.code = "23505";
          throw err;
        }),
      ).rejects.toThrow("duplicate key");
    }
    expect(breaker.getState()).toBe("CLOSED");

    // Consecutive infrastructure outages trip CLOSED -> OPEN
    for (let i = 0; i < 3; i++) {
      await expect(
        breaker.execute(async () => {
          const err = new Error("connect ECONNREFUSED") as Error & { code?: string };
          err.code = "ECONNREFUSED";
          throw err;
        }),
      ).rejects.toThrow("ECONNREFUSED");
    }
    expect(breaker.getState()).toBe("OPEN");

    // Requests fail fast with CircuitOpenError without invoking dependency
    let calledWhileOpen = false;
    await expect(
      breaker.execute(async () => {
        calledWhileOpen = true;
        return "unreachable";
      }),
    ).rejects.toBeInstanceOf(CircuitOpenError);
    expect(calledWhileOpen).toBe(false);

    // After reset timeout expires, state transitions to HALF_OPEN; failed probe re-opens
    await new Promise((r) => setTimeout(r, 55));
    expect(breaker.getState()).toBe("HALF_OPEN");
    await expect(
      breaker.execute(async () => {
        const err = new Error("too many connections") as Error & { code?: string };
        err.code = "53300";
        throw err;
      }),
    ).rejects.toThrow("too many connections");
    expect(breaker.getState()).toBe("OPEN");

    // Successful probe after reset window restores CLOSED
    await new Promise((r) => setTimeout(r, 55));
    expect(breaker.getState()).toBe("HALF_OPEN");
    const ok = await breaker.execute(async () => "recovered");
    expect(ok).toBe("recovered");
    expect(breaker.getState()).toBe("CLOSED");
  });
});
