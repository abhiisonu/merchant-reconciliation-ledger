-- Keep the latest issuance per account. The code itself is never stored.
CREATE TABLE account_recovery_codes (
  login text PRIMARY KEY REFERENCES members (login) ON DELETE CASCADE,
  token_hash text NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  issued_by text,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  redeemed_at timestamptz
);

-- The issuer and target share a tenant. Administrator targets require owner access.
CREATE FUNCTION issue_member_recovery(p_actor text, p_login text, p_hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE issued timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
  IF NOT EXISTS (
    SELECT 1 FROM public.members AS target JOIN public.members AS actor USING (tenant)
    WHERE target.login = p_login AND target.role IN ('analyst', 'auditor')
      AND actor.login = p_actor AND actor.role = 'admin'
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

CREATE FUNCTION issue_owner_recovery(p_tenant text, p_login text, p_hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE issued timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
  IF NOT EXISTS (
    SELECT 1 FROM public.members WHERE login = p_login AND tenant = p_tenant AND role = 'admin'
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

CREATE FUNCTION member_recovery_available(p_login text, p_hash text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_recovery_codes
    WHERE login = p_login AND token_hash = p_hash
      AND redeemed_at IS NULL AND expires_at > clock_timestamp()
  );
$$;

CREATE FUNCTION redeem_member_recovery(p_login text, p_hash text, p_salt text, p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
BEGIN
  -- Login takes the same lock before checking credentials and inserting a session.
  PERFORM pg_advisory_xact_lock(9281734, hashtext(p_login));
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

REVOKE ALL ON FUNCTION issue_member_recovery(text, text, text),
  issue_owner_recovery(text, text, text), member_recovery_available(text, text),
  redeem_member_recovery(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION issue_member_recovery(text, text, text),
  member_recovery_available(text, text),
  redeem_member_recovery(text, text, text, text) TO merchant_api;
