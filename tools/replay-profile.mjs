import assert from 'node:assert/strict'
import { cpus, arch, platform } from 'node:os'
import { importUsage, historical } from '../replay/history.ts'

// Ten deliveries per group: six on time, one late, one retry, one test and one day 21.
function batch(size, format) {
  const rows = Array.from({ length: size }, (_, i) => {
    const slot = i % 10, occurredAt = slot === 9 ? '2026-01-21T00:00:00Z' : '2026-01-18T00:00:00Z'
    return { version: 1, accountId: 'Echo', periodStart: '2026-01-01', source: 'meter',
      eventId: `usage-${slot === 7 ? i - 7 : i}`, occurredAt, receivedAt: slot === 6 ? '2026-01-22T00:00:00Z' : occurredAt,
      environment: slot === 8 ? 'sandbox' : 'production', quantity: 100, operation: 'usage', target: '' }
  })
  return Buffer.from(format === 'csv'
    ? [Object.keys(rows[0]).join(','), ...rows.map(row => Object.values(row).join(','))].join('\n')
    : rows.map(row => JSON.stringify(row)).join('\n'))
}

async function measure(label, info, task, reset) {
  const times = [], warmups = 2, samples = 20
  let errors = 0
  for (let i = -warmups; i < samples; i++) {
    const start = performance.now()
    try {
      await task(i)
      if (i >= 0) times.push(performance.now() - start)
    } catch (error) { errors++; console.error(error) }
    if (reset) await reset()
  }
  times.sort((a, b) => a - b)
  const p50 = times[Math.ceil(times.length * 0.5) - 1], p95 = times[Math.ceil(times.length * 0.95) - 1]
  console.log(JSON.stringify({ label, ...info, concurrency: 1, warmups, samples, errors, p50, p95,
    medianRowsPerSecond: Math.round(info.rows * 1000 / p50) }))
  assert.equal(errors, 0)
}

export async function benchmark(page) {
  console.log(JSON.stringify({ node: process.version, browser: page.context().browser().version(),
    arch: arch(), os: platform(), cpu: cpus()[0].model, viewport: page.viewportSize() }))
  for (const rows of [1000, 10000]) for (const format of ['csv', 'ndjson']) {
    const buffer = batch(rows, format)
    const info = { rows, format, bytes: buffer.length, original: rows * 60, corrected: rows * 70, projected: rows * 105 }
    await measure('decode-validate-replay-ms', info, () => {
      const data = importUsage(buffer, format)
      const result = historical(data.scopes[0], '2026-01-22T23:59:59.999Z')
      assert.equal(result.corrected.evidence.length, rows)
      assert.equal(result.original.metrics.eligible, info.original)
      assert.equal(result.corrected.metrics.eligible, info.corrected)
      assert.equal(result.corrected.metrics.forecast, info.projected)
    })
    const picker = page.locator('input[type=file]')
    const comparison = page.getByRole('table', { name: 'Forecast comparison' })
    await measure('picker-to-render-ms', info, async () => {
      await picker.setInputFiles({ name: `batch.${format}`, mimeType: 'application/octet-stream', buffer })
      await comparison.waitFor()
      const cells = await comparison.getByRole('cell').allTextContents()
      assert.deepEqual([cells[0], cells[1], cells[4]], [info.original, info.corrected, info.projected].map(n => n.toLocaleString('en-US')))
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }, async () => {
      await page.getByRole('button', { name: 'Reset' }).click()
      await comparison.waitFor({ state: 'detached' })
    })
  }
}
