import { describe, expect, it } from "vitest";
import { buildUrl, parseRoute } from "./router.js";

describe("URL history router", () => {
  it("parses valid view and query parameters and falls back safely on invalid views", () => {
    expect(parseRoute("")).toEqual({
      view: "dashboard",
      subtab: undefined,
      status: undefined,
      search: undefined,
    });

    expect(parseRoute("?view=subledger&subtab=payments&q=PAY-001")).toEqual({
      view: "subledger",
      subtab: "payments",
      status: undefined,
      search: "PAY-001",
    });

    expect(parseRoute("?view=__proto__")).toEqual({
      view: "dashboard",
      subtab: undefined,
      status: undefined,
      search: undefined,
    });
  });

  it("serializes shareable routes cleanly without redundant default parameters", () => {
    expect(buildUrl({ view: "dashboard" })).toBe("/");
    expect(buildUrl({ view: "reconciliation" })).toBe("/?view=reconciliation");
    expect(buildUrl({ view: "subledger", subtab: "invoices", search: "INV-2026" })).toBe(
      "/?view=subledger&subtab=invoices&q=INV-2026",
    );
  });
});
