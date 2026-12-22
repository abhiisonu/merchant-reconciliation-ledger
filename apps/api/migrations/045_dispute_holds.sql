ALTER TABLE payments ADD COLUMN held_paise bigint NOT NULL DEFAULT 0,
 ADD CONSTRAINT payments_hold_capacity CHECK(held_paise>=0 AND allocated_paise+returned_paise+held_paise<=amount_paise);
CREATE TABLE dispute_holds (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 dispute_id text NOT NULL,
 provider_id text NOT NULL,
 payment_id uuid NOT NULL,
 batch_id uuid NOT NULL,
 journal_id bigint NOT NULL,
 principal bigint NOT NULL CHECK(principal>0),
 fee bigint NOT NULL CHECK(fee>=0),
 booked_on date NOT NULL,
 PRIMARY KEY(tenant,dispute_id), UNIQUE(tenant,provider_id), UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,payment_id) REFERENCES payments(tenant,id),
 FOREIGN KEY(tenant,batch_id) REFERENCES gateway_offset_batches(tenant,id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
CREATE TABLE dispute_hold_events (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 provider_id text NOT NULL,
 dispute_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('release','loss','recovery')),
 principal bigint NOT NULL CHECK(principal>=0),
 fee bigint NOT NULL CHECK(fee>=0),
 batch_id uuid,
 journal_id bigint NOT NULL,
 booked_on date NOT NULL,
 CHECK(principal::numeric+fee>0),
 CHECK((kind='loss' AND batch_id IS NULL AND fee=0) OR (kind<>'loss' AND batch_id IS NOT NULL)),
 PRIMARY KEY(tenant,provider_id), UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,dispute_id) REFERENCES dispute_holds(tenant,dispute_id),
 FOREIGN KEY(tenant,batch_id) REFERENCES gateway_offset_batches(tenant,id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
CREATE UNIQUE INDEX dispute_hold_loss_unique ON dispute_hold_events(tenant,dispute_id) WHERE kind='loss';
ALTER TABLE dispute_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispute_hold_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON dispute_holds TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON dispute_hold_events TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT ON dispute_holds,dispute_hold_events TO rupeetrace_workspace;
CREATE TRIGGER immutable_dispute_holds BEFORE UPDATE OR DELETE OR TRUNCATE ON dispute_holds FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_dispute_hold_events BEFORE UPDATE OR DELETE OR TRUNCATE ON dispute_hold_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();

CREATE FUNCTION apply_dispute_hold() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 original dispute_holds;
 held_remaining numeric;
 lost_remaining numeric;
 fee_remaining numeric;
 expected_type text;
 expected_legs jsonb;
 delta_held bigint:=0;
 delta_returned bigint:=0;
 target_payment uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
 IF TG_TABLE_NAME='dispute_holds' THEN
   target_payment:=NEW.payment_id;
   expected_type:='dispute_hold';
   expected_legs:=jsonb_strip_nulls(jsonb_build_object('Disputed funds',NEW.principal,'Processing fees',nullif(NEW.fee,0),'Gateway clearing',-NEW.principal::numeric-NEW.fee));
   delta_held:=NEW.principal;
   IF NOT EXISTS(SELECT FROM gateway_offset_batches WHERE tenant=NEW.tenant AND id=NEW.batch_id AND booked_on=NEW.booked_on) THEN RAISE EXCEPTION 'Invalid hold settlement'; END IF;
 ELSE
   SELECT * INTO STRICT original FROM dispute_holds WHERE tenant=NEW.tenant AND dispute_id=NEW.dispute_id;
   target_payment:=original.payment_id;
   SELECT original.principal-coalesce(sum(principal) FILTER(WHERE kind IN ('release','loss')),0),
     coalesce(sum(principal) FILTER(WHERE kind='loss'),0)-coalesce(sum(principal) FILTER(WHERE kind='recovery'),0),
     original.fee-coalesce(sum(fee),0)
   INTO held_remaining,lost_remaining,fee_remaining FROM dispute_hold_events WHERE tenant=NEW.tenant AND dispute_id=NEW.dispute_id;
   IF NEW.booked_on<original.booked_on OR NEW.fee>fee_remaining THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Hold event exceeds prior evidence'; END IF;
   IF NEW.kind='loss' THEN
     IF NEW.principal<>held_remaining OR NEW.principal<=0 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Loss must resolve remaining held principal'; END IF;
     delta_held:=-NEW.principal; delta_returned:=NEW.principal;
     expected_type:='dispute_hold_loss'; expected_legs:=jsonb_build_object('Unapplied receipts',NEW.principal,'Disputed funds',-NEW.principal);
   ELSE
     IF NOT EXISTS(SELECT FROM gateway_offset_batches WHERE tenant=NEW.tenant AND id=NEW.batch_id AND booked_on=NEW.booked_on) THEN RAISE EXCEPTION 'Invalid hold credit settlement'; END IF;
     IF NEW.kind='release' THEN
       IF NEW.principal>held_remaining THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Release exceeds held amount'; END IF;
       delta_held:=-NEW.principal;
       expected_type:='dispute_hold_release'; expected_legs:=jsonb_strip_nulls(jsonb_build_object('Gateway clearing',NEW.principal::numeric+NEW.fee,'Disputed funds',nullif(-NEW.principal,0),'Processing fees',nullif(-NEW.fee,0)));
     ELSE
       IF NEW.principal>lost_remaining THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery exceeds booked hold loss'; END IF;
       delta_returned:=-NEW.principal;
       expected_type:='dispute_hold_recovery'; expected_legs:=jsonb_strip_nulls(jsonb_build_object('Gateway clearing',NEW.principal::numeric+NEW.fee,'Unapplied receipts',nullif(-NEW.principal,0),'Processing fees',nullif(-NEW.fee,0)));
     END IF;
   END IF;
 END IF;
 IF NOT EXISTS(SELECT FROM journals WHERE tenant=NEW.tenant AND id=NEW.journal_id AND event_type=expected_type AND booked_on=NEW.booked_on AND writer_xid=pg_current_xact_id())
 OR expected_legs IS DISTINCT FROM (SELECT jsonb_object_agg(account,amount) FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Hold event journal does not balance'; END IF;
 UPDATE payments SET held_paise=held_paise+delta_held,returned_paise=returned_paise+delta_returned
 WHERE tenant=NEW.tenant AND id=target_payment AND status<>'reversed' AND journal_id IS NOT NULL AND business_date<=NEW.booked_on;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Hold payment not booked'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION apply_dispute_hold() FROM PUBLIC;
CREATE TRIGGER apply_dispute_hold BEFORE INSERT ON dispute_holds FOR EACH ROW EXECUTE FUNCTION apply_dispute_hold();
CREATE TRIGGER apply_dispute_hold_event BEFORE INSERT ON dispute_hold_events FOR EACH ROW EXECUTE FUNCTION apply_dispute_hold();
CREATE FUNCTION guard_held_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='reversed' AND NEW.held_paise<>0 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Resolve outstanding dispute holds before reversing payment'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_held_payment_reversal BEFORE UPDATE OF status ON payments FOR EACH ROW EXECUTE FUNCTION guard_held_payment_reversal();
CREATE FUNCTION guard_disputed_funds_posting() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM dispute_holds WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 AND NOT EXISTS(SELECT FROM dispute_hold_events WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Disputed funds require a verified hold event'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER guard_disputed_funds_posting AFTER INSERT ON postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN(NEW.account='Disputed funds') EXECUTE FUNCTION guard_disputed_funds_posting();
