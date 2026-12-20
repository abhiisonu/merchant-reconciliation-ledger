-- Hardening & index hygiene (Migration 034)
-- 1. Lock down account_balances so only maintain_account_balance() trigger can mutate projections.
ALTER FUNCTION maintain_account_balance() SECURITY DEFINER SET search_path = pg_catalog, public;
REVOKE INSERT, UPDATE ON account_balances FROM rupeetrace_workspace;

-- 2. Narrow workspace UPDATE grants to mutable workflow columns only.
REVOKE UPDATE ON import_batches FROM rupeetrace_workspace;
GRANT UPDATE (inserted_rows, duplicate_rows, error_rows, status) ON import_batches TO rupeetrace_workspace;

REVOKE UPDATE ON invoices FROM rupeetrace_workspace;
GRANT UPDATE (allocated_paise, status) ON invoices TO rupeetrace_workspace;

REVOKE UPDATE ON allocations FROM rupeetrace_workspace;
GRANT UPDATE (status) ON allocations TO rupeetrace_workspace;

REVOKE UPDATE ON settlements FROM rupeetrace_workspace;
GRANT UPDATE (status) ON settlements TO rupeetrace_workspace;

REVOKE UPDATE ON outbox_events FROM rupeetrace_workspace;
GRANT DELETE ON worker_heartbeats TO merchant_worker;

-- 3. Restrict worker pruning RLS policies explicitly to FOR SELECT/DELETE (worker has DELETE grant only; SELECT policy allows DELETE ... WHERE matching).
DROP POLICY IF EXISTS prune_keys ON idempotency_keys;
DROP POLICY IF EXISTS prune_keys_select ON idempotency_keys;
CREATE POLICY prune_keys_select ON idempotency_keys FOR SELECT TO merchant_worker
  USING (expires_at < now());
CREATE POLICY prune_keys ON idempotency_keys FOR DELETE TO merchant_worker
  USING (expires_at < now());

DROP POLICY IF EXISTS prune_sessions ON sessions;
DROP POLICY IF EXISTS prune_sessions_select ON sessions;
CREATE POLICY prune_sessions_select ON sessions FOR SELECT TO merchant_worker
  USING (expires_at < now());
CREATE POLICY prune_sessions ON sessions FOR DELETE TO merchant_worker
  USING (expires_at < now());

DROP POLICY IF EXISTS prune_lockouts ON auth_lockouts;
DROP POLICY IF EXISTS prune_lockouts_select ON auth_lockouts;
CREATE POLICY prune_lockouts_select ON auth_lockouts FOR SELECT TO merchant_worker
  USING (last_failed_at < (now() - interval '24 hours'));
CREATE POLICY prune_lockouts ON auth_lockouts FOR DELETE TO merchant_worker
  USING (last_failed_at < (now() - interval '24 hours'));

-- 4. Add missing composite FK indexes and drop redundant prefix index.
CREATE INDEX IF NOT EXISTS invoices_tenant_journal_idx ON invoices (tenant, journal_id);
CREATE INDEX IF NOT EXISTS payments_tenant_journal_idx ON payments (tenant, journal_id);
CREATE INDEX IF NOT EXISTS allocations_tenant_journal_idx ON allocations (tenant, journal_id);
CREATE INDEX IF NOT EXISTS settlements_tenant_journal_idx ON settlements (tenant, journal_id);
CREATE INDEX IF NOT EXISTS import_errors_tenant_batch_idx ON import_errors (tenant, batch_id);
CREATE INDEX IF NOT EXISTS match_proposals_tenant_run_idx ON match_proposals (tenant, run_id);
CREATE INDEX IF NOT EXISTS reconciliation_exceptions_tenant_run_idx ON reconciliation_exceptions (tenant, run_id);
CREATE INDEX IF NOT EXISTS rolled_back_evidence_tenant_batch_idx ON rolled_back_evidence (tenant, batch_id);
CREATE INDEX IF NOT EXISTS worker_heartbeats_last_seen_idx ON worker_heartbeats (last_heartbeat_at);
CREATE INDEX IF NOT EXISTS auth_lockouts_last_failed_idx ON auth_lockouts (last_failed_at);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
DROP INDEX IF EXISTS evidence_by_reference;
