-- Remove pre-upgrade OCR results whose source has since been deleted or replaced.
UPDATE background_jobs j
SET status='dead_letter', payload='{}', result=NULL, locked_at=NULL,
    locked_by=NULL, last_error='Document removed', updated_at=now()
WHERE j.job_type='document.ocr'
  AND NOT EXISTS (
    SELECT FROM preserved_documents d
    WHERE d.tenant=j.tenant AND d.digest=j.payload->>'digest' AND d.stored_at<=j.created_at
  );

CREATE INDEX background_jobs_document_digest
  ON background_jobs (tenant, (payload->>'digest')) WHERE job_type='document.ocr';
