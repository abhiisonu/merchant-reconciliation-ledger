-- Reclaim abandoned, unused public guest templates after their sessions expire.
-- Posted financial history and any workspace that performed work remain intact.
CREATE FUNCTION prune_empty_guest_workspaces() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE candidate text; removed integer:=0;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hosted_profile WHERE singleton AND mode='guest') THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(7132402);
  FOR candidate IN
    SELECT m.login FROM members m WHERE m.login ~ '^guest-[a-f0-9]{24}$' AND m.tenant=m.login AND m.role='analyst'
      AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.login=m.login)
      AND EXISTS(SELECT 1 FROM accounts a WHERE a.tenant=m.tenant AND a.created_at<now()-interval '24 hours')
      AND NOT EXISTS(SELECT 1 FROM accounts a WHERE a.tenant=m.tenant AND (NOT a.is_system OR a.created_at>=now()-interval '24 hours'))
      AND NOT EXISTS(SELECT 1 FROM evidence e WHERE e.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM journals j WHERE j.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM import_batches i WHERE i.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM background_jobs j WHERE j.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM audit_events a WHERE a.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM reconciliation_runs r WHERE r.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM accounting_periods p WHERE p.tenant=m.tenant)
      AND NOT EXISTS(SELECT 1 FROM idempotency_keys k WHERE k.tenant=m.tenant)
    ORDER BY m.login LIMIT 20
  LOOP
    DELETE FROM accounts WHERE tenant=candidate;
    DELETE FROM members WHERE login=candidate AND tenant=candidate;
    removed:=removed+1;
  END LOOP;
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION prune_empty_guest_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_empty_guest_workspaces() TO merchant_api;
