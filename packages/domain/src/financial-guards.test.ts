import { expect, it } from "vitest";
import {
  boundedSubsetSum, buildAllocationLegs, buildInvoiceLegs, buildReceiptLegs,
  buildUnallocationLegs, runDeterministicReconciliation,
  type EvidenceRecord,
} from "./index.js";

it("rejects negative amounts for directional postings", () => {
  for (const build of [buildAllocationLegs, buildInvoiceLegs, buildReceiptLegs, buildUnallocationLegs]) {
    expect(() => build(-1n)).toThrow(/positive/);
  }
});

it("does not declare uniqueness after truncating a second possible match", () => {
  const amounts = [10n, ...Array(18).fill(8n), 6n, 4n];
  expect(boundedSubsetSum(amounts.map((amount, i) => ({ amount, id: String(i) })), 10n).kind)
    .toBe("ambiguous");
});



it.each(["101", "99"])("keeps differing bank credit %s open even inside the review threshold", (bankAmount) => {
  const common = { amountPaise: "100", businessDate: "2026-12-01", feePaise: "0" };
  const rows: EvidenceRecord[] = [
    { ...common, id: "1", kind: "payment", externalId: "P", reference: "R" },
    { ...common, id: "2", kind: "payout", externalId: "S", reference: "P" },
    { ...common, id: "3", kind: "bank", externalId: "B", reference: "S", amountPaise: bankAmount },
  ];
  const result = runDeterministicReconciliation(rows, new Map([["book/1", "approved"]]), { tolerancePaise: 1n });
  expect(result.proposals).toEqual([]);
  expect(result.exceptions.map(e => e.category)).toContain("net_amount_mismatch");
});
