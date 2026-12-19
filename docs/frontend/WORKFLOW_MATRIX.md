# Frontend Financial Workflow Matrix

| Workflow | Entry & Controls | States Verified | Guardrails & Source |
| --- | --- | --- | --- |
| Sign In, MFA & Recovery | `LoginScreen.tsx`, `AccountRecovery.tsx`, `Invitations.tsx` | Password toggle, TOTP challenge prompt, inline alerts, demo autofill (`DEMO_MODE=true`) | Role hints; invitation & password reset modals cleanly reset state |
| Financial Overview | `DashboardView.tsx`, `Credits.tsx`, `CashflowChart.tsx` | Loading skeleton, empty onboarding, attention banner, retry error state | Read-only `auditor` hides mutating triggers (`browser.spec.mjs`) |
| Document Intelligence | `DocumentReview.tsx`, `documents.css` | Multi-file batch progress, per-file error & retry, `Zoom (75–200%)`, `Rotate 90°`, `Fit`, 1-click field quickfill, `ArrowLeft/Right` tokens | Coordinates scale by `1/2` when OCR upscales; manual verification required before CSV draft |
| CSV / XLSX Ingestion | `ImportView.tsx`, `xlsx.ts`, `importMapping.ts` | 3-step indicator, UTF-8/16/Win-1252 & XLSX decode, quarantine preview, `Rollback Unposted Batch` (`200`/`409`) | Duplicate SHA-256 detection; rollback blocked once downstream proposals approve |
| Reconciliation Workbench | `ReconciliationView.tsx` | Split-pane review, `ArrowUp/Down`/`j`/`k` traversal, Dry Run diff modal, Edmonds-Karp flow banner, Atomic Exact Approval (`<= 50`) | Read-only role removes approve/reject/run actions; idempotency keys per batch |
| Exceptions, Subledger & Ledger | `ExceptionsView.tsx`, `SubledgerView.tsx`, `LedgerView.tsx`, `PaymentReturns.tsx` | Sortable `BigInt`/string virtual tables, `CopyValue` references, keyset cursor pagination, Merkle inclusion proof modal | Strict zero-float paise formatting via `formatInr()` |
| Settings & Identity Lifecycle | `SettingsView.tsx`, `IdentityLifecycle.tsx` | System/Light/Dark appearance, Comfortable/Compact density, TOTP setup & recovery codes, session revocation, period lock controls | Last-admin closure guard enforced by API and reflected in UI |
