import type { PoolClient } from 'pg'
import { commercialTerms } from '../core.ts'
import { compareForecasts, movement, replay } from '../lab/policy.ts'
import { endOfWindow, snapshot } from '../replay/history.ts'
import type { Delivery } from '../replay/import.ts'
import type { Resource, Snapshot } from './proposal.ts'

export function evaluate(events: Delivery[]) {
  const { accountId, periodStart } = events[0]
  const scope = { accountId, periodStart, rows: events.map((event,line) => ({ event,line })) }
  const end = endOfWindow(scope)
  const cutoff = events.reduce((at,e) => e.receivedAt > at ? e.receivedAt : at,end)
  const positions: number[] = []
  const resolved = snapshot(scope,cutoff,positions)
  const problems = resolved.problems
  if (!resolved.evidence.some(e => e.status === 'eligible' || e.status === 'voided'))
    problems.push('No production evidence in the observation window.')
  function measure(rows: typeof resolved) {
    try {
      const { eligible, forecast } = replay({ approvalId:'ledger',state:'approved',discountBps:0,
        reviewed:[...rows.active.values()] }, { discountBps:0,arrivals:[],voids:[] }).before
      return { eligible,forecast }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      return null
    }
  }
  const totals = measure(resolved)
  if (!totals) problems.push('Unsafe projection. Correct the source quantities.')
  const atEnd = snapshot(scope,end)
  const reconstructed = atEnd.problems.length ? null : measure(atEnd)
  const excluded: Record<string,number> = {}
  for (const { status } of resolved.evidence) if (status !== 'eligible') excluded[status] = (excluded[status] ?? 0)+1
  return { basis: { end, cutoff, totals, excluded, problems, reconstructed, count:events.length },
    // Freeze each classification in arrival order, referencing the immutable delivery array.
    rows: resolved.evidence.map((e,i) => ({ index: positions[i], status:e.status, late:e.late, reason:e.reason })) }
}
export type Basis = ReturnType<typeof evaluate>['basis']
export function rules(units: number, discount: number, basis?: Basis) {
  const result = commercialTerms(units,discount)
  return { model:basis ? 'usage-v1' : 'supplied projection',
    projection:basis ? 'Days 1–20 UTC × 30/20, half up once' : null, observationEnd:basis?.end ?? null, currencyRule:'Integer USD cents, exact basis points',
    movement, reasons:['Independent approval required', ...(discount > result.discountLimit ? ['Discount above limit'] : []),
      ...(result.utilizationBps < result.utilizationFloor ? ['Below utilization floor'] : [])] }
}

export function reconcile(original: Snapshot, basis: Basis, discount: number | null) {
  if (basis.problems.length || !basis.totals || discount === null) return { advice:'withheld',
    reasons: discount === null ? ['Unsupported commercial terms'] : basis.problems, delta:null }
  const before = { forecast:Number(original.units),lowUsage:original.utilization < original.utilizationFloor }
  const forecast = basis.totals.forecast
  const after = { forecast,lowUsage:commercialTerms(forecast,discount).utilizationBps < original.utilizationFloor }
  const { advice, reasons, delta } = compareForecasts('frozen','approved',before,after,original.discount !== discount)
  return { advice, reasons, delta }
}

