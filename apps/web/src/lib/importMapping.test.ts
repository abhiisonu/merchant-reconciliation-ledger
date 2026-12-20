import { describe, expect, it } from "vitest";
import { canonicalCsv, header, layout } from "./importMapping.js";

describe("evidence mapping", () => {
  const bank =
    "UTR\tValue Date\tReference No.\tCredit Amount\tCurrency\r\n0001\t2026-12-01\tRef-A\t90071992547409.93\tINR";
  const bankMap = {
    ...layout(bank)!.mapping,
    kind: "=bank",
    fee: "=0",
    amountUnit: "inr",
  };

  it("preserves original canonical text and leaves quarantine to the server", () => {
    const csv = "\uFEFF" + header + "\r\ninvoice,I1,R1,2026-12-01,100,0\r\nbad row\r\n";
    expect(canonicalCsv(csv)).toBe(csv);
  });
  it("maps a TSV without rounding or altering identifiers", () => {
    expect(canonicalCsv(bank, bankMap)).toBe(
      header + "\nbank,0001,Ref-A,2026-12-01,9007199254740993,0",
    );
  });
  it("handles quoted CSV, a comma and escaped quotes in an unused column, and independent money units", () => {
    const csv =
      '"Amount (INR)",Type,Reference,ID,Date,Fee Paise,Note\n"123.4",PAYOUT,Ref-1,ID-01,2026-12-01,7,"Hello, ""merchant"""';
    expect(canonicalCsv(csv)).toBe(header + "\npayout,ID-01,Ref-1,2026-12-01,12340,7");
  });
  it("maps JSON using record keys across different key orders and preserves exact money lexemes", () => {
    const json = `\uFEFF[
      {"type":"PAYOUT","id":"0001","ref":"Ref-1","date":"2026-12-01","amount_inr":90071992547409.93,"fee_paise":7},
      {"fee_paise":"0","amount_inr":"2.50","date":"2026-12-02","ref":"Ref-2","id":"0002","type":"invoice"}
    ]`;
    expect(canonicalCsv(json)).toBe(
      header +
        "\npayout,0001,Ref-1,2026-12-01,9007199254740993,7" +
        "\ninvoice,0002,Ref-2,2026-12-02,250,0",
    );
  });
  it("validates JSON numeric syntax and bounds without trusting floating-point conversion", () => {
    const record = (amount: string, currency = "INR") =>
      `[{"kind":"bank","id":"B1","reference":"R1","date":"2026-12-01","amount_paise":${amount},"fee_paise":0,"currency":"${currency}"}]`;
    expect(canonicalCsv(record("9223372036854775807"))).toContain("9223372036854775807");
    expect(() => canonicalCsv(record("9223372036854775808"))).toThrow(/paise limit/);
    expect(() => canonicalCsv(record("1e3"))).toThrow(/integer paise/);
    expect(() => canonicalCsv(record("1", "USD"))).toThrow(/Only INR/);
  });
  it.each([
    ["{}", /JSON array/],
    ["[]", /JSON array/],
    ["[{]", /valid JSON/],
    ["[1]", /must be an object/],
    ['[{"a":{"b":1}}]', /flat values/],
    ['[{"a":"line\\nbreak"}]', /line breaks/],
  ])("refuses unsupported JSON %s", (json, message) => {
    expect(() => layout(json)).toThrow(message);
  });
  it("requires explicit units and distinct source columns", () => {
    expect(() => canonicalCsv(bank, { ...bankMap, amountUnit: "" })).toThrow(/unit/);
    expect(() => canonicalCsv(bank, { ...bankMap, reference: "0" })).toThrow(/different/);
  });
  it("rejects ambiguous, non-INR and malformed input", () => {
    for (const raw of [
      bank.replace("Credit Amount", "Debit Amount"),
      bank.replace("Credit Amount", "Credit Amount USD"),
      bank.replace("Credit Amount", "UTR"),
      bank.replace("INR", "EUR"),
      bank.replace("Ref-A", "Ref,A"),
      bank.replace("0001", '"0001'),
      bank.replace("0001", "a\tb"),
      bank.replace("0001", "\0"),
    ])
      expect(() => canonicalCsv(raw, bankMap)).toThrow();
  });
  it.each(["-10", "1.001", "1e5", "100,30", "92233720368547758.08", "", "£12"])(
    "refuses unsafe amount %s",
    (amount) => {
      expect(() => canonicalCsv(bank.replace("90071992547409.93", amount), bankMap)).toThrow();
    },
  );
  it("enforces limits", () => {
    expect(() => canonicalCsv(bank + "a".repeat(2000000), bankMap)).toThrow(/2 MB/);
    expect(() => canonicalCsv(bank + "\na".repeat(5000), bankMap)).toThrow(/5,000/);
    expect(() => layout("abc,".repeat(64) + "xyz")).toThrow(/64/);
  });
});

it("rejects duplicate JSON members including escaped key aliases", () => {
  expect(() => layout('[{"amount":"300","\\u0061mount":"1"}]')).toThrow(/duplicate JSON keys/);
  expect(() => layout('[{"id":"I1","reference":"R1","date":"2026-12-01","amount":"300","note":"ref: \\"a:b\\""}]')).not.toThrow();
});
