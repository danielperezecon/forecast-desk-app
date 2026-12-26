import test from 'node:test'
import assert from 'node:assert/strict'
import { replay, type Candidate, type Decision, type Entry } from './policy.ts'

function usage(id: string, units: number, patch: Partial<Entry> = {}): Entry {
  return { source: 'meter', id, day: 18, units, kind: 'production', ...patch }
}
const initial: Decision = {
  approvalId: 'A2', state: 'approved', discountBps: 1500,
  reviewed: [usage('a', 84_000), usage('b', 36_000), usage('b', 36_000),
    usage('qa', 24_000, { kind: 'sandbox' })]
}
function changes(...arrivals: Entry[]): Candidate {
  return { arrivals, voids: [], discountBps: 1500 }
}
const late = usage('late', 10_000)

test('a late day-18 observation changes evidence for the same price', () => {
  const result = replay(initial, changes(late))
  assert.deepEqual(result, {
    approvalId: 'A2',
    before: { eligible: 120_000, forecast: 180_000, lowUsage: false, highDiscount: true },
    after: { eligible: 130_000, forecast: 195_000, lowUsage: false, highDiscount: true },
    delta: 15_000, reasons: ['material-usage-change'], advice: 'request-review'
  })
})

test('old retries, sandbox and ordinary day-21 growth do not disturb the frozen window', () => {
  const retry = replay(initial, changes(usage('b', 36_000), usage('x', 55_000, { kind: 'sandbox' }),
    usage('y', 500_000, { day: 21 })))
  assert.deepEqual(retry.before, retry.after)
  assert.equal(retry.advice, 'retain')
  assert.deepEqual(replay(initial, changes(late, late)), replay(initial, changes(late)))
  assert.equal(replay(initial, changes(usage('b', 10_000, { source: 'other' }))).delta, 15_000)
})

test('compare cumulative movement to the original decision, independent of order', () => {
  const a = usage('first', 4000), b = usage('second', 4000, { day: 20 })
  for (const single of [a, b]) assert.equal(replay(initial, changes(single)).advice, 'retain')
  const both = replay(initial, changes(a, b))
  assert.equal(both.advice, 'request-review')
  assert.equal(both.delta, 12_000)
  assert.deepEqual(both, replay(initial, changes(b, a, b)))
})

test('movement is inclusive at exactly 10,000 projected units in either direction', () => {
  const below = replay(initial, changes(usage('d', 6666)))
  assert.equal(below.delta, 9999)
  assert.equal(below.advice, 'retain')
  const d = usage('d', 6667)
  const above = { ...initial, reviewed: [usage('e', 120_001)] }
  const up = replay(above, changes(d))
  assert.equal(up.delta, 10_000)
  assert.equal(up.advice, 'request-review')
  const down = replay({ ...above, reviewed: [...above.reviewed, d] },
    { ...changes(d), voids: [d, d] })
  assert.equal(down.delta, -10_000)
  assert.equal(down.advice, 'request-review')
})

test('a small 80% crossing matters even when a large discount remains', () => {
  const base = { ...initial, reviewed: [usage('z', 106_666)] }
  const up = replay(base, changes(usage('one', 1)))
  assert.deepEqual([up.before.forecast, up.after.forecast], [159_999, 160_001])
  assert.deepEqual(up.reasons, ['crossed-80-percent'])
  assert.equal(up.advice, 'request-review')
  const one = usage('one', 1)
  const down = replay({ ...base, reviewed: [...base.reviewed, one] }, { ...changes(), voids: [one] })
  assert.deepEqual(down.reasons, up.reasons)
})

test('10% is inclusive for standard terms and even a same-band price edit matters', () => {
  const changed = replay({ ...initial, discountBps: 1000 }, { ...changes(), discountBps: 1001 })
  assert.equal(changed.before.highDiscount, false)
  assert.equal(changed.after.highDiscount, true)
  assert.deepEqual(changed.reasons, ['discount-changed'])
  assert.equal(replay(initial, { ...changes(), discountBps: 1499 }).advice, 'request-review')
})

test('signed evidence remains immutable and only a linked follow-up is proposed', () => {
  const signed = Object.freeze({ ...initial, state: 'signed' as const })
  const snapshot = structuredClone(signed)
  for (const change of [changes(late), { ...changes(), discountBps: 1200 }]) {
    const result = replay(signed, change)
    assert.equal(result.advice, 'linked-follow-up')
    assert.equal(result.approvalId, signed.approvalId)
  }
  assert.equal(replay(signed, changes()).advice, 'retain')
  assert.deepEqual(signed, snapshot)
})

test('conflicting retries and nonexistent voids are errors, never advice', () => {
  for (const patch of [{ units: 3 }, { day: 21 }, { kind: 'sandbox' as const }]) {
    assert.throws(() => replay(initial, changes(usage('b', 36_000, patch))), /Conflicting/)
  }
  assert.throws(() => replay(initial, { ...changes(), voids: [late] }), /Unknown/)
})

test('invalid inputs and overflow fail closed', () => {
  for (const patch of [{ day: 0 }, { day: 31 }, { units: -1 }, { id: '' }, { source: ' x' },
    { kind: 'test' }, { units: 0.1 }, { units: NaN }, { units: Number.MAX_SAFE_INTEGER }]) {
    assert.throws(() => replay(initial, changes({ ...late, ...patch } as Entry)))
  }
  for (const patch of [{ state: 'pending' }, { reviewed: [usage('x', 1, { day: 21 })] },
    { approvalId: '' }, { reviewed: null }, { discountBps: 2501 }]) {
    assert.throws(() => replay({ ...initial, ...patch } as Decision, changes()))
  }
  for (const patch of [{ discountBps: 1.1 }, { discountBps: -1 }, { discountBps: '0' },
    { arrivals: null }, { voids: [{}] }]) {
    assert.throws(() => replay(initial, { ...changes(), ...patch } as Candidate))
  }
})
