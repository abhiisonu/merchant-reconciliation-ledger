export const themes = ["system", "light", "dark", "oled", "petrol"] as const;
export type ThemePreference = (typeof themes)[number];
export type EffectiveTheme = Exclude<ThemePreference, "system">;
export const themeNames = {system:"System", light:"Light", dark:"Dark", oled:"OLED", petrol:"Petrol"};
export function nextTheme(current: EffectiveTheme): EffectiveTheme {
  return current === "light" ? "dark" : current === "dark" ? "oled" : current === "oled" ? "petrol" : "light";
}
export type DensityPreference = "comfortable" | "compact";

export interface UiPreferences {
  theme: ThemePreference;
  density: DensityPreference;
  sidebarCollapsed: boolean;
}

const PREFS_KEY = "rx-ui-prefs-v1";
const LEGACY_THEME_KEY = "rx-theme";

const DEFAULT_PREFS: UiPreferences = {
  theme: "system",
  density: "comfortable",
  sidebarCollapsed: false,
};

export function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UiPreferences>;
      return {
        theme:
          parsed.theme && themes.includes(parsed.theme)
            ? parsed.theme
            : DEFAULT_PREFS.theme,
        density:
          parsed.density === "compact" || parsed.density === "comfortable"
            ? parsed.density
            : DEFAULT_PREFS.density,
        sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      };
    }
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === "light" || legacy === "dark") {
      return { ...DEFAULT_PREFS, theme: legacy };
    }
  } catch {
    // ignore storage restriction
  }
  return DEFAULT_PREFS;
}

export function savePreferences(prefs: UiPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage restriction
  }
}

export function resolveEffectiveTheme(pref: ThemePreference): EffectiveTheme {
  if (pref !== "system") return pref;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function applyUiAttributes(prefs: UiPreferences): EffectiveTheme {
  const effective = resolveEffectiveTheme(prefs.theme);
  const root = document.documentElement;
  root.dataset.theme = effective;
  root.dataset.themePref = prefs.theme;
  root.dataset.density = prefs.density;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute(
      "content",
      effective === "oled" ? "#000000" : effective === "petrol" ? "#162624" : effective === "dark" ? "#11141f" : "#f2f4f7",
    );
  }
  return effective;
}
