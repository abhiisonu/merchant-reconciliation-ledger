# Browser Memory & Resource Profile (Atelier Meridian)

> **Historical record:** Measured on an earlier frontend visual iteration.

Measured via Chromium `--enable-precise-memory-info` (`performance.memory.usedJSHeapSize`) during multi-pass 11-route sweeps (`audit_after.mjs` on `http://127.0.0.1:4173`).

- **Pass 1 (Cold lazy-chunk load across all 11 routes + Command Palette live search)**: `20.6 MB` used JS heap.
- **Pass 2 (Warm navigation sweep across all 11 routes)**: **`14.9 MB`** used JS heap (dropped cleanly after V8 GC — zero retained route leak).
- **DOM Node Footprint**:
  - `Overview`: `467` DOM nodes
  - `Reconciliation`: `286` nodes
  - `Exceptions`: `225` nodes
  - `Ledger`: `524` nodes (virtualized cursor table)
  - `Integrity`: `185` nodes
  - `Settings`: `461` nodes
