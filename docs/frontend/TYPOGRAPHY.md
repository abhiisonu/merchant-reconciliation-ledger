# Typography & Text Design Specification

Source: `apps/web/src/styles/tokens.css`, `apps/web/src/style.css`, `apps/web/src/styles/press.css`.

- **Font Stack**: Unified `@fontsource-variable/ibm-plex-sans` (`--font-sans`) across headings, body prose, and financial UI; `@fontsource-variable/jetbrains-mono` (`--font-mono`) for transaction references, ledger IDs, hashes, and CSV payloads (`tabular-nums slashed-zero` via `"tnum" 1, "zero" 1`).
- **4px Baseline & Type Scale**:
  - Page heading (`.page-title`): `clamp(24px, 2.2vw, 32px)` / `40px` line-height, weight `600`, tracking `-0.02em`.
  - Primary KPIs (`.statement strong`): `clamp(26px, 2.3vw, 36px)`, weight `600`, tracking `-0.025em`, `lining-nums tabular-nums`.
  - Section & card headings: `24px / 32px` and `18px / 24px`, weights `500–600`.
  - Body prose: `16px / 24px`, constrained to `max-width: 65ch` on explanatory subtitles/descriptions.
  - Operational UI, tables & navigation: `14px / 20px` (`--row-height: 40px` standard desktop), supporting metadata `13px / 20px`, status captions `12px / 16px`.
- **Accessibility**: Explicit contrast-checked foreground tokens (`WCAG 2.2 AA` verified via `axe-core` across Light, Dark, OLED, and Petrol themes) with zero reliance on color-only status cues.
