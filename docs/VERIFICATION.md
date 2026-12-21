# Placement release verification

The implementation in e44d3ad passed the following local checks on a disposable PostgreSQL 17 Compose stack.

| Check | Result |
| --- | --- |
| Package build, type checks, lint and boundaries | Passed |
| Database/domain/application/web/API tests | 6 + 30 + 3 + 56 + 65 = 160 passed |
| Full API lifecycle | Passed, including concurrent review, refunds, chargebacks, reversals, tenant isolation and worker completion |
| Chromium browser | Seven workflows passed, including actual-format API JSON and bank CSV upload, conversion, validation and commit |
| Public demo browser | One workflow passed locally and at the deployed URL, including approval, zero-net balance, reset and edited evidence |
| Dependency audit | No known production vulnerabilities at execution |
| Worker lease displacement | Stale claimant rolled back; replacement committed exactly one reconciliation |
| Database dump and restore | Passed after incoming writes stopped; zero unbalanced journals, matching accounting and audit fingerprints |
| Representative synthetic benchmark | 4,600 records, all 280 expected settlements matched, no unexpected settlement proposals |

The restored database contained 2,067 audit events. A concurrent-write restore comparison initially failed because the source changed after the dump snapshot. The quiescent repeat passed. See [operations](OPERATIONS.md) and [benchmarks](BENCHMARKS.md) for commands and limitations.

[GitHub Actions](https://github.com/abhiisonu/merchant-reconciliation-ledger/actions) provides independent build evidence. The public Pages deployment exposes its deployed commit in [version.txt](https://abhiisonu.github.io/merchant-reconciliation-ledger/version.txt).
