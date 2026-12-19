-- Existing installations recorded 004 through 018 with the original role name.
-- Rename by OID to preserve policies, memberships and grants. Never merge roles.
DO $$
BEGIN
  IF to_regrole('rupeetrace_workspace') IS NULL THEN
    IF to_regrole('reconcilex_workspace') IS NULL THEN
      RAISE EXCEPTION 'Missing workspace role; check the migration history';
    END IF;
    ALTER ROLE reconcilex_workspace RENAME TO rupeetrace_workspace;
  ELSIF to_regrole('reconcilex_workspace') IS NOT NULL THEN
    RAISE EXCEPTION 'Conflicting workspace roles; use a dedicated database cluster';
  END IF;
END $$;
