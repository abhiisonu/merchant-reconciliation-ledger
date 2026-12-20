# RupeeTrace release candidate

The review completed a second 4-agent parallel deep adversarial audit beyond `80afcfb` on `rupeetrace/foundation`, adding migration `034_hardening_and_indexes.sql`, ImageMagick `policy.xml`, critical XLSX accounting-format fixes, API/worker/frontend hardening, and full re-verification across all unit, integration, E2E, OCR (`30/30`), and Playwright (`12/12`) suites. Local determination: **CONDITIONALLY READY WITH EXPLICIT EXTERNAL REQUIREMENTS**. The public release gate remains open solely on external blockers in [BLOCKERS.md](BLOCKERS.md). No public deployment or indexing was performed.

The upgraded checkout includes the ledger, refunds and chargebacks, reviewed imports, PDF and image processing, asynchronous document recognition, account recovery, MFA, signed gateway intake, exports, and five appearance settings. This review corrected overlapping matches, stale allocation proposals, webhook tenant routing, export ordering, job completion, retained OCR text, credential revocation, session state and upgrade compatibility.

- [Current verification](VERIFICATION_LOG.md) records package and browser results, migration checks, worker failure exercises, snapshot tests and measured limits.
- [Review register](review.json) records scope, decisions, outstanding work and the source fingerprint. [Manifest](manifest.json) records files, symbols, dependencies, consumers and review gaps.
- [Release gates](../MATURITY.md) describe limits. [Next checks](NEXT.md) explain how to continue without repeating the baseline.

- [Directive coverage](DIRECTIVE.md) distinguishes implemented controls from unresolved assurance work.

For upgrades, review [operations](../OPERATIONS.md) first. Migration 028 invalidates outstanding recovery codes. Reissue them after the upgrade. Use a dedicated PostgreSQL cluster when renaming the old workspace role.
