import { describe, expect, it } from "vitest";
import {
  boundedSubsetSum,
  parseCsvDocument,
  runDeterministicReconciliation,
  type EvidenceRecord,
} from "./index.js";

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
    ].join("\n");
    const parsed = parseCsvDocument(csv);
    expect(parsed.totalRows).toBe(3);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.errors).toHaveLength(2);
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
    expect(batchProp?.evidence).toEqual(["bank/NEFT-BATCH-1", "payout/SET-A", "payout/SET-B"]);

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

it("excludes date-inverted payments from M:N Edmonds-Karp allocation", () => {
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
