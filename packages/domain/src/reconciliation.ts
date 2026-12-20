import { MAX_PAISE } from "./index.js";
import {
  buildAllocationLegs,
  buildInvoiceLegs,
  buildReceiptLegs,
  buildSettlementLegs,
} from "./accounting.js";
import { detectFeeAnomalies } from "./anomaly.js";
import { BloomFilter, normalizeReference } from "./bloom.js";
import { solveBipartiteAllocationFlow } from "./graphMatching.js";

export interface EvidenceRecord {
  id: string;
  kind: "invoice" | "payment" | "payout" | "bank";
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  grossAmountPaise?: string;
  feePaise: string;
}

export type MatchConfidence = "exact" | "deterministic" | "grouped" | "ambiguous";

export interface EngineProposal {
  key: string;
  ruleId: string;
  ruleVersion: string;
  title: string;
  explanation: string;
  confidence: MatchConfidence;
  score: number;
  date: string;
  evidence: string[];
  discrepancyPaise: string;
  legs: [string, string][];
}

export interface EngineException {
  record: string;
  kind: string;
  category: string;
  reason: string;
}

export interface ReconciliationResult {
  proposals: EngineProposal[];
  exceptions: EngineException[];
  ambiguousCount: number;
  summary: Record<string, number>;
}

export interface ReconciliationOptions {
  tolerancePaise?: bigint;
}

export interface SubsetCandidate {
  id: string;
  amount: bigint;
}

export type SubsetSearchResult =
  | { kind: "none" }
  | { kind: "unique"; subset: SubsetCandidate[] }
  | { kind: "ambiguous"; count: number };

const MAX_SUBSET_CANDIDATES = 20;
const MAX_SEARCH_STATES = 4096;
const MAX_FLOW_PAIRS = 4096;
const MAX_FLOW_RECORDS = 256;
const MAX_BATCH_SEARCH_STATES = 1_000_000;

function subsetStateBound(n: number): number {
  // Larger pools are rejected before enumeration by boundedSubsetSum.
  if (n === 0 || n > MAX_SUBSET_CANDIDATES) return 0;
  if (n <= 7) return 2 ** (n + 1) - 1;
  return 2 ** Math.floor(n / 2) + 2 ** Math.ceil(n / 2);
}

/**
 * Hybrid Meet-in-the-Middle + Branch-and-Bound subset-sum solver.
 * - For N <= 7: exact pruned DFS.
 * - For 8 <= N <= 20: Meet-in-the-Middle splitting into two halves of <= 10
 *   (at most 1024 states per half), preserving up to 2 witnesses per sum for
 *   strict ambiguity detection without exponential blowup.
 */
export function boundedSubsetSum(
  candidates: SubsetCandidate[],
  target: bigint,
): SubsetSearchResult {
  if (target <= 0n || candidates.length === 0) return { kind: "none" };
  const bounded = candidates
    .filter((c) => c.amount > 0n && c.amount <= target);
  // Dropping candidates can turn an ambiguous match into an apparent
  // unique one. A zero witness count means the search limit was reached.
  if (bounded.length > MAX_SUBSET_CANDIDATES) return { kind: "ambiguous", count: 0 };
  bounded.sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

  if (bounded.length === 0) return { kind: "none" };

  if (bounded.length >= 8) {
    return meetInTheMiddleSubsetSum(bounded, target);
  }

  const matches: SubsetCandidate[][] = [];
  let statesVisited = 0;

  const suffixSum: bigint[] = Array.from({length: bounded.length + 1}, () => 0n);
  for (let i = bounded.length - 1; i >= 0; i--) {
    suffixSum[i] = suffixSum[i + 1]! + bounded[i]!.amount;
  }

  function dfs(idx: number, currentSum: bigint, chosen: SubsetCandidate[]): void {
    if (matches.length >= 2 || statesVisited >= MAX_SEARCH_STATES) return;
    statesVisited++;

    if (currentSum === target) {
      if (chosen.length > 0) matches.push([...chosen]);
      return;
    }
    if (idx >= bounded.length || currentSum > target) return;
    if (currentSum + suffixSum[idx]! < target) return;

    chosen.push(bounded[idx]!);
    dfs(idx + 1, currentSum + bounded[idx]!.amount, chosen);
    chosen.pop();

    dfs(idx + 1, currentSum, chosen);
  }

  dfs(0, 0n, []);

  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "unique", subset: matches[0]! };
  return { kind: "ambiguous", count: matches.length };
}

