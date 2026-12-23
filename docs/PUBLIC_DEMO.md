# Public recruiter sandbox

The public guest mode uses the full React/Fastify/PostgreSQL application. Each visitor receives a randomly identified analyst workspace and a secure one-hour session. Shared demo credentials are disabled, guest identity management is unavailable, and requests and writes are bounded. A guest can import synthetic records, reconcile, approve, inspect and reverse entries. The guest mode is intended for a disposable demo database. It is not an account registration system.

## Free hosted configuration

The [live RupeeTrace application](https://rupeetrace-live.onrender.com/) runs on the Render Free web service with a dedicated Neon Free PostgreSQL 17 project in Singapore. Its database is independent of the local development computer. The service automatically deploys from `main`. It can sleep or hit provider quotas, and the free deployment provides a recruiter sandbox rather than a financial production SLA.

The included [Render Blueprint](../render.yaml) starts a single free Docker web service that supervises the API and a one-concurrency reconciliation worker. PostgreSQL remains a separate managed database. The intended provider is [Neon Free](https://neon.com/docs/introduction/plans), which avoids the [30-day expiry of Render's free PostgreSQL](https://render.com/docs/free). The free web service sleeps when idle, so the first recruiter visit may take around a minute. Quotas and availability are provider-dependent.

1. Create a dedicated Neon Free project with PostgreSQL 17. Choose a direct (unpooled) TLS connection URL for the owner role. Do not reuse a personal or production database.
2. In the Render dashboard, create a Blueprint from the repository's main branch. Choose the free web service. Set MIGRATION_DATABASE_URL to the direct connection URL in Render's secret environment field. Render generates two independent service secrets.
3. The hosted entry point applies migrations, creates or rotates restricted runtime logins, and starts the API and worker. Rotate secrets with a coordinated restart of both services, as established database connections remain valid until closed. The service must have permission to create the database roles defined by the migrations.
4. Once Render provides its HTTPS URL, set PUBLIC_ORIGIN to that URL without a trailing slash. The service protects cookie sessions and serves the React frontend from the same origin.
5. Set PUBLIC_DEMO_URL to the HTTPS origin and run `node scripts/verify-public.mjs`. Then run `pnpm exec playwright test tests/hosted.spec.mjs --workers=1` with the same variable. Verify the new guest workspace, sample import, background processing, approval, balance and tenant isolation. Only add the live URL to the README after these checks pass.

The sandbox allows 300 retained guest workspaces per dedicated database, up to 500 submitted source rows (including duplicates and quarantined rows, 512 bytes each) and 150 non-read actions per guest session. Abandoned empty guest templates are reclaimed after 24 hours once their sessions expire. These conservative caps preserve financial history and protect the free database from unlimited anonymous writes. Monitor usage and plan a new disposable database when populated workspaces reach capacity. No real merchant or personal data should be uploaded.

## Local reproduction

Create an ignored environment file containing PUBLIC_DB_PASSWORD, DEMO_API_PASSWORD and DEMO_WORKER_PASSWORD with distinct random values (at least 32 characters; hex recommended). Run:

```sh
docker compose -p public-demo --env-file .secrets/public.env -f compose.public.yaml up -d --build --wait
```

The local browser origin is http://localhost:8100. PostgreSQL is isolated on the Docker network with no published port. The test script manually preserves the session cookie during local HTTP verification. Browser secure-cookie behavior on localhost is tested independently. The CI job launches a new database and runs both tests.

## Temporary public HTTPS preview

For a short-lived demonstration, a Cloudflare Quick Tunnel can forward HTTPS requests to the loopback guest service after the Compose health check succeeds. Generate fresh disposable database and service secrets first, then use `cloudflared tunnel --url http://127.0.0.1:8100`. Run the same HTTP and browser verification against the issued HTTPS origin. The tunnel must expose the guest service only. Do not connect the preview database to a merchant account or upload real financial records.

The temporary address is valid only while the local machine, Docker and the tunnel process are running. Keep it out of a resume or permanent documentation, and use the managed hosting configuration above for a stable backend URL. The [browser-only GitHub Pages demo](https://abhiisonu.github.io/merchant-reconciliation-ledger/) remains independently accessible. See [Cloudflare's Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

A production deployment would require stronger identity controls, backups, monitoring, independent security/accounting review and a supported paid runtime. No public hosting credentials are stored in this repository.
