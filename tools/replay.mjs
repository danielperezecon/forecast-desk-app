import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { openReviews } from './reviews.mjs'
import { benchmark } from './replay-profile.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const file = (name, buffer) => ({ name, buffer, mimeType: 'application/octet-stream' })
async function save(page, name) {
  const pending = page.waitForEvent('download')
  await button(page, name).click()
  const download = await pending
  return readFile(await download.path())
}
async function drop(page, ...files) {
  const transfer = await page.evaluateHandle(items => {
    const data = new DataTransfer()
    for (const [name, text] of items) data.items.add(new File([text], name))
    return data
  }, files)
  try { await page.getByRole('region', { name: 'Local import' }).dispatchEvent('drop', { dataTransfer: transfer }) }
  finally { await transfer.dispose() }
}
function parseCsv(buffer) {
  const lines = buffer.toString().trimEnd().split('\r\n').map(line => {
    const cells = [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)]
    assert.equal(cells.map(cell => cell[0]).join(''), line)
    return cells.map(cell => cell[1].replaceAll('""', '"'))
  })
  const [headers, ...rows] = lines
  return rows.map(cells => {
    assert.equal(cells.length, headers.length)
    return Object.fromEntries(headers.map((name, i) => [name, cells[i]]))
  })
}

// Import and replay must never call the review API or affect its saved history.
export async function replayUsage(pages, dir, snap) {
  const { records, close } = openReviews(dir)
  try {
    const saved = records()
    assert.equal(saved.length, 5)
    for (const page of pages) {
      const width = page.viewportSize().width
      const capture = name => snap(page, `replay-${name}-${width}`)
      await page.getByRole('link', { name: 'Back to review' }).click()
      await page.getByTestId('version').filter({ hasText: 'v5' }).waitFor()
      await page.getByRole('link', { name: 'Replay usage' }).click()
      await page.waitForURL('**/replay')
      await page.waitForLoadState('load')
      const requests = []
      const inspect = request => { if (/^https?:/.test(request.url())) requests.push(request.url()) }
      page.on('request', inspect)
      const picker = page.locator('input[type=file]')
      const clock = page.getByLabel('As of (UTC)')
      const state = page.getByLabel('Assumed decision')
      const account = page.getByRole('combobox', { name: 'Account', exact: true })
      const period = page.getByLabel('Period start')
      const comparison = page.getByRole('table', { name: 'Forecast comparison' })
      const advice = name => page.getByRole('heading', { name, exact: true }).waitFor()
      await capture('empty')
      const csv = await save(page, 'Sample CSV')
      const json = (await save(page, 'Sample NDJSON')).toString()
      const choice = page.waitForEvent('filechooser')
      await button(page, 'Choose file').press('Enter')
      await (await choice).setFiles(file('sample.csv', csv))
      await advice('Request review')
      assert.deepEqual(await comparison.getByRole('cell').allTextContents(),
        ['120,000', '130,000', '+10,000', '180,000', '195,000', '+15,000', '90%', '97.5%', '+7.5 pp'])
      await page.getByText('$170,000 fixed proposal', { exact: true }).waitFor()
      await capture('comparison')
      const summary = page.locator('summary').filter({ hasText: 'File quality' })
      assert.match(await summary.innerText(), /14 rows · 2 invalid · 2 conflicting/)
      await summary.click()
      await button(page, 'Next').click()
      await page.getByText('6–10 of 14', { exact: true }).waitFor()
      await button(page, 'invalid (2)').click()
      await page.getByText('Missing field: eventId').waitFor()
      await page.getByText(/Malformed CSV/).waitFor()
      await capture('quality')
      await summary.click()
      await button(page, 'original (2)').click()
      const ledger = page.locator('ol.events:visible > li')
      assert.equal(await ledger.count(), 2)
      assert.equal(await ledger.filter({ hasText: 'meter / late' }).count(), 0)
      await button(page, 'corrected (5)').click()
      assert.equal(await ledger.count(), 5)
      assert.equal(await ledger.filter({ hasText: 'meter / late' }).count(), 2)
      // Check the receipt boundary against the exported as-of snapshots, not the file summary.
      await button(page, '1 ms before receipt').press('Enter')
      assert.equal(await clock.inputValue(),'2026-01-22T11:59:59.999Z')
      await advice('Retain decision')
      const earlier = await save(page, 'Export JSON')
      const earlyCsv = await save(page, 'Export CSV')
      const prior = JSON.parse(earlier)
      assert.deepEqual(prior.corrected.evidence.map(e => e.eventId), ['base', 'test', 'day-21'])
      assert.equal(prior.corrected.metrics.forecast, 180000)
      await button(page, 'At receipt').press('Enter')
      assert.equal(await clock.inputValue(),'2026-01-22T12:00:00.000Z')
      await advice('Request review')
      const result = JSON.parse(await save(page, 'Export JSON'))
      const exported = parseCsv(await save(page, 'Export CSV'))
      assert.deepEqual([result.accountId, result.periodStart, result.schemaVersion, result.policyVersion, result.quoteCents,
        result.advice, result.delta.forecast], ['Aster Labs', '2026-01-01', 1, 1, 17000000, 'request-review', 15000])
      assert.deepEqual(exported.map(e => [e.snapshot, e.eventId, e.projected]), [
        ['original', 'id:base', '180000'], ['original', 'id:test', '180000'],
        ['corrected', 'id:base', '195000'], ['corrected', 'id:test', '195000'],
        ['corrected', 'id:day-21', '195000'], ['corrected', 'id:late', '195000']])
      assert.match(exported.at(-1).reasons, /10,000/)
      assert.equal(exported.at(-1).late, 'true')
      await state.selectOption('Signed')
      await advice('Link a follow-up')
      await capture('signed')
      await clock.fill('2026-01-19T00:00:00.000Z')
      await page.getByText(/Incomplete window/).waitFor()
      await capture('incomplete')
      await button(page, 'End of day 22').click()
      await state.selectOption('Approved')
      await period.selectOption('2026-02-01')
      await advice('Retain decision')
      assert.match(await comparison.innerText(), /172,500/)
      await capture('replacement')
      await account.selectOption('Birch Works')
      assert.match(await comparison.innerText(), /79\.9995%\s+80\.0005%/)
      await capture('threshold')
      await period.selectOption('2026-02-01')
      await advice('Advice withheld')
      await capture('conflict')
      await drop(page, ['sample.ndjson', json])
      await advice('Request review')
      await clock.fill('2026-01-22T11:59:59.999Z')
      assert.deepEqual(await save(page, 'Export JSON'), earlier)
      assert.deepEqual(await save(page, 'Export CSV'), earlyCsv)
      await summary.click()
      await button(page, 'not yet received (8)').waitFor()
      await page.getByText(/Not yet received at the selected time/).first().waitFor()
      await summary.click()
      await drop(page, ['a.csv', ''], ['b.csv', ''])
      const alert = page.getByRole('alert')
      await alert.filter({ hasText: 'exactly one' }).waitFor()
      await picker.setInputFiles(file('broken.csv', Buffer.from('version,version')))
      await alert.filter({ hasText: 'Duplicate CSV header' }).waitFor()
      await capture('error')
      await drop(page, ['bad.ndjson', '{'])
      await alert.filter({ hasText: 'No valid rows' }).waitFor()
      await page.getByText(/Malformed JSON/).waitFor()
      await button(page, 'Reset').click()
      await button(page, 'Choose file').waitFor()
      assert.equal(await comparison.count(), 0)
      await distinctAccounts(page, account, json)
      await staleRead(page, json)
      if (width === 1400 && process.env.FD_BENCH === '1') await benchmark(page)
      assert.deepEqual(requests, [])
      page.off('request', inspect)
      assert.deepEqual(records(), saved)
      console.log(JSON.stringify({ width, historical: { before: prior.corrected.metrics, receipt: result.corrected.metrics,
        advice: result.advice, delta: result.delta, reasons: result.reasons, evidence: result.corrected.evidence,
        csv: exported.at(-1), identicalEarlierExports: true }, importRequests: requests, unchangedRows: saved.length }))
      await page.getByRole('link', { name: 'Back to review' }).click()
      await page.getByTestId('version').filter({ hasText: 'v5' }).waitFor()
    }
  } finally { close() }
}

