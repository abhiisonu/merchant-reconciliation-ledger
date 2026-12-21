-- Support tenant-scoped keyset pagination without scanning unrelated tenants.
CREATE INDEX invoices_tenant_id_idx ON invoices (tenant, id DESC);
CREATE INDEX payments_tenant_id_idx ON payments (tenant, id DESC);
