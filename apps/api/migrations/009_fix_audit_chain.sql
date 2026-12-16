ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS chain_index bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION chain_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev text;
  v_idx bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.tenant));
  SELECT entry_hash, chain_index INTO v_prev, v_idx
  FROM audit_events
  WHERE tenant = NEW.tenant
  ORDER BY chain_index DESC, seq DESC
  LIMIT 1;

  NEW.chain_index := COALESCE(v_idx, 0) + 1;
  NEW.prev_hash := COALESCE(NULLIF(v_prev, ''), 'GENESIS');
  NEW.entry_hash := encode(
    sha256(
      (NEW.prev_hash || '|' || NEW.tenant || '|' || NEW.actor || '|' || NEW.action || '|' || NEW.entity_type || '|' || NEW.entity_id || '|' || NEW.detail::text)::bytea
    ),
    'hex'
  );
  RETURN NEW;
END $$;
