-- Older workers stored the interactive image or each PDF page alongside text.
-- Preserve the order and geometry of the recognized words in retained archives.
UPDATE background_jobs AS j
SET result = CASE WHEN jsonb_typeof(result->'pages') = 'array' THEN
      jsonb_set(result - 'preview', '{pages}', COALESCE((
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(page) = 'object'
                              THEN page - 'preview' ELSE page END ORDER BY ord)
        FROM jsonb_array_elements(j.result->'pages') WITH ORDINALITY AS p(page, ord)
      ), '[]'::jsonb))
    ELSE result - 'preview' END
WHERE job_type = 'document.ocr' AND jsonb_typeof(result) = 'object'
  AND (result ? 'preview' OR result @? '$.pages[*].preview');

-- Legacy parser errors could include fragments of the OCR response.
UPDATE background_jobs
SET last_error = 'Document recognition failed'
WHERE job_type = 'document.ocr' AND last_error IS NOT NULL
  AND last_error NOT IN ('Document removed', 'Document recognition failed');
