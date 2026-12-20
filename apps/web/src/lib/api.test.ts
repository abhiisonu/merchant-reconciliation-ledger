import { MutationObserver, QueryClient, onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, formatInr, guardedWriteHeaders, makeIdempotencyKey, mutationDefaults, setWriteIdentity } from "./api.js";

describe("formatInr", () => {
  it("formats positive, zero, and negative paise in Indian locale", () => {
    expect(formatInr("0")).toBe("₹0.00");
    expect(formatInr("1000000")).toBe("₹10,000.00");
    expect(formatInr("-2000")).toBe("−₹20.00");
  });
});

describe("apiFetch", () => {
  const user = { tenant: "demo", login: "owner", role: "admin" };
  afterEach(() => {
    setWriteIdentity(null);
    vi.unstubAllGlobals();
  });

  it("fails immediately offline and never replays a write under a different user", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: false });
    setWriteIdentity(user);
    const client = new QueryClient({ defaultOptions: { mutations: mutationDefaults } });
    const previous = onlineManager.isOnline();
    client.mount();
    try {
      onlineManager.setOnline(false);
      const mutation = new MutationObserver(client, {
        mutationFn: () => apiFetch("reconciliation/run", { method: "POST" }),
      });
      const attempt = mutation.mutate(undefined);
      expect(mutation.getCurrentResult().isPaused).toBe(false);
      await expect(attempt).rejects.toMatchObject({ status: 0 });
      expect(() => guardedWriteHeaders("documents/archive")).toThrow(/offline/);
      await expect(apiFetch("login", { body: {} })).rejects.toMatchObject({ status: 0 });
      setWriteIdentity({ ...user, tenant: "other" });
      vi.stubGlobal("navigator", { onLine: true });
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      client.unmount();
      client.clear();
      onlineManager.setOnline(previous);
    }
  });

  it("blocks signed-out workspace writes while allowing login and recovery", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiFetch("imports", { body: {} })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
    for (const path of ["login", "account-recovery/redeem", "invitations/redeem"]) {
      await apiFetch(path, { body: {} });
      expect(fetchMock.mock.lastCall?.[1].headers).not.toHaveProperty("X-RupeeTrace-Session");
    }
  });

  it("requests a session check on a rejected write without retrying it", async () => {
    setWriteIdentity(user);
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiFetch("imports", { body: {} })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(apiFetch("me")).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "workspace:check-session" }));
  });

  it("sends valid JSON '{}' and CSRF header on bodyless POST requests", async () => {
    setWriteIdentity(user);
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
            "X-RupeeTrace-Session": encodeURIComponent(JSON.stringify(["demo", "owner", "admin"])),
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
