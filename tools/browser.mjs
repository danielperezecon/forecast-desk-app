// Exercise the compiled application on a disposable SQLite directory and a random loopback port.
import { replayUsage } from './replay.mjs'
import { compareUsage } from './compare.mjs'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const dir = mkdtempSync(join(tmpdir(), 'fd-browser-'))
const container = process.argv[2] === '--compose' ? await import('../packaging/demo-test.mjs') : null
let server, browser, base
async function start() {
  if (container) {
    base = 'http://127.0.0.1:3417'
    return container.start(base)
  }
  const reserve = createServer()
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const port = reserve.address().port
  reserve.close()
  await once(reserve, 'close')
  base = 'http://127.0.0.1:' + port
  server = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
    { stdio: 'inherit', env: { ...process.env, FD_DEMO_DIR: dir, NEXT_TELEMETRY_DISABLED: '1' } },
  )
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break
    try {
      const r = await fetch(base + '/api/v1/review', { signal: AbortSignal.timeout(2000) })
      if (!r.ok) throw Error('Application returned ' + r.status)
      return await r.json()
    } catch (error) {
      if (i === 99) throw error
      await wait(150)
    }
  }
  throw Error('Compiled app failed to start')
}
async function stop() {
  if (container) return container.stop()
  if (!server || server.exitCode !== null || server.signalCode) return
  const exit = once(server, 'exit')
  server.kill('SIGTERM')
  const kill = setTimeout(() => server.kill('SIGKILL'), 8000)
  try {
    await exit
  } finally {
    clearTimeout(kill)
  }
}
const problems = []
async function page(width) {
  const c = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 930 },
    locale: 'en-US',
    timezoneId: 'UTC',
  })
  const p = await c.newPage()
  p.setDefaultTimeout(7500)
  p.on('pageerror', (e) => problems.push(e.message))
  await p.goto(base)
  if (container) await container.assets(p)
  return p
}
async function snap(p, name) {
  assert(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'Unexpected horizontal overflow',
  )
  if (process.env.FD_CAPTURE === '1') {
    mkdirSync('artifacts', { recursive: true })
    await p.screenshot({ path: 'artifacts/' + name + '.png', fullPage: true, animations: 'disabled' })
  }
}
const val = (p, id, t) =>
  p
    .getByTestId(id)
    .and(p.getByText(t, { exact: true }))
    .waitFor()
const button = (p, name) => p.getByRole('button', { name, exact: true })
const role = (p, name) => p.getByRole('combobox').selectOption(name)
const post = (p, action, version, headers = {}, extra = {}) =>
  p.request.post(base + '/api/v1/actions', {
    headers: { 'X-Demo-Role': 'reviewer', ...headers },
    data: { action, version, discountBps: 1500, ...extra },
  })
try {
  const fresh = await start()
  assert.equal(fresh.version, 1)
  assert.deepEqual(
    ['raw', 'duplicate', 'sandbox', 'eligible', 'naiveForecast', 'forecast'].map(
      (k) => fresh.summary[k],
    ),
    [180000, 36000, 24000, 120000, 270000, 180000],
  )
  browser = await chromium.launch({ executablePath: process.env.FD_CHROMIUM || undefined })
  const a = await page(1400)
  await val(a, 'version', 'v1')
  await snap(a, 'desktop')
  const slider = a.getByRole('slider')
  for (let i = 0; i < 5; i++) await slider.press('ArrowLeft')
  await val(a, 'quote', '$180,000')
  await button(a, 'Undo preview').click()
  await val(a, 'quote', '$170,000')
  await button(a, 'Submit for review').click()
  await val(a, 'version', 'v2')
  await role(a, 'reviewer')
  await snap(a, 'pending')
  // A retry from an untouched v2 tab must not announce a draft after another tab approves v5.
  const staleDelivery = await page(1400)
  await val(staleDelivery, 'version', 'v2')
  await role(staleDelivery, 'reviewer')
  const b = await page(390)
  await val(b, 'version', 'v2')
  await role(b, 'viewer')
  assert(await button(b, 'Approve offer').isDisabled())
  assert.equal((await post(b, 'approve', 2, { 'X-Demo-Role': 'viewer' })).status(), 403)
  assert.equal((await post(b, 'approve', 2, {}, { quoteCents: 3 })).status(), 400)
  assert.equal((await post(b, 'approve', 2, { origin: 'https://example.invalid' })).status(), 403)
  assert.equal((await post(b, 'approve', 2, {}, { discountBps: 1000 })).status(), 409)
  await role(b, 'reviewer')
  await snap(b, 'mobile')
  await button(b, 'Record late event').click()
  await val(b, 'version', 'v3')
  await val(b, 'forecast', '195,000')
  await val(b, 'quote', '$170,000')
  await snap(b, 'mobile-late')
  const refused = a.waitForResponse(
    (r) => r.url().endsWith('/api/v1/actions') && r.request().method() === 'POST',
  )
  await button(a, 'Approve offer').click()
  assert.equal((await refused).status(), 409)
  await a.getByRole('alert').filter({ hasText: 'blocked' }).waitFor()
  assert(await button(a, 'Approve offer').isDisabled())
  await snap(a, 'stale')
  await button(a, 'Refresh now').click()
  await val(a, 'version', 'v3')
  await role(a, 'seller')
  await snap(a, 'compare')
  await button(a, 'Submit for review').click()
  await val(a, 'version', 'v4')
  await role(a, 'reviewer')
  await snap(a, 'resubmitted')
  await button(b, '↻ Refresh').click()
  await val(b, 'version', 'v4')
  await button(b, 'Approve offer').click()
  await val(b, 'version', 'v5')
  await button(staleDelivery, 'Record late event').click()
  await val(staleDelivery, 'version', 'v5')
  await val(staleDelivery, 'stage', 'Approved')
  assert.match(await staleDelivery.getByRole('status').innerText(), /Duplicate ignored/)
  await snap(staleDelivery, 'stale-retry')
  await button(b, 'Replay delivery').click()
  await b.getByText(/Duplicate ignored/).waitFor()
  await val(b, 'stage', 'Approved')
  await button(a, '↻ Refresh').click()
  await val(a, 'version', 'v5')
  await button(a, 'History (5)').click()
  await a.getByText(/Offer approved · Approved/).waitFor()
  await snap(a, 'approved')
  const saved = await (await fetch(base + '/api/v1/review')).json()
  assert.equal(saved.version, 5)
  assert.equal(saved.summary.quoteCents, 17000000)
  assert.equal(saved.history.length, 5)
  await compareUsage([a, b], container?.records ?? dir, snap)
  await replayUsage([a, b], container?.records ?? dir, snap)
  await stop()
  const restarted = await start()
  assert.deepEqual(restarted, saved)
  const c = await page(1400)
  await val(c, 'version', 'v5')
  await val(c, 'stage', 'Approved')
  await button(c, 'History (5)').click()
  await c.getByText(/Offer approved · Approved/).waitFor()
  await snap(c, 'restart')
  assert.deepEqual(problems, [])
  console.log(
    JSON.stringify({
      browser: browser.version(),
      viewports: [1400, 390],
      requests: 'live local Next.js',
      viewer: 403,
      override: 400,
      crossOrigin: 403,
      stale: 409,
      duplicate: 'inert',
      restart: restarted.stage,
      version: restarted.version,
    }),
  )
} finally {
  await browser?.close()
  await stop()
  rmSync(dir, { recursive: true, force: true })
}
