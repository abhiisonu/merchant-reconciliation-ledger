# Workspace review

The frontend review covered the shell, shared request client, identity controls, settings, background jobs and proposal layout. The owner for these findings is the web application team.

| ID | Evidence and consequence | Change and verification | Remaining scope |
| --- | --- | --- | --- |
| UI-01 | Logout cleared only the initiating tab. A second tab could keep showing financial information after the cookie expired or changed. | Recheck the server identity on session broadcasts, focus, page restoration and authorization failures. Clear cached queries, navigation and notices on confirmed sign-out. Reopen the workspace on a role or identity change, including ownership transfer. Two-tab Playwright sign-out passed. | No claim of instant revocation while offline or when another device revokes a background session. Role transfer in an active browser was not simulated here. |
| UI-02 | The auditor guard hid personal password and MFA settings even though the API permits those operations. | Expose personal security controls to auditors. Keep account closure restricted. Clear cancelled setup inputs, wrap secrets and allow recovery codes to be hidden. Mobile auditor control visibility passed. | This browser check does not submit the password or MFA forms. |
| UI-03 | Device overrides and saved theme choices previously lacked browser coverage. | Checked real black body and card backgrounds, reload persistence, operating system changes, explicit Light and Petrol overrides and 360px document width in Playwright. | Other browsers and all visual states require separate coverage. |
| UI-04 | Completed job rows showed an unlabeled local time in the action column. Narrow proposal amounts wrapped and settings repeated the user's role. | Dedicated sortable IST date and time, separate retry action, grouped amount and cleaner labels. Typecheck and lint passed. | No claim of manual visual acceptance for every error or long-value combination. |

Verification used a Vite server configured with VITE_API_TARGET pointing to the local demo API on port 8080. The two targeted cases ran against Microsoft Edge using E2E_URL and CHROMIUM_PATH.

- `pnpm --filter @rupeetrace/web test` passed 38 tests across 7 files.
- `pnpm --filter @rupeetrace/web typecheck` passed.
- `pnpm exec oxlint apps/web tests/browser.spec.mjs --ignore-pattern "**/dist/**" --deny-warnings` passed.
- `pnpm exec playwright test tests/browser.spec.mjs --workers=1 -g "appearance persists|signing out clears"` passed both cases.

## UI-05 · Archived document recognition

The archive lacked an administrative path to queue recognition and inspect the worker result. The archive now offers English text extraction to administrators when document review is enabled. It checks every four seconds while active and stops on success, terminal failure, request error or unmount. Closing the view discards the extracted content from the query cache. Reopening it within the same session can recover the job while its identifier remains in memory. A full browser reload does not preserve this identifier. Removal suppresses the retry action for the deleted document. The result is for manual verification only.

The Edge test `pnpm exec playwright test tests/documents.spec.mjs --workers=1 -g worker-extracted` passed against the isolated demo on port 8098 through Vite. A new synthetic PNG was archived, queued by an administrator and read back through the worker. The browser displayed the expected invoice reference and total, recovered the result on modal reopen and received HTTP 404 for the job after the original was removed. Async PDF layout, Hindi recognition and worker downtime were outside this browser case.

## Layout verification

The review used the development frontend and the isolated demo API in Edge. All eleven navigation views were visited at 1440 and 390 pixels in light and dark preferences. All 44 scans reported no axe WCAG 2 A, AA or 2.1 AA violations and no visible horizontal child overflow under the tested selectors. The light desktop integrity screenshot captured a loading state. The dark and mobile screenshots show the completed report. This automated check does not cover every interaction, screen reader behavior or all loading states.
