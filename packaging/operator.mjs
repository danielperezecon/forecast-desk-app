import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { migrate } from './postgres/migrate.ts'

const credentials = { fd_admin: 'admin', fd_migrate: 'migrate', fd_identity: 'FD_IDENTITY_PASSWORD', fd_domain: 'FD_DOMAIN_PASSWORD' }
function password(role) {
  const value = readFileSync(`/run/secrets/${credentials[role]}`, 'utf8')
  if (!/^[0-9a-f]{64}$/.test(value)) throw Error('Invalid secret')
  return value
}
async function connect(user) {
  const client = new Client({ host: 'db', port: 5432, database: 'forecast', user, password: password(user),
    options: '-c search_path=pg_catalog', connectionTimeoutMillis: 5000, statement_timeout: 30000 })
  await client.connect()
  return client
}

const owners = { business: 'fd_data_owner', permissions: 'fd_access_owner', identity: 'fd_identity_owner' }
async function bootstrap(db, restoring) {
  const { rows: [info] } = await db.query(`SELECT current_setting('server_version_num')::int / 10000 AS major,
    current_setting('password_encryption') AS encryption, current_user AS login, current_database() AS db`)
  if (info.major !== 18 || info.encryption !== 'scram-sha-256' || info.login !== 'fd_admin' || info.db !== 'forecast')
    throw Error('Unexpected database')
  const roles = [...Object.values(owners), 'fd_migrate', 'fd_domain', 'fd_identity']
  const { rows } = await db.query(`SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
    rolinherit FROM pg_roles WHERE rolname=ANY($1)`, [roles])
  // The role set and schemas are one transaction. Never repair by resetting a password or escalating an existing role.
  if (!rows.length) {
    for (const owner of Object.values(owners)) await db.query(`CREATE ROLE ${owner} NOLOGIN`)
    for (const role of ['fd_migrate', 'fd_domain', 'fd_identity'])
      await db.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password(role)}'`)
    await db.query(`GRANT fd_access_owner, fd_identity_owner, fd_data_owner TO fd_migrate;
      REVOKE ALL ON DATABASE forecast FROM PUBLIC;
      GRANT CONNECT ON DATABASE forecast TO fd_migrate, fd_domain, fd_identity;
      REVOKE ALL ON SCHEMA public FROM PUBLIC`)
    if (!restoring) {
      for (const [schema, owner] of Object.entries({ ...owners, changes: 'fd_migrate' }))
        await db.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${owner}`)
    }
  } else if (restoring || rows.length !== roles.length || rows.some(r => r.rolsuper || r.rolbypassrls || r.rolcreatedb || r.rolcreaterole ||
    r.rolcanlogin !== (r.rolname in credentials) || (r.rolcanlogin && r.rolinherit))) {
    throw Error('Unexpected roles')
  }
  const grants = await db.query(`SELECT member::regrole::text AS login, roleid::regrole::text AS owner
    FROM pg_auth_members WHERE member::regrole::text=ANY($1)`, [roles])
  if (grants.rowCount !== 3 || grants.rows.some(r => r.login !== 'fd_migrate' || !Object.values(owners).includes(r.owner)))
    throw Error('Unexpected role memberships')
}

// Migration digests don't describe restored ACLs. Check effective privileges, including PUBLIC and column grants.
async function verify(db) {
  const schemas = { ...owners, changes: 'fd_migrate' }
  for (const [schema, owner] of Object.entries(schemas)) {
    const { rows } = await db.query(`SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname=$1`, [schema])
    if (rows[0]?.owner !== owner) throw Error('Schema owner')
  }
  const business = ['workspace','account','period','offer','decision','receipt','batch','follow_up']
  const tables = await db.query(`SELECT nspname, relname, relowner::regrole::text AS owner,
    relrowsecurity AND relforcerowsecurity AS forced FROM pg_class JOIN pg_namespace ON relnamespace=pg_namespace.oid
    WHERE nspname=ANY($1) AND relkind IN ('r','v','p')`, [Object.keys(schemas)])
  if (tables.rows.some(t => t.owner !== schemas[t.nspname] || (t.nspname === 'business' && !t.forced)) ||
      business.some(name => !tables.rows.some(t => t.nspname === 'business' && t.relname === name))) throw Error('Table boundary')

  const roles = ['fd_domain','fd_identity']
  const { rows: grants } = await db.query(`SELECT rolname, nspname, relname, privilege
    FROM pg_roles CROSS JOIN pg_class JOIN pg_namespace ON relnamespace=pg_namespace.oid
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
    WHERE rolname=ANY($1) AND nspname=ANY($2) AND relkind IN ('r','v','p')
      AND has_table_privilege(rolname,pg_class.oid,privilege)`, [roles, Object.keys(schemas)])
  const expected = new Set([
    ...business.map(t => `fd_domain business.${t} SELECT`), 'fd_domain permissions.usage_reference SELECT',
    ...['offer','decision','receipt','batch','follow_up'].map(t => `fd_domain business.${t} INSERT`),
    'fd_identity identity.user SELECT', 'fd_identity identity.account SELECT',
    ...['SELECT','INSERT','UPDATE','DELETE'].map(p => `fd_identity identity.session ${p}`),
  ])
  for (const g of grants) if (!expected.delete(`${g.rolname} ${g.nspname}.${g.relname} ${g.privilege}`)) throw Error('Excess grant')
  if (expected.size) throw Error('Missing grant')
  const columns = await db.query(`SELECT rolname, nspname, relname, attname, privilege
    FROM pg_roles CROSS JOIN pg_class JOIN pg_namespace ON relnamespace=pg_namespace.oid
    JOIN pg_attribute ON attrelid=pg_class.oid CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
    WHERE rolname=ANY($1) AND nspname=ANY($2) AND relkind IN ('r','v','p') AND attnum>0 AND NOT attisdropped
      AND NOT has_table_privilege(rolname,pg_class.oid,privilege) AND has_column_privilege(rolname,pg_class.oid,attnum,privilege)`,
    [roles, Object.keys(schemas)])
  if (columns.rowCount !== 2 || columns.rows.some(g => g.rolname !== 'fd_domain' || g.nspname !== 'business' ||
    g.relname !== 'offer' || g.privilege !== 'UPDATE' || !['workspace_id','fixed_cents'].includes(g.attname))) throw Error('Column grants')
  const denied = await db.query(`SELECT FROM pg_roles CROSS JOIN pg_namespace WHERE rolname=ANY($1)
    AND nspname=ANY($2) AND (NOT has_database_privilege(rolname,current_database(),'CONNECT')
      OR has_database_privilege(rolname,current_database(),'CREATE,TEMP') OR has_schema_privilege(rolname,nspname,'CREATE')
      OR (nspname<>'public' AND has_schema_privilege(rolname,nspname,'USAGE') IS DISTINCT FROM
        CASE WHEN rolname='fd_domain' THEN nspname IN ('business','permissions') ELSE nspname='identity' END))`,
    [roles, [...Object.keys(schemas),'public']])
  const functions = await db.query(`SELECT nspname, proname, proowner::regrole::text AS owner,
    has_function_privilege('fd_domain',pg_proc.oid,'EXECUTE') AND NOT has_function_privilege('fd_identity',pg_proc.oid,'EXECUTE') AS scoped
    FROM pg_proc JOIN pg_namespace ON pronamespace=pg_namespace.oid WHERE nspname=ANY($1)`, [Object.keys(schemas)])
  if (denied.rowCount || functions.rowCount !== 5 || functions.rows.some(f => !f.scoped || f.owner !== schemas[f.nspname]))
    throw Error('Runtime boundary')
}

const north = '10000000-0000-4000-8000-000000000001', south = '20000000-0000-4000-8000-000000000002'
async function provision(db) {
  const { rows: [counts] } = await db.query(`SELECT (SELECT count(*)::int FROM identity."user") AS users,
    (SELECT count(*)::int FROM business.workspace) AS workspaces`)
  if (counts.users || counts.workspaces) {
    if (counts.users !== 2 || counts.workspaces !== 2) throw Error('Not a fresh installation')
    console.log('Already populated. No credentials or memberships changed.')
    return
  }
  const input = readFileSync(0, 'utf8').split('\n')
  if (input.length !== 3 || input[2] || input[0] === input[1] || !input.slice(0, 2).every(p => /^[!-~]{16,96}$/.test(p)))
    throw Error('Two different passwords required')
  // Prepare both credentials via Better Auth before persisting either. The web adapter never enables signup.
  const data = { user: [], account: [], session: [], verification: [] }
  const setup = betterAuth({ database: memoryAdapter(data), baseURL: 'http://127.0.0.1:3418',
    secret: randomBytes(32).toString('hex'), telemetry: { enabled: false }, logger: { disabled: true },
    emailAndPassword: { enabled: true, autoSignIn: false } })
  for (const [i, name] of ['seller', 'reviewer'].entries()) {
    await setup.api.signUpEmail({ body: { name, email: `${name}@example.invalid`, password: input[i] } })
  }
  for (const u of data.user) await db.query(`INSERT INTO identity."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES ($1,$2,$3,$4,$5,$6)`, [u.id, u.name, u.email, u.emailVerified, u.createdAt, u.updatedAt])
  for (const a of data.account) await db.query(`INSERT INTO identity.account
    (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [a.id, a.accountId, a.providerId, a.userId, a.password, a.createdAt, a.updatedAt])
  await db.query(`INSERT INTO business.workspace VALUES ($1,'North'),($2,'South')`, [north, south])
  await db.query(`INSERT INTO business.account (workspace_id, account_id) VALUES ($1,'Aster Labs'),($2,'Aster Labs')`, [north, south])
  await db.query(`INSERT INTO business.period VALUES ($1,'Aster Labs','2026-01-01',1,180000),
    ($2,'Aster Labs','2026-01-01',2,195000)`, [north, south])
  await db.query(`INSERT INTO business.offer (workspace_id, account_id, starts, reference, fixed_cents, discount_bps)
    VALUES ($1,'Aster Labs','2026-01-01','FD-001',17000000,1500),
    ($2,'Aster Labs','2026-01-01','FD-001',16000000,2000)`, [north, south])
  await db.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$3,'seller'),
    ($1,'Aster Labs',$4,'reviewer'),($2,'Aster Labs',$4,'usage')`, [north, south, data.user[0].id, data.user[1].id])
}

async function run(action) {
  if (action === 'migrate') {
    const db = await connect('fd_migrate')
    try { console.log('Applied migrations:', (await migrate(db)).length) }
    catch (error) {
      if (error.code === '22012') console.error('Migration rolled back: SQLSTATE 22012')
      throw error
    } finally { await db.end() }
    return
  }
  const db = await connect('fd_admin')
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(61596450)')
    switch (action) {
      case 'bootstrap': case 'restore-roles': await bootstrap(db, action === 'restore-roles'); break
      case 'verify': await verify(db); break
      case 'invalidate': await db.query('DELETE FROM identity.session'); break
      case 'provision': await provision(db); break
      default: throw Error('Unknown command')
    }
    await db.query('COMMIT')
  } finally { await db.end() }
}
run(process.argv[2]).catch(() => {
  console.error(process.argv[2] === 'verify' ? 'Database permission verification failed.' :
    'Operator step failed. Check the installation, inputs and migration history before retrying.')
  process.exitCode = 1
})
