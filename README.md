# RupeeTrace — Financial Reconciliation & Transaction Integrity Engine

A merchant receives ₹9,800 against a ₹10,000 sale. Is ₹200 missing, or did the processor deduct a fee? **RupeeTrace** traces the invoice, payment, payout and independent bank credit, shows the proposed accounting entries and lets a reviewer approve or dispute the match.

**TypeScript · React 19 · Fastify · PostgreSQL 17 · Docker Compose**

![Financial overview and unsettled bank credits](docs/images/overview.png)

[Architecture](docs/ARCHITECTURE.md) · [Accounting](docs/ACCOUNTING.md) · [Foreign currency](docs/FX.md) · [Operations](docs/OPERATIONS.md) · [Database failover](docs/DATABASE_HA.md) · [Limits](docs/LIMITATIONS.md) · [Benchmarks](docs/BENCHMARKS.md) · [Engineering walkthrough](docs/INTERVIEW.md) · [Verification results](docs/VERIFICATION.md) · [Full-stack guest hosting](docs/PUBLIC_DEMO.md)

[Launch the full-stack application](https://rupeetrace-live.onrender.com/) to open an isolated guest workspace backed by managed PostgreSQL. The first request after idle may take about a minute on the free hosting plan. The [browser-only matching demonstration](https://abhiisonu.github.io/merchant-reconciliation-ledger/) and [90-second walkthrough](https://github.com/abhiisonu/merchant-reconciliation-ledger/releases/tag/placement-v1) are also available. Use synthetic data only.

## Run locally

With Docker Compose v2 running, use the following commands.

```sh
git clone https://github.com/abhiisonu/merchant-reconciliation-ledger.git
cd merchant-reconciliation-ledger
docker compose --profile demo up -d --build --wait
```

Open [localhost:8080](http://localhost:8080). Sign in as `analyst` with `synthetic-demo`. The same password works for `auditor` (read only) and `admin` (period controls). Use synthetic data only. The app and database bind to loopback. Set `RX_PORT` or `RX_DB_PORT` to change the default host ports 8080 and 55432.

1. Choose **Load Sample & Reconcile** on the empty dashboard. The [12-row sample](fixtures/indian-merchant-worked.csv) includes a bundled payment, a partial payment and an unmatched bank credit.
2. Open **Reconciliation**. Review and approve the invoice and payment bookings for `ORD-9001`. Select **Run Engine** to generate the dependent matches.
3. Approve the allocation and net settlement. For this order, revenue is ₹10,000, processing fees are ₹200 and the bank debit is ₹9,800. The clearing and receivables balances for the order return to zero.
4. Inspect the journal and trial balance. In **Exceptions**, investigate `NEFT-HDFC-UNMATCHED`. The ₹450 credit has no supporting payout.
5. Reverse the allocation under **Invoices & Payments** and the settlement under **Audit & Reversals** before reversing the original bookings. Each reversal preserves the original entries.

Stop with `docker compose --profile demo down`. The database volume persists.

![Reviewing proposed postings alongside their source evidence](docs/images/review.png)

## Design

| Component | Responsibility |
| --- | --- |
| [Domain](packages/domain/src/reconciliation.ts) | Integer paise, deterministic matching, bounded subset search and ambiguity detection |
| [Application](packages/application/src/reconcile.ts) | Review decisions, evidence comparisons, row locks and subledger updates |
| [PostgreSQL](apps/api/migrations) | Tenant policies, balanced journal posting, immutable history, account balances and job storage |
| [API](apps/api/src/routes.ts) | Modular route plugins, shared PostgreSQL rate limiting, HMAC-SHA256 webhooks, paginated streaming CSV exports |
| [Worker](apps/worker/src/worker.ts) | `FOR UPDATE SKIP LOCKED` reconciliation, retryable reconciliation and integrity jobs |
| [Web](apps/web/src/views) | Review, exceptions, ledger, period controls and audit inspection |

A new import invalidates pending proposals when it inserts evidence. Rerunning the engine refreshes eligible proposals. A reviewer cannot approve a stale decision. Search groups beyond the subset solver's 20-candidate bound require manual review.

## Investigate and correct a settlement

The bank reconciliation panel compares imported credits with posted settlements and shows the difference. Open a credit to inspect the original evidence fingerprint, linked payout and payment, fee, invoice allocations and journal history. When both a payout and a bank credit lack a link and their amounts agree, a reviewer can record supporting evidence and confirm the match. The server checks eligibility again before posting.

Use **Dry run** to preview how the reconciliation engine would change the queue. Exact proposals may be reviewed and posted in a single transaction. CSV and TSV files with different headers can be mapped before validation. Start with an explicit evidence kind and monetary unit.

### Refunds and chargebacks

In **Invoices & Payments**, select **Payments** and **View returns**. Start with an already settled payment and the confirmed bank debit. Unallocate any invoice amount needed for a partial or full return. Enter the bank reference, date and amount, review the journal and post it. For chargebacks, record any fee charged with that same debit. A confirmed bank credit can reverse a recorded return without changing the original journal.

[Return accounting and scope](docs/RETURNS.md)

### Gateway and bank statement formats

The import screen recognizes a documented Razorpay settlement API JSON export, selected decimal-INR settlement CSV layouts and Indian bank credit statements. Review the converted rows before committing. The sample files are synthetic records modeled on these layouts. The reported credit determines whether fee includes tax when available. Unsupported transfer groups require separate review. See [format notes](docs/IMPORT_FORMATS.md).

## Payment collection

An independently configured merchant workspace can create Razorpay-hosted payment links, verify capture, track refunds, synchronize RazorpayX bank transactions, reconcile mixed payout deductions, and accept or contest gateway disputes. See [gateway integration](docs/RAZORPAY.md) for setup, supported operations and accounting boundaries.

## Verify

Use Node.js 24, pnpm 11.25.0 and Docker. The package tests launch their own disposable PostgreSQL instance. The end-to-end and browser checks require a separate local demo running on its default ports.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm audit --prod
pnpm test:e2e
pnpm exec playwright install chromium
pnpm test:browser
```

- [Database tests](apps/api/src/ledgercore.integration.test.ts) cover tenant isolation, parallel allocations, stale approvals, period locks, transaction retries and replaying a 2,000-row import.
- [End-to-end test](scripts/e2e-verify.mjs) verifies the worker, settlement fees, duplicate rejection, unallocation, compensating journals and restoration of account balances.
- [Browser test](tests/browser.spec.mjs) exercises the 11 views, an automated overview accessibility scan, mobile navigation, sign-out and read-only access.
- [Operations and verification notes](docs/OPERATIONS.md) cover backup, restore, performance measurements and deployment limits.

The local demonstration uses synthetic records. Optional Razorpay merchant collection is configured separately and disabled in demo mode. No bank account connection or live merchant transaction has been verified. Demo credentials and database privileges are unsuitable for an internet-facing deployment.
