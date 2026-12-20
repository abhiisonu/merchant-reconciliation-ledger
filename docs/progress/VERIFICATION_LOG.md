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

The corrected Compose configuration passed [GitHub Actions on Linux](https://github.com/abhiisonu/merchant-reconciliation-ledger/actions/runs/50475848736). Separate Playwright checks in Firefox and WebKit visited all eleven views and opened bank details at mobile width. The full nine-test browser run used Chromium.

### Interrupted worker and standalone proofs

With a running worker and DATABASE_URL pointing to the disposable loopback database, `node scripts/verify-lease.mjs` held a synthetic merchant lock and observed a blocked worker transaction through PostgreSQL. The drill replaced the claim before releasing the lock. The displaced transaction left zero runs. Retrying the job recorded one completed run on the second attempt. This exercises lease displacement without killing the database.

The earlier standalone proof scripts referenced retired import and review routes. Provision a new synthetic analyst in a unique empty tenant in a disposable demo with the API member CLI, then set PROOF_LOGIN and PROOF_PASSWORD to that account. PROOF_URL defaults to http://127.0.0.1:8080/api/v1/. Run `node scripts/demo-proof.mjs` followed by `node scripts/access-proof.mjs`. The demo must also have its seeded auditor and other-analyst. Observed six source rows, six duplicate retries, five pairs of competing approvals with one success each, one unmatched bank credit and the expected balances. The second script verified auditor denial, foreign tenant exclusion, a dependent reversal conflict, one successful settlement compensation, rejection of a repeat, and session invalidation.

### Dependency outage drill

The API initially exited when PostgreSQL terminated an idle client. In the corrected build the pool listener recorded only code 57P01 and a fixed message. With COMPOSE_PROJECT_NAME=rtverify, `node scripts/verify-outage.mjs` stopped the disposable database, observed liveness 200, readiness 503 and the open circuit, then started the database again. Readiness recovered to 200 without a restart of either application process. The displaced-lease drill and HTTP end-to-end verification passed again after recovery. All 120 package tests passed on the upgrade cluster after the fix. A separate Redis interruption left login and dashboard at 200 with a healthy ledger. Local rate limiting during fallback does not establish cluster-wide quotas.

### Continuation verification · 20 December 2026

Verified the uncommitted maturation batch on top of `208bb29` against disposable `rtverify` (`127.0.0.1:8098`, PostgreSQL `55438`, `schema_migrations` at `34|033_account_totals`):

- Fixed missing `ruleId`, `ruleVersion`, and `date` fields in the mock proposal fixture in `tests/financial-controls.spec.mjs`.
- `corepack pnpm -r build` and `corepack pnpm -r typecheck`: passed across all 7 workspace projects (`apps/web` entry bundle `306.08 kB`, `95.16 kB` gzip).
- `corepack pnpm lint` and `git diff --check`: passed (`0` warnings/errors).
- `corepack pnpm -r test`: passed (`apps/api` `16` test files, `68` tests).
- `corepack pnpm audit --prod`: `No known vulnerabilities found`.
- `corepack pnpm test:e2e`: passed.
- Playwright (`tests/browser.spec.mjs`, `tests/documents.spec.mjs`, `tests/financial-controls.spec.mjs`): `12/12` passed (`6` browser, `3` documents, `3` financial controls).
- `node scripts/verify-worker-ocr.mjs`: passed cold-start worker recovery with PostgreSQL stopped and natural 2-minute lease expiry recovery of a `document.ocr` job without storing a preview image.
