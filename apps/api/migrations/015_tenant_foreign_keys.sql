-- A visible child must refer to a parent owned by the same merchant.
-- Replace the ID-only references in 006/007. Validation is intentional:
-- an existing mismatched link must halt the migration for investigation.
ALTER TABLE invoices ADD UNIQUE (tenant, id);
ALTER TABLE payments ADD UNIQUE (tenant, id);
ALTER TABLE import_batches ADD UNIQUE (tenant, id);
ALTER TABLE reconciliation_runs ADD UNIQUE (tenant, id);

ALTER TABLE invoices
  DROP CONSTRAINT invoices_journal_id_fkey,
  ADD CONSTRAINT invoices_tenant_journal_fk
    FOREIGN KEY (tenant, journal_id) REFERENCES journals (tenant, id);
ALTER TABLE payments
  DROP CONSTRAINT payments_journal_id_fkey,
  ADD CONSTRAINT payments_tenant_journal_fk
    FOREIGN KEY (tenant, journal_id) REFERENCES journals (tenant, id);
ALTER TABLE allocations
  DROP CONSTRAINT allocations_journal_id_fkey,
  DROP CONSTRAINT allocations_payment_id_fkey,
  DROP CONSTRAINT allocations_invoice_id_fkey,
  ADD CONSTRAINT allocations_tenant_journal_fk
    FOREIGN KEY (tenant, journal_id) REFERENCES journals (tenant, id),
  ADD CONSTRAINT allocations_tenant_payment_fk
    FOREIGN KEY (tenant, payment_id) REFERENCES payments (tenant, id),
  ADD CONSTRAINT allocations_tenant_invoice_fk
    FOREIGN KEY (tenant, invoice_id) REFERENCES invoices (tenant, id);
ALTER TABLE settlements
  DROP CONSTRAINT settlements_journal_id_fkey,
  ADD CONSTRAINT settlements_tenant_journal_fk
    FOREIGN KEY (tenant, journal_id) REFERENCES journals (tenant, id),
  ADD CONSTRAINT settlements_tenant_payment_fk
    FOREIGN KEY (tenant, payment_external_id) REFERENCES payments (tenant, external_id);

ALTER TABLE import_errors
  DROP CONSTRAINT import_errors_batch_id_fkey,
  ADD CONSTRAINT import_errors_tenant_batch_fk
    FOREIGN KEY (tenant, batch_id) REFERENCES import_batches (tenant, id);
ALTER TABLE match_proposals
  DROP CONSTRAINT match_proposals_run_id_fkey,
  ADD CONSTRAINT match_proposals_tenant_run_fk
    FOREIGN KEY (tenant, run_id) REFERENCES reconciliation_runs (tenant, id);
ALTER TABLE reconciliation_exceptions
  DROP CONSTRAINT reconciliation_exceptions_run_id_fkey,
  ADD CONSTRAINT reconciliation_exceptions_tenant_run_fk
    FOREIGN KEY (tenant, run_id) REFERENCES reconciliation_runs (tenant, id);
