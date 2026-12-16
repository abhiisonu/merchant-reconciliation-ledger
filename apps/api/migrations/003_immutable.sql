CREATE FUNCTION forbid_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'History is append-only'; END $$;
CREATE TRIGGER immutable_journal BEFORE UPDATE OR DELETE OR TRUNCATE ON journals FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_posting BEFORE UPDATE OR DELETE OR TRUNCATE ON postings FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_evidence BEFORE UPDATE OR DELETE OR TRUNCATE ON evidence FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
CREATE TRIGGER immutable_decision BEFORE UPDATE OR DELETE OR TRUNCATE ON decisions FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
ALTER TABLE journals ADD COLUMN writer_xid xid8 NOT NULL DEFAULT pg_current_xact_id();
CREATE FUNCTION check_new_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM journals WHERE id=NEW.journal_id AND writer_xid=pg_current_xact_id()) THEN
 RAISE EXCEPTION 'Journal already finalized'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sealed_journal BEFORE INSERT ON postings FOR EACH ROW EXECUTE FUNCTION check_new_journal();
