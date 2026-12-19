import { describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, formatInr, makeIdempotencyKey } from "./api.js";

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
            "X-RupeeTrace-Client": "local",
          }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves mfaRequired and status on ApiError", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ message: "Verification code required", mfaRequired: true }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(apiFetch("login", { body: { login: "a", password: "b" } })).rejects.toMatchObject({
        name: "ApiError",
        status: 401,
        mfaRequired: true,
        message: "Verification code required",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("makeIdempotencyKey", () => {
  it("produces deterministic ASCII keys <= 64 chars even for long Unicode inputs", () => {
    const many = Array.from({ length: 50 }, (_, i) => `550e8400-e29b-41d4-a716-446655440000:book/${i}`);
    const k1 = makeIdempotencyKey("approve-exact", ...many);
    const k2 = makeIdempotencyKey("approve-exact", ...many);
    const k3 = makeIdempotencyKey("adj", "2026-12-19", "Bank", "Revenue", "10000", "₹500.00 चालान समायोजन " + "x".repeat(200));
    expect(k1).toBe(k2);
    expect(k1.length).toBeLessThanOrEqual(64);
    expect(k3.length).toBeLessThanOrEqual(64);
    expect(/^[\x20-\x7E]+$/.test(k3)).toBe(true);
    expect(ApiError).toBeDefined();
  });
});