function enumerateHalf(
  items: SubsetCandidate[],
  target: bigint,
): Map<bigint, SubsetCandidate[][]> {
  const table = new Map<bigint, SubsetCandidate[][]>([[0n, [[]]]]);
  for (const item of items) {
    // Snapshot witnesses too: a sum already present may gain a witness this round.
    const entries = Array.from(table, ([sum, subsets]) => [sum, [...subsets]] as const);
    for (const [sum, subsets] of entries) {
      const nextSum = sum + item.amount;
      if (nextSum > target) continue;
      const existing = table.get(nextSum) ?? [];
      if (existing.length >= 2) continue;
      for (const s of subsets) {
        if (existing.length >= 2) break;
        existing.push([...s, item]);
      }
      table.set(nextSum, existing);
    }
  }
  return table;
}

function meetInTheMiddleSubsetSum(
  bounded: SubsetCandidate[],
  target: bigint,
): SubsetSearchResult {
  const mid = Math.floor(bounded.length / 2);
  const left = bounded.slice(0, mid);
  const right = bounded.slice(mid);

  const leftMap = enumerateHalf(left, target);
  const rightMap = enumerateHalf(right, target);

  const matches: SubsetCandidate[][] = [];
  for (const [rSum, rSubsets] of rightMap.entries()) {
    const need = target - rSum;
    const lSubsets = leftMap.get(need);
    if (!lSubsets) continue;
    for (const l of lSubsets) {
      for (const r of rSubsets) {
        if (l.length === 0 && r.length === 0) continue;
        matches.push([...l, ...r]);
        if (matches.length >= 2) {
          return { kind: "ambiguous", count: 2 };
        }
      }
    }
  }

  if (matches.length === 0) return { kind: "none" };
  return { kind: "unique", subset: matches[0]! };
}

