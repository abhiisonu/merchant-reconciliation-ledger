import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildAdjustmentLegs,
  buildAllocationLegs,
  buildInvoiceLegs,
  buildReceiptLegs,
  buildReversalLegs,
  buildSettlementLegs,
  validateBalancedJournal,
  type JournalLeg,
} from "./index.js";

describe("LedgerCore property-based invariants", () => {
  it("preserves zero-sum trial balance across arbitrary sequences of financial operations", () => {
    const opArb = fc.oneof(
      fc.record({ type: fc.constant("invoice" as const), amount: fc.bigInt({ min: 1n, max: 100_000_000n }) }),
      fc.record({ type: fc.constant("receipt" as const), amount: fc.bigInt({ min: 1n, max: 100_000_000n }) }),
      fc.record({ type: fc.constant("alloc" as const), amount: fc.bigInt({ min: 1n, max: 100_000_000n }) }),
      fc.record({
        type: fc.constant("settle" as const),
        gross: fc.bigInt({ min: 100n, max: 100_000_000n }),
        feePct: fc.integer({ min: 0, max: 5 }),
      }),
      fc.record({ type: fc.constant("adjust" as const), amount: fc.bigInt({ min: 1n, max: 50_000n }) }),
    );

    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 50 }), (ops) => {
        // Independent reference model tracking account balances
        const refBalances = new Map<string, bigint>();
        const allJournals: JournalLeg[][] = [];

        const applyLegs = (legs: JournalLeg[]) => {
          validateBalancedJournal(legs);
          allJournals.push(legs);
          for (const leg of legs) {
            refBalances.set(leg.account, (refBalances.get(leg.account) ?? 0n) + leg.amount);
          }
        };

        for (const op of ops) {
          if (op.type === "invoice") {
            applyLegs(buildInvoiceLegs(op.amount));
          } else if (op.type === "receipt") {
            applyLegs(buildReceiptLegs(op.amount));
          } else if (op.type === "alloc") {
            applyLegs(buildAllocationLegs(op.amount));
          } else if (op.type === "settle") {
            const fee = (op.gross * BigInt(op.feePct)) / 100n;
            applyLegs(buildSettlementLegs(op.gross, fee));
          } else {
            applyLegs(buildAdjustmentLegs("Processing fees", "Bank", op.amount));
          }
        }

        // Also reverse the first journal and verify total trial balance remains 0
        if (allJournals.length > 0) {
          applyLegs(buildReversalLegs(allJournals[0]!));
        }

        let trialSum = 0n;
        for (const bal of refBalances.values()) {
          trialSum += bal;
        }
        expect(trialSum).toBe(0n);
      }),
      { numRuns: 200 },
    );
  });

  it("maintains exact conservation of sub-ledger open amounts against Unapplied receipts", () => {
    const stepArb = fc.oneof(
      fc.record({ op: fc.constant("inv" as const), amount: fc.bigInt({ min: 100n, max: 500_000n }) }),
      fc.record({ op: fc.constant("pay" as const), amount: fc.bigInt({ min: 100n, max: 500_000n }) }),
      fc.record({
        op: fc.constant("alloc" as const),
        invIdx: fc.nat(20),
        payIdx: fc.nat(20),
        fractionBps: fc.integer({ min: 1, max: 10000 }),
      }),
      fc.record({ op: fc.constant("unalloc" as const), allocIdx: fc.nat(40) }),
    );

    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 5, maxLength: 60 }), (steps) => {
        const balances = new Map<string, bigint>();
        const invoices: { rem: bigint; total: bigint }[] = [];
        const payments: { rem: bigint; total: bigint }[] = [];
        const activeAllocs: { invIdx: number; payIdx: number; amount: bigint }[] = [];

        const post = (legs: JournalLeg[]) => {
          validateBalancedJournal(legs);
          for (const leg of legs) {
            balances.set(leg.account, (balances.get(leg.account) ?? 0n) + leg.amount);
          }
        };

        for (const s of steps) {
          if (s.op === "inv") {
            invoices.push({ rem: s.amount, total: s.amount });
            post(buildInvoiceLegs(s.amount));
          } else if (s.op === "pay") {
            payments.push({ rem: s.amount, total: s.amount });
            post(buildReceiptLegs(s.amount));
          } else if (s.op === "alloc" && invoices.length > 0 && payments.length > 0) {
            const invIdx = s.invIdx % invoices.length;
            const payIdx = s.payIdx % payments.length;
            const inv = invoices[invIdx]!;
            const pay = payments[payIdx]!;
            const cap = inv.rem < pay.rem ? inv.rem : pay.rem;
            if (cap <= 0n) continue;
            const amt = (cap * BigInt(s.fractionBps)) / 10000n || 1n;
            const bounded = amt > cap ? cap : amt;
            inv.rem -= bounded;
            pay.rem -= bounded;
            activeAllocs.push({ invIdx, payIdx, amount: bounded });
            post(buildAllocationLegs(bounded));
          } else if (s.op === "unalloc" && activeAllocs.length > 0) {
            const idx = s.allocIdx % activeAllocs.length;
            const [removed] = activeAllocs.splice(idx, 1);
            if (!removed) continue;
            invoices[removed.invIdx]!.rem += removed.amount;
            payments[removed.payIdx]!.rem += removed.amount;
            post(buildReversalLegs(buildAllocationLegs(removed.amount)));
          }
        }

        const totalReceivablesOpen = invoices.reduce((s, i) => s + i.rem, 0n);
        const totalUnappliedPay = payments.reduce((s, p) => s + p.rem, 0n);
        expect(balances.get("Receivables") ?? 0n).toBe(totalReceivablesOpen);
        expect(-(balances.get("Unapplied receipts") ?? 0n)).toBe(totalUnappliedPay);

        let sum = 0n;
        for (const v of balances.values()) sum += v;
        expect(sum).toBe(0n);
      }),
      { numRuns: 300 },
    );
  });
});
