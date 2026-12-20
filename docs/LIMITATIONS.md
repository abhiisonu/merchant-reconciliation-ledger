# Scope and limitations

RupeeTrace is a portfolio engineering demonstration for INR merchant reconciliation. The public demo runs the deterministic matching engine on synthetic data in the browser. The full application uses PostgreSQL, which is required for ledger persistence, workspace isolation, locking and durable jobs.

- The fixtures are representative layouts and synthetic amounts. Real merchant exports and anonymized statements have not been provided. Provider schema, units, fees, refunds, adjustments and settlement dates must be checked against the actual source before using the importer.
- Only INR is supported. Amounts are exact paise. No transfers, tax filing, bank network or live payment processing are implemented.
- Unexplained differences remain exceptions, including small differences. Many-to-many references require manual allocation. Bounded subset matching accepts up to 20 candidates and enforces a global search budget.
- Explicitly identified bank transfers must match their complete group of payout portions. In the absence of transfer identifiers, unique subset matching is a review suggestion.
- Reversals preserve existing journals. Dependent allocations and settlements must be reversed before original bookings.
- The local demo uses synthetic credentials and an owner database connection. Internet deployment requires restricted database roles, secure cookies, TLS, protected credentials, backups and operational monitoring.
- The supplied verification and benchmarks are reproducible on a local host. Neither production financial accuracy nor production capacity has been established.

The pre-simplification version is preserved on the foundation branch and in a local archive. Historical migrations remain for safe database upgrades.
