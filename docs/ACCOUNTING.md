# Accounting policy (synthetic INR)

Accrual basis with unapplied receipts liability. Journal legs are signed paise. Positive amounts are debits and negative amounts are credits. Imported bank rows are evidence, never a second cash posting. Accounting date is a business date; created_at is a UTC instant.

| Event | Debit | Credit | Posting point |
|---|---|---|---|
| Invoice issue | Accounts Receivable | Revenue | Approved invoice |
| Gateway receipt | Gateway Clearing | Unapplied Receipts | Verified gateway payment |
| Allocation | Unapplied Receipts | Accounts Receivable | Approved allocation |
| Settlement with known fee | Bank net + Processing Fee Expense fee | Gateway Clearing gross | Verified independent bank match |
| Unallocation | Accounts Receivable | Unapplied Receipts | Compensating event, once |

₹10,000 invoice: Dr AR 1,000,000 paise, Cr Revenue 1,000,000. ₹10,000 gateway receipt: Dr Clearing 1,000,000, Cr Unapplied 1,000,000. Allocation: Dr Unapplied 1,000,000, Cr AR 1,000,000. Verified ₹9,800 bank credit with ₹200 documented fee: Dr Bank 980,000, Dr Fee Expense 20,000, Cr Clearing 1,000,000. Trial balance after all events: Bank debit 980,000; Fee Expense debit 20,000; Revenue credit 1,000,000; AR, Clearing and Unapplied zero. Reconciliation status is separately matched to the independent bank row.

₹750 partial receipt against a ₹10,000 invoice leaves AR ₹9,250; ₹1,200 receipt allocated ₹500 + ₹700 leaves no unapplied amount. A duplicate receipt source ID cannot post twice; changed payload with reused ID becomes a conflict. Two equal candidate invoices with no distinguishing reference produce an ambiguous proposal, never an automatic allocation.

Refunds, chargebacks (with optional fees), and compensating return reversals are implemented and verified under the capacity and journal guards documented in [RETURNS.md](RETURNS.md). Unsupported partial reversal chains are rejected. Residual tolerance creates a proposal only; adjustment requires explicit account, reason and actor. A balanced ledger does not prove external cash arrival or imply every account is nonnegative.
