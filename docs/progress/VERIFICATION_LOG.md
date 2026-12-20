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

### Independent red-team remediation & final release verification · 20 December 2026 (`65f7be1`)

Independent principal-engineer / adversarial red-team review uncovered and remediated `RT-01`–`RT-04` across `e38cd7c` and `65f7be1` (plus documented 3 financial semantic trade-offs in `docs/LIMITATIONS.md`):

- `RT-01` (`packages/database/src/circuitBreaker.ts`, `circuitBreaker.test.ts`): rejected malformed negative/non-integer RESP2 bulk lengths, capped buffer at `MAX_RESP_BYTES = 16_384`, added regression test.
- `RT-02` (`apps/api/src/rateLimit.ts`, `apps/api/src/app.ts`): immediate `"error"` return on Redis `-` replies, O(1) LRU eviction with LRU touch on denied buckets, split `/api/v1/account-recovery/redeem` prefix, and reused shared `encodeResp` / `MAX_RESP_BYTES` from `@rupeetrace/database`.
- `RT-03` (`services/ocr/server.mjs`): tracked active child processes and sent `SIGKILL` both on graceful shutdown and immediately on client disconnect (`AbortController` via `res.once("close")`).
- `RT-04` (`apps/api/src/identityLifecycle.ts`): enforced `auth_lockouts` across `/password/change`, `/mfa/enable`, `/mfa/disable`, `/ownership/transfer`, and `/account/close` (including TOCTOU recheck under advisory lock, persisted MFA failure counting across rollback, and lockout clearing on success).

Verification executed on exact commit `65f7be18557a97e56b2affc9334db01139c744a0` (`fingerprint: 89e59362b8627a27f08c06236651eb835b5f0e51a90cc3f21cedb1f51523a97d`):

- `corepack pnpm install --frozen-lockfile`: exit `0` (`Already up to date`).
- `corepack pnpm audit --prod`: exit `0` (`No known vulnerabilities found`).
- `corepack pnpm -r build`, `typecheck`, `lint`, and `corepack pnpm -r test`: exit `0` (`apps/api`: 16 files / 68 tests passed; `apps/web` entry bundle `306.08 kB` / `95.16 kB` gzip).
- `docker compose -f compose.yaml -f compose.ocr.yaml --profile demo config --quiet` and `+ compose.runtime.yaml config --quiet`: exit `0`.
- Rebuilt `rtverify` stack (`127.0.0.1:8098`, DB `55438`): `34|033_account_totals`; `merchant_api`, `merchant_worker`, `rupeetrace_workspace` all `rolsuper=f, rolbypassrls=f, rolcanlogin=f`; `rtverify-ocr-1` has `user=node readOnly=true capDrop=[ALL] secOpt=[no-new-privileges:true] mem=268435456 healthy`.
- `E2E_BASE_URL=http://127.0.0.1:8098 corepack pnpm test:e2e`: exit `0`.
- `node scripts/ocr-benchmark.mjs`: `30/30 (100.0%)` synthetic recall; `svg-polyglot-as-png` and `truncated-pdf` rejected with `422`.
- `tests/browser.spec.mjs --workers=1`: tests 1–5 passed on first run; test 6 timed out during host sleep and passed on re-run (`1.6s`).
- Security headers & private boundaries: `x-robots-tag: noindex, nofollow`, strict CSP, `nosniff`, `DENY`, COOP/CORP `same-origin`; `/robots.txt` returns `Disallow: /`; `/sitemap.xml` returns `404`; unauthenticated `/api/v1/*` returns `401` with `cache-control: no-store`.
- `node scripts/review.mjs --release`: `files: 286`, `broken: []`, `missing: []`, `incomplete: 0`, `unreviewed: 0`, `evidence: "CURRENT_SCOPE"`; exited `1` solely due to the 2 external blockers in `BLOCKERS.md`.

### 4-agent parallel deep adversarial audit & hardening · 20 December 2026

Four independent read-only audit subagents (Backend/Auth, Finance/DB, Frontend/UX, Worker/OCR/Infra) audited the actual source at `80afcfb`, uncovering and driving targeted fixes across 36 modified and 2 new files:

