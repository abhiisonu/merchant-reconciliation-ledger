-- Retain old records for owner-operated backup and restoration; retire workspace access.
REVOKE ALL ON outbox_events, merkle_checkpoints, preserved_documents FROM rupeetrace_workspace;
REVOKE ALL ON outbox_events FROM merchant_worker;
REVOKE UPDATE (status, attempts, delivery_digest, delivered_at) ON outbox_events FROM merchant_worker;
DROP POLICY IF EXISTS worker_outbox ON outbox_events;
UPDATE background_jobs SET status='dead_letter', locked_at=NULL, locked_by=NULL,
    last_error='Retired job type', updated_at=now()
WHERE job_type='document.ocr' AND status IN ('queued', 'running');
