import { fields, type Delivery, type Format } from './import.ts'
import type { Result } from './history.ts'

type Cell = string | number | boolean | undefined
function record(cells: Cell[]) {
  return cells.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')
}

// Imported identifiers are the only untrusted text in a result. Encode even
// separators and controls, and force a non-formula first character in spreadsheets.
const id = (value: string) => value ? 'id:' + encodeURIComponent(value) : ''
export function exportCsv(result: Result) {
  const lines = [record(['snapshot', 'asOf', 'schemaVersion', 'policyVersion', 'accountId', 'periodStart', 'end',
    'incomplete', 'state', 'commitment', 'discountBps', 'quoteCents', 'eligible', 'projected', 'utilizationPercent',
    'lowUsage', 'highDiscount', 'eligibleDelta', 'projectedDelta', 'pointDelta', 'advice', 'reasons',
    'source', 'eventId', 'occurredAt', 'receivedAt', 'environment', 'quantity', 'operation', 'target', 'late', 'status', 'reason'])]
  for (const name of ['original', 'corrected'] as const) {
    const { metrics, at, evidence } = result[name]
    const prefix = [name, at, result.schemaVersion, result.policyVersion, id(result.accountId), result.periodStart, result.end,
      result.incomplete, result.state, result.commitment, result.discountBps, result.quoteCents, metrics?.eligible,
      metrics?.forecast, metrics?.utilization, metrics?.lowUsage, metrics?.highDiscount, result.delta?.eligible,
      result.delta?.forecast, result.delta?.points, result.advice, result.reasons.join(' ')]
    if (!evidence.length) lines.push(record([...prefix, ...Array(11).fill('')]))
    for (const e of evidence) lines.push(record([...prefix, id(e.source), id(e.eventId), e.occurredAt, e.receivedAt,
      e.environment, e.quantity, e.operation, id(e.target), e.late, e.status, e.reason]))
  }
  return lines.join('\r\n') + '\r\n'
}

export function sample(format: Format) {
  const base: Delivery = { version: 1, accountId: 'Aster Labs', periodStart: '2026-01-01', source: 'meter',
    eventId: 'base', occurredAt: '2026-01-12T10:00:00Z', receivedAt: '2026-01-12T10:01:00Z',
    environment: 'production', quantity: 120000, operation: 'usage', target: '' }
  const late = { ...base, eventId: 'late', occurredAt: '2026-01-18T12:00:00Z', receivedAt: '2026-01-22T12:00:00Z', quantity: 10000 }
  const feb = { ...base, periodStart: '2026-02-01', occurredAt: '2026-02-16T08:00:00Z', receivedAt: '2026-02-16T08:01:00Z' }
  const other = { ...base, accountId: 'Birch Works', quantity: 106666 }
  const rows: Delivery[] = [base, late, { ...late, receivedAt: '2026-01-22T12:01:00Z' },
    { ...base, eventId: 'test', environment: 'sandbox', quantity: 24000 },
    { ...base, eventId: 'day-21', occurredAt: '2026-01-21T00:00:00Z', receivedAt: '2026-01-21T00:05:00Z' },
    feb, { ...feb, eventId: 'retract', operation: 'void', target: 'base', quantity: 0, receivedAt: '2026-02-21T10:00:00Z' },
    { ...feb, eventId: 'replacement', quantity: 115000, receivedAt: '2026-02-21T10:01:00Z' },
    other, { ...late, accountId: other.accountId, quantity: 1 },
    { ...feb, accountId: other.accountId }, { ...feb, accountId: other.accountId, quantity: 1 },
    { ...base, eventId: '' }]
  if (format === 'ndjson') return [...rows.map(row => JSON.stringify(row)), '{"version":1,'].join('\n') + '\n'
  return [record([...fields]), ...rows.map(row => record(fields.map(name => row[name]))), '1,incomplete'].join('\r\n') + '\r\n'
}
