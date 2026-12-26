import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { migrate } from './migrate.ts'

const password = () => randomBytes(32).toString('hex')
const credentials = {
  fd_fixture: `disposable-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
  fd_domain: password(), fd_identity: password(), fd_migrate: password(),
}
export function config(database: string, user: keyof typeof credentials) {
  const port = Number(process.env.FD_TEST_PORT)
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires a disposable Actions service')
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Missing service port')
  return { database, user, password: credentials[user], host: '127.0.0.1', port,
    ssl: false, connectionTimeoutMillis: 5000, options: '-c search_path=pg_catalog' }
}

export async function connect(database: string, user: keyof typeof credentials) {
  const client = new Client(config(database, user))
  await client.connect()
  return client
}

export async function provision(root: Client) {
  const { rows: [server] } = await root.query(`SELECT current_database() AS db,
    current_user AS login, current_setting('server_version') AS version,
    current_setting('password_encryption') AS encryption`)
  console.log(process.version, server)
  assert.equal(server.db, 'fd_disposable')
  assert.equal(server.login, 'fd_fixture')
  assert.match(server.version, /^18\./)
  assert.equal(server.encryption, 'scram-sha-256')
  await root.query(`CREATE ROLE fd_access_owner NOLOGIN;
    CREATE ROLE fd_identity_owner NOLOGIN;
    CREATE ROLE fd_data_owner NOLOGIN`)
  // Role names are constants and passwords are generated hexadecimal strings.
  for (const role of ['fd_domain','fd_identity','fd_migrate'] as const) {
    await root.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${credentials[role]}'`)
  }
  await root.query('GRANT fd_access_owner, fd_identity_owner, fd_data_owner TO fd_migrate')
}

export async function fresh(root: Client, populateLegacy?: (admin: Client) => Promise<void>,
  beforeEvidence?: (admin: Client) => Promise<void>) {
  const name = 'proof_' + randomBytes(8).toString('hex')
  await root.query(`CREATE DATABASE ${name} TEMPLATE template0`)
  await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${name} TO fd_migrate, fd_identity, fd_domain`)
  const admin = await connect(name, 'fd_fixture')
  const migrator = await connect(name, 'fd_migrate')
  try {
    await admin.query(`REVOKE ALL ON SCHEMA public FROM PUBLIC;
      CREATE SCHEMA changes AUTHORIZATION fd_migrate;
      CREATE SCHEMA permissions AUTHORIZATION fd_access_owner;
      CREATE SCHEMA business AUTHORIZATION fd_data_owner;
      CREATE SCHEMA identity AUTHORIZATION fd_identity_owner`)
    assert.equal((await migrator.query('SELECT current_user')).rows[0].current_user, 'fd_migrate')
    // Fail after business DDL and check that neither schema objects nor history survived.
    await admin.query('CREATE TABLE permissions.membership (x integer)')
    await assert.rejects(migrate(migrator), { code: '42P07' })
    assert.deepEqual((await admin.query(`SELECT to_regclass('business.workspace') AS w,
      to_regclass('changes.history') AS h`)).rows, [{ w: null, h: null }])
    await admin.query('DROP TABLE permissions.membership')
    const previous = ['001_boundary.sql','002_identity.sql']
    if (populateLegacy) {
      assert.deepEqual(await migrate(migrator, '002_identity.sql'), previous)
      await populateLegacy(admin)
    }
    const throughDecisions = [...(populateLegacy ? [] : previous),'003_decisions.sql']
    if (beforeEvidence) {
      assert.deepEqual(await migrate(migrator,'003_decisions.sql'),throughDecisions)
      await beforeEvidence(admin)
    }
    assert.deepEqual(await migrate(migrator), [...(beforeEvidence ? [] : throughDecisions),'004_evidence.sql'])
    const history = async () => (await migrator.query('SELECT xmin, * FROM changes.history')).rows
    const initial = await history()
    assert.equal(initial.length, 4)
    assert.deepEqual(await migrate(migrator), [])
    assert.deepEqual(await history(), initial)
    console.log('Migrator: collision rolled back, applied once, rerun unchanged', initial)
    return { name, admin }
  } catch (error) {
    await admin.end()
    throw error
  } finally {
    await migrator.end()
  }
}

export const tables = ['business.workspace','business.account','permissions.membership','business.period','business.offer','business.decision','business.receipt','business.batch','business.follow_up']
export async function snapshot(admin: Client) {
  const rows:string[][] = []
  for (const table of tables) rows.push((await admin.query(
    `SELECT row_to_json(r)::text AS data FROM ${table} r ORDER BY row_to_json(r)::text`)).rows.map(r => r.data))
  return rows
}
