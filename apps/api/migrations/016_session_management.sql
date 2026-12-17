ALTER TABLE sessions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
-- For existing sessions, the configured eight-hour lifetime gives their original issue time.
ALTER TABLE sessions ADD COLUMN issued_at timestamptz;
UPDATE sessions SET issued_at = expires_at - interval '8 hours';
ALTER TABLE sessions ALTER COLUMN issued_at SET DEFAULT now(), ALTER COLUMN issued_at SET NOT NULL;
CREATE INDEX sessions_login_expiry ON sessions (login, expires_at);
