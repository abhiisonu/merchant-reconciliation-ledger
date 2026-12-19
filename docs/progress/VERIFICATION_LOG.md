# Integrated verification · 19 December 2026

The local baseline included upgrades beyond a106207. Baseline pnpm verify passed 114 tests and the initial JavaScript bundle measured 303.85 kB, 94.41 kB gzip. The initial combined run found a manual settlement regression. [The financial record](FINANCE.md) describes its correction. The following checks used disposable synthetic data.

| Command or exercise | Observed result |
| --- | --- |
| pnpm install --frozen-lockfile | Fresh detached checkout installed in 19 seconds with Node 24.22.3 and pnpm 11.25.0. The Docker builder also installed from the frozen lockfile. |
| pnpm audit --prod | No known vulnerabilities reported at execution. This is dependency scanner evidence only. |
| docker compose -f compose.yaml -f compose.ocr.yaml --profile demo up -d --build --wait | Isolated project rtverify, loopback HTTP 8098 and database 55438. All required services healthy. |
| PostgreSQL 17.9 upgrade | Installed the 18 SQL files from a106207 in a separate cluster with migration records. The current migrator preserved the original role grants via rename. Fresh and upgraded clusters reached 31 records through 030 including 018a. |
| pnpm verify against the upgraded cluster | Build, type checking, lint, module boundaries and Unicode checks passed. Database 3, domain 27, web 38, application 2 and API 50. Initial JavaScript 304.93 kB, 94.69 kB gzip. |
| pnpm test:e2e | Passed live API, import, worker and outbox, allocations and settlements, returns, reversals, audit, OpenAPI discovery, telemetry and tenant isolation. |
| pnpm exec playwright test tests/browser.spec.mjs tests/documents.spec.mjs --workers=1 | Edge 9 passed in 38.0 seconds including PDF batch failures, worker OCR deletion, appearance persistence and two-tab logout. [Visual evidence](INTERFACE.md). |
| node scripts/ocr-benchmark.mjs | 30 of 30 expected text fragments found across six synthetic images. Invalid image and truncated PDF both returned 422. Matching substrings does not prove all fields were parsed correctly. |
| node scripts/benchmark.mjs | 440 successful requests. Readiness, dashboard and journal p95 were 63.46, 194.93 and 45.80 ms. Earlier local values were 61.26, 214.87 and 97.54 ms. Datasets, load and body consumption differed, so this does not establish a speedup. |
| node scripts/soak-test.mjs | Six clients, 90 seconds, 4,678 reads and 1,167 writes. No HTTP or transport errors. p50 22.96 ms, p95 85.89 ms, p99 132.22 ms. Job completion observed after worker restart and integrity healthy. Application memory samples rose from 199.3 to 333.4 MiB. Long-run stability is unverified. |
| node scripts/verify-restore.mjs | Restored a custom dump into a new random database. 1,385 audit rows, three archived documents, 16 return events. Posting and document fingerprints matched. Zero unbalanced journals or corrupt originals. Tenant isolation check passed. |
| node scripts/verify-runtime.mjs | [Separate loopback TLS rehearsal](RUNTIME.md) with restricted service roles. |

For default ports use the README commands. For isolated ports set RX_PORT, RX_DB_PORT, E2E_URL, BENCH_URL, DATABASE_URL and COMPOSE_PROJECT_NAME consistently. Set CHROMIUM_PATH for a system browser. Run load tests only on a disposable demo. The soak writes journals and restarts the worker. Quiesce writes before verifying the restore.

Previous development measurements in the historical reports apply to different revisions. The strict release gate remains incomplete as listed in [BLOCKERS.md](BLOCKERS.md).

The first GitHub run rejected a duplicate no-new-privileges entry when merging Compose files. The overlay now inherits this setting from the base service. Inspect the merged configuration with `docker compose -f compose.yaml -f compose.ocr.yaml --profile demo config`. Confirm one such option, read-only OCR, dropped capabilities and both API and worker membership in the isolated document network.
