# Financial and document workflow evidence

Owner is the application and API maintainer. Baseline is the synthetic workspace preserved under the private pre-review checkpoint. The entries below cover targeted paths. Full project release gates are tracked separately.

| ID | Scope and failure mechanism | Change and observed result | Residual risk |
| --- | --- | --- | --- |
| FIN-01 | Group settlement consumed the first matching batch before examining competing credits. Row order could pick a winner. | Domain reconciliation now evaluates claims together. Opposite row orders both return two ambiguous credits and no batch approval. A competing ambiguous subset also blocks overlapping groups. | A conservative hold may require operator review for candidates within the search bound. Global settlement optimization was deliberately avoided because certainty matters more than maximizing proposals. |
| FIN-02 | Manual allocation and unallocation changed available funds while a pending proposal remained visible. | Both use the same merchant lock as reconciliation. Touched invoice and payment allocation proposals become stale. The unrelated settlement remained actionable in the integration fixture. | Concurrent writes in one workspace may wait for the lock. |
| FIN-03 | Competing returns and competing reversals could otherwise overdraw the available receipt or duplicate a compensation. | Retained the capacity trigger, unique reversal constraint and journal transaction. Two simultaneous 6,000 paise chargebacks against 10,000 paise produced one success. Two reversals yielded one success. Exactly two return journals, zero outstanding returned paise and zero account drift including the 101 paise fee. All integrity checks passed. | Synthetic two-client races cover representative interleavings. |
| FIN-04 | Event IDs masked changed payloads and evidence collisions could be reported as successful processing. | Webhook processing checks stored payload fingerprints under the merchant lock and compares financial fields for existing external IDs. Concurrent delivery returned 201 and 200 with one evidence row and one processing audit. Changed payload and conflicting evidence each returned 409. Leading-zero amounts returned 400. | Event redelivery requires identical body bytes. Tenant binding is enforced by the API configuration. |
| DOC-01 | Async OCR lacked result retrieval. Removing originals left derived results and a worker lease capable of restoring them. | Admin-only GET /api/v1/documents/recognize-async/:jobId joins current archive rows. Removal revokes leases, removes results and clears payloads in the same transaction. Disabled queues return 503. Cross-workspace read returned 404, analyst read 403, re-upload left old result inaccessible and stale completion affected zero rows. Migration 029 cleans up older orphaned jobs and indexes digest lookup. | This test injects worker states. It does not measure OCR accuracy. Previously exported results and backup media follow separate retention procedures. |

## Reproduction

Run from the workspace root with a migrated synthetic PostgreSQL database. Tests used local port 55432 and random workspace IDs.

- `pnpm --filter @rupeetrace/application... build` passed across four packages.
- `pnpm --filter @rupeetrace/domain test` passed 27 tests in seven files.
- `pnpm --filter @rupeetrace/api exec vitest run src/credits.integration.test.ts src/webhooksAndStreaming.integration.test.ts` passed six tests.
- `pnpm --filter @rupeetrace/api exec vitest run src/ocrLifecycle.integration.test.ts` passed one lifecycle test.
- `pnpm --filter @rupeetrace/api typecheck` passed. Migration 029 ran inside a rollback transaction on the local database and created the index. A separate rollback drill with four temporary rows scrubbed the old pre-reupload job and an orphaned job in a different workspace while preserving the current result and an unrelated reconciliation job.

### FIN-01 downstream regression

The initial overlap check classified competing single-payout candidates as ambiguous groups. Manual review requires an open unmatched bank exception, so an operator could no longer approve the selected credit. Singletons now retain the unmatched status while still blocking competing groups. A domain regression asserts zero proposals and two unmatched bank exceptions. After rebuilding the domain package all 27 domain tests passed. With DATABASE_URL targeting the isolated verification database on port 55438, `pnpm --filter @rupeetrace/api exec vitest run src/projection.integration.test.ts src/credits.integration.test.ts src/exactApproval.integration.test.ts` passed all 13 tests, including the reviewed bank mismatch and subsequent drift detection.
