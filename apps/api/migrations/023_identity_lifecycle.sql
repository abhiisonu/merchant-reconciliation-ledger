ALTER TABLE members
  ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

CREATE TABLE IF NOT EXISTS member_mfa (
  login text PRIMARY KEY REFERENCES members(login) ON DELETE CASCADE,
  secret text NOT NULL CHECK (secret ~ '^[A-Z2-7]{16,64}$'),
  enabled_at timestamptz NOT NULL DEFAULT now(),
  recovery_hashes text[] NOT NULL DEFAULT '{}'
);

CREATE OR REPLACE FUNCTION transfer_workspace_ownership(p_actor text, p_target text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE
  v_tenant text;
BEGIN
  SELECT tenant INTO v_tenant FROM public.members
   WHERE login = p_actor AND role = 'admin' AND disabled_at IS NULL;
  IF v_tenant IS NULL OR p_actor = p_target THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(9281735, hashtext(v_tenant));

  IF NOT EXISTS (
    SELECT 1 FROM public.members
     WHERE login = p_target AND tenant = v_tenant AND disabled_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.members SET role = 'admin' WHERE login = p_target AND tenant = v_tenant;
  UPDATE public.members SET role = 'analyst' WHERE login = p_actor AND tenant = v_tenant;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION close_member_account(p_login text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE
  v_tenant text;
  v_role text;
  v_other_admins integer;
BEGIN
  SELECT tenant, role INTO v_tenant, v_role
    FROM public.members WHERE login = p_login AND disabled_at IS NULL;
  IF v_tenant IS NULL THEN
    RETURN 'missing';
  END IF;

  PERFORM pg_advisory_xact_lock(9281735, hashtext(v_tenant));

  IF v_role = 'admin' THEN
    SELECT count(*) INTO v_other_admins
      FROM public.members
     WHERE tenant = v_tenant AND role = 'admin' AND disabled_at IS NULL AND login <> p_login;
    IF v_other_admins < 1 THEN
      RETURN 'last_admin';
    END IF;
  END IF;

  UPDATE public.members SET disabled_at = now() WHERE login = p_login;
  DELETE FROM public.sessions WHERE login = p_login;
  DELETE FROM public.member_mfa WHERE login = p_login;
  RETURN 'closed';
END;
$$;
