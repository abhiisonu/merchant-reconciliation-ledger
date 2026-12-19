# Browser & Viewport Compatibility Matrix

Executed against the overhauled production frontend (`http://127.0.0.1:4173` proxied to live API + PostgreSQL + OCR containers).

| Engine / Environment | Suites Passed | Scope Covered | Known Boundaries |
| --- | --- | --- | --- |
| **Microsoft Edge / Chromium** | `tests/documents.spec.mjs` (**2/2** in 7.2s/3.9s)<br>`tests/browser.spec.mjs` (**2/2** in 10.0s/1.8s)<br>`audit_after.mjs` (all 11 routes) | Login, OCR image/PDF review, archival, import preview, read-only auditor denial, invitations, desktop `1440×960` & mobile `390×844` (`0px` overflow), Light & Dark themes, `axe-core` AA (`0` violations), Web Vitals & JS heap | Windows 11 host |
| **Mozilla Firefox 162** | `tests/browser.spec.mjs` (**2/2** in `16.1s`) | Full interactive flow across desktop `1440×960`, mobile `390×844`, auditor RBAC, invitation join & sign-in | — |
| **Playwright WebKit 27.2** | `tests/browser.spec.mjs` (**2/2** in `14.1s`) | WebKit rendering/CSS tokens, desktop & mobile responsive nav, auditor read-only checks, invitation redemption | Windows WebKit engine build; native macOS/iOS Apple hardware Safari cannot be tested on Windows |

- Native physical Android/iOS touch devices and Apple hardware macOS/iOS Safari remain externally blocked due to hardware unavailability in the local environment.
