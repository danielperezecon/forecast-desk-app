import { fixture } from '../core.ts'
import { replay, type Decision, type Entry } from './policy.ts'

const reviewed = fixture.map(row => ({ source: 'meter', ...row }))
const approval: Decision = {
  approvalId: 'FD-001', state: 'approved', reviewed, discountBps: 1500,
}
function event(id: string, units: number, day = 18): Entry {
  return { source: 'meter', id, day, units, kind: 'production' }
}
const boundary: Decision = {
  ...approval, approvalId: 'LOW-001', reviewed: [event('low-base', 106_666, 20)],
}
const first = event('adjust-1', 4000)

export const scenarios = [
  { id: 'retry', label: 'Exact retry', decision: approval, arrivals: [reviewed[1]] },
  { id: 'later', label: 'Day 21 usage', decision: approval, arrivals: [event('next-day', 8000, 21)] },
  { id: 'small', label: 'One correction', decision: approval, arrivals: [first] },
  { id: 'drift', label: 'Two corrections', decision: approval, arrivals: [first, event('adjust-2', 4000)] },
  { id: 'threshold', label: 'Low usage', decision: boundary, arrivals: [event('extra', 1)] },
  { id: 'signed', label: 'After signature', decision: { ...approval, state: 'signed' }, arrivals: [event('evt-05', 10_000)] },
] as const

export type Scenario = Readonly<{
  id: typeof scenarios[number]['id']
  label: string
  decision: Decision
  arrivals: readonly Entry[]
}>

// Each case starts from the approval, never from another case's revised estimate.
export function compare({ id, label, decision, arrivals }: Scenario) {
  const result = replay(decision, { arrivals, voids: [], discountBps: decision.discountBps })
  return { id, label, decision, arrivals, version: 1, quoteCents: 17_000_000, ...result } as const
}
