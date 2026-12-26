import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { config } from '../../../postgres/fixture.ts'
import { inAccount } from '../../../postgres/transaction.ts'
import { proposal } from '../../../postgres/proposal.ts'
import { dossier } from '../../../postgres/evidence.ts'
import { base, reset, send } from './corrections.mjs'

// Capture the real scoped SELECTs. Never re-execute a locking function or
// print a plan expression: constants and filters can contain identifiers.
async function plans(admin,env,workspace,reviewer) {
  await admin.query('ANALYZE business.batch; ANALYZE business.decision; ANALYZE business.offer')
  const pool = new Pool(config(env.FD_DATABASE,'fd_domain'))
  const scope = {verifiedActor:reviewer.id,workspace,account:base.accountId}
  try {
    await inAccount(pool,scope,async (client,access)=>{
      assert.equal(access,'reviewer')
      const key = [workspace,scope.account,'FD-001']
      const selected = []
      const db = {query(sql,args) {
        if (/SELECT w.label,|SELECT revision, actor,/.test(sql)) selected.push([sql,args])
        return client.query(sql,args)
      }}
      await proposal(db,key,reviewer.id,access)
      await dossier(db,key,true)
      await dossier(db,key,false)
      assert.equal(selected.length,3)
      for (const [i,[sql,args]] of selected.entries()) {
        const result = await client.query('EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT, FORMAT JSON) '+sql,args)
        const [plan] = result.rows[0]['QUERY PLAN']
        const nodes = []
        function visit(node) {
          nodes.push([node['Node Type'],node['Actual Rows'],node['Shared Hit Blocks'],node['Shared Read Blocks']])
          for (const child of node.Plans ?? []) visit(child)
        }
        visit(plan.Plan)
        assert.equal(nodes[0][1],[1,1,5][i])
        console.log('Scoped plan', ['workspace','original','current'][i],JSON.stringify({nodes,
          execution:plan['Execution Time'],planning:plan['Planning Time'],serialization:plan.Serialization}))
      }
    })
  } finally { await pool.end() }
}

export function layers(events,groups) {
  const byId = new Map(events.map(event=>[event.request_id,event]))
  const seen = new Set()
  for (const [name,ids] of groups) {
    const operation = name==='workspace' ? 'read' : /^(csv|ndjson)/.test(name) ? 'import' : name
    for (const id of ids) {
      assert.ok(!seen.has(id),'Repeated measurement ID')
      seen.add(id)
      assert.equal(byId.get(id)?.operation,operation)
    }
    const rows = ids.map(id=>byId.get(id))
    assert.equal(rows.length,20)
    assert.ok(rows.every(row=>row?.outcome==='ok' && row.db_query_ms>0))
    assert.ok(rows.some(row=>row.db_wait_ms>0))
    for (const field of ['duration_ms','db_wait_ms','db_query_ms']) {
      const values = rows.map(row=>row[field]).sort((a,b)=>a-b)
      console.log('Server p50/p95',name,field,values[9],values[18])
    }
  }
}

// Milestone E: measure first writes only, never receipt replays. Setup and resets are outside sample windows.
export async function profile({browser,admin,env,start,login,seller,reviewer,url,api}) {
  const stop = await start(env)
  const a = await browser.newContext(), b = await browser.newContext()
  const workspace = url.split('/').at(-3)
  const times = new Map()
  async function measure(name,i,tab,target,body,count=1) {
    const result = await tab.evaluate(async ({target,body,count})=>{
      const start = performance.now()
      const requests = await Promise.all(Array.from({length:count},async ()=>{
        const begin = performance.now()
        const response = await fetch(target,body ? {method:'POST',headers:{'content-type':'application/json','x-desk-request':'1'},body:JSON.stringify(body)} : {})
        const data = await response.arrayBuffer()
        return {id:response.headers.get('x-correlation-id'),ms:performance.now()-begin,status:response.status,bytes:data.byteLength,
          applied:!body || JSON.parse(new TextDecoder().decode(data)).outcome==='applied'}
      }))
      return {requests,wall:performance.now()-start}
    },{target,body,count})
    for (const r of result.requests) {
      assert.equal(r.status,200); assert.ok(r.bytes && r.applied)
    }
    if (i<0) return
    if (!times.has(name)) times.set(name,{ids:[],ms:[],wall:0,bytes:0,count})
    const sample = times.get(name)
    sample.wall+=result.wall
    for (const r of result.requests) { sample.ids.push(r.id); sample.ms.push(r.ms); sample.bytes+=r.bytes }
  }
  try {
    await reset(admin)
    await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'reviewer')`,[workspace,reviewer.id])
    const s = await login(a,seller,1400,false), r = await login(b,reviewer,1400,false)
    const append = async index => {
      const events = Array.from({length:1000},(_,i)=>({...base,quantity:100,eventId:`batch-${index}-${i}`}))
      const response = await send(s,url,events,randomUUID(),{'x-import-mode':index?'append':'baseline'})
      assert.equal(response.status(),200)
    }
    console.log('Profile: 1,000 deliveries at approval, four later 1,000-row batches; browser bytes through body completion')
    await append(0)
    for (let i=-2;i<20;i++) {
      await admin.query('TRUNCATE business.follow_up,business.receipt,business.decision')
      for (const [command,tab] of [['submit',s],['approve',r]]) {
        const {expected} = await (await tab.request.get(api)).json()
        await measure(command,i,tab,api,{command,expected,requestId:randomUUID()})
      }
    }
    for (let i=1;i<=4;i++) await append(i)
    await plans(admin,env,workspace,reviewer)
    for (const [name,target] of [['workspace',api],['original',url+'/original.json'],['current',url+'/current.json']]) {
      for (let i=-1;i<10;i++) await measure(name,i,r,target,null,2)
    }
    for (const [operation,{ms,wall,bytes,count}] of times) {
      ms.sort((a,b)=>a-b)
      assert.equal(ms.length,20)
      console.log('Browser fetch',JSON.stringify({operation,concurrency:count,warmups:2,n:ms.length,errors:0,bytes,
        p50:ms[9],p95:ms[18],requestsPerSecond:ms.length*1000/wall}))
    }
  } finally {
    await a.close(); await b.close()
    const events = await stop()
    await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2',[workspace,reviewer.id])
    layers(events,Array.from(times,([name,sample])=>[name,sample.ids]))
  }
}
