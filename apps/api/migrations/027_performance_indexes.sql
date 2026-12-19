-- Composite indexes for hot reconciliation exception, import error, and rollback queries.
CREATE INDEX IF NOT EXISTS reconciliation_exceptions_status_created_idx
  ON reconciliation_exceptions (tenant, status, created_at DESC);

CREATE INDEX IF NOT EXISTS reconciliation_exceptions_credit_lookup_idx
  ON reconciliation_exceptions (tenant, kind, category, status);

CREATE INDEX IF NOT EXISTS import_errors_batch_idx
  ON import_errors (batch_id, row_number ASC);

CREATE INDEX IF NOT EXISTS evidence_tenant_file_hash_idx
  ON evidence (tenant, file_hash);
