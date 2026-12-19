CREATE TABLE accounting_periods (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by text,
  closed_at timestamptz,
  PRIMARY KEY (tenant, period)
);

ALTER TABLE accounting_periods ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON accounting_periods
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON accounting_periods TO rupeetrace_workspace;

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
  v_sum bigint := 0;
  v_count integer := 0;
  v_period text := to_char(p_booked_on, 'YYYY-MM');
  v_period_status text;
BEGIN
  PERFORM ensure_default_accounts();

  SELECT status INTO v_period_status
  FROM accounting_periods
  WHERE tenant = current_setting('app.tenant') AND period = v_period;

  IF v_period_status = 'closed' THEN
    RAISE EXCEPTION 'Accounting period % is closed', v_period;
  END IF;

  IF jsonb_typeof(p_legs) <> 'array' OR jsonb_array_length(p_legs) < 2 THEN
    RAISE EXCEPTION 'Journal must have at least 2 legs';
  END IF;

  INSERT INTO journals (source, booked_on, event_type)
  VALUES (p_source, p_booked_on, COALESCE(NULLIF(p_event_type, ''), 'reconciliation'))
  RETURNING id INTO v_journal_id;

  FOR v_leg IN SELECT * FROM jsonb_array_elements(p_legs)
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

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS seq bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS prev_hash text NOT NULL DEFAULT 'GENESIS';
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS entry_hash text NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION chain_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.tenant));
  SELECT entry_hash INTO v_prev
  FROM audit_events
  WHERE tenant = NEW.tenant
  ORDER BY seq DESC
  LIMIT 1;

  NEW.prev_hash := COALESCE(NULLIF(v_prev, ''), 'GENESIS');
  NEW.entry_hash := encode(
    sha256(
      (NEW.prev_hash || '|' || NEW.tenant || '|' || NEW.actor || '|' || NEW.action || '|' || NEW.entity_type || '|' || NEW.entity_id || '|' || NEW.detail::text)::bytea
    ),
    'hex'
  );
  RETURN NEW;
END $$;

CREATE TRIGGER trg_chain_audit_event
  BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION chain_audit_event();

ALTER TABLE reconciliation_runs ADD COLUMN IF NOT EXISTS summary jsonb NOT NULL DEFAULT '{}'::jsonb;
GRANT UPDATE ON import_batches TO rupeetrace_workspace;