- **Critical XLSX financial corruption (`apps/web/src/lib/xlsx.ts`, `xlsx.test.ts`)**: stripped `[Red]`/`[Yellow]` color brackets, quoted literals (`"USD"`), and escaped chars before testing `/[ymd]/`, handled attribute order/single quotes/`applyNumberFormat="0"`, decoded numeric XML entities (`&#8377;`), stripped `<rPh>` phonetic tags, allowed `<v>` attributes, and matched zip keys case-insensitively.
- **Database hardening & index hygiene (`apps/api/migrations/034_hardening_and_indexes.sql`)**: `maintain_account_balance()` set `SECURITY DEFINER SET search_path = pg_catalog, public` with `INSERT, UPDATE` revoked from `rupeetrace_workspace`; narrowed `UPDATE` grants on `import_batches`, `invoices`, `allocations`, `settlements`, and revoked `UPDATE` on `outbox_events`; granted `DELETE` on `worker_heartbeats` to `merchant_worker`; replaced implicit `FOR ALL` worker pruning policies with explicit `FOR SELECT`/`FOR DELETE`; added 8 missing composite FK indexes + 3 operational indexes and dropped redundant `evidence_by_reference`.
- **Reconciliation, CSV, & webhook integrity (`packages/domain/src/reconciliation.ts`, `csv.ts`, `packages/application/src/ingestion.ts`, `webhooks.ts`)**: excluded case-variant `duplicate_external_id` rows from all downstream passes via `uniqueRows`; added `payment/<ref>` to `settle-batch/` evidence; switched CSV duplicate/conflict comparisons to normalized fields; detected rolled-back tombstones in both CSV import and webhook delivery instead of silently reporting `"duplicate"`; moved 50k limit check before `import_errors` insert; tightened webhook timestamp regex and gateway ID validation (120 chars max, no whitespace/controls/query delimiters).
- **API, Auth, Telemetry, & RESP2 (`apps/api/src/documents.ts`, `identityLifecycle.ts`, `routes/reconciliationRoutes.ts`, `app.ts`, `workbench.ts`, `rateLimit.ts`, `packages/database/src/circuitBreaker.ts`)**: propagated client disconnect abort signal to upstream OCR fetch + capped OCR JSON response at 64 MB + deduplicated concurrent `recognize-async` jobs; fixed accidental lockout on `mfa/disable` when MFA is not enabled (`409`); gated global `worker_heartbeats` and tx metrics to `admin` via `CircuitBreaker`; added `/api/v1/audit/merkle` rate limits; validated `x-request-id` and W3C `traceparent`; capped `snapshot()` `decisions` to 200; enforced RESP2 trailing CRLF, rejected `-0`, and validated `AUTH` + `*3` integer frames strictly.
- **Frontend correctness & UX (`ReconciliationView.tsx`, `IdentityLifecycle.tsx`, `SubledgerView.tsx`, `main.tsx`, `Credits.tsx`, `PaymentReturns.tsx`, `ExceptionsView.tsx`, `VirtualTable.tsx`, `importMapping.ts`)**: kept confirmation modal open on `review.onError` so error alerts render; closed `batch`/`preview` only on success; unified `anyBusy` gating; narrowed proposal paise regex; added ownership-transfer confirmation + `BroadcastChannel` sync and recovery code copy/confirm; added `enabled: subtab === ...` + 200ms debounced search in `SubledgerView`; showed retry screen on non-401 `/api/v1/me` outage and scoped `MutationObserver` to open toasts; replaced global `invalidateQueries()` in `Credits.tsx`; disabled mid-flight `Reverse` buttons; fixed green `badge-success` on `ignored` exceptions; stopped `VirtualTable` mobile collapse on refetch; stripped multiple trailing newlines in `importMapping.ts`.
- **Worker, OCR, Infra, Scripts, & Docs (`apps/worker/src/worker.ts`, `services/ocr/{server.mjs,Dockerfile,policy.xml}`, `compose*.yaml`, `deploy/nginx.conf`, `scripts/{e2e-verify,check-boundaries}.mjs`, `docs/{OCR_EVALUATION,OPERATIONS}.md`)**: added locked-down ImageMagick `policy.xml` (`PNG`/`JPEG` only, `64MiB`/`16MP`/`16MiB`), raised `ocr` `mem_limit` to `512m`, returned `411` on missing `Content-Length`, called `server.closeIdleConnections?.()`, pointed healthcheck at `/health`, added `worker` `depends_on: ocr: service_healthy`; updated worker to prune stale `worker_heartbeats`, add backoff/message on stale lock recovery, abort OCR fetches + clear/unref sleep timer on shutdown, use `statementTimeoutMs: 30_000` for background recon/integrity, and avoid burning `max_attempts` on OCR `429`; added `proxy_hide_header` + `$http_host` in `nginx.conf`; fixed `e2e-verify.mjs` `dead_letter` check and expanded `check-boundaries.mjs`; corrected stale claims in `OCR_EVALUATION.md` and `OPERATIONS.md`.

Verification executed against rebuilt `rtverify` (`127.0.0.1:8098`, DB `55438`):

