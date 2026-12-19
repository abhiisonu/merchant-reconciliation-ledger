> Historical baseline from earlier development. For current results and open gates see [the release record](progress/STATUS.md).

# Benchmarks & Query Plans

## Methodology
- **Environment**: Windows 11 host, Node.js v24.22.3, Docker Desktop, PostgreSQL 17.9 (`rupeetrace-db-1`), Fastify 5 (`rupeetrace-app-1` multi-stage non-root container).
- **Tooling**: Reproducible concurrent mixed workload & failure-recovery harness (`scripts/soak-test.mjs`), endpoint micro-benchmark (`scripts/benchmark.mjs`), OCR accuracy/calibration harness (`scripts/ocr-benchmark.mjs`), cryptographic restore verifier (`scripts/verify-restore.mjs`), and reusable k6 script (`tests/load/rupeetrace.k6.js`; `k6` CLI not installed on Windows host PATH).
- **Dataset**: Synthetic INR merchant datasets (`fixtures/indian-merchant-worked.csv`, `fixtures/scale-2000.csv`).

## Sustained 15-Minute Mixed Read/Write & Worker-Restart Soak (`scripts/soak-test.mjs`)
- **Command**: `$env:SOAK_SECONDS="900"; $env:SOAK_PACE_MS="40"; node scripts/soak-test.mjs`
- **Workload Mix**: `concurrency = 6`, mixed cursor ledger reads (`/api/v1/ledger/journals`), dashboard reads (`/api/v1/dashboard`), dry-run reconciliation scans (`/api/v1/reconciliation/dry-run`), idempotent double-entry journal posts (`POST /api/v1/ledger/journals`), and midpoint async job enqueue + `docker compose restart worker`.
- **Throughput & Reliability**: **`40,198` total requests** over `900s` (**`44.7 req/s`**), `32,156` reads OK, `8,042` journal writes OK, **`0` client errors (`4xx`), `0` server errors (`5xx`)**, queued job `3b7b176f-4ee7-4898-a180-359d960ab210` completed after worker restart (`queuedJobCompletedAfterRestart: true`), post-soak `/api/v1/integrity` **`healthy: true`**.
- **Latency Distribution**: `p50 = 26.65 ms`, `p95 = 402.83 ms`, `p99 = 614.28 ms`.
- **Container Memory Profile (`docker stats --no-stream`)**:
  - `T+0s`: `app=185.7 MiB`, `worker=30.97 MiB`, `db=193.2 MiB`, `ocr=20.82 MiB`
  - `T+182s`: `app=391.9 MiB`, `worker=31.58 MiB`, `db=233 MiB`, `ocr=20.46 MiB`
  - `T+362s`: `app=399.6 MiB`, `worker=23.61 MiB`, `db=233.6 MiB`, `ocr=20.42 MiB`
  - `T+542s`: `app=400.5 MiB`, `worker=29.41 MiB`, `db=233.1 MiB`, `ocr=20.82 MiB`
  - `T+722s`: `app=512.8 MiB`, `worker=30.48 MiB`, `db=240.5 MiB`, `ocr=21.41 MiB`
  - `T+900s (after)`: `app=491 MiB`, `worker=30.13 MiB`, `db=235 MiB`, `ocr=21.25 MiB` (Node heap stabilized below `515 MiB`; DB/worker/OCR flat).

## Earlier Micro-Benchmarks & Database Query Plans
- `GET /health/ready` (c=10, 200 reqs, 0 err): `463.1 req/s`, `p50 = 11.49 ms`, `p95 = 111.29 ms`, `p99 = 128.33 ms`.
- `GET /api/v1/dashboard` (c=8, 120 reqs, 0 err): `146.5 req/s`, `p50 = 51.74 ms`, `p95 = 73.39 ms`, `p99 = 78.08 ms`.
- `GET /api/v1/ledger/journals?limit=50` (c=8, 120 reqs, 0 err): `333.4 req/s`, `p50 = 23.48 ms`, `p95 = 28.86 ms`, `p99 = 30.63 ms`.
- `importCsv` (2,000 rows via `UNNEST` + duplicate replay + conflict quarantine): verified in `ledgercore.integration.test.ts` (`648 ms` test duration in latest Vitest run).
- `EXPLAIN (ANALYZE, BUFFERS)` on `journals JOIN postings WHERE tenant = 'demo' ORDER BY j.id DESC, p.account DESC LIMIT 50`: uses `Bitmap Index Scan on journals_tenant_id_cover_idx` (`011_cs_foundations.sql`), Planning Time `0.367 ms`, Execution Time `0.440 ms`.

## Frontend Production Bundle (`apps/web vite build`)
- Initial JS entry (`index-*.js`): `289.84 kB` (**`90.65 kB` gzip**) — under the `200 kB` gzip target.
- Main CSS (`index-*.css`): `35.19 kB` (**`9.72 kB` gzip**).
- Route-level lazy chunks: `0.96 kB – 10.06 kB` gzip each; `VirtualTable` chunk: **`12.12 kB` gzip**.
