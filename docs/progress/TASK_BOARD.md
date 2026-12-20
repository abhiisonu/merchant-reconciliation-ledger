# Engineering board

| Scope | Owner | State | Record |
| --- | --- | --- | --- |
| Settlement ambiguity, allocations, returns and event replay | Finance | Targeted checks passed | [Financial evidence](FINANCE.md) |
| Identity lifecycle, recovery, roles and MFA | API | Targeted checks passed | [Identity evidence](IDENTITY.md) |
| Archive processing, browser state and accessibility | Web | Automated coverage passed | [Browser evidence](INTERFACE.md) |
| Upgrades, worker, restore and load | Operations | Local rehearsal passed | [Verification](VERIFICATION_LOG.md) |
| HTTPS and service isolation | Operations | Loopback only | [Runtime](RUNTIME.md) |
| Independent complete audit and production readiness | Release | Local complete; external gates open | [Blockers](BLOCKERS.md) |
| Red-team hardening (`RT-01`–`RT-04`) | Security/Platform | Remediated & verified (`e38cd7c`, `65f7be1`) | [Verification](VERIFICATION_LOG.md) |
| 4-agent deep adversarial audit (`DA-01`–`DA-08`, migration `034`, `policy.xml`) | All | Remediated & verified | [Verification](VERIFICATION_LOG.md) |
| Concurrent export and audit proof completeness | Ledger | Targeted checks passed | ledgercore.integration.test.ts |
| Worker loss during recognition | Operations | Recovery observed after real lease expiry | verify-worker-ocr.mjs |
| Period closure, return precision and cumulative balances | Ledger | Database regression checks | Migrations 032 and 033 |
| Whole-project directive | Release | Conditionally ready (external blockers) | [Directive](DIRECTIVE.md) |
