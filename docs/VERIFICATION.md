# Placement release verification

## Financial view refresh and reversal history

At `23db706`, the local build, type checks, lint, architecture checks, production dependency audit and 179 package tests passed. The 14 Chromium tests and API lifecycle checks ran against disposable demo and guest installations. The audit screen refreshes after allocation. The reversal picker requests the latest 200 eligible decisions after excluding rejected, reversed and allocation entries within the tenant. The posting transaction still checks dependencies.

Three synthetic runs of 4,600 records matched all 280 expected settlements each. On the preceding frontend revision `e19d6f3`, two API instances and two workers handled 40,371 requests in 20.03 seconds with 20 concurrent clients and zero load errors. Shared rate limiting and replica failover passed. The quiescent restore matched 51 tables and four sequences and passed accounting and isolation checks. These are local results. Provider transactions and production capacity remain unverified.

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

## Maintenance follow-up

Local maintenance verification passed all 161 package tests (66 API, 56 web, 30 domain, 6 database and 3 application), along with build, type checks, lint, architecture and Unicode checks. Dependency audit reported no known production vulnerabilities. The 4,600-record synthetic merchant benchmark again matched all 280 expected settlements.

The package verification now provisions an isolated PostgreSQL 17 cluster for each run. Credential rotation is covered by authentication checks for both service logins before and after changing both passwords. Legacy runtime grants are denied by the database role regression. Page publication is manual while deployment is paused.

## Razorpay collection

Local package verification passed 162 tests, including the new PostgreSQL-backed collection lifecycle. The transport simulator verifies credential use, provider request identity, lost responses, concurrent link creation and refunds, administrative access, signed and replayed webhooks, out-of-order refund delivery, settlement evidence and the existing accounting return/integrity checks. The real Razorpay Test Mode checkout, settlement and webhook delivery require independently provisioned merchant credentials and a reachable endpoint.

## Bank, offsets and disputes

Local verification with a disposable database passed 163 package tests, including bank synchronization replay and changed-data rejection, evidence upload, dispute draft/submit/accept and signed webhook replay, exact mixed settlement posting with refund and chargeback fees, duplicate transfer replay, bank credit status and balanced journal integrity. Provider requests use a contract simulator; actual gateway and bank accounts have not been connected.

## Gateway recovery

Verification covers a later won-dispute principal credit, a separate reversed fee, an absent report UTR resolved through the settlement ID, exact provider transfer and bank evidence, unchanged replay after provider status changes, excess recovery rejection, restored payment availability, and zero financial integrity discrepancies. Live provider verification still requires merchant credentials.

## Adjustment accounting review

The local gateway test verifies both credit and debit adjustments in the same positive transfer, explicit suspense acknowledgement, exact independent bank reconciliation, administrator-only review, rejection of control accounts, duplicate and concurrent review behavior, the deferred suspense-posting guard, clearance of the suspense balance and ledger integrity. Live gateway and bank access use separately provisioned merchant credentials.

## Dispute reserves, foreign currency and multi-instance operation

The local package verification passed 168 tests (73 API, 56 web, 30 domain, 6 database and 3 application). PostgreSQL integration checks include temporary principal holds, release and final loss, partial foreign currency settlement and realized gains/losses, shared rate limiting and concurrent gateway synchronization. Provider operations use a contract simulator.

Two API replicas and two workers against one disposable PostgreSQL cluster completed a 60-second load run with 74,323 requests and zero errors. The shared limiter returned eight expected HTTP 429 responses during its separate rate-limit probe. Stopping and restarting the second API preserved the shared session and job execution. See [benchmarks](BENCHMARKS.md).

## Recovery and foreign settlement regression

The HTTP end-to-end scenario posts a synthetic USD invoice, imports independent INR bank evidence, checks administrative authorization, settles the invoice, replays the same request, validates exact account deltas and verifies tenant isolation. Its populated disposable database was backed up and restored with matching row fingerprints across 50 tables and matching state for four sequences. CI runs the same restoration check after stopping the API replicas and workers. The integration suite verifies that direct runtime writes and import rollback requests cannot invalidate bank evidence attached to a foreign currency settlement.

## Synchronous primary failover and merchant webhook recovery

The local three-node Patroni lab survived a forced primary process termination while one of three etcd members was stopped. The API reconnected through HAProxy, the original session and acknowledged foreign currency journal remained accessible, the same write replayed without duplication, a new bank-evidenced settlement posted, and a worker job completed. The total observed exercise through the successful post-failover job took 36.4 seconds, including control-plane shutdown. The original primary rejoined as a standby. The drill exposed a worker exit when all database sockets closed; retaining the worker's polling timer fixed the failure, and the repeat passed without either application process restarting. See [database failover](DATABASE_HA.md).

The Razorpay integration persists validated webhook resource identifiers before acknowledging receipt. The integration test injects a provider transport failure, confirms the event remains pending, retries with two competing processors and checks single completion with payload removal. The financial operations view reports pending and retrying events. The actual merchant probe remains blocked by absent activated Test Mode credentials and real merchant evidence.

## Public HTTPS preview

The full guest sandbox was started on a fresh PostgreSQL database behind a temporary Cloudflare HTTPS tunnel. The public HTTP verification passed secure session cookies, guest tenant isolation, CSV import, durable reconciliation jobs, approval, balanced journals, bank reconciliation and logout. The hosted Chromium test also passed through the public HTTPS address, including independent guest workspaces and sample import. This preview depends on the local host and tunnel process; it is distinct from a managed production deployment. GitHub Pages was published and its version endpoint confirmed the verified application source revision.

## Managed cloud deployment

The [full-stack guest deployment](https://rupeetrace-live.onrender.com/) now runs on Render Free with a separate Neon Free PostgreSQL 17 project in Singapore. The HTTPS health endpoint reported database readiness. The public API test passed secure sessions, guest isolation, CSV import, durable worker processing, approval, bank reconciliation, balanced ledger and logout. The hosted Chromium workflow passed sample import and independent guest workspace isolation through the stable cloud address. This deployment uses synthetic guest data; live payment and banking verification still requires activated merchant accounts. The free deployment is subject to cold starts and usage limits.

## Hosted merchant profile

Local verification passed 169 package tests, including the hosted-profile integration test against a disposable PostgreSQL database. It verifies first-admin creation, password preservation across restarts, rejection of existing guest data, and rejection of guest, tenant and gateway-mode changes on an initialized merchant database. A disposable Docker merchant installation also passed readiness, administrator login, guest-session denial, payment configuration status, inbox status, dashboard access and logout using synthetic provider credentials. The dedicated Test Mode HTTP acceptance script requires actual merchant credentials; it cannot execute provider operations without them. The public guest deployment remains isolated from merchant operations.

## Independent audit remediation

The regression suite now exercises checked-out connection errors, replacement evidence after reversal, remaining receipt review, refund recovery after a lost response, dead-lettered webhook events, abandoned guest template reclamation and repeated proposal-review requests. The financial-controls browser suite is part of CI, including the proposal navigation regression with a missing rule identifier. Dashboard integrity verification is explicit and the overview uses projected account balances. The audit's original double-refund and lock-order claims were corrected by its second review; provider refund idempotency and existing tenant-lock ordering were preserved. The existing schema versions and deployed data were preserved. No actual provider transaction was verified in this pass.
