# Technique matrix

> **Historical record:** Early-phase planning matrix predating the background worker, account balance projections, subset-sum/Edmonds-Karp matching, and migrations `001`–`033`.

| Requirement | Choice now | Alternative | Cost | Evidence | Required test |
|---|---|---|---|---|---|
| Balanced posted journals | Controlled DB posting function planned for Phase 6 | Deferred header + leg triggers | SQL function and role grants | ledgerd and kori code in FINDINGS | App-role raw SQL tamper and empty-journal tests |
| Exact INR | Bounded BIGINT paise + TypeScript bigint | NUMERIC/decimal package | Explicit JSON adapter | PostgreSQL type behavior; lefra schema | Parse, boundary, sum and wire tests |
| Balances | Compute from postings initially | Cached projection | Read cost | No measured workload yet | Snapshot consistency |
| Allocation cap | Ordered row locks and re-read | Serializable transactions | Blocking/retry | PostgreSQL locking docs | Two independent clients, same invoice/payment |
| Work orchestration | Synchronous bounded operations | pg-boss/worker | Long operations limited | No workload yet | Timeout and rollback |
| Matching | Unique exact reference + amount proposals | Tolerance / subset DP | More manual review | Hyperswitch staging; matcher float issue | Ambiguous duplicate must not auto-approve |
| UI records | Server page + DOM table | Canvas grid | DOM ceiling | No UI benchmark yet | 100 row accessibility/keyboard check |
