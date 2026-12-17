# Operations and verification

## Local environment

Compose runs PostgreSQL 17, a one-shot migration service, the API serving the compiled frontend and a separate worker. Migrations run in filename order under an advisory lock. The internal workspace and database identifiers retain the name `reconcilex` for compatibility.

- Check process health at `/health/live` and database readiness at `/health/ready`.
- Inspect `/metrics` for request counts, latency buckets and transaction health. The authenticated `/api/v1/openapi.json` route describes a subset of operations. The registered routes and contract schemas are authoritative.
- Inspect logs with `docker compose --profile demo logs --tail 50 app worker`.
- CSV imports accept up to 5,000 rows per file and 50,000 evidence rows per tenant. Amounts are integer paise. Order references are case-insensitive. Payment and payout ID links preserve case.
- Signed ledger legs use debit-positive and credit-negative values. A bank credit serves as settlement evidence. Importing it alone creates no journal.

## Recovery drill

Run from the repository root in PowerShell. Use a new target database for every restore. Only use trusted PostgreSQL custom archives. A full backup contains session and account data and must stay private.

```powershell
./scripts/backup.ps1 -OutFile ./backups/demo.dump
./scripts/restore.ps1 -BackupFile ./backups/demo.dump -TargetDatabase reconcilex_drill
docker compose exec -T db psql -U reconcilex -d reconcilex_drill -c "SELECT count(*), sum(amount) FROM postings"
```

The restore script refuses an existing target. The application stays connected to the original database. A local recovery drill compared 13 migrations and 28 public tables, with matching ordered checksums of 132 postings and 135 audit events in the two databases.

## Performance

A Docker Desktop run of the [k6 scenario](../tests/load/reconcilex.k6.js) with 10 virtual users for 20 seconds made 5,008 requests including login, readiness, journal reads and audit verification. All checks passed. Aggregate p95 was 13.5 ms. This small synthetic read workload does not establish capacity for concurrent writes or large tenants.

Run `k6 run tests/load/reconcilex.k6.js` against the local demo. Run `node scripts/benchmark.mjs` after building to measure individual endpoints and inspect a query plan. The benchmark also runs reconciliation.

## Optional document processing

Use the Compose overlay described in the README. The OCR service binds only to an internal container network and has no database credentials. It accepts one bounded PNG or JPEG request at a time and runs as an unprivileged user. Images above 5 MB, 5,000 pixels per side or 12 megapixels are rejected. The engine has a 12-second limit. The processor does not keep uploads on disk. Reloading the application loses the image and any uncommitted corrections.

To verify the OCR flow against the optional stack, run `pnpm exec playwright test tests/documents.spec.mjs --workers=1`. The test uses a clean invoice, a rotated lower-contrast invoice and an empty image. It checks selected fields and the import preview. The fixtures do not establish field-level accuracy for real documents.

## Boundaries

The demo assumes a trusted local machine. A production deployment would need independently managed credentials and least-privilege service roles, TLS, secure cookies, external monitoring, a tested backup retention policy and independent accounting and security review. Audit proofs and checkpoints share the database trust boundary. The local relay records delivery digests without sending events to an external broker. The browser suite exercises Chromium and includes an automated accessibility check on the overview. Manual assistive technology testing remains outstanding.
