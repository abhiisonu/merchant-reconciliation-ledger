# Product maturity register

The supported environment is a local synthetic INR workspace. The table uses the directive's 0–10 scale. Each score applies to the capability in its present scope and can change with evidence.

| Area | Score | Implementation and evidence | Remaining acceptance work |
| --- | ---: | --- | --- |
| Ledger and subledger | 8 | Journals, immutable postings, independent projection checks, partial allocations, reversals, database period controls and direct tenant foreign key tests | Model refunds and chargebacks as separate events with compensating journals. Reconstruct balances against an independent ledger oracle across those events. |
| Reconciliation | 8 | Deterministic rules, bounded subsets, flow ambiguity, fee handling, dry runs, atomic exact approvals and a reviewed missing-reference workflow | Versioned merchant rule profiles, expanded date windows and independently validated messy bank and processor corpora. |
| Import | 7 | Reviewed CSV and TSV mappings, exact monetary conversion, durable job feedback, provenance and quarantine | Persistent mapping profiles, non-UTF-8 input, binary spreadsheet ingestion, original source snapshots and corrective import workflows. |
| Documents | 3 | Optional isolated PNG and JPEG text recognition, source boxes, per-word scores and manual invoice intake | PDF and batches, structured field reconciliation, retained provenance, realistic multilingual accuracy corpus, review of native decoder isolation, storage and lifecycle. |
| Identity | 6 | Login protection, tenant and role checks, session revocation and one-time invitations tied to the issuer's workspace | Credential recovery, ownership transfer, invitation management, account closure and independent identity review. |
| Audit and operations | 7 | Immutable audit chain, integrity checks, checkpoints, worker telemetry, retries, backup and restore drill | External audit anchor, larger recovery drill, alerting, retention and incident exercises. |
| User experience | 7 | Guided import, linked bank evidence, proposal previews, keyboard dialogs and mobile navigation | Task-based usability review, manual screen-reader tests and browser coverage beyond Chromium. |
| Deployment | 7 | Docker Compose, migrations, test-scoped HTTPS, distinct database roles and a completed worker job through the restricted runtime | Authorized staging, managed credentials and certificates, external monitoring and a deployment rollback rehearsal. |

## Order of work

1. Preserve authoritative accounting state and tenant constraints on every financial write.
2. Verify complete operator flows across imports, review, posting, correction and export.
3. Expand document and identity coverage behind explicit scope gates and verify recovery.
4. Establish operational evidence in a representative deployment before expanding the supported environments.

## Findings and checks

| Finding | Severity | Evidence | Release check |
| --- | --- | --- | --- |
| Existing foreign keys could link to another tenant's row by its ID | High | Child tenant predicates did not constrain the parent foreign key | Migration 015, tenant-scoped database insert tests |
| Sequential approval could post part of a selection | High | UI issued independent approval requests | Stale last item cancels the entire batch, with no journals posted |
| An unmatched bank row had no path to a verified payout | High | Exception dismissal stored a note without creating a financial link | Two competing approvals post once, with isolated bank evidence and exact signed postings |
| Allocation and projection drift could go unnoticed | High | Previous verifier checked ranges without reconstructing all totals | Integration tests compare journal, subledger and settlement projections |
| Operators could not inspect or revoke another session | Medium | Logout only removed the presenting session | Same-account revoke test confirms the other cookie stops working, and rejects a different account's session ID |
