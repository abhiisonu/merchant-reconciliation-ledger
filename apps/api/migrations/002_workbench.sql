CREATE TABLE evidence (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 kind text NOT NULL CHECK(kind IN ('invoice','payment','payout','bank')),
 external_id text NOT NULL, reference text NOT NULL, business_date date NOT NULL,
 amount bigint NOT NULL CHECK(amount > 0), fee bigint NOT NULL CHECK(fee >= 0 AND fee < amount),
 raw_row text NOT NULL, file_hash text NOT NULL, row_number integer NOT NULL,
 UNIQUE(kind,external_id)
);
CREATE TABLE journals (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 source text UNIQUE NOT NULL, booked_on date NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE postings (
 journal_id bigint NOT NULL REFERENCES journals, account text NOT NULL,
 amount bigint NOT NULL CHECK(amount <> 0), PRIMARY KEY(journal_id,account)
);
CREATE FUNCTION check_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jid bigint;
BEGIN
 IF TG_TABLE_NAME='journals' THEN jid=NEW.id; ELSE jid=NEW.journal_id; END IF;
 IF (SELECT count(*)<2 OR sum(amount)<>0 FROM postings WHERE journal_id=jid) THEN
 RAISE EXCEPTION 'Journal must balance'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER balanced_header AFTER INSERT ON journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal();
CREATE CONSTRAINT TRIGGER balanced_legs AFTER INSERT ON postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal();
CREATE TABLE decisions (
 key text PRIMARY KEY, outcome text NOT NULL CHECK(outcome IN ('approved','rejected')),
 detail jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
