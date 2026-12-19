ALTER TABLE tenant_clocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tenant_clocks
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON tenant_clocks TO rupeetrace_workspace;
