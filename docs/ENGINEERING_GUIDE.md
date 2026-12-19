# Engineering Learning Guide

## 1. Exact Monetary Arithmetic (`packages/domain/src/index.ts`)
Financial systems must never use IEEE-754 floating-point `number` for currency. RupeeTrace stores all amounts as PostgreSQL `BIGINT` minor units (paise, where ₹1.00 = 100 paise), computes with TypeScript `bigint`, and serializes over JSON as validated integer strings.

## 2. Database-Enforced Double-Entry Invariants (`002_workbench.sql`–`013_full_spectrum_cs.sql`)
- **Deferred Constraint Triggers**: `check_journal()` runs at `COMMIT` (`DEFERRABLE INITIALLY DEFERRED`) so multi-leg postings can be inserted within a single transaction and verified to have `>= 2` nonzero legs summing to `0`.
- **Sealed Journals**: `journals.writer_xid` records `pg_current_xact_id()`. `check_new_journal()` rejects any `INSERT` into `postings` from a later transaction.
- **Canonical Lock Ordering in `post_journal()`**: Sorts `jsonb_array_elements(p_legs)` by `account ASC` before inserting `postings`, preventing `account_balances` trigger deadlocks during concurrent journal postings.
- **Covering Indexes (`INCLUDE`)**: `journals_tenant_id_cover_idx` indexes `(tenant, id DESC) INCLUDE (source, booked_on, event_type)`.
- **Auto-Discovering Migrations**: `apps/api/src/migrate.ts` acquires advisory lock `7132401`, sorts `migrations/*.sql` deterministically, and records `schema_migrations`.

## 3. Concurrency, Fault Isolation, Security & Idempotency
- **Retryable Transactions (`packages/database/src/tx.ts`)**: Retries `40P01` (deadlock) and `40001` (`SERIALIZABLE` SSI serialization failure) with jittered backoff and exports Prometheus retry/failure counters.
- **3-State Circuit Breaker (`circuitBreaker.ts`)**: Shared per pool via `getOrCreatePoolBreaker(pool)`. Wraps `withTransaction` and `/health/ready`, opening only on infrastructure/connectivity codes (`ECONNREFUSED`, `ETIMEDOUT`, `57P01`, `57P03`, `53300`) and returning HTTP `503`.
- **Transactional Outbox (`outbox_events`)**: Domain mutations write `outbox_events` inside the same ACID transaction as the ledger posting; the worker relays them asynchronously via `FOR UPDATE SKIP LOCKED` with SHA-256 `delivery_digest`.
- **Hardened HTTP & Auth Security (`apps/api/src/`)**: CSP (`frame-ancestors 'none'`, `object-src 'none'`), COOP/CORP, `nosniff`, CSRF custom-header + `Sec-Fetch-Site` validation, PostgreSQL `auth_lockouts` (`423 Locked` after 5 failures), and RFC-4180 CSV formula injection neutralization (`exportLedgerCsv`).

## 4. Algorithms & Cryptography (`packages/domain/src/`)
- **Hybrid Subset-Sum (`reconciliation.ts`)**: Pruned branch-and-bound DFS (`N <= 7`) and `O(N * 2^(N/2))` Meet-in-the-Middle (`N = 8..20`).
- **Inline Bipartite Max-Flow + Residual Cycle Proof (`graphMatching.ts`, `reconciliation.ts`)**: `solveBipartiteAllocationFlow` resolves M:N payment-to-invoice allocations (`RX-ALLOC-FLOW-UNIQUE`) via Edmonds-Karp and proves uniqueness vs. residual alternating-cycle (`len >= 4`) ambiguity.
- **Kirsch-Mitzenmacher Bloom Filter (`bloom.ts`)**: `O(k)` pre-screening for duplicate evidence detection paired with exact `Set` confirmation (`0%` false negatives).
- **Welford Online Streaming Moments (`anomaly.ts`)**: `StreamingStats` computes variance and gateway fee bps `zScore` in `O(1)` memory without float catastrophic cancellation (`fee_bps_outlier`).
- **Domain-Separated Binary Merkle Tree (`merkle.ts`) & Lamport Clocks (`011`/`013`)**: Per-tenant co-monotonic `lamport_ts` + `chain_index` on `audit_events`, persisted `merkle_checkpoints`, and browser-verifiable `O(log N)` inclusion proofs.

## 5. Worker Concurrency & Architecture Governance
- **Bounded Concurrent Worker (`apps/worker/src/worker.ts`)**: `WORKER_CONCURRENCY` worker slots claiming jobs with `FOR UPDATE SKIP LOCKED`, 20s lease heartbeats, `worker_heartbeats` telemetry, and graceful in-flight shutdown drain.
- **Static Layer Boundary Enforcement (`scripts/check-boundaries.mjs`)**: Verifies clean DAG layering across `contracts -> domain -> database -> application -> api/worker` and `web`.
