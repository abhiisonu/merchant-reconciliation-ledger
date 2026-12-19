# Identity review

Scope covers API authorization, session issuance, login lockout, password and MFA changes, recovery, invitation revocation, ownership transfer and closure. The identity owner is the API maintainer. Tests used synthetic accounts and isolated PostgreSQL 17.9.

| ID | Failure and impact | Change and evidence | State |
| --- | --- | --- | --- |
| ID-01 | Concurrent password changes trusted a stale pre-lock digest. Both could replace credentials. Audit failure after a separate commit could conceal a successful mutation. | `identityLifecycle.ts` rechecks the session and digest under the shared login lock, then commits each identity change with its tenant audit event. The concurrent rotation test requires one success, one refusal and one event. A separate audit interruption drill verified rollback. | REMEDIATED_AND_VERIFIED |
| ID-02 | An existing MFA enrollment could be overwritten without disabling it. Sessions established before enrollment remained usable. | Enroll once, require verified disablement before replacement, revoke other sessions on factor changes and use 12 random bytes per new backup code. The identity suite checks replacement refusal, revocation, normal TOTP sign-in and single-use backup codes. | REMEDIATED_AND_VERIFIED |
| ID-03 | Recovery authority could survive promotion or password rotation. The issuer and target checks omitted disabled accounts. | Migration 028 locks active principals during issuance and revokes pending grants on identity changes. Tests exercise promotion, password rotation, expiry, concurrent redemption and an in-flight old-password login. | REMEDIATED_AND_VERIFIED |
| ID-04 | Runtime API could directly rewrite member roles but lacked permission to revoke invitations. | Migration 028 limits member updates to credentials and provides a scoped revocation function. The runtime role test checks denied mutations and invitation revocation across tenant boundaries. | REMEDIATED_AND_VERIFIED |
| ID-05 | Authenticated identity operations lacked per-route throttling. | Added separate IP buckets and redaction for password, MFA and enrollment fields in app.ts. Multi-node throttling under network partitions remains unverified. | PARTIALLY_VERIFIED |
| ID-06 | The same TOTP step was reusable in concurrent sessions. | Migration 030 persists the highest accepted step. Enrollment consumes its own step. The identity regression sends the same new code twice concurrently and requires exactly one session. | REMEDIATED_AND_VERIFIED |

Migration 028 invalidates unredeemed password recovery codes issued under the previous rules. Reissue pending codes after upgrade. Redeemed records remain. Password recovery preserves MFA enrollment. Users who lose every authenticator and all backup codes cannot regain the second factor via password reset.

## Reproduction

Set DATABASE_URL to a disposable PostgreSQL instance. Run `pnpm --filter @rupeetrace/api db:migrate`, then `pnpm --filter @rupeetrace/api exec vitest run src/identityLifecycle.integration.test.ts src/runtimeRoles.integration.test.ts src/invitations.integration.test.ts src/recovery.integration.test.ts src/security.integration.test.ts`. All 16 tests passed across five files in 5.31 seconds after migration 030. API type checking passed.

For the extra rollback drill, a disposable database used a BEFORE INSERT trigger raising an exception only for the synthetic actor's identity.password_changed audit row. With the API pool set to merchant_api the password change returned 500 and the original password still worked. After dropping the trigger, repeating the change returned 200 and the old password returned 401. This was a manual fault injection, separate from the automated count.

The tests do not establish live deployment security. TOTP secrets require protected storage and backups. Previously enrolled accounts have no pre-upgrade TOTP counter history. Replay prevention applies from the first successful verification following upgrade. An authenticator with a fast clock may require waiting for a newer code. The runtime API remains a trusted authentication service with access to credentials. Independent assessment of production provisioning, privileged host access and encrypted storage remains open.
