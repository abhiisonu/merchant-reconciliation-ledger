-- Serialize cross-workflow bank credit use and prohibit invalidating posted FX evidence.
CREATE INDEX fx_settlements_invoice_idx ON fx_settlements(tenant,invoice_id);

CREATE OR REPLACE FUNCTION guard_fx_bank_reuse() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
 IF EXISTS(SELECT FROM fx_settlements WHERE tenant=NEW.tenant AND bank_id=NEW.bank_external_id) THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Bank credit already used for FX settlement';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_fx_bank_reuse() FROM PUBLIC;

CREATE FUNCTION guard_fx_evidence_rollback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.kind='bank' THEN
   IF current_setting('transaction_isolation') <> 'read committed' THEN
     RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Bank evidence rollback requires READ COMMITTED';
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
   IF EXISTS(SELECT FROM fx_settlements WHERE tenant=NEW.tenant AND bank_id=NEW.external_id) THEN
     RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Cannot invalidate bank evidence used for FX settlement';
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_fx_evidence_rollback() FROM PUBLIC;
CREATE TRIGGER guard_fx_evidence_rollback BEFORE INSERT ON rolled_back_evidence
 FOR EACH ROW EXECUTE FUNCTION guard_fx_evidence_rollback();
