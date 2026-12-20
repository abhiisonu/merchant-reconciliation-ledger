# RupeeTrace — Merchant Reconciliation Ledger

A merchant receives ₹9,800 against a ₹10,000 sale. Is ₹200 missing, or did the processor deduct a fee? **RupeeTrace** traces the invoice, payment, payout and independent bank credit, shows the proposed accounting entries and lets a reviewer approve or dispute the match.

**TypeScript · React 19 · Fastify · PostgreSQL 17 · Redis 7 · Docker Compose**

![Financial overview and unsettled bank credits](docs/images/overview.png)

[Release status](docs/progress/STATUS.md) · [Architecture](docs/ARCHITECTURE.md) · [Verification](docs/progress/VERIFICATION_LOG.md) · [Limits](docs/LIMITATIONS.md)

## Run locally

With Docker Compose v2 running, use the following commands.

```sh
git clone https://github.com/abhiisonu/merchant-reconciliation-ledger.git
cd merchant-reconciliation-ledger
docker compose -f compose.yaml -f compose.ocr.yaml --profile demo up -d --build --wait
```

Open [localhost:8080](http://localhost:8080). Sign in as `analyst` with `synthetic-demo`. The same password works for `auditor` (read only) and `admin` (period controls). Use synthetic data only. The app and database bind to loopback. Set `RX_PORT` or `RX_DB_PORT` to change the default host ports 8080 and 55432.

1. Choose **Load Sample & Reconcile** on the empty dashboard. The [12-row sample](fixtures/indian-merchant-worked.csv) includes a bundled payment, a partial payment and an unmatched bank credit.
2. Open **Reconciliation**. Review and approve the invoice and payment bookings for `ORD-9001`. Select **Run Engine** to generate the dependent matches.
3. Approve the allocation and net settlement. For this order, revenue is ₹10,000, processing fees are ₹200 and the bank debit is ₹9,800. The clearing and receivables balances for the order return to zero.
4. Inspect the journal and trial balance. In **Exceptions**, investigate `NEFT-HDFC-UNMATCHED`. The ₹450 credit has no supporting payout.
5. Reverse the allocation under **Invoices & Payments** and the settlement under **Audit & Reversals** before reversing the original bookings. Each reversal preserves the original entries.

Stop with `docker compose -f compose.yaml -f compose.ocr.yaml --profile demo down`. The database volume persists.

![Reviewing proposed postings alongside their source evidence](docs/images/review.png)

## Design

| Component | Responsibility |
| --- | --- |
| [Domain](packages/domain/src/reconciliation.ts) | Integer paise, deterministic matching, bounded subset search and ambiguity detection |
| [Application](packages/application/src/reconcile.ts) | Review decisions, evidence comparisons, row locks and subledger updates |
| [PostgreSQL](apps/api/migrations) | Tenant policies, balanced journal posting, immutable history, account balances and job storage |
| [API](apps/api/src/routes.ts) | Modular route plugins, Redis Lua rate limiting, HMAC-SHA256 webhooks, paginated streaming CSV exports |
| [Worker](apps/worker/src/worker.ts) | `FOR UPDATE SKIP LOCKED` reconciliation, async OCR (`document.ocr`), retries, outbox relay |
| [Web](apps/web/src/views) | Review, exceptions, ledger, period controls and audit inspection |

A new import invalidates pending proposals when it inserts evidence. Rerunning the engine refreshes eligible proposals. A reviewer cannot approve a stale decision. Search groups beyond the subset solver's 20-candidate bound require manual review.

## Investigate and correct a settlement

The bank reconciliation panel compares imported credits with posted settlements and shows the difference. Open a credit to inspect the original evidence fingerprint, linked payout and payment, fee, invoice allocations and journal history. When both a payout and a bank credit lack a link and their amounts agree, a reviewer can record supporting evidence and confirm the match. The server checks eligibility again before posting.

Use **Dry run** to preview how the reconciliation engine would change the queue. Exact proposals may be reviewed and posted in a single transaction. CSV and TSV files with different headers can be mapped before validation. Start with an explicit evidence kind and monetary unit.

### Refunds and chargebacks

In **Invoices & Payments**, select **Payments** and **View returns**. Start with an already settled payment and the confirmed bank debit. Unallocate any invoice amount needed for a partial or full return. Enter the bank reference, date and amount, review the journal and post it. For chargebacks, record any fee charged with that same debit. A confirmed bank credit can reverse a recorded return without changing the original journal.

[Return accounting and scope](docs/RETURNS.md)

### Document review and retention

```sh
docker compose -f compose.yaml -f compose.ocr.yaml --profile demo up -d --build --wait
```

In **Import CSV**, choose **Review invoice documents**. Select up to eight PNG, JPEG, or PDF files. Review highlighted words against the source page and enter one invoice per document. Complete rows can be sent together to the import draft for validation. Recognition and PDF rendering run locally in an isolated container. The default demo includes OCR. The overlay above adds isolation and resource limits. Explicitly archived originals persist in PostgreSQL. Administrators can queue recognition from the archive, inspect the text and remove the document and its derived job result. Backups retain their original contents.

[Product maturity register](docs/MATURITY.md) · [HTTPS runtime with restricted database roles](docs/DEPLOYMENT.md)

## Verify

Use Node.js 24 and pnpm 11.25.0 with the local demo running on its default ports. Tests write synthetic records. Use a separate disposable workspace for verification.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm audit --prod
pnpm test:e2e
pnpm exec playwright install chromium
pnpm test:browser
pnpm exec playwright test tests/documents.spec.mjs --workers=1
node scripts/review.mjs --check
```

- [Database tests](apps/api/src/ledgercore.integration.test.ts) cover tenant isolation, parallel allocations, stale approvals, period locks, transaction retries and replaying a 2,000-row import.
- [End-to-end test](scripts/e2e-verify.mjs) verifies the worker, settlement fees, duplicate rejection, unallocation, compensating journals and restoration of account balances.
- [Browser test](tests/browser.spec.mjs) exercises the 11 views, an automated overview accessibility scan, mobile navigation, sign-out and read-only access.
- [Operations and verification notes](docs/OPERATIONS.md) cover backup, restore, performance measurements and deployment limits.

This is a local engineering demonstration. There are no live bank connections, real transfers or external delivery destinations. Demo credentials and database privileges are unsuitable for an internet-facing deployment.
