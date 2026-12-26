'use client'

import { useEffect, useRef, useState } from 'react'
import type { desk } from '../store.ts'
type Review = ReturnType<ReturnType<typeof desk>['review']>
type Summary = Review['summary']
type Op = 'submit' | 'late' | 'approve'
const num = (n: number) => n.toLocaleString('en-US')
const money = (n: number) => '$' + num(n / 100)
const label = { draft: 'Draft', pending: 'Pending review', approved: 'Approved' }
const names: Record<string, string> = {
  seed: 'Review created',
  submit: 'Offer submitted',
  approve: 'Offer approved',
  late: 'Late usage received',
}

function Projection({ s }: { s: Summary }) {
  const values = [
    ['Unfiltered', s.naiveForecast],
    ['Eligible', s.forecast],
  ] as const
  const fill = (v: number) => v / 3000 + '%'
  return (
    <section className="card chart">
      <div className="row">
        <h2>Usage forecast</h2>
        <small>Day 20 of 30</small>
      </div>
      <div className="headline">
        <strong data-testid="forecast">{num(s.forecast)}</strong> units{' '}
        <b className="util">{s.utilizationBps / 100}% of commitment</b>
      </div>
      <div
        className="plot"
        role="img"
        aria-label={
          'Projected usage, unfiltered ' +
          s.naiveForecast +
          ', eligible ' +
          s.forecast +
          ', commitment 200000.'
        }
      >
        <div className="scale">
          <span>0</span>
          <span>100k</span>
          <em>200k commitment</em>
          <span>300k</span>
        </div>
        {values.map(([k, n]) => (
          <div className="barrow" key={k}>
            <div className="row">
              <b>{k}</b>
              <b>{num(n)}</b>
            </div>
            <div className="bar">
              <i style={{ width: fill(n) }}>
                <span style={{ width: '66.6667%' }} />
              </i>
            </div>
          </div>
        ))}
        <div className="marker" />
      </div>
      <div className="key">
        <span>Observed</span>
        <span>Projected</span>
      </div>
      <div className="calc">
        {num(s.eligible)} eligible units ÷ 20 days × 30 days. At this pace{' '}
        <b>{num(Math.abs(200000 - s.forecast))} units</b>{' '}
        {s.forecast > 200000 ? 'would exceed the commitment.' : 'would go unused.'}
      </div>
    </section>
  )
}

