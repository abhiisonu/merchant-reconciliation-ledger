# Technical Interview Preparation Guide

1. **Why use `DEFERRABLE INITIALLY DEFERRED` constraint triggers for double-entry journals?**
   - A journal header (`journals`) and its legs (`postings`) are inserted in separate SQL statements within one transaction. An immediate row trigger would fail before all legs arrive. Deferring the check to `COMMIT` enforces balance across multi-statement transactions.
2. **How do you eliminate deadlocks on summary projection tables (`account_balances`) without disabling concurrent posting?**
   - `post_journal()` sorts incoming legs alphabetically (`ORDER BY elem ->> 'account' ASC`) before inserting into `postings`, enforcing a strict canonical lock acquisition order on `account_balances` `ON CONFLICT DO UPDATE` triggers. Combined with `withTransaction` retrying `40P01` and `40001`, concurrent writers converge deterministically.
3. **How does RupeeTrace prove mathematically whether an M:N payment-to-invoice allocation is unique or ambiguous?**
   - `solveBipartiteAllocationFlow` computes the maximum allocation flow via Edmonds-Karp over `bigint` capacities, then searches the residual network for alternating cycles of length `>= 4` (ignoring trivial 2-cycles). By flow decomposition theory, an alternating cycle exists iff an alternative distinct allocation achieves the same total flow.
4. **Why use Welford's online algorithm instead of `E[X^2] - E[X]^2` for gateway fee anomaly detection?**
   - Naive sum-of-squares suffers catastrophic floating-point cancellation when fee basis points cluster tightly around a large mean (e.g., 200 ± 1 bps). Welford's recurrence maintains `mean` and `M2` incrementally with zero precision loss in `O(1)` memory.
5. **Why pair a `BloomFilter` with an exact `Set` instead of using a Bloom filter alone?**
   - A Bloom filter guarantees `0%` false negatives in fixed `Uint32Array` bit memory, letting common lookups short-circuit in `O(k)` without retaining full keys in hot caches, while the exact `Set` guarantees `0%` false positives on duplicate rejection.
6. **Why use domain separation (`0x00` vs `0x01`) in the Binary Merkle Audit Tree?**
   - Prefixing leaf hashes with `0x00` and internal nodes with `0x01` prevents second-preimage attacks where a concatenated internal node could masquerade as a leaf.
7. **How does the Transactional Outbox guarantee reliable domain event delivery without distributed 2PC?**
   - Domain state transitions (`journals`, `match_proposals`, `import_batches`) insert `outbox_events` in the same local PostgreSQL ACID transaction. The background worker claims pending outbox rows via `FOR UPDATE SKIP LOCKED`, computes a SHA-256 `delivery_digest`, and marks them delivered with retry/backoff.
8. **How does RupeeTrace defend against CSV formula injection, CSRF, brute-force attacks, and cross-tenant reads?**
   - Exported CSV text cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are neutralized with `'`. State-changing HTTP requests require `X-RupeeTrace-Client: local` and reject `Sec-Fetch-Site: cross-site`. Login failures increment PostgreSQL `auth_lockouts` (`423 Locked` at 5 failures). Every tenant query runs under `SET LOCAL ROLE rupeetrace_workspace` with PostgreSQL Row-Level Security.
9. **How do multiple API instances coordinate PostgreSQL circuit-breaker state without introducing a single point of failure?**
   - `RedisCircuitCoordinator` shares `OPEN`/`CLOSED` state across API pods over `REDIS_URL` using a zero-dependency RESP2 client (`node:net`), while failing open to local per-instance breaker state if Redis is unavailable.
10. **Why use a strictly-layered modular monolith + async worker + polyglot OCR service instead of splitting every domain into microservices?**
    - Double-entry accounting (`post_journal()`) and reconciliation allocations require local ACID serializable transactions; splitting them across microservices would replace fast single-DB transactions with distributed 2PC/Saga complexity. `check-boundaries.mjs` enforces clean domain/application/database/API seams inside one repository, while CPU-heavy document OCR (`services/ocr`) and async jobs (`apps/worker`) scale independently.
