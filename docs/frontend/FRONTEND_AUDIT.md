# RupeeTrace Frontend Forensic Audit & Baseline (Pre-Overhaul)

Captured on the live production container (`http://127.0.0.1:8080`, Edge/Chromium 1440×960 desktop & 390×844 mobile) prior to frontend overhaul edits.

## 1. Quantitative Baseline Measurements

| Metric | Baseline Measurement | Target / Budget |
| --- | --- | --- |
| Initial JS Bundle (`index-*.js`) | `289.84 kB` (`90.65 kB` gzip) | `< 150 kB` gzip (preserve `~90 kB`) |
| Main CSS (`index-*.css`) | `35.19 kB` (`9.72 kB` gzip) | `< 35 kB` gzip |
| Largest Lazy Chunk (`VirtualTable`) | `42.08 kB` (`12.12 kB` gzip) | `< 25 kB` gzip |
| Runtime Console / HTTP Errors (11 routes) | `0` console, `0` HTTP `>= 400` | `0` |
| Automated `axe-core` WCAG 2.1 AA Violations | `0` across all 11 tabs | `0` (light & dark) |
| Desktop / Mobile Horizontal Overflow (`390px`) | `0 px` | `0 px` |
| Body Computed Typography | `15px "Inter Variable"` | `14px–15px` systematic scale |

## 2. Structural, UX & Visual Deficiencies Identified by Visual & Source Inspection

1. **No URL Routing or Browser History Support (`apps/web/src/main.tsx`)**: Navigation state (`tab`), sub-tabs, and search filters live strictly in ephemeral React state. Reloading resets the operator to Overview; browser Back/Forward does not work; deep links cannot be shared.
2. **Cramped Mobile Navigation (`390px` viewport)**: The sidebar flattens into an unlabelled horizontal strip that clips nav labels mid-word (e.g., `"Overview | Reco"` in `mobile-0-dark.png`) above an already multi-row topbar and header button cluster. Needs an accessible mobile navigation drawer + clean responsive action grouping.
3. **No System Theme Tracking / Collapsible Sidebar / Workspace Switcher / Notification Feed**: Theme selection ignores OS `prefers-color-scheme`; sidebar is fixed at `228px` with no collapse toggle or preference persistence; notifications vanish after 4.5s with no persistent history/inbox popover; topbar lacks contextual breadcrumbs and live data search.
4. **Static Command Palette**: `CommandPalette.tsx` only filters static nav destinations and theme toggle; operators cannot jump to live invoices, payments, ledger accounts, journal entries, or keyboard actions from `Cmd/Ctrl+K`.
5. **Overview Visual & Information Hierarchy (`DashboardView.tsx`, `CashflowChart.tsx`)**:
   - Header crowds 5 buttons in a single flex row, wrapping into 3 rows on mobile before showing any financial state.
   - Primary KPI values use `.mono` (`JetBrains Mono`) at `27px`, creating heavy terminal-like numerals instead of crisp tabular sans-serif headlines; Trial Balance sits inside redundant double-bordered containers.
6. **Table Experience Gaps (`VirtualTable.tsx`, `LedgerView.tsx`, `SubledgerView.tsx`)**: Missing column sorting, comfortable/compact density toggle, copyable financial IDs/UTR references, loading skeletons (causing flash of `"Loading..."` / empty placeholder during transitions), and export/selection feedback.
7. **Reconciliation Workbench Workflow Gaps (`ReconciliationView.tsx`)**: Toolbar mixes tab filters, tolerance inputs, dry-run, max-flow, queue, and primary Run Engine cleanly on dark mode, but lacks keyboard triage (`j`/`k` or `ArrowDown`/`ArrowUp` selection + shortcut hints), clickable evidence cross-links to Subledger/Credits, and inline recovery CTA on `409 Conflict` stale proposals.
8. **Import Workflow Density (`ImportView.tsx`)**: Dropzone, file/document triggers, raw CSV textarea, disabled muddy-grey buttons, and Mapping Profiles box compete simultaneously with no clear stepped progression (`1. Source -> 2. Map & Preview -> 3. Commit & Rollback`).
9. **Settings Unstructured Vertical Stack (`SettingsView.tsx`)**: Personal settings (`Appearance`, `Change Password`, `TOTP MFA`, `Active Sessions`), team administration (`Invitations`, `Recovery`), and accounting governance (`Period Controls`) render as 9 undifferentiated cards stacked vertically.
10. **OCR Review Viewer (`DocumentReview.tsx`)**: Side-by-side layout lacks zoom (`-`/`+`/Fit), rotation controls, and keyboard word stepping across extracted tokens, and lacks visual distinction between auto-detected low-confidence words and operator-validated fields.

## 3. Baseline Remediation Ownership Map

| Milestone | Scope | Primary Files |
| --- | --- | --- |
| Design System & Shell | Semantic tokens, `prefers-color-scheme`, History API router, collapsible/drawer sidebar, breadcrumbs, Notification Inbox, live Cmd+K search | `src/styles/*.css`, `src/lib/router.ts`, `src/lib/preferences.ts`, `src/main.tsx` |
| Shared Primitives & Table System | `VirtualTable` sorting, density, copy-ref, skeletons, accessible `EmptyState`/`ErrorState` | `src/components/VirtualTable.tsx`, `src/components/Primitives.tsx`, `src/components/CommandPalette.tsx` |
| Workflows | Overview, Import wizard + Rollback UX, DocumentReview zoom/rotate/fit + keyboard triage, Reconciliation split-workbench + shortcuts, Ledger/Subledger/Exceptions, Settings anchored section nav | `src/views/*.tsx`, `src/components/*.tsx` |
