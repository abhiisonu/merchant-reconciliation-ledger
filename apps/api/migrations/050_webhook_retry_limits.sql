ALTER TABLE razorpay_events DROP CONSTRAINT razorpay_events_status_check;
ALTER TABLE razorpay_events DROP CONSTRAINT razorpay_inbox_payload;
ALTER TABLE razorpay_events ADD CONSTRAINT razorpay_events_status_check CHECK(status IN ('pending','completed','dead_letter'));
ALTER TABLE razorpay_events ADD CONSTRAINT razorpay_inbox_payload CHECK((status IN ('pending','dead_letter'))=(payload IS NOT NULL));
ALTER TABLE razorpay_events ADD COLUMN last_error text CHECK(length(last_error)<=100);
GRANT UPDATE(last_error) ON razorpay_events TO rupeetrace_workspace;
