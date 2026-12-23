# Razorpay payment collection

RupeeTrace supports one dedicated Razorpay merchant account per API installation. The merchant creates a Standard Payment Link in Invoices and payments → Payments → Razorpay collection. Customers use Razorpay’s hosted checkout and its enabled payment methods. RupeeTrace does not collect card numbers, CVVs, UPI PINs or bank credentials.

## Configure a dedicated test workspace

Use a dedicated PostgreSQL cluster, migrate it, and provision an administrator using the existing member command. Do not reuse the public sandbox or the synthetic demo credentials. Set the following server environment variables through the deployment's secret manager or a locally ignored environment file.

| Variable | Value |
| --- | --- |
| DEMO_MODE | false |
| PUBLIC_DEMO_MODE | false |
| RAZORPAY_TENANT | Exact tenant identifier of the provisioned merchant |
| RAZORPAY_KEY_ID | Merchant's Razorpay Test Mode API key ID |
| RAZORPAY_KEY_SECRET | Merchant's Test Mode API key secret |
| RAZORPAY_WEBHOOK_SECRET | Independent secret from the merchant's webhook settings |
| RAZORPAY_ALLOW_LIVE | false |

The API must be restarted to apply environment changes. Use separate databases and credentials for Test and Live Modes. Live keys are rejected without explicit operator opt-in, and both synthetic demo modes disable collection.

When deployment is authorized, register the HTTPS endpoint /api/v1/webhooks/razorpay in the Razorpay dashboard for payment_link.paid, payment_link.cancelled, payment_link.expired, refund.created, refund.processed and refund.failed, and all six payment.dispute.* events (created, under_review, action_required, won, lost and closed). Use an independent webhook secret. The endpoint verifies the signature over the exact request bytes, commits a deduplicated event with only the resource identifiers and acknowledges it. Background processors claim leased events, re-read provider resources before applying financial changes and retry failed processing with exponential backoff. Completion and business writes are atomic. Administrators can inspect pending and retrying counts at `/api/v1/razorpay/webhook-status`. Do not forward arbitrary tenant headers.

## Workflow

1. Create a link in INR. The local UUID and amount are persisted before the provider call. The UUID is the unique Razorpay reference ID, so retrying an uncertain creation recovers the original link.
2. Share the Razorpay URL. The merchant can cancel an unpaid link or sync its status. A paid link must have exactly one independently verified captured payment of the expected amount. A later cancellation or expiry response cannot erase a paid record.
3. Capture becomes immutable reconciliation evidence for the payment's gateway ID and order reference. Import the invoice evidence and review the appropriate booking and allocation proposals. An invoice with a different merchant reference can be allocated manually from the payment subledger.
4. Download the dated settlement report from the collection view and upload it to Imports. Import an independent bank statement and approve eligible matched financial proposals.
5. An administrator can request a full or partial refund. The persisted request UUID is reused as Razorpay's receipt and refund idempotency header. A tenant lock reserves concurrent refund amounts. Requests and provider status transitions are written to the audit log. Sync a pending refund after an uncertain response. Synchronizing a paid link also retrieves the provider refund history, including missed notifications. An external processed refund is tracked but does not create a bank journal on its own.
6. After independent evidence of a direct bank debit, record the corresponding accounting return using the existing payment returns workflow and include the Razorpay refund identifier in the reason. Chargebacks are recorded through the existing confirmed-bank-debit path.

The Financial operations controls support three additional workflows. The standard CSV converter continues to quarantine mixed/unsupported groups so they cannot bypass the dedicated settlement checks.

