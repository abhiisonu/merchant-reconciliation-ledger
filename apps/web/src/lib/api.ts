export function formatInr(paiseStr: string): string {
  const n = BigInt(paiseStr);
  const abs = n < 0n ? -n : n;
  const rupees = abs / 100n;
  const paise = (abs % 100n).toString().padStart(2, "0");
  return `${n < 0n ? "−" : ""}₹${rupees.toLocaleString("en-IN")}.${paise}`;
}

export async function apiFetch<T>(
  path: string,
  options?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal; idempotencyKey?: string },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined || options?.method === "POST") {
    headers["Content-Type"] = "application/json";
    headers["X-ReconcileX-Client"] = "local";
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
    let message = `Request failed (${res.status})`;
    try {
      const json = (await res.json()) as { message?: string };
      if (json.message) message = json.message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}
