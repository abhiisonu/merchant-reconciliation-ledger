import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { convertIndianExportCsv } from "./indianFormats.js";
import { parseCsvDocument, runDeterministicReconciliation } from "../../../../packages/domain/src/index.js";

describe("merchant settlement fixture", () => {
  it("reconciles payment portions to one bank credit and preserves the unmatched credit", () => {
    const fixture = (name: string) => readFileSync(new URL("../../../../fixtures/" + name, import.meta.url), "utf8");
    const gateway = convertIndianExportCsv(fixture("gateway-settlement-example.csv"))!;
    const bank = convertIndianExportCsv(fixture("bank-statement-example.csv"))!;
    const csv = gateway.csv + "\n" + bank.csv.split("\n").slice(1).join("\n");
    const parsed = parseCsvDocument(csv);
    expect(parsed.errors).toEqual([]);
    const rows = parsed.validRows.map(r => ({ ...r, id: r.kind + "/" + r.externalId }));
    const decided = new Map(rows.filter(r => r.kind === "payment").map(r => [`book/${r.id}`, "approved"]));
    const result = runDeterministicReconciliation(rows, decided);
    const settlement = result.proposals.find(p => p.ruleId === "RX-SETTLE-BATCH-SUBSET")!;
    expect(settlement.legs).toContainEqual(["Bank", "1464600"]);
    expect(settlement.legs).toContainEqual(["Processing fees", "35400"]);
    expect(result.exceptions.some(e => e.record === "HDFCN263541234568")).toBe(true);
  });
});
