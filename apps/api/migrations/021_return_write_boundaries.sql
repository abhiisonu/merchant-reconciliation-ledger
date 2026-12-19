-- Only the ledger-validated return insert trigger may change the returned total.
REVOKE UPDATE ON payments FROM rupeetrace_workspace;
GRANT UPDATE(allocated_paise, status) ON payments TO rupeetrace_workspace;
ALTER FUNCTION apply_payment_return() SECURITY DEFINER SET search_path TO pg_catalog, public;
REVOKE ALL ON FUNCTION apply_payment_return() FROM PUBLIC;

CREATE FUNCTION guard_return_dependencies() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  principal_table text := TG_TABLE_NAME;
BEGIN
  -- Return approvals and settlement reversals share the reconciliation lock.
  IF principal_table='settlements' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(OLD.tenant,734));
    IF OLD.status='settled' AND NEW.status='reversed' AND EXISTS(
    SELECT FROM payments p WHERE p.tenant=OLD.tenant AND p.external_id=OLD.payment_external_id
      AND p.returned_paise>0 FOR UPDATE
  ) THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Compensate recorded payment returns before reversing settlement';
    END IF;
  ELSE
    IF NEW.status='reversed' AND NEW.returned_paise<>0 THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Compensate recorded payment returns before reversing payment';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_settlement_return BEFORE UPDATE OF status ON settlements
 FOR EACH ROW EXECUTE FUNCTION guard_return_dependencies();
CREATE TRIGGER guard_payment_return BEFORE UPDATE OF status ON payments
 FOR EACH ROW EXECUTE FUNCTION guard_return_dependencies();
