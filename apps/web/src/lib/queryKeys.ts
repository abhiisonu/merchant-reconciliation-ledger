import type { QueryClient } from "@tanstack/react-query";

/**
 * Scopes cache invalidation to the exact query-key prefixes affected by a mutation
 * instead of triggering a full-cache refetch across unrelated views.
 */
export function invalidateKeys(qc: QueryClient, keys: readonly string[]): Promise<void[]> {
  return Promise.all(keys.map((key) => qc.invalidateQueries({ queryKey: [key] })));
}

export const reconciliationKeys = ["dashboard", "proposals", "exceptions", "credits", "credit", "audit-events"];

export const ledgerKeys = [
  ...reconciliationKeys, "trial-balance", "journals", "accounts", "integrity", "workspace",
  "invoices", "payments", "allocations", "settlements", "payment-returns", "fx",
];
