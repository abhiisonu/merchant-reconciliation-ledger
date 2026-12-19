# Known Limitations & Scope Boundaries

1. **Synthetic Data Only**: RupeeTrace + LedgerCore is a self-hosted engineering reference platform for Indian merchant workflows (INR paise). It does not connect to live banks, payment gateways, SMTP servers, or tax authorities, and makes no regulatory or PCI/RBI compliance claims.
2. **Bounded Subset-Sum Cardinality**: `boundedSubsetSum` caps candidate invoices per reference at `12` and search states at `4,096` to guarantee bounded latency. Larger ambiguous groups are routed to the manual Exception Management Queue.
3. **Single-Currency (INR)**: Monetary primitives and schema assume integer INR paise (`BIGINT`). Multi-currency FX conversion is out of scope for V1.
4. **Host Environment & Hardware Boundaries**:
   - `k6` CLI and native PostgreSQL client (`psql` / `pg_dump`) are absent from Windows host PATH (`pg_dump`/`psql` execute cleanly inside `rupeetrace-db-1`, and load/soak testing uses Node.js `scripts/soak-test.mjs` alongside `tests/load/rupeetrace.k6.js`).
   - Browser cross-engine automation verifies **Edge/Chromium**, **Firefox 162**, and **Playwright WebKit 27.2** on Windows; physical Apple **macOS/iOS hardware Safari** and VoiceOver cannot run without Apple hardware.
   - OCR accuracy (`30/30` across 6 fixtures) is measured on synthetic Chromium-rendered PNG/JPEG/PDFs (clean, `3.5°`/`4.2°` skewed, dim, compressed JPEG, blur+dim+skew JPEG, and bilingual `eng+hin`); physically photographed paper receipts remain an external dataset boundary.
   - External public cloud hosting, DNS, and CA-signed TLS certificates remain outside local workspace credentials (`compose.runtime.yaml` + `docs/DEPLOYMENT.md` are prepared for deployment cutover).
5. **Post-Settlement Reversal & Rollback Policies**: Reversing an invoice or payment booking is blocked while dependent allocations or settlements remain active; likewise, compensating batch rollback (`024_import_rollback.sql`) is blocked once any row in the batch has downstream approved proposals, settlements, or allocations (`409 Conflict`).
