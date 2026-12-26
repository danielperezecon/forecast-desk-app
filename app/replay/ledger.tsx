import { useState } from 'react'
import type { Diagnostic, Evidence, Result } from '../../replay/history.ts'

const pageSize = 5
export const number = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 })
// HTML collapses repeated spaces, but they are significant in v1 identities.
export const displayId = (id: string) => id.replace(/ {2,}/g, spaces => '␠'.repeat(spaces.length))
const time = (text: string) => text.replace('T', ' ').replace('.000Z', 'Z')

function Pages({ rows }: { rows: (Diagnostic | Evidence)[] }) {
  const [offset, set] = useState(0)
  if (!rows.length) return <p>No evidence at this cutoff.</p>
  return <>
    <ol className="events" start={offset + 1}>
      {rows.slice(offset, offset + pageSize).map((row, i) => {
        const event = 'line' in row ? row.event : row
        return <li key={i}>
          <div>
            {'line' in row && <small>Line {row.line}{event && ` · ${displayId(event.accountId)} / ${event.periodStart}`}</small>}
            {event && <><b>{displayId(event.source)} / {displayId(event.eventId)}</b>
              <small>{event.environment} · {event.operation === 'void' ? `void → ${displayId(event.target)}` : `${number(event.quantity)} ${event.quantity === 1 ? 'unit' : 'units'}`}</small>
            </>}
          </div>
          {event && <div><small>Occurred {time(event.occurredAt)}</small><small>Received {time(event.receivedAt)}</small></div>}
          <div className="finding">
            <span className={'flag ' + row.status}>{row.status}</span>{row.late && <span className="flag pending">Late</span>}
            <p>{row.reason}</p>
          </div>
        </li>
      })}
    </ol>
    {rows.length > pageSize && <div className="row pager">
      <button disabled={!offset} onClick={() => set(offset - pageSize)}>Previous</button>
      <small role="status">{offset + 1}–{Math.min(rows.length, offset + pageSize)} of {number(rows.length)}</small>
      <button disabled={offset + pageSize >= rows.length} onClick={() => set(offset + pageSize)}>Next</button>
    </div>}
  </>
}

export function Quality({ rows, at }: { rows: Diagnostic[]; at?: string }) {
  const [filter, choose] = useState('All')
  const all = rows.map(row => row.event && at && row.event.receivedAt > at
    ? { ...row, reason: 'Not yet received at the selected time. ' + row.reason } : row)
  const groups = new Map<string, Diagnostic[]>([['All', all]])
  function add(name: string, row: Diagnostic) {
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(row)
  }
  for (const row of all) {
    add(row.status, row)
    if (row.late) add('late', row)
    if (row.event && at && row.event.receivedAt > at) add('not yet received', row)
  }
  const selected = groups.has(filter) ? filter : 'All'
  return <details className="card quality" open={!at || undefined}>
    <summary>File quality · {number(rows.length)} rows · {groups.get('invalid')?.length ?? 0} invalid · {groups.get('conflict')?.length ?? 0} conflicting</summary>
    <p>Entire file, including other periods and future deliveries. Not part of either forecast or download. Late and not-yet-received counts overlap other groups.</p>
    <div className="actions" aria-label="Filter file diagnostics" role="group">
      {[...groups].map(([name, list]) => <button key={name} aria-pressed={name === selected} onClick={() => choose(name)}>{name} ({number(list.length)})</button>)}
    </div>
    <Pages key={selected + at} rows={groups.get(selected)!} />
  </details>
}

export function Ledger({ result }: { result: Result }) {
  const [version, select] = useState<'original' | 'corrected'>('corrected')
  const snapshot = result[version]
  return <section className="card">
    <h2>As-of evidence</h2>
    <p>In receipt order through {time(snapshot.at)}. Late means received after day 20 for use within the window.</p>
    <div className="actions">
      {(['original', 'corrected'] as const).map(name => <button key={name} aria-pressed={version === name}
        onClick={() => select(name)}>{name} ({number(result[name].evidence.length)})</button>)}
    </div>
    <Pages key={JSON.stringify([result.accountId, result.periodStart, version, snapshot.at])} rows={snapshot.evidence} />
  </section>
}
