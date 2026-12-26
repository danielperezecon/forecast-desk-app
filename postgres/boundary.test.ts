import { ingest, dossier, spreadsheet } from './evidence.ts'
import type { Delivery } from '../replay/import.ts'
import { proposal, decide, type Resource, type Request } from './proposal.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Client, Pool, type PoolClient } from 'pg'
import { config, connect, fresh, provision, tables, snapshot } from './fixture.ts'
import { inAccount } from './transaction.ts'

const A = randomUUID(), B = randomUUID()
const account = 'Aster Labs'
const actor = 'test:reviewer/27'
const seller = { verifiedActor: 'test:seller', workspace: A, account }
const reviewer = { verifiedActor: actor, workspace: A, account }
const viewer = { ...reviewer, workspace: B }
const denied = { code: '42501' }
async function seed(admin: Client) {
  await admin.query('INSERT INTO business.workspace VALUES ($1,\'North\'),($2,\'South\')', [A,B])
  await admin.query(`INSERT INTO business.account VALUES ($1,$3),($2,$3),($1,'Birch')`, [A,B,account])
  await admin.query(`INSERT INTO permissions.membership VALUES
    ($1,$3,$4,'reviewer'),($2,$3,$4,'usage'),($1,$3,$5,'seller')`, [A,B,account,actor,seller.verifiedActor])
  await admin.query(`INSERT INTO business.period VALUES
    ($1,$3,'2026-01-01',1,180000),($2,$3,'2026-01-01',2,195000),
    ($2,$3,'2026-02-01',1,80000),($1,'Birch','2026-01-01',1,120000)`, [A,B,account])
  await admin.query(`INSERT INTO business.offer VALUES
    ($1,$3,'2026-01-01','FD-001',17000000),($2,$3,'2026-01-01','FD-001',16000000),
    ($1,'Birch','2026-01-01','FD-001',9000000)`, [A,B,account])
}

async function restore(root: Client, source: Client) {
  const backup = await snapshot(source)
  const { admin, name } = await fresh(root)
  try {
    for (const [i, table] of tables.entries()) {
      await admin.query(`INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1)`,
        [`[${backup[i].join(',')}]`])
    }
    assert.deepEqual(await snapshot(admin), backup)
    console.log('Recovered into a fresh migrated database:', backup.map(rows => rows.length))
    return name
  } finally {
    await admin.end()
  }
}

