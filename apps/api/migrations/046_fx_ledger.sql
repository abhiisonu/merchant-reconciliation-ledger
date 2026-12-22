CREATE TABLE fx_invoices (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 id uuid NOT NULL,
 reference text NOT NULL,
 currency text NOT NULL CHECK(currency IN ('USD','EUR','GBP','JPY','AED','SGD','AUD','CAD','KWD','BHD','OMR')),
 foreign_minor bigint NOT NULL CHECK(foreign_minor>0),
 functional_paise bigint NOT NULL CHECK(functional_paise>0),
 quote_numerator bigint NOT NULL CHECK(quote_numerator>0),
 quote_denominator bigint NOT NULL CHECK(quote_denominator>0),
 quote_source text NOT NULL CHECK(length(trim(quote_source)) BETWEEN 3 AND 200),
 booked_on date NOT NULL,
 journal_id bigint NOT NULL,
 PRIMARY KEY(tenant,id), UNIQUE(tenant,reference), UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id),
 CHECK(functional_paise=floor((foreign_minor::numeric*quote_numerator*2+quote_denominator)/(2*quote_denominator::numeric)))
);
CREATE TABLE fx_settlements (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 bank_id text NOT NULL,
 foreign_minor bigint NOT NULL CHECK(foreign_minor>0),
 carrying_paise bigint NOT NULL CHECK(carrying_paise>=0),
 bank_paise bigint NOT NULL CHECK(bank_paise>0),
 fee_paise bigint NOT NULL CHECK(fee_paise>=0),
 evidence_reference text NOT NULL CHECK(length(trim(evidence_reference)) BETWEEN 3 AND 200),
 booked_on date NOT NULL,
 journal_id bigint NOT NULL,
 PRIMARY KEY(tenant,id),UNIQUE(tenant,bank_id),UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,invoice_id) REFERENCES fx_invoices(tenant,id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
ALTER TABLE fx_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE fx_settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fx_invoices TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON fx_settlements TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT ON fx_invoices,fx_settlements TO rupeetrace_workspace;
CREATE TRIGGER immutable_fx_invoices BEFORE UPDATE OR DELETE OR TRUNCATE ON fx_invoices FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_fx_settlements BEFORE UPDATE OR DELETE OR TRUNCATE ON fx_settlements FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();

CREATE FUNCTION guard_fx_journal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv fx_invoices; prior_minor numeric; prior_carry numeric; expected_type text; expected_legs jsonb; delta numeric;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
 IF TG_TABLE_NAME='fx_invoices' THEN
  expected_type:='fx_invoice';expected_legs:=jsonb_build_object('FX receivables',NEW.functional_paise,'Revenue',-NEW.functional_paise);
 ELSE
  SELECT * INTO STRICT inv FROM fx_invoices WHERE tenant=NEW.tenant AND id=NEW.invoice_id;
  SELECT coalesce(sum(foreign_minor),0),coalesce(sum(carrying_paise),0) INTO prior_minor,prior_carry FROM fx_settlements WHERE tenant=NEW.tenant AND invoice_id=NEW.invoice_id;
  IF prior_minor+NEW.foreign_minor>inv.foreign_minor OR NEW.booked_on<inv.booked_on
  OR NEW.carrying_paise<>floor((prior_minor+NEW.foreign_minor)*inv.functional_paise::numeric/inv.foreign_minor)-prior_carry
  OR NOT EXISTS(SELECT FROM evidence WHERE tenant=NEW.tenant AND kind='bank' AND external_id=NEW.bank_id AND amount=NEW.bank_paise AND business_date=NEW.booked_on)
  OR EXISTS(SELECT FROM rolled_back_evidence WHERE tenant=NEW.tenant AND kind='bank' AND external_id=NEW.bank_id)
  OR EXISTS(SELECT FROM settlements WHERE tenant=NEW.tenant AND bank_external_id=NEW.bank_id)
  OR EXISTS(SELECT FROM gateway_offset_batches WHERE tenant=NEW.tenant AND bank_external_id=NEW.bank_id)
  THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='FX settlement exceeds the invoice or lacks unused independent bank evidence'; END IF;
  delta:=NEW.bank_paise::numeric+NEW.fee_paise-NEW.carrying_paise;
  expected_type:='fx_settlement'; expected_legs:=jsonb_strip_nulls(jsonb_build_object('Bank',NEW.bank_paise,'Processing fees',nullif(NEW.fee_paise,0),'FX receivables',nullif(-NEW.carrying_paise,0),'Realized FX gain',CASE WHEN delta>0 THEN -delta END,'Realized FX loss',CASE WHEN delta<0 THEN -delta END));
 END IF;
 IF NOT EXISTS(SELECT FROM journals WHERE tenant=NEW.tenant AND id=NEW.journal_id AND booked_on=NEW.booked_on AND event_type=expected_type AND writer_xid=pg_current_xact_id())
 OR expected_legs IS DISTINCT FROM (SELECT jsonb_object_agg(account,amount) FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='FX journal does not match the exact carrying value'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_fx_journal() FROM PUBLIC;
CREATE TRIGGER guard_fx_invoice BEFORE INSERT ON fx_invoices FOR EACH ROW EXECUTE FUNCTION guard_fx_journal();
CREATE TRIGGER guard_fx_settlement BEFORE INSERT ON fx_settlements FOR EACH ROW EXECUTE FUNCTION guard_fx_journal();
CREATE FUNCTION guard_fx_bank_reuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT FROM fx_settlements WHERE tenant=NEW.tenant AND bank_id=NEW.bank_external_id) THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Bank credit already used for FX settlement';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_fx_normal_settlement BEFORE INSERT ON settlements FOR EACH ROW EXECUTE FUNCTION guard_fx_bank_reuse();
CREATE TRIGGER guard_fx_gateway_settlement BEFORE INSERT ON gateway_offset_batches FOR EACH ROW EXECUTE FUNCTION guard_fx_bank_reuse();

CREATE FUNCTION guard_fx_control_posting() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM fx_invoices WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 AND NOT EXISTS(SELECT FROM fx_settlements WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='FX control accounts require a verified invoice or settlement'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION guard_fx_control_posting() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER guard_fx_control_posting AFTER INSERT ON postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN(NEW.account IN ('FX receivables','Realized FX gain','Realized FX loss')) EXECUTE FUNCTION guard_fx_control_posting();
