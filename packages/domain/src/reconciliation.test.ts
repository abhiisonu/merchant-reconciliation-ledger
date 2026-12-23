import { describe, expect, it } from "vitest";
import {
  boundedSubsetSum,
  MAX_PAISE,
  parseCsvDocument,
  runDeterministicReconciliation,
  type EvidenceRecord,
} from "./index.js";

function evidence(kind: EvidenceRecord["kind"], id: string, reference: string, amount: bigint): EvidenceRecord {
  return { kind, id, externalId: id, reference, amountPaise: amount.toString(), feePaise: "0", businessDate: "2026-12-01" };
}

it("surfaces remaining receipt balances after an immutable allocation decision",()=>{
  const rows=[evidence("payment","p1","order",400n), evidence("invoice","i2","order",400n)];
  const result=runDeterministicReconciliation(rows,new Map([["book/p1","approved"],["book/i2","approved"],["allocate/p1","approved"]]));
  expect(result.proposals).toEqual([]);
  expect(result.exceptions).toEqual(expect.arrayContaining([expect.objectContaining({record:"p1",category:"ambiguous_allocation",reason:expect.stringContaining("400p unallocated")})]));
});

it.each([[65, 65], [2, 255]])("holds %i payments and %i invoices for manual review", (payments, invoices) => {
  const rows = [
    ...Array.from({ length: payments }, (_, i) => evidence("payment", "p"+i, "order", 1n)),
    ...Array.from({ length: invoices }, (_, i) => evidence("invoice", "i"+i, "order", 2n)),
  ];
  const result = runDeterministicReconciliation(rows, new Map(rows.map(r => ["book/"+r.id, "approved"])));
  expect(result.proposals).toEqual([]);
  expect(result.ambiguousCount).toBe(payments);
  expect(result.exceptions[0]?.reason).toContain("manual allocation required");
});

it("withholds a batch whose net fits but whose gross would overflow a journal leg", () => {
  const rows = [
    evidence("payment", "p0", "ord0", MAX_PAISE),
    evidence("payment", "p1", "ord1", 1n),
    { ...evidence("payout", "s0", "p0", MAX_PAISE), feePaise: "1" },
    evidence("payout", "s1", "p1", 1n),
    evidence("bank", "batch", "unknown", MAX_PAISE),
  ];
  const result = runDeterministicReconciliation(rows, new Map([["book/p0", "approved"], ["book/p1", "approved"]]));
  expect(result.proposals).toEqual([]);
  expect(result.exceptions.find(e => e.kind === "bank")?.reason).toContain("maximum journal leg");
});

it("keeps rejected single and grouped settlements visible without releasing their credits", () => {
  const rows = [1n, 2n, 4n].flatMap((amount, i) => [
    evidence("payment", "p"+i, "order"+i, amount),
    evidence("payout", "s"+i, "p"+i, amount),
  ]);
  rows.push(evidence("bank", "direct", "s0", 1n), evidence("bank", "batch", "unknown", 6n));
  const result = runDeterministicReconciliation(rows, new Map([
    ["book/p0", "approved"], ["book/p1", "approved"], ["book/p2", "approved"],
    ["settle/s0", "rejected"], ["settle-batch/batch", "rejected"],
  ]));
  expect(result.proposals).toEqual([]);
  expect(result.exceptions.filter(e => e.kind === "bank").map(e => [e.record, e.category]))
    .toEqual([["direct", "rejected_settlement"], ["batch", "rejected_settlement"]]);
});

it("holds even a unique small batch when other credits exceed the cumulative subset state budget", () => {
  const rows = Array.from({ length: 20 }, (_, i) => {
    const amount = 1n << BigInt(i);
    return [evidence("payment", "p"+i, "order"+i, amount), evidence("payout", "s"+i, "p"+i, amount)];
  }).flat();
  const decided = new Map<string, string>(rows.map(r => ["book/"+r.id, "approved"]));
  rows.push(evidence("bank", "small", "unknown", 3n));
  for (let i = 0; i < 500; i++) rows.push(evidence("bank", "b"+i, "unknown", 2n ** 20n));
  for (const sequence of [rows, [...rows].reverse()]) {
    const result = runDeterministicReconciliation(sequence, decided);
    expect(result.proposals).toEqual([]);
    expect(result.exceptions.filter(e => e.category === "ambiguous_bank_settlement")).toHaveLength(501);
  }
});