async function privileges(admin: Client, name: string) {
  const roles = (await admin.query(`SELECT rolname, rolcanlogin, rolsuper, rolbypassrls,
    rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = ANY($1)`,
    [['fd_domain','fd_identity','fd_migrate','fd_data_owner','fd_access_owner','fd_identity_owner']])).rows
  assert.equal(roles.length, 6)
  for (const { rolname, rolcanlogin, ...powers } of roles) {
    assert.equal(rolcanlogin, !rolname.endsWith('_owner'))
    assert.ok(Object.values(powers).every(value => value === false))
  }
  const fences = (await admin.query(`SELECT relname, relrowsecurity, relforcerowsecurity,
    pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relnamespace='business'::regnamespace
    AND relkind='r' ORDER BY relname`)).rows
  assert.deepEqual(fences, ['account','batch','decision','follow_up','offer','period','receipt','workspace'].map(relname => ({
    relname, relrowsecurity: true, relforcerowsecurity: true, owner: 'fd_data_owner' })))
  const resolver = (await admin.query(`SELECT pg_get_userbyid(proowner) AS owner, prosecdef,
    proconfig, has_function_privilege('fd_identity',oid,'EXECUTE') AS exposed
    FROM pg_proc WHERE oid='permissions.resolve(uuid,text)'::regprocedure`)).rows
  assert.deepEqual(resolver, [{ owner: 'fd_access_owner', prosecdef: true,
    proconfig: ['search_path=pg_catalog, pg_temp'], exposed: false }])
  console.log('Roles and forced policies:', roles, fences, resolver)
  // Keep the original synthetic probe independent of the session fixture.
  await admin.query(`SET ROLE fd_identity_owner;
    CREATE TABLE identity.probe (id text PRIMARY KEY);
    INSERT INTO identity.probe VALUES ('synthetic');
    GRANT SELECT ON identity.probe TO fd_identity; RESET ROLE`)
  for (const role of ['fd_identity','fd_domain'] as const) {
    const client = await connect(name, role)
    try {
      assert.deepEqual((await client.query('SELECT current_user, session_user')).rows,
        [{ current_user: role, session_user: role }])
      if (role === 'fd_identity') {
        assert.deepEqual((await client.query('SELECT * FROM identity.probe')).rows, [{ id: 'synthetic' }])
        await client.query('SELECT token FROM identity.session LIMIT 0')
        await assert.rejects(client.query('UPDATE identity."user" SET name=name'), denied)
        await assert.rejects(client.query('DELETE FROM identity.account'), denied)
        await assert.rejects(client.query('SELECT * FROM permissions.usage_reference'), denied)
        await assert.rejects(client.query('SELECT * FROM business.period'), denied)
      } else {
        await assert.rejects(client.query('SELECT * FROM identity.probe'), denied)
        await assert.rejects(client.query('SELECT * FROM identity.session'), denied)
        assert.equal((await client.query('SELECT * FROM permissions.usage_reference')).rowCount, 0)
      }
      for (const sql of ['CREATE SCHEMA rogue','CREATE TEMP TABLE rogue (n int)',
        'CREATE TABLE business.rogue (n int)','CREATE TABLE identity.rogue (n int)',
        'TRUNCATE business.offer','TRUNCATE identity.session','SELECT * FROM permissions.membership',
        'UPDATE permissions.membership SET capability=\'seller\'', 'DELETE FROM permissions.membership',
        'INSERT INTO permissions.membership DEFAULT VALUES','SET ROLE fd_migrate',
        'SET ROLE fd_access_owner','SET ROLE fd_data_owner','SET ROLE fd_identity_owner',
        'SET ROLE fd_fixture','ALTER TABLE business.offer DISABLE ROW LEVEL SECURITY']) {
        await assert.rejects(client.query(sql), denied, `${role}: ${sql}`)
      }
      console.log(role, 'cross-schema access, DDL, escalation, membership and truncation denied 42501')
    } finally {
      await client.end()
    }
  }
}

async function visibility(client: PoolClient) {
  const rows = async (sql: string) => (await client.query(sql)).rows
  return {
    workspaces: await rows('SELECT workspace_id FROM business.workspace'),
    accounts: await rows('SELECT * FROM business.account'),
    periods: await rows('SELECT workspace_id, account_id, starts::text, revision, projected_units FROM business.period ORDER BY starts'),
    references: await rows('SELECT workspace_id, account_id, starts::text, reference FROM permissions.usage_reference'),
    prices: await rows('SELECT workspace_id, account_id, reference, fixed_cents FROM business.offer'),
  }
}
const empty = { workspaces: [], accounts: [], periods: [], references: [], prices: [] }
const north = { workspace_id: A, account_id: account }, south = { workspace_id: B, account_id: account }
const expectedA = {
  workspaces: [{ workspace_id: A }], accounts: [{ ...north, policy_version: 1 }],
  periods: [{ ...north, starts: '2026-01-01', revision: '1', projected_units: '180000' }],
  references: [],
  prices: [{ ...north, reference: 'FD-001', fixed_cents: '17000000' }],
}
const expectedB = {
  workspaces: [{ workspace_id: B }], accounts: [{ ...south, policy_version: 1 }],
  references: [{ ...south, starts: '2026-01-01', reference: 'FD-001' }],
  periods: [{ ...south, starts: '2026-01-01', revision: '2', projected_units: '195000' },
    { ...south, starts: '2026-02-01', revision: '1', projected_units: '80000' }], prices: [],
}

