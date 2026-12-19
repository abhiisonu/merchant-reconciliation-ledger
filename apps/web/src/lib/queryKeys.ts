import type { QueryClient } from "@tanstack/react-query";

/**
 * Scopes cache invalidation to the exact query-key prefixes affected by a mutation
 * instead of triggering a full-cache refetch across unrelated views.
 */
export function invalidateKeys(qc: QueryClient, keys: readonly string[]): Promise<void[]> {
  return Promise.all(keys.map((key) => qc.invalidateQueries({ queryKey: [key] })));
}
