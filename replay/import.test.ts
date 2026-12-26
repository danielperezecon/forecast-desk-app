import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFile } from './import.ts'
import { sample } from './files.ts'

// v1 import contract: parser errors must be actionable without echoing bad input.
const csv = (text: string) => parseFile(Buffer.from(text), 'csv')
const json = (text: string) => parseFile(Buffer.from(text), 'ndjson')
const [header, first] = sample('csv').split('\r\n')
const base = sample('ndjson').split('\n')[0]

test('CSV preserves quoted punctuation, UTF-8 BOM and line numbers across row errors', () => {
  const quoted = first.replace('Aster Labs', 'Aster, ""East""')
  const file = csv(`\uFEFF${header}\r\n1,broken\r\n${quoted}\n${first.replace('120000', '-2')}`)
  assert.deepEqual(file.rows.map(r => [r.line, r.event.accountId]), [[3, 'Aster, "East"']])
  assert.deepEqual(file.issues.map(i => i.line), [2, 4])
  assert.match(file.issues[0].reason, /CSV/)
  assert.match(file.issues[1].reason, /quantity/)
  assert.throws(() => csv(header + ',version'), /Duplicate/)
  assert.throws(() => csv(header.replace('"target"', '"price"')), /Missing column: target/)
  assert.throws(() => csv(header + ',price'), /Unexpected/)
  assert.throws(() => csv(`${header}\n"broken`), /Line 2: Unclosed/)
})

test('flat NDJSON rejects ambiguous numbers, keys, shapes, invalid dates and missing fields', () => {
  const event = JSON.parse(base)
  const invalid = [
    '{', '[]', base.replace('120000', '1.00000000000000001'), base.replace('120000', '9007199254740992'),
    base.replace('120000', '1e500'), base.replace('{', '{"\\u0076ersion":1,'),
    ...[{ version: 2 }, { quote: 1 }, { accountId: undefined }, { source: ' meter' }, { quantity: '1' },
      { periodStart: '2025-02-29' }, { occurredAt: '2026-02-30T00:00:00Z' }, { occurredAt: '2026-01-01T00:00:00' },
      { receivedAt: '2026-01-01T24:00:00Z' }, { receivedAt: '2026-01-01T00:00:00Z' }, { environment: 'qa' },
      { operation: 'overwrite' }, { target: 'x' }, { operation: 'void' }, { operation: 'void', quantity: 0, target: 'base' }]
      .map(patch => JSON.stringify({ ...event, ...patch })),
  ]
  const file = json([...invalid, base].join('\r\n'))
  assert.deepEqual(file.rows.map(r => r.line), [invalid.length + 1])
  assert.match(file.issues[5].reason, /Duplicate/)
  assert.match(file.issues[8].reason, /Missing field: accountId/)
  assert.equal(file.issues.length, invalid.length)
})

test('rejected v1 identifiers explain the allowed character set for each field', () => {
  for (const field of ['accountId', 'source', 'eventId', 'target']) {
    const row = { ...JSON.parse(base), operation: 'void', quantity: 0, target: 'old', [field]: 'North & West' }
    const [issue] = json(JSON.stringify(row)).issues
    assert(issue.reason.startsWith(`${field}:`))
    assert.match(issue.reason, /ASCII letters.*digits.*internal spaces/)
    assert(issue.reason.includes('._:,"/-'))
  }
})

test('file, line, field, column and row limits fail the whole import rather than truncate', () => {
  assert.throws(() => json(''), /Empty/)
  assert.throws(() => parseFile(Uint8Array.of(0xff), 'csv'), /UTF-8/)
  assert.throws(() => parseFile(new Uint8Array(5 * 1024 * 1024 + 1), 'ndjson'), /5 MiB/)
  assert.throws(() => json(base + '\n' + ' '.repeat(8193)), /Line 2: record/)
  assert.throws(() => json(base.replace('meter', 'x'.repeat(129))), /128/)
  assert.throws(() => csv(header + '\n' + ','.repeat(16)), /16 columns/)
  assert.throws(() => json((base + '\n').repeat(10001)), /10,000/)
  assert.equal(json(base.padEnd(8192)).rows.length, 1)
})
