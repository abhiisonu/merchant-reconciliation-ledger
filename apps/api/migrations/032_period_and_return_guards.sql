-- Invitations predating the revocation trigger may have lost their issuer.
DELETE FROM public.workspace_invitations i
WHERE i.redeemed_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM public.members m WHERE m.login = i.created_by AND m.tenant = i.tenant
    AND m.role = 'admin' AND m.disabled_at IS NULL
);

-- Serialize period changes with all journal inserts, including post_journal.
-- A period can be open by default with no row to lock. Recheck under the
-- shared lock before inserting the journal.
CREATE FUNCTION guard_journal_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  period_key text;
BEGIN
  -- A transaction-wide snapshot could miss a close committed during the wait.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Period changes and journal posting require READ COMMITTED';
  END IF;
  IF TG_TABLE_NAME = 'accounting_periods' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant || ':' || NEW.period, 736));
  ELSE
    period_key := to_char(NEW.booked_on, 'YYYY-MM');
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.tenant || ':' || period_key, 736));
    IF EXISTS (SELECT 1 FROM accounting_periods WHERE tenant = NEW.tenant
               AND period = period_key AND status = 'closed') THEN
      RAISE EXCEPTION 'Accounting period % is closed', period_key;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER lock_period_change BEFORE INSERT OR UPDATE ON accounting_periods
  FOR EACH ROW EXECUTE FUNCTION guard_journal_period();
CREATE TRIGGER lock_journal_period BEFORE INSERT ON journals
  FOR EACH ROW EXECUTE FUNCTION guard_journal_period();

-- Individual legs remain bounded bigint. Partial sums can exceed that bound
-- before compensating legs are processed in canonical account order.
CREATE OR REPLACE FUNCTION post_journal(
  p_source text,
  p_booked_on date,
  p_event_type text,
  p_legs jsonb
) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_journal_id bigint;
  v_leg jsonb;
  v_account text;
  v_amount bigint;
  v_sum numeric(38,0) := 0;
  v_count integer := 0;
  v_distinct integer := 0;
BEGIN
  PERFORM ensure_default_accounts();

  IF jsonb_typeof(p_legs) <> 'array' OR jsonb_array_length(p_legs) < 2 THEN
    RAISE EXCEPTION 'Journal must have at least 2 legs';
  END IF;

  SELECT count(DISTINCT (elem ->> 'account')) INTO v_distinct
  FROM jsonb_array_elements(p_legs) AS elem;
  IF v_distinct <> jsonb_array_length(p_legs) THEN
    RAISE EXCEPTION 'Duplicate account leg in journal; combine amounts per account';
  END IF;

  INSERT INTO journals (source, booked_on, event_type)
  VALUES (p_source, p_booked_on, COALESCE(NULLIF(p_event_type, ''), 'reconciliation'))
  RETURNING id INTO v_journal_id;

  FOR v_leg IN
    SELECT elem
    FROM jsonb_array_elements(p_legs) AS elem
    ORDER BY elem ->> 'account' ASC
  LOOP
    v_account := v_leg ->> 'account';
    v_amount := (v_leg ->> 'amount')::bigint;
    IF v_account IS NULL OR v_amount = 0 THEN
      RAISE EXCEPTION 'Each journal leg requires a valid account and nonzero amount';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounts WHERE tenant = current_setting('app.tenant') AND name = v_account) THEN
      RAISE EXCEPTION 'Unknown account in chart of accounts: %', v_account;
    END IF;
    INSERT INTO postings (journal_id, account, amount)
    VALUES (v_journal_id, v_account, v_amount);
    v_sum := v_sum + v_amount;
    v_count := v_count + 1;
  END LOOP;

  IF v_count < 2 OR v_sum <> 0 THEN
    RAISE EXCEPTION 'Journal must balance (count=%, sum=%)', v_count, v_sum;
  END IF;

  RETURN v_journal_id;
END $$;

-- Keep both sides of journal comparisons exact. PostgreSQL resolves sign(bigint)
-- to double precision, which can collapse adjacent paise above 2^53.
CREATE OR REPLACE FUNCTION apply_payment_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  delta bigint := NEW.amount_paise;
  original payment_returns;
  direction bigint := 1;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT * INTO STRICT original FROM payment_returns WHERE tenant=NEW.tenant AND id=NEW.reverses;
    IF original.kind = 'reversal' OR original.payment_id <> NEW.payment_id
       OR original.amount_paise <> NEW.amount_paise OR original.fee_paise <> NEW.fee_paise
       OR original.booked_on > NEW.booked_on THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Reversal must compensate its original event';
    END IF;
    delta := -delta;
    direction := -1;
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
       AND account='Bank' AND amount=-(NEW.amount_paise+NEW.fee_paise)*direction)
  OR (NEW.fee_paise>0 AND NOT EXISTS (SELECT FROM postings WHERE tenant=NEW.tenant AND journal_id=NEW.journal_id
       AND account='Processing fees' AND amount=NEW.fee_paise*direction)) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Return must correspond to its own balanced journal';
  END IF;
  RETURN NEW;
END $$;
