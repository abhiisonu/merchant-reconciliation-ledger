export function formatInr(paiseStr: string): string {
  const n = BigInt(paiseStr);
  const abs = n < 0n ? -n : n;
  const rupees = abs / 100n;
  const paise = (abs % 100n).toString().padStart(2, "0");
  return `${n < 0n ? "−" : ""}₹${rupees.toLocaleString("en-IN")}.${paise}`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly mfaRequired?: boolean;

  constructor(message: string, status: number, mfaRequired?: boolean) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.mfaRequired = mfaRequired;
  }
}

/**
 * Produces a deterministic, ASCII-only Idempotency-Key <= 64 chars
 * safe for HTTP headers regardless of payload length or Unicode input.
 */
export function makeIdempotencyKey(prefix: string, ...parts: string[]): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "req";
  const input = parts.join("\u0000");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${safePrefix}-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export async function apiFetch<T>(
  path: string,
  options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal; idempotencyKey?: string },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined || options?.method === "POST") {
    headers["Content-Type"] = "application/json";
    headers["X-RupeeTrace-Client"] = "local";
  }
  if (options?.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  const method = options?.method ?? (options?.body !== undefined ? "POST" : "GET");
  const res = await fetch(`/api/v1/${path}`, {
    method,
    headers,
    body:
      options?.body !== undefined
        ? JSON.stringify(options.body)
        : method === "POST"
          ? "{}"
          : undefined,
    signal: options?.signal,
  });
  if (!res.ok) {
    // Password confirmation also returns 401. Let the shell check the session separately.
    if (res.status === 401 && path !== "me" && typeof window !== "undefined") {
      window.dispatchEvent(new Event("workspace:check-session"));
    }
    let message = `Request failed (${res.status})`;
    let mfaRequired: boolean | undefined;
    try {
      const json = (await res.json()) as { message?: string; mfaRequired?: boolean };
      if (json.message) message = json.message;
      if (typeof json.mfaRequired === "boolean") mfaRequired = json.mfaRequired;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status, mfaRequired);
  }
  return res.json() as Promise<T>;
}
