ALTER TABLE decisions ADD COLUMN actor text NOT NULL DEFAULT 'legacy-demo';
ALTER TABLE decisions ALTER COLUMN actor SET DEFAULT current_setting('app.actor');
CREATE INDEX decisions_by_tenant_time ON decisions(tenant,created_at DESC,key);
