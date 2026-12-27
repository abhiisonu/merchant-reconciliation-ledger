import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreferences, nextTheme, themes } from "./preferences.js";

describe("UI preferences", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers only Petrol and OLED and toggles between them", () => {
    expect(themes).toEqual(["petrol", "oled"]);
    expect(nextTheme("oled")).toBe("petrol");
    expect(nextTheme("petrol")).toBe("oled");
  });

  it.each([
    ["dark", "oled"], ["oled", "oled"], ["light", "petrol"],
    ["petrol", "petrol"], ["system", "petrol"], ["unknown", "petrol"],
  ])("loads %s as %s while preserving layout preferences", (saved, theme) => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ theme: saved, density: "compact", sidebarCollapsed: true }),
    });
    expect(loadPreferences()).toEqual({ theme, density: "compact", sidebarCollapsed: true });
  });

  it("migrates the legacy dark preference", () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "rx-theme" ? "dark" : null });
    expect(loadPreferences().theme).toBe("oled");
  });

  it("defaults to Petrol when storage is unavailable or malformed", () => {
    vi.stubGlobal("localStorage", { getItem: () => "invalid" });
    expect(loadPreferences().theme).toBe("petrol");
    vi.stubGlobal("localStorage", undefined);
    expect(loadPreferences().theme).toBe("petrol");
  });
});
