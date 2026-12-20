# Decisions

- ADR-001: Accrual basis and unapplied receipts liability, see `docs/ACCOUNTING.md`.
- ADR-002: Single PostgreSQL modular monolith (`contracts` -> `domain` -> `database` -> `application` -> `api`/`worker`, `web`), statically enforced by `scripts/check-boundaries.mjs`.
- ADR-003: Controlled `post_journal()` database function with canonical alphabetical leg sorting (`ORDER BY elem ->> 'account' ASC` eliminating `account_balances` lock-order deadlocks) + sealed journal triggers (`writer_xid = pg_current_xact_id()`) and `rupeetrace_workspace` RLS role.
- ADR-004: Trigger-maintained `account_balances` projection table (`010_elite_backend.sql`) for `O(accounts)` trial balance reads, verified against raw `SUM(postings)` via `balance_projection_drift`.
- ADR-005: Accounting period locks (`accounting_periods`) enforced inside `post_journal()` and co-monotonic advisory-locked SHA-256 hash chain + Lamport Logical Clock (`chain_index`, `lamport_ts`) on `audit_events`.
- ADR-006: Vectorized `UNNEST` bulk ingestion (`importCsv`) + hybrid Meet-in-the-Middle / Branch-and-Bound `boundedSubsetSum` + Bloom Filter duplicate pre-screening + Welford streaming fee z-score anomaly detector (`anomaly.ts`, `bloom.ts`).
- ADR-007: Edmonds-Karp Max-Flow bipartite allocation solver + residual cycle (`len >= 4`) ambiguity proof (`graphMatching.ts`) integrated directly inline in `runDeterministicReconciliation` (`RX-ALLOC-FLOW-UNIQUE`).
- ADR-008: Domain-separated (`0x00` / `0x01`) Binary Merkle Audit Tree (`merkle.ts`) with persisted `merkle_checkpoints` snapshots and `O(log N)` browser-verifiable inclusion proofs.
- ADR-009: Formal FSM guards (`stateMachine.ts`), PostgreSQL `INCLUDE` covering index (`journals_tenant_id_cover_idx`), shared per-pool 3-state `CircuitBreaker` (`circuitBreaker.ts`), transactional `outbox_events` relay + bounded concurrent worker pool (`apps/worker`), and multi-stage non-root hardened Docker image.

## 2026-12-16 release
Publish reviewed application files separately on merchant-reconciliation-ledger/main. Retain migration IDs and package names for compatibility. Invalidate proposals on inserted evidence and serialize tenant review with generation. Reverse allocations individually to avoid journal double compensation.

## 2026-12-17 maturity upgrade
Use existing approval transaction for reviewed missing bank references so the ledger and exceptions are updated together. Keep words extracted from images outside authoritative evidence until the operator fills and validates a draft. Bind API and worker to distinct restricted PostgreSQL roles. TLS verification uses a disposable certificate. Avoid claims beyond the tested local scope.

## Integrated RupeeTrace review

Keep the upgraded project identity on the foundation branch. Preserve old workspace grants by role rename during a maintenance window. The runtime is responsible for deriving tenant context from authenticated identity. External event credentials map to one fixed workspace because provider signatures do not include arbitrary headers. Keep the exact raw event for signature verification only and record its fingerprint for deduplication.

Retain bounded export pages for backpressure. Sort the numeric journal key before text serialization. Retain the worker queue in PostgreSQL to put reconciliation and lease completion in one transaction. External OCR cannot share that transaction and can repeat, so archive removal invalidates the job token and clears extracted content. No financial entries follow from OCR without review.

## Financial review and bounded work

Treat each run ID as part of the reviewed decision. A later computation can change amounts while retaining source IDs. Reject stale decisions under the merchant lock. For grouped credits, budget the entire candidate set before proposing a single group. Skipping only the expensive tail could leave competing claims invisible. The graph allocator prefers exact amounts when those targets exist. Uniqueness applies within that policy.

Use one snapshot per CSV download. Short transaction deadlines bound database retention under slow readers. The trade-off is a possible interrupted download that must be retried. Keep interactive OCR previews transient. Retain only the text and geometry needed by archive readers and verify the digest at both consumer boundaries.
