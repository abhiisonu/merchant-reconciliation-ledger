# Architecture

RupeeTrace keeps the financial model and application services separate from transport and storage. The React interface communicates with one Fastify API. The worker shares application services with the API and uses the same PostgreSQL database.

```mermaid
flowchart LR
  Browser[React workspace] --> API[Fastify API]
  API --> Services[Application services]
  Worker[Job worker] --> Services
  Services --> Engine[Pure reconciliation engine]
  Services --> DB[(PostgreSQL)]
  Worker --> DB
```

## Financial boundaries

- Imports retain source identities, row fingerprints and quarantined conflicts. Database uniqueness catches replay.
- The pure engine proposes exact, partial and grouped allocations. It uses bounded subset search and rejects unresolved ambiguity. References shared by multiple payments and multiple invoices require explicit manual allocation.
- A reviewer approves a proposal against its run ID. Evidence changes invalidate old proposals.
- Posting acquires the merchant lock, checks outstanding balances and writes the journal, postings, decision and audit event in one transaction.
- Reversals create compensating entries. Existing postings remain immutable.
- Paise is a bounded bigint throughout the financial path. Lifetime account totals use exact numeric columns.

## Operational boundaries

The worker claims queued reconciliation and integrity jobs with FOR UPDATE SKIP LOCKED. An expired claim is recovered and a displaced claimant cannot commit financial work. The default deployment consists of the API, worker and database. Production API instances atomically consume shared PostgreSQL token buckets. The local standalone demo uses an in-process limiter. Optional merchant synchronization uses database leases and bounded retry intervals to coordinate replicas. Bank synchronization advances a durable overlapping date cursor. Foreign currency receivables retain original minor units and historical INR carrying values; settlement requires an independently ingested INR bank credit. Authenticated sessions establish the tenant and role, and PostgreSQL tenant policies enforce row scope. Historic migration records are retained for upgrade compatibility.

The placement edition omits OCR services, Redis, Merkle proof endpoints and simulated event delivery. Audit events and their integrity checks remain. Bank credits differing from the reported net become exceptions even within a review threshold. Existing historical journals are retained. Migration 035 retires pending legacy max-flow and tolerance proposals. See the README for the synthetic workflow and reproducible verification commands.

## Optional payment collection

A dedicated merchant API installation can call Razorpay Payment Links, Payments, Refunds and Settlement Reports. The server persists request identities before external calls and verifies incoming events with the merchant webhook secret. Verified capture evidence is ingested into the existing reconciliation workflow. Gateway refunds remain distinct from accounting returns because the latter require independent bank debit evidence. The public demonstration disables the gateway integration. See [Razorpay collection](RAZORPAY.md).

The optional finance extension synchronizes a separate RazorpayX account using read-only transaction requests. Mixed payout posting validates an exact independent bank credit and uses a single database transaction for the batch settlement and gateway-funded return journals. Dispute state and deadlines are synchronized from authenticated provider requests; financial deductions are booked only with verified settlement evidence.

Gateway recovery records compensate verified earlier chargeback deductions without changing any posted journal. The database links each recovery to its original return and settlement, enforces cumulative principal and fee bounds, validates its balanced journal and updates the remaining returned principal. Recovery-only settlements consume their bank credit through the same unique transfer record.

For a verified unclassified gateway adjustment, the bank settlement remains reconciled while the signed adjustment is posted through a dedicated suspense control account. An administrator explicitly classifies it with a reason and accounting date. Separate immutable movement and review journals and a deferred database guard prevent arbitrary suspense postings or repeated classifications.
