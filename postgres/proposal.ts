import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'
import { reconcile, rules, type Basis } from './evidence.ts'
import { commercialTerms } from '../core.ts'

export type Resource = [workspace: string, account: string, reference: string]
type Command = 'submit' | 'approve'
export type Snapshot = {
  basis?: Basis; rules?: ReturnType<typeof rules>
  starts: string; units: string; revision: string; policy: number; terms: number
  fixedCents: string; discount: number; listCents: number; commitment: number
  discountLimit: number; utilizationFloor: number; utilization: number; currency: 'USD'
}
type Entry = { command: Command; version: number; actor: string; name: string; recorded: string; snapshot: Snapshot }
type Row = Pick<Snapshot, 'starts' | 'revision' | 'policy' | 'terms' | 'fixedCents'> &
  { discount: number | null; label: string; history: Entry[]; evaluation: Basis | null; units: string | null; follow: { revision:string; reasons:string[] } | null }
type Expected = { version: number; terms: number; policy: number; revision: string; fingerprint: string }
export type Request = { command: Command; requestId: string; expected: Expected }

export function valid(body: Request) {
  const { command, requestId, expected: e } = body ?? {}
  return (command === 'submit' || command === 'approve') && Object.keys(body).length === 3 &&
    typeof requestId === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(requestId) &&
    e && Object.keys(e).length === 5 && [e.version,e.terms,e.policy].every(n => Number.isSafeInteger(n) && n > 0) &&
    typeof e.revision === 'string' && /^\d+$/.test(e.revision) && typeof e.fingerprint === 'string' && /^[a-f\d]{64}$/.test(e.fingerprint)
}

function fingerprint(key: Resource, actor: string, snapshot: Snapshot | Row, last?: Entry) {
  return createHash('sha256').update(JSON.stringify([key, actor, last?.version ?? 1, last?.actor, last?.recorded, snapshot])).digest('hex')
}

export async function proposal(client: PoolClient, key: Resource, actor: string, access: 'seller' | 'reviewer') {
  const { rows: [row] } = await client.query<Row>(`
    SELECT w.label, p.starts::text, p.projected_units AS units, p.revision, a.policy_version AS policy,
      o.fixed_cents AS "fixedCents", o.discount_bps AS discount, o.terms_version AS terms,
      (SELECT evaluation->'basis' FROM business.batch b WHERE b.workspace_id=$1 AND b.account_id=$2
        AND b.starts=p.starts AND b.revision=p.revision) AS evaluation,
      (SELECT jsonb_build_object('revision',revision::text,'reasons',reasons) FROM business.follow_up f WHERE f.workspace_id=$1 AND f.account_id=$2 AND f.reference=$3) AS follow,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('command',d.command,'actor',d.actor,'name',d.display_name,
        'version',d.version,'recorded',d.recorded,'snapshot',d.snapshot) ORDER BY d.version)
        FROM business.decision d WHERE d.workspace_id=$1 AND d.account_id=$2 AND d.reference=$3),'[]') AS history
    FROM business.offer o JOIN business.workspace w USING (workspace_id)
    JOIN business.account a USING (workspace_id,account_id)
    JOIN business.period p USING (workspace_id,account_id,starts)
    WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.reference=$3`, key)
  if (!row) return null
  const { label, history, evaluation, follow, ...inputs } = row
  const last = history.at(-1)
  if (last?.command === 'approve') {
    const { terms, policy, revision } = last.snapshot
    const comparison = evaluation ? { basis:evaluation, revision:row.revision, follow,
      discount:row.discount, ...reconcile(last.snapshot,evaluation,row.discount) } : null
    return { label, account: key[1], reference: key[2], access, ...last.snapshot, history, status: 'Approved', comparison,
      expected: { version: last.version, terms, policy, revision, fingerprint: fingerprint(key,actor,last.snapshot,last) }, action: null, ownSubmission: false }
  }
  if (row.discount === null || row.units === null) {
    const { terms, policy, revision } = row
    return { label, account: key[1], reference: key[2], access, ...inputs, ...(evaluation ? {basis:evaluation} : {}), discount: row.discount, history,
      status: row.units === null ? 'Projection unavailable' : 'Terms unavailable', action: null, ownSubmission: false,
      expected: { version: last?.version ?? 1, terms, policy, revision, fingerprint: fingerprint(key,actor,row,last) } }
  }
  const { quoteCents, listCents, commitment, discountLimit, utilizationFloor, utilizationBps } =
    commercialTerms(Number(row.units), row.discount)
  const snapshot: Snapshot = { ...inputs, units:row.units, ...(evaluation ? { basis:evaluation } : {}), discount: row.discount, fixedCents: String(quoteCents), listCents, commitment,
    discountLimit, utilizationFloor, utilization: utilizationBps, currency: 'USD' }
  const { rules: priorRules, ...prior } = last?.snapshot ?? {}
  const changed = Boolean(last && (!isDeepStrictEqual(prior, snapshot) ||
    (priorRules && !isDeepStrictEqual(priorRules,rules(Number(row.units),row.discount,evaluation ?? undefined)))))
  const version = last?.version ?? 1
  const expected = { version, terms: row.terms, policy: row.policy, revision: row.revision,
    fingerprint: fingerprint(key,actor,snapshot,last) }
  const consistent = row.fixedCents === snapshot.fixedCents
  const withheld = Boolean(evaluation?.problems.length)
  const status = withheld ? 'Evidence disputed' : !consistent ? 'Terms unavailable' : changed ? 'Needs resubmission' : last ? 'Pending review' : 'Draft'
  const action: Command | null = withheld || !consistent ? null : access === 'seller' && (!last || changed) ? 'submit' :
    access === 'reviewer' && last && !changed && last.actor !== actor ? 'approve' : null
  return { label, account: key[1], reference: key[2], access, ...snapshot,
    expected, status, action, history, ownSubmission: last?.command === 'submit' && last.actor === actor }
}

