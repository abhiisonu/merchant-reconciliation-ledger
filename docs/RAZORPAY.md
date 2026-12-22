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

When deployment is authorized, register the HTTPS endpoint /api/v1/webhooks/razorpay in the Razorpay dashboard for payment_link.paid, payment_link.cancelled, payment_link.expired and refund.created, refund.processed and refund.failed events. Keep the webhook secret distinct from the API key. The webhook signs exact request bytes, uses the provider event ID for durable replay detection and re-reads the provider resource before changing collection state. Do not forward arbitrary tenant headers.

## Workflow

1. Create a link in INR. The local UUID and amount are persisted before the provider call. The UUID is the unique Razorpay reference ID, so retrying an uncertain creation recovers the original link.
2. Share the Razorpay URL. The merchant can cancel an unpaid link or sync its status. A paid link must have exactly one independently verified captured payment of the expected amount. A later cancellation or expiry response cannot erase a paid record.
3. Capture becomes immutable reconciliation evidence for the payment's gateway ID and order reference. Import the invoice evidence and review the appropriate booking and allocation proposals. An invoice with a different merchant reference can be allocated manually from the payment subledger.
4. Download the dated settlement report from the collection view and upload it to Imports. Import an independent bank statement and approve eligible matched financial proposals.
5. An administrator can request a full or partial refund. The persisted request UUID is reused as Razorpay's receipt and refund idempotency header. A tenant lock reserves concurrent refund amounts. Requests and provider status transitions are written to the audit log. Sync a pending refund after an uncertain response. Synchronizing a paid link also retrieves the provider refund history, including missed notifications. An external processed refund is tracked but does not create a bank journal on its own.
6. After independent evidence of a direct bank debit, record the corresponding accounting return using the existing payment returns workflow and include the Razorpay refund identifier in the reason. Chargebacks are recorded through the existing confirmed-bank-debit path.

Settlement groups containing provider refunds, transfers, adjustments or held entries are quarantined by the existing format converter. They require independent source review before posting. The current accounting model does not yet automatically net these amounts against future gateway payouts. Dispute submission, recurring mandates, bank account connectivity and multi-merchant credential onboarding are outside this integration. Individual checkout links collect one full payment. The platform's existing accounting supports partial invoice allocations and partial refunds.

## Verification

Run pnpm verify. The integration test uses a deterministic Razorpay HTTP contract simulator and a fresh PostgreSQL cluster. It exercises lost create/refund responses, rejection of tampered signatures, duplicate events, tenant isolation, capture ingestion, settlement and confirmed refund accounting. Actual Test Mode checkout and webhook delivery require credentials from an activated Razorpay account and a reachable HTTPS webhook. No real payment credentials are bundled and no production transaction is initiated by the tests.

Before enabling live payments, validate the end-to-end Test Mode flow with the merchant's enabled methods, verify the settlement and return statements, and complete the provider's go-live requirements.

Official API references include [Payment Links](https://razorpay.com/docs/payments/payment-links/), [webhooks](https://razorpay.com/docs/webhooks/), [refunds](https://razorpay.com/docs/api/refunds/) and [settlement reconciliation](https://razorpay.com/docs/api/settlements/fetch-recon/).
