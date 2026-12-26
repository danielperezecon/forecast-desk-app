'use client'

import { useMemo, useRef, useState } from 'react'
import { endOfWindow, historical, importUsage, type Dataset, type Result } from '../../replay/history.ts'
import { fields, instant, maxBytes, type Format, type Scope } from '../../replay/import.ts'
import { exportCsv, sample } from '../../replay/files.ts'
import { Ledger, Quality, displayId, number } from './ledger.tsx'

function download(name: string, content: string) {
  const link = document.createElement('a')
  link.download = name
  const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }))
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const advice = { retain: 'Retain decision', 'request-review': 'Request review', 'linked-follow-up': 'Link a follow-up', withheld: 'Advice withheld' }
const change = (n: number) => (n > 0 ? '+' : '') + number(n)

function Comparison({ result }: { result: Result }) {
  const { original, corrected, delta } = result
  const before = original.metrics, after = corrected.metrics
  return <>
    <div className="grid">
      <section className="card">
        <h2>Usage forecast</h2>
        <p>Original through {original.at} · Corrected through {corrected.at}</p>
        {before && after && delta ? <>
          <table aria-label="Forecast comparison">
            <thead><tr><th scope="col">Usage</th><th scope="col">Original</th><th scope="col">Corrected</th><th scope="col">Change</th></tr></thead>
            <tbody>
              <tr><th scope="row">Eligible</th><td>{number(before.eligible)}</td><td>{number(after.eligible)}</td><td>{change(delta.eligible)}</td></tr>
              <tr><th scope="row">Projected</th><td>{number(before.forecast)}</td><td>{number(after.forecast)}</td><td>{change(delta.forecast)}</td></tr>
              <tr><th scope="row">Utilization</th><td>{number(before.utilization)}%</td><td>{number(after.utilization)}%</td><td>{change(delta.points)} pp</td></tr>
            </tbody>
          </table>
          <p>Eligible units × 30 ÷ 20, rounded once. Utilization is the share of {number(result.commitment)} committed units. Change in percentage points (pp).</p>
        </> : <p>Projected units: original {before ? number(before.forecast) : 'unavailable'}, corrected {after ? number(after.forecast) : 'unavailable'}.</p>}
        <div className="actions">
          <button onClick={() => download('replay.json', JSON.stringify(result, null, 2))}>Export JSON</button>
          <button onClick={() => download('replay.csv', exportCsv(result))}>Export CSV</button>
        </div>
      </section>
      <section className="card pricing" aria-live="polite">
        <div className="over">Illustrative advice · Not an approval</div>
        <h2>{advice[result.advice]}</h2>
        <div className={'policy ' + (result.advice === 'retain' ? 'good' : '')}>{result.reasons.join(' ')}</div>
        <b>${number(result.quoteCents / 100)} fixed proposal</b>
        <p>Usage does not set price. The 15% discount exceeds 10% in both estimates.</p>
        {before && after && <p>Below 80% utilization: original {before.lowUsage ? 'yes' : 'no'}, corrected {after.lowUsage ? 'yes' : 'no'}. These risk flags alone do not trigger another review.</p>}
      </section>
    </div>
    <Ledger result={result} />
  </>
}

// A fixed offset from the chosen period, never the latest timestamp in the file.
const day22 = (scope: Scope) => new Date(Date.parse(scope.periodStart) + 22 * 86400000 - 1).toISOString()
function Workspace({ data }: { data: Dataset }) {
  const [scope, select] = useState(data.scopes[0])
  const [clock, edit] = useState(scope ? day22(scope) : '')
  const [signed, sign] = useState(false)
  const accounts = useMemo(() => [...new Set(data.scopes.map(item => item.accountId))], [data])
  const receipt = useMemo(() => {
    if (!scope) return
    const end = endOfWindow(scope)
    let first: string | undefined
    for (const { event } of scope.rows) {
      if (event.occurredAt >= scope.periodStart && event.occurredAt <= end && event.receivedAt > end &&
          (!first || event.receivedAt < first)) first = event.receivedAt
    }
    return first
  }, [scope])
  function choose(next: typeof scope) { select(next); edit(day22(next)) }
  const result = useMemo(() => {
    if (!scope) return
    try { instant(clock) } catch { return }
    return historical(scope, clock, signed ? 'signed' : 'approved')
  }, [scope, clock, signed])
  return <>
    {scope ? <section className="card">
      <div className="filters">
        <label>Account<select value={scope.accountId} onChange={e => choose(data.scopes.find(s => s.accountId === e.target.value)!)}>
          {accounts.map(account => <option key={account} value={account}>{displayId(account)}</option>)}
        </select></label>
        <label>Period start<select value={scope.periodStart} onChange={e => choose(data.scopes.find(s => s.accountId === scope.accountId && s.periodStart === e.target.value)!)}>
          {data.scopes.filter(s => s.accountId === scope.accountId).map(s => <option key={s.periodStart}>{s.periodStart}</option>)}
        </select></label>
        <label>As of (UTC)<input id="cutoff" type="text" spellCheck={false} maxLength={29} value={clock} onChange={e => edit(e.target.value)} /></label>
        <label>Assumed decision<select value={signed ? 'Signed' : 'Approved'} onChange={e => sign(e.target.value === 'Signed')}>
          <option>Approved</option><option>Signed</option>
        </select></label>
      </div>
      <div className="actions">
        <button onClick={() => edit(endOfWindow(scope))}>End of day 20</button>
        <button onClick={() => edit(day22(scope))}>End of day 22</button>
        <small>Window closes {endOfWindow(scope)}. Changing period resets the clock to day 22.</small>
      </div>
      {receipt && <div className="actions" role="group" aria-label="First late receipt in this file">
        <small>First late receipt in file · {receipt}</small>
        <button onClick={() => edit(new Date(Date.parse(receipt)-1).toISOString())}>1 ms before receipt</button>
        <button onClick={() => edit(receipt)}>At receipt</button>
      </div>}
      {!result && <p role="alert"><a href="#cutoff">Use a real timestamp</a> such as 2026-01-22T12:00:00.000Z.</p>}
    </section> : <p role="alert">No valid rows. Fix the issues below and <a href="#pick-file">replace the file</a>.</p>}
    <Quality rows={data.diagnostics} at={result?.corrected.at} />
    {result && <Comparison result={result} />}
  </>
}

