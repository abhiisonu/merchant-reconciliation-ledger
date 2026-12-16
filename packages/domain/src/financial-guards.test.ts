import { expect, it } from "vitest";
import {
  boundedSubsetSum, buildAllocationLegs, buildInvoiceLegs, buildReceiptLegs,
  buildUnallocationLegs, runDeterministicReconciliation, solveBipartiteAllocationFlow,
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

it("recognizes alternatives through unused supply and unused invoice balances", () => {
  const pay = { id: "p", unallocatedPaise: 5n, compatibleInvoiceIds: ["a", "b"] };
  const inv = { id: "a", remainingPaise: 5n };
  expect(solveBipartiteAllocationFlow([pay], [inv, { ...inv, id: "b" }]).kind).toBe("ambiguous");
  expect(solveBipartiteAllocationFlow([pay, { ...pay, id: "q" }], [inv]).kind).toBe("ambiguous");
  expect(solveBipartiteAllocationFlow([{ ...pay, unallocatedPaise: 11n }], [inv, { ...inv, id: "b" }]).kind)
    .toBe("unique");
});

it("rejects a bank credit above gross even inside tolerance", () => {
  const common = { amountPaise: "100", businessDate: "2026-12-01", feePaise: "0" };
  const rows: EvidenceRecord[] = [
    { ...common, id: "1", kind: "payment", externalId: "P", reference: "R" },
    { ...common, id: "2", kind: "payout", externalId: "S", reference: "P" },
    { ...common, id: "3", kind: "bank", externalId: "B", reference: "S", amountPaise: "101" },
  ];
  const result = runDeterministicReconciliation(rows, new Map([["book/1", "approved"]]), { tolerancePaise: 1n });
  expect(result.proposals).toEqual([]);
  expect(result.exceptions.map(e => e.category)).toContain("net_amount_mismatch");
});
