ALTER TABLE payments ADD COLUMN returned_paise bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT payments_return_capacity CHECK (returned_paise >= 0 AND allocated_paise + returned_paise <= amount_paise);

CREATE TABLE payment_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  payment_id uuid NOT NULL,
  journal_id bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('refund','chargeback','reversal')),
  reference text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  fee_paise bigint NOT NULL CHECK (fee_paise >= 0 AND (kind <> 'refund' OR fee_paise = 0)),
  booked_on date NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 300),
  reverses uuid,
  actor text NOT NULL DEFAULT current_setting('app.actor'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'reversal') = (reverses IS NOT NULL)),
  UNIQUE (tenant,id),
  UNIQUE (tenant,reference),
  UNIQUE (tenant,journal_id),
  UNIQUE (tenant,reverses),
  FOREIGN KEY (tenant,payment_id) REFERENCES payments(tenant,id),
  FOREIGN KEY (tenant,journal_id) REFERENCES journals(tenant,id),
  FOREIGN KEY (tenant,reverses) REFERENCES payment_returns(tenant,id)
);
CREATE INDEX payment_returns_by_payment ON payment_returns (tenant,payment_id,created_at DESC);
ALTER TABLE payment_returns ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON payment_returns TO rupeetrace_workspace
  USING (tenant = current_setting('app.tenant')) WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON payment_returns TO rupeetrace_workspace;
CREATE TRIGGER immutable_payment_returns BEFORE UPDATE OR DELETE OR TRUNCATE ON payment_returns
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();

CREATE FUNCTION apply_payment_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  delta bigint := NEW.amount_paise;
  original payment_returns;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT * INTO STRICT original FROM payment_returns WHERE tenant=NEW.tenant AND id=NEW.reverses;
    IF original.kind = 'reversal' OR original.payment_id <> NEW.payment_id
       OR original.amount_paise <> NEW.amount_paise OR original.fee_paise <> NEW.fee_paise
       OR original.booked_on > NEW.booked_on THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Reversal must compensate its original event';
    END IF;
    delta := -delta;
  END IF;
  UPDATE payments p SET returned_paise=returned_paise+delta
  WHERE p.tenant=NEW.tenant AND p.id=NEW.payment_id AND p.status<>'reversed'
    AND p.returned_paise+delta >= 0
    AND p.returned_paise+p.allocated_paise+delta <= p.amount_paise
    AND EXISTS (SELECT FROM settlements s WHERE s.tenant=p.tenant
      AND s.payment_external_id=p.external_id AND s.status='settled' AND s.business_date <= NEW.booked_on);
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
       AND account='Bank' AND amount=-(NEW.amount_paise+NEW.fee_paise)*sign(delta))
  OR (NEW.fee_paise>0 AND NOT EXISTS (SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id
       AND account='Processing fees' AND amount=NEW.fee_paise*sign(delta))) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Return must correspond to its own balanced journal';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER post_payment_return BEFORE INSERT ON payment_returns FOR EACH ROW EXECUTE FUNCTION apply_payment_return();
