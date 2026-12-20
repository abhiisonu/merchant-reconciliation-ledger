import { describe, expect, it } from "vitest";
import {
  INVOICE_TRANSITIONS,
  JOB_TRANSITIONS,
  PROPOSAL_TRANSITIONS,
  assertTransition,
  runDeterministicReconciliation,
  type EvidenceRecord,
} from "./index.js";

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
  it("routes a many-to-many reference to manual allocation", () => {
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
    expect(res.proposals).toEqual([]);
    expect(res.exceptions.some(e => e.category === "ambiguous_allocation")).toBe(true);
  });
});
