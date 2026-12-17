-- PostgreSQL 17. The migration principal owns the schema. Runtime logins
-- inherit exactly one service role (see scripts/bootstrap-runtime.sql).
CREATE ROLE merchant_api NOLOGIN NOINHERIT;
CREATE ROLE merchant_worker NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public TO merchant_api, merchant_worker;

-- withTransaction switches into this role after BEGIN. Do not inherit
-- workspace privileges in the connection's default, tenant-less context.
GRANT reconcilex_workspace TO merchant_api, merchant_worker
  WITH INHERIT FALSE, SET TRUE;

GRANT SELECT, INSERT ON members TO merchant_api;
GRANT SELECT, INSERT, DELETE ON sessions TO merchant_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_lockouts TO merchant_api;
GRANT SELECT, INSERT, UPDATE (redeemed_by, redeemed_at) ON workspace_invitations TO merchant_api;
GRANT SELECT ON worker_heartbeats TO merchant_api;

-- Polling runs outside a tenant transaction. The worker can claim jobs
-- and mark delivery, but cannot change the merchant, payload or topic.
ALTER POLICY tenant_scope ON background_jobs TO reconcilex_workspace;
ALTER POLICY tenant_scope ON outbox_events TO reconcilex_workspace;
CREATE POLICY worker_jobs ON background_jobs TO merchant_worker
  USING (true) WITH CHECK (true);
CREATE POLICY worker_outbox ON outbox_events TO merchant_worker
  USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (status, attempts, locked_at, locked_by, updated_at,
                      next_run_at, result, last_error)
  ON background_jobs TO merchant_worker;
GRANT SELECT, UPDATE (status, attempts, delivery_digest, delivered_at)
  ON outbox_events TO merchant_worker;
GRANT SELECT, INSERT, UPDATE ON worker_heartbeats TO merchant_worker;

-- Even an unqualified cleanup DELETE is restricted to expired records.
-- The worker only needs each timestamp for its WHERE expression.
ALTER POLICY tenant_scope ON idempotency_keys TO reconcilex_workspace;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_lockouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY api_sessions ON sessions TO merchant_api USING (true) WITH CHECK (true);
CREATE POLICY api_lockouts ON auth_lockouts TO merchant_api USING (true) WITH CHECK (true);
CREATE POLICY prune_keys ON idempotency_keys TO merchant_worker
  USING (expires_at < now());
CREATE POLICY prune_sessions ON sessions TO merchant_worker
  USING (expires_at < now());
CREATE POLICY prune_lockouts ON auth_lockouts TO merchant_worker
  USING (last_failed_at < now() - interval '24 hours');
GRANT SELECT (expires_at), DELETE ON sessions, idempotency_keys TO merchant_worker;
GRANT SELECT (last_failed_at), DELETE ON auth_lockouts TO merchant_worker;
