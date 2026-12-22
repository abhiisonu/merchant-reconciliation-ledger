# Reproducible performance

Run `node scripts/benchmark.mjs` against a disposable demo. Set BENCH_URL and DATABASE_URL for its loopback ports. The script measures HTTP concurrency, reconciliation, cursor reads and the trial-balance projection, and records PostgreSQL EXPLAIN ANALYZE BUFFERS.

## Placement integration rehearsal

On a local Windows Docker Desktop instance and the synthetic demo workspace, the first simplified revision produced the following observed results. These are small-workspace measurements, not production throughput.

| Endpoint | Requests | Concurrency | p95 | Success |
| --- | ---: | ---: | ---: | ---: |
| Readiness | 200 | 10 | 51.23 ms | 200 |
| Dashboard | 120 | 8 | 74.99 ms | 120 |
| Ledger journal page | 120 | 8 | 30.06 ms | 120 |

The reconciliation run took 77.97 ms, trial balance 12.91 ms and journal cursor read 15.02 ms. The captured indexed SQL execution took 0.230 ms. Results are dependent on hardware, data and cache state.

The fixture test independently checks that two gateway payment portions totaling INR 15,000, with INR 354 in deductions, reconcile to the INR 14,646 bank credit. The separate INR 450 credit remains unresolved.


## Indexed versus sequential scan

`node scripts/benchmark-index.mjs` creates a temporary 100,000-row evidence table and executes the same selective lookup five times before and after creating the composite index. On the local test database, median execution time was 12.534 ms (sequential scan) and 0.055 ms (index scan), with one returned record in every trial. This isolates a specific query; overall API speed should not be inferred from that ratio.

The same script generated 100, 1,000 and 5,000 independently referenced invoice/payment pairs. The engine returned every expected proposal in 7.58 ms, 37.34 ms and 102.51 ms respectively. Process RSS was 80 MiB after all measurements. These are synthetic workload measurements, not production guarantees.


## Representative merchant workload (synthetic)

Run `pnpm --filter @rupeetrace/api exec tsx ../../scripts/benchmark-merchant.mjs` in the repository. This is a deterministic independently labeled cohort of 400 transfer groups, 1,400 payment records and 400 bank rows. It includes variable payment amounts, gateway deductions, tax included in the source fee, missing credits, unexplained shortfalls, duplicate bank references and correctly linked transfers. Three attempts compare all proposed settlements and amounts with the separately generated expected set.

Each run processed 4,600 canonical records. All 280 eligible transfers were proposed, with no ineligible proposals. The other groups remained unresolved. Conversion took 71.64–97.71 ms, matching 37.33–54.74 ms, and process RSS was 94–117 MiB. Timings are local measurements that include runtime warmup, not production estimates. Real merchant exports have not been supplied.

## Two API replicas and two workers

The local disposable Docker environment shared a single PostgreSQL 17 database. The load harness alternates read requests across both APIs, tests a shared protected-action rate bucket separately and waits for a reconciliation job submitted through a replica.

| Duration | Concurrent clients | Requests | Requests/s | Errors | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20.02 s | 20 | 20,398 | 1,018.8 | 0 | 18.08 ms | 40.78 ms | 55.91 ms |
| 60.09 s | 40 | 74,323 | 1,236.9 | 0 | 31.18 ms | 61.82 ms | 76.86 ms |

Reproduce with `node scripts/verify-multi-instance.mjs` and the Compose overlay described in [operations](OPERATIONS.md). Set `LOAD_SECONDS=60` and `LOAD_CONCURRENCY=40` for the longer run. These are synthetic local measurements, exclude the separate rate-limit probe, and do not establish production capacity or database high availability.
