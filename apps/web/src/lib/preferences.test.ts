import { describe, expect, it } from "vitest";
import { resolveEffectiveTheme } from "./preferences.js";

describe("UI preference helpers", () => {
  it("honors explicit light and dark overrides", () => {
    expect(resolveEffectiveTheme("light")).toBe("light");
    expect(resolveEffectiveTheme("dark")).toBe("dark");
  });

  it("falls back deterministically for system theme outside a browser context", () => {
    expect(resolveEffectiveTheme("system")).toBe("light");
  });
});
