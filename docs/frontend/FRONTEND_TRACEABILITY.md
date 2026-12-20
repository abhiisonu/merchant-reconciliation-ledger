# Frontend Reinvention Traceability & Scorecard — Atelier Meridian

> **Historical record:** Captures an earlier visual iteration; current live styling is Institutional Petrol (`apps/web/src/styles/tokens.css`).

| Area | Status | Verification Evidence |
| --- | --- | --- |
| 3 Interactive Concepts & Atelier Evolution | VERIFIED | `docs/frontend/concepts/concept-{a,b,c}*.html`, `CONCEPTS_AND_RATIONALE.md`, Atelier Meridian captures |
| Atelier Meridian Palette, Blur & Micro-Grain | VERIFIED | `tokens.css`, `style.css` (Mulberry/Brass/Veridian light + Obsidian/Rose-Copper dark, `20px` blur, specular bevels) |
| Floating Two-Tier Studio Deck & Routing | VERIFIED | `main.tsx`, `router.{ts,test.ts}` (reload & `goBack()` on `?view=reconciliation`, all 11 `.nav-btn` visible) |
| Global Search & Command Palette | VERIFIED | `CommandPalette.tsx`, debounced `AbortController` search (`4` hits on `"INV-"`) |
| Executive Atrium & Clearing Meridian Flow | VERIFIED | `DashboardView.tsx`, `.atrium-hero`, proportional 3-stage pipeline meters, `Credits.tsx`, `CashflowChart.tsx` |
| Reconciliation Workbench & 3-Node Chain | VERIFIED | `ReconciliationView.tsx` (`j`/`k`/`Arrow` keys, aligned single-row actions, `0` axe violations) |
| Virtual Financial Table System | VERIFIED | `VirtualTable.tsx` (`BigInt`/string sort, dynamic density `36/44px`, stable row keys) |
| Backlit Document Studio & OCR Triage | VERIFIED | `DocumentReview.tsx`, `documents.css` (`Zoom 75-200%`, `Rotate 90°`, `<70%` triage, `documents.spec.mjs`) |
| CSV/XLSX Import & Batch Rollback UX | VERIFIED | `ImportView.tsx`, `xlsx.test.ts` (2/2), `importMapping.test.ts` (21/21), live rollback |
| Sticky-Rail Settings, Identity & MFA | VERIFIED | `LoginScreen.tsx`, `SettingsView.tsx`, `IdentityLifecycle.tsx`, `browser.spec.mjs` |
| Pass 1 + Pass 2 Critique & UX Evaluation | VERIFIED | `INDEPENDENT_UX_REVIEW.md`, `VISUAL_VERIFICATION.md`, `11/11` tabs `0` axe violations |
| Performance, Memory & Multi-Browser Compatibility | VERIFIED | `93.66 kB` gzip entry JS, `CLS 0`, `14.9 MB` warm heap, `0px` mobile overflow, Edge/Firefox/WebKit |

**Explicit Remaining Environmental Boundaries**: Native macOS/iOS Safari hardware & live human usability sessions cannot be executed locally on Windows 11.
