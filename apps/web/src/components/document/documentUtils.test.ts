import { expect, it } from "vitest";
import { blank, extractFieldsFromWords, invoiceAmount, validInvoice, type Page } from "./documentUtils.js";

function words(...lines: string[]): Page["words"] {
  return lines.flatMap((text, index) => text.split(" ").map(token => ({
    line: String(index), text: token, confidence: 90, box: [0, 0, 10, 10] as const,
  })));
}

it("recognizes complete totals and skips headings, subtotals and other prices", () => {
  const page = words("Invoice INV-42 Order OR-42", "2024-02-29", "INR 500",
    "Subtotal 50", "Grand Total: ₹1,23,456.78");
  const form = extractFieldsFromWords(page, blank);
  expect(form).toEqual({ id: "INV-42", reference: "OR-42", date: "2024-02-29", amount: "123456.78" });
  expect(validInvoice(form)).toBe(true);
  expect(validInvoice({ ...form, date: "2025-02-29" })).toBe(false);
  expect(validInvoice({ ...form, amount: "₹1,23,456.78" })).toBe(false);
  const edited = { id: "A", reference: "B", date: "2026-01-01", amount: "12.34" };
  expect(extractFieldsFromWords(page, edited)).toEqual(edited);
  expect(invoiceAmount("Rs. 1,234,567.89")).toBe("1234567.89");
});

it("leaves conflicting or incomplete suggestions blank", () => {
  const page = words("Invoice", "Order", "INV-1 INV-2", "2026-02-31", "Total 42", "Total 43");
  expect(extractFieldsFromWords(page, blank)).toEqual(blank);
});

it.each(["-500", "(500)", "1O0", "$1", "1.002", "7,12", "1 000", "1e3", "0", "42 USD"])(
  "does not convert ambiguous OCR amount %s into a positive invoice", value => {
    expect(invoiceAmount(value)).toBe("");
    expect(extractFieldsFromWords(words("Total " + value), blank).amount).toBe("");
  },
);
