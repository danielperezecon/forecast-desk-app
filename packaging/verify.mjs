import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { disposable, assets } from './demo-test.mjs'

disposable()
const origin = 'http://127.0.0.1:3418'
const path = n => `${n}0000000-0000-4000-8000-00000000000${n}/Aster%20Labs/FD-001`
const north = origin + '/w/' + path(1), south = origin + '/w/' + path(2)
const api = origin + '/api/offers/' + path(1), evidence = origin + '/api/evidence/' + path(1)
const headers = { origin, 'x-desk-request': '1' }
const dir = `${process.env.HOME}/.local/state/forecast-desk`
const marker = readFileSync('app/.env.production', 'utf8').trim()
const passwords = [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')]
const file = `${process.env.RUNNER_TEMP}/passwords`
const digest = value => createHash('sha256').update(value).digest('hex')
let instance = 'local'
const project = () => `fdhost-${process.getuid()}-${instance}`
const privateValues = [marker, ...passwords]
function clean(text) {
  assert.ok(!privateValues.some(value => text.includes(value)), 'Excluded marker or private input found')
}
function run(cmd, args, { fail = false, env = {}, input } = {}) {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    timeout: 480000, env: { ...process.env, FD_INSTANCE: instance, ...env } })
  if (r.error) throw r.error
  clean(r.stdout + r.stderr)
  if (fail) {
    assert.ok(r.status > 0)
    assert.ok(fail.test(r.stderr), 'Expected refusal did not occur: ' + fail)
  } else if (r.status !== 0) {
    // Never echo raw inspection, database results, command arguments or HTTP payloads.
    if (cmd === './bin/fd') console.error(r.stderr.slice(-1800))
    throw Error(`${cmd} ${args[0]} failed: ${r.status}`)
  }
  return r.stdout.trim()
}
const docker = (...args) => run('docker', args)
const service = (name, p = project()) => {
  const id = docker('ps', '-q', '--filter', `label=com.docker.compose.project=${p}`, '--filter', `label=com.docker.compose.service=${name}`)
  assert.match(id, /^[0-9a-f]{12}$/)
  return id
}
const sql = query => run('docker', ['exec', '-i', service('db'), 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'fd_admin', '-d', 'forecast'], { input: query })
function fd(...args) {
  const before = performance.now()
  const out = run('./bin/fd', args)
  console.log(instance, './bin/fd', args[0], 'ms', Math.round(performance.now()-before))
  if (['up','status','provision','restore'].includes(args[0])) assert.ok(out.includes(north) && out.includes(south))
  return out
}
function secrets() {
  const values = ['admin','migrate','FD_DOMAIN_PASSWORD','FD_IDENTITY_PASSWORD','FD_SECRET'].map(name => {
    const path = `${dir}/${instance}/${name}`
    assert.equal(statSync(path).mode & 0o777, 0o600)
    const value = readFileSync(path, 'utf8')
    assert.ok(/^[0-9a-f]{64}$/.test(value) && !privateValues.includes(value))
    return value
  })
  assert.equal(new Set(values).size, 5)
  privateValues.push(...values)
}
function inspect(name, id, port) {
  const state = JSON.parse(docker('inspect', id))[0]
  const { HostConfig: host, Mounts: mounts, NetworkSettings: net } = state
  assert.ok(!host.Privileged && host.NetworkMode !== 'host' && !mounts.some(m => m.Destination.includes('docker.sock')))
  const networks = Object.values(net.Networks)
  assert.equal(networks.length, 1)
  const image = state.Image
  console.log(name, 'Docker image inspect Size bytes', docker('image','inspect','--format','{{.Size}}',image))
  if (name === 'db') {
    assert.deepEqual(host.PortBindings ?? {}, {})
    assert.ok(mounts.some(m => m.Name === `${project()}_data` && m.Destination === '/var/lib/postgresql'))
    assert.equal(sql('SHOW data_directory'), '/var/lib/postgresql/18/docker')
    assert.equal(sql('SHOW password_encryption'), 'scram-sha-256')
    console.log('PG18 data directory, SCRAM and unpublished database verified; database bytes',sql('SELECT pg_database_size(current_database())'))
  } else {
    const uid = docker('exec',id,'id','-u')
    assert.ok(Number(uid)>0 && host.ReadonlyRootfs)
    assert.deepEqual(host.PortBindings, { [`${port}/tcp`]: [{ HostIp:'127.0.0.1', HostPort:String(port) }] })
    assert.equal(docker('port',id,`${port}/tcp`),`127.0.0.1:${port}`)
    const files = mounts.filter(m=>m.Destination.startsWith('/run/secrets/'))
    assert.ok(files.every(m=>!m.RW))
    assert.deepEqual(files.map(m=>m.Destination.split('/').at(-1)).sort(),name==='demo'?[]:['FD_DOMAIN_PASSWORD','FD_IDENTITY_PASSWORD','FD_SECRET'])
    if (name === 'demo') {
      assert.ok(mounts.some(m=>m.Destination==='/state' && m.RW && m.Type==='volume'))
      console.log('SQLite bytes',docker('exec',id,'stat','-c','%s','/state/next-demo.sqlite'))
    } else {
      docker('exec', id, 'sh','-ec',`test ! -e /desk/app && test ! -e /desk/postgres && test ! -e /desk/operator.mjs &&
        test ! -e /desk/reference && test ! -e /desk/apps/hosted/tests && test ! -e /run/secrets/admin &&
        ! grep -rE 'FD-001|X-Demo-Role|Aster Labs|next-demo.sqlite|evt-01|api/v1/actions' .next`)
    }
    console.log(name,'read-only, uid',uid,'127.0.0.1 port',port,'restricted mounts verified')
  }
  logs(id)
  return networks[0].NetworkID
}
function logs(id) {
  const text = docker('logs',id)
  if (id === service('web')) {
    assert.ok(text.includes('"operation":"ready"'))
    assert.ok(!/Aster Labs|@example.invalid|session_token/.test(text))
  }
}
function terminate(id) {
  docker('stop','-t','20',id)
  // Next exits with 128 + SIGTERM after shutdown. Docker escalates to SIGKILL (137) on timeout.
  const state = docker('inspect','--format','{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}',id)
  assert.equal(state,'exited 143 false')
  console.log('SIGTERM: Next exit 143 without forced kill or OOM')
}
function snapshot() {
  const tables = ['business.workspace','business.account','business.period','business.offer','business.decision',
    'business.receipt','business.batch','business.follow_up','permissions.membership','changes.history','identity."user"','identity.account']
  const data = sql(tables.map(t => `SELECT count(*), coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]') FROM ${t} t;`).join('\n'))
  const counts = data.split('\n').map(line=>Number(line.split('|')[0]))
  const acl = sql(`SELECT nspname, relname, relowner::regrole, relrowsecurity, relforcerowsecurity, relkind,
    (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(relacl) x)
    FROM pg_class JOIN pg_namespace n ON n.oid=relnamespace WHERE nspname IN ('identity','business','permissions','changes') ORDER BY 1,2;
    SELECT schemaname,tablename,policyname,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='business' ORDER BY 1,2,3;
    SELECT nspname,nspowner::regrole FROM pg_namespace WHERE nspname IN ('identity','business','permissions','changes') ORDER BY 1;
    SELECT member::regrole,roleid::regrole FROM pg_auth_members WHERE member::regrole::text LIKE 'fd_%' ORDER BY roleid::regrole::text;`)
  assert.equal(sql(`SELECT count(*) FROM pg_class WHERE relnamespace='business'::regnamespace AND relkind='r'
    AND relowner='fd_data_owner'::regrole AND relrowsecurity AND relforcerowsecurity`),'8')
  assert.equal(sql(`SELECT count(*) FROM pg_roles WHERE rolname IN ('fd_domain','fd_identity') AND NOT rolsuper AND NOT rolbypassrls
    AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit AND has_database_privilege(rolname,'forecast','CONNECT')
    AND NOT has_database_privilege(rolname,'forecast','CREATE,TEMP')`),'2')
  console.log('Table counts', counts.join(','), 'memberships', sql('SELECT capability FROM permissions.membership ORDER BY capability').split('\n'),
    'versions',sql('SELECT version FROM business.decision ORDER BY version').split('\n'), '8 forced-RLS tables, restricted logins')
  return { counts, data:digest(data), acl:digest(acl) }
}

