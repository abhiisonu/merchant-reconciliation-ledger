import { describe, expect, it } from "vitest";
import { CircuitBreaker, CircuitOpenError, countCompleteRespFrames } from "./circuitBreaker.js";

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

  it("coordinates OPEN/CLOSED state across instances via CircuitBreakerCoordinator", async () => {
    let remoteOpen = false;
    const coordinator = {
      isRemoteOpen: async () => remoteOpen,
      notifyOpen: async () => {
        remoteOpen = true;
      },
      notifyClosed: async () => {
        remoteOpen = false;
      },
    };
    const podA = new CircuitBreaker(2, 100, coordinator);
    const podB = new CircuitBreaker(2, 100, coordinator);

    for (let i = 0; i < 2; i++) {
      await expect(
        podA.execute(async () => {
          const err = new Error("connect ECONNREFUSED") as Error & { code?: string };
          err.code = "ECONNREFUSED";
          throw err;
        }),
      ).rejects.toThrow("ECONNREFUSED");
    }
    expect(podA.getState()).toBe("OPEN");
    await expect(podB.execute(async () => "blocked")).rejects.toBeInstanceOf(CircuitOpenError);
    expect(podB.getState()).toBe("OPEN");
  });

  it("permits only one concurrent probe in HALF_OPEN state", async () => {
    const breaker = new CircuitBreaker(1, 30);
    await expect(
      breaker.execute(async () => {
        const err = new Error("connection reset") as Error & { code?: string };
        err.code = "ECONNRESET";
        throw err;
      }),
    ).rejects.toThrow("connection reset");
    expect(breaker.getState()).toBe("OPEN");

    await new Promise((r) => setTimeout(r, 40));
    expect(breaker.getState()).toBe("HALF_OPEN");

    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((r) => {
      releaseProbe = r;
    });
    const probe = breaker.execute(async () => {
      await probeGate;
      return "ok";
    });

    await expect(breaker.execute(async () => "stampede")).rejects.toBeInstanceOf(CircuitOpenError);
    releaseProbe();
    expect(await probe).toBe("ok");
    expect(breaker.getState()).toBe("CLOSED");
  });
  it("does not let an older successful operation close a circuit opened by a later failure", async () => {
    const breaker = new CircuitBreaker(1, 60_000);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const older = breaker.execute(async () => { await gate; return "ok"; });
    await expect(breaker.execute(async () => {
      throw Object.assign(new Error("connection refused"), {code:"ECONNREFUSED"});
    })).rejects.toThrow("connection refused");
    finish();
    await expect(older).resolves.toBe("ok");
    expect(breaker.getState()).toBe("OPEN");
  });

  it("rejects malformed negative and non-integer RESP2 bulk lengths without looping", () => {
    expect(countCompleteRespFrames(Buffer.from("$-4\r\n"))).toBe(-2);
    expect(countCompleteRespFrames(Buffer.from("$-5\r\n"))).toBe(-2);
    expect(countCompleteRespFrames(Buffer.from("$-0\r\n"))).toBe(-2);
    expect(countCompleteRespFrames(Buffer.from("$1.5\r\nabc\r\n"))).toBe(-2);
    expect(countCompleteRespFrames(Buffer.from("$3\r\nabcXX"))).toBe(-2);
    expect(countCompleteRespFrames(Buffer.from("$-1\r\n"))).toBe(1);
    expect(countCompleteRespFrames(Buffer.from("+OK\r\n$1\r\n1\r\n"))).toBe(2);
  });
});