export default function ImportDesk() {
  const [data, set] = useState<(Dataset & { request: number })>()
  const [error, fail] = useState('')
  const [busy, read] = useState(false)
  const sequence = useRef(0)
  const picker = useRef<HTMLInputElement>(null)
  function reset() { sequence.current++; set(undefined); fail(''); read(false) }
  async function load(files: FileList) {
    reset()
    const request = sequence.current
    read(true)
    try {
      if (files.length !== 1) throw Error('Choose exactly one file.')
      const file = files[0], format = file.name.split('.').pop()?.toLowerCase()
      if (!file.name.includes('.') || (format !== 'csv' && format !== 'ndjson')) throw Error('Choose a .csv or .ndjson file.')
      if (file.size > maxBytes) throw Error('File exceeds 5 MiB. Split it by account and period.')
      const buffer = await file.arrayBuffer()
      if (request === sequence.current) set({ ...importUsage(new Uint8Array(buffer), format), request })
    } catch (e) {
      if (request === sequence.current) fail(e instanceof Error ? e.message : 'Cannot read this file. Try another.')
    } finally { if (request === sequence.current) read(false) }
  }
  return <>
    <section className="card drop" aria-label="Local import" onDragOver={e => e.preventDefault()}
      onDrop={e => { e.preventDefault(); void load(e.dataTransfer.files) }}>
      <div className="row">
        <div><h2>{data ? `${number(data.diagnostics.length)} rows read` : 'Drop a CSV or NDJSON file here'}</h2>
          <p>One UTF-8 file · 5 MiB · 10,000 rows · 8 KiB per line · 16 fields · 128 characters each</p>
        </div>
        <div className="actions">
          <input hidden ref={picker} type="file" accept=".csv,.ndjson" onChange={e => {
            if (e.target.files?.length) void load(e.target.files)
            e.target.value = ''
          }} />
          <button id="pick-file" className="primary" onClick={() => picker.current?.click()}>{data ? 'Replace file' : 'Choose file'}</button>
          {(busy || data || error) && <button onClick={reset}>Reset</button>}
        </div>
      </div>
      <div className="actions">
        <small>Try two accounts across January and February:</small>
        {(['csv', 'ndjson'] as Format[]).map(format => <button className="sample" key={format}
          onClick={() => download(`fictional.${format}`, sample(format))}>Sample {format.toUpperCase()}</button>)}
      </div>
      <details><summary>Version 1 fields and corrections</summary>
        <p>{fields.join(', ')}</p>
        <p>Use version 1, YYYY-MM-DD periods, ISO timestamps with a timezone and whole nonnegative units. Use production or sandbox. Repeated spaces in IDs appear as ␠ marks. For usage, set target to an empty string. To correct production usage, add a void with zero units, its own ID and the original event ID as target in the same source and period. Add replacement usage under a fresh ID.</p>
      </details>
    </section>
    <div className="sr" role="status">{busy ? 'Reading file' : data ? `${data.diagnostics.length} rows read across ${data.scopes.length} account periods` : ''}</div>
    {error && <div role="alert">{error} <a href="#pick-file">Choose another file</a></div>}
    {data && <Workspace key={data.request} data={data} />}
  </>
}
