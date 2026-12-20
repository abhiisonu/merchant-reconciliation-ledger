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

## Review and import contract

Preview quarantines every conflicting occurrence of the same source kind and ID within a file. Identical rows remain visible until import counts duplicates. Import also compares the stored original, so preview cannot guarantee insertion. Spreadsheet import reads the first visible worksheet in workbook order (lowest numbered worksheet for minimal files without a sheet directory) and rejects formulas. The workbook reader allows 256 ZIP entries, 10 MB of extracted worksheet and metadata content, 256 columns, 5,000 data rows and 2 MB of UTF-8 CSV. It recognizes the workbook date epoch and rejects the fictitious 1900 leap day.

Single decisions require the reviewed runId, proposal key, outcome and evidence. Refresh pending proposals after a conflict. A rejected settlement remains visible as an exception. Queue previews compare all pending proposals even when the display is limited to 2,000 rows.
