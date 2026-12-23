-- Owner-only installation identity prevents switching a shared guest database
-- into merchant mode, or opening a merchant database as a public sandbox.
CREATE TABLE hosted_profile (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('guest', 'merchant')),
  tenant text,
  provider_mode text CHECK (provider_mode IN ('test','live')),
  CHECK ((mode = 'guest' AND tenant IS NULL AND provider_mode IS NULL) OR
         (mode = 'merchant' AND tenant IS NOT NULL AND tenant ~ '^[A-Za-z0-9_-]{1,50}$' AND provider_mode IS NOT NULL))
);
REVOKE ALL ON hosted_profile FROM PUBLIC;
