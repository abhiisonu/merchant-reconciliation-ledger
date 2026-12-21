# Settlement imports

The importer provides presets for selected Razorpay-style transaction settlement reports and Indian bank credit statements. The supported layouts are illustrated in the synthetic fixtures. Actual provider exports change; verify the column mapping and whether amounts are in rupees or paise before importing. Do not convert a report with net amounts as gross amounts. The gateway example uses decimal INR, and combines fee and tax once. The independent bank export is required.

References: [Razorpay settlement reports](https://razorpay.com/blog/how-to-use-razorpay-dashboard/) and [settlement-reference FAQ](https://hdfcbank-vas-docs.razorpay.com/payments/settlements/faqs). These describe the relationship between payment, settlement and bank UTR. The fixtures do not claim to be downloaded private bank reports.

The current data model represents each payment portion of a payout as an individual evidence row. When the report supplies a valid UTR, payout portions preserve that identity and only the complete matching transfer group can be proposed. Without a UTR, bounded subset search requires a unique combination. An ambiguous result requires human review. Unsupported refunds, adjustments and debits are disclosed by the preview. Affected transfer groups are held for separate investigation. Confirmed payment returns are recorded through the return workflow.


## Documented Razorpay settlement API export

The import screen also recognizes a saved JSON settlement-reconciliation collection matching the [official API schema](https://razorpay.com/docs/api/settlements/fetch-recon). It requires integer paise values, settled INR payments, and creation and settlement Unix timestamps. Dates are interpreted in Asia/Kolkata. The reported credit must reconcile to gross less the recorded fee, with tax included only when needed to match the source net. Transfer groups containing unsupported or invalid members are withheld for separate review. This prevents partial conversion from yielding a false complete transfer.

Dashboard CSV layouts are supported as explicitly decimal-INR data. Do not feed API subunit values into a dashboard CSV preset. The API JSON path converts them directly. Bank rows without stable references, rows mixing credits and debits, unsupported currencies and malformed amounts cannot become canonical rows. The browser preview displays skipped counts and conversion notes before the operator converts and validates the draft.
