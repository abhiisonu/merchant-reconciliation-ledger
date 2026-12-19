import { describe, expect, it } from "vitest";
import { resolveEffectiveTheme, nextTheme } from "./preferences.js";

describe("UI preference helpers", () => {
  it("honors explicit light and dark overrides", () => {
    expect(resolveEffectiveTheme("light")).toBe("light");
    expect(resolveEffectiveTheme("dark")).toBe("dark");
  });

  it("preserves OLED and Petrol as separate choices and cycles back to light", () => {
    expect(resolveEffectiveTheme("oled")).toBe("oled");
    expect(resolveEffectiveTheme("petrol")).toBe("petrol");
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("oled");
    expect(nextTheme("oled")).toBe("petrol");
    expect(nextTheme("petrol")).toBe("light");
  });

  it("falls back deterministically for system theme outside a browser context", () => {
    expect(resolveEffectiveTheme("system")).toBe("light");
  });
});
