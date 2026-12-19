# Restricted runtime rehearsal

**RT-01 · VERIFIED locally** — A separate Compose project used PostgreSQL 17.9, one-day TLS credentials, and independent random credentials for the owner, API, worker and synthetic operator. Only Nginx published a port, bound to loopback. Database inspection showed 31 migration records through 030_totp_replay and active sessions for merchant_api_login and merchant_worker_login.

**RT-02 · REMEDIATED_AND_VERIFIED** — Nginx's default access log included request targets. The operational format in `deploy/nginx.conf` now records time, method, response status, size and latency. After `nginx -t` and reload, the final five requests contained only these fields. Restrict diagnostic log access separately.

**RT-03 · REMEDIATED_AND_VERIFIED** — The smoke script previously reported raw response bodies on unexpected status and omitted session invalidation. `scripts/verify-runtime.mjs` now validates trusted HTTPS, HSTS, cookie flags, no-store and noindex API responses, query-page exclusion, explicit root canonical and sitemap, disabled demo login, unauthenticated rejection, metrics denial, invitation revocation, worker completion and rejection of the previous cookie after logout.

## Reproduction

Use a new project name and empty private secrets directory outside the repository. Follow [deployment setup](../DEPLOYMENT.md) to create random passwords and URLs. Set RX_TLS_PORT to 18446 and both PUBLIC_ORIGIN and RUNTIME_TEST_ORIGIN to `https://localhost:18446`. In PowerShell with RX_SECRETS_DIR already set, use the following commands. Supply the synthetic operator password via MEMBER_PASSWORD and enter the two service passwords when prompted.

```powershell
& 'C:/Program Files/Git/usr/bin/openssl.exe' req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=localhost" -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$env:RX_SECRETS_DIR/tls.key" -out "$env:RX_SECRETS_DIR/tls.crt"
$env:NODE_EXTRA_CA_CERTS = Join-Path $env:RX_SECRETS_DIR 'tls.crt'
$baseArgs = @('compose','-p','rt790346','-f','compose.runtime.yaml')
docker @baseArgs up -d --wait db
docker @baseArgs --profile setup run --rm --build migrate
docker @baseArgs cp scripts/bootstrap-runtime.sql db:/tmp/bootstrap-runtime.sql
docker @baseArgs exec db psql -X -U rupeetrace -d rupeetrace -f /tmp/bootstrap-runtime.sql
docker @baseArgs --profile setup run --rm -e MEMBER_PASSWORD migrate node apps/api/dist/member.js operator merchant-one admin
docker @baseArgs --profile runtime up -d --build --wait
docker @baseArgs --profile runtime exec -T proxy nginx -t
node scripts/verify-runtime.mjs
docker @baseArgs --profile runtime --profile setup down
```

The updated smoke script printed `TLS, session revocation, invitation revocation and worker completion passed`. The database recorded two completed jobs across the initial and extended smoke checks and zero remaining invitations. The disposable containers, networks, test volume, three project image tags and temporary credential directory were removed. This exercise covered loopback TLS and local service separation. External DNS, public trust, certificate rotation, public indexing and production network controls remain unverified.
