import { describe, expect, it } from "vitest";
import {
  INVOICE_TRANSITIONS,
  JOB_TRANSITIONS,
  PROPOSAL_TRANSITIONS,
  assertTransition,
  runDeterministicReconciliation,
  solveBipartiteAllocationFlow,
  type EvidenceRecord,
} from "./index.js";

describe("Edmonds-Karp Bipartite Max-Flow Allocation Solver", () => {
  it("computes unique maximum flow across multi-payment multi-invoice DAG", () => {
    const res = solveBipartiteAllocationFlow(
      [
        { id: "P1", unallocatedPaise: 10000n, compatibleInvoiceIds: ["I1"] },
        { id: "P2", unallocatedPaise: 15000n, compatibleInvoiceIds: ["I1", "I2"] },
      ],
      [
        { id: "I1", remainingPaise: 15000n },
        { id: "I2", remainingPaise: 10000n },
      ],
    );
    expect(res.kind).toBe("unique");
    if (res.kind === "unique") {
      expect(res.totalFlow).toBe(25000n);
      expect(res.edges).toEqual([
        { paymentId: "P1", invoiceId: "I1", amountPaise: 10000n },
        { paymentId: "P2", invoiceId: "I1", amountPaise: 5000n },
        { paymentId: "P2", invoiceId: "I2", amountPaise: 10000n },
      ]);
    }
  });

  it("detects residual alternating cycle ambiguity instead of picking arbitrary flow", () => {
    const res = solveBipartiteAllocationFlow(
      [
        { id: "P1", unallocatedPaise: 10000n, compatibleInvoiceIds: ["I1", "I2"] },
        { id: "P2", unallocatedPaise: 10000n, compatibleInvoiceIds: ["I1", "I2"] },
      ],
      [
        { id: "I1", remainingPaise: 10000n },
        { id: "I2", remainingPaise: 10000n },
      ],
    );
    expect(res.kind).toBe("ambiguous");
  });
});

describe("Formal FSM Transition Guards", () => {
  it("permits legal transitions and rejects illegal state jumps", () => {
    expect(() =>
      assertTransition("invoice", INVOICE_TRANSITIONS, "open", "partially_paid"),
    ).not.toThrow();
    expect(() =>
      assertTransition("invoice", INVOICE_TRANSITIONS, "reversed", "paid"),
    ).toThrow(/Illegal invoice state transition/);
    expect(() =>
      assertTransition("proposal", PROPOSAL_TRANSITIONS, "approved", "pending"),
    ).toThrow(/Illegal proposal state transition/);
    expect(() =>
      assertTransition("job", JOB_TRANSITIONS, "completed", "queued"),
    ).toThrow(/Illegal job state transition/);
  });
});

describe("Reconciliation integration", () => {
  it("solves unique M:N bipartite allocations inline inside runDeterministicReconciliation", () => {
    const rows: EvidenceRecord[] = [
      { id: "i1", kind: "invoice", externalId: "INV-A", reference: "ORD-MN", businessDate: "2026-12-01", amountPaise: "50000", feePaise: "0" },
      { id: "i2", kind: "invoice", externalId: "INV-B", reference: "ORD-MN", businessDate: "2026-12-01", amountPaise: "70000", feePaise: "0" },
      { id: "p1", kind: "payment", externalId: "PAY-A", reference: "ORD-MN", businessDate: "2026-12-02", amountPaise: "50000", feePaise: "0" },
      { id: "p2", kind: "payment", externalId: "PAY-B", reference: "ORD-MN", businessDate: "2026-12-02", amountPaise: "70000", feePaise: "0" },
    ];
    const decided = new Map([
      ["book/i1", "approved"],
      ["book/i2", "approved"],
      ["book/p1", "approved"],
      ["book/p2", "approved"],
    ]);
    const res = runDeterministicReconciliation(rows, decided);
    expect(res.proposals.map((p) => p.ruleId)).toEqual([
      "RX-ALLOC-FLOW-UNIQUE",
      "RX-ALLOC-FLOW-UNIQUE",
    ]);
  });
});
