import { summarize } from '../core.ts'
import { commitment, cutoff, movement, replay, type Decision, type Entry } from '../lab/policy.ts'
import { instant, parseFile, type Delivery, type Format, type Row, type Scope } from './import.ts'

const day = 86_400_000
const discountBps = 1500
const { quoteCents } = summarize([], discountBps)
export const reasons = {
  eligible: 'Counted once as production usage.',
  duplicate: 'Same source, event ID and payload already delivered.',
  conflict: 'Different payloads share this identity. Resolve the conflicting deliveries.',
  sandbox: 'Sandbox usage does not count toward commitment.',
  outside: 'Occurrence outside days 1–20 of this period.',
  void: 'Correction removes its target; it contributes no units.',
  voided: 'Removed by an explicit void for this source and event ID.',
  unresolved: 'No unambiguous production target in this source, account and window.',
}
export type Status = keyof typeof reasons
export type Evidence = Delivery & { status: Status; late: boolean; reason: string }
export type Diagnostic = { line: number; status: Status | 'invalid'; reason: string; event?: Delivery; late?: boolean }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const identity = (e: Delivery) => JSON.stringify([e.source, e.eventId])
export const endOfWindow = (scope: Scope) => new Date(Date.parse(scope.periodStart) + cutoff * day - 1).toISOString()

// Scope is fixed by the caller. Receipt is delivery metadata, not payload identity.
function resolve(rows: Row[], scope: Scope, at: string) {
  const end = endOfWindow(scope)
  const visible = rows.filter(({ event: e }) => e.accountId === scope.accountId && e.periodStart === scope.periodStart &&
    e.occurredAt <= at && e.receivedAt <= at)
    .map(row => {
      const e = row.event
      return { ...row, key: identity(e), payload: JSON.stringify([e.occurredAt, e.environment, e.quantity, e.operation, e.target]) }
    }).sort((a, b) => compare(a.event.receivedAt, b.event.receivedAt) || compare(a.key, b.key) || compare(a.payload, b.payload))
  const first = new Map<string, typeof visible[number]>()
  const conflicts = new Set<string>()
  const inside = (e: Delivery) => e.occurredAt >= scope.periodStart && e.occurredAt <= end
  for (const row of visible) {
    if (!inside(row.event)) continue
    const prior = first.get(row.key)
    if (!prior) first.set(row.key, row)
    else if (prior.payload !== row.payload) conflicts.add(row.key)
  }
  const voided = new Set<string>(), unresolved = new Set<string>()
  for (const { key, event } of first.values()) {
    if (event.operation !== 'void' || conflicts.has(key)) continue
    const target = JSON.stringify([event.source, event.target])
    const match = first.get(target)?.event
    if (conflicts.has(target) || match?.operation !== 'usage' || match.environment !== 'production') unresolved.add(key)
    else voided.add(target)
  }
  function classify(row: typeof visible[number]): Status {
    if (!inside(row.event)) return 'outside'
    if (conflicts.has(row.key)) return 'conflict'
    if (first.get(row.key) !== row) return 'duplicate'
    if (unresolved.has(row.key)) return 'unresolved'
    if (row.event.operation === 'void') return 'void'
    if (voided.has(row.key)) return 'voided'
    return row.event.environment === 'sandbox' ? 'sandbox' : 'eligible'
  }
  return visible.map(row => {
    const status = classify(row)
    const late = inside(row.event) && row.event.receivedAt > end
    return { line: row.line, event: row.event, late, status, reason: reasons[status] }
  })
}

export function importUsage(bytes: Uint8Array, format: Format) {
  const { rows, issues } = parseFile(bytes, format)
  const groups = new Map<string, Scope & { rows: Row[] }>()
  for (const row of rows) {
    const { accountId, periodStart } = row.event
    const key = JSON.stringify([accountId, periodStart])
    if (!groups.has(key)) groups.set(key, { accountId, periodStart, rows: [] })
    groups.get(key)!.rows.push(row)
  }
  const scopes = [...groups.values()].sort((a, b) => compare(a.accountId, b.accountId) || compare(a.periodStart, b.periodStart))
  const diagnostics: Diagnostic[] = issues.map(issue => ({ ...issue, status: 'invalid' }))
  for (const scope of scopes) diagnostics.push(...resolve(scope.rows, scope, '9999-12-31T23:59:59.999Z'))
  diagnostics.sort((a, b) => a.line - b.line)
  return { scopes, diagnostics }
}
export type Dataset = ReturnType<typeof importUsage>

