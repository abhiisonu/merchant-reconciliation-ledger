-- Existing event IDs were recorded only after successful processing.
ALTER TABLE razorpay_events
 ADD COLUMN status text NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','completed')),
 ADD COLUMN payload jsonb,
 ADD COLUMN processed_at timestamptz,
 ADD COLUMN next_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 ADD COLUMN lease_token uuid,
 ADD COLUMN lease_until timestamptz,
 ADD CONSTRAINT razorpay_inbox_payload CHECK((status='pending')=(payload IS NOT NULL)),
 ADD CONSTRAINT razorpay_inbox_lease CHECK((lease_token IS NULL)=(lease_until IS NULL));
ALTER TABLE razorpay_events ALTER COLUMN status SET DEFAULT 'pending';
CREATE INDEX razorpay_inbox_due_idx ON razorpay_events(tenant,next_at,received_at,id) WHERE status='pending';
GRANT UPDATE(status,payload,processed_at,next_at,attempts,lease_token,lease_until) ON razorpay_events TO rupeetrace_workspace;
