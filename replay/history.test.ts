import { test } from 'node:test'
import assert from 'node:assert/strict'
import { historical, importUsage } from './history.ts'
import { exportCsv, sample } from './files.ts'
import type { Delivery } from './import.ts'

// Historical replay brief: independent 20-day totals, not values calculated by the UI.
const base: Delivery = { version: 1, accountId: 'Echo', source: 'meter', eventId: 'base', periodStart: '2026-01-01',
  occurredAt: '2026-01-18T03:00:00Z', receivedAt: '2026-01-20T23:59:59.999Z', quantity: 120000,
  environment: 'production', operation: 'usage', target: '' }
const receipt = '2026-01-22T12:00:00.000Z'
const justBefore = '2026-01-22T11:59:59.999Z'
const late = { ...base, eventId: 'late', quantity: 10000, receivedAt: receipt }
const cancel: Delivery = { ...late, eventId: 'cancel', quantity: 0, operation: 'void', target: 'base' }
function scope(...rows: Delivery[]) {
  const data = importUsage(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n')), 'ndjson')
  assert.deepEqual(data.diagnostics.filter(d => d.status === 'invalid'), [])
  return data.scopes.find(s => s.accountId === 'Echo' && s.periodStart === base.periodStart)!
}

test('invisible deliveries cannot change earlier metrics, reasons, evidence, JSON or CSV even when shuffled', () => {
  const original = historical(scope(base), justBefore)
  assert.equal(original.advice, 'retain')
  assert.equal(original.original.metrics?.eligible, 120000)
  const future = [late, late, cancel, { ...late, eventId: 'replace' }, { ...late, eventId: 'base' },
    { ...late, environment: 'sandbox' as const }, { ...late, accountId: 'Delta' }, { ...late, periodStart: '2026-01-02' }]
  for (const deliveries of [[base, ...future], [...future.reverse(), base]]) {
    const group = scope(...deliveries)
    assert.equal(historical(group, receipt).advice, 'withheld')
    const earlier = historical(group, justBefore)
    assert.equal(JSON.stringify(earlier), JSON.stringify(original))
    assert.equal(exportCsv(earlier), exportCsv(original))
  }
})

test('both snapshots stop at T; exact day-20 and receipt boundaries include offset-equivalent instants once', () => {
  const group = scope(base, late, { ...late, occurredAt: '2026-01-17T22:00:00-05:00' },
    { ...late, eventId: 'base', occurredAt: '2026-01-21T00:00:00Z' })
  const early = historical(group, '2026-01-20T23:59:59.998Z')
  assert.equal(early.advice, 'withheld')
  assert.equal(early.incomplete, true)
  assert.deepEqual(early.original, early.corrected)
  assert.deepEqual(early.original.evidence, [])
  const r = historical(group, '2026-01-22T13:00:00+01:00')
  assert.equal(r.original.at, base.receivedAt)
  assert.equal(r.corrected.at, receipt)
  assert.deepEqual([r.original.metrics?.forecast, r.original.metrics?.utilization, r.corrected.metrics?.eligible,
    r.corrected.metrics?.forecast, r.corrected.metrics?.utilization], [180000, 90, 130000, 195000, 97.5])
  assert.deepEqual(r.delta, { eligible: 10000, forecast: 15000, points: 7.5 })
  assert.equal(r.quoteCents, 17000000)
  assert.equal(r.advice, 'request-review')
  assert.deepEqual(r.corrected.evidence.map(e => e.status), ['eligible', 'outside', 'eligible', 'duplicate'])
  assert(r.corrected.evidence[2].late)
  assert.equal(historical(group, receipt, 'signed').advice, 'linked-follow-up')
  assert.deepEqual(historical(group, receipt), r)
})

test('contradictions reject all contenders; correction targets cannot cross scope, source or time', () => {
  const conflict = { ...base, quantity: 1 }
  for (const pair of [[base, conflict], [conflict, base]]) {
    const r = historical(scope(...pair), receipt)
    assert.equal(r.advice, 'withheld')
    assert.equal(r.corrected.metrics?.eligible, 0)
    assert.deepEqual(r.corrected.evidence.map(e => e.status), ['conflict', 'conflict'])
  }
  for (const patch of [{ accountId: 'Other' }, { periodStart: '2026-01-02' }, { source: 'logs' },
    { receivedAt: '2026-01-23T00:00:00Z' }, { eventId: 'other' }]) {
    const result = historical(scope(cancel, { ...base, ...patch }), receipt)
    assert.equal(result.advice, 'withheld')
    assert(result.corrected.evidence.some(e => e.status === 'unresolved'))
  }
  const replaced = historical(scope(cancel, base, late, cancel), receipt)
  assert.equal(replaced.original.metrics?.eligible, 120000)
  assert.equal(replaced.corrected.metrics?.eligible, 10000)
  assert.deepEqual(replaced.corrected.evidence.map(e => e.status), ['voided', 'void', 'duplicate', 'eligible'])
  assert.equal(replaced.advice, 'request-review')
})

test('matching sample downloads reconstruct four scopes, threshold and commercial consequences', () => {
  const snapshots = (['csv', 'ndjson'] as const).map(format => {
    const data = importUsage(Buffer.from(sample(format)), format)
    assert.deepEqual(data.diagnostics.map(d => d.status), ['eligible', 'eligible', 'duplicate', 'sandbox', 'outside',
      'voided', 'void', 'eligible', 'eligible', 'eligible', 'conflict', 'conflict', 'invalid', 'invalid'])
    return data.scopes.map(group => historical(group, '2026-02-28T00:00:00Z'))
  })
  assert.deepEqual(snapshots[0], snapshots[1])
  assert.deepEqual(snapshots[0].map(r => r.advice), ['request-review', 'retain', 'request-review', 'withheld'])
  const threshold = snapshots[0][2]
  assert.deepEqual([threshold.original.metrics?.utilization, threshold.corrected.metrics?.utilization], [79.9995, 80.0005])
  assert.match(threshold.reasons.join(' '), /crossed/)
  assert.equal(threshold.delta?.points, 0.001)
})

test('unsafe aggregate never produces a rounded decision', () => {
  const result = historical(scope(base, { ...late, quantity: Number.MAX_SAFE_INTEGER }), receipt)
  assert.equal(result.advice, 'withheld')
  assert.equal(result.original.metrics?.forecast, 180000)
  assert.equal(result.corrected.metrics, null)
  assert.equal(result.delta, null)
  assert.match(result.reasons.join(' '), /safe integer/)
})

test('CSV encodes untrusted identifiers and exports no malformed file text', () => {
  const malicious = ['=SUM(A1)', '+42', '-1+99', '@cmd', '\t=1', '\r=2', '\n+1', ' =3', ';=4', '"=5']
  const lines = [...malicious, 'East, "Q"'].map(eventId => JSON.stringify({ ...base, eventId }))
  const data = importUsage(Buffer.from(lines.join('\n')), 'ndjson')
  assert.equal(data.diagnostics.filter(d => d.status === 'invalid').length, 10)
  const r = historical(data.scopes[0], receipt)
  const csv = exportCsv(r)
  assert(csv.includes('"id:East%2C%20%22Q%22"'))
  for (const value of malicious) {
    assert(!csv.includes(value), value)
    assert(!JSON.stringify(r).includes(value), value)
  }
  assert.equal(csv.trimEnd().split('\r\n').length, 3)
})
