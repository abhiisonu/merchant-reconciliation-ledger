# Operations and verification

## Local environment

Compose runs PostgreSQL 17, a one-shot migration service, the API serving the compiled frontend and a separate worker. Migrations run in filename order under an advisory lock. The current database name is `rupeetrace`. For an older installation, keep the original database and owner connection settings or restore to a dedicated cluster with the original roles. Stop old services before migration 018a renames the workspace role. Migration 028 expires pending recovery codes. Issue replacements after upgrade.

- Check process health at `/health/live` and database readiness at `/health/ready`.
- Inspect `/metrics` for request counts, latency buckets and transaction health. The authenticated `/api/v1/openapi.json` route lists registered operations and authentication metadata. The registered routes and contract schemas are authoritative.
- Inspect logs with `docker compose --profile demo logs --tail 50 app worker`.
- CSV imports accept up to 5,000 rows per file and 50,000 evidence rows per tenant. Amounts are integer paise. Order references are case-insensitive. Payment and payout ID links preserve case.
- Signed ledger legs use debit-positive and credit-negative values. A bank credit serves as settlement evidence. Importing it alone creates no journal.

## Failure drills

For database interruption testing, create a separate disposable demo with a Compose project name beginning with rtverify. Set COMPOSE_PROJECT_NAME to that project and run `node scripts/verify-outage.mjs`. This deliberately stops the database and restarts it in cleanup. The test checks liveness, readiness, circuit recovery and process continuity. If interrupted during shutdown, start the database with `docker compose start db` in that verification project. Never point the exercise at a shared service.

For a disposable local demo only, set DATABASE_URL to its loopback owner connection and run `node scripts/verify-lease.mjs` after building. This queues work for a unique synthetic tenant and verifies that an obsolete worker cannot commit. Use `node scripts/verify-restore.mjs` to restore a custom dump into a new database and verify accounting, audit and archive fingerprints. Set COMPOSE_PROJECT_NAME if using a nondefault project. The automated restore drill removes its own scratch database and temporary dump after checking them.

## Recovery drill

Run from the repository root in PowerShell. Use a new target database for every restore. Only use trusted PostgreSQL custom archives. A full backup contains session and account data and must stay private.

```powershell
./scripts/backup.ps1 -OutFile ./backups/demo.dump
./scripts/restore.ps1 -BackupFile ./backups/demo.dump -TargetDatabase rupeetrace_drill
docker compose exec -T db psql -U rupeetrace -d rupeetrace_drill -c "SELECT count(*), sum(amount) FROM postings"
```

The restore script refuses an existing target. The application stays connected to the original database. An earlier recovery drill compared 13 migrations and 28 public tables (the current schema has 35 migrations through `034_hardening_and_indexes.sql`), with matching ordered checksums of 132 postings and 135 audit events in the two databases.

## Performance

A Docker Desktop run of the [k6 scenario](../tests/load/rupeetrace.k6.js) with 10 virtual users for 20 seconds made 5,008 requests including login, readiness, journal reads and audit verification. All checks passed. Aggregate p95 was 13.5 ms. This small synthetic read workload does not establish capacity for concurrent writes or large tenants.

Run `k6 run tests/load/rupeetrace.k6.js` against the local demo. Run `node scripts/benchmark.mjs` after building to measure individual endpoints and inspect a query plan. The benchmark also runs reconciliation.

## Optional document processing

Use the Compose overlay (`-f compose.yaml -f compose.ocr.yaml`) described in the README. The OCR service binds only to an internal container network and runs as an unprivileged user with a read-only filesystem, locked-down ImageMagick `policy.xml`, 512 MB memory limit, and no database credentials. The browser submits up to eight files serially. The service accepts up to two concurrent requests, up to 5 MB each. PNG and JPEG inputs are limited to 5,000 pixels per side and 12 megapixels, with a 12-second recognition limit. PDFs are limited to four pages and a 32-second processing budget. Each PDF page is rasterized locally before recognition and returned with its preview. Reloading the application clears the in-memory previews and any uncommitted corrections.

To verify the OCR flow against the optional stack, run `pnpm exec playwright test tests/documents.spec.mjs --workers=1`. The fixtures cover clean and lower-contrast invoice images, an empty image, a PDF with a text page and a scanned page, a damaged PDF, and a PDF over the page limit. The suite checks source regions, per-file results, exact INR conversion, and the multi-row import preview. These synthetic fixtures measure workflow behavior. Real-document accuracy requires a representative corpus.

## Boundaries

The demo assumes a trusted local machine. A production deployment would need independently managed credentials and least-privilege service roles, TLS, secure cookies, external monitoring, a tested backup retention policy and independent accounting and security review. Audit proofs and checkpoints share the database trust boundary. The local relay records delivery digests without sending events to an external broker. The browser suite exercises Chromium and includes an automated accessibility check on the overview. Manual assistive technology testing remains outstanding.

## Upgrading document recognition

Stop older workers before migration 031. Take and verify a protected backup before upgrade. The migration removes legacy raster previews from recognition results and replaces detailed recognition failures with a generic message. It preserves source archives, page order and word geometry. Existing backup copies retain the original data and require a separate retention policy. Restart the matching API and worker builds together.

To exercise recovery, use a disposable loopback Compose project named rtverify, set COMPOSE_PROJECT_NAME and DATABASE_URL to that project, build the packages and install Playwright Chromium or set CHROMIUM_PATH. Run `node scripts/verify-worker-ocr.mjs`. The drill stops PostgreSQL, restarts the worker, pauses recognition, kills the claimant and waits for real lease expiry. Allow at least four minutes. Never run the drill against a shared workspace.

Migration 032 cancels unredeemed invitations without an active administrator issuer in the same workspace. It requires READ COMMITTED for period changes and journal posts so waiting writers can see committed closures. Application writes use this isolation by default. Migration 033 widens cumulative balances to integral numeric(38,0). Journal legs remain bounded bigint paise. Schedule a maintenance window for the account balance table rewrite and verify the trial balance and integrity report before reopening access.
