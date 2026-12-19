ALTER TABLE journals ADD COLUMN IF NOT EXISTS event_type text NOT NULL DEFAULT 'reconciliation';

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,24}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance text NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, code),
  UNIQUE (tenant, name)
);

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON accounts
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT ON accounts TO rupeetrace_workspace;

CREATE TABLE idempotency_keys (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  idempotency_key text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'completed')),
  response_code integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (tenant, idempotency_key)
);

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON idempotency_keys
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON idempotency_keys TO rupeetrace_workspace;

CREATE FUNCTION ensure_default_accounts() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO accounts (code, name, account_type, normal_balance, is_system)
  VALUES
    ('1100', 'Bank', 'asset', 'debit', true),
    ('1200', 'Receivables', 'asset', 'debit', true),
    ('1300', 'Gateway clearing', 'asset', 'debit', true),
    ('2100', 'Unapplied receipts', 'liability', 'credit', true),
    ('4100', 'Revenue', 'revenue', 'credit', true),
    ('5100', 'Processing fees', 'expense', 'debit', true)
  ON CONFLICT (tenant, name) DO NOTHING;
END $$;

CREATE FUNCTION post_journal(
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
BEGIN
  PERFORM ensure_default_accounts();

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

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  external_id text NOT NULL,
  reference text NOT NULL,
  business_date date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  allocated_paise bigint NOT NULL DEFAULT 0 CHECK (allocated_paise >= 0 AND allocated_paise <= amount_paise),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_paid', 'paid', 'reversed')),
  journal_id bigint REFERENCES journals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, external_id)
);

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON invoices
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON invoices TO rupeetrace_workspace;
CREATE INDEX invoices_tenant_ref_idx ON invoices (tenant, reference, business_date);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  external_id text NOT NULL,
  reference text NOT NULL,
  business_date date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  allocated_paise bigint NOT NULL DEFAULT 0 CHECK (allocated_paise >= 0 AND allocated_paise <= amount_paise),
  status text NOT NULL DEFAULT 'unallocated' CHECK (status IN ('unallocated', 'partially_allocated', 'allocated', 'reversed')),
  journal_id bigint REFERENCES journals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, external_id)
);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON payments
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON payments TO rupeetrace_workspace;
CREATE INDEX payments_tenant_ref_idx ON payments (tenant, reference, business_date);

CREATE TABLE allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  payment_id uuid NOT NULL REFERENCES payments(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  journal_id bigint REFERENCES journals(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE allocations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON allocations
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON allocations TO rupeetrace_workspace;
CREATE INDEX allocations_payment_idx ON allocations (tenant, payment_id);
CREATE INDEX allocations_invoice_idx ON allocations (tenant, invoice_id);

CREATE TABLE settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  payout_external_id text NOT NULL,
  bank_external_id text NOT NULL,
  payment_external_id text NOT NULL,
  business_date date NOT NULL,
  gross_paise bigint NOT NULL CHECK (gross_paise > 0),
  fee_paise bigint NOT NULL CHECK (fee_paise >= 0 AND fee_paise < gross_paise),
  net_paise bigint NOT NULL CHECK (net_paise = gross_paise - fee_paise),
  status text NOT NULL DEFAULT 'settled' CHECK (status IN ('settled', 'reversed')),
  journal_id bigint REFERENCES journals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, payout_external_id)
);

ALTER TABLE settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON settlements
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON settlements TO rupeetrace_workspace;
