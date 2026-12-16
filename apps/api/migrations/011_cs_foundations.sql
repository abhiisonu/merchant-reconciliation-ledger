-- CS Foundations: Covering Index-Only Scans & Per-Tenant Lamport Logical Clocks

-- 1. PostgreSQL INCLUDE Covering Index for zero-heap-fetch keyset journal queries
CREATE INDEX IF NOT EXISTS journals_tenant_id_cover_idx
  ON journals (tenant, id DESC)
  INCLUDE (source, booked_on, event_type);

-- 2. Monotonic Lamport Logical Clock per Tenant for Causal Event Ordering
CREATE TABLE IF NOT EXISTS tenant_clocks (
  tenant text PRIMARY KEY,
  lamport_ts bigint NOT NULL DEFAULT 0
);

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS lamport_ts bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION assign_audit_lamport_clock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_ts bigint;
BEGIN
  INSERT INTO tenant_clocks (tenant, lamport_ts)
  VALUES (NEW.tenant, 1)
  ON CONFLICT (tenant) DO UPDATE
  SET lamport_ts = tenant_clocks.lamport_ts + 1
  RETURNING lamport_ts INTO v_ts;

  NEW.lamport_ts := v_ts;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_assign_audit_lamport_clock
  BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION assign_audit_lamport_clock();
