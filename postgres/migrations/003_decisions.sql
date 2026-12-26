SET LOCAL ROLE fd_access_owner;
ALTER TABLE permissions.membership DROP CONSTRAINT membership_capability_check,
  ADD CHECK (capability IN ('usage','seller','reviewer','admin'));

SET LOCAL ROLE fd_data_owner;
ALTER TABLE business.account ADD COLUMN policy_version integer NOT NULL DEFAULT 1 CHECK (policy_version > 0);
-- Unknown historical terms must not become a valid proposal by default.
ALTER TABLE business.offer ADD COLUMN discount_bps integer CHECK (discount_bps BETWEEN 0 AND 2500),
  ADD COLUMN terms_version integer NOT NULL DEFAULT 1 CHECK (terms_version > 0);

-- Only prices exactly representable by the pilot's integer-basis-point terms
-- can be migrated. This grant exists solely inside this migration transaction.
CREATE POLICY backfill ON business.offer TO fd_data_owner USING (true);
UPDATE business.offer SET discount_bps = (20000000 - fixed_cents) / 2000
  WHERE fixed_cents BETWEEN 15000000 AND 20000000 AND fixed_cents % 2000 = 0;
DROP POLICY backfill ON business.offer;

CREATE TABLE business.decision (
  workspace_id uuid NOT NULL, account_id text NOT NULL, reference text NOT NULL,
  version integer NOT NULL CHECK (version > 1),
  command text NOT NULL CHECK (command IN ('submit','approve')),
  actor text NOT NULL, display_name text NOT NULL, submitter text NOT NULL,
  recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL,
  PRIMARY KEY (workspace_id, account_id, reference, version),
  FOREIGN KEY (workspace_id, account_id, reference) REFERENCES business.offer,
  CHECK ((command = 'submit') = (actor = submitter))
);
CREATE UNIQUE INDEX one_approval ON business.decision (workspace_id, account_id, reference) WHERE command='approve';
CREATE TABLE business.receipt (
  workspace_id uuid NOT NULL, account_id text NOT NULL, reference text NOT NULL,
  actor text NOT NULL, command text NOT NULL, request_id uuid NOT NULL,
  payload jsonb NOT NULL, version integer NOT NULL,
  PRIMARY KEY (workspace_id, account_id, reference, actor, command, request_id),
  FOREIGN KEY (workspace_id, account_id, reference, version) REFERENCES business.decision
);
ALTER TABLE business.decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.decision FORCE ROW LEVEL SECURITY;
ALTER TABLE business.receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.receipt FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON business.decision, business.receipt TO fd_domain;
CREATE POLICY history ON business.decision FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id, account_id, ARRAY['seller','reviewer']));
CREATE POLICY record ON business.decision FOR INSERT TO fd_domain WITH CHECK (
  actor = current_setting('fd.actor', true) AND business.allowed(workspace_id, account_id,
    ARRAY[CASE command WHEN 'submit' THEN 'seller' WHEN 'approve' THEN 'reviewer' END]));
CREATE POLICY own_receipt ON business.receipt FOR ALL TO fd_domain USING (
  actor = current_setting('fd.actor', true) AND business.allowed(workspace_id, account_id,
    ARRAY[CASE command WHEN 'submit' THEN 'seller' WHEN 'approve' THEN 'reviewer' END]));

-- Row locking requires UPDATE privilege. Keep it off the runtime login.
CREATE POLICY lock_account ON business.account TO fd_data_owner
  USING (business.allowed(workspace_id, account_id, ARRAY['seller','reviewer']));
CREATE POLICY lock_period ON business.period TO fd_data_owner
  USING (business.allowed(workspace_id, account_id, ARRAY['seller','reviewer']));
CREATE POLICY lock_offer ON business.offer TO fd_data_owner
  USING (business.allowed(workspace_id, account_id, ARRAY['seller','reviewer']));
CREATE FUNCTION business.lock_offer(w uuid, a text, ref text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE period_start date;
BEGIN
  PERFORM 1 FROM business.account WHERE workspace_id=w AND account_id=a FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT starts INTO period_start FROM business.offer WHERE workspace_id=w AND account_id=a AND reference=ref;
  PERFORM 1 FROM business.period WHERE workspace_id=w AND account_id=a AND starts=period_start FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM business.offer WHERE workspace_id=w AND account_id=a AND reference=ref AND starts=period_start FOR UPDATE;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION business.lock_offer FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.lock_offer TO fd_domain;
