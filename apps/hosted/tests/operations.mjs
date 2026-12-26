import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { snapshot } from '../../../postgres/fixture.ts'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const paths = {
  '/api/session':['session','login','logout'], '/w/[...path]':['workspace'],
  '/api/offers/[...path]':['read','decision','submit','approve'],
  '/api/evidence/[...path]':['evidence','import','original','current'],
  '/api/live':['live'], '/api/ready':['ready'],
}
const marker = 'redaction-canary'
const ids = new Set()

// Milestone E: validate the compiled process output, never a reconstruction of its events.
export function inspect(output, forbidden) {
  assert.ok(![...forbidden,marker,'17000000','Aster Labs','@example.invalid','postgres://','Bearer ',
    'row,','FD-001'].some(value=>output.includes(value)), 'Sensitive server output')
  const events = []
  for (const line of output.split('\n').filter(line=>line.startsWith('{'))) {
    const event = JSON.parse(line)
    if (event.event==='pool') {
      assert.deepEqual(Object.keys(event),['event','outcome'])
      assert.ok(['disconnect','idle_disconnect'].includes(event.outcome))
      continue
    }
    assert.equal(event.event,'request')
    const keys = ['event','request_id','operation','http.route','http.response.status_code','outcome',
      'error.type','duration_ms','db_wait_ms','db_query_ms']
    if ('import_records' in event) {
      assert.equal(event.operation,'import')
      assert.ok(Number.isInteger(event.import_records) && event.import_records>=0 && event.import_records<=10000)
      keys.push('import_records')
    }
    assert.deepEqual(Object.keys(event).sort(),keys.sort())
    assert.ok(Object.hasOwn(paths,event['http.route']) && paths[event['http.route']].includes(event.operation))
    assert.match(event.request_id,uuid)
    assert.ok(!ids.has(event.request_id)); ids.add(event.request_id)
    const status = event['http.response.status_code']
    assert.ok(Number.isInteger(status) && status>=200 && status<600)
    assert.equal(event.outcome,status===499?'aborted':status>=500?'error':status>=400?'rejected':'ok')
    assert.ok(['none','denied','limited','conflict','invalid','aborted','database','unavailable','transaction',
      'statement_timeout','lock_timeout','acquire_timeout','driver_timeout'].includes(event['error.type']))
    for (const field of ['duration_ms','db_wait_ms','db_query_ms']) assert.ok(Number.isFinite(event[field]) && event[field]>=0)
    events.push(event)
  }
  assert.ok(events.length,'Missing request logs')
  return events
}

export function correlate(events,operation,id,status,category) {
  const matches = events.filter(e=>e.request_id===id)
  assert.equal(matches.length,1)
  const [event] = matches
  assert.equal(event.operation,operation)
  assert.equal(event['http.response.status_code'],status)
  if (category) assert.equal(event['error.type'],category)
  console.log('Incident',JSON.stringify(event))
  return event
}

