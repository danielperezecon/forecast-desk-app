SET LOCAL ROLE fd_data_owner;
CREATE TABLE business.workspace (
  workspace_id uuid PRIMARY KEY,
  label text NOT NULL
);
CREATE TABLE business.account (
  workspace_id uuid NOT NULL REFERENCES business.workspace,
  account_id text NOT NULL CHECK (account_id <> ''),
  PRIMARY KEY (workspace_id, account_id)
);
CREATE TABLE business.period (
  workspace_id uuid NOT NULL,
  account_id text NOT NULL,
  starts date NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  projected_units bigint NOT NULL CHECK (projected_units >= 0),
  PRIMARY KEY (workspace_id, account_id, starts),
  FOREIGN KEY (workspace_id, account_id) REFERENCES business.account
);
CREATE TABLE business.offer (
  workspace_id uuid NOT NULL,
  account_id text NOT NULL,
  starts date NOT NULL,
  reference text NOT NULL,
  fixed_cents bigint NOT NULL CHECK (fixed_cents >= 0),
  PRIMARY KEY (workspace_id, account_id, reference),
  FOREIGN KEY (workspace_id, account_id, starts) REFERENCES business.period
);
GRANT USAGE ON SCHEMA business TO fd_domain, fd_access_owner;
GRANT REFERENCES (workspace_id, account_id) ON business.account TO fd_access_owner;
GRANT SELECT ON business.workspace, business.account, business.period, business.offer TO fd_domain;
GRANT INSERT, UPDATE (workspace_id, fixed_cents) ON business.offer TO fd_domain;

ALTER TABLE business.workspace ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workspace FORCE ROW LEVEL SECURITY;
ALTER TABLE business.account ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.account FORCE ROW LEVEL SECURITY;
ALTER TABLE business.period ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.period FORCE ROW LEVEL SECURITY;
ALTER TABLE business.offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.offer FORCE ROW LEVEL SECURITY;

CREATE FUNCTION business.allowed(w uuid, a text, capabilities text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT nullif(current_setting('fd.actor', true), '') IS NOT NULL
     AND w = nullif(current_setting('fd.workspace', true), '')::uuid
     AND a = nullif(current_setting('fd.account', true), '')
     AND current_setting('fd.access', true) = ANY(capabilities)
$$;
REVOKE ALL ON FUNCTION business.allowed FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.allowed TO fd_domain;
CREATE POLICY workspace_read ON business.workspace FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id, current_setting('fd.account', true), ARRAY['usage','seller','reviewer']));
CREATE POLICY account_read ON business.account FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id, account_id, ARRAY['usage','seller','reviewer']));
CREATE POLICY period_read ON business.period FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id, account_id, ARRAY['usage','seller','reviewer']));
CREATE POLICY offer_read ON business.offer FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id, account_id, ARRAY['seller','reviewer']));
CREATE POLICY offer_create ON business.offer FOR INSERT TO fd_domain
  WITH CHECK (business.allowed(workspace_id, account_id, ARRAY['seller']));
CREATE POLICY offer_change ON business.offer FOR UPDATE TO fd_domain
  USING (business.allowed(workspace_id, account_id, ARRAY['seller']))
  WITH CHECK (business.allowed(workspace_id, account_id, ARRAY['seller']));

SET LOCAL ROLE fd_access_owner;
CREATE TABLE permissions.membership (
  workspace_id uuid NOT NULL,
  account_id text NOT NULL,
  actor text NOT NULL CHECK (actor <> ''),
  capability text NOT NULL CHECK (capability IN ('usage','seller','reviewer')),
  PRIMARY KEY (workspace_id, account_id, actor),
  FOREIGN KEY (workspace_id, account_id) REFERENCES business.account
);
-- Outside business RLS: the caller has no membership table privileges. A shared
-- row lock orders an authorized operation against revocation through commit.
CREATE FUNCTION permissions.resolve(requested uuid, customer text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT capability FROM permissions.membership
   WHERE workspace_id = requested AND account_id = customer
     AND actor = nullif(current_setting('fd.actor', true), '')
   FOR SHARE
$$;
REVOKE ALL ON FUNCTION permissions.resolve FROM PUBLIC;
GRANT USAGE ON SCHEMA permissions TO fd_domain;
GRANT EXECUTE ON FUNCTION permissions.resolve TO fd_domain;

SET LOCAL ROLE fd_identity_owner;
GRANT USAGE ON SCHEMA identity TO fd_identity;
