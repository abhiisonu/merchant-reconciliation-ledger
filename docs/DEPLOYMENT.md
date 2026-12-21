# Restricted runtime

The runtime Compose file separates migrations, the API, the worker and the HTTPS proxy. The owner credential is available to the migration service. The API and worker use different PostgreSQL login roles. PostgreSQL has no published port. Nginx is the sole published service and binds to loopback unless configured otherwise.

## Configure the release

Supply a TLS certificate and private key for the service name. Keep the following files under `.secrets/` or set `RX_SECRETS_DIR` to a protected directory. The Compose file mounts these files as read-only secrets. Protect the source directory with filesystem permissions.

| File | Contents |
| --- | --- |
| `owner-password` | PostgreSQL owner password for the new volume |
| `owner-url` | Connection URL for `rupeetrace` at host `db` |
| `api-url` | Connection URL for `merchant_api_login` at host `db` |
| `worker-url` | Connection URL for `merchant_worker_login` at host `db` |
| `tls.crt`, `tls.key` | Certificate chain and private key |

Use three distinct random passwords. Percent-encode reserved URL characters when constructing the URLs. Database and user names are defined by the setup commands. Set `RX_TLS_PORT` if port 8443 is already used. Set `RX_TLS_BIND` only when the host is authorized to serve traffic on that address.

Leave `PUBLIC_ORIGIN` empty for private deployments. Set it only for an authorized public service, using an HTTPS origin without a path or trailing slash, such as `https://ledger.example.org`. With demo mode disabled, this permits indexing of the bare root page and publishes a single-entry sitemap. Query-bearing pages and private API responses retain noindex directives. For a public launch, verify domain ownership in Search Console, inspect the root URL and submit `/sitemap.xml`. Submission does not guarantee indexing.

## First start

```sh
docker compose -f compose.runtime.yaml up -d --wait db
docker compose -f compose.runtime.yaml --profile setup run --rm --build migrate
docker compose -f compose.runtime.yaml cp scripts/bootstrap-runtime.sql db:/tmp/bootstrap-runtime.sql
docker compose -f compose.runtime.yaml exec db psql -X -U rupeetrace -d rupeetrace -f /tmp/bootstrap-runtime.sql
```

The script prompts for the API and worker passwords. They must match the corresponding connection URLs. Provision the initial admin with a password supplied through the caller's environment.

```sh
docker compose -f compose.runtime.yaml --profile setup run --rm -e MEMBER_PASSWORD migrate node apps/api/dist/member.js operator merchant-one admin
docker compose -f compose.runtime.yaml --profile runtime up -d --build --wait
```

Sign in over HTTPS with the provisioned operator. The **Settings** page can generate single-use invitations for analysts and auditors in the operator's workspace. The recipient chooses a password. Share each code through a private channel.

The local verification used an isolated database and a short-lived test certificate. The HTTPS smoke check verified trusted TLS, secure session cookies, synthetic account denial, blocked proxy access to raw metrics and a completed worker job.

## Operational checks

- Run `node scripts/verify-runtime.mjs` against a disposable runtime with the synthetic `operator` admin. The check creates and revokes an auditor invitation, runs a reconciliation job and signs out. Set `MEMBER_PASSWORD`, and supply `NODE_EXTRA_CA_CERTS` for a test certificate. Use `RUNTIME_TEST_ORIGIN` or `RUNTIME_TEST_LOGIN` if the defaults differ. The proxy blocks access to the raw metrics endpoint.
- Review `docker compose -f compose.runtime.yaml --profile runtime logs --tail 50 app worker proxy` for startup and worker errors. Nginx replaces forwarded client addresses with its direct peer address. The application trusts this header only on the isolated proxy network. An additional upstream proxy or NAT can cause users to share a rate limit. Access logs record timing, method, status and response size. Restrict access to diagnostic logs, which may include request context.
- Before upgrading, back up the database and test the upgrade against a restored copy. Pause the API and worker during maintenance, apply migrations, deploy the new release and repeat the checks. An older application image can only be restored against a compatible schema. Otherwise, restore the pre-upgrade database and reconcile any writes made after the backup.
- Rotate PostgreSQL passwords with `psql` and `\password`. Replace the mounted secret files and recreate the affected application services.

External hosting requires an authorized host, a domain and certificate operations. Public deployment should be preceded by load tests with representative tenants, a log review and a recovery rehearsal. The placement edition runs the API, PostgreSQL and worker. The public Pages demonstration runs the matching engine in the browser. It has no shared database or live financial data.

Docker Compose file secret behavior is documented in [Docker's secrets guide](https://docs.docker.com/compose/how-tos/use-secrets/). The proxy uses [NGINX's documented HTTPS configuration](https://nginx.org/en/docs/http/configuring_https_servers.html).
