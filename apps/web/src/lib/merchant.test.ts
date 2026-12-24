import { expect, it } from "vitest";
import { parseInrPaise, todayInIndia } from "./merchant.js";

it("changes the booking date at midnight in India", () => {
  expect(todayInIndia(new Date("2026-01-31T18:29:59Z"))).toBe("2026-01-31");
  expect(todayInIndia(new Date("2026-01-31T18:30:00Z"))).toBe("2026-02-01");
});

it("converts rupees to exact paise and rejects excess precision", () => {
  expect(parseInrPaise("1.1")).toBe(110);
  expect(parseInrPaise("0.01")).toBe(1);
  expect(parseInrPaise("99999999.99")).toBe(9999999999);
  for (const invalid of ["1.001", "-1", "1e3", "100000000"]) {
    expect(() => parseInrPaise(invalid)).toThrow();
  }
});
