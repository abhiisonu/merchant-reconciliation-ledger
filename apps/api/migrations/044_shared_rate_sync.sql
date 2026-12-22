CREATE TABLE shared_rate_buckets (
  key_hash text PRIMARY KEY,
  tokens double precision NOT NULL,
  touched timestamptz NOT NULL,
  allowed boolean NOT NULL
);
CREATE INDEX shared_rate_buckets_touched_idx ON shared_rate_buckets(touched);
CREATE FUNCTION consume_shared_rate(p_key text,p_capacity integer,p_refill double precision)
RETURNS TABLE(allowed boolean,remaining integer,retry_after integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  moment timestamptz:=clock_timestamp();
  result shared_rate_buckets;
BEGIN
 IF p_key !~ '^[a-f0-9]{64}$' OR p_capacity NOT BETWEEN 1 AND 10000 OR p_refill NOT BETWEEN 0.01 AND 10000 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid rate limit inputs';
 END IF;
 INSERT INTO shared_rate_buckets AS b(key_hash,tokens,touched,allowed)
 VALUES(p_key,p_capacity-1,moment,true)
 ON CONFLICT(key_hash) DO UPDATE SET
   allowed=least(p_capacity,b.tokens+greatest(0,extract(epoch FROM moment-b.touched))*p_refill)>=1,
   tokens=greatest(0,least(p_capacity,b.tokens+greatest(0,extract(epoch FROM moment-b.touched))*p_refill)-
     CASE WHEN least(p_capacity,b.tokens+greatest(0,extract(epoch FROM moment-b.touched))*p_refill)>=1 THEN 1 ELSE 0 END),
   touched=greatest(moment,b.touched)
 RETURNING * INTO result;
 RETURN QUERY SELECT result.allowed,floor(result.tokens)::integer,
   CASE WHEN result.allowed THEN 0 ELSE greatest(1,ceil((1-result.tokens)/p_refill)::integer) END;
END $$;
REVOKE ALL ON FUNCTION consume_shared_rate(text,integer,double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_shared_rate(text,integer,double precision) TO merchant_api;
CREATE FUNCTION prune_shared_rate() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 DELETE FROM shared_rate_buckets WHERE touched<clock_timestamp()-interval '2 days';
$$;
REVOKE ALL ON FUNCTION prune_shared_rate() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_shared_rate() TO merchant_worker;

CREATE TABLE gateway_sync_state (
 tenant text NOT NULL DEFAULT current_setting('app.tenant'),
 job text NOT NULL CHECK(job IN ('bank','disputes','payments')),
 next_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 lease_until timestamptz,
 last_success timestamptz,
 failures integer NOT NULL DEFAULT 0 CHECK(failures>=0),
 last_error text,
 bank_cursor date,
 PRIMARY KEY(tenant,job)
);
ALTER TABLE gateway_sync_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON gateway_sync_state TO rupeetrace_workspace
 USING(tenant=current_setting('app.tenant',true)) WITH CHECK(tenant=current_setting('app.tenant',true));
GRANT SELECT,INSERT,UPDATE ON gateway_sync_state TO rupeetrace_workspace;
ALTER TABLE razorpay_links ADD COLUMN last_sync_at timestamptz;
GRANT UPDATE(last_sync_at) ON razorpay_links TO rupeetrace_workspace;
CREATE INDEX razorpay_links_sync_idx ON razorpay_links(tenant,last_sync_at,created_at);
