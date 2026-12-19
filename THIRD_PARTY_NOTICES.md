# Third-Party Notices

Dependency versions are pinned in the workspace lockfile. Each dependency retains its upstream license.

## Runtime & Build Dependencies (Verified via `pnpm-lock.yaml`)
- `fastify` (MIT) — HTTP API server
- `pg` (MIT) — PostgreSQL client
- `zod` (MIT) — Schema validation
- `react`, `react-dom` (MIT) — UI library
- `@tanstack/react-query`, `@tanstack/react-table`, `@tanstack/react-virtual` (MIT) — Data fetching & virtualization
- `lucide-react` (ISC) — UI icons
- `fast-check` (MIT) — Property-based testing (devDependency)
- `vitest` (MIT) — Test runner (devDependency)
- `typescript` (Apache-2.0) — TypeScript compiler (devDependency)
- `vite` (MIT) — Frontend bundler (devDependency)
- IBM Plex Sans Variable and JetBrains Mono Variable (SIL Open Font License 1.1), distributed through Fontsource
- Playwright (Apache-2.0) and axe-core (MPL-2.0) for browser verification

- Optional native OCR uses [Tesseract](https://github.com/tesseract-ocr/tesseract) (Apache-2.0) and its English and Hindi models, packaged through Debian. [Tesseract TSV documentation](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html#tsv-output).
