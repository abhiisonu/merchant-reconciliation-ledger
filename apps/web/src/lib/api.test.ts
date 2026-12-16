import { describe, expect, it, vi } from "vitest";
import { apiFetch, formatInr } from "./api.js";

describe("formatInr", () => {
  it("formats positive, zero, and negative paise in Indian locale", () => {
    expect(formatInr("0")).toBe("₹0.00");
    expect(formatInr("1000000")).toBe("₹10,000.00");
    expect(formatInr("-2000")).toBe("−₹20.00");
  });
});

describe("apiFetch", () => {
  it("sends valid JSON '{}' and CSRF header on bodyless POST requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await apiFetch("reconciliation/run", { method: "POST" });
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/reconciliation/run",
        expect.objectContaining({
          method: "POST",
          body: "{}",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            "X-ReconcileX-Client": "local",
          }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
