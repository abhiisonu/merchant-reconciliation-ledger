-- Chain order already provides a per-tenant sequence. Retain legacy data for upgrades.
DROP TRIGGER IF EXISTS trg_assign_audit_lamport_clock ON audit_events;
DROP FUNCTION IF EXISTS assign_audit_lamport_clock();
