import { describe, expect, it } from "vitest";
import {
  convertIndianExportCsv,
  convertRazorpayApiExport,
  detectIndianFormat,
  extractUtrFromNarration,
  normalizeIndianDate,
  parseInrToPaise,
} from "./indianFormats.js";

describe("indianFormats", () => {
  it("parses Indian INR amounts strictly as integer paise", () => {
    expect(parseInrToPaise("₹1,23,456.78")).toBe(12345678n);
    expect(parseInrToPaise("Rs. 9,800")).toBe(980000n);
    expect(parseInrToPaise("100.5")).toBe(10050n);
    expect(parseInrToPaise("invalid")).toBeNull();
    expect(parseInrToPaise("-50.00")).toBeNull();
  });

  it("normalizes common Indian date formats to ISO YYYY-MM-DD", () => {
    expect(normalizeIndianDate("2026-12-01")).toBe("2026-12-01");
    expect(normalizeIndianDate("2026-12-01T14:30:00+05:30")).toBe("2026-12-01");
    expect(normalizeIndianDate("05/12/2026")).toBe("2026-12-05");
    expect(normalizeIndianDate("05-12-26")).toBe("2026-12-05");
    expect(normalizeIndianDate("05 Dec 2026")).toBe("2026-12-05");
    expect(normalizeIndianDate("05-Dec-26")).toBe("2026-12-05");
  });

  it("extracts UTRs and references from Indian bank narrations", () => {
    expect(extractUtrFromNarration("NEFT CR-UTIB0000123-HDFCN263541234567-RAZORPAY")).toBe("HDFCN263541234567");
    expect(extractUtrFromNarration("IMPS/435512345678/MERCHANT")).toBe("435512345678");
    expect(extractUtrFromNarration("UPI/435598765432/customer@okaxis")).toBe("435598765432");
    expect(extractUtrFromNarration("RZP payout set_ABC123def456")).toBe("set_ABC123def456");
  });

  it("converts Razorpay settlement CSV combining fee + GST tax into fee_paise", () => {
    const csv = [
      "entity_id,type,order_id,settlement_id,settlement_utr,created_at,amount,fee,tax",
      "pay_RZP001,payment,order_901,set_001,UTR9988776655,02/12/2026,10000.00,200.00,36.00",
      "rfnd_001,refund,order_901,set_002,UTR9988776656,03/12/2026,500.00,0,0",
    ].join("\n");
    expect(detectIndianFormat(csv)).toBe("razorpay-settlement");
    const result = convertIndianExportCsv(csv);
    expect(result).not.toBeNull();
    expect(result!.convertedRows).toBe(2);
    expect(result!.skippedRows).toBe(1);
    expect(result!.csv.split("\n")).toEqual([
      "kind,id,reference,date,amount_paise,fee_paise",
      "payment,pay_RZP001,order_901,2026-12-02,1000000,0",
      "payout,UTR_UTR9988776655--pay_RZP001,pay_RZP001,2026-12-02,1000000,23600",
    ]);
  });

  it("converts HDFC-style bank statement CSV with preamble rows and credit extraction", () => {
    const csv = [
      "Statement From : 01/12/2026 To : 05/12/2026",
      "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      '02/12/2026,NEFT CR-HDFCN263541234567-RAZORPAY,HDFCN263541234567,02/12/2026,,"9,764.00","1,09,764.00"',
      "03/12/2026,ATM CASH WITHDRAWAL,ATM123,03/12/2026,500.00,,109264.00",
    ].join("\n");
    expect(detectIndianFormat(csv)).toBe("indian-bank-statement");
    const result = convertIndianExportCsv(csv);
    expect(result).not.toBeNull();
    expect(result!.convertedRows).toBe(1);
    expect(result!.skippedRows).toBe(1);
    expect(result!.csv.split("\n")).toEqual([
      "kind,id,reference,date,amount_paise,fee_paise",
      "bank,HDFCN263541234567,HDFCN263541234567,2026-12-02,976400,0",
    ]);
  });
});

it("uses documented paise and settlement timestamps, with tax reconciled against credit", () => {
  const payment = {entity_id:"pay_TEST", type:"payment", order_id:"order_TEST",
    settlement_id:"setl_TEST", settlement_utr:"BANK123456", created_at:1764527400,
    settled_at:1764700200, amount:100000, fee:2360, tax:360, credit:97640, debit:0,
    currency:"INR", settled:true, on_hold:false};
  const source = (items: unknown[]) => JSON.stringify({entity:"collection",count:items.length,items});
  const result = convertRazorpayApiExport(source([payment]))!;
  expect(result.convertedRows).toBe(2);
  expect(result.csv).toContain("100000,2360");
  const refund = {...payment,entity_id:"rfnd_TEST",type:"refund"};
  expect(convertRazorpayApiExport(source([payment,refund]))?.convertedRows).toBe(0);
  expect(convertRazorpayApiExport(source([{...payment,currency:"USD"}]))?.convertedRows).toBe(0);
  expect(convertRazorpayApiExport(source([{...payment,credit:99000}]))?.convertedRows).toBe(0);
});

it("rejects malformed monetary grouping and does not invent bank references", () => {
  expect(parseInrToPaise("1,2,34.56")).toBeNull();
  const csv = "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.\n01/12/2026,UNKNOWN,,0,500.00";
  expect(convertIndianExportCsv(csv)?.convertedRows).toBe(0);
});
