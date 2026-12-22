ALTER TABLE gateway_offset_batches DROP CONSTRAINT gateway_offset_batch_movement,
 ADD COLUMN adjustment_net bigint NOT NULL DEFAULT 0,
 ADD COLUMN adjustment_count integer NOT NULL DEFAULT 0 CHECK(adjustment_count>=0),
 ADD CONSTRAINT gateway_offset_batch_movement CHECK(debit>=0 AND recovery_credit>=0
   AND (adjustment_count>0 OR adjustment_net=0)
   AND (debit>0 OR recovery_credit>0 OR adjustment_count>0));

CREATE TABLE gateway_adjustment_items (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 provider_id text NOT NULL,
 batch_id uuid NOT NULL,
 journal_id bigint NOT NULL,
 amount bigint NOT NULL CHECK(amount<>0),
 description text NOT NULL CHECK(length(description) BETWEEN 1 AND 200),
 payment_reference text,
 booked_on date NOT NULL,
 PRIMARY KEY(tenant,provider_id),
 UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,batch_id) REFERENCES gateway_offset_batches(tenant,id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
CREATE TABLE gateway_adjustment_reviews (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 provider_id text NOT NULL,
 journal_id bigint NOT NULL,
 account text NOT NULL,
 booked_on date NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 300),
 actor text NOT NULL DEFAULT current_setting('app.actor'),
 PRIMARY KEY(tenant,provider_id),
 UNIQUE(tenant,journal_id),
 FOREIGN KEY(tenant,provider_id) REFERENCES gateway_adjustment_items(tenant,provider_id),
 FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id),
 FOREIGN KEY(tenant,account) REFERENCES accounts(tenant,name)
);
CREATE INDEX gateway_adjustment_batch_idx ON gateway_adjustment_items(tenant,batch_id);
ALTER TABLE gateway_adjustment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_adjustment_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON gateway_adjustment_items TO rupeetrace_workspace
 USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON gateway_adjustment_reviews TO rupeetrace_workspace
 USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT ON gateway_adjustment_items,gateway_adjustment_reviews TO rupeetrace_workspace;
CREATE TRIGGER immutable_gateway_adjustments BEFORE UPDATE OR DELETE OR TRUNCATE ON gateway_adjustment_items
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_gateway_reviews BEFORE UPDATE OR DELETE OR TRUNCATE ON gateway_adjustment_reviews
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();

CREATE FUNCTION check_gateway_adjustment_journal() RETURNS trigger LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  movement gateway_adjustment_items;
  expected_type text;
  first_account text;
  second_account text;
  movement_amount bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
  IF TG_TABLE_NAME='gateway_adjustment_items' THEN
    IF EXISTS(SELECT FROM gateway_recovery_items WHERE tenant=NEW.tenant AND provider_id=NEW.provider_id) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Provider adjustment already recorded as a recovery'; END IF;
    IF NOT EXISTS(SELECT FROM gateway_offset_batches WHERE tenant=NEW.tenant AND id=NEW.batch_id AND booked_on=NEW.booked_on) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Adjustment must belong to its verified settlement';
    END IF;
    expected_type:='gateway_adjustment';
    first_account:='Gateway clearing';
    second_account:='Gateway adjustment suspense';
    movement_amount:=NEW.amount;
  ELSE
    SELECT * INTO STRICT movement FROM gateway_adjustment_items WHERE tenant=NEW.tenant AND provider_id=NEW.provider_id;
    IF NEW.booked_on<movement.booked_on OR NOT EXISTS(SELECT FROM accounts a WHERE a.tenant=NEW.tenant AND a.name=NEW.account
      AND (a.account_type IN ('revenue','expense') OR NOT a.is_system)
      AND a.name NOT IN ('Bank','Gateway clearing','Gateway adjustment suspense','Receivables','Unapplied receipts')) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid adjustment review account or date';
    END IF;
    expected_type:='gateway_adjustment_review';
    first_account:='Gateway adjustment suspense';
    second_account:=NEW.account;
    movement_amount:=movement.amount;
  END IF;
  IF NOT EXISTS(SELECT FROM journals WHERE tenant=NEW.tenant AND id=NEW.journal_id AND booked_on=NEW.booked_on
    AND event_type=expected_type AND writer_xid=pg_current_xact_id())
  OR (SELECT count(*) FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)<>2
  OR NOT EXISTS(SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id AND account=first_account AND postings.amount=movement_amount)
  OR NOT EXISTS(SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id AND account=second_account AND postings.amount=-movement_amount)
  THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Adjustment journal does not match the reviewed movement'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION check_gateway_adjustment_journal() FROM PUBLIC;
CREATE TRIGGER validate_gateway_adjustment BEFORE INSERT ON gateway_adjustment_items FOR EACH ROW EXECUTE FUNCTION check_gateway_adjustment_journal();
CREATE TRIGGER validate_gateway_adjustment_review BEFORE INSERT ON gateway_adjustment_reviews FOR EACH ROW EXECUTE FUNCTION check_gateway_adjustment_journal();

-- Suspense postings must have a corresponding immutable movement or review
-- before the same transaction commits. Generic journal posting cannot bypass review.
CREATE FUNCTION guard_gateway_suspense_posting() RETURNS trigger LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM gateway_adjustment_items WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 AND NOT EXISTS(SELECT FROM gateway_adjustment_reviews WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Gateway suspense requires a verified adjustment or review'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION guard_gateway_suspense_posting() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER guard_gateway_suspense_posting AFTER INSERT ON postings
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.account='Gateway adjustment suspense')
 EXECUTE FUNCTION guard_gateway_suspense_posting();

CREATE FUNCTION guard_recovery_adjustment_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant,734));
  IF EXISTS(SELECT FROM gateway_adjustment_items WHERE tenant=NEW.tenant AND provider_id=NEW.provider_id)
  THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Provider recovery already recorded as an adjustment'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_recovery_adjustment_identity BEFORE INSERT ON gateway_recovery_items FOR EACH ROW EXECUTE FUNCTION guard_recovery_adjustment_identity();
