import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { importUsage } from '../replay/history.ts'
import { evaluate } from '../postgres/evidence.ts'

test('README: the two separate inputs reproduce the approved and corrected projections', () => {
  const ledger = []
  for (const [id,eligible,forecast] of [['base',120000,180000],['late',130000,195000]]) {
    const bytes = readFileSync(new URL(`../docs/samples/${id}.ndjson`,import.meta.url))
    const { diagnostics,scopes } = importUsage(bytes,'ndjson')
    assert.deepEqual(diagnostics.map(row => row.status),['eligible'])
    const { event } = scopes[0].rows[0]
    assert.deepEqual([event.accountId,event.periodStart,event.source,event.eventId],['Aster Labs','2026-01-01','meter',id])
    ledger.push(event)
    const { basis } = evaluate(ledger)
    assert.deepEqual(basis.problems,[])
    assert.deepEqual(basis.totals,{eligible,forecast})
  }
})
