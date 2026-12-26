// Advisory replay for one fictional deal. No state, clock, I/O or app imports.
type Key = Readonly<{ source: string, id: string }>
export type Entry = Key & Readonly<{
  day: number
  units: number
  kind: 'production' | 'sandbox'
}>
export type Decision = Readonly<{
  approvalId: string
  state: 'approved' | 'signed'
  discountBps: number
  reviewed: readonly Entry[]
}>
export type Candidate = Readonly<{
  discountBps: number
  arrivals: readonly Entry[]
  voids: readonly Key[]
}>

export const cutoff = 20
export const commitment = 200_000
export const movement = 10_000 // 5 percentage points of the fixed commitment

function identifier(value: string) {
  if (typeof value !== 'string' || !value || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value))
    throw new TypeError('Invalid identifier')
  return value
}

function key(row: Key) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Invalid record')
  return JSON.stringify([identifier(row.source), identifier(row.id)])
}

function add(ledger: Map<string, Entry>, row: Entry, lastDay: number) {
  const identity = key(row)
  if (!Number.isSafeInteger(row.day) || row.day < 1 || row.day > lastDay ||
      !Number.isSafeInteger(row.units) || row.units < 0 ||
      (row.kind !== 'production' && row.kind !== 'sandbox')) throw new TypeError('Invalid usage')
  const seen = ledger.get(identity)
  if (seen && (seen.units !== row.units || seen.day !== row.day || seen.kind !== row.kind))
    throw new Error('Conflicting retry')
  ledger.set(identity, row)
}

function summarize(ledger: Map<string, Entry>, discountBps: number) {
  if (!Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 2500)
    throw new RangeError('Invalid discount')
  let eligible = 0n
  for (const row of ledger.values()) {
    if (row.day <= cutoff && row.kind === 'production') eligible += BigInt(row.units)
  }
  const projected = (eligible * 30n + 10n) / 20n
  if (projected > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Unsafe forecast')
  return {
    eligible: Number(eligible), forecast: Number(projected),
    lowUsage: projected * 5n < BigInt(commitment) * 4n,
    highDiscount: discountBps > 1000
  }
}

// Supply every correction since the same approval, never just the latest batch.
export function replay(decision: Decision, candidate: Candidate) {
  if (!decision || !candidate || Array.isArray(decision) || Array.isArray(candidate) ||
      !['approved', 'signed'].includes(decision.state) ||
      !Array.isArray(decision.reviewed) || !Array.isArray(candidate.arrivals) ||
      !Array.isArray(candidate.voids)) throw new TypeError('Invalid replay')
  const approvalId = identifier(decision.approvalId)
  const ledger = new Map<string, Entry>()
  for (const row of decision.reviewed) add(ledger, row, cutoff)
  const before = summarize(ledger, decision.discountBps)
  for (const row of candidate.arrivals) add(ledger, row, 30)
  const voids = new Set(candidate.voids.map(key))
  for (const identity of voids) {
    if (!ledger.delete(identity)) throw new Error('Unknown void target')
  }
  const after = summarize(ledger, candidate.discountBps)
  return compareForecasts(approvalId, decision.state, before, after, decision.discountBps !== candidate.discountBps)
}

// A frozen approval may predate the source ledger. Compare its actual forecast,
// never a reconstructed event or an inferred observed quantity.
export function compareForecasts<T extends { forecast: number; lowUsage: boolean }>(
  approvalId: string, state: Decision['state'], before: T, after: T, discountChanged: boolean) {
  const delta = after.forecast - before.forecast
  const reasons: string[] = []
  if (discountChanged) reasons.push('discount-changed')
  if (before.lowUsage !== after.lowUsage) reasons.push('crossed-80-percent')
  if (Math.abs(delta) >= movement) reasons.push('material-usage-change')
  const advice = reasons.length === 0 ? 'retain' :
    state === 'signed' ? 'linked-follow-up' : 'request-review'
  return { approvalId, before, after, delta, reasons, advice } as const
}
