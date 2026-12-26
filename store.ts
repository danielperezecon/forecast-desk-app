import { DatabaseSync } from 'node:sqlite'
import { fixture, summarize, type Usage } from './core.ts'

export class Fault extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

type Stage = 'draft' | 'pending' | 'approved'
type Snapshot = {
  version: number, stage: Stage, action: string, actor: string, at: string,
  forecast: number, quoteCents: number, discountBps: number, late: number
}
const lateEvent: Usage = { id:'evt-05', day:18, kind:'production', units:10000 }

function calculate(late: number, discount: number) {
  if (!Number.isInteger(discount) || discount < 0 || discount > 2500)
    throw new Fault(400,'Use an integer discount from 0 to 2,500 basis points.')
  return summarize(late ? [...fixture,lateEvent] : fixture, discount)
}

// Each mutation appends a complete scenario snapshot. This is deliberately one account.
export function desk(file: string) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout = 2500;
    CREATE TABLE IF NOT EXISTS reviews (
      version INTEGER PRIMARY KEY, stage TEXT NOT NULL, action TEXT NOT NULL,
      actor TEXT NOT NULL, at TEXT NOT NULL, forecast INTEGER NOT NULL,
      quoteCents INTEGER NOT NULL, discountBps INTEGER NOT NULL, late INTEGER NOT NULL
    ) STRICT;`)
  const insert = db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)')
  const history = db.prepare('SELECT * FROM reviews ORDER BY version DESC')
  function append(version:number,stage:Stage,action:string,actor:string,late:number,bps:number) {
    const s = calculate(late,bps)
    insert.run(version,stage,action,actor,new Date().toISOString(),s.forecast,s.quoteCents,bps,late)
  }
  function transaction<T>(change:()=>T):T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = change()
      db.exec('COMMIT')
      return result
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  transaction(()=>{
    if (!history.get()) append(1,'draft','seed','system',0,1500)
  })
  function review(preview?: number) {
    const rows = history.all() as unknown as Snapshot[]
    const latest = rows[0]
    if (preview !== undefined && latest.stage!=='draft' && preview!==latest.discountBps)
      throw new Fault(409,'This quote has already been submitted. Refresh the review.')
    return {
      account:'Northwind AI', version:latest.version, stage:latest.stage,
      summary:calculate(latest.late,preview ?? latest.discountBps),
      history:rows.map(({late,...entry})=>entry)
    }
  }
  function apply(role:string,body:unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).sort().join(',')!=='action,discountBps,version')
      throw new Fault(400,'Supply exactly action, version and discountBps.')
    const {action,discountBps,version} = body as Record<string,unknown>
    if (action!=='submit' && action!=='approve' && action!=='late')
      throw new Fault(400,'Unknown review action.')
    if (role !== (action==='submit'?'seller':'reviewer'))
      throw new Fault(403,'This demo role cannot perform the requested action.')
    if (typeof discountBps!=='number' || typeof version!=='number' || !Number.isSafeInteger(version) || version<1)
      throw new Fault(400,'Invalid discount or version.')
    return transaction(()=>{
      const now = history.get() as unknown as Snapshot
      const desired = calculate(now.late,discountBps)
      // The late-event button always replays the same immutable delivery.
      if (action==='late' && now.late===1) return review()
      if (version!==now.version) throw new Fault(409,'A newer review exists. Refresh and check its evidence.')
      let stage: Stage
      if (action==='late') {
        // Never allow an ingestion event to set the discount.
        stage='draft'
      } else if (action==='approve') {
        if (now.stage!=='pending' || discountBps!==now.discountBps)
          throw new Fault(409,'Approve only the exact pending quote. Refresh to see the latest version.')
        stage='approved'
      } else {
        if (now.stage!=='draft') throw new Fault(409,'Only a draft can be submitted.')
        stage=desired.approvalNeeded?'pending':'approved'
      }
      append(now.version+1,stage,action,role,action==='late'?1:now.late,
        action==='late'?now.discountBps:discountBps)
      return review()
    })
  }
  return {review,apply,close:()=>db.close()}
}
