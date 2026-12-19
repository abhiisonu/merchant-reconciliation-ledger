import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

describe("health", () => {
  it("reports process status and real readiness", async () => {
    const app = buildApp({ query: async () => ({ rows: [] }) } as never);
    expect((await app.inject("/health/live")).statusCode).toBe(200);
    expect((await app.inject("/health/live")).headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect((await app.inject("/health/ready")).statusCode).toBe(200);
    await app.close();
    const failed = buildApp({
      query: async () => {
        const err = new Error("connect ECONNREFUSED") as Error & { code?: string };
        err.code = "ECONNREFUSED";
        throw err;
      },
    } as never);
    for (let i = 0; i < 5; i++) {
      expect((await failed.inject("/health/ready")).statusCode).toBe(503);
    }
    const openRes = await failed.inject("/health/ready");
    expect(openRes.statusCode).toBe(503);
    expect(openRes.json()).toEqual({ status: "unavailable", circuit: "OPEN" });
    const metricsRes = await failed.inject("/metrics");
    expect(metricsRes.body).toContain("rupeetrace_db_circuit_state 2");
    await failed.close();
  });
});
