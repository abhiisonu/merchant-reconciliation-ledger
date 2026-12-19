ALTER TABLE import_batches
  DROP CONSTRAINT IF EXISTS import_batches_status_check;

ALTER TABLE import_batches
  ADD CONSTRAINT import_batches_status_check
  CHECK (status IN ('completed', 'completed_with_errors', 'failed', 'rolled_back'));

GRANT UPDATE (status) ON import_batches TO rupeetrace_workspace;

CREATE TABLE IF NOT EXISTS rolled_back_evidence (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  kind text NOT NULL,
  external_id text NOT NULL,
  batch_id uuid NOT NULL,
  rolled_back_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL DEFAULT current_setting('app.actor'),
  PRIMARY KEY (tenant, kind, external_id),
  FOREIGN KEY (tenant, batch_id) REFERENCES import_batches (tenant, id)
);

ALTER TABLE rolled_back_evidence ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON rolled_back_evidence
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON rolled_back_evidence TO rupeetrace_workspace;