const browser = await chromium.launch()
const context = width => browser.newContext({ viewport:{ width,height:width===390?844:930 },timezoneId:'UTC',locale:'en-US' })
async function login(index, width) {
  const ctx = await context(width)
  const tab = await ctx.newPage()
  tab.setDefaultTimeout(10000)
  const response = await tab.goto(north)
  assert.equal(response.status(),401)
  assert.match(response.headers()['content-security-policy'], /script-src 'self' 'nonce-/)
  await assets(tab)
  await tab.getByLabel('Email').fill(`${index?'reviewer':'seller'}@example.invalid`)
  await tab.getByLabel('Password').fill(passwords[index])
  await tab.getByRole('button',{name:'Sign in'}).click()
  await tab.locator('header').getByText(/North/).waitFor()
  const cookies = await ctx.cookies()
  assert.ok(cookies.length===1 && cookies[0].httpOnly && cookies[0].domain==='127.0.0.1' && cookies[0].sameSite==='Lax')
  privateValues.push(cookies[0].value)
  return tab
}
async function restricted(tab) {
  const other = await tab.context().newPage()
  const page = await other.goto(south)
  assert.equal(page.status(),200)
  assert.ok(!/fixedCents|discount|16000000|17000000|fixed offer|actor/i.test(await page.text()))
  const url = `${origin}/api/offers/${path(2)}`
  const spoof = { headers:{'X-Demo-Role':'reviewer','X-Forwarded-Host':'other.invalid'} }
  assert.deepEqual(await (await other.request.get(url,spoof)).json(), { label:'South', account:'Aster Labs', reference:'FD-001',
    starts:'2026-01-01',units:'195000',access:'usage' })
  assert.equal((await other.request.get(url+'/pricing',spoof)).status(),403)
  assert.equal((await other.request.get(`${origin}/api/evidence/${path(2)}/original.json`)).status(),403)
  assert.equal((await tab.reload()).status(),200)
  await other.close()
  console.log('Shared cookie North and South FD-001: redacted HTML and JSON, pricing and export 403')
}
function checkDeliveries(data,ext,ids) {
  // The late flag appears even on baseline rows. Match only event identities.
  const actual = ext==='json' ? JSON.parse(data).rows.map(row=>row.eventId) :
    data.toString().split('\r\n').filter(line=>/^evidence\.rows\.\d+\.eventId,/.test(line))
  assert.deepEqual(actual,ext==='json' ? ids : ids.map((id,i)=>`evidence.rows.${i}.eventId,text:${id}`))
}
async function original(tab) {
  const results = []
  for (const ext of ['json','csv']) {
    const response = await tab.request.get(`${evidence}/original.${ext}`)
    assert.equal(response.status(),200)
    const bytes = await response.body()
    if (ext==='json') {
      const {approval,rows} = JSON.parse(bytes)
      assert.deepEqual([approval.version,approval.snapshot.units,approval.snapshot.fixedCents,rows.length], [3,'180000','17000000',1])
      assert.notEqual(approval.actor,approval.submitter)
    }
    checkDeliveries(bytes,ext,['base'])
    results.push(digest(bytes))
  }
  console.log('Original JSON/CSV SHA-256',results)
  return results
}
async function review(tab, frozen, label) {
  assert.deepEqual(await original(tab),frozen)
  const result = await (await tab.request.get(api)).json()
  assert.deepEqual([result.status,result.units,result.fixedCents,result.comparison.basis.totals.forecast,result.comparison.follow.revision],
    ['Approved','180000','17000000',195000,'3'])
  await tab.reload()
  for (const width of [1400,390]) {
    await tab.setViewportSize({width,height:width===390?844:930})
    await tab.getByText(/View revision 3/).first().waitFor()
    assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await tab.screenshot({path:`artifacts/${label}-${width}.png`,fullPage:true,animations:'disabled'})
  }
  console.log(label,'180000 approved to 195000 projected, $170000 unchanged, follow-up r3')
}
async function journey(seller, reviewer) {
  const base = { version:1,accountId:'Aster Labs',periodStart:'2026-01-01',source:'meter',eventId:'base',
    occurredAt:'2026-01-12T10:00:00Z',receivedAt:'2026-01-12T10:01:00Z',environment:'production',quantity:120000,operation:'usage',target:'' }
  const late = {...base,eventId:'late',occurredAt:'2026-01-18T12:00:00Z',receivedAt:'2026-01-19T12:00:00Z',quantity:10000}
  const id = randomUUID()
  const send = (row, mode, key) => seller.request.post(evidence+'/ndjson',{ data:Buffer.from(JSON.stringify(row)),
    headers:{...headers,'x-confirm-import':'yes','x-period':base.periodStart,'x-request-id':key,'x-import-mode':mode,'content-type':'application/octet-stream'} })
  assert.equal((await send(base,'baseline',randomUUID())).status(),200)
  await seller.reload()
  await seller.getByRole('button',{name:'Submit proposal'}).click()
  await seller.getByText('Saved version 2.').waitFor()
  const {expected} = await (await seller.request.get(api)).json()
  assert.equal((await seller.request.post(api,{ headers:{...headers,'X-Demo-Role':'reviewer'},data:{command:'approve',requestId:randomUUID(),expected} })).status(),403)
  await reviewer.reload()
  await reviewer.getByRole('button',{name:/Approve proposal/}).click()
  await reviewer.getByText('Saved version 3.').waitFor()
  const frozen = await original(reviewer)
  assert.equal((await (await send(late,'append',id)).json()).outcome,'applied')
  assert.deepEqual(await original(reviewer),frozen)
  const before = snapshot()
  assert.deepEqual(before.counts,[2,2,2,2,2,2,2,1,3,4,2,2])
  assert.equal((await (await send(late,'append',id)).json()).outcome,'replayed')
  assert.equal((await send(base,'append',id)).status(),409)
  assert.deepEqual(snapshot(),before)
  await review(reviewer,frozen,'review')
  console.log('Seller approval refused, independent approval v3, late replay inert, changed retry 409')
  return frozen
}

async function runChecks() {
  run('./bin/fd',['up'],{env:{DOCKER_HOST:'tcp://example.invalid:2376'},fail:/default Docker context/})
  docker('compose','up','--build','--wait')
  const demo = service('demo',process.env.COMPOSE_PROJECT_NAME)
  fd('up')
  secrets()
  fd('status')
  assert.equal(docker('ps','-q','--filter',`label=com.docker.compose.project=${project()}`).split('\n').length,2)
  const db = service('db'), web = service('web')
  const network = inspect('web',web,3418)
  assert.equal(inspect('db',db),network)
  assert.notEqual(inspect('demo',demo,3417),network)
  const startup = ['compose','-p',project(),'-f','compose.selfhost.yaml','run','--rm','--no-deps','-T',
    '-e','FD_DATABASE=absent','web']
  run('docker',startup,{fail:/Hosted startup refused/,env:{FD_STATE:`${dir}/local`,FD_UID:String(process.getuid()),
    FD_GID:String(process.getgid()),FD_INSTALL:readFileSync(`${dir}/local/installation`,'utf8')}})
  console.log('Standalone refused a nonexistent database before listening')
  const missing = `${dir}/local/FD_SECRET`
  renameSync(missing,missing+'.saved')
  try { run('./bin/fd',['up'],{fail:/owner-only regular file/}) } finally { renameSync(missing+'.saved',missing) }
  run('flock',[`${dir}/local.lock`,'./bin/fd','up'],{fail:/installation is busy/})
  console.log('Remote Docker, missing secret and concurrent bootstrap refused')
  writeFileSync(file,passwords.join('\n')+'\n',{mode:0o600,flag:'wx'})
  fd('provision',file)
  const populated = snapshot()
  writeFileSync(file,[...passwords].reverse().join('\n')+'\n')
  assert.ok(fd('provision',file).includes('No credentials or memberships changed'))
  unlinkSync(file)
  assert.deepEqual(snapshot(),populated)
  const seller = await login(0,390), reviewer = await login(1,1400)
  await restricted(reviewer)
  const local = await reviewer.context().newPage()
  const demoResponse = await local.goto('http://localhost:3417')
  assert.equal(demoResponse.status(),200)
  assert.ok(!(await demoResponse.request().allHeaders()).cookie)
  assert.equal((await reviewer.context().cookies('http://localhost:3417')).length,0)
  await local.close()
  for (const route of ['/api/v1/review','/api/v1/actions','/compare','/replay','/api/auth/sign-up/email'])
    assert.equal((await seller.request.get(origin+route)).status(),404)
  assert.equal((await seller.request.post(origin+'/api/auth/sign-up/email',{headers,data:{}})).status(),404)
  assert.equal((await seller.request.post(origin+'/api/session',{headers:{...headers,origin:'https://other.invalid'},data:{}})).status(),403)
  assert.equal((await seller.request.post(origin+'/api/session',{headers:{origin},data:{}})).status(),403)
  console.log('Hosted origin and CSRF refusals 403; no signup, demo routes or session cookie on localhost demo')
  const frozen = await journey(seller,reviewer)
  docker('stop',db)
  assert.equal((await fetch(origin+'/api/live')).status,200)
  assert.equal((await fetch(origin+'/api/ready')).status,503)
  for (const command of ['status','provision']) {
    const output = run('./bin/fd',[command],{fail:/Web is not ready/})
    assert.ok(!output.includes(origin))
  }
  docker('start',db)
  for (let i=0; i<30 && (await fetch(origin+'/api/ready')).status!==200; i++) await wait(1000)
  assert.equal((await fetch(origin+'/api/ready')).status,200)
  assert.equal(service('web'),web)
  console.log('DB stopped: live 200, ready 503; same web process recovered to 200')
  sql("DELETE FROM permissions.membership WHERE capability='seller'")
  assert.equal((await seller.request.get(api)).status(),404)
  const saved = snapshot()
  assert.deepEqual(saved.counts,[2,2,2,2,2,2,2,1,2,4,2,2])
  assert.ok(Number(sql('SELECT count(*) FROM identity.session'))>=2)
  const backup = fd('backup')
  assert.equal(statSync(backup).mode & 0o777,0o600)
  console.log('Protected custom backup bytes',statSync(backup).size)
  run('./bin/fd',['restore',backup],{fail:/new FD_INSTANCE/})
  run('./bin/fd',['restore',backup],{env:{FD_INSTANCE:'restored'},fail:/Port 3418 busy/})
  assert.ok(!existsSync(`${dir}/restored`))
  console.log('Busy port refused without consuming the restore instance')
  logs(web); logs(db); logs(demo)
  terminate(demo); terminate(web)
  let unsafe
  sql('ALTER TABLE business.offer NO FORCE ROW LEVEL SECURITY')
  try { unsafe = fd('backup') } finally { sql('ALTER TABLE business.offer FORCE ROW LEVEL SECURITY') }
  docker('compose','down')
  fd('stop')
  assert.ok(fd('up').includes('Applied migrations: 0'))
  assert.notEqual(service('web'),web)
  assert.notEqual(service('db'),db)
  assert.deepEqual(snapshot(),saved)
  await review(reviewer,frozen,'restart')
  assert.equal((await seller.request.get(api)).status(),404)

  // Inject one unapplied migration in this disposable extraction, never the tracked tree or applied prefix.
  const extra = 'postgres/migrations/005_failure.sql'
  const rules = readFileSync('.dockerignore')
  writeFileSync(extra,'SET LOCAL ROLE fd_data_owner; CREATE TABLE business.rollback_probe(id integer); SELECT 1/0;', {flag:'wx'})
  writeFileSync('.dockerignore',rules.toString()+`!${extra}\n`)
  try {
    run('./bin/fd',['up'],{ fail:/Migration rolled back: SQLSTATE 22012/ })
    assert.equal(docker('ps','-q','--filter',`label=com.docker.compose.project=${project()}`,'--filter','label=com.docker.compose.service=web'),'')
    assert.equal(sql("SELECT to_regclass('business.rollback_probe') IS NULL"),'t')
    assert.deepEqual(snapshot(),saved)
  } finally { unlinkSync(extra); writeFileSync('.dockerignore',rules) }
  console.log('Failed migration: no stale web, DDL and data/history rollback confirmed')
  fd('stop')
  function quarantined() {
    assert.ok(existsSync(`${dir}/${instance}/restoring`))
    run('./bin/fd',['up'],{fail:/Incomplete or mismatched installation/})
    assert.equal(docker('ps','-q','--filter',`label=com.docker.compose.project=${project()}`,'--filter','label=com.docker.compose.service=web'),'')
    fd('stop')
  }
  instance='unforced'
  run('./bin/fd',['restore',unsafe],{fail:/Database permission verification failed/})
  assert.equal(sql("SELECT relforcerowsecurity FROM pg_class WHERE oid='business.offer'::regclass"),'f')
  quarantined()
  console.log('Restore refused missing forced RLS before web startup')
  instance='unhealthy'
  const compose = readFileSync('compose.selfhost.yaml','utf8')
  try {
    writeFileSync('compose.selfhost.yaml',compose.replace(/test: \["CMD", "node".*\n/, 'test: ["CMD", "node", "-e", "process.exit(1)"]\n').replace('retries: 15','retries: 1'))
    run('./bin/fd',['restore',backup],{fail:/Web failed/})
    quarantined()
  } finally { writeFileSync('compose.selfhost.yaml',compose) }
  console.log('Unhealthy restored web stopped and instance quarantined')
  instance='broken'
  writeFileSync(file,readFileSync(backup).subarray(0,128),{mode:0o600,flag:'wx'})
  run('./bin/fd',['restore',file],{fail:/Restore failed/})
  quarantined()
  unlinkSync(file)
  console.log('Truncated backup refused; failed restore quarantined without web')
  instance='restored'
  fd('restore',backup)
  secrets()
  assert.notEqual(inspect('db',service('db')),network)
  assert.deepEqual(snapshot(),saved)
  assert.equal(sql('SELECT count(*) FROM identity.session'),'0')
  assert.equal((await reviewer.request.get(api)).status(),401)
  assert.equal((await seller.request.get(api)).status(),401)
  const restored = await login(1,390)
  await restricted(restored)
  await review(restored,frozen,'restored')
  const denied = await context(1400)
  assert.equal((await denied.request.post(origin+'/api/session',{headers,data:{email:'seller@example.invalid',password:passwords[0]}})).status(),204)
  assert.equal((await denied.request.get(api)).status(),404)
  await restored.getByRole('button',{name:'Sign out'}).click()
  await restored.getByRole('button',{name:'Sign in'}).waitFor()
  assert.equal((await restored.request.get(api)).status(),401)
  console.log('Restored: new secrets, prior sessions 401, revoked seller 404, fresh login, logout 401; source retained')
  fd('stop')
  instance='local'
  fd('up')
  assert.deepEqual(snapshot(),saved)
  await review(reviewer,frozen,'source')
  renameSync(missing,missing+'.saved')
  try { fd('stop') } finally { renameSync(missing+'.saved',missing) }
  assert.equal(docker('ps','-q','--filter',`label=com.docker.compose.project=${project()}`),'')
  assert.equal(docker('volume','inspect','--format','{{.Name}}',`${project()}_data`),`${project()}_data`)
  console.log('Stop without session secret retained the verified source volume')
}
// The README must work without the API fixtures or fault injections above.
async function walkthrough() {
  const shot = (tab,name) => tab.screenshot({path:`artifacts/guide-${name}.png`,animations:'disabled',fullPage:true})
  const button = (tab,name) => tab.getByRole('button',{name})
  const compose = (...args) => run('docker',['compose',...args],{env:{COMPOSE_PROJECT_NAME:`guide-${process.env.GITHUB_RUN_ID}`}})
  compose('up','--build','--wait')
  const demo = await (await context(1400)).newPage()
  await demo.goto('http://localhost:3417')
  await button(demo,'Submit for review').click()
  await demo.getByTestId('version').and(demo.getByText('v2',{exact:true})).waitFor()
  await demo.getByRole('combobox').selectOption('reviewer')
  await button(demo,'Record late event').click()
  const checkDraft = async () => {
    await demo.getByTestId('version').and(demo.getByText('v3',{exact:true})).waitFor()
    for (const [id,value] of [['stage','Draft'],['quote','$170,000'],['forecast','195,000']])
      assert.equal(await demo.getByTestId(id).textContent(),value)
  }
  await checkDraft()
  await shot(demo,'demo')
  compose('down')
  compose('up','--build','--wait')
  await demo.reload()
  await checkDraft()
  await demo.context().close()
  compose('down')
  console.log('README localhost demo retained draft v3, 195000 and $170000 across down/up')

  instance='guide'
  fd('up')
  secrets()
  assert.equal(statSync(`${dir}/${instance}`).mode & 0o777,0o700)
  writeFileSync(file,passwords.join('\n')+'\n',{mode:0o600,flag:'wx'})
  try { fd('provision',file) } finally { unlinkSync(file) }
  fd('status')
  const seller = await login(0,1400), reviewer = await login(1,1400)
  async function importSample(name,mode) {
    await seller.getByText('Import synthetic usage',{exact:true}).click()
    await seller.locator('input[type=file]').setInputFiles(`docs/samples/${name}.ndjson`)
    await seller.getByText(/Local preview only/).waitFor()
    await seller.getByLabel('Account and period').selectOption({label:'Aster Labs · 2026-01-01'})
    await seller.getByText(mode).waitFor()
    await shot(seller,name)
    const load = seller.waitForEvent('load')
    await button(seller,'Confirm import').click()
    await load
    await seller.getByText('Import saved.',{exact:false}).waitFor()
  }
  async function downloads(tab,label,original) {
    await button(tab,'Export evidence').click()
    const bytes = []
    for (const type of original ? ['original','current'] : ['original']) {
      for (const [i,ext] of ['json','csv'].entries()) {
        const pending = tab.waitForEvent('download')
        await tab.getByRole('link',{name:new RegExp(`^${type} ${ext} `,'i')}).click()
        const download = await pending
        assert.equal(download.suggestedFilename(),`${type}.${ext}`)
        const data = readFileSync(await download.path())
        await download.delete()
        if (type==='original') {
          if (original) assert.ok(data.equals(original[i]),`Original ${ext} changed`)
          bytes.push(data)
        } else {
          assert.ok(!data.equals(original[i]))
          checkDeliveries(data,ext,['base','late'])
          if (!i) {
            const {rows,current} = JSON.parse(data)
            assert.deepEqual([rows.length,current.revision,current.basis.totals.forecast],[2,'3',195000])
          }
        }
      }
    }
    await shot(tab,label)
    await button(tab,'Close').click()
    console.log('README',label,'original JSON/CSV SHA-256',bytes.map(digest).join(' '))
    return bytes
  }
  await importSample('base',/Complete baseline · viewed/)
  await shot(seller,'submit')
  await button(seller,'Submit proposal').click()
  await seller.getByText('Saved version 2.').waitFor()
  await reviewer.reload()
  await button(reviewer,/Approve proposal/).waitFor()
  await shot(reviewer,'approve')
  await button(reviewer,/Approve proposal/).click()
  await reviewer.getByText('Saved version 3.').waitFor()
  const frozen = await downloads(reviewer,'original')
  assert.deepEqual(frozen.map(digest),await original(reviewer))
  await seller.reload()
  await seller.screencast.start({path:'artifacts/guide-import.webm',size:{width:1400,height:930}})
  await importSample('late',/Append · viewed/)
  await seller.screencast.stop()
  await review(reviewer,frozen.map(digest),'guide-review')
  await reviewer.setViewportSize({width:1400,height:930})
  await reviewer.screencast.start({path:'artifacts/guide-history.webm',size:{width:1400,height:930}})
  await button(reviewer,/View revision 3/).click()
  await reviewer.locator('#batch-3').getByText('meter / late').waitFor()
  assert.equal(await reviewer.locator('li[data-trigger=true]').count(),1)
  await shot(reviewer,'history')
  await button(reviewer,'Return to review').click()
  await reviewer.screencast.stop()
  await downloads(reviewer,'current',frozen)
  const backup = fd('backup')
  assert.equal(statSync(backup).mode & 0o777,0o600)
  fd('stop')
  instance='guide-restored'
  fd('restore',backup)
  fd('status')
  for (const tab of [seller,reviewer]) assert.equal((await tab.request.get(api)).status(),401)
  const restored = await login(1,1400)
  await downloads(restored,'recovered',frozen)
  await review(restored,frozen.map(digest),'guide-restored')
  fd('stop')
  instance='guide'
  fd('up')
  await review(reviewer,frozen.map(digest),'guide-source')
  fd('stop')
  console.log('README protected input, two file controls, one meter / late link, current differs, both old sessions 401, original bytes retained, source restarted and stopped')
}
try { await runChecks(); await walkthrough() } finally { await browser.close() }
