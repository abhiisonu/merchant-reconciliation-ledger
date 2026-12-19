CREATE TABLE preserved_documents (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 160),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf','image/png','image/jpeg')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5000000),
  stored_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL DEFAULT current_setting('app.actor'),
  PRIMARY KEY (tenant,digest)
);
ALTER TABLE preserved_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON preserved_documents TO rupeetrace_workspace
  USING (tenant=current_setting('app.tenant')) WITH CHECK (tenant=current_setting('app.tenant'));
GRANT SELECT, INSERT, DELETE ON preserved_documents TO rupeetrace_workspace;
CREATE INDEX preserved_documents_latest ON preserved_documents(tenant,stored_at DESC);
