# Refunds and chargebacks

This workflow records a confirmed debit from the bank account for an already settled payment. Capture the bank statement reference, bank booking date, reason and exact principal in INR paise. A chargeback can include a fee in the same bank movement. Existing invoice allocations must be released before the principal can be returned. A refund leaves the resulting receivable open. Issuing a credit note or reducing revenue requires a separate accounting decision.

| Event | Debit | Credit |
| --- | --- | --- |
| Refund | Unapplied receipts | Bank |
| Chargeback | Unapplied receipts and any processing fee | Bank |
| Compensating bank credit | Bank | Unapplied receipts and the original processing fee |

The original journal and return remain immutable. One later reversal compensates the original exact amounts. The reference is unique inside the merchant. The period must be open. Posting, capacity update and audit event commit as one transaction. The database checks that the return references a fresh balanced journal with the expected signed entries. It also prevents reversal of a settlement while its returns remain outstanding.

For a synthetic ₹123.45 receipt with a ₹2.45 initial settlement fee, assume a refund of ₹30.00 and a chargeback of ₹40.00 with a ₹1.25 fee. The bank decreases by ₹71.25. The unapplied liability decreases by ₹70.00 and fee expense increases by ₹1.25. Reversing both events restores the pre-return balances. The end-to-end test exercises this workflow and races two returns that cannot both fit.

This is statement-based accounting. The ledger return workflow requires independent evidence of a bank movement. The optional Razorpay collection workflow can initiate refunds and manage disputes. Verified refund and final lost-dispute deductions included in a positive net INR payout are posted through the mixed settlement workflow using Gateway clearing. Verified credits against a previously booked chargeback are recorded as separate gateway recovery journals. Recovered principal restores payment availability and verified reversed dispute fees reduce processing fee expense. Verified unclassified provider adjustments can be reconciled into the dedicated suspense account and classified by an administrator through a separate review journal. Confirmed temporary dispute deductions are recorded through a dedicated Disputed funds asset and capacity reserve. A documented release restores payment availability, and a confirmed final loss clears the asset against unapplied receipts without a second bank movement. Unrelated fee credits and credit notes require additional supporting evidence. See the [Stripe documentation on dispute fees](https://support.stripe.com/questions/dispute-fees-faq).
