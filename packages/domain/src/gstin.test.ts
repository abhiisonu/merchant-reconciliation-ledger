import { describe, expect, it } from "vitest";
import { computeGstinCheckDigit, extractGstinsFromText, validateGstin } from "./gstin.js";

describe("Indian GSTIN validation & extraction", () => {
  it("computes valid mod-36 check digits and validates GSTINs", () => {
    const prefix = "29ABCDE1234F1Z";
    const check = computeGstinCheckDigit(prefix);
    const valid = `${prefix}${check}`;
    expect(validateGstin(valid)).toEqual({
      gstin: valid,
      valid: true,
      stateCode: "29",
    });

    const corrupted = `${prefix}${check === "0" ? "1" : "0"}`;
    expect(validateGstin(corrupted).valid).toBe(false);
    expect(validateGstin(corrupted).reason).toContain("Checksum mismatch");
  });

  it("extracts unique GSTIN candidates from OCR text", () => {
    const g1 = `27AABCU9603R1Z${computeGstinCheckDigit("27AABCU9603R1Z")}`;
    const text = `Supplier GSTIN: ${g1}\nBill To GSTIN ${g1} Total INR 1000.00`;
    const found = extractGstinsFromText(text);
    expect(found).toHaveLength(1);
    expect(found[0]!.valid).toBe(true);
    expect(found[0]!.stateCode).toBe("27");
  });
});
