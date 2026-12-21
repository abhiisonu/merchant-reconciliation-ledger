# Engineering walkthrough

Use the public demo for the matching rules and the local Docker workspace for persistent transactions. The [sample](../fixtures/indian-merchant-worked.csv) deliberately includes a discrepancy and a grouped invoice payment.

## Questions to be ready to explain

| Question | Code to trace | Trade-off |
| --- | --- | --- |
| How do source rows become proposals? | `packages/application/src/ingestion.ts`, `packages/domain/src/reconciliation.ts` | Exact integer paise, stable IDs, explicit ambiguity. |
| How do grouped bank credits match? | `runDeterministicReconciliation`, `boundedSubsetSum` | Known UTRs constrain the full transfer group. Unlinked subset candidates are capped at 20 and the total search has a budget. |
| How is a double-spend prevented? | `packages/application/src/workflows.ts`, ledger migration guards | Lock the merchant, check capacity and commit changes atomically. |
| What happens if the worker dies? | `apps/worker/src/worker.ts`, `scripts/verify-lease.mjs` | A lease identifies the claimant. An expired claim is retried, and a displaced claimant cannot commit. |
| How does the ledger stay balanced? | `packages/domain/src/accounting.ts`, `packages/application/src/ledger.ts` | Balanced legs, immutable postings, compensating reversals and an independent integrity check. |
| Why PostgreSQL and a single API? | `compose.yaml`, `packages/database/src/tx.ts` | One transaction boundary makes financial consistency easier to reason about. |
| Where are performance bottlenecks? | `scripts/benchmark-index.mjs`, `scripts/benchmark-merchant.mjs` | Indexed selective lookups and bounded searches. Measurements depend on data and hardware. |

## Practice without assistance

1. Change a gateway fee or bank amount by one paise and predict which proposal disappears.
2. Add a second bank credit for the same UTR and explain why matching stops.
3. Trace a successful approval from React through the route, transaction and journal rows.
4. Reproduce the concurrent approval or allocation regression. Explain the lock and the second request's result.
5. Change a sample matching rule, write a regression, and rerun the tests.

Avoid claims of production-grade accuracy, throughput or hiring outcomes. Explain the tested scope and the limitations in your own words.
