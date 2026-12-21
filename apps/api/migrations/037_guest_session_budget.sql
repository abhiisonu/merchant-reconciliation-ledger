-- Only the trusted API increments this session-local public sandbox counter.
ALTER TABLE sessions ADD COLUMN demo_write_count integer NOT NULL DEFAULT 0 CHECK(demo_write_count>=0);
GRANT UPDATE (demo_write_count) ON sessions TO merchant_api;
