export const themes = ["petrol", "oled"] as const;
export type ThemePreference = (typeof themes)[number];
export const themeNames = { petrol: "Petrol", oled: "OLED" };

export function nextTheme(current: ThemePreference): ThemePreference {
  return current === "oled" ? "petrol" : "oled";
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
  theme: "petrol",
  density: "comfortable",
  sidebarCollapsed: false,
};

function migrateTheme(value: unknown): ThemePreference {
  return value === "oled" || value === "dark" ? "oled" : "petrol";
}

export function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return { ...DEFAULT_PREFS, theme: migrateTheme(localStorage.getItem(LEGACY_THEME_KEY)) };
    }
    const parsed = JSON.parse(raw);
    return {
      theme: migrateTheme(parsed?.theme),
      density: parsed?.density === "compact" ? "compact" : "comfortable",
      sidebarCollapsed: parsed?.sidebarCollapsed === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePreferences(prefs: UiPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage restriction
  }
}

export function applyUiAttributes(prefs: UiPreferences) {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.density = prefs.density;
  document.querySelector('meta[name="theme-color"]')?.setAttribute(
    "content", prefs.theme === "oled" ? "#000000" : "#162624",
  );
}
