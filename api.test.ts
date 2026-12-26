import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDesk } from './server.ts'

async function open(file=':memory:') {
  const app=createDesk(file)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const addr=app.address()
  if(!addr || typeof addr==='string') throw Error('Expected port')
  const base='http://127.0.0.1:'+addr.port
  async function get(query='') { return fetch(base+'/api/v1/review'+query) }
  async function post(role:string,action:string,version:number,discountBps=1500,more={}) {
    return fetch(base+'/api/v1/actions',{method:'POST',
      headers:{'content-type':'application/json','x-demo-role':role},
      body:JSON.stringify({action,version,discountBps,...more})})
  }
  async function stop() { app.close(); await once(app,'close') }
  return {base,get,post,stop}
}
test('real HTTP preview is reversible and does not change the stored quote',async t=>{
  const c=await open();t.after(c.stop)
  const p=await (await c.get('?discountBps=1000')).json()
  assert.equal(p.summary.quoteCents,18000000)
  assert.equal(p.summary.approvalNeeded,false)
  const r=await (await c.get()).json()
  assert.equal(r.version,1);assert.equal(r.stage,'draft')
  assert.equal(r.summary.forecast,180000)
  assert.equal(r.summary.quoteCents,17000000)
})
test('real HTTP request path rejects accidental privilege and price overrides',async t=>{
  const c=await open();t.after(c.stop)
  for(const [role,a] of [['seller','approve'],['reviewer','submit'],['viewer','submit'],['seller','late'],['owner','approve']]) {
    assert.equal((await c.post(role,a,1)).status,403)
  }
  assert.equal((await c.post('seller','submit',1,1500,{quoteCents:3})).status,400)
  assert.equal((await c.post('seller','submit',1,2501)).status,400)
  assert.equal((await c.post('reviewer','approve',1)).status,409)
  assert.equal((await (await c.get()).json()).history.length,1)
})
test('a late event invalidates a decision, a stale reviewer gets 409, a replay is inert',async t=>{
  const c=await open();t.after(c.stop)
  const p=await (await c.post('seller','submit',1)).json()
  assert.equal(p.stage,'pending')
  assert.equal((await c.post('reviewer','approve',2,1000)).status,409)
  const late=await (await c.post('reviewer','late',2,500)).json()
  assert.equal(late.stage,'draft');assert.equal(late.version,3)
  assert.equal(late.summary.forecast,195000);assert.equal(late.summary.discountBps,1500)
  assert.equal((await c.post('reviewer','approve',p.version)).status,409)
  assert.deepEqual(await (await c.post('reviewer','late',2)).json(),late)
  await c.post('seller','submit',3)
  const approved=await (await c.post('reviewer','approve',4)).json()
  assert.equal(approved.stage,'approved')
  assert.deepEqual(approved.history.map((s:{action:string})=>s.action),['approve','submit','late','submit','seed'])
  assert.deepEqual(await (await c.post('reviewer','late',5)).json(),approved)
})
test('a policy-approved offer also reopens for genuinely new evidence',async t=>{
  const c=await open();t.after(c.stop)
  assert.equal((await (await c.post('seller','submit',1,1000)).json()).stage,'approved')
  assert.equal((await c.get('?discountBps=1200')).status,409)
  const result=await (await c.post('reviewer','late',2)).json()
  assert.equal(result.stage,'draft');assert.equal(result.summary.discountBps,1000)
})
test('two actual HTTP servers on one SQLite file cannot commit two submissions for version one',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'desk-'));const path=join(dir,'db')
  const a=await open(path);const b=await open(path)
  try {
    const results=await Promise.all([a.post('seller','submit',1),b.post('seller','submit',1)])
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  } finally {await a.stop();await b.stop()}
  const reopened=await open(path)
  try {
    const r=await (await reopened.get()).json()
    assert.equal(r.stage,'pending');assert.equal(r.history.length,2)
    assert.equal((await reopened.post('reviewer','approve',2)).status,200)
  } finally {await reopened.stop();rmSync(dir,{recursive:true,force:true})}
})
test('reject bad JSON, invalid discounts, other origins and unknown paths',async t=>{
  const c=await open();t.after(c.stop)
  for(const q of ['?discountBps=','?discountBps=3000','?discountBps=NaN','?discountBps=5&discountBps=3'])
    assert.equal((await c.get(q)).status,400)
  assert.equal((await fetch(c.base+'/api/v1/actions',{method:'POST',body:'xx'})).status,415)
  assert.equal((await fetch(c.base+'/api/v1/actions',{method:'POST',headers:{'content-type':'application/json'},body:'{'})).status,400)
  assert.equal((await fetch(c.base+'/api/v1/review',{headers:{origin:'https://example.invalid'}})).status,403)
  assert.equal((await fetch(c.base+'/.data/review.sqlite')).status,404)
})