async function reuse(pool: Pool, admin: Client) {
  const state = `SELECT pg_backend_pid() AS pid, current_user,
    nullif(current_setting('fd.workspace',true),'') AS workspace,
    nullif(current_setting('fd.account',true),'') AS account,
    nullif(current_setting('fd.actor',true),'') AS actor,
    nullif(current_setting('fd.access',true),'') AS access`
  const { pid } = (await pool.query(state)).rows[0]
  async function outside(stage: string) {
    const client = await pool.connect()
    try {
      const observed = (await client.query(state)).rows[0]
      assert.deepEqual(observed, { pid, current_user: 'fd_domain', workspace: null, account: null, actor: null, access: null })
      assert.deepEqual(await visibility(client), empty)
      console.log(stage, observed, 'no rows')
    } finally {
      client.release()
    }
  }
  await outside('initial')
  const acquisitions: number[] = []
  const record = (client: PoolClient) => acquisitions.push((client as PoolClient & { processID: number }).processID)
  pool.on('acquire', record)
  try {
    for (const [scope, access, expected] of [[reviewer,'reviewer',expectedA],[viewer,'usage',expectedB]] as const) {
      await inAccount(pool, scope, async (client, granted) => {
        assert.equal(granted, access)
        const observed = (await client.query(state)).rows[0]
        assert.deepEqual(observed, { pid, current_user: 'fd_domain', workspace: scope.workspace, account, actor, access })
        const rows = await visibility(client)
        assert.deepEqual(rows, expected)
        console.log('Unfiltered', observed, rows)
      })
      await outside(`after ${access} commit`)
      if (access === 'usage') break
      await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2', [A,actor])
      await assert.rejects(inAccount(pool, reviewer, visibility), /No access/)
      await outside('after revoked access')
      await admin.query(`INSERT INTO permissions.membership VALUES ($1,$2,$3,'reviewer')`, [A,account,actor])
      await assert.rejects(inAccount(pool, { ...reviewer, account: 'Birch' }, visibility), /No access/)
      await assert.rejects(inAccount(pool, seller, async client => {
        assert.equal((await client.query('UPDATE business.offer SET fixed_cents=1')).rowCount, 1)
        throw new Error('Cancel edit')
      }), /Cancel edit/)
      await outside('after rollback')
      assert.deepEqual(await inAccount(pool, reviewer, visibility), expectedA)
      await outside('after restored access')
    }
    assert.ok(acquisitions.length >= 10 && acquisitions.every(id => id === pid))
    console.log('Same backend through denial and rollback', acquisitions)
  } finally {
    pool.off('acquire', record)
  }
}

async function writes(pool: Pool, admin: Client) {
  const insert = `INSERT INTO business.offer VALUES ($1,$2,$3,'FD-002',15500000)`
  const update = `UPDATE business.offer SET fixed_cents=15400000 WHERE workspace_id=$1 AND reference='FD-002'`
  const run = (sql: string, args: string[]) => inAccount(pool, seller, client => client.query(sql, args))
  const initial = await snapshot(admin)
  await assert.rejects(pool.query(insert, [A,account,'2026-01-01']), denied)
  await assert.rejects(inAccount(pool, viewer, client => client.query(insert, [B,account,'2026-01-01'])), denied)
  await assert.rejects(inAccount(pool, reviewer, client => client.query(insert, [A,account,'2026-01-01'])), denied)
  assert.deepEqual(await snapshot(admin), initial)
  assert.equal((await run(insert, [A,account,'2026-01-01'])).rowCount, 1)
  assert.equal((await run(update, [A])).rowCount, 1)
  assert.deepEqual((await admin.query(`SELECT workspace_id, fixed_cents FROM business.offer WHERE reference='FD-002'`)).rows,
    [{ workspace_id: A, fixed_cents: '15400000' }])
  const saved = await snapshot(admin)
  await assert.rejects(run(insert, [B,account,'2026-01-01']), denied)
  assert.equal((await run(`UPDATE business.offer SET fixed_cents=0 WHERE workspace_id=$1 AND reference='FD-001'`, [B])).rowCount, 0)
  await assert.rejects(run(`UPDATE business.offer SET workspace_id=$1 WHERE reference='FD-002'`, [B]), denied)
  // February exists only in B; a new reference avoids a duplicate-key error.
  await assert.rejects(run(insert.replace('FD-002','FD-003'), [A,account,'2026-02-01']), { code: '23503' })
  assert.deepEqual(await snapshot(admin), saved)
  console.log('Seller insert/update: 1 each. Out-of-scope insert/move: 42501. Hidden update: 0. Foreign period: 23503. Snapshot unchanged.')
}

