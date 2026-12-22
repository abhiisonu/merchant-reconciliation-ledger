CREATE TABLE razorpay_links (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0 AND amount <= 1000000000),
  description text NOT NULL,
  provider_id text UNIQUE,
  url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','created','paid','cancelled','expired')),
  payment_id text UNIQUE,
  payment_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,id)
);
CREATE TABLE razorpay_refunds (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id uuid NOT NULL,
  link_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  provider_id text UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,id),
  FOREIGN KEY (tenant,link_id) REFERENCES razorpay_links(tenant,id)
);
CREATE TABLE razorpay_events (
  tenant text NOT NULL DEFAULT current_setting('app.tenant'),
  id text NOT NULL,
  digest text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,id)
);
ALTER TABLE razorpay_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE razorpay_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE razorpay_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON razorpay_links TO rupeetrace_workspace USING (tenant=current_setting('app.tenant',true)) WITH CHECK (tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON razorpay_refunds TO rupeetrace_workspace USING (tenant=current_setting('app.tenant',true)) WITH CHECK (tenant=current_setting('app.tenant',true));
CREATE POLICY tenant_scope ON razorpay_events TO rupeetrace_workspace USING (tenant=current_setting('app.tenant',true)) WITH CHECK (tenant=current_setting('app.tenant',true));
GRANT SELECT, INSERT ON razorpay_links, razorpay_refunds, razorpay_events TO rupeetrace_workspace;
GRANT UPDATE (provider_id,url,status,payment_id,payment_reference) ON razorpay_links TO rupeetrace_workspace;
GRANT UPDATE (provider_id,status) ON razorpay_refunds TO rupeetrace_workspace;
CREATE INDEX razorpay_refunds_link_idx ON razorpay_refunds(tenant,link_id);
