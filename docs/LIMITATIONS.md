# Scope and limitations

RupeeTrace is a portfolio engineering demonstration for INR merchant reconciliation. The [browser demonstration](https://abhiisonu.github.io/merchant-reconciliation-ledger/) runs the deterministic matching engine on synthetic data. The [cloud-hosted guest application](https://rupeetrace-live.onrender.com/) uses PostgreSQL for ledger persistence, workspace isolation, locking and durable jobs. Its free hosting can sleep and is subject to provider quotas.

- The fixtures are representative layouts and synthetic amounts. Real merchant exports and anonymized statements have not been provided. Provider schema, units, fees, refunds, adjustments and settlement dates must be checked against the actual source before using the importer.
- INR is the functional reporting currency. The foreign currency ledger supports selected currencies with independently documented exchange quotes and INR bank settlement. Razorpay collection and RazorpayX account reads are optional and have been tested against a contract simulator. Arbitrary bank networks, tax filing, foreign gateway checkout and unrealized foreign exchange revaluation are outside scope.
- Unexplained differences remain exceptions, including small differences. Many-to-many references require manual allocation. Bounded subset matching accepts up to 20 candidates and enforces a global search budget.
- Explicitly identified bank transfers must match their complete group of payout portions. In the absence of transfer identifiers, unique subset matching is a review suggestion.
- Reversals preserve existing journals. Dependent allocations and settlements must be reversed before original bookings.
- The local demo uses synthetic credentials and an owner database connection. Internet deployment requires restricted database roles, secure cookies, TLS, protected credentials, backups and operational monitoring.
- The supplied verification and benchmarks are reproducible on a local host. Neither production financial accuracy nor production capacity has been established.
- The separate [database failover lab](DATABASE_HA.md) exercises primary and consensus-member failure with synchronous replication on a single host. Multi-host and regional availability require independent infrastructure and operational verification.

The pre-simplification version is preserved on the foundation branch and in a local archive. Historical migrations remain for safe database upgrades.
