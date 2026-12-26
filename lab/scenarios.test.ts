import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, scenarios } from './scenarios.ts'

// Issue 01: the examples are independent comparisons, not six successive updates.
test('all six lab scenarios compare against the original terms and evidence', () => {
  const results = scenarios.map(compare)
  assert.deepEqual(results.map(r => [
    r.id, r.before.eligible, r.after.eligible, r.delta, r.advice, r.reasons,
  ]), [
    ['retry', 120000, 120000, 0, 'retain', []],
    ['later', 120000, 120000, 0, 'retain', []],
    ['small', 120000, 124000, 6000, 'retain', []],
    ['drift', 120000, 128000, 12000, 'request-review', ['material-usage-change']],
    ['threshold', 106666, 106667, 2, 'request-review', ['crossed-80-percent']],
    ['signed', 120000, 130000, 15000, 'linked-follow-up', ['material-usage-change']],
  ])
  for (const result of results) {
    assert.equal(result.quoteCents, 17000000)
    assert.equal(result.decision.discountBps, 1500)
    assert(result.before.highDiscount && result.after.highDiscount)
  }
})

test('Issue 01: the comparison rejects changed usage under a retried ID', () => {
  const retry = scenarios[0]
  const conflict = { ...retry.arrivals[0], units: 4000 }
  assert.throws(() => compare({ ...retry, arrivals: [conflict] }), /Conflicting retry/)
})