export async function decide(client: PoolClient, key: Resource, actor: string, name: string,
  access: 'usage' | 'admin' | 'seller' | 'reviewer', request: Request) {
  const { command, expected, requestId } = request
  const denied = { status: 403, message: 'You cannot perform this action.' }
  if (access === 'usage' || access === 'admin' || (access === 'seller') !== (command === 'submit')) return denied
  if (!(await client.query('SELECT business.lock_offer($1,$2,$3) AS locked', key)).rows[0].locked)
    return { status: 404, message: 'Offer not found.' }
  const conflict = (message: string) => ({ status: 409, message, refresh: true })
  const scope = [...key,actor,command,requestId,expected]
  const { rows: [saved] } = await client.query(`SELECT version, payload=$7::jsonb AS exact FROM business.receipt
    WHERE workspace_id=$1 AND account_id=$2 AND reference=$3 AND actor=$4 AND command=$5 AND request_id=$6`, scope)
  if (saved) return saved.exact ? { status: 200, outcome: 'replayed', command, version: saved.version } :
    conflict('This request ID was already used with different details.')
  // READ COMMITTED: the statement which waited may still see the previous version.
  const offer = await proposal(client, key, actor, access)
  if (!offer) return { status: 404, message: 'Offer not found.' }
  if (command === 'approve' && offer.ownSubmission) return denied
  const { expected: current, history, status, action, ownSubmission, access: role, label, reference, account, ...snapshot } = offer
  const changes = [['version','Proposal'],['terms','Terms'],['policy','Policy'],['revision','Evidence']] as const
  const stale = changes.filter(([field]) => expected[field] !== current[field]).map(([,label]) => label)
  if (stale.length) return conflict(`${stale.join(', ')} changed. Review the latest details.`)
  if (current.fingerprint !== expected.fingerprint) return conflict('Submission, offer details or signed-in user changed.')
  if (action !== command) return conflict(`Current status: ${status}. Review the latest details.`)
  if (snapshot.discount === null || snapshot.units === null) return conflict('Terms unavailable.')
  const version = current.version + 1
  await client.query(`INSERT INTO business.decision
    (workspace_id,account_id,reference,version,command,actor,display_name,submitter,snapshot)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [...key,version,command,actor,name,
      command === 'submit' ? actor : history.at(-1)!.actor,{ ...snapshot,rules:rules(Number(snapshot.units),snapshot.discount,snapshot.basis) }])
  await client.query(`INSERT INTO business.receipt
    (workspace_id,account_id,reference,actor,command,request_id,payload,version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [...scope,version])
  return { status: 200, outcome: 'applied', command, version }
}
