-- Verified recovery credits compensate a booked chargeback without rewriting its journal.
ALTER TABLE gateway_offset_batches
  DROP CONSTRAINT gateway_offset_batches_debit_check,
  ADD COLUMN recovery_credit bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT gateway_offset_batch_movement CHECK (debit>=0 AND recovery_credit>=0 AND (debit>0 OR recovery_credit>0));

CREATE TABLE gateway_recovery_items (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  provider_id text NOT NULL,
  batch_id uuid NOT NULL,
  return_id uuid NOT NULL,
  journal_id bigint NOT NULL,
  principal bigint NOT NULL CHECK(principal>=0),
  fee bigint NOT NULL CHECK(fee>=0),
  booked_on date NOT NULL,
  CHECK(principal::numeric+fee>0),
  PRIMARY KEY(tenant,provider_id),
  UNIQUE(tenant,journal_id),
  FOREIGN KEY(tenant,batch_id) REFERENCES gateway_offset_batches(tenant,id),
  FOREIGN KEY(tenant,return_id) REFERENCES payment_returns(tenant,id),
  FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
CREATE INDEX gateway_recovery_original_idx ON gateway_recovery_items(tenant,return_id);
ALTER TABLE gateway_recovery_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON gateway_recovery_items TO rupeetrace_workspace
 USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT ON gateway_recovery_items TO rupeetrace_workspace;
CREATE TRIGGER immutable_recovery_items BEFORE UPDATE OR DELETE OR TRUNCATE ON gateway_recovery_items
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();

CREATE FUNCTION apply_gateway_recovery() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 original payment_returns;
 previous_principal numeric;
 previous_fee numeric;
 expected_entries integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
 SELECT * INTO STRICT original FROM payment_returns WHERE tenant=NEW.tenant AND id=NEW.return_id;
 IF original.kind<>'chargeback' OR original.booked_on>NEW.booked_on
 OR EXISTS(SELECT FROM payment_returns WHERE tenant=NEW.tenant AND reverses=original.id)
 OR NOT EXISTS(SELECT FROM gateway_offset_batches b WHERE b.tenant=NEW.tenant AND b.id=NEW.batch_id AND b.booked_on=NEW.booked_on)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery requires an uncompensated booked chargeback and verified batch'; END IF;
 SELECT coalesce(sum(principal),0),coalesce(sum(fee),0) INTO previous_principal,previous_fee
 FROM gateway_recovery_items WHERE tenant=NEW.tenant AND return_id=NEW.return_id;
 IF previous_principal+NEW.principal>original.amount_paise OR previous_fee+NEW.fee>original.fee_paise
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery exceeds the original principal or fee'; END IF;
 expected_entries:=1+(CASE WHEN NEW.principal>0 THEN 1 ELSE 0 END)+(CASE WHEN NEW.fee>0 THEN 1 ELSE 0 END);
 IF NOT EXISTS(SELECT FROM journals WHERE tenant=NEW.tenant AND id=NEW.journal_id AND booked_on=NEW.booked_on AND event_type='gateway_recovery' AND writer_xid=pg_current_xact_id())
 OR (SELECT count(*) FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)<>expected_entries
 OR NOT EXISTS(SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id AND account='Gateway clearing' AND amount=NEW.principal::numeric+NEW.fee)
 OR (NEW.principal>0 AND NOT EXISTS(SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id AND account='Unapplied receipts' AND amount=-NEW.principal))
 OR (NEW.fee>0 AND NOT EXISTS(SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id AND account='Processing fees' AND amount=-NEW.fee))
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery must have its own matching balanced journal'; END IF;
 UPDATE payments SET returned_paise=returned_paise-NEW.principal
 WHERE tenant=NEW.tenant AND id=original.payment_id AND status<>'reversed'
 AND returned_paise>=NEW.principal;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovered principal exceeds current payment returns'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION apply_gateway_recovery() FROM PUBLIC;
CREATE TRIGGER post_gateway_recovery BEFORE INSERT ON gateway_recovery_items FOR EACH ROW EXECUTE FUNCTION apply_gateway_recovery();

-- The ordinary bank return reversal cannot compensate a chargeback already
-- partially or fully recovered through a later provider settlement.
CREATE FUNCTION guard_recovered_chargeback() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.reverses IS NOT NULL AND EXISTS(SELECT FROM gateway_recovery_items WHERE tenant=NEW.tenant AND return_id=NEW.reverses)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Chargeback has a verified recovery'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_recovered_chargeback BEFORE INSERT ON payment_returns FOR EACH ROW EXECUTE FUNCTION guard_recovered_chargeback();