- Configure the distinct RazorpayX key ID, secret and business-account number or alphanumeric customer identifier in the server environment (RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET and RAZORPAYX_ACCOUNT_NUMBER). Select an India-date range up to 31 days and synchronize the transactions API. Stable transaction IDs prevent replay; changed financial details cause a conflict. Credits with a bank reference enter reconciliation. Debit transactions are retained for statement review. No fund-transfer or payout API is invoked by bank synchronization.
- For a mixed payout, enter the settlement date and UTR and preview the complete provider group. Verify the exact independently imported bank credit, then post. Captured payments must have been booked; return principal must be available (unallocate as needed). The transaction records the net bank credit, gateway clearing, processing fees and independently verified processed refunds or lost-dispute deductions, including confirmed dispute fees. The transfer and normalized report fingerprint are unique. Duplicate or ambiguous evidence, changed reports, closed accounting periods, conflicting amounts and unknown row types are rejected.
- Synchronize disputes or receive their signed webhooks. Review phase, reason, response deadline, deduction, fee and available balance. Upload PDF/PNG/JPEG evidence (up to 1 MB per file), save a draft or explicitly submit a contest, or confirm acceptance of a dispute. Provider status alone never creates a bank journal. A lost dispute deduction is posted when a matching mixed settlement or direct bank debit is independently verified.

The mixed settlement workflow additionally supports a positive INR recovery credit for a previously booked chargeback, with or without new payments. It verifies the dispute's remaining deduction and expressly reversed fee against the original records, fetches the processed settlement by ID and matches the exact independent bank credit. Add the settlement ID when all report rows lack a UTR. Principal recoveries restore the payment's unapplied capacity. Fee-only credits reverse only the originally booked fee. A combined credit can be allocated to both if its amount exactly equals both outstanding components; ambiguous partial credits are rejected. The original chargeback and journals remain immutable, and the provider recovery and transfer identifiers are replay-protected.

Provider adjustment rows without a dispute reference and with exact, unambiguous signed movement are eligible for explicit suspense posting. Preview the complete processed transfer, confirm the independent bank credit and acknowledge the pending classification. Each credit or debit receives its own immutable journal against Gateway adjustment suspense, and the bank is reconciled for the exact net transfer. Review each item by selecting an existing eligible ledger account, an open accounting date and a reason. The review posts a separate reclassification journal and clears that item's suspense balance without altering cash or the source journal. The review queue, credit trace and audit log retain both journal references. Database constraints prevent duplicate reviews and generic journals from bypassing suspense.

Confirmed deduct-at-onset dispute debits in a positive net settlement reserve available payment principal in Disputed funds. A later verified release restores capacity; a confirmed final loss consumes the remaining reserve without another bank debit. Unrelated transfer rows, unmatched fee credits, non-positive transfers and foreign gateway settlements require separate evidence and review. Unclassified adjustment descriptions alone are never used to infer the final account. Previously posted offsets cannot be reversed through the ordinary bank debit reversal. The bank connection is to a configured RazorpayX business account, not arbitrary Indian banks. Recurring mandates and multi-merchant onboarding remain outside scope. Individual checkout links collect one full payment.

## Verification

Run pnpm verify. The integration test uses a deterministic Razorpay HTTP contract simulator and a fresh PostgreSQL cluster. It exercises lost create/refund responses, rejection of tampered signatures, duplicate events, tenant isolation, capture ingestion, settlement and confirmed refund accounting. Actual Test Mode checkout and webhook delivery require credentials from an activated Razorpay account and a reachable HTTPS webhook. No real payment credentials are bundled and no production transaction is initiated by the tests.

Before enabling live payments, validate the end-to-end Test Mode flow with the merchant's enabled methods, verify the settlement and return statements, and complete the provider's go-live requirements.

The read-only provider acceptance probe can be run after building with `node scripts/verify-merchant-provider.mjs`, using the Test Mode configuration above and a configured RazorpayX Test Mode account. Optionally set `RAZORPAY_VERIFY_LINK_ID` to a paid Test Mode RupeeTrace link to inspect its captured payment and refund history. The probe refuses Live Mode and emits only record counts. It cannot establish webhook delivery or independent reconciliation accuracy without the merchant's actual test checkout, webhook endpoint and statement evidence.

Official API references include [RazorpayX transactions](https://razorpay.com/docs/api/x/transactions/fetch-all), [dispute management](https://razorpay.com/docs/api/disputes/contest), [evidence upload](https://razorpay.com/docs/api/documents/create/) and [Payment Links](https://razorpay.com/docs/payments/payment-links/), [webhooks](https://razorpay.com/docs/webhooks/), [refunds](https://razorpay.com/docs/api/refunds/) and [settlement reconciliation](https://razorpay.com/docs/api/settlements/fetch-recon/).
