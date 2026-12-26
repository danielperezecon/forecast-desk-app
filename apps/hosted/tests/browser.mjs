import { profile, layers } from './profile.mjs'
import { incidents, inspect } from './operations.mjs'
import { corrections, benchmark } from './corrections.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { Pool } from 'pg'
import { chromium } from 'playwright'
import { config, connect, fresh, provision } from '../../../postgres/fixture.ts'

const origin = 'http://127.0.0.1:3418'
const command = ['node_modules/next/dist/bin/next', 'start', 'apps/hosted', '-H', '127.0.0.1', '-p', '3418']
const build = 'apps/hosted/.next'
const buildId = readFileSync(`${build}/BUILD_ID`, 'utf8').trim()
const secret = () => randomBytes(32).toString('hex')
const A = randomUUID(), B = randomUUID()
const path = id => `${id}/Aster%20Labs/FD-001`
const page = id => `${origin}/w/${path(id)}`
const api = id => `${origin}/api/offers/${path(id)}`
const data = id => `${origin}/_next/data/${buildId}/w/${path(id)}.json`
const session = `${origin}/api/session`
const headers = { origin, 'x-desk-request': '1', 'content-type': 'application/json' }
const expected = { account: 'Aster Labs', reference: 'FD-001', starts: '2026-01-01' }
const south = { ...expected, label: 'South', units: '195000', access: 'usage' }
const north = { ...expected, label: 'North', units: '180000', access: 'reviewer', fixedCents: '17000000' }
const privateTerms = /fixedCents|fixed_cents|discount|audit|actor|notes|16000000|17000000|1[67]0,000|\$1[67]0000|fixed offer/i

function environment(name) {
  // The server inherits neither the workflow environment nor a setup credential.
  return { PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
    FD_DATABASE: name, FD_DATABASE_PORT: process.env.FD_TEST_PORT, FD_ORIGIN: origin,
    FD_SECRET: secret(), FD_DOMAIN_PASSWORD: config(name, 'fd_domain').password,
    FD_IDENTITY_PASSWORD: config(name, 'fd_identity').password }
}

function checkBuild(forbidden) {
  const routes = JSON.parse(readFileSync(`${build}/server/pages-manifest.json`, 'utf8'))
  assert.deepEqual(Object.keys(routes).filter(p => !p.startsWith('/_')).sort(),
    ['/404', '/api/evidence/[...path]', '/api/live', '/api/offers/[...path]', '/api/ready', '/api/session', '/w/[...path]'])
  for (const dir of ['server', 'static']) {
    const root = join(build, dir)
    for (const file of readdirSync(root, { recursive: true })) {
      const target = join(root, file)
      if (!statSync(target).isFile()) continue
      assert.doesNotMatch(file, /sqlite|\.env|fixture|browser\.mjs/)
      const text = readFileSync(target, 'utf8')
      assert.doesNotMatch(text, /X-Demo-Role|demo\.sqlite|FD-001|Aster Labs|@example\.invalid|api\/v1\/actions/i)
      assert.ok(!forbidden.some(value => text.includes(value)), 'Private value in build')
    }
  }
  console.log('Only hosted routes and clean server and client artifacts')
}

function checkStartup(env) {
  function rejected(copy, label, expected = /Invalid hosted configuration/) {
    const result = spawnSync(process.execPath, command.with(-1, '0'), { env: copy, timeout: 10000, encoding: 'utf8' })
    assert.equal(result.status, 1, label)
    assert.match(result.stderr, expected, label)
  }
  for (const key of ['FD_ORIGIN', 'FD_SECRET', 'FD_DATABASE', 'FD_DATABASE_PORT', 'FD_DOMAIN_PASSWORD', 'FD_IDENTITY_PASSWORD']) {
    const copy = { ...env }
    delete copy[key]
    rejected(copy, key)
  }
  for (const value of [' '.repeat(64), secret().slice(0, 32), secret() + 'a']) {
    rejected({ ...env, FD_SECRET: value }, 'Malformed secret')
  }
  rejected({ ...env, FD_DATABASE: `missing_${randomUUID()}` }, 'Missing database', /Hosted database unavailable/)
  console.log('Startup refused six missing settings, blank, short and odd-length secrets and a nonexistent database')
}

