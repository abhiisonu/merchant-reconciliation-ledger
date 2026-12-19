# RupeeTrace product requirements

Synthetic, self-hostable INR reconciliation for one merchant organization. Actors: admin, analyst, read-only auditor. V1 ingests separate invoices, gateway payments, gateway payout reports and independent bank statements. Imported rows remain evidence; approved operations post accounting events. There are no live bank connections, money movement, tax calculations or regulatory claims.

## Source identity

Every import row retains batch, row number, raw payload fingerprint, source type, provider, external ID, business date and UTC import instant. A repeated identical row is a duplicate; an external ID with changed payload is a conflict for review. Payout reports do not substitute for bank evidence. The import preview validates mapped records before submission.

## Requirements

| ID | Acceptance criterion | Priority |
|---|---|---|
| FR-01 | Org-scoped admin/analyst/auditor access and default-deny cross-tenant reads/writes | P0 |
| FR-02 | Posted journals have two or more nonzero legs and equal debit/credit INR paise | P0 |
| FR-03 | Reversal is a new balanced journal and is unique per original | P0 |
| FR-04 | Invoice, receipt, allocation and verified settlement follow ACCOUNTING.md without duplicate postings | P0 |
| FR-05 | Import each of four CSV source types with row errors, raw provenance, limits and replay handling | P1 |
| FR-06 | Generate deterministic exact and fee-aware proposals; ambiguous/grouped candidates require review | P1 |
| FR-07 | Revalidate proposals under lock at approval; stale approvals conflict | P1 |
| FR-08 | Show ledger, trial balance, reconciliation evidence, exceptions and audit history | P1 |
| NFR-01 | Exact amounts use bounded BIGINT paise and JSON strings, never JS Number in financial paths | P0 |
| NFR-02 | Cursor pages are stable, bounded and organization scoped | P1 |
| NFR-03 | Keyboard access, visible focus and WCAG 2.2 AA target | P1 |
| SEC-01 | Server checks tenant and role; cookie sessions, CSRF and upload limits before public use | P0 |
| INV-01 | No posting without a unique economic source identity | P0 |
| INV-02 | Allocated amount cannot exceed payment or invoice remainder | P0 |

Foundation release means only money primitive, database connectivity/migration, health/readiness and an honest web shell. Full V1 requires FR-01 through FR-08 and their integration/concurrency tests. Refunds and chargebacks are recorded as ledger events. Deferred: GST generation, FX, live providers, holds, broad fuzzy matching and global optimization.
