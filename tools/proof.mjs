import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createDesk } from '../server.ts'
import assert from 'node:assert/strict'

if (process.argv[2]==='--serve-fixture') {
  const app=createDesk(process.argv[3])
  app.listen(0,'127.0.0.1',()=>process.send(app.address().port))
  process.once('message',()=>app.close(()=>process.exit(0)))
  process.once('disconnect',()=>app.close(()=>process.exit(0)))
} else {
  const dir=mkdtempSync(join(tmpdir(),'forecast-replay-'))
  let child
  async function boot(){
    child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--serve-fixture',join(dir,'proof.sqlite')],{stdio:['ignore','ignore','inherit','ipc']})
    const port=await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(new Error('Server did not come up')),8000)
      function done(value,cb){clearTimeout(timer);cb(value)}
      child.once('error',e=>done(e,fail))
      child.once('exit',()=>done(Error('Server unavailable'),fail))
      child.once('message',n=>done(n,ok))
    })
    return 'http://127.0.0.1:'+port
  }
  async function halt(){
    if(child?.connected){const ended=once(child,'exit');child.send('stop');await ended}
  }
  try{
    let base=await boot()
    async function read(){const r=await fetch(base+'/api/v1/review');assert.equal(r.status,200);return r.json()}
    async function act(role,action,version,status=200){
      const res=await fetch(base+'/api/v1/actions',{method:'POST',
        headers:{'content-type':'application/json','x-demo-role':role},
        body:JSON.stringify({action,version,discountBps:1500})})
      assert.equal(res.status,status,role+' '+action)
      return res.json()
    }
    for (const resource of ['/','/app.js','/style.css']) {
      const r=await fetch(base+resource);assert.equal(r.status,200);assert((await r.text()).length>120)
    }
    const before=await read()
    assert.equal(before.summary.forecast,180000)
    assert.equal(before.summary.naiveForecast,270000)
    const submitted=await act('seller','submit',1)
    assert.equal(submitted.stage,'pending')
    await act('viewer','approve',2,403)
    const late=await act('reviewer','late',2)
    assert.equal(late.summary.forecast,195000)
    await act('reviewer','approve',2,409)
    assert.deepEqual(await act('reviewer','late',2),late)
    await act('seller','submit',3)
    const approved=await act('reviewer','approve',4)
    assert.equal(approved.stage,'approved')
    assert.equal(approved.version,5)
    assert.equal(approved.summary.quoteCents,17000000)
    await halt()
    base=await boot()
    const after=await read()
    assert.deepEqual(after,approved)
    console.log(JSON.stringify({fixture:'Northwind AI • synthetic',naiveUnits:before.summary.naiveForecast,
      correctedUnits:before.summary.forecast,lateUnits:late.summary.forecast,
      invalidDemoRole:403,staleApproval:409,duplicateMutationCount:0,
      restart:{version:after.version,stage:after.stage,quoteCents:after.summary.quoteCents},
      evidence:after.history.map(({version,stage,actor,action,forecast})=>({version,stage,actor,action,forecast}))},null,2))
  } finally {await halt();rmSync(dir,{recursive:true,force:true})}
}
