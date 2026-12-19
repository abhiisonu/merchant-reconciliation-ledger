# UX & Information Architecture

Source: `apps/web/src/main.tsx`, `apps/web/src/lib/router.ts`, `apps/web/src/components/CommandPalette.tsx`.

## 1. Task-Oriented Navigation Hierarchy
- **Operations**: `Overview` (actionable KPIs, attention callout, bank credit reconciliation strip, integrity summary), `Reconciliation` (split-pane workbench, dry run, max-flow analysis, exact approval batch), `Exceptions` (discrepancy resolution & bank credit trace), `Import CSV` (3-step ingestion, mapping profiles, quarantine diagnostics, rollback).
- **Accounting**: `Ledger & Trial Balance` (sortable balance summary, keyset cursor journal browser, manual adjustments), `Chart of Accounts`, `Invoices & Payments` (subledger balances, manual allocation, returns/chargebacks, bank settlements).
- **Governance**: `Audit & Reversals` (immutable Lamport/SHA-256 history, Merkle inclusion proof modal, compensating reversals), `Background Jobs`, `Integrity Checks`, `Settings` (preferences, TOTP MFA, password rotation, active sessions, admin invitations & recovery, period locks).

## 2. URL Routing, Navigation & Global Search
- Query-based HTML5 History routing (`/?view=...&subtab=...&q=...`) compatible with strict Fastify static SPA serving (`apps/api/src/static.ts`), enabling reload persistence and native browser Back/Forward (`popstate`).
- Collapsible desktop sidebar (`236px <-> 64px`, `Ctrl/Cmd+\`) paired with a horizontal overflow-free navigation strip on `<= 860px` viewports and context breadcrumbs in the sticky topbar.
- `CommandPalette` (`Ctrl/Cmd+K`) combines local view/preference actions with debounced (`180ms`), `AbortController`-cancelled live tenant search across `invoices` and `payments`.