async function staleRead(page, text) {
  // Hold a real File read until the next drop finishes, without racing a timer.
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = original
      const bytes = await original.call(this)
      await new Promise(resolve => { window.releaseRead = resolve })
      return bytes
    }
  })
  await drop(page, ['slow.ndjson', text])
  await page.waitForFunction(() => !!window.releaseRead)
  await drop(page, ['empty.csv', ''])
  await page.getByText(/Empty file/).waitFor()
  await page.evaluate(() => { window.releaseRead(); delete window.releaseRead })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await page.getByRole('table').count(), 0)
  await button(page, 'Reset').click()
}

// Account identity is exact even when HTML would collapse consecutive spaces.
async function distinctAccounts(page, account, json) {
  const base = JSON.parse(json.split('\n')[0])
  const other = { ...base, accountId: 'Aster  Labs', source: 'meter  east', eventId: 'event  one', quantity: 80000 }
  await drop(page, ['accounts.ndjson', `${JSON.stringify(base)}\n${JSON.stringify(other)}`])
  await account.waitFor()
  assert.deepEqual(await account.locator('option').evaluateAll(options => options.map(o => o.value)),
    ['Aster  Labs', 'Aster Labs'])
  assert.deepEqual(await account.locator('option').allTextContents(), ['Aster␠␠Labs', 'Aster Labs'])
  for (const row of [base, other]) {
    await account.selectOption({ value: row.accountId })
    const result = JSON.parse(await save(page, 'Export JSON'))
    assert.deepEqual([result.accountId, result.corrected.metrics.eligible], [row.accountId, row.quantity])
    assert.deepEqual(result.corrected.evidence.map(e => e.accountId), [row.accountId])
  }
  await page.getByText('meter␠␠east / event␠␠one', { exact: true }).last().waitFor()
  await button(page, 'Reset').click()
}
