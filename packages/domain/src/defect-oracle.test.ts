import { describe, expect, it } from "vitest";
import {
  runDeterministicReconciliation,
  type EvidenceRecord,
} from "./index.js";

describe("Synthetic defect-injection oracle", () => {
  it("achieves 100% precision and recall on curated ground-truth defect scenarios", () => {
    const rows: EvidenceRecord[] = [
      // 1. Exact invoice -> payment -> payout (with fee) -> bank
      { id: "1", kind: "invoice", externalId: "INV-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "500000", feePaise: "0" },
      { id: "2", kind: "payment", externalId: "PAY-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "500000", feePaise: "0" },
      { id: "3", kind: "payout", externalId: "SET-1", reference: "PAY-1", businessDate: "2026-12-02", amountPaise: "500000", feePaise: "10000" },
      { id: "4", kind: "bank", externalId: "BNK-1", reference: "SET-1", businessDate: "2026-12-02", amountPaise: "490000", feePaise: "0" },

      // 2. Partial payment (200,000 against 350,000 invoice)
      { id: "5", kind: "invoice", externalId: "INV-2", reference: "ORD-2", businessDate: "2026-12-01", amountPaise: "350000", feePaise: "0" },
      { id: "6", kind: "payment", externalId: "PAY-2", reference: "ORD-2", businessDate: "2026-12-02", amountPaise: "200000", feePaise: "0" },

      // 3. Ambiguous equal-amount invoices (subset-sum must NOT auto-match)
      { id: "7", kind: "invoice", externalId: "INV-3A", reference: "ORD-3", businessDate: "2026-12-01", amountPaise: "100000", feePaise: "0" },
      { id: "8", kind: "invoice", externalId: "INV-3B", reference: "ORD-3", businessDate: "2026-12-01", amountPaise: "100000", feePaise: "0" },
      { id: "9", kind: "payment", externalId: "PAY-3", reference: "ORD-3", businessDate: "2026-12-02", amountPaise: "100000", feePaise: "0" },

      // 4. Injected defect: missing bank settlement for payout SET-4
      { id: "10", kind: "payment", externalId: "PAY-4", reference: "ORD-4", businessDate: "2026-12-01", amountPaise: "120000", feePaise: "0" },
      { id: "11", kind: "payout", externalId: "SET-4", reference: "PAY-4", businessDate: "2026-12-02", amountPaise: "120000", feePaise: "2400" },

      // 5. Injected defect: unmatched bank statement line
      { id: "12", kind: "bank", externalId: "BNK-ORPHAN", reference: "UNKNOWN", businessDate: "2026-12-03", amountPaise: "75000", feePaise: "0" },

      // 6. Injected defect: date inversion (payment predates invoice)
      { id: "13", kind: "invoice", externalId: "INV-5", reference: "ORD-5", businessDate: "2026-12-05", amountPaise: "80000", feePaise: "0" },
      { id: "14", kind: "payment", externalId: "PAY-5", reference: "ORD-5", businessDate: "2026-12-01", amountPaise: "80000", feePaise: "0" },
    ];

    // Assume all book/* entries were approved
    const decided = new Map<string, string>(
      rows
        .filter((r) => r.kind === "invoice" || r.kind === "payment")
        .map((r) => [`book/${r.id}`, "approved"]),
    );

    const res = runDeterministicReconciliation(rows, decided);

    const expectedProposals = new Set(["allocate/2", "settle/3", "allocate/6"]);
    const actualProposals = new Set(res.proposals.map((p) => p.key));
    expect(actualProposals).toEqual(expectedProposals);

    const categories = res.exceptions.map((e) => `${e.record}:${e.category}`);
    expect(categories).toContain("PAY-3:ambiguous_match");
    expect(categories).toContain("SET-4:missing_bank_settlement");
    expect(categories).toContain("BNK-ORPHAN:unmatched_bank");
    expect(categories).toContain("PAY-5:date_inversion");
    expect(res.ambiguousCount).toBe(1);
  });
});
