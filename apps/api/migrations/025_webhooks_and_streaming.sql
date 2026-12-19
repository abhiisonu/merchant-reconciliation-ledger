CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload_sha256 text NOT NULL,
  status text NOT NULL CHECK (status IN ('processed', 'duplicate', 'ignored', 'failed')),
  evidence_external_id text,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, provider, event_id)
);

ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON webhook_events
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON webhook_events TO rupeetrace_workspace;

CREATE INDEX IF NOT EXISTS audit_events_tenant_chain_idx
  ON audit_events (tenant, chain_index)
  WHERE entry_hash <> '' AND chain_index > 0;
