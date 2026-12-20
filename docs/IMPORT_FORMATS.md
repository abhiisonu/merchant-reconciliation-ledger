# Settlement imports

The importer provides presets for selected Razorpay-style transaction settlement reports and Indian bank credit statements. The supported layouts are illustrated in the synthetic fixtures. Actual provider exports change; verify the column mapping and whether amounts are in rupees or paise before importing. Do not convert a report with net amounts as gross amounts. The gateway example uses decimal INR, and combines fee and tax once. The independent bank export is required.

References: [Razorpay settlement reports](https://razorpay.com/blog/how-to-use-razorpay-dashboard/) and [settlement-reference FAQ](https://hdfcbank-vas-docs.razorpay.com/payments/settlements/faqs). These describe the relationship between payment, settlement and bank UTR. The fixtures do not claim to be downloaded private bank reports.

The current data model represents each payment portion of a payout as an individual evidence row. When the report supplies a valid UTR, payout portions preserve that identity and only the complete matching transfer group can be proposed. Without a UTR, bounded subset search requires a unique combination. An ambiguous result requires human review. Unsupported refunds, adjustments and debits are disclosed by the preview and are handled with explicit return records.
