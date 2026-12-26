import { notFound } from 'next/navigation'
import { commitment, cutoff, movement } from '../../../lab/policy.ts'
import { compare, scenarios, type Scenario } from '../../../lab/scenarios.ts'
import './lab.css'

export const metadata = { title: 'Usage comparison • Forecast Desk' }
export const dynamicParams = false
export function generateStaticParams() {
  return [{ scenario: [] }, ...scenarios.map(({ id }) => ({ scenario: [id] }))]
}

const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 })
const change = (value: number) => (value > 0 ? '+' : '') + number(value)
const percent = (units: number) => units * 100 / commitment
const actions = {
  retain: 'Retain approval',
  'request-review': 'Request review',
  'linked-follow-up': 'Link a follow-up',
}
const explanation: Record<Scenario['id'], string> = {
  retry: 'The approved ledger already includes evt-02 with these same units and day. Count it only once.',
  later: 'Day 21 falls outside the approved window. Leave this usage for the next estimate.',
  small: 'One correction stays below the 5-point trigger and keeps usage above 80%.',
  drift: 'Each correction adds 3 points. Together they exceed the 5-point trigger measured from approval.',
  threshold: 'One extra unit moves usage from below to above 80%. The discount flag stays on.',
  signed: 'The change exceeds 5 points. Preserve the signature and link the new evidence instead of reopening the offer.',
}

export default async function Comparison({ params }: { params: Promise<{ scenario?: string[] }> }) {
  const { scenario = [] } = await params
  const selected = scenarios.find(item => item.id === (scenario[0] ?? 'drift'))
  if (!selected || scenario.length > 1) notFound()
  const { id, label, decision, arrivals, version, quoteCents, before, after, delta, advice } = compare(selected)
  const signed = decision.state === 'signed'
  return (
    <>
      <header>
        <div className="bound row">
          <div className="brand">Forecast Desk</div>
          <a className="lab-link" href="/">Back to review</a>
        </div>
      </header>
      <main className="bound lab">
        <div className="title">
          <div className="over">Policy lab v{version} · Synthetic · Read only</div>
          <h1>Compare usage</h1>
        </div>
        <div className="lab-layout">
          <nav aria-label="Scenarios">
            <ul>
              {scenarios.map(item => (
                <li key={item.id}>
                  <a href={`/compare/${item.id}`} aria-current={item.id === id ? 'page' : undefined}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <article>
            <section className="card">
              <div className="row">
                <h2>{label}</h2>
                <span className="flag">{decision.approvalId} · {signed ? 'Signed' : 'Approved'}</span>
              </div>
              <div className={`advice ${advice === 'retain' ? 'good' : 'pending'}`}>
                <strong>Lab advice: {actions[advice]}</strong>
                <p>{explanation[id]}</p>
              </div>
              <table aria-label="Usage before and after arrivals">
                <thead>
                  <tr><th scope="col">Usage</th><th scope="col">At approval</th><th scope="col">After</th></tr>
                </thead>
                <tbody>
                  <tr><th scope="row">Eligible units</th><td>{number(before.eligible)}</td><td>{number(after.eligible)}</td></tr>
                  <tr><th scope="row">Projected units</th><td>{number(before.forecast)}</td><td>{number(after.forecast)}</td></tr>
                  <tr><th scope="row">Utilization</th><td>{number(percent(before.forecast))}%</td><td>{number(percent(after.forecast))}%</td></tr>
                </tbody>
              </table>
              <div className="movement">
                <b>{change(delta)} projected units</b>
                <b>{change(percent(delta))} percentage points</b>
              </div>
              <p>Day {cutoff} cutoff · 30-day projection · {number(commitment)} units committed</p>
              <p className="terms pricing"><b>${number(quoteCents / 100)} fixed offer.</b> Usage estimates do not set the price.
                The {decision.discountBps / 100}% discount still exceeds 10%.</p>
            </section>
            <section className="card">
              <h2>Evidence in arrival order</h2>
              <p>Production meter events received after {signed ? 'signature' : 'approval'}.</p>
              <ol>
                {arrivals.map(row => (
                  <li key={row.id}><b>{row.id}</b> · Day {row.day} · {number(row.units)} {row.units === 1 ? 'unit' : 'units'}</li>
                ))}
              </ol>
              <p>Lab triggers: a discount change, crossing 80% utilization or moving at least {number(movement)} projected units from approval.</p>
              <p className="terms"><b>Running review:</b> The first late correction always reopens the proposal.
                Stale approvals stay blocked. This lab cannot change the review or sign an offer.</p>
            </section>
          </article>
        </div>
      </main>
    </>
  )
}
