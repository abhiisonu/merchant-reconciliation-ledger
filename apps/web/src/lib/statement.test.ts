import { expect, it } from "vitest";
import { creditBalance, difference, journalTotals } from "./statement.js";

it("preserves the direction of a net revenue debit", () => {
  expect(creditBalance("-22300")).toBe("22300");
  expect(creditBalance("321")).toBe("-321");
  expect(creditBalance("0")).toBe("0");
});
it("keeps overposted and underposted differences signed to the paise", () => {
  expect(difference("9007199254740993", "9007199254740992")).toBe("1");
  expect(difference("109", "110")).toBe("-1");
  expect(difference("99", "99")).toBe("0");
});

it("checks journal columns separately, including fee splits and empty drafts", () => {
  expect(journalTotals([["Bank","985"],["Fees","15"],["Clearing","-1000"]]))
    .toEqual({debit:1000n,credit:1000n,balanced:true});
  expect(journalTotals([["Bank","999"],["Clearing","-1000"]]).balanced).toBe(false);
  expect(journalTotals([]).balanced).toBe(false);
});
