# RupeeTrace Architecture

RupeeTrace is a **strictly layered TypeScript monorepo** implementing an institutional double-entry financial ledger, deterministic bipartite reconciliation engine, tamper-evident Merkle audit chain, and isolated document-intelligence pipeline.

```mermaid
flowchart LR
  User["Browser (React 19 + TanStack Query)"] --> API["Fastify API (Modular Route Plugins)"]
  API --> Redis[("Redis 7 (Lua Rate Limiter + Circuit Breaker)")]
  API --> App["@rupeetrace/application"]
  App --> Domain["@rupeetrace/domain (Pure BigInt & Graph)"]
  App --> DB["@rupeetrace/database (RLS + Circuit Breaker)"]
  DB --> PG[("PostgreSQL 17 (RLS, post_journal)")]
  Worker["@rupeetrace/worker (FOR UPDATE SKIP LOCKED)"] --> PG
  Worker --> OCR["services/ocr (Tesseract + ImageMagick + Poppler)"]
  API --> OCR
```

## Core Architectural Guarantees

1. **Zero Floating-Point Monetary Paths (`bigint` Paise)**:
   All amounts are represented as exact INR paise integers (`bigint` in TypeScript, `BIGINT` in PostgreSQL, decimal strings at JSON boundaries).
2. **Ordered Double-Entry Posting (`post_journal()`)**:
   Runtime database roles (`rupeetrace_workspace`) cannot execute direct `INSERT`/`UPDATE`/`DELETE` on `journals` or `postings`. `post_journal()` enforces balanced `∑ DR = ∑ CR`, validates open accounting periods, and sorts legs alphabetically (`ORDER BY elem ->> 'account' ASC`) before updating `account_balances` to prevent lock-order deadlocks.
3. **PostgreSQL Row-Level Security (RLS) & Concurrency Recovery**:
   `withTransaction` sets `app.tenant`, `app.actor`, `app.trace_id`, and `SET LOCAL ROLE rupeetrace_workspace` on every transaction, automatically retrying `40P01` (deadlock) and `40001` (serialization failure) with bounded jittered retry delays + Redis-coordinated circuit breaker protection (`RedisCircuitCoordinator`).
4. **Deterministic Multi-Pass + Edmonds-Karp Reconciliation**:
   Combines exact/grouped matching, Meet-in-the-Middle subset discovery, and Edmonds-Karp bipartite max-flow allocation (`O(V·E²)`) with residual ambiguity detection.
5. **Distributed Rate Limiting, Streaming Exports & Async OCR**:
   - **Rate Limiting**: `RedisLuaRateLimitStore` executes atomic Lua token buckets over `REDIS_URL` with automatic fail-open fallback to `InMemoryLruRateLimitStore`.
   - **Gateway Webhooks**: `POST /api/v1/webhooks/gateway` enforces constant-time HMAC-SHA256 verification (`X-RupeeTrace-Signature`), 300s replay-window checks, and `(tenant, provider, event_id)` deduplication.
   - **Streaming CSV Export**: `GET /api/v1/exports/ledger.csv` streams `1,000`-journal keyset-paginated batches in bounded per-page memory.
   - **Durable Background Worker**: Claims `reconciliation.run`, `integrity.verify`, and `document.ocr` jobs via `FOR UPDATE SKIP LOCKED` with lease extension, exponential backoff, dead-letter recovery, and transactional outbox relay.
   - **Tamper-Evident Audit**: `audit_events` maintains a per-tenant SHA-256 hash chain verified in `2,000`-row numeric keyset chunks alongside binary Merkle inclusion proofs.

## Trust boundaries and recovery

The browser supplies intent. Authenticated handlers resolve login, role and tenant from the session. A tenant transaction selects the workspace role and sets transaction-local context. The service is trusted to select the tenant. Demo services use the owner connection and the restricted HTTPS configuration uses separate logins. Redis is optional. In its absence throttling and circuit state are local to each process.

Gateway ingestion is disabled until WEBHOOK_TENANT and WEBHOOK_SECRET are both configured for the API. Use one independent random secret per deployment and tenant. Send X-RupeeTrace-Tenant matching the configured tenant, X-RupeeTrace-Timestamp in Unix seconds and X-RupeeTrace-Signature as hex HMAC-SHA256 over the timestamp, a period and the exact UTF-8 JSON bytes. Event identity is scoped by tenant and provider. A repeated event with changed content returns 409. This adapter creates evidence for review, never a bank transfer.

| Interaction | Durable boundary | Failure behavior and verification |
| --- | --- | --- |
| Import to review to approval | Evidence and pending proposal state under the merchant lock | Changed evidence invalidates approval. See ledgercore.integration.test.ts. |
| Payment to return to reversal | Capacity constraint and unique original return | Concurrent duplicate compensation cannot create another journal. See credits.integration.test.ts. |
| Login to privilege change | Member updates revoke outstanding authority and sessions | Recovery and MFA regression tests check prior credentials and concurrent codes. |
| Archive to worker to removal | Archive lock, per-claim identifier and job tombstone | A removed original cannot accept a late result. See ocrLifecycle.integration.test.ts. |
| Reconciliation to worker completion | Same PostgreSQL transaction checks the claim before committing | A stale lease rolls back reconciliation. OCR may execute again after a crash. |
| API to browser | no-store responses and per-session query state | Sign-out propagates between open tabs. Offline tabs cannot be invalidated immediately. |

Jobs transition from queued to running, then completed, queued with delay or dead_letter. Recovery checks stale leases after two minutes. Administrative document removal cancels retrieval. Outbox delivery here records a local digest. No external broker acknowledgement is implied.

The authenticated /api/v1/openapi.json lists registered operations and authentication parameters. It does not describe every body schema. For request fields see apps/api/src/routes and packages/contracts. The generated review manifest records static imports, reverse consumers, named declarations and literal routes. Runtime registrations and SQL inside dynamic strings require separate inspection.

## Snapshot and processing boundaries

Ledger downloads use a read-only repeatable-read transaction with tenant and actor scoped to the transaction. Pages contain up to 1,000 journals. A statement has five seconds, an idle transaction has 15 seconds and the transaction has 60 seconds. A disconnect or timeout may leave a partial file. Discard it and retry. The audit proof cursor reads 1,000 events at a time and retains leaf hashes for up to 100,000 events. A larger snapshot fails explicitly. Missing indices never return a neighboring proof.

Session creation, one-time code consumption and default account setup share a database transaction. Failure rolls back all three. The archive worker checks the digest returned by recognition before associating words with an original. Interactive review uses a processed image when the recognizer changes the coordinate system. Queued results retain geometry and words without the raster preview.
