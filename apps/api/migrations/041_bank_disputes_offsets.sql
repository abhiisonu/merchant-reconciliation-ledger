CREATE TABLE bank_sync_transactions (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id text NOT NULL,
  reference text,
  booked_on date NOT NULL,
  credit bigint NOT NULL CHECK (credit>=0),
  debit bigint NOT NULL CHECK (debit>=0),
  CHECK ((credit>0 AND debit=0) OR (debit>0 AND credit=0)),
  PRIMARY KEY(tenant,id)
);
CREATE TABLE razorpay_disputes (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id text NOT NULL,
  payment_id text NOT NULL,
  amount bigint NOT NULL CHECK(amount>0),
  status text NOT NULL,
  phase text NOT NULL,
  respond_by bigint,
  deducted bigint NOT NULL DEFAULT 0 CHECK(deducted>=0 AND deducted<=amount),
  fee bigint NOT NULL DEFAULT 0 CHECK(fee>=0),
  reason text NOT NULL,
  balance_sufficient boolean,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant,id)
);
CREATE TABLE gateway_offset_batches (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  utr text NOT NULL,
  bank_external_id text NOT NULL,
  booked_on date NOT NULL,
  journal_id bigint NOT NULL,
  debit bigint NOT NULL CHECK(debit>0),
  report_sha256 text NOT NULL CHECK(report_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(tenant,id),
  UNIQUE(tenant,utr), UNIQUE(tenant,bank_external_id), UNIQUE(tenant,journal_id),
  FOREIGN KEY(tenant,journal_id) REFERENCES journals(tenant,id)
);
ALTER TABLE payment_returns ADD COLUMN funding_account text NOT NULL DEFAULT 'Bank',
 ADD COLUMN offset_batch_id uuid,
 ADD CONSTRAINT offset_funding CHECK ((funding_account='Bank' AND offset_batch_id IS NULL) OR
   (funding_account='Gateway clearing' AND offset_batch_id IS NOT NULL AND kind<>'reversal')),
 ADD FOREIGN KEY(tenant,offset_batch_id) REFERENCES gateway_offset_batches(tenant,id);
ALTER TABLE bank_sync_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE razorpay_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_offset_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON bank_sync_transactions TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON razorpay_disputes TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON gateway_offset_batches TO rupeetrace_workspace USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT ON bank_sync_transactions,gateway_offset_batches,razorpay_disputes TO rupeetrace_workspace;
GRANT UPDATE(status,phase,respond_by,deducted,fee,reason,balance_sufficient,updated_at) ON razorpay_disputes TO rupeetrace_workspace;
CREATE INDEX payment_returns_offset_idx ON payment_returns(tenant,offset_batch_id) WHERE offset_batch_id IS NOT NULL;
CREATE TRIGGER immutable_offset_batches BEFORE UPDATE OR DELETE OR TRUNCATE ON gateway_offset_batches FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE FUNCTION guard_offset_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status<>NEW.status AND EXISTS(SELECT FROM gateway_offset_batches b WHERE b.tenant=OLD.tenant AND b.journal_id=OLD.journal_id) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Offset settlement requires a separately verified correcting statement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_offset_settlement BEFORE UPDATE OF status ON settlements FOR EACH ROW EXECUTE FUNCTION guard_offset_settlement();
CREATE OR REPLACE FUNCTION apply_payment_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  delta bigint := NEW.amount_paise;
  original payment_returns;
  direction bigint := 1;
BEGIN
  IF NEW.offset_batch_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM gateway_offset_batches WHERE tenant=NEW.tenant AND id=NEW.offset_batch_id AND booked_on=NEW.booked_on
  ) THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Invalid offset batch'; END IF;
  IF NEW.kind = 'reversal' THEN
    SELECT * INTO STRICT original FROM payment_returns WHERE tenant=NEW.tenant AND id=NEW.reverses;
    IF original.kind = 'reversal' OR original.payment_id <> NEW.payment_id
       OR original.amount_paise <> NEW.amount_paise OR original.fee_paise <> NEW.fee_paise
       OR original.booked_on > NEW.booked_on OR original.funding_account <> NEW.funding_account OR original.offset_batch_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Reversal must compensate its original event';
    END IF;
    delta := -delta;
    direction := -1;
  END IF;
  UPDATE payments p SET returned_paise=returned_paise+delta
  WHERE p.tenant=NEW.tenant AND p.id=NEW.payment_id AND p.status<>'reversed'
    AND p.returned_paise+delta >= 0
    AND p.returned_paise+p.allocated_paise+delta <= p.amount_paise
    AND (NEW.funding_account='Gateway clearing' AND p.journal_id IS NOT NULL AND p.business_date<=NEW.booked_on OR EXISTS (SELECT FROM settlements s WHERE s.tenant=p.tenant
      AND s.payment_external_id=p.external_id AND s.status='settled' AND s.business_date <= NEW.booked_on));
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Return exceeds unapplied settled payment balance or precedes settlement';
  END IF;
  IF NOT EXISTS (
    SELECT FROM journals WHERE tenant=NEW.tenant AND id=NEW.journal_id AND booked_on=NEW.booked_on
      AND event_type='payment_'||NEW.kind AND writer_xid=pg_current_xact_id()
  ) OR (SELECT count(*) FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id)
       <> (CASE WHEN NEW.fee_paise=0 THEN 2 ELSE 3 END)
  OR NOT EXISTS (SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id
       AND account='Unapplied receipts' AND amount=delta)
  OR NOT EXISTS (SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id
       AND account=NEW.funding_account AND amount=-(NEW.amount_paise+NEW.fee_paise)*direction)
  OR (NEW.fee_paise>0 AND NOT EXISTS (SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id
       AND account='Processing fees' AND amount=NEW.fee_paise*direction)) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Return must correspond to its own balanced journal';
  END IF;
  RETURN NEW;
END $$;
