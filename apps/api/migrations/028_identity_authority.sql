-- Recovery authority ends when the principal's privileges or credentials change.
-- Lock member rows at issuance so a concurrent status change cannot miss a new code.
REVOKE UPDATE ON public.members FROM merchant_api;
GRANT UPDATE(salt, digest) ON public.members TO merchant_api;

CREATE FUNCTION public.revoke_pending_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.account_recovery_codes
   WHERE redeemed_at IS NULL AND (login = OLD.login OR issued_by = OLD.login);
  IF OLD.role IS DISTINCT FROM NEW.role OR OLD.disabled_at IS DISTINCT FROM NEW.disabled_at
     OR OLD.tenant IS DISTINCT FROM NEW.tenant THEN
    DELETE FROM public.workspace_invitations
     WHERE tenant = OLD.tenant AND created_by = OLD.login AND redeemed_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_pending_access() FROM PUBLIC;
CREATE TRIGGER invalidate_pending_access AFTER UPDATE OF role, tenant, disabled_at, digest ON public.members
  FOR EACH ROW EXECUTE FUNCTION public.revoke_pending_access();

-- Outstanding codes issued before this migration have no reliable role history.
DELETE FROM public.account_recovery_codes WHERE redeemed_at IS NULL;

CREATE FUNCTION public.revoke_invitation(p_actor text, p_tenant text, p_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.members WHERE login = p_actor AND tenant = p_tenant
      AND role = 'admin' AND disabled_at IS NULL FOR SHARE
  ) THEN RETURN false; END IF;
  DELETE FROM public.workspace_invitations
   WHERE tenant = p_tenant AND left(token_hash, 12) = p_id AND redeemed_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_invitation(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_invitation(text, text, text) TO merchant_api;

CREATE OR REPLACE FUNCTION issue_member_recovery(p_actor text, p_login text, p_hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE issued timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
  IF NOT EXISTS (
    SELECT 1 FROM public.members AS target JOIN public.members AS actor USING (tenant)
    WHERE target.login = p_login AND target.role IN ('analyst', 'auditor')
      AND actor.login = p_actor AND actor.role = 'admin'
      AND actor.disabled_at IS NULL AND target.disabled_at IS NULL
    FOR SHARE OF actor, target
  ) THEN
    RETURN NULL;
  END IF;
  issued := clock_timestamp();
  INSERT INTO public.account_recovery_codes (login, token_hash, issued_by, issued_at, expires_at)
  VALUES (p_login, p_hash, p_actor, issued, issued + interval '30 minutes')
  ON CONFLICT (login) DO UPDATE SET
    token_hash = EXCLUDED.token_hash, issued_by = EXCLUDED.issued_by,
    issued_at = EXCLUDED.issued_at, expires_at = EXCLUDED.expires_at, redeemed_at = NULL;
  RETURN issued + interval '30 minutes';
END;
$$;

CREATE OR REPLACE FUNCTION issue_owner_recovery(p_tenant text, p_login text, p_hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE issued timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
  IF NOT EXISTS (
    SELECT 1 FROM public.members WHERE login = p_login AND tenant = p_tenant AND role = 'admin' AND disabled_at IS NULL FOR SHARE
  ) THEN
    RETURN NULL;
  END IF;
  issued := clock_timestamp();
  INSERT INTO public.account_recovery_codes (login, token_hash, issued_by, issued_at, expires_at)
  VALUES (p_login, p_hash, NULL, issued, issued + interval '30 minutes')
  ON CONFLICT (login) DO UPDATE SET
    token_hash = EXCLUDED.token_hash, issued_by = NULL,
    issued_at = EXCLUDED.issued_at, expires_at = EXCLUDED.expires_at, redeemed_at = NULL;
  RETURN issued + interval '30 minutes';
END;
$$;

CREATE OR REPLACE FUNCTION redeem_member_recovery(p_login text, p_hash text, p_salt text, p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
BEGIN
  -- Login takes the same lock before checking credentials and inserting a session.
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
  -- Take row locks in the same order as the invalidation trigger.
  PERFORM 1 FROM public.members WHERE login = p_login AND disabled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.account_recovery_codes SET redeemed_at = clock_timestamp()
  WHERE login = p_login AND token_hash = p_hash
    AND redeemed_at IS NULL AND expires_at > clock_timestamp();
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.members SET salt = p_salt, digest = p_digest WHERE login = p_login;
  DELETE FROM public.sessions WHERE login = p_login;
  DELETE FROM public.auth_lockouts WHERE login = p_login;
  RETURN true;
END;
$$;
