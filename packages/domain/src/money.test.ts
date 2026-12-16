import { describe, expect, it } from "vitest";
import { formatInr, MAX_PAISE, paiseJson, parseInr, parsePaise } from "./index.js";

describe("exact INR", () => {
  it("parses and formats without Number", () => {
    expect(parseInr("10000.00")).toBe(1_000_000n);
    expect(formatInr(1_000_000n)).toBe("10000.00");
    expect(paiseJson(MAX_PAISE)).toBe("9223372036854775807");
  });
  it("rejects unsafe input", () => {
    for (const value of ["1.2", "-1.00", "01.00", "1e3", "1.001"]) {
      expect(() => parseInr(value)).toThrow();
    }
    expect(() => parsePaise("9223372036854775808")).toThrow(RangeError);
  });
});
