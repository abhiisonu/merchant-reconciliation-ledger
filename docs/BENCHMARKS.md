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