export function snapshot(scope: Dataset['scopes'][number], at: string, positions?: number[]) {
  const evidence: Evidence[] = [], active = new Map<string, Entry>()
  const problems = new Set<string>()
  for (const { event, status, reason, late, line } of resolve(scope.rows, scope, at)) {
    positions?.push(line)
    // File positions, including shifts caused by invisible rows, never enter a snapshot.
    evidence.push({ ...event, status, reason, late })
    if (status === 'conflict' || status === 'unresolved') problems.add(reason)
    if (status === 'eligible') active.set(identity(event), {
      source: event.source, id: event.eventId, units: event.quantity, kind: event.environment,
      day: Math.floor((Date.parse(event.occurredAt) - Date.parse(scope.periodStart)) / day) + 1,
    })
  }
  return { active, evidence, problems: [...problems], at }
}

function metrics(summary: ReturnType<typeof replay>['before']) {
  return { ...summary, utilization: summary.forecast / (commitment / 100) }
}

// A projection may overflow on only one side. Preserve the other snapshot.
function standalone(active: Map<string, Entry>) {
  try {
    return metrics(replay({ approvalId: 'illustrative', state: 'approved', reviewed: [...active.values()], discountBps },
      { discountBps, arrivals: [], voids: [] }).before)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return null
  }
}

export function historical(scope: Dataset['scopes'][number], timestamp: string, state: Decision['state'] = 'approved') {
  const at = instant(timestamp), end = endOfWindow(scope)
  const incomplete = at < end
  const a = snapshot(scope, incomplete ? at : end)
  const b = snapshot(scope, at)
  const problems = new Set([...a.problems, ...b.problems])
  if (incomplete) problems.add('Incomplete window: wait until the end of day 20 for an original forecast.')
  if (!a.evidence.some(e => e.status === 'eligible' || e.status === 'voided'))
    problems.add('No production evidence for the original estimate.')
  const terms = { schemaVersion: 1, policyVersion: 1, accountId: scope.accountId, periodStart: scope.periodStart,
    end, incomplete, state, commitment, discountBps, quoteCents }
  const original = { at: a.at, evidence: a.evidence }, corrected = { at: b.at, evidence: b.evidence }
  try {
    // Compare resolved sets, not just the latest batch: a newly visible conflict
    // or a void can withdraw an event that was eligible in the original snapshot.
    const result = replay({ approvalId: 'illustrative', state, reviewed: [...a.active.values()], discountBps }, {
      discountBps, arrivals: [...b.active].filter(([key]) => !a.active.has(key)).map(([, row]) => row),
      voids: [...a.active].filter(([key]) => !b.active.has(key)).map(([, row]) => ({ source: row.source, id: row.id })),
    })
    const explanations = result.reasons.map(reason => reason === 'crossed-80-percent'
      ? 'Utilization crossed the 80% floor.' : `Cumulative movement reached at least ${movement.toLocaleString('en-US')} projected units.`)
    if (!explanations.length) explanations.push('Movement is below 10,000 projected units and utilization did not cross 80%.')
    if (result.advice === 'linked-follow-up') explanations.push('Preserve the signature and link the new evidence instead of reopening.')
    return { ...terms,
      original: { ...original, metrics: metrics(result.before) },
      corrected: { ...corrected, metrics: metrics(result.after) },
      delta: { eligible: result.after.eligible - result.before.eligible, forecast: result.delta, points: result.delta / (commitment / 100) },
      advice: problems.size ? 'withheld' as const : result.advice, reasons: problems.size ? [...problems] : explanations }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    problems.add('Usage or projection exceeds the safe integer range. Reduce quantities and retry.')
    return { ...terms, original: { ...original, metrics: standalone(a.active) }, corrected: { ...corrected, metrics: standalone(b.active) },
      delta: null, advice: 'withheld' as const, reasons: [...problems] }
  }
}
export type Result = ReturnType<typeof historical>
