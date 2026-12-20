# RupeeTrace release candidate

The review continues from 208bb29 on `rupeetrace/foundation`. Main and the foundation branch share the reviewed releases. The local demo is verified for synthetic workflows. The full release gate remains open. No public deployment or indexing was performed.

The upgraded checkout includes the ledger, refunds and chargebacks, reviewed imports, PDF and image processing, asynchronous document recognition, account recovery, MFA, signed gateway intake, exports, and five appearance settings. This review corrected overlapping matches, stale allocation proposals, webhook tenant routing, export ordering, job completion, retained OCR text, credential revocation, session state and upgrade compatibility.

- [Current verification](VERIFICATION_LOG.md) records package and browser results, migration checks, worker failure exercises, snapshot tests and measured limits.
- [Review register](review.json) records scope, decisions, outstanding work and the source fingerprint. [Manifest](manifest.json) records files, symbols, dependencies, consumers and review gaps.
- [Release gates](../MATURITY.md) describe limits. [Next checks](NEXT.md) explain how to continue without repeating the baseline.

- [Directive coverage](DIRECTIVE.md) distinguishes implemented controls from unresolved assurance work.

For upgrades, review [operations](../OPERATIONS.md) first. Migration 028 invalidates outstanding recovery codes. Reissue them after the upgrade. Use a dedicated PostgreSQL cluster when renaming the old workspace role.
