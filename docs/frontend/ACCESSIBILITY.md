# Accessibility Compliance Report

Verified against WCAG 2.1 AA / WCAG 2.2 baseline requirements using `axe-core` 4.14.1, keyboard traversal checks, and responsive layout testing in Edge/Chromium, Firefox 162, and Playwright WebKit 27.2.

## Verification Evidence
- **Automated `axe-core` (`wcag2a`, `wcag2aa`, `wcag21aa`)**: `0` violations across all 11 authenticated views in Light mode AND Overview in Dark mode (`audit_after.mjs` + `tests/browser.spec.mjs`).
- **Semantic Landmarks & Dialogs**: Uses native `<main>`, `<header>`, `<nav aria-label="Workspace navigation">`, `<dialog>` modals via `.showModal()` (`Modal.tsx`, `CommandPalette.tsx`) with `Escape` handling and backdrop click closure.
- **Keyboard Operability**:
  - Global `Ctrl/Cmd+K` Command Palette (`combobox` / `listbox` / `aria-activedescendant`) and `Ctrl/Cmd+\` sidebar toggle.
  - Reconciliation proposal list supports `ArrowUp`/`ArrowDown` and `j`/`k` traversal alongside standard `Tab` navigation.
  - DocumentReview word list supports `ArrowLeft`/`ArrowRight` token stepping and `aria-pressed` states.
- **Reduced Motion & Contrast**: Global `@media (prefers-reduced-motion: reduce)` rule eliminates transitions and animations; status badges pair dot glyphs + crisp labels (`Passed`, `Verified`, `Read-only`, `rolled back`) rather than color alone.

## Verified Scope Boundary
Automated `axe-core` + keyboard scripting was executed cleanly on desktop & mobile viewports; dedicated hardware screen-reader (VoiceOver / NVDA) manual narration walkthroughs remain outside automated CI runners.
