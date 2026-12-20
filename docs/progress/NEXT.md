# Continuation

Check `git status -sb`, both remote branch heads and `node scripts/review.mjs --check`. The private refs/local/resume preserves the pre-integration checkout. Do not publish that backup.

Read the [verification log](VERIFICATION_LOG.md) and [directive register](DIRECTIVE.md). Use manifest.json to select NOT_REVIEWED, STALE and PARTIALLY_VERIFIED files. Prioritize unresolved findings and runtime consumers. Review each complete artifact and its interactions before recording a hash, fingerprint, disposition and supporting evidence. Regenerate with `pnpm review` and run `node scripts/review.mjs --release`. An inventory entry alone is insufficient.

Repeat outage and stale-worker drills only in a disposable rtverify project. Run the upgrade rehearsal before changing any deployment. Long-duration saturation, physical-device accessibility, representative merchant scans and an authorized deployment environment require separate evidence. See [open gates](BLOCKERS.md).
