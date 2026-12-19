# RupeeTrace release candidate

The integrated branch is `rupeetrace/foundation` based on a106207. The local demo is verified for synthetic workflows. The full release gate remains open. No public deployment or indexing was performed.

The upgraded checkout includes the ledger, refunds and chargebacks, reviewed imports, PDF and image processing, asynchronous document recognition, account recovery, MFA, signed gateway intake, exports, and five appearance settings. This review corrected overlapping matches, stale allocation proposals, webhook tenant routing, export ordering, job completion, retained OCR text, credential revocation, session state and upgrade compatibility.

- [Current verification](VERIFICATION_LOG.md) records 120 passing package tests, nine browser workflows, the migration, lease displacement and restore drills and measurements.
- [Review register](review.json) records scope, decisions, outstanding work and the source fingerprint. [Manifest](manifest.json) records files, symbols, dependencies, consumers and review gaps.
- [Release gates](../MATURITY.md) describe limits. [Next checks](NEXT.md) explain how to continue without repeating the baseline.

For upgrades, review [operations](../OPERATIONS.md) first. Migration 028 invalidates outstanding recovery codes. Reissue them after the upgrade. Use a dedicated PostgreSQL cluster when renaming the old workspace role.