export function runDeterministicReconciliation(
  rows: EvidenceRecord[],
  decided: Map<string, string>,
  options: ReconciliationOptions = {},
): ReconciliationResult {
  const tolerance = options.tolerancePaise ?? 0n;
  const proposals: EngineProposal[] = [];
  const exceptions: EngineException[] = [];
  const summary: Record<string, number> = {};
  let ambiguousCount = 0;

  const isDecided = (key: string) => decided.has(key);
  const isApproved = (key: string) => decided.get(key) === "approved";

  const propose = (proposal: EngineProposal) => {
    if (!isDecided(proposal.key)) {
      proposals.push(proposal);
      summary[proposal.ruleId] = (summary[proposal.ruleId] ?? 0) + 1;
    }
  };

  // O(1) lookup indices
  const invoicesByRef = new Map<string, EvidenceRecord[]>();
  const latestInvoiceDate = new Map<string, string>();
  const paymentTotals = new Map<string, bigint>();
  const paymentsByRef = new Map<string, EvidenceRecord[]>();
  const paymentsByExtId = new Map<string, EvidenceRecord>();
  const payoutsByRef = new Map<string, EvidenceRecord[]>();
  const payoutsByExtId = new Map<string, EvidenceRecord>();
  const banksByRef = new Map<string, EvidenceRecord[]>();
  const seenKeysBloom = new BloomFilter(Math.max(256, rows.length * 2), 0.005);
  const seenExactKeys = new Set<string>();
  const uniqueRows: EvidenceRecord[] = [];

  for (const r of rows) {
    const normKey = normalizeReference(`${r.kind}:${r.externalId}`);
    if (seenKeysBloom.mightContain(normKey) && seenExactKeys.has(normKey)) {
      exceptions.push({
        record: r.externalId,
        kind: r.kind,
        category: "duplicate_external_id",
        reason: `Duplicate evidence identifier ${r.kind}/${r.externalId}`,
      });
      continue;
    }
    seenKeysBloom.add(normKey);
    seenExactKeys.add(normKey);
    uniqueRows.push(r);
    if (r.kind === "invoice") {
      const list = invoicesByRef.get(r.reference) ?? [];
      list.push(r);
      invoicesByRef.set(r.reference, list);
      if (r.businessDate > (latestInvoiceDate.get(r.reference) ?? "")) {
        latestInvoiceDate.set(r.reference, r.businessDate);
      }
    } else if (r.kind === "payment") {
      if (BigInt(r.amountPaise) > 0n) {
        const list = paymentsByRef.get(r.reference) ?? [];
        list.push(r);
        paymentsByRef.set(r.reference, list);
        paymentTotals.set(r.reference, (paymentTotals.get(r.reference) ?? 0n) + BigInt(r.amountPaise));
      }
      paymentsByExtId.set(r.externalId, r);
    } else if (r.kind === "payout") {
      const list = payoutsByRef.get(r.reference) ?? [];
      list.push(r);
      payoutsByRef.set(r.reference, list);
      payoutsByExtId.set(r.externalId, r);
    } else if (r.kind === "bank") {
      const list = banksByRef.get(r.reference) ?? [];
      list.push(r);
      banksByRef.set(r.reference, list);
    }
  }

  // Pass 1 & 2: Primary invoice & gateway receipt booking
  for (const r of uniqueRows) {
    const amount = BigInt(r.amountPaise);
    if (r.kind === "invoice") {
      propose({
        key: `book/${r.id}`,
        ruleId: "RX-BOOK-INV",
        ruleVersion: "2.0.0",
        title: "Issue invoice",
        explanation: `Accrue receivable and revenue for invoice ${r.externalId} (ref ${r.reference})`,
        confidence: "exact",
        score: 1000,
        date: r.businessDate,
        evidence: [`invoice/${r.externalId}`],
        discrepancyPaise: "0",
        legs: buildInvoiceLegs(amount).map((l) => [l.account, l.amount.toString()]),
      });
    } else if (r.kind === "payment" && amount > 0n) {
      propose({
        key: `book/${r.id}`,
        ruleId: "RX-BOOK-PAY",
        ruleVersion: "2.0.0",
        title: "Recognize gateway receipt",
        explanation: `Record gateway clearing and unapplied receipt liability for ${r.externalId}`,
        confidence: "exact",
        score: 1000,
        date: r.businessDate,
        evidence: [`payment/${r.externalId}`],
        discrepancyPaise: "0",
        legs: buildReceiptLegs(amount).map((l) => [l.account, l.amount.toString()]),
      });
    }
  }

  const handledMultiPayRefs = new Set<string>();

  // Pass 3, 5, 6, 6B, 7: Invoice-to-payment allocation (exact, partial, multi-pay, grouped, subset-sum, M:N Edmonds-Karp flow)
  for (const r of uniqueRows) {
    if (r.kind !== "payment") continue;
    if (!isApproved(`book/${r.id}`) || BigInt(r.amountPaise) <= 0n) continue;

    const paymentAmt = BigInt(r.amountPaise);
    const refInvoices = invoicesByRef.get(r.reference) ?? [];
    const refPayments = paymentsByRef.get(r.reference) ?? [];

    if (refInvoices.length === 0) {
      exceptions.push({
        record: r.externalId,
        kind: "payment",
        category: "unmatched_payment",
        reason: `No invoice found for reference ${r.reference}`,
      });
      continue;
    }

    const maxInvDate = latestInvoiceDate.get(r.reference)!;
    if (maxInvDate > r.businessDate) {
      exceptions.push({
        record: r.externalId,
        kind: "payment",
        category: "date_inversion",
        reason: `Payment ${r.externalId} predates invoice on reference ${r.reference}`,
      });
      continue;
    }

    if (refPayments.length > 1) {
      if (refInvoices.length === 1) {
        const inv = refInvoices[0]!;
        const totalPay = paymentTotals.get(r.reference)!;
        const invAmt = BigInt(inv.amountPaise);
        if (totalPay <= invAmt && isApproved(`book/${inv.id}`)) {
          propose({
            key: `allocate/${r.id}`,
            ruleId: "RX-ALLOC-MULTI-PAY",
            ruleVersion: "2.0.0",
            title: "Allocate split payment to invoice",
            explanation: `Allocate ${r.externalId} (${paymentAmt}p) toward ${inv.externalId} (${invAmt}p)`,
            confidence: "deterministic",
            score: 900,
            date: r.businessDate,
            evidence: [`payment/${r.externalId}`, `invoice/${inv.externalId}`],
            discrepancyPaise: "0",
            legs: buildAllocationLegs(paymentAmt).map((l) => [
              l.account,
              l.amount.toString(),
            ]),
          });
          continue;
        }
      } else {
        // M:N Bipartite Allocation via Edmonds-Karp Max-Flow + Residual Cycle Uniqueness Proof
        if (handledMultiPayRefs.has(r.reference)) continue;
        handledMultiPayRefs.add(r.reference);

        const nonInvertedPays = refPayments.filter(
          (p) => p.businessDate >= maxInvDate,
        );
        // Bound both dense edge storage and repeated augmentations on skewed graphs.
        if (nonInvertedPays.length * refInvoices.length > MAX_FLOW_PAIRS ||
            nonInvertedPays.length + refInvoices.length > MAX_FLOW_RECORDS) {
          exceptions.push({
            record: r.externalId, kind: "payment", category: "ambiguous_allocation",
            reason: `Allocation graph limit exceeded on ${r.reference}. Review all payments on this reference manually.`,
          });
          ambiguousCount++;
          continue;
        }
        const approvedPays = nonInvertedPays.filter((p) => isApproved(`book/${p.id}`));
        const approvedInvs = refInvoices.filter((i) => isApproved(`book/${i.id}`));
        if (
          approvedPays.length > 0 &&
          approvedPays.length === nonInvertedPays.length &&
          approvedInvs.length === refInvoices.length
        ) {
          const totalPays = approvedPays.reduce((s, p) => s + BigInt(p.amountPaise), 0n);
          const flowResult = solveBipartiteAllocationFlow(
            approvedPays.map((p) => {
              const exactTargets = approvedInvs
                .filter((i) => i.amountPaise === p.amountPaise && i.businessDate <= p.businessDate)
                .map((i) => i.id);
              const eligibleTargets =
                exactTargets.length > 0
                  ? exactTargets
                  : approvedInvs
                      .filter((i) => i.businessDate <= p.businessDate)
                      .map((i) => i.id);
              return {
                id: p.id,
                unallocatedPaise: BigInt(p.amountPaise),
                compatibleInvoiceIds: eligibleTargets,
              };
            }),
            approvedInvs.map((i) => ({
              id: i.id,
              remainingPaise: BigInt(i.amountPaise),
            })),
          );

          const payById = new Map(approvedPays.map((p) => [p.id, p]));
          const invById = new Map(approvedInvs.map((i) => [i.id, i]));
          if (flowResult.kind === "unique" && flowResult.totalFlow === totalPays) {
            for (const edge of flowResult.edges) {
              const p = payById.get(edge.paymentId)!;
              const inv = invById.get(edge.invoiceId)!;
              propose({
                key: `allocate-flow/${p.id}/${inv.id}`,
                ruleId: "RX-ALLOC-FLOW-UNIQUE",
                ruleVersion: "2.1.0",
                title: "Allocate via unique bipartite max-flow",
                explanation: `Unique allocation under the exact-amount preference. Each payment is restricted to equal-value invoices when available. Allocate ${edge.amountPaise}p from ${p.externalId} to ${inv.externalId} on ${r.reference}.`,
                confidence: "deterministic",
                score: 880,
                date: p.businessDate,
                evidence: [`payment/${p.externalId}`, `invoice/${inv.externalId}`],
                discrepancyPaise: "0",
                legs: buildAllocationLegs(edge.amountPaise).map((l) => [
                  l.account,
                  l.amount.toString(),
                ]),
              });
            }
            continue;
          }
          if (flowResult.kind === "ambiguous") {
            exceptions.push({
              record: r.externalId,
              kind: "payment",
              category: "ambiguous_bipartite_flow",
              reason: flowResult.reason,
            });
            ambiguousCount++;
            continue;
          }
        }
      }
      exceptions.push({
        record: r.externalId,
        kind: "payment",
        category: "ambiguous_allocation",
        reason: `Multiple payments share reference ${r.reference}; manual allocation required`,
      });
      ambiguousCount++;
      continue;
    }

    const totalInv = refInvoices.reduce((s, inv) => s + BigInt(inv.amountPaise), 0n);
    if (refInvoices.length === 1) {
      const inv = refInvoices[0]!;
      if (paymentAmt > totalInv) {
        exceptions.push({
          record: r.externalId,
          kind: "payment",
          category: "overpayment",
          reason: `Payment ${r.externalId} (${paymentAmt}p) exceeds invoice ${inv.externalId} (${totalInv}p)`,
        });
        continue;
      }
      if (isApproved(`book/${inv.id}`)) {
        const isPartial = paymentAmt < totalInv;
        propose({
          key: `allocate/${r.id}`,
          ruleId: isPartial ? "RX-ALLOC-PARTIAL" : "RX-ALLOC-EXACT",
          ruleVersion: "2.0.0",
          title: isPartial ? "Allocate partial receipt to invoice" : "Allocate receipt to invoice",
          explanation: isPartial
            ? `Partial allocation of ${paymentAmt}p against ${inv.externalId} (${totalInv}p)`
            : `Exact reference and amount match between ${r.externalId} and ${inv.externalId}`,
          confidence: "exact",
          score: isPartial ? 920 : 1000,
          date: r.businessDate,
          evidence: [`payment/${r.externalId}`, `invoice/${inv.externalId}`],
          discrepancyPaise: (totalInv - paymentAmt).toString(),
          legs: buildAllocationLegs(paymentAmt).map((l) => [
            l.account,
            l.amount.toString(),
          ]),
        });
      }
    } else {
      if (totalInv === paymentAmt && refInvoices.every((i) => isApproved(`book/${i.id}`))) {
        propose({
          key: `allocate/${r.id}`,
          ruleId: "RX-ALLOC-GROUPED",
          ruleVersion: "2.0.0",
          title: "Allocate receipt to invoices",
          explanation: `Grouped allocation of ${r.externalId} across ${refInvoices.length} invoices on ${r.reference}`,
          confidence: "grouped",
          score: 860,
          date: r.businessDate,
          evidence: [
            `payment/${r.externalId}`,
            ...refInvoices.map((i) => `invoice/${i.externalId}`),
          ],
          discrepancyPaise: "0",
          legs: buildAllocationLegs(paymentAmt).map((l) => [
            l.account,
            l.amount.toString(),
          ]),
        });
      } else {
        const subsetResult = boundedSubsetSum(
          refInvoices.map((i) => ({ id: i.id, amount: BigInt(i.amountPaise) })),
          paymentAmt,
        );
        if (subsetResult.kind === "unique") {
          const matchedIds = new Set(subsetResult.subset.map((s) => s.id));
          const matchedInvoices = refInvoices.filter((i) => matchedIds.has(i.id));
          if (matchedInvoices.every((i) => isApproved(`book/${i.id}`))) {
            propose({
              key: `allocate/${r.id}`,
              ruleId: "RX-ALLOC-SUBSET",
              ruleVersion: "2.0.0",
              title: "Allocate receipt via bounded subset match",
              explanation: `Unique subset of ${matchedInvoices.length} invoices sums to ${paymentAmt}p`,
              confidence: "grouped",
              score: 820,
              date: r.businessDate,
              evidence: [
                `payment/${r.externalId}`,
                ...matchedInvoices.map((i) => `invoice/${i.externalId}`),
              ],
              discrepancyPaise: "0",
              legs: buildAllocationLegs(paymentAmt).map((l) => [
                l.account,
                l.amount.toString(),
              ]),
            });
          }
        } else if (subsetResult.kind === "ambiguous") {
          ambiguousCount++;
          exceptions.push({
            record: r.externalId,
            kind: "payment",
            category: "ambiguous_match",
            reason: subsetResult.count === 0 ? "Invoice subset search limit exceeded" : `Ambiguous subset match: multiple invoice combinations sum to ${paymentAmt}p`,
          });
        } else {
          exceptions.push({
            record: r.externalId,
            kind: "payment",
            category: "amount_mismatch",
            reason: `Payment ${r.externalId} (${paymentAmt}p) does not match open invoices on ${r.reference}`,
          });
        }
      }
    }
  }

  // Track payouts/banks already matched 1-to-1 before running grouped batch settlement
  const matchedPayoutIds = new Set<string>();
  const matchedBankIds = new Set<string>();
  const rejectedSettlement = (key: string, bank: EvidenceRecord) => {
    if (decided.get(key) !== "rejected") return false;
    exceptions.push({
      record: bank.externalId, kind: "bank", category: "rejected_settlement",
      reason: `Settlement ${key} was rejected. Bank credit ${bank.externalId} remains unsettled.`,
    });
    return true;
  };

  // Pass 4: 1-to-1 Fee-aware & tolerance-aware payout-to-bank settlement
  for (const r of uniqueRows) {
    if (r.kind !== "payout") continue;
    const gross = BigInt(r.amountPaise);
    const fee = BigInt(r.feePaise);
    const net = gross - fee;

    const payment = paymentsByExtId.get(r.reference);
    const matchingPayouts = payoutsByRef.get(r.reference) ?? [];
    const matchingBanks = banksByRef.get(r.externalId) ?? [];

    if (!payment) {
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "missing_payment",
        reason: `Payout ${r.externalId} references unknown payment ${r.reference}`,
      });
      continue;
    }
    if (matchingPayouts.length !== 1) {
      ambiguousCount++;
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "duplicate_payout",
        reason: `Multiple payout rows reference payment ${r.reference}`,
      });
      continue;
    }
    const paymentGrossPaise = payment.grossAmountPaise ?? payment.amountPaise;
    if (paymentGrossPaise !== r.amountPaise) {
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "gross_mismatch",
        reason: `Payout gross ${r.amountPaise}p differs from payment ${paymentGrossPaise}p`,
      });
      continue;
    }
    if (payment.businessDate > r.businessDate) {
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "date_inversion",
        reason: `Payout ${r.externalId} predates payment ${payment.externalId}`,
      });
      continue;
    }
    if (matchingBanks.length === 0) {
      // Leave candidate for grouped batch settlement pass before raising missing_bank_settlement
      continue;
    }
    if (matchingBanks.length > 1) {
      ambiguousCount++;
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "ambiguous_bank_match",
        reason: `Multiple bank rows reference payout ${r.externalId}`,
      });
      continue;
    }

    const bank = matchingBanks[0]!;
    const bankAmt = BigInt(bank.amountPaise);
    const diff = net - bankAmt;
    const absDiff = diff < 0n ? -diff : diff;
    if (absDiff > tolerance || bankAmt <= 0n || bankAmt > gross) {
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "net_amount_mismatch",
        reason: `Bank credit ${bank.amountPaise}p differs from expected net ${net.toString()}p`,
      });
      continue;
    }
    if (bank.businessDate < r.businessDate) {
      exceptions.push({
        record: r.externalId,
        kind: "payout",
        category: "date_inversion",
        reason: `Bank settlement ${bank.externalId} predates payout ${r.externalId}`,
      });
      continue;
    }

    matchedPayoutIds.add(r.id);
    matchedBankIds.add(bank.id);
    if (rejectedSettlement(`settle/${r.id}`, bank)) continue;

    if (isApproved(`book/${payment.id}`)) {
      const effectiveFee = gross - bankAmt;
      const isToleranceMatch = absDiff > 0n;
      propose({
        key: `settle/${r.id}`,
        ruleId: isToleranceMatch
          ? "RX-SETTLE-TOLERANCE"
          : fee > 0n
            ? "RX-SETTLE-FEE"
            : "RX-SETTLE-EXACT",
        ruleVersion: "2.0.0",
        title: isToleranceMatch ? "Confirm settlement within fee tolerance" : "Confirm net settlement",
        explanation: isToleranceMatch
          ? `Bank ${bank.externalId} (${bankAmt}p) settled within ${tolerance}p tolerance (effective fee ${effectiveFee}p)`
          : `Bank ${bank.externalId} (${net.toString()}p) + fee (${fee.toString()}p) settles payout ${r.externalId}`,
        confidence: "deterministic",
        score: isToleranceMatch ? 750 : fee > 0n ? 950 : 1000,
        date: bank.businessDate,
        evidence: [
          `bank/${bank.externalId}`,
          `payout/${r.externalId}`,
          `payment/${payment.externalId}`,
        ],
        discrepancyPaise: diff.toString(),
        legs: buildSettlementLegs(gross, isToleranceMatch ? effectiveFee : fee).map((l) => [
          l.account,
          l.amount.toString(),
        ]),
      });
    }
  }

  // Pass 8: Many-to-One Grouped Bank Settlement (lump-sum NEFT credit for N payouts)
  const unmatchedPayouts = uniqueRows
    .filter(
      (r) =>
        r.kind === "payout" &&
        !matchedPayoutIds.has(r.id) &&
        !banksByRef.has(r.externalId) &&
        paymentsByExtId.has(r.reference) &&
        (payoutsByRef.get(r.reference)?.length ?? 0) === 1 &&
        (paymentsByExtId.get(r.reference)!.grossAmountPaise ??
          paymentsByExtId.get(r.reference)!.amountPaise) === r.amountPaise &&
        paymentsByExtId.get(r.reference)!.businessDate <= r.businessDate,
    )
    .sort((a, b) => (a.businessDate < b.businessDate ? -1 : a.businessDate > b.businessDate ? 1 : 0));
  const payoutById = new Map(unmatchedPayouts.map((p) => [p.id, p]));

  // Compute all claims against the same pool. Consuming a batch greedily
  // would let import order decide which of two credits owns its payouts.
  const claims = new Map<string, number>();
  const uncertain = new Set<string>();
  const searches = new Map<string, SubsetSearchResult>();
  const candidates = uniqueRows.filter(bank =>
    bank.kind === "bank" && !matchedBankIds.has(bank.id) && !payoutsByExtId.has(bank.reference));
  // Never process just a prefix. Any skipped bank could compete for a payout.
  let overBudget = candidates.length * unmatchedPayouts.length > 1_000_000;
  // A small payout pool can still cause thousands of expensive half-table builds.
  // Preflight all credits before issuing any claim, independent of input order.
  if (!overBudget) {
    let states = 0;
    for (const bank of candidates) {
      const target = BigInt(bank.amountPaise);
      let count = 0;
      for (const p of unmatchedPayouts) {
        if (p.businessDate > bank.businessDate) break;
        const net = BigInt(p.amountPaise) - BigInt(p.feePaise);
        if (net > 0n && net <= target) count++;
        if (count > MAX_SUBSET_CANDIDATES) break;
      }
      states += subsetStateBound(count);
      if (states > MAX_BATCH_SEARCH_STATES) {
        overBudget = true;
        break;
      }
    }
  }
  for (const bank of candidates) {
    if (overBudget) {
      searches.set(bank.id, { kind: "ambiguous", count: 0 });
      continue;
    }
    const bankAmt = BigInt(bank.amountPaise);
    const eligiblePayouts: EvidenceRecord[] = [];
    for (const p of unmatchedPayouts) {
      if (p.businessDate > bank.businessDate) break;
      if (!matchedPayoutIds.has(p.id)) eligiblePayouts.push(p);
    }

    const subset = boundedSubsetSum(
      eligiblePayouts.map((p) => ({
        id: p.id,
        amount: BigInt(p.amountPaise) - BigInt(p.feePaise),
      })),
      bankAmt,
    );

    searches.set(bank.id, subset);
    if (subset.kind === "unique") {
      for (const { id } of subset.subset) claims.set(id, (claims.get(id) ?? 0) + 1);
    } else if (subset.kind === "ambiguous") {
      // A truncated or ambiguous search cannot release candidates for a competing batch.
      for (const p of eligiblePayouts) {
        if (BigInt(p.amountPaise) - BigInt(p.feePaise) <= bankAmt) uncertain.add(p.id);
      }
    }
  }

  for (const bank of uniqueRows) {
    const subset = searches.get(bank.id);
    if (!subset || bank.kind !== "bank") continue;
    // Singletons always go to manual bank review. They can block a batch,
    // but must keep the unmatched_bank category used by the review workflow.
    if (subset.kind === "unique" && subset.subset.length >= 2 &&
        subset.subset.some(({ id }) => claims.get(id)! > 1 || uncertain.has(id))) {
      ambiguousCount++;
      exceptions.push({
        record: bank.externalId,
        kind: "bank",
        category: "ambiguous_bank_settlement",
        reason: "Another bank credit may claim one or more of the same payouts",
      });
      continue;
    }
    if (subset.kind === "unique" && subset.subset.length >= 2) {
      const groupedPayouts = subset.subset.map((s) => payoutById.get(s.id)!);
      const allPaymentsBooked = groupedPayouts.every((p) => {
        const pay = paymentsByExtId.get(p.reference);
        return pay && isApproved(`book/${pay.id}`);
      });
      if (allPaymentsBooked) {
        const sumGross = groupedPayouts.reduce((s, p) => s + BigInt(p.amountPaise), 0n);
        if (sumGross > MAX_PAISE) {
          exceptions.push({
            record: bank.externalId, kind: "bank", category: "unmatched_bank",
            reason: "Combined payout gross exceeds the maximum journal leg amount",
          });
          continue;
        }
        matchedBankIds.add(bank.id);
        for (const p of groupedPayouts) matchedPayoutIds.add(p.id);
        if (rejectedSettlement(`settle-batch/${bank.id}`, bank)) continue;
        const sumFee = groupedPayouts.reduce((s, p) => s + BigInt(p.feePaise), 0n);
        propose({
          key: `settle-batch/${bank.id}`,
          ruleId: "RX-SETTLE-BATCH-SUBSET",
          ruleVersion: "2.0.0",
          title: `Confirm grouped batch settlement (${groupedPayouts.length} payouts)`,
          explanation: `Bank ${bank.externalId} (${bank.amountPaise}p) matches unique net sum of ${groupedPayouts.length} payouts`,
          confidence: "grouped",
          score: 840,
          date: bank.businessDate,
          evidence: [
            `bank/${bank.externalId}`,
            ...groupedPayouts.map((p) => `payout/${p.externalId}`),
            ...groupedPayouts.map((p) => `payment/${p.reference}`),
          ],
          discrepancyPaise: "0",
          legs: buildSettlementLegs(sumGross, sumFee).map((l) => [
            l.account,
            l.amount.toString(),
          ]),
        });
        continue;
      }
    } else if (subset.kind === "ambiguous") {
      ambiguousCount++;
      exceptions.push({
        record: bank.externalId,
        kind: "bank",
        category: "ambiguous_bank_settlement",
        reason: subset.count === 0 ? "Payout subset search limit exceeded" : `Multiple payout combinations sum to bank credit ${bank.amountPaise}p`,
      });
      continue;
    }

    exceptions.push({
      record: bank.externalId,
      kind: "bank",
      category: "unmatched_bank",
      reason: `No corresponding payout report for bank entry ${bank.externalId} (ref ${bank.reference})`,
    });
  }

  // Remaining unmatched payouts without bank evidence
  for (const p of unmatchedPayouts) {
    if (!matchedPayoutIds.has(p.id) && (banksByRef.get(p.externalId)?.length ?? 0) === 0) {
      exceptions.push({
        record: p.externalId,
        kind: "payout",
        category: "missing_bank_settlement",
        reason: `No bank statement row found for payout ${p.externalId}`,
      });
    }
  }

  // Pass 9: Welford Streaming Z-Score Fee Anomaly Screening
  const feeAnomalies = detectFeeAnomalies(
    uniqueRows
      .filter((r) => r.kind === "payout")
      .map((r) => ({
        externalId: r.externalId,
        grossPaise: BigInt(r.amountPaise),
        feePaise: BigInt(r.feePaise),
      })),
  );
  for (const a of feeAnomalies) {
    exceptions.push({
      record: a.externalId,
      kind: "payout",
      category: "fee_bps_outlier",
      reason: `Effective fee ${a.feeBps} bps exceeds streaming Welford baseline (${a.meanBps} bps, z=${a.zScore})`,
    });
  }

  return { proposals, exceptions, ambiguousCount, summary };
}
