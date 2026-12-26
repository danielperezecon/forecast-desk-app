SET LOCAL ROLE fd_identity_owner;
-- auth 1.7.32 PostgreSQL output, scoped to the existing private schema.
create table identity."user" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" boolean not null,
  "image" text,
  "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create table identity."session" (
  "id" text not null primary key,
  "expiresAt" timestamptz not null,
  "token" text not null unique,
  "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamptz not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references identity."user" ("id") on delete cascade);

create table identity."account" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references identity."user" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope" text,
  "password" text,
  "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamptz not null);

create table identity."verification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create index "session_userId_idx" on identity."session" ("userId");

create index "account_userId_idx" on identity."account" ("userId");

create index "verification_identifier_idx" on identity."verification" ("identifier");

GRANT SELECT ON identity."user", identity.account TO fd_identity;
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.session TO fd_identity;

-- A usage reader needs the offer's period, not permission to read the offer.
SET LOCAL ROLE fd_data_owner;
GRANT SELECT (workspace_id, account_id, starts, reference) ON business.offer TO fd_access_owner;
GRANT EXECUTE ON FUNCTION business.allowed TO fd_access_owner;
CREATE POLICY reference_read ON business.offer FOR SELECT TO fd_access_owner
  USING (business.allowed(workspace_id, account_id, ARRAY['usage']));
SET LOCAL ROLE fd_access_owner;
CREATE VIEW permissions.usage_reference WITH (security_barrier=true) AS
  SELECT workspace_id, account_id, starts, reference FROM business.offer;
GRANT SELECT ON permissions.usage_reference TO fd_domain;
