# PostgreSQL primary failover

The optional Compose lab runs three PostgreSQL 17.12 data nodes supervised by Patroni, three etcd members for leader election and HAProxy as the stable writable endpoint. Patroni uses strict synchronous replication with one confirmed synchronous standby. The third data node allows another standby to assume that role when the original primary fails. The proxy routes connections according to Patroni's primary health endpoint and terminates sessions to a failed backend. The API and worker use the same connection string throughout the exercise.

## Reproduce the failover drill

Run from the repository root with a disposable Compose project and Docker available:

```powershell
$env:COMPOSE_PROJECT_NAME = 'rtverify-ha-local'
docker compose -f compose.ha.yaml up -d --build
node scripts/verify-database-ha.mjs
docker compose -f compose.ha.yaml --profile application down --volumes
```

The script waits for a primary and two streaming replicas, starts the migration, API and worker, then books a synthetic foreign currency invoice. It stops one etcd member and forcibly terminates the current primary. It waits for a new primary with a synchronous standby, verifies the original session and acknowledged journal, replays the original write, posts an independently evidenced settlement and waits for a worker job to complete. It checks ledger integrity and verifies that both application processes remain running without restarting. Finally, it restarts the failed members and checks that the old primary rejoins as a standby. The GitHub Actions database-failover job runs this drill on a disposable cluster.

## Deployment boundary

This is a single-host replication and failover lab with synthetic database secrets and an isolated control plane. It covers PostgreSQL primary process loss and one etcd member loss, including data durability for the observed committed journal. A production installation needs PostgreSQL and etcd on separate failure domains, redundant connection routers, authenticated encrypted control-plane and replication traffic, restricted runtime database roles, monitored replication lag, backups, and a tested fencing and regional recovery plan. Strict synchronous replication may intentionally block commits when no synchronous standby is available. A single shared free database or a single-host Compose deployment has a host-level failure domain.

References: [Patroni replication modes and durability trade-offs](https://patroni.readthedocs.io/en/latest/replication_modes.html), [Patroni primary health endpoint](https://patroni.readthedocs.io/en/latest/rest_api.html), [etcd container operation](https://etcd.io/docs/v3.6/op-guide/container/).
