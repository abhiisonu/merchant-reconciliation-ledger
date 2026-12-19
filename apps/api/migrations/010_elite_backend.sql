-- Elite LedgerCore Performance & Projection Layer (Migration 010)

-- 1. Incremental O(1)-read Account Balance Projection Table
CREATE TABLE account_balances (
  tenant text NOT NULL,
  account text NOT NULL,
  debit_total_paise bigint NOT NULL DEFAULT 0,
  credit_total_paise bigint NOT NULL DEFAULT 0,
  net_balance_paise bigint NOT NULL DEFAULT 0,
  tx_count bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, account)
);

ALTER TABLE account_balances ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON account_balances
  USING (tenant = current_setting('app.tenant'))
  WITH CHECK (tenant = current_setting('app.tenant'));
GRANT SELECT, INSERT, UPDATE ON account_balances TO rupeetrace_workspace;

-- Backfill existing postings accurately into account_balances
INSERT INTO account_balances (tenant, account, debit_total_paise, credit_total_paise, net_balance_paise, tx_count)
SELECT
  tenant,
  account,
  COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0),
  COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0),
  COALESCE(SUM(amount), 0),
  COUNT(*)
FROM postings
GROUP BY tenant, account
ON CONFLICT (tenant, account) DO UPDATE
SET debit_total_paise = EXCLUDED.debit_total_paise,
    credit_total_paise = EXCLUDED.credit_total_paise,
    net_balance_paise = EXCLUDED.net_balance_paise,
    tx_count = EXCLUDED.tx_count,
    updated_at = now();

-- Synchronous ACID trigger keeping account_balances strictly consistent with postings
CREATE OR REPLACE FUNCTION maintain_account_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_debit bigint := CASE WHEN NEW.amount > 0 THEN NEW.amount ELSE 0 END;
  v_credit bigint := CASE WHEN NEW.amount < 0 THEN -NEW.amount ELSE 0 END;
BEGIN
  INSERT INTO account_balances (
    tenant, account, debit_total_paise, credit_total_paise, net_balance_paise, tx_count, updated_at
  )
  VALUES (
    NEW.tenant, NEW.account, v_debit, v_credit, NEW.amount, 1, now()
  )
  ON CONFLICT (tenant, account) DO UPDATE
  SET debit_total_paise = account_balances.debit_total_paise + EXCLUDED.debit_total_paise,
      credit_total_paise = account_balances.credit_total_paise + EXCLUDED.credit_total_paise,
      net_balance_paise = account_balances.net_balance_paise + EXCLUDED.net_balance_paise,
      tx_count = account_balances.tx_count + 1,
      updated_at = now();
  RETURN NULL;
END $$;

CREATE TRIGGER trg_maintain_account_balance
  AFTER INSERT ON postings
  FOR EACH ROW EXECUTE FUNCTION maintain_account_balance();

-- 2. High-Performance Composite Indexes for Keyset Pagination, Reconciliation & Pruning
CREATE INDEX IF NOT EXISTS postings_tenant_journal_acc_idx
  ON postings (tenant, journal_id DESC, account DESC);

CREATE INDEX IF NOT EXISTS evidence_tenant_kind_ref_idx
  ON evidence (tenant, kind, reference, business_date);

CREATE INDEX IF NOT EXISTS evidence_tenant_amount_idx
  ON evidence (tenant, kind, amount, business_date);

CREATE INDEX IF NOT EXISTS idempotency_expires_idx
  ON idempotency_keys (expires_at);

CREATE INDEX IF NOT EXISTS journals_tenant_booked_idx
  ON journals (tenant, booked_on DESC, id DESC);