async function blocked(admin, n) {
  const end = performance.now()+1500
  do {
    await admin.query("SELECT pg_stat_clear_snapshot()")
    const {rows} = await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND usename='fd_domain' AND cardinality(pg_blocking_pids(pid))>0`)
    if (rows.length===n) return rows.map(row=>row.pid)
  } while (performance.now()<end)
  assert.fail('Expected blocked domain backends: '+n)
}

export async function incidents({root,admin,browser,env,start,login,api,southApi,seller,reviewer,round,capture,session,headers}) {
  const width = round%2 ? 1400 : 390
  const options = { viewport:{width,height:width===390?844:900} }
  const a = await browser.newContext(options), b = await browser.newContext(options)
  a.setDefaultTimeout(9000); b.setDefaultTimeout(9000)
  const workspace = api.split('/').at(-3)
  const db = env.FD_DATABASE
  assert.match(db,/^proof_[a-f0-9]{16}$/)
  const stop = await start(env)
  const seen = []
  const check = (operation,res,status,category) => {
    assert.equal(res.status(),status)
    const id = res.headers()['x-correlation-id']
    assert.match(id,uuid)
    assert.ok(!seen.some(([,prior])=>prior===id),'Repeated incident ID')
    seen.push([operation,id,status,category])
    return id
  }
  const shot = async (tab,name) => { if (round<=2) await capture(tab,name,width) }
  const probe = async (name,status) => {
    const res = await a.request.get(headers.origin+'/api/'+name,{timeout:7500})
    check(name,res,status)
    assert.match(res.headers()['cache-control'],/no-store/)
    assert.equal((await res.body()).length,0)
  }
  const pids = async () => (await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
    AND usename IN ('fd_domain','fd_identity')`)).rows.map(x=>x.pid)
  const kill = async list => {
    assert.ok(list.length)
    for (const pid of list) assert.ok((await admin.query('SELECT pg_terminate_backend($1,1000) AS ok',[pid])).rows[0].ok)
  }
  let stopped = false
  try {
    await admin.query(`TRUNCATE business.follow_up,business.batch,business.receipt,business.decision;
      UPDATE business.period SET revision=1,projected_units=180000 WHERE account_id='Aster Labs' AND projected_units<>195000;
      UPDATE business.offer SET terms_version=1; UPDATE business.account SET policy_version=1`)
    await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'reviewer')`,[workspace,reviewer.id])
    const s = await login(a,seller,width,false), r = await login(b,reviewer,width,false)
    const before = await snapshot(admin)
    const original = await (await a.request.get(api)).json()
    const review = await (await b.request.get(api)).json()
    const usage = await (await b.request.get(southApi)).json()
    assert.deepEqual(usage,{label:'South',account:'Aster Labs',reference:'FD-001',starts:'2026-01-01',units:'195000',access:'usage'})
    const forged = randomUUID()
    const unsafe = {...headers,authorization:`Bearer ${marker}`,'x-correlation-id':forged,'x-request-id':forged,cookie:`test=${marker}`}
    for (const [data,status] of [[`{"${marker}"\n`,400],[marker.repeat(200),413]]) {
      const res = await a.request.post(session,{headers:unsafe,data})
      assert.notEqual(check('login',res,status),forged)
    }
    check('read',await a.request.get(api.replace('FD-001',marker+'%22%0A')),404)
    await probe('live',200); await probe('ready',200)
    for (const [table,role,grant] of [['identity.session','fd_identity','SELECT'],['business.batch','fd_domain','SELECT'],
      ...['decision','receipt','batch','follow_up'].map(name=>['business.'+name,'fd_domain','INSERT'])]) {
      await admin.query(`REVOKE ${grant} ON ${table} FROM ${role}`)
      try { await probe('ready',503) }
      finally { await admin.query(`GRANT ${grant} ON ${table} TO ${role}`) }
      await probe('ready',200)
    }
    const idle = await pids()
    await kill(idle)
    await probe('ready',200)
    const replacement = await pids()
    assert.ok(replacement.length>=2 && replacement.every(pid=>!idle.includes(pid)))
    assert.deepEqual(await (await a.request.get(api)).json(),original)
    const anonymous = await browser.newPage(options)
    await anonymous.goto(s.url())
    await anonymous.getByLabel('Email').fill('pilot@example.invalid')
    await anonymous.getByLabel('Password').fill('synthetic')
    await root.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS false`)
    try {
      await kill(await pids())
      await probe('live',200); await probe('ready',503)
      const page = await r.reload()
      const ref = check('workspace',page,503)
      await r.getByText(ref,{exact:false}).waitFor(); await shot(r,'workspace')
      for (const [tab,name,label] of [[anonymous,'Sign in','login'],[s,'Sign out','logout']]) {
        const response = tab.waitForResponse(session)
        await tab.getByRole('button',{name}).press('Enter')
        const id = check(label,await response,503)
        await tab.getByRole('alert').filter({hasText:id}).waitFor(); await shot(tab,label+'-error')
      }
      assert.equal(await anonymous.getByLabel('Email').inputValue(),'pilot@example.invalid')
    } finally { await root.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`); await anonymous.close() }
    await probe('ready',200)
    check('workspace',await r.reload(),200)
    check('workspace',await s.reload(),200)
    assert.deepEqual(await (await a.request.get(api)).json(),original)
    await admin.query('BEGIN; LOCK TABLE business.offer IN ACCESS EXCLUSIVE MODE')
    try {
      const active = a.request.get(api)
      await kill(await blocked(admin,1))
      check('read',await active,503)
      const held = [a.request.get(api),b.request.get(southApi),b.request.get(api)]
      await blocked(admin,3)
      const [north,south] = await Promise.all([a.request.get(api),b.request.get(southApi),probe('ready',503)])
      for (const res of [north,south]) check('read',res,504,'acquire_timeout')
      for (const res of await Promise.all(held)) check('read',res,504,'lock_timeout')
    } finally { await admin.query('ROLLBACK') }
    assert.deepEqual(await (await a.request.get(api)).json(),original)
    // A checked-out idle slot would escape the transaction count below.
    await admin.query('BEGIN; LOCK TABLE business.offer IN ACCESS EXCLUSIVE MODE')
    const recovered = Promise.all([a.request.get(api),b.request.get(southApi),b.request.get(api)])
    try { assert.equal(new Set(await blocked(admin,3)).size,3) }
    finally { await admin.query('ROLLBACK') }
    for (const [i,res] of (await recovered).entries()) {
      check('read',res,200)
      assert.deepEqual(await res.json(),[original,usage,review][i])
    }
    check('read',await a.request.get(southApi),404)
    assert.deepEqual(await snapshot(admin),before)
    await admin.query(`BEGIN; SELECT FROM business.offer WHERE reference='FD-001' FOR UPDATE`)
    const button = s.getByRole('button',{name:'Submit proposal'})
    const response = s.waitForResponse(api)
    try {
      await button.press('Enter'); await blocked(admin,1)
      assert.ok(await s.getByRole('button',{name:'Saving…'}).isDisabled())
      const id = check('submit',await response,504,'lock_timeout')
      await s.getByRole('status').filter({hasText:id}).waitFor(); await shot(s,'timeout')
    } finally { await admin.query('ROLLBACK') }
    assert.deepEqual(await snapshot(admin),before)
    // Only the read after the successful receipt fails. The next action must be a read.
    await s.route(api,async route=>{
      const response = await route.fetch({maxRetries:0})
      await admin.query('REVOKE SELECT ON business.batch FROM fd_domain')
      await route.fulfill({response})
    },{times:1})
    const saved = s.waitForResponse(res=>res.url()===api && res.request().method()==='POST')
    const refresh = s.waitForResponse(res=>res.url()===api && res.request().method()==='GET')
    try {
      await s.getByRole('button',{name:'Retry request'}).press('Enter')
      check('submit',await saved,200)
      const ref = check('read',await refresh,503)
      await s.getByRole('status').filter({hasText:ref}).waitFor()
      await shot(s,'refresh-failed')
      assert.match(await s.getByRole('status').innerText(),/Saved version 2\..*Refresh/)
      assert.equal(await s.getByRole('button',{name:/Retry request|Submit proposal/}).count(),0)
    } finally { await admin.query('GRANT SELECT ON business.batch TO fd_domain') }
    await s.getByRole('link',{name:'Refresh access and data'}).press('Enter')
    await s.getByText('Pending review').waitFor()
    assert.equal((await admin.query('SELECT FROM business.receipt')).rowCount,1)
    assert.equal((await admin.query(`SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND usename IN ('fd_domain','fd_identity') AND xact_start IS NOT NULL`)).rowCount,0)
    await admin.query('BEGIN; LOCK TABLE business.offer IN ACCESS EXCLUSIVE MODE')
    const last = a.request.get(api)
    let closing
    try {
      await blocked(admin,1)
      closing = stop(); stopped = true
    } finally { await admin.query('ROLLBACK') }
    check('read',await last,200)
    const events = await closing
    for (const args of seen) correlate(events,...args)
    assert.ok(events.some(e=>e.operation==='read' && e.db_query_ms>0 && e.db_wait_ms>0))
    assert.equal((await pids()).length,0)
    console.log('A/B/E/F round',round,'both roles recovered, idle and busy replaced, 3 blocked + 2 queued, nine tables unchanged before retry; one receipt; shutdown drained final read')
  } finally {
    await a.close(); await b.close()
    if (!stopped) await stop()
    await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2',[workspace,reviewer.id])
    await admin.query('DELETE FROM identity.session')
  }
}
