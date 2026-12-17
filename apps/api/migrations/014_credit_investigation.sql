CREATE INDEX IF NOT EXISTS settlements_by_credit ON settlements (tenant, bank_external_id);
CREATE INDEX IF NOT EXISTS settlements_by_payment ON settlements (tenant, payment_external_id);
CREATE INDEX IF NOT EXISTS evidence_by_reference ON evidence (tenant, kind, reference);
CREATE INDEX IF NOT EXISTS payout_by_net ON evidence (tenant, (amount-fee), business_date) WHERE kind='payout';
CREATE INDEX IF NOT EXISTS proposal_evidence_gin ON match_proposals USING gin (evidence) WHERE status IN ('pending','rejected');
