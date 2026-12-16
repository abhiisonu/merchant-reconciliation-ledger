-- Migration 013: Full-Spectrum DB Hardening, Canonical Lock Ordering, Transactional Outbox, Auth Lockouts & Worker Telemetry

-- 1. Upgrade post_journal() to insert legs in deterministic account ORDER BY ASC,
-- eliminating lock-order inversions on account_balances triggers during concurrent postings.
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
  v_distinct integer := 0;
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

-- 2. Serialize Lamport clock increments on the same per-tenant advisory lock as hash chaining
CREATE OR REPLACE FUNCTION assign_audit_lamport_clock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_ts bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.tenant));
  INSERT INTO tenant_clocks (tenant, lamport_ts)
  VALUES (NEW.tenant, 1)
  ON CONFLICT (tenant) DO UPDATE
  SET lamport_ts = tenant_clocks.lamport_ts + 1
  RETURNING lamport_ts INTO v_ts;

  NEW.lamport_ts := v_ts;
  RETURN NEW;
END $$;

-- 3. Transactional Outbox for reliable at-least-once domain event relay
CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  topic text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  trace_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivery_digest text,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'outbox_events' AND policyname = 'tenant_scope'
  ) THEN
    CREATE POLICY tenant_scope ON outbox_events
      USING (tenant = current_setting('app.tenant'))
      WITH CHECK (tenant = current_setting('app.tenant'));
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON outbox_events TO reconcilex_workspace;
CREATE INDEX IF NOT EXISTS outbox_events_pending_idx
  ON outbox_events (next_attempt_at, created_at)
  WHERE status = 'pending';

-- 4. Persisted Merkle Root Checkpoints
CREATE TABLE IF NOT EXISTS merkle_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  leaf_count integer NOT NULL CHECK (leaf_count >= 0),
  merkle_root text NOT NULL,
  max_lamport_ts bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE merkle_checkpoints ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'merkle_checkpoints' AND policyname = 'tenant_scope'
  ) THEN
    CREATE POLICY tenant_scope ON merkle_checkpoints
      USING (tenant = current_setting('app.tenant'))
      WITH CHECK (tenant = current_setting('app.tenant'));
  END IF;
END $$;
GRANT SELECT, INSERT ON merkle_checkpoints TO reconcilex_workspace;
CREATE INDEX IF NOT EXISTS merkle_checkpoints_tenant_idx
  ON merkle_checkpoints (tenant, created_at DESC);

-- 5. Worker Heartbeats & Per-Account Auth Lockouts (system-scoped tables owned by migration user)
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id text PRIMARY KEY,
  concurrency integer NOT NULL,
  processed_total bigint NOT NULL DEFAULT 0,
  failed_total bigint NOT NULL DEFAULT 0,
  outbox_relayed_total bigint NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_lockouts (
  login text PRIMARY KEY,
  failed_attempts integer NOT NULL DEFAULT 0,
  last_failed_at timestamptz,
  locked_until timestamptz
);