describe("boundedSubsetSum", () => {
  it("finds a unique matching subset", () => {
    const res = boundedSubsetSum(
      [
        { id: "a", amount: 50000n },
        { id: "b", amount: 70000n },
        { id: "c", amount: 30000n },
      ],
      100000n,
    );
    expect(res.kind).toBe("unique");
    if (res.kind === "unique") {
      expect(res.subset.map((x) => x.id)).toEqual(["b", "c"]);
    }
  });

  it("detects ambiguous equal-sum combinations", () => {
    const res = boundedSubsetSum(
      [
        { id: "a", amount: 50000n },
        { id: "b", amount: 50000n },
      ],
      50000n,
    );
    expect(res.kind).toBe("ambiguous");
  });

  it("returns none when no subset matches", () => {
    const res = boundedSubsetSum(
      [
        { id: "a", amount: 40000n },
        { id: "b", amount: 50000n },
      ],
      100000n,
    );
    expect(res.kind).toBe("none");
  });
});

describe("parseCsvDocument", () => {
  it("parses valid rows and quarantines invalid ones", () => {
    const csv = [
      "\uFEFFkind,id,reference,date,amount_paise,fee_paise",
      "invoice,INV-1,ORD-1,2026-12-01,100000,0",
      "invoice,INV-BAD,ORD-1,2026-12-01,100000,500",
      "bank,BNK-1,SET-1,2026-02-30,100000,0",
      "bank,BNK-2,SET-2,0000-01-01,100000,0",
    ].join("\n");
    const parsed = parseCsvDocument(csv);
    expect(parsed.totalRows).toBe(4);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.errors).toHaveLength(3);
  });
});

