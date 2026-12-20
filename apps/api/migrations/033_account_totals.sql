-- Legs remain bounded bigint paise. A lifetime total can exceed any one leg.
-- A bigint count of bigint postings fits in 38 decimal digits.
ALTER TABLE account_balances
  ALTER COLUMN debit_total_paise TYPE numeric(38,0),
  ALTER COLUMN credit_total_paise TYPE numeric(38,0),
  ALTER COLUMN net_balance_paise TYPE numeric(38,0);
