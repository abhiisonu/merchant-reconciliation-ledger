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

For a disposable local demo only, set DATABASE_URL to its loopback owner connection and run `node scripts/verify-lease.mjs` after building. This queues work for a unique synthetic tenant and verifies that an obsolete worker cannot commit. Stop incoming writes and the worker before running the parity drill. It compares a dump snapshot with the source; concurrent writes can cause an expected mismatch. Use `node scripts/verify-restore.mjs` to restore a custom dump into a new database and verify accounting, audit and archive fingerprints. Set COMPOSE_PROJECT_NAME if using a nondefault project. The automated restore drill removes its own scratch database and temporary dump after checking them.

## Recovery drill

Run from the repository root in PowerShell. Use a new target database for every restore. Only use trusted PostgreSQL custom archives. A full backup contains session and account data and must stay private.

```powershell
./scripts/backup.ps1 -OutFile ./backups/demo.dump
./scripts/restore.ps1 -BackupFile ./backups/demo.dump -TargetDatabase rupeetrace_drill
docker compose exec -T db psql -U rupeetrace -d rupeetrace_drill -c "SELECT count(*), sum(amount) FROM postings"
```

The restore script refuses an existing target. The application stays connected to the original database. The automated recovery check now compares SHA-256 row fingerprints and counts for every public table, checks sequence values and their `is_called` state, verifies balanced journals and archive digests, and checks restored tenant isolation. The check is part of CI after the API replicas and workers stop. Run it on a quiescent disposable database because concurrent changes invalidate source-to-restore parity.

## Performance

A historical Docker Desktop run of the [k6 scenario](../tests/load/rupeetrace.k6.js) with 10 virtual users for 20 seconds made 5,008 requests including login, readiness, journal reads and audit verification. All checks passed. Aggregate p95 was 13.5 ms. This small synthetic read workload does not establish capacity for concurrent writes or large tenants.

Run `k6 run tests/load/rupeetrace.k6.js` against the local demo. Run `node scripts/benchmark.mjs` after building to measure individual endpoints and inspect a query plan. The benchmark also runs reconciliation.

## Boundaries

The demo assumes a trusted local machine. A production deployment would need independently managed credentials and least-privilege service roles, TLS, secure cookies, external monitoring, a tested backup retention policy and independent accounting and security review. Audit history shares the database trust boundary. The browser suite exercises Chromium and includes an automated accessibility check on the overview. Manual assistive technology testing remains outstanding.




Migration 032 cancels unredeemed invitations without an active administrator issuer in the same workspace. It requires READ COMMITTED for period changes and journal posts so waiting writers can see committed closures. Application writes use this isolation by default. Migration 033 widens cumulative balances to integral numeric(38,0). Journal legs remain bounded bigint paise. Schedule a maintenance window for the account balance table rewrite and verify the trial balance and integrity report before reopening access.

Hosted credential rotation requires a coordinated restart of the API and worker with the new distinct service secrets. Startup rotates the PostgreSQL login passwords under an advisory lock. Established database connections remain valid until closed.

Run `pnpm verify` with Docker available. The test command creates and removes its own disposable PostgreSQL cluster and never uses the demo database.

Migration 039 withdraws runtime grants on retired outbox, Merkle and document archive tables. Their historical rows remain available to the migration owner for backup and restoration. Stop old workers before upgrading. Tenant-scoped UUID pagination is indexed; substring search remains a linear scan of candidate tenant references and UUID order is not chronological.

## Shared infrastructure and synchronization

The production API uses PostgreSQL-backed token buckets with atomic consumption and worker-side expiration. Configure `RAZORPAY_SYNC_ENABLED=true` for a dedicated merchant workspace after configuring its provider credentials. Optional `RAZORPAY_SYNC_FROM` establishes the initial bank catch-up date. Jobs run on a 15-minute cadence, claim expiring leases, back off after failures, and use overlapping date windows for bank imports. The Financial Operations panel displays the last successful sync and failure count. All instances must use the same database; database primary failover is an external infrastructure responsibility.

Run the disposable multi-instance verification locally:

```sh
docker compose -f compose.yaml -f compose.multi.yaml --profile demo up -d --build --wait --scale worker=2
node scripts/verify-multi-instance.mjs
node scripts/verify-replica-failover.mjs
docker compose -f compose.yaml -f compose.multi.yaml --profile demo down
```

The failover check stops and restarts the disposable second API, verifies a shared session and background job completion, and confirms the replica recovers. Do not run the failover check against a production project.