- `corepack pnpm -r build` and `typecheck`: exit `0` across all 7 projects (`apps/web` entry bundle `306.71 kB` / `95.31 kB` gzip).
- `corepack pnpm lint`: `0 warnings and 0 errors` (`oxlint` 144 files / 96 rules, boundaries, unicode hygiene).
- `corepack pnpm -r test`: `packages/database` 6/6, `packages/domain` 35/35, `packages/application` 2/2, `apps/web` 60/60, `apps/api` 16/16 files (68/68 tests) including new regression tests in `xlsx.test.ts`, `circuitBreaker.test.ts`, `reconciliation.test.ts`, `ocrLifecycle.integration.test.ts`, and `projection.integration.test.ts` (owner-tamper vs `42501` workspace denial). `webhooksAndStreaming.integration.test.ts` re-verified `6/6` after `isValidGatewayId` refactor.
- DB catalog check: `schema_migrations` at `35|034_hardening_and_indexes`; `0` implicit `FOR ALL`/`INSERT`/`UPDATE` policies without `WITH CHECK`; `0` unindexed foreign keys.
- `docker compose -f compose.yaml -f compose.ocr.yaml -f compose.runtime.yaml config --quiet`: exit `0`.
- `E2E_BASE_URL=http://127.0.0.1:8098 corepack pnpm test:e2e`: exit `0`.
- `node scripts/ocr-benchmark.mjs`: `30/30 (100.0%)` synthetic recall with ImageMagick `policy.xml` and `64MiB` limits; both adversarial rejections returned `422`.
- Playwright (`12/12` passed): `browser.spec.mjs` 6/6, `documents.spec.mjs` 3/3, `financial-controls.spec.mjs` 3/3 (`E2E_URL=http://127.0.0.1:8098`).
- Noted non-blocking backlog (future work): shared persistent Redis socket pooling + TLS (`rediss://`); TOTP secret encryption at rest; server-side pending MFA setup secret; root-owned Docker runtime stage.

### Post-`0dc4ab9` independent review, clean-room DB, & optimization pass · 20 December 2026 (`5a62835`)

Independent review of `git diff 80afcfb..0dc4ab9` uncovered 3 regressions/gaps and 5 hardenings — all remediated and verified:

- **Critical (`apps/api/src/documents.ts`)**: switched client-disconnect abort listener from `req.raw` to `reply.raw` (Node 24 fires `req.raw`'s `close` as soon as upload body finishes reading, aborting live sync OCR requests).
- **High (`apps/web/src/views/IntegrityView.tsx`)**: guarded optional `txRetriesTotal`/`txFailuresTotal` so non-admin users (`analyst`/`auditor`) do not crash with `TypeError` on the Integrity view.
- **High (`packages/domain/src/reconciliation.ts`)**: migrated the remaining 3 `rows.filter(...)` calls (lines 692, 712, 857) to `uniqueRows.filter(...)` so case-variant duplicates cannot enter Pass 8 subset search or skew `detectFeeAnomalies`.
- **Medium/Low (`apps/worker/src/worker.ts`, `apps/web/src/lib/xlsx.ts`, `xlsx.test.ts`, `packages/application/src/webhooks.ts`, `scripts/e2e-verify.mjs`)**: bounded free `429` OCR retries to 1 hour from job creation; preserved `attempts` on graceful SIGTERM shutdown; replaced sequential `unescapeXml` with single-pass regex (fixing `&#x26;lt;` double-unescaping); enforced `encodeURIComponent(value).length <= 128` in `isValidGatewayId`; added `applyNumberFormat="0"`, `&#x26;lt;`, and case-insensitive zip entry checks in `xlsx.test.ts`; updated `e2e-verify.mjs` to verify non-admin telemetry returns `workers: []` and admin receives live worker heartbeat.
- **Optimization & Ops (`apps/api/src/routes/ledgerRoutes.ts`, `apps/web/src/main.tsx`, `apps/api/src/app.ts`, `apps/worker/src/worker.ts`, `compose.yaml`)**: added `?summary=1` path for `main.tsx` sidebar badge counts (`260.1 rps`, `p50=27.19ms`, `p95=31.29ms` vs `32.8 rps`, `p50=218.61ms`, `p95=334.89ms` for full live `/api/v1/dashboard` — **7.9× throughput, 10.7× lower p95**, zero stale cache); added numeric hop count & comma-separated CIDR/IP support for `TRUST_PROXY`; added `/tmp/worker-heartbeat` file touch and real Docker `healthcheck` to `worker`.

Verification evidence:

- **Clean-room PostgreSQL 17.9 cluster** (`docker run --rm postgres:17.9`, ephemeral port `55449`): `db:migrate` applied all `35` migrations (`001`–`034` incl. `018a`); `schema_migrations`: `35|034_hardening_and_indexes`; `0` implicit `FOR ALL`/`INSERT`/`UPDATE` policies without `WITH CHECK`; `0` unindexed foreign keys.
- `corepack pnpm -r build`, `typecheck`, `lint`, and `corepack pnpm -r test`: exit `0` across all 7 workspace projects.
- Rebuilt `rtverify` (`127.0.0.1:8098`, DB `55438`): `db`, `redis`, `ocr`, `worker` (via heartbeat healthcheck), and `app` all `Healthy`.
- `E2E_BASE_URL=http://127.0.0.1:8098 corepack pnpm test:e2e`: exit `0` (verifying RBAC on `/api/v1/operations/telemetry`).
- Playwright (`12/12` passed in `36.0s` against `127.0.0.1:8098`): `browser.spec.mjs` 6/6, `documents.spec.mjs` 3/3 (including live sync OCR), `financial-controls.spec.mjs` 3/3.