function Details({ r }: { r: Review }) {
  const [history, set] = useState(false)
  const [all, expand] = useState(false)
  const s = r.summary
  return (
    <section className={'card detail ' + (all ? 'wide' : 'compact')}>
      <div className="tabs">
        <button aria-pressed={!history} onClick={() => set(false)}>
          Usage ledger ({s.lines.length})
        </button>
        <button aria-pressed={history} onClick={() => set(true)}>
          History ({r.history.length})
        </button>
      </div>
      <button className="expand" onClick={() => expand(!all)}>
        {all ? 'Compact columns' : 'Show all columns'}
      </button>
      <div
        className="scroll"
        tabIndex={0}
        role="region"
        aria-label={history ? 'History' : 'Usage ledger'}
      >
        {history ? (
          <table className="audit">
            <thead>
              <tr>
                {['Version', 'Decision', 'Role', 'UTC', 'Forecast', 'Offer'].map((x) => (
                  <th scope="col" key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.history.map((h) => (
                <tr key={h.version}>
                  <td>v{h.version}</td>
                  <td>
                    {names[h.action]} · {label[h.stage]}
                  </td>
                  <td>{h.actor}</td>
                  <td>{h.at.slice(0, 19).replace('T', ' ')}</td>
                  <td>{num(h.forecast)}</td>
                  <td>{money(h.quoteCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="ledger">
            <thead>
              <tr>
                {[
                  'Event ID',
                  'Usage day',
                  'Environment',
                  'Classification',
                  'Delivered',
                  'Eligible',
                ].map((x) => (
                  <th scope="col" key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.id}</td>
                  <td>Day {l.day}</td>
                  <td>{l.kind}</td>
                  <td>
                    <span className={'flag ' + l.status}>{l.status}</span>
                  </td>
                  <td>{num(l.units)}</td>
                  <td>{l.status === 'eligible' ? num(l.units) : '0'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <th />
                <th />
                <th />
                <th>{num(s.raw)}</th>
                <th>{num(s.eligible)}</th>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </section>
  )
}

export default function Home() {
  const [r, setReview] = useState<Review>()
  const [role, setRole] = useState('seller')
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [status, tell] = useState('')
  const [bps, pick] = useState(1500)
  const [preview, show] = useState<Summary>()
  const seq = useRef(0)
  const reload = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (error && !busy) reload.current?.focus()
  }, [error, busy])
  const slider = useRef<HTMLInputElement>(null)
  function commit(data: Review) {
    setReview(data)
    show(undefined)
    pick(data.summary.discountBps)
    warn('')
  }
  async function load(op?: Op) {
    const id = ++seq.current
    work(true)
    tell('')
    try {
      const response = await fetch(
        '/api/v1/' + (op ? 'actions' : 'review'),
        op
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Demo-Role': role },
              body: JSON.stringify({
                action: op,
                discountBps: op === 'submit' ? bps : r?.summary.discountBps,
                version: r?.version,
              }),
            }
          : { cache: 'no-store' },
      )
      const data = await response.json()
      if (id !== seq.current) return
      if (!response.ok)
        throw Error(
          response.status === 409
            ? 'Approval or submission blocked. The saved version changed. Refresh and compare the evidence.'
            : data.error,
        )
      commit(data)
      if (op === 'late') {
        // A retry can return a newer decision saved in another tab.
        const correction =
          r && data.version === r.version + 1 && data.history[0].action === 'late' && data.stage === 'draft'
        tell(
          correction
            ? 'Late usage recorded. This proposal is in draft.'
            : 'Duplicate ignored. The decision is unchanged.',
        )
      } else if (op) {
        tell(
          data.stage === 'approved'
            ? 'Approval saved.'
            : 'Offer submitted. Switch to Reviewer to continue.',
        )
      }
    } catch (e) {
      if (id === seq.current) warn(e instanceof Error ? e.message : 'Refresh and retry.')
    } finally {
      if (id === seq.current) work(false)
    }
  }
  useEffect(() => {
    void load()
    return () => {
      seq.current++
    }
  }, [])
  function discard() {
    seq.current++
    show(undefined)
    pick(r?.summary.discountBps ?? 1500)
    tell('')
  }
  async function change(n: number) {
    if (n === r?.summary.discountBps) {
      discard()
      return
    }
    const id = ++seq.current
    pick(n)
    show(undefined)
    tell('')
    try {
      const res = await fetch('/api/v1/review?discountBps=' + n, { cache: 'no-store' })
      const data = await res.json()
      if (id !== seq.current) return
      if (!res.ok || data.version !== r?.version) throw Error('Refresh to view the saved evidence.')
      show(data.summary)
    } catch {
      if (id === seq.current)
        warn('Preview unavailable or saved data changed. Refresh before continuing.')
    }
  }
  const s = preview ?? r?.summary
  const pending = r?.stage === 'pending',
    draft = r?.stage === 'draft',
    done = r?.stage === 'approved'
  const late = r?.history.find((h) => h.action === 'late')
  const base = r?.history.find((h) => h.version === (late?.version ?? 0) - 1)
  const disabled = busy || !!error
  const waiting = bps !== s?.discountBps
  const ruled = s
    ? [
        s.discountBps > 1000 ? 'Discount exceeds 10%.' : 'Discount meets the 10% limit.',
        s.utilizationBps / 100 +
          '% utilization ' +
          (s.utilizationBps < 8000 ? 'falls below' : 'meets') +
          ' the 80% floor.',
      ].join(' ')
    : ''
  return (
    <>
      <header>
        <div className="bound row">
          <div className="brand">
            Forecast Desk
          </div>
          <div className="mode">
            <span>Local demo</span>
            <label>
              Role{' '}
              <select
                value={role}
                disabled={busy}
                onChange={(e) => {
                  discard()
                  setRole(e.target.value)
                }}
              >
                <option value="seller">Seller</option>
                <option value="reviewer">Reviewer</option>
                <option value="viewer">Viewer</option>
              </select>
            </label>
          </div>
        </div>
      </header>
      <main className="bound">
        <div className="row title">
          <div>
            <div className="over">Synthetic commitment review &nbsp; / &nbsp; FD-001</div>
            <h1>
              {r?.account ?? 'Loading review…'}{' '}
              {r && (
                <span className={'flag ' + r.stage} data-testid="stage">
                  {label[r.stage]}
                </span>
              )}
            </h1>
          </div>
          <div className="controls">
            <a className="lab-link" href="/compare">Compare usage</a>
            <a className="lab-link" href="/replay">Replay usage</a>
            {r && <small data-testid="version">v{r.version}</small>}
            <button disabled={busy} onClick={() => load()}>
              ↻ Refresh
            </button>
          </div>
        </div>
        {error && (
          <div role="alert">
            {error}{' '}
            <button ref={reload} disabled={busy} onClick={() => load()}>
              Refresh now
            </button>
          </div>
        )}
        {!error && status && (
          <div className="message" role="status">
            {status}
          </div>
        )}
        {r && s && (
          <>
            {late && base && (
              <div className="compare">
                <b>What changed at v{late.version}?</b> Day 18 gained 10,000 production units. Forecast{' '}
                {num(base.forecast)} → {num(late.forecast)}. Fixed offer at correction: {money(late.quoteCents)}.
              </div>
            )}
            <div className="grid">
              <Projection s={s} />
              <section className="card pricing">
                <div className="row">
                  <h2>Fixed offer</h2>
                  <small>{waiting ? 'Updating…' : preview ? 'Preview' : 'Next 30 days'}</small>
                </div>
                <div className="headline">
                  <strong data-testid="quote">{money(s.quoteCents)}</strong> USD
                </div>
                <p>List {money(s.listCents)} for 200,000 units</p>
                <div className="row">
                  <label htmlFor="discount">Discount</label>
                  <b>{bps / 100}%</b>
                </div>
                <input
                  ref={slider}
                  id="discount"
                  type="range"
                  min="0"
                  max="2500"
                  step="100"
                  value={bps}
                  aria-valuetext={bps / 100 + ' percent'}
                  disabled={disabled || role !== 'seller' || !draft}
                  onChange={(e) => change(Number(e.target.value))}
                />
                <div className="row ends">
                  <small>0%</small>
                  {bps !== r.summary.discountBps && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        discard()
                        slider.current?.focus()
                      }}
                    >
                      Undo preview
                    </button>
                  )}
                  <small>25%</small>
                </div>
                <div className={'policy ' + (done ? 'good' : '')}>
                  <b>{done ? 'Approved' : s.approvalNeeded ? 'Reviewer required' : 'Within policy'}</b>
                  {ruled}
                </div>
                {!done && (
                  <button
                    className="primary"
                    disabled={disabled || waiting || (draft ? role !== 'seller' : role !== 'reviewer')}
                    onClick={() => load(pending ? 'approve' : 'submit')}
                  >
                    {pending
                      ? 'Approve offer'
                      : s.approvalNeeded
                        ? 'Submit for review'
                        : 'Submit for automatic approval'}
                  </button>
                )}
                {!done && (draft ? role !== 'seller' : role !== 'reviewer') && (
                  <small>Switch to {draft ? 'Seller to submit' : 'Reviewer to approve'}.</small>
                )}
              </section>
            </div>
            <section className="scenario row" aria-label="Local simulation">
              <div>
                <b>Local simulation · Test a late delivery</b>
                <p>
                  {late
                    ? 'Replay the same event to check that the decision survives.'
                    : 'Add 10,000 units to day 18. The first delivery reopens this proposal.'}{' '}
                  {role !== 'reviewer' ? 'Switch to Reviewer to try it.' : ''}
                </p>
              </div>
              <button disabled={disabled || role !== 'reviewer'} onClick={() => load('late')}>
                {late ? 'Replay delivery' : 'Record late event'}
              </button>
            </section>
            <Details r={r} />
          </>
        )}
        <footer>
          Synthetic usage · Selectable roles · Local simulation only · No contract or billing actions
        </footer>
      </main>
    </>
  )
}
