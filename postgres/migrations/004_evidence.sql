SET LOCAL ROLE fd_data_owner;
-- An unsafe projection must not masquerade as the last successful estimate.
ALTER TABLE business.period ALTER COLUMN projected_units DROP NOT NULL;
-- One normalized delivery array per accepted file. Array position is not event identity.
CREATE TABLE business.batch (
  workspace_id uuid NOT NULL, account_id text NOT NULL, starts date NOT NULL,
  revision bigint NOT NULL, actor text NOT NULL, request_id uuid NOT NULL,
  reference text NOT NULL, ingested timestamptz NOT NULL DEFAULT clock_timestamp(),
  mode text NOT NULL CHECK (mode IN ('baseline','append')),
  deliveries jsonb NOT NULL CHECK (jsonb_array_length(deliveries) BETWEEN 1 AND 10000),
  evaluation jsonb NOT NULL,
  PRIMARY KEY (workspace_id,account_id,starts,revision),
  UNIQUE (workspace_id,account_id,starts,actor,request_id),
  FOREIGN KEY (workspace_id,account_id,starts) REFERENCES business.period,
  FOREIGN KEY (workspace_id,account_id,reference) REFERENCES business.offer
);
CREATE TABLE business.follow_up (
  workspace_id uuid NOT NULL, account_id text NOT NULL, reference text NOT NULL,
  version integer NOT NULL, starts date NOT NULL, revision bigint NOT NULL, reasons jsonb NOT NULL,
  PRIMARY KEY (workspace_id,account_id,reference,version),
  FOREIGN KEY (workspace_id,account_id,reference,version) REFERENCES business.decision,
  FOREIGN KEY (workspace_id,account_id,starts,revision) REFERENCES business.batch
);
ALTER TABLE business.batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.batch FORCE ROW LEVEL SECURITY;
ALTER TABLE business.follow_up ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.follow_up FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON business.batch, business.follow_up TO fd_domain;
CREATE POLICY read_batches ON business.batch FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id,account_id,ARRAY['seller','reviewer']));
CREATE POLICY add_batch ON business.batch FOR INSERT TO fd_domain WITH CHECK (
  actor=current_setting('fd.actor',true) AND business.allowed(workspace_id,account_id,ARRAY['seller'])
  AND EXISTS (SELECT FROM business.period p WHERE p.workspace_id=batch.workspace_id
    AND p.account_id=batch.account_id AND p.starts=batch.starts AND p.revision=batch.revision));
CREATE POLICY read_follow ON business.follow_up FOR SELECT TO fd_domain
  USING (business.allowed(workspace_id,account_id,ARRAY['seller','reviewer']));
CREATE POLICY add_follow ON business.follow_up FOR INSERT TO fd_domain
  WITH CHECK (business.allowed(workspace_id,account_id,ARRAY['seller']));

-- Approval takes a shared period lock. The exclusive lock also serializes
-- imports arriving through different offers for this same period.
CREATE FUNCTION business.lock_import(w uuid,a text,s date,ref text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT business.allowed(w,a,ARRAY['seller']) THEN RETURN false; END IF;
  PERFORM 1 FROM business.account WHERE workspace_id=w AND account_id=a FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM business.period WHERE workspace_id=w AND account_id=a AND starts=s FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM business.offer WHERE workspace_id=w AND account_id=a AND starts=s ORDER BY reference FOR UPDATE;
  RETURN EXISTS (SELECT FROM business.offer WHERE workspace_id=w AND account_id=a AND starts=s AND reference=ref);
END $$;
REVOKE ALL ON FUNCTION business.lock_import FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.lock_import TO fd_domain;
-- No runtime write may rewind a revision and insert a backdated batch.
CREATE FUNCTION business.advance(w uuid,a text,s date,units bigint) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE business.period SET revision=revision+1,projected_units=units
  WHERE workspace_id=w AND account_id=a AND starts=s AND business.allowed(w,a,ARRAY['seller']) RETURNING revision
$$;
REVOKE ALL ON FUNCTION business.advance FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.advance TO fd_domain;
