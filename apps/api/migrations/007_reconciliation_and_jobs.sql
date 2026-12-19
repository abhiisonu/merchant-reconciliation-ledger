CREATE TABLE import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  filename text NOT NULL,
  file_hash text NOT NULL,
  total_rows integer NOT NULL DEFAULT 0,
  inserted_rows integer NOT NULL DEFAULT 0,
  duplicate_rows integer NOT NULL DEFAULT 0,
  error_rows integer NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('completed', 'completed_with_errors', 'failed')),
  actor text NOT NULL DEFAULT current_setting('app.actor'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON import_batches
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON import_batches TO rupeetrace_workspace;
CREATE INDEX import_batches_tenant_time_idx ON import_batches (tenant, created_at DESC);

CREATE TABLE import_errors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  batch_id uuid NOT NULL REFERENCES import_batches(id),
  row_number integer NOT NULL,
  raw_row text NOT NULL,
  error_message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE import_errors ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON import_errors
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON import_errors TO rupeetrace_workspace;

CREATE TABLE reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  status text NOT NULL CHECK (status IN ('completed', 'failed')),
  triggered_by text NOT NULL DEFAULT current_setting('app.actor'),
  proposals_created integer NOT NULL DEFAULT 0,
  exceptions_created integer NOT NULL DEFAULT 0,
  ambiguous_count integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE reconciliation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON reconciliation_runs
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON reconciliation_runs TO rupeetrace_workspace;

CREATE TABLE match_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  run_id uuid REFERENCES reconciliation_runs(id),
  key text NOT NULL,
  rule_id text NOT NULL,
  rule_version text NOT NULL,
  title text NOT NULL,
  explanation text NOT NULL,
  confidence text NOT NULL CHECK (confidence IN ('exact', 'deterministic', 'grouped', 'ambiguous')),
  business_date date NOT NULL,
  evidence jsonb NOT NULL,
  discrepancy_paise bigint NOT NULL DEFAULT 0,
  legs jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'stale')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, key)
);

ALTER TABLE match_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON match_proposals
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON match_proposals TO rupeetrace_workspace;
CREATE INDEX match_proposals_tenant_status_idx ON match_proposals (tenant, status, created_at DESC);

CREATE TABLE reconciliation_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  run_id uuid REFERENCES reconciliation_runs(id),
  record text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  resolution_note text,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, record, category)
);

ALTER TABLE reconciliation_exceptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON reconciliation_exceptions
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON reconciliation_exceptions TO rupeetrace_workspace;

CREATE TABLE background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  job_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON background_jobs
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON background_jobs TO rupeetrace_workspace;
CREATE INDEX background_jobs_poll_idx ON background_jobs (status, next_run_at) WHERE status IN ('queued', 'running');

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  actor text NOT NULL DEFAULT current_setting('app.actor'),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON audit_events
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON audit_events TO rupeetrace_workspace;
CREATE TRIGGER immutable_audit_events BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE INDEX audit_events_tenant_time_idx ON audit_events (tenant, created_at DESC);