async function disconnected(pool: Pool, admin: Client) {
  const pid = async () => (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
  // Milestone E: kill a checked-out backend between statements, not just
  // during a query where the driver can reject the outstanding promise.
  const busy = await pid()
  await assert.rejects(inAccount(pool, seller, async client => {
    const ended = new Promise<void>(resolve=>client.once('end',resolve))
    assert.equal((await admin.query('SELECT pg_terminate_backend($1,1000) AS ok',[busy])).rows[0].ok,true)
    await ended
    await client.query('SELECT 1')
  }), /not queryable|closed|terminated/i)
  assert.equal(pool.waitingCount,0)
  const first = await pid()
  assert.notEqual(first,busy)
  assert.deepEqual(await inAccount(pool, viewer, visibility), expectedB)
  console.log('Terminated in transaction',busy,'replacement',first,'no waiters, usage scope only')
  await assert.rejects(inAccount(pool, seller, async client => {
    await client.end()
    throw new Error('Connection closed')
  }), /Connection closed/)
  const next = await pid()
  assert.notEqual(first, next)
  assert.deepEqual(await inAccount(pool, viewer, visibility), expectedB)
  console.log('Discarded closed connection', first, 'replacement', next)
}

// The database boundary must survive a missing workspace filter, including
// when the pool serves a different tenant immediately after an error.
test('PostgreSQL 18: migrations, runtime privileges, tenant isolation and connection reuse', async () => {
  const root = await connect('fd_disposable', 'fd_fixture')
  try {
    await provision(root)
    for (let round = 1; round <= 10; round++) {
      const { name, admin } = await fresh(root)
      const pool = new Pool({ ...config(name, 'fd_domain'), max: 1, idleTimeoutMillis: 0 })
      try {
        await seed(admin)
        await privileges(admin, name)
        if (round === 1) {
          await admin.query('CREATE POLICY leak ON business.offer FOR SELECT TO fd_domain USING (true)')
          await assert.rejects(reuse(pool, admin), (error: unknown) => {
            assert.ok(error instanceof assert.AssertionError)
            assert.deepEqual(error.expected, empty)
            assert.ok(error.actual && typeof error.actual === "object" && "prices" in error.actual)
            assert.ok(Array.isArray(error.actual.prices) && error.actual.prices.length === 3)
            return true
          })
          await admin.query('DROP POLICY leak ON business.offer')
          console.log('Broken policy control: no-context assertion rejected three exposed offers')
          await admin.query(`CREATE POLICY leak_usage ON business.offer FOR SELECT TO fd_access_owner
            USING (current_setting('fd.access', true) = 'usage')`)
          await assert.rejects(reuse(pool, admin), (error: unknown) => {
            assert.ok(error instanceof assert.AssertionError)
            assert.deepEqual(error.expected, expectedB)
            assert.ok(error.actual && typeof error.actual === 'object' && 'references' in error.actual)
            assert.ok(Array.isArray(error.actual.references) && error.actual.references.length === 3)
            return true
          })
          await admin.query('DROP POLICY leak_usage ON business.offer')
          console.log('Broken usage policy: unfiltered view rejected three references instead of one')
        }
        await reuse(pool, admin)
        await writes(pool, admin)
        await disconnected(pool, admin)
        await approvals(admin, name, round)
        const recovered = await restore(root, admin)
        const restoredPool = new Pool({ ...config(recovered, 'fd_domain'), max: 1 })
        try {
          assert.deepEqual(await inAccount(restoredPool, viewer, visibility), expectedB)
          const restoredNorth = await inAccount(restoredPool, reviewer, visibility)
          assert.deepEqual(restoredNorth.references, [])
          assert.equal(restoredNorth.prices.length, 2)
        } finally {
          await restoredPool.end()
        }
        await evidenceRecovery(root)
        console.log('Verified round', round)
      } finally {
        await pool.end()
        await admin.end()
      }
    }
  } finally {
    await root.end()
  }
})

// Approval and revocation must be ordered by actual database locks, not by
// the scheduling of JavaScript promises or a delay on a particular runner.
async function approvals(admin: Client, name: string, round: number) {
  const pool = new Pool({ ...config(name, 'fd_domain'), max: 2 })
  const control = await connect(name, 'fd_fixture')
  const remove = `DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2`
  const restoreAccess = () => control.query(`INSERT INTO permissions.membership VALUES ($1,$2,$3,'reviewer')`, [A,account,actor])
  const pid = async (c: Client | PoolClient) => (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
  async function blocked(first: number, label: string) {
    const deadline = performance.now() + 3500
    do {
      const { rows } = await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))`, [first])
      if (rows.length === 1) {
        assert.notEqual(rows[0].pid, first)
        console.log(label, 'blocker', first, 'waiter', rows[0].pid)
        return
      }
    } while (performance.now() < deadline)
    assert.fail(`${label}: no blocked backend`)
  }
  try {
    await admin.query(`UPDATE business.offer SET discount_bps=CASE reference WHEN 'FD-001' THEN 1500 ELSE 2300 END
      WHERE workspace_id=$1 AND account_id=$2`, [A,account])
    for (const reference of ['FD-001','FD-002']) {
      const key: Resource = [A,account,reference]
      const request = async (command: Request['command']): Promise<Request> => {
        const scope = command === 'approve' ? reviewer : seller
        const view = await inAccount(pool, scope, client => proposal(client,key,scope.verifiedActor,
          command === 'approve' ? 'reviewer' : 'seller'))
        assert.equal(view?.action, command)
        return { command, requestId: randomUUID(), expected: view!.expected }
      }
      const submit = await request('submit')
      assert.equal((await inAccount(pool,seller,(client,role) =>
        decide(client,key,seller.verifiedActor,'Seller',role,submit))).status,200)
      const approve = await request('approve')
      const run = (input = approve) => inAccount(pool,reviewer,(client,role) => decide(client,key,actor,'Reviewer',role,input))
      const counts = async () => (await admin.query(`SELECT
        (SELECT count(*)::int FROM business.decision WHERE workspace_id=$1 AND account_id=$2 AND reference=$3) AS facts,
        (SELECT count(*)::int FROM business.receipt WHERE workspace_id=$1 AND account_id=$2 AND reference=$3) AS receipts`,key)).rows[0]
      if (reference === 'FD-001') {
        await admin.query(`ALTER TABLE business.receipt ADD CONSTRAINT reject_approval CHECK (command <> 'approve')`)
        await assert.rejects(run(), { code: '23514' })
        await admin.query('ALTER TABLE business.receipt DROP CONSTRAINT reject_approval')
        assert.deepEqual(await counts(), { facts: 1, receipts: 1 })
        await control.query('BEGIN')
        await control.query(remove,[A,actor])
        const denial = assert.rejects(run(), /No access/)
        await blocked(await pid(control),'revocation first')
        await control.query('COMMIT')
        await denial
        assert.deepEqual(await counts(), { facts: 1, receipts: 1 })
        await restoreAccess()
        console.log('Receipt failure rolled back approval; revocation first denied approval. Only submission and its receipt remain.')
      }
      let second: ReturnType<typeof run> | undefined
      let revoke: Promise<unknown> | undefined
      const first = await inAccount(pool, reviewer, async (client,role) => {
        const result = await decide(client,key,actor,'Reviewer',role,approve)
        const blocker = await pid(client)
        if (reference === 'FD-001') second = run({ ...approve, requestId: randomUUID() })
        else revoke = control.query(remove,[A,actor])
        await blocked(blocker, second ? 'competing approval' : 'approval first')
        return result
      })
      assert.deepEqual(first, { status: 200, outcome: 'applied', command: 'approve', version: 3 })
      if (second) {
        assert.equal((await second).status,409)
      } else {
        await revoke
        await assert.rejects(run(), /No access/)
        await restoreAccess()
      }
      assert.deepEqual(await counts(), { facts: 2, receipts: 2 })
      const visible = () => inAccount(pool, reviewer, async client => (await client.query(`SELECT
        (SELECT count(*)::int FROM business.decision) AS facts,
        (SELECT count(*)::int FROM business.receipt) AS receipts`)).rows[0])
      const completed = reference === 'FD-001' ? 1 : 2
      assert.deepEqual(await visible(), { facts: completed * 2, receipts: completed })
      const capability = (value: string) => admin.query(`UPDATE permissions.membership SET capability=$3
        WHERE workspace_id=$1 AND actor=$2`,[A,actor,value])
      await capability('usage')
      assert.deepEqual(await visible(), { facts: 0, receipts: 0 })
      assert.equal((await run()).status,403)
      await capability('reviewer')
      assert.deepEqual(await run(), { ...first, outcome: 'replayed' })
      console.log('Same actor downgraded in North: zero decisions or receipts, retry 403, restored reviewer replayed')
      console.log(reference, second ? 'approval 200 vs 409' : 'approval 200 before revocation, receipt denied', 'one submission, one approval, two receipts')
    }
    for (const table of ['decision','receipt','batch','follow_up']) {
      const immutable = () => assert.rejects(inAccount(pool,reviewer,c => c.query(`DELETE FROM business.${table} WHERE false`)), denied)
      if (round === 1) {
        await admin.query(`GRANT DELETE ON business.${table} TO fd_domain`)
        await assert.rejects(immutable(), assert.AssertionError)
        await admin.query(`REVOKE DELETE ON business.${table} FROM fd_domain`)
        console.log('Negative control caught excessive DELETE on', table)
      }
      await immutable()
      await assert.rejects(inAccount(pool,reviewer,c => c.query(`UPDATE business.${table} SET account_id=account_id`)), denied)
      if (table === 'decision' || table === 'receipt')
        await assert.rejects(inAccount(pool,reviewer,c => c.query(`UPDATE business.${table} SET version=99`)), denied)
      assert.equal((await inAccount(pool,viewer,c => c.query(`SELECT * FROM business.${table}`))).rowCount,0)
    }
  } finally {
    await control.end()
    await pool.end()
  }
}

// A migrated aggregate is not an event ledger. The first reviewed ledger must
// survive restoration even when later deliveries have earlier receipt times.
async function evidenceRecovery(root: Client) {
  const legacy: Resource = [A,account,'FD-001']
  const key: Resource = [A,account,'FD-003']
  const snapshot = { starts:'2026-01-01',units:'180000',revision:'1',policy:1,terms:1,fixedCents:'17000000',
    discount:1500,listCents:20000000,commitment:200000,discountLimit:1000,utilizationFloor:8000,utilization:9000,currency:'USD' }
  const {name,admin} = await fresh(root,seed,async db=>{
    await db.query(`INSERT INTO business.decision(workspace_id,account_id,reference,version,command,actor,display_name,submitter,snapshot)
      VALUES ($1,$2,$3,2,'submit',$4,'Seller',$4,$6),($1,$2,$3,3,'approve',$5,'Reviewer',$4,$6)`,
      [...legacy,seller.verifiedActor,actor,snapshot])
  })
  const pool = new Pool(config(name,'fd_domain'))
  const original = (resource:Resource,db=pool) => inAccount(db,reviewer,c=>dossier(c,resource,true))
  try {
    const prior = await original(legacy)
    assert.match(prior!.completeness,/Incomplete/)
    assert.deepEqual(prior!.approval.snapshot,snapshot)
    await admin.query(`INSERT INTO business.period VALUES ($1,$2,'2026-02-01',1,0)`,[A,account])
    await admin.query(`INSERT INTO business.offer VALUES ($1,$2,'2026-01-01','FD-003',17000000,1500),
      ($1,$2,'2026-02-01','FD-004',17000000,1500),($1,$2,'2026-02-01','FD-005',17000000,1500)`,[A,account])
    await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Birch',$3,'seller'),($2,'Aster Labs',$3,'seller')`,[A,B,seller.verifiedActor])
    const base: Delivery = { version:1,accountId:account,periodStart:'2026-01-01',source:'meter',eventId:'same',
      occurredAt:'2026-01-02T00:00:00.000Z',receivedAt:'2026-01-10T00:00:00.000Z',environment:'production',quantity:120000,operation:'usage',target:'' }
    const add = async (rows:Delivery[],resource=key,mode:'baseline'|'append'='baseline') => {
      const scope = {...seller,workspace:resource[0],account:resource[1]}
      const result = await inAccount(pool,scope,c=>ingest(c,resource,seller.verifiedActor,randomUUID(),rows,mode))
      assert.equal(result.status,200)
    }
    await add([base])
    async function approve(key:Resource) {
      for (const [command,scope,role] of [['submit',seller,'seller'],['approve',reviewer,'reviewer']] as const) {
        const view = await inAccount(pool,scope,c=>proposal(c,key,scope.verifiedActor,role))
        assert.equal(view!.action,command)
        const result = await inAccount(pool,scope,c=>decide(c,key,scope.verifiedActor,role,role,
          { command,expected:view!.expected,requestId:randomUUID() }))
        assert.equal(result.status,200)
      }
    }
    await approve(key)
    const frozen = await original(key)
    assert.equal(frozen!.rows.length,1)
    assert.equal(frozen!.approval.snapshot.units,'180000')
    await add([{...base,accountId:'Birch',quantity:500}],[A,'Birch','FD-001'])
    await add([{...base,quantity:600}],[B,account,'FD-001'])
    const feb = {...base,periodStart:'2026-02-01',occurredAt:'2026-02-01T00:00:00.000Z',receivedAt:'2026-02-02T00:00:00.000Z',quantity:106666}
    const floor:Resource = [A,account,'FD-004'], discount:Resource = [A,account,'FD-005']
    await add([feb],floor)
    assert.deepEqual((await admin.query('SELECT projected_units FROM business.period ORDER BY projected_units')).rows.map(r=>r.projected_units),
      ['750','900','80000','159999','180000'])
    await approve(floor)
    await approve(discount)
    await admin.query(`UPDATE business.offer SET discount_bps=1400,fixed_cents=17200000,terms_version=2 WHERE reference='FD-005'`)
    await add([{...feb,eventId:'sandbox',environment:'sandbox'}],discount,'append')
    const links = async () => (await admin.query(`SELECT reference,revision,reasons FROM business.follow_up
      WHERE starts='2026-02-01' ORDER BY reference`)).rows
    const discountLink = {reference:'FD-005',revision:'3',reasons:['discount-changed']}
    assert.deepEqual(await links(),[discountLink])
    await add([{...feb,eventId:'one',quantity:1}],floor,'append')
    assert.deepEqual(await links(),[{reference:'FD-004',revision:'4',reasons:['crossed-80-percent']},discountLink])
    console.log('Persisted 106666 to 106667 crossed 80%; separate discount-only revision; one distinct linked reason each')
    const current = () => inAccount(pool,reviewer,c=>dossier(c,key,false))
    await add([{...base,source:'secondary',quantity:4000}],key,'append')
    assert.equal((await current())!.impact?.advice,'retain')
    await add([{...base,eventId:'next',quantity:4000,receivedAt:'2026-01-03T00:00:00.000Z'}],key,'append')
    assert.equal((await current())!.impact?.delta,12000)
    assert.equal((await current())!.impact?.advice,'request-review')
    await add([{...base,operation:'void',eventId:'retract',target:'missing',quantity:0}],key,'append')
    assert.equal((await current())!.impact?.advice,'withheld')
    await add([{...base,eventId:'missing',quantity:100},{...base,eventId:'replacement',quantity:2000}],key,'append')
    assert.equal((await current())!.impact?.delta,15000)
    assert.deepEqual(await original(legacy),prior)
    assert.deepEqual(await original(key),frozen)
    assert.equal((await inAccount(pool,viewer,c=>c.query('SELECT * FROM business.batch'))).rowCount,0)
    const restored = new Pool(config(await restore(root,admin),'fd_domain'))
    try {
      const result = await original(key,restored)
      assert.equal(JSON.stringify(result),JSON.stringify(frozen))
      assert.equal(spreadsheet(result!),spreadsheet(frozen!))
      assert.deepEqual(await inAccount(restored,reviewer,c=>dossier(c,key,false)),await current())
      console.log('Legacy incomplete; isolated workspace/account/period/source; cumulative +12000, unresolved withheld, void and replacement +15000; restored identical JSON, CSV and reconciliation')
    } finally { await restored.end() }
  } finally { await pool.end(); await admin.end() }
}