export async function ingest(client: PoolClient, key: Resource, actor: string, requestId: string, events: Delivery[], mode: 'baseline' | 'append') {
  const [workspace,account,reference] = key
  const period = [workspace,account,events[0].periodStart]
  if (!(await client.query('SELECT business.lock_import($1,$2,$3,$4) AS locked',[...period,reference])).rows[0].locked)
    return { status:404 }
  const encoded = JSON.stringify(events)
  const saved = (await client.query(`SELECT revision, reference=$6 AND deliveries=$7::jsonb AND mode=$8 AS exact FROM business.batch
    WHERE workspace_id=$1 AND account_id=$2 AND starts=$3 AND actor=$4 AND request_id=$5`,
    [...period,actor,requestId,reference,encoded,mode])).rows[0]
  if (saved) return saved.exact ? { status:200,outcome:'replayed',revision:saved.revision } : { status:409 }
  const previous = await client.query<{ deliveries:Delivery[] }>(`SELECT deliveries FROM business.batch
    WHERE workspace_id=$1 AND account_id=$2 AND starts=$3 ORDER BY revision`,period)
  if (mode !== (previous.rows.length ? 'append' : 'baseline')) return { status:409,refresh:true }
  const evaluation = evaluate(previous.rows.flatMap(row => row.deliveries).concat(events))
  const { basis } = evaluation
  const { rows:[{revision}] } = await client.query(`SELECT business.advance($1,$2,$3,$4) AS revision`,
    [...period,basis.totals?.forecast ?? null])
  await client.query(`INSERT INTO business.batch(workspace_id,account_id,starts,revision,actor,request_id,reference,deliveries,evaluation,mode)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[...period,revision,actor,requestId,reference,encoded,evaluation,mode])
  const decisions = await client.query(`SELECT d.reference,d.version,d.snapshot,o.discount_bps FROM business.decision d
    JOIN business.offer o USING(workspace_id,account_id,reference) WHERE workspace_id=$1 AND account_id=$2
    AND o.starts=$3 AND d.command='approve'`,period)
  for (const decision of decisions.rows) {
    const result = reconcile(decision.snapshot,basis,decision.discount_bps)
    if (result.advice === 'request-review') await client.query(`INSERT INTO business.follow_up
      (workspace_id,account_id,starts,revision,reference,version,reasons) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT DO NOTHING`,[...period,revision,decision.reference,decision.version,JSON.stringify(result.reasons)])
  }
  return { status:200,outcome:'applied',revision,problems:basis.problems }
}

// Original evidence depends exclusively on the decision and immutable revisions.
export async function dossier(client: PoolClient, key: Resource, original: boolean) {
  // Current reads span statements. Pin the offer and period before observing
  // the approval so a concurrent commit cannot pair two different states.
  if (!original && !(await client.query('SELECT business.lock_offer($1,$2,$3) AS locked',key)).rows[0].locked) return null
  const { rows:[decision] } = await client.query(`SELECT version, actor, display_name, submitter,
    to_char(recorded AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded,snapshot
    FROM business.decision WHERE workspace_id=$1 AND account_id=$2 AND reference=$3 AND command='approve'`,key)
  const [workspace,account,reference] = key
  const identity = { workspace,account,reference,approval:decision ?? null,
    completeness:!decision ? 'Not approved' : decision.snapshot.basis ? 'Source ledger' : 'Incomplete: aggregate only, no source history' }
  if (original && !decision) return null
  if (original && !decision.snapshot.basis) return { ...identity, timeline:[],rows:[] }
  let head = decision?.snapshot
  if (!original) {
    const { rows } = await client.query(`SELECT p.starts::text,p.revision,p.projected_units AS units,o.discount_bps AS discount,
      o.fixed_cents AS "fixedCents",o.terms_version AS terms,a.policy_version AS policy,
      (SELECT jsonb_build_object('revision',revision::text,'reasons',reasons) FROM business.follow_up f WHERE f.workspace_id=$1 AND f.account_id=$2 AND f.reference=$3) AS follow
      FROM business.offer o JOIN business.period p USING(workspace_id,account_id,starts)
      JOIN business.account a USING(workspace_id,account_id) WHERE workspace_id=$1 AND account_id=$2 AND reference=$3`,key)
    if (!rows.length) return null
    head = rows[0]
  }
  const batches = (await client.query(`SELECT revision, actor,
    to_char(ingested AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ingested,
    deliveries, CASE WHEN revision=$4 THEN evaluation END AS evaluation FROM business.batch
    WHERE workspace_id=$1 AND account_id=$2 AND starts=$3 AND revision<=$4 ORDER BY revision`,
    [workspace,account,head.starts,head.revision])).rows
  const timeline = batches.map(({ revision,actor,ingested,deliveries }) => ({ revision,actor,ingested,count:deliveries.length }))
  const events = batches.flatMap(b => b.deliveries.map((event:Delivery) => ({ ...event,revision:b.revision })))
  const evaluation: ReturnType<typeof evaluate> | undefined = batches.at(-1)?.evaluation
  if (!evaluation && (original || batches.length)) throw Error('Missing evidence revision')
  const rows = evaluation?.rows.map(({index,...classification}) => ({ ...events[index], ...classification })) ?? []
  const current = original ? {} : { current:{ ...head,basis:evaluation?.basis ?? null },
    impact:decision && evaluation ? reconcile(decision.snapshot,evaluation.basis,head.discount) : null }
  return { ...identity,...current,timeline,rows }
}

// Flatten all fields, including policy and audit metadata, without allowing
// spreadsheet formulas, delimiters or newlines from opaque identity values.
export function spreadsheet(data: object) {
  const lines = ['field,value']
  function visit(path:string,value:unknown) {
    if (value && typeof value === 'object' && Object.keys(value).length) {
      for (const [k,v] of Object.entries(value)) visit(`${path}.${k}`,v)
    } else lines.push(`${path},${typeof value === 'string' ? 'text:'+encodeURIComponent(value) : JSON.stringify(value)}`)
  }
  visit('evidence',data)
  return lines.join('\r\n')+'\r\n'
}