describe("runDeterministicReconciliation", () => {
  it("handles exact, fee-aware, partial, and unmatched bank rows", () => {
    const rows: EvidenceRecord[] = [
      { id: "1", kind: "invoice", externalId: "INV-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "100000", feePaise: "0" },
      { id: "2", kind: "payment", externalId: "PAY-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "100000", feePaise: "0" },
      { id: "3", kind: "payout", externalId: "SET-1", reference: "PAY-1", businessDate: "2026-12-02", amountPaise: "100000", feePaise: "2000" },
      { id: "4", kind: "bank", externalId: "BNK-1", reference: "SET-1", businessDate: "2026-12-02", amountPaise: "98000", feePaise: "0" },
      { id: "5", kind: "bank", externalId: "BNK-2", reference: "ORPHAN", businessDate: "2026-12-02", amountPaise: "5000", feePaise: "0" },
    ];

    const decided = new Map<string, string>([
      ["book/1", "approved"],
      ["book/2", "approved"],
    ]);

    const res = runDeterministicReconciliation(rows, decided);
    expect(res.proposals.map((p) => p.key)).toEqual(["allocate/2", "settle/3"]);
    expect(res.proposals[0]!.ruleId).toBe("RX-ALLOC-EXACT");
    expect(res.proposals[1]!.ruleId).toBe("RX-SETTLE-FEE");
    expect(res.exceptions).toHaveLength(1);
    expect(res.exceptions[0]!.category).toBe("unmatched_bank");
  });

  it("solves N=16 subset-sum via Meet-in-the-Middle and matches grouped batch bank settlements", () => {
    const candidates = Array.from({ length: 16 }, (_, i) => ({
      id: `c-${i}`,
      amount: BigInt((i + 1) * 10000 + (i === 14 ? 77 : 0)),
    }));
    // Unique target requiring c-14 (150077) + c-0 (10000) = 160077
    const mitm = boundedSubsetSum(candidates, 160077n);
    expect(mitm.kind).toBe("unique");
    if (mitm.kind === "unique") {
      expect(mitm.subset.map((x) => x.id).sort()).toEqual(["c-0", "c-14"]);
    }

    // Grouped batch bank credit matching 2 payouts (98000 + 49000 = 147000)
    const rows: EvidenceRecord[] = [
      { id: "p1", kind: "payment", externalId: "PAY-A", reference: "ORD-A", businessDate: "2026-12-01", amountPaise: "100000", feePaise: "0" },
      { id: "p2", kind: "payment", externalId: "PAY-B", reference: "ORD-B", businessDate: "2026-12-01", amountPaise: "50000", feePaise: "0" },
      { id: "s1", kind: "payout", externalId: "SET-A", reference: "PAY-A", businessDate: "2026-12-02", amountPaise: "100000", feePaise: "2000" },
      { id: "s2", kind: "payout", externalId: "SET-B", reference: "PAY-B", businessDate: "2026-12-02", amountPaise: "50000", feePaise: "1000" },
      { id: "b1", kind: "bank", externalId: "NEFT-BATCH-1", reference: "BATCH-DEC02", businessDate: "2026-12-02", amountPaise: "147000", feePaise: "0" },
    ];
    const decided = new Map([
      ["book/p1", "approved"],
      ["book/p2", "approved"],
    ]);
    const batchRes = runDeterministicReconciliation(rows, decided);
    const batchProp = batchRes.proposals.find((p) => p.ruleId === "RX-SETTLE-BATCH-SUBSET");
    expect(batchProp).toBeDefined();
    expect(batchProp?.evidence).toEqual(["bank/NEFT-BATCH-1", "payout/SET-A", "payout/SET-B", "payment/PAY-A", "payment/PAY-B"]);

    const alternate = [
      ...rows,
      { ...rows[1]!, id: "p3", externalId: "PAY-C", amountPaise: "150000" },
      { ...rows[3]!, id: "s3", externalId: "SET-C", reference: "PAY-C", amountPaise: "150000", feePaise: "3000" },
      { ...rows[4]!, id: "b2", externalId: "NEFT-BATCH-2", amountPaise: "245000" },
    ];
    // 147000 can be either A+B or C, so A+C for 245000 cannot safely use A.
    const conflict = runDeterministicReconciliation(alternate, new Map([...decided, ["book/p3", "approved"]]));
    expect(conflict.exceptions.filter((e) => e.category === "ambiguous_bank_settlement")).toHaveLength(2);

    const singletons = [rows[0]!, rows[2]!,
      ...["b1", "b2"].map((id) => ({ ...rows[4]!, id, externalId: id, amountPaise: "98000" })),
    ];
    const manual = runDeterministicReconciliation(singletons, decided);
    expect(manual.proposals).toEqual([]);
    expect(manual.exceptions.filter((e) => e.category === "unmatched_bank")).toHaveLength(2);

    // Each credit in isolation is a unique match, but both claim the same receipts.
    const competing = [...rows, { ...rows[4]!, id: "b2", externalId: "NEFT-BATCH-2" }];
    for (const sequence of [competing, [...competing].reverse()]) {
      const result = runDeterministicReconciliation(sequence, decided);
      expect(result.proposals.filter((p) => p.key.startsWith("settle-batch/"))).toEqual([]);
      expect(result.exceptions.filter((e) => e.category === "ambiguous_bank_settlement")
        .map((e) => e.record).sort()).toEqual(["NEFT-BATCH-1", "NEFT-BATCH-2"]);
    }
  });
});

it("preserves mixed-case payment and payout IDs across settlement links", () => {
  const {validRows} = parseCsvDocument([
    "kind,id,reference,date,amount_paise,fee_paise",
    "payment,Pay-x,order-b,2026-12-01,900,0",
    "payout,Set-y,Pay-x,2026-12-02,900,20",
    "bank,Credit-z,Set-y,2026-12-03,880,0",
  ].join("\n"));
  expect(validRows.map(row=>row.reference)).toEqual(["ORDER-B","Pay-x","Set-y"]);
});

it("settles payouts for already-allocated payments using grossAmountPaise", () => {
  const rows: EvidenceRecord[] = [
    { id: "p1", kind: "payment", externalId: "PAY-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "0", grossAmountPaise: "10000", feePaise: "0" },
    { id: "po1", kind: "payout", externalId: "PO-1", reference: "PAY-1", businessDate: "2026-12-02", amountPaise: "10000", feePaise: "200" },
    { id: "b1", kind: "bank", externalId: "BNK-1", reference: "PO-1", businessDate: "2026-12-03", amountPaise: "9800", feePaise: "0" },
  ];
  const decided = new Map([["book/p1", "approved"]]);
  const res = runDeterministicReconciliation(rows, decided);
  expect(res.exceptions).toHaveLength(0);
  expect(res.proposals.map((p) => p.key)).toEqual(["settle/po1"]);
});

it("excludes date-inverted payments from many-to-many allocation", () => {
  const rows: EvidenceRecord[] = [
    { id: "i1", kind: "invoice", externalId: "INV-1", reference: "REF-1", businessDate: "2026-12-01", amountPaise: "1000", feePaise: "0" },
    { id: "p1", kind: "payment", externalId: "PAY-1", reference: "REF-1", businessDate: "2026-12-02", amountPaise: "1000", feePaise: "0" },
    { id: "i2", kind: "invoice", externalId: "INV-2", reference: "REF-1", businessDate: "2026-12-10", amountPaise: "2000", feePaise: "0" },
    { id: "p2", kind: "payment", externalId: "PAY-2", reference: "REF-1", businessDate: "2026-12-11", amountPaise: "2000", feePaise: "0" },
  ];
  const decided = new Map([
    ["book/i1", "approved"],
    ["book/p1", "approved"],
    ["book/i2", "approved"],
    ["book/p2", "approved"],
  ]);
  const res = runDeterministicReconciliation(rows, decided);
  expect(res.exceptions.some((e) => e.record === "PAY-1" && e.category === "date_inversion")).toBe(true);
  expect(res.proposals.some((p) => p.key.startsWith("allocate-flow/p1/"))).toBe(false);
});

it("withholds every grouped claim when the global search budget is exhausted", () => {
  const rows: EvidenceRecord[] = [];
  for (let i = 0; i < 1001; i++) {
    const base = { businessDate: "2026-12-01", amountPaise: "10000", feePaise: "0" };
    rows.push(
      { ...base, kind: "payment", id: "p"+i, externalId: "P"+i, reference: "O"+i },
      { ...base, kind: "payout", id: "s"+i, externalId: "S"+i, reference: "P"+i },
      { ...base, kind: "bank", id: "b"+i, externalId: "B"+i, reference: "U"+i, amountPaise: "20000" },
    );
  }
  const result = runDeterministicReconciliation(rows, new Map());
  expect(result.exceptions.filter(e => e.reason === "Payout subset search limit exceeded")).toHaveLength(1001);
  expect(result.proposals.some(p => p.key.startsWith("settle-batch/"))).toBe(false);
});

it("skips case-variant duplicate_external_id rows so totals and proposals are not doubled", () => {
  const rows: EvidenceRecord[] = [
    { id: "i1", kind: "invoice", externalId: "INV-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "10000", feePaise: "0" },
    { id: "p1", kind: "payment", externalId: "PAY-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "10000", feePaise: "0" },
    { id: "p2", kind: "payment", externalId: "pay-1", reference: "ORD-1", businessDate: "2026-12-01", amountPaise: "10000", feePaise: "0" },
  ];
  const res = runDeterministicReconciliation(rows, new Map([["book/i1", "approved"], ["book/p1", "approved"]]));
  expect(res.exceptions.filter((e) => e.category === "duplicate_external_id")).toHaveLength(1);
  expect(res.proposals.filter((p) => p.key === "book/p2")).toHaveLength(0);
  expect(res.proposals.map((p) => p.key)).toEqual(["allocate/p1"]);
});


it("matches only the complete explicitly identified transfer group", () => {
  const rows = [
    evidence("payment", "p1", "o1", 100n),
    evidence("payment", "p2", "o2", 60n),
    evidence("payment", "p3", "o3", 40n),
    evidence("payout", "UTR_BANK123456--p1", "p1", 100n),
    evidence("payout", "UTR_BANK123456--p2", "p2", 60n),
    evidence("payout", "UTR_OTHER12345--p3", "p3", 40n),
    evidence("bank", "b1", "BANK123456", 160n),
    evidence("bank", "b2", "UNKNOWN", 40n),
  ];
  const decided = new Map(["p1","p2","p3"].map(id => ["book/"+id,"approved"]));
  const result = runDeterministicReconciliation(rows, decided);
  expect(result.proposals.filter(p => p.key.startsWith("settle-batch/"))).toHaveLength(1);
  expect(result.proposals[0]?.evidence).toContain("bank/b1");
  expect(result.exceptions.some(e => e.record === "b2")).toBe(true);
  const partial = rows.map(r => r.id === "b1" ? {...r,amountPaise:"100"} : r);
  expect(runDeterministicReconciliation(partial,decided).proposals).toEqual([]);
});
