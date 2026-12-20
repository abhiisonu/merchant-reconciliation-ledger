# Release gates

The intended use is a synthetic merchant reconciliation workspace. The current evidence is recorded in [the verification log](progress/VERIFICATION_LOG.md). The current review starts at 208bb29. [Coverage by directive](progress/DIRECTIVE.md) links implementation and assurance evidence. No numerical maturity score is assigned.

| Gate | State | Evidence or remaining work |
| --- | --- | --- |
| Installation and compilation | VERIFIED | Frozen pnpm installation and Docker build |
| Financial integrity and concurrency | REMEDIATED_AND_VERIFIED | [Targeted scenarios](progress/FINANCE.md), database invariants and the HTTP lifecycle |
| Identity and isolation | PARTIALLY_VERIFIED | [Identity checks](progress/IDENTITY.md) and [restricted runtime](progress/RUNTIME.md). Independent production assessment remains open. |
| Document lifecycle | PARTIALLY_VERIFIED | Image, PDF, batch, queued text and deletion tests. Representative merchant scans unavailable. |
| Browser experience | PARTIALLY_VERIFIED | [UI evidence](progress/INTERFACE.md). Manual assistive technology review remains open. |
| Operational recovery | PARTIALLY_VERIFIED | Restart and restore passed locally. No production failover or full disk drill. |
| Artifact accounting | PARTIALLY_VERIFIED | [Manifest](progress/manifest.json) and [review register](progress/review.json). Named symbol discovery is static. Exhaustive line review is open. |
| Public infrastructure | BLOCKED | No designated public environment, DNS, external monitoring or Search Console ownership. |

Run `pnpm review` to regenerate the manifest. Use `node scripts/review.mjs --check` to compare the current tree, and `node scripts/review.mjs --release` for the stricter gate. The latter intentionally fails until outstanding reviews, findings and blockers are resolved. Unreviewed means there is no recorded full-file attestation. A passing integration test alone cannot supply one. The manifest covers tracked and nonignored untracked files except itself. Static dependencies do not include all runtime handlers, SQL consumers, or indirect calls. Documentation and test evidence supplement the graph.
