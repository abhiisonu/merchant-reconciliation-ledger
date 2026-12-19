CREATE TABLE members(login text PRIMARY KEY,tenant text NOT NULL,role text NOT NULL CHECK(role IN('admin','analyst','auditor')),salt text NOT NULL,digest text NOT NULL);
CREATE TABLE sessions(token text PRIMARY KEY,login text NOT NULL REFERENCES members,expires_at timestamptz NOT NULL);
CREATE ROLE rupeetrace_workspace NOLOGIN;
DO $$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['evidence','decisions','journals','postings'] LOOP
 EXECUTE format('ALTER TABLE %I ADD COLUMN tenant text NOT NULL DEFAULT ''demo''',tbl);
 EXECUTE format('ALTER TABLE %I ALTER COLUMN tenant SET DEFAULT current_setting(''app.tenant'')',tbl);
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
 EXECUTE format('CREATE POLICY tenant_scope ON %I USING(tenant=current_setting(''app.tenant'')) WITH CHECK(tenant=current_setting(''app.tenant''))',tbl);
 EXECUTE format('GRANT SELECT,INSERT ON %I TO rupeetrace_workspace',tbl);
 END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO rupeetrace_workspace;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO rupeetrace_workspace;
ALTER TABLE evidence DROP CONSTRAINT evidence_kind_external_id_key, ADD UNIQUE(tenant,kind,external_id);
ALTER TABLE decisions DROP CONSTRAINT decisions_pkey, ADD PRIMARY KEY(tenant,key);
ALTER TABLE journals DROP CONSTRAINT journals_source_key, ADD UNIQUE(tenant,source), ADD UNIQUE(tenant,id);
ALTER TABLE postings ADD FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id);