async function populateLegacy(admin) {
  await admin.query(`INSERT INTO business.workspace VALUES ($1,'North'),($2,'South')`, [A,B])
  await admin.query(`INSERT INTO business.account VALUES ($1,'Aster Labs'),($2,'Aster Labs'),($1,'Birch')`, [A,B])
  await admin.query(`INSERT INTO business.period VALUES ($1,'Aster Labs','2026-01-01',1,180000),
    ($2,'Aster Labs','2026-01-01',2,195000),($1,'Birch','2026-01-01',1,140000)`, [A,B])
  await admin.query(`INSERT INTO business.offer VALUES ($1,'Aster Labs','2026-01-01','FD-001',17000000),
    ($2,'Aster Labs','2026-01-01','FD-001',16000000),($1,'Birch','2026-01-01','FD-001',9000000)`, [A,B])
}

async function identities(admin, name) {
  const database = new Pool({ ...config(name, 'fd_fixture'), options: '-c search_path=identity,pg_catalog,pg_temp' })
  try {
    const plan = await getMigrations({ database })
    assert.equal((await plan.compileMigrations()).trim(), ';')
    assert.deepEqual(plan.schemaProblems, [])
    const setup = betterAuth({ database, secret: secret(), baseURL: origin, telemetry: { enabled: false },
      emailAndPassword: { enabled: true, autoSignIn: false } })
    async function create(name) {
      const credentials = { email: `${name}@example.invalid`, password: secret() }
      const { user } = await setup.api.signUpEmail({ body: { ...credentials, name } })
      return { id: user.id, credentials }
    }
    const reviewer = await create('reviewer'), seller = await create('seller')
    await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'seller'),
      ($3,'Aster Labs',$4,'usage'),($1,'Birch',$2,'seller')`, [A,seller.id,B,reviewer.id])
    console.log('Better Auth schema diff empty; provisioned two isolated identities')
    return { reviewer, seller }
  } finally {
    await database.end()
  }
}

const privateValues = []
async function start(env) {
  const server = spawn(process.execPath, command, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  server.stdout.setEncoding('utf8').on('data', chunk=>{ stdout+=chunk })
  server.stderr.setEncoding('utf8').on('data', chunk=>{ stderr+=chunk })
  const exit = once(server, 'close')
  const stop = async () => {
    if (server.exitCode === null && !server.signalCode) server.kill('SIGTERM')
    await exit
    return inspect(stdout+'\n'+stderr,[env.FD_DATABASE,env.FD_SECRET,env.FD_DOMAIN_PASSWORD,env.FD_IDENTITY_PASSWORD,...privateValues])
  }
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Next did not start')), 20000)
      server.stdout.on('data', chunk => {
        if (/Ready in|Ready on/i.test(chunk.toString())) { clearTimeout(timer); resolve() }
      })
      exit.then(() => { clearTimeout(timer); reject(Error('Next exited')) })
    })
    return stop
  } catch (error) {
    await stop()
    throw error
  }
}

async function capture(tab, name, width) {
  assert.ok(await tab.evaluate(() => [...document.querySelectorAll('main,article,form')]
    .every(el => el.scrollWidth <= el.clientWidth)))
  await tab.screenshot({ path: `artifacts/hosted/${name}-${width}.png`, animations: 'disabled', fullPage: true })
}

async function login(context, who, width, record) {
  const tab = await context.newPage()
  assert.equal((await tab.goto(page(A))).status(), 401)
  const sign = tab.getByRole('button', { name: 'Sign in' })
  await sign.waitFor()
  if (record) await capture(tab, 'login', width)
  await tab.getByLabel('Email').fill(who.credentials.email)
  await tab.getByLabel('Password').fill(who.credentials.password)
  const response = tab.waitForResponse(session)
  await sign.click()
  assert.equal((await response).status(), 204)
  await tab.locator('header').getByText('North', { exact: false }).waitFor()
  const cookies = await context.cookies()
  assert.ok(cookies.length === 1 && cookies[0].httpOnly && cookies[0].sameSite === 'Lax' &&
    cookies[0].name.endsWith('session_token') && cookies[0].domain === '127.0.0.1')
  privateValues.push(cookies[0].value,cookies[0].value.split('.')[0])
  return tab
}

async function readJson(context, url, status, value, headers = {}) {
  const response = await context.request.get(url, { headers })
  assert.equal(response.status(), status)
  assert.match(response.headers()['cache-control'], /no-store/)
  assert.deepEqual(await response.json(), value)
}

async function southOnly(context, tab, reviewer) {
  const html = await tab.goto(page(B))
  assert.equal(html.status(), 200)
  assert.match(html.headers()['cache-control'], /no-store/)
  const raw = await html.text()
  assert.doesNotMatch(raw, privateTerms)
  assert.ok(!raw.includes(reviewer.id) && !raw.includes(reviewer.credentials.email))
  const props = { status: 200, offer: south }
  assert.deepEqual(await tab.evaluate(() => window.__NEXT_DATA__.props.pageProps), props)
  await tab.getByText('195,000 units').waitFor()
  await readJson(context, api(B), 200, south, { 'X-Demo-Role': 'reviewer', 'X-User': 'seller',
    'X-Workspace': A, 'X-Forwarded-Host': 'other.invalid' })
  const payload = await context.request.get(data(B))
  assert.equal(payload.status(), 200)
  assert.doesNotMatch(await payload.text(), privateTerms)
  assert.deepEqual((await payload.json()).pageProps, props)
}

async function probes(context) {
  const request = context.request
  for (const route of ['/api/v1/review','/api/v1/actions','/compare','/replay','/api/auth/get-session']) {
    assert.equal((await request.get(origin + route)).status(), 404)
  }
  for (const route of ['/api/auth/sign-up/email','/api/v1/actions']) {
    assert.equal((await request.post(origin + route, { headers, data: {} })).status(), 404)
  }
  const post = (values, data = {}) => request.post(session, { headers: values, data })
  assert.equal((await post({ ...headers, origin: 'https://other.invalid' })).status(), 403)
  assert.equal((await post({ ...headers, 'x-desk-request': '' })).status(), 403)
  assert.equal((await post({ ...headers, 'content-type': 'text/plain' }, '{}')).status(), 415)
  assert.equal((await post(headers, { password: 'a'.repeat(2100) })).status(), 413)
  assert.equal((await post(headers, { email: 'reviewer@example.invalid', password: 'wrong-password' })).status(), 401)
  for (let i = 0; i < 11; i++) {
    const result = await post(headers)
    if (result.status() === 429) return
    assert.equal(result.status(), 400)
  }
  assert.fail('Login rate limit missing')
}

async function round(browser, admin, env, reviewer, seller, number) {
  checkStartup(env)
  const stop = await start(env)
  const contexts = []
  try {
    for (const width of [1400, 390]) {
      const opts = { viewport: { width, height: width === 390 ? 844 : 900 } }
      const shared = await browser.newContext(opts), other = await browser.newContext(opts)
      contexts.push(shared, other)
      shared.setDefaultTimeout(8000)
      other.setDefaultTimeout(8000)
      await admin.query(`TRUNCATE business.follow_up, business.batch, business.receipt, business.decision;
        UPDATE business.period SET revision=1 WHERE account_id='Aster Labs' AND projected_units=180000;
        UPDATE business.offer SET terms_version=1;
        UPDATE business.account SET policy_version=1`)

      await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'reviewer')`, [A,reviewer.id])
      await readJson(shared, api(A), 401, null, { 'X-Demo-Role': 'reviewer' })
      const a = await login(shared, reviewer, width, number === 1)
      await a.getByText('$170,000.00').waitFor()
      if (number === 1) await capture(a, 'reviewer', width)
      const b = await shared.newPage()
      if (number === 1 && width === 1400) {
        await admin.query(`UPDATE permissions.membership SET capability='reviewer' WHERE workspace_id=$1`, [B])
        await assert.rejects(southOnly(shared, b, reviewer), error =>
          error instanceof assert.AssertionError && error.operator === 'doesNotMatch' && error.actual.includes('16000000'))
        await admin.query(`UPDATE permissions.membership SET capability='usage' WHERE workspace_id=$1`, [B])
        console.log('Negative control: incorrect reviewer grant failed the raw HTML check on hidden 16000000 cents')
      }
      await southOnly(shared, b, reviewer)
      if (number === 1) await capture(b, 'usage', width)
      if (number === 1 && width === 1400) {
        await admin.query(`UPDATE business.offer SET fixed_cents=1 WHERE workspace_id=$1 AND account_id='Aster Labs'`,[A])
        await assert.rejects(draft(shared,api(A),north), error => error instanceof assert.AssertionError &&
          error.actual?.status === 'Terms unavailable' && error.actual.fixedCents === '17000000')
        await admin.query(`UPDATE business.offer SET fixed_cents=17000000 WHERE workspace_id=$1 AND account_id='Aster Labs'`,[A])
        console.log('Negative control: inconsistent stored price rejected by draft check; server still calculated 17000000 cents')
      }
      await draft(shared, api(A), north)
      await draft(shared, `${api(A)}/pricing`, north)
      await readJson(shared, `${api(B)}/pricing`, 403, null)
      await readJson(shared, api(A).replace('Aster%20Labs','Birch'), 404, null)
      await readJson(shared, api(B).replace('FD-001','FD-002'), 404, null)
      await readJson(shared, api(randomUUID()), 404, null)
      const sellerTab = await login(other, seller, width, false)
      await draft(other, api(A), { ...north, access: 'seller' })
      await readJson(other, api(B), 404, null, { 'X-User': reviewer.id })
      const legacyUrl = api(A).replace('Aster%20Labs','Birch')
      const legacy = await (await other.request.get(legacyUrl)).json()
      assert.equal(legacy.fixedCents,'9000000')
      assert.equal(legacy.status,'Terms unavailable')
      assert.equal(legacy.action,null)
      const unavailable = await post(other,legacyUrl,{ command: 'submit', requestId: randomUUID(), expected: legacy.expected },409)
      assert.equal((await unavailable.json()).refresh,true)
      console.log('Populated upgrade: Birch price 9000000 retained without a discount or action, command 409')
      const sessions = (await admin.query('SELECT "userId", token FROM identity.session')).rows
      assert.deepEqual(sessions.map(s => s.userId).sort(), [seller.id, reviewer.id].sort())
      if (number === 1 && width === 1400) checkBuild([env.FD_SECRET, env.FD_DOMAIN_PASSWORD,
        env.FD_IDENTITY_PASSWORD, reviewer.credentials.password, seller.credentials.password,
        ...sessions.map(s => s.token)])
      const approval = await workflow(admin, a, sellerTab, reviewer, seller, width, number)
      await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2', [A,reviewer.id])
      await post(shared, api(A), approval, 404)
      const refreshed = a.waitForResponse(a.url())
      await a.getByRole('link', { name: 'Refresh access and data' }).click()
      assert.equal((await refreshed).status(), 404)
      await a.getByText('Not found', { exact: true }).waitFor()
      if (number === 1) await capture(a, 'revoked', width)
      await readJson(shared, api(A), 404, null)
      await readJson(shared, api(B), 200, south)
      await admin.query('DELETE FROM identity.session WHERE "userId"=$1', [seller.id])
      await readJson(other, api(A), 401, null)
      const saved = await shared.cookies()
      const logout = b.waitForResponse(session)
      await b.getByRole('button', { name: 'Sign out' }).click()
      assert.equal((await logout).status(), 204)
      await b.getByRole('button', { name: 'Sign in' }).waitFor()
      assert.equal((await admin.query('SELECT * FROM identity.session')).rowCount, 0)
      await shared.addCookies(saved)
      await post(shared, api(A), approval, 401)
      await readJson(shared, api(B), 401, null)
      console.log('Round', number, width, 'two sessions; North reviewer 17000000, South usage 195000 only in HTML, page data and API; pricing 403, hidden 404, revoked tab 404, sessions revoked and logged out 401')
    }
    await probes(contexts[0])
    console.log('Round', number, 'signup and demo 404, origin and CSRF 403, type 415, size 413, wrong password 401, rate 429')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
    await stop()
  }
  await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'reviewer')`, [A,reviewer.id])
  const restart = await start(env)
  const freshSession = await browser.newContext()
  try {
    const reopened = await login(freshSession,reviewer,1400,false)
    await reopened.getByText('Approved', { exact: true }).waitFor()
    assert.equal(await reopened.locator('summary').count(),3)
    console.log('Round',number,'new session after logout and restart: approved v4 and three audit entries')
  } finally {
    await freshSession.close()
    await restart()
    await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2', [A,reviewer.id])
    await admin.query('DELETE FROM identity.session')
  }
}

// The same signed-in person must see different fields on identical references,
// and an open tab must lose access on the first read after revocation.
test('Compiled workspace reads use current membership and database sessions', async () => {
  const root = await connect('fd_disposable', 'fd_fixture')
  try {
    await provision(root)
    const { name, admin } = await fresh(root, populateLegacy)
    try {
      const { reviewer, seller } = await identities(admin, name)
      privateValues.push(reviewer.credentials.password,seller.credentials.password,reviewer.id,seller.id,A,B)
      const browser = await chromium.launch()
      try {
        console.log('Chromium', browser.version())
        mkdirSync('artifacts/hosted', { recursive: true })
        for (let round=1;round<=10;round++) await incidents({root,browser,admin,start,login,api:api(A),southApi:api(B),
          seller,reviewer,round,capture,session,headers,env:environment(name)})
        for (let i = 1; i <= 10; i++) await round(browser, admin, environment(name), reviewer, seller, i)
        await admin.query(`UPDATE identity."user" SET name='=1+2' WHERE id=$1`,[reviewer.id])
        const control = await connect(name,'fd_fixture')
        const inputs = { browser,admin,start,login,reviewer,seller,capture,control,api:api(A),
          url:api(A).replace('/offers/','/evidence/'),south:api(B).replace('/offers/','/evidence/') }
        try {
          for (let round=1;round<=20;round++) await corrections({ ...inputs,round,env:environment(name) })
          await profile({ ...inputs,env:environment(name) })
          for (const n of [1000,10000]) await benchmark({ ...inputs,n,layers,env:environment(name) })
        } finally { await control.end() }
        for (const [command,values] of Object.entries(samples)) {
          values.sort((a,b) => a-b)
          assert.equal(values.length,20)
          console.log(command, 'loopback POST through response body, ms, nearest rank n=20 errors=0',
            'p50',values[9], 'p95',values[18], 'samples', JSON.stringify(values))
        }
      } finally {
        await browser.close()
      }
    } finally {
      await admin.end()
    }
  } finally {
    await root.end()
  }
})

const samples = { submit: [], approve: [] }
async function draft(context, url, base) {
  const response = await context.request.get(url)
  assert.equal(response.status(),200)
  assert.match(response.headers()['cache-control'], /no-store/)
  const { expected, ...offer } = await response.json()
  assert.deepEqual(offer, { ...base, status: 'Draft', action: base.access === 'seller' ? 'submit' : null,
    revision: '1', policy: 1, terms: 1, discount: 1500, commitment: 200000, currency: 'USD',
    listCents: 20000000, discountLimit: 1000, utilizationFloor: 8000, utilization: 9000,
    history: [], ownSubmission: false })
  assert.match(expected.fingerprint,/^[a-f0-9]{64}$/)
  assert.deepEqual({ ...expected, fingerprint: null }, { version: 1, terms: 1, policy: 1, revision: '1', fingerprint: null })
}

async function post(context, url, data, status, extra = {}) {
  const result = await context.request.post(url, { headers: { ...headers, ...extra }, data })
  assert.equal(result.status(),status)
  assert.match(result.headers()['cache-control'],/no-store/)
  return result
}

// A dropped acknowledgement must exercise the same signed-in UI request, not
// a second approval or a synthetic service response.
async function workflow(admin, a, sellerTab, reviewer, seller, width, number) {
  const shared = a.context(), other = sellerTab.context()
  const role = (who,value) => admin.query(`UPDATE permissions.membership SET capability=$3
    WHERE workspace_id=$1 AND actor=$2`,[A,who.id,value])
  const commandLabel = name => name === 'Approve proposal' ? 'Approve proposal · $170,000.00' : name
  const key = async (tab, name) => {
    const button = tab.getByRole('button', { name: commandLabel(name), exact: true })
    await button.focus()
    await button.press('Enter')
  }
  const shot = async (tab,name) => {
    if (number === 1) {
      await tab.evaluate(() => window.scrollTo(0,0))
      await capture(tab,name,width)
    }
  }
  const send = async (tab,command,name) => {
    let body
    await tab.route(api(A), async route => {
      body = route.request().postDataJSON()
      const start = performance.now()
      const response = await route.fetch({ maxRetries: 0 })
      const result = await response.json()
      const elapsed = performance.now() - start
      assert.equal(response.status(),200)
      assert.deepEqual(result, { status: 200, command, outcome: 'applied', version: command === 'submit' ? 2 : 4 })
      samples[command].push(Number(elapsed.toFixed(2)))
      if (command === 'approve') await route.abort('connectionreset')
      else await route.fulfill({ response })
    }, { times: 1 })
    await key(tab,name)
    await tab.getByText(command === 'submit' ? 'Saved version 2.' : /Could not confirm/).waitFor()
    return body
  }
  if (width === 390) await sellerTab.goto(`${page(A)}/pricing`)
  await shot(sellerTab,'seller')
  await admin.query('UPDATE business.period SET revision=2 WHERE workspace_id=$1 AND account_id=$2',[A,expected.account])
  await key(sellerTab,'Submit proposal')
  await sellerTab.getByText(/Evidence changed/).waitFor()
  await shot(sellerTab,'stale')
  const draftReview = await (await shared.request.get(api(A))).json()
  await sellerTab.getByRole('link',{ name: 'Refresh access and data' }).press('Enter')
  await sellerTab.getByRole('button',{ name: 'Submit proposal' }).waitFor()
  await sellerTab.getByText(/^Evidence r2 ·/).waitFor()
  const submission = await send(sellerTab,'submit','Submit proposal')
  const replay = await post(other,api(A),submission,200)
  assert.deepEqual(await replay.json(), { status: 200, command: 'submit', outcome: 'replayed', version: 2 })
  const mixed = await post(shared, api(A), { command: 'approve', requestId: randomUUID(),
    expected: { ...draftReview.expected, version: 2 } },409)
  assert.equal((await mixed.json()).refresh,true)
  if (width === 390) await a.goto(`${page(A)}/pricing`)
  else await a.reload()
  await a.getByText('Pending review').waitFor()
  await a.getByText('v2 · Submitted by seller').waitFor()
  await shot(a,'pending')
  const view = await (await shared.request.get(api(A))).json()
  const approve = { command: 'approve', requestId: randomUUID(), expected: view.expected }
  await post(shared,api(B),approve,403, { 'x-demo-role':'reviewer' })
  await post(shared,api(A).replace('Aster%20Labs','Birch'),approve,404)
  await post(shared,api(A),{ ...approve, fixedCents: 1 },400)
  await post(shared,api(A),approve,403,{ origin: 'https://other.invalid' })
  await post(shared,api(A),approve,403,{ 'x-desk-request':'' })
  await role(seller,'reviewer')
  const self = await (await other.request.get(api(A))).json()
  assert.equal(self.action,null)
  await post(other,api(A),{ ...approve, expected: self.expected },403)
  await role(seller,'admin')
  await post(other,api(A),approve,403)
  await readJson(other,api(A),403,null)
  await role(seller,'seller')
  for (const [field,table,column,reason] of [['terms','offer','terms_version','Terms'],
    ['revision','period','revision','Evidence'],['policy','account','policy_version','Policy']]) {
    const change = value => admin.query(`UPDATE business.${table} SET ${column}=$2 WHERE workspace_id=$1 AND account_id='Aster Labs'`,[A,value])
    await change(field === 'revision' ? 3 : 2)
    const stale = await post(shared,api(A),approve,409)
    const conflict = await stale.json()
    assert.equal(conflict.refresh,true)
    assert.ok(conflict.message.includes(reason),field)
  }
  await key(a,'Approve proposal')
  await a.getByText(/Terms, Policy, Evidence changed/).waitFor()
  await a.getByRole('link',{ name: 'Refresh access and data' }).press('Enter')
  await a.getByText('Needs resubmission').waitFor()
  await a.getByText(/^Evidence r3 ·/).waitFor()
  assert.equal(await a.getByRole('button',{ name: 'Approve proposal' }).count(),0)
  await sellerTab.reload()
  await sellerTab.getByText(/^Evidence r3 ·/).waitFor()
  await key(sellerTab,'Submit proposal')
  await sellerTab.getByText('Saved version 3.').waitFor()
  await post(shared,api(A),approve,409)
  await a.reload()
  await a.getByText('v3 · Submitted by seller').waitFor()
  await a.getByText(/^Evidence r3 ·/).waitFor()
  await role(reviewer,'usage')
  await key(a,'Approve proposal')
  await a.getByText(/Access denied/).waitFor()
  assert.doesNotMatch(await a.content(), privateTerms)
  assert.equal(await a.evaluate(()=>window.__NEXT_DATA__.props.pageProps.offer),undefined)
  await shot(a,'denied')
  assert.equal((await admin.query('SELECT * FROM business.decision')).rowCount,2)
  await role(reviewer,'reviewer')
  await a.reload()
  const lost = await send(a,'approve','Approve proposal')
  await shot(a,'retry')
  const retry = a.waitForResponse(r => r.url() === api(A) && r.request().method() === 'POST')
  await key(a,'Retry request')
  assert.deepEqual(await (await retry).json(), { status: 200, command: 'approve', outcome: 'replayed', version: 4 })
  await a.getByText('Already completed · recovered version 4.').waitFor()
  await a.getByText('v4 · Approved by reviewer').waitFor()
  await shot(a,'approved')
  const altered = await post(shared,api(A),{ ...lost, expected: { ...lost.expected, terms: 1 } },409)
  assert.match((await altered.json()).message,/request ID/)
  const stale = await post(shared,api(A),{ ...lost, requestId: randomUUID() },409)
  assert.match((await stale.json()).message,/Proposal changed/)
  const facts = (await admin.query('SELECT * FROM business.decision ORDER BY version')).rows
  assert.deepEqual(facts.map(f => [f.workspace_id,f.actor,f.submitter,f.version]),[[A,seller.id,seller.id,2],[A,seller.id,seller.id,3],[A,reviewer.id,seller.id,4]])
  assert.deepEqual(facts.map(f => f.snapshot.revision),['2','3','3'])
  assert.equal(facts[1].snapshot.terms,2)
  assert.equal(facts[1].snapshot.policy,2)
  assert.deepEqual(facts[2].snapshot,facts[1].snapshot)
  assert.equal(facts[1].snapshot.fixedCents,'17000000')
  assert.equal(facts[1].snapshot.units,'180000')
  assert.equal(facts[1].snapshot.rules.model,'supplied projection')
  assert.equal(facts[1].snapshot.rules.projection,null)
  assert.equal(facts[1].snapshot.rules.observationEnd,null)
  assert.equal((await admin.query('SELECT * FROM business.receipt')).rowCount,3)
  await readJson(shared,api(B),200,south)
  console.log('Round',number,width,'POST submit applied/replayed 200; usage, self, admin, origin and CSRF 403, account 404, override 400; terms, evidence, policy and proposal 409; revoked role 403; approval 200 lost, replay 200 v4, altered key 409. Mixed draft and submitted version 409; refreshed evidence r2 then r3, resubmitted and approved r3. Three facts and receipts only in North, 17000000 cents, 180000 units.')
  return lost
}
