import { snapshot } from '../../../postgres/fixture.ts'
import { correlate } from './operations.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cpus, totalmem, release } from 'node:os'
import { fields } from '../../../replay/import.ts'
import { importUsage } from '../../../replay/history.ts'

export const base = { version:1,accountId:'Aster Labs',periodStart:'2026-01-01',source:'meter',eventId:'original',
  occurredAt:'2026-01-12T10:00:00Z',receivedAt:'2026-01-12T10:01:00Z',environment:'production',quantity:120000,operation:'usage',target:'' }
const late = { ...base,eventId:'late',occurredAt:'2026-01-18T12:00:00Z',receivedAt:'2026-01-19T12:00:00Z',quantity:10000 }
const encode = (events,format) => Buffer.from(format==='csv' ? [fields.join(','),...events.map(e=>fields.map(k=>e[k]).join(','))].join('\n') :
  events.map(e=>JSON.stringify(e)).join('\n'))
const headers = { 'x-import-mode':'append',origin:'http://127.0.0.1:3418','x-desk-request':'1','x-confirm-import':'yes','x-period':base.periodStart,
  'content-type':'application/octet-stream' }
export const send = (tab,url,events,id=randomUUID(),extra={}) => tab.request.post(url+'/ndjson',{
  headers:{...headers,'x-request-id':id,...extra},data:encode(events,'ndjson') })
export const reset = admin => admin.query(`TRUNCATE business.follow_up,business.batch,business.receipt,business.decision;
  UPDATE business.period SET revision=1,projected_units=180000 WHERE workspace_id IN
  (SELECT workspace_id FROM business.workspace WHERE label='North') AND account_id='Aster Labs'`)

// A fixture-only trigger parks the first HTTP transaction after its locks.
// Verify the second waits on that backend, not on our advisory gate.
async function waiting(admin, blocker, label) {
  const end = performance.now()+3500
  do {
    const { rows } = await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))`,[blocker])
    if (rows.length===1) {
      console.log(label,'blocker',blocker,'waiter',rows[0].pid)
      return rows[0].pid
    }
  } while (performance.now()<end)
  assert.fail('No actual lock wait: '+label)
}
async function contend(admin,table,label,first,second) {
  await admin.query(`CREATE OR REPLACE FUNCTION public.pause_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(4718); RETURN NEW; END $$;
    CREATE TRIGGER hold BEFORE INSERT ON business.${table} FOR EACH ROW EXECUTE FUNCTION public.pause_insert()`)
  const { rows:[{pid}] } = await admin.query('SELECT pg_backend_pid() AS pid,pg_advisory_lock(4718)')
  let a,b
  try {
    a = first()
    const owner = await waiting(admin,pid,label+' gate')
    b = second()
    await waiting(admin,owner,label)
  } finally {
    await admin.query('SELECT pg_advisory_unlock(4718)')
    await Promise.allSettled([a,b])
    await admin.query(`DROP TRIGGER hold ON business.${table}`)
  }
  return Promise.all([a,b])
}
async function preview(tab,events,format) {
  const summary = tab.locator('summary').filter({hasText:'Import synthetic usage'})
  await summary.press('Enter')
  const file = encode(events,format)
  const requests = []
  const observe = request => requests.push(request.method())
  tab.on('request',observe)
  await tab.locator('input[type=file]').setInputFiles({name:`usage.${format}`,mimeType:'application/octet-stream',buffer:file})
  await tab.getByText(/Local preview/).waitFor()
  await tab.getByLabel('Account and period').selectOption('scope')
  await tab.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  tab.off('request',observe)
  assert.deepEqual(requests,[])
  return file.length
}
async function frozen(tab,url) {
  return Promise.all(['json','csv'].map(async ext=>{
    const response = await tab.request.get(`${url}/original.${ext}`)
    assert.equal(response.status(),200)
    assert.match(response.headers()['cache-control'],/no-store/)
    return response.text()
  }))
}
async function confirm(tab) {
  const loaded = tab.waitForEvent('load')
  await tab.getByRole('button',{name:'Confirm import'}).press('Enter')
  await loaded
}

// The signed-in correction journey exercises both serial orders, including
// a receipt timestamp which alone would incorrectly rewrite the approval.
export async function corrections({browser,admin,env,start,login,reviewer,seller,round,url,api,capture,control,south}) {
  const width = round%2 ? 1400 : 390
  const options = { viewport:{width,height:width===390?844:900} }
  const stop = await start(env)
  const a = await browser.newContext(options), b = await browser.newContext(options)
  a.setDefaultTimeout(10000); b.setDefaultTimeout(10000)
  const shot = async (tab,name) => {
    if (round<=2) { await tab.evaluate(()=>window.scrollTo(0,0)); await capture(tab,name,width) }
  }
  const workspace = url.split('/').at(-3)
  const grant = () => admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'seller')`,[workspace,seller.id])
  const revoke = client => client.query(`DELETE FROM permissions.membership WHERE workspace_id=$1 AND account_id='Aster Labs' AND actor=$2`,[workspace,seller.id])
  let original
  const incidents = []
  try {
    await reset(admin)
    await admin.query(`INSERT INTO permissions.membership VALUES ($1,'Aster Labs',$2,'reviewer')`,[workspace,reviewer.id])
    const s = await login(a,seller,width,false), r = await login(b,reviewer,width,false)
    assert.equal((await send(r,url,[base])).status(),403)
    assert.equal((await send(s,url,[base],randomUUID(),{origin:'https://other.invalid'})).status(),403)
    assert.equal((await send(s,url,[base],randomUUID(),{'x-confirm-import':'no'})).status(),403)
    assert.equal((await send(s,url,[base,{...base,accountId:'Birch'}])).status(),400)
    assert.equal((await send(s,url,[base,{...base,periodStart:'2026-02-01'}])).status(),400)
    assert.equal((await send(s,url,[base,{...base,quantity:-1}])).status(),400)
    for (const ext of ['original.json','current.csv']) assert.equal((await r.request.get(`${south}/${ext}`)).status(),403)
    const approve = async () => {
      await s.getByRole('button',{name:'Submit proposal'}).press('Enter')
      await s.getByText('Saved version 2.').waitFor()
      await r.reload()
      await r.getByRole('button',{name:'Approve proposal'}).waitFor()
      const {expected} = await (await r.request.get(api)).json()
      return () => r.request.post(api,{headers:{origin:headers.origin,'x-desk-request':'1'},data:{command:'approve',requestId:randomUUID(),expected}})
    }
    const id = randomUUID()
    const baseline = {'x-import-mode':'baseline'}
    const duplicate = () => send(s,url,[base],id,baseline)
    assert.equal((await send(s,url,[base])).status(),409)
    const results = await contend(admin,'batch','concurrent duplicate',duplicate,duplicate)
    assert.deepEqual(await Promise.all(results.map(async res=>(await res.json()).outcome)),['applied','replayed'])
    assert.equal((await send(s,url,[late],id,baseline)).status(),409)
    assert.equal((await send(s,url,[base],id)).status(),409)
    assert.equal((await send(s,url,[base],randomUUID(),baseline)).status(),409)
    const birch = url.replace('Aster%20Labs','Birch')
    assert.equal((await send(s,birch,[{...base,accountId:'Birch'}],randomUUID(),baseline)).status(),200)
    const unsupported = await (await s.request.get(api.replace('Aster%20Labs','Birch'))).json()
    assert.equal(unsupported.basis.count,1)
    assert.equal(unsupported.action,null)
    await s.reload()
    const stale = await approve()
    const correction = () => send(s,url,[late])
    const first = await contend(admin,'batch','correction first',correction,stale)
    assert.deepEqual(first.map(x=>x.status()),[200,409])
    assert.equal((await admin.query("SELECT FROM business.decision WHERE command='approve'")).rowCount,0)
    await r.getByRole('button',{name:'Approve proposal'}).press('Enter')
    await r.getByText(/Evidence changed/).waitFor()
    await reset(admin)
    await s.reload()
    await preview(s,[base,{...base,eventId:'test',environment:'sandbox',quantity:24000}],'csv')
    await shot(s,'preview')
    await confirm(s)
    const save = await approve()
    const pending = await contend(admin,'decision','approval first',save,correction)
    assert.deepEqual(pending.map(x=>x.status()),[200,200])
    const verify = async () => {
      const facts = (await admin.query(`SELECT d.snapshot->>'units' AS units,d.snapshot->>'fixedCents' AS cents,
        p.projected_units AS current_units, f.revision FROM business.decision d JOIN business.follow_up f
        USING(workspace_id,account_id,reference,version) JOIN business.period p USING(workspace_id,account_id,starts)`)).rows
      assert.deepEqual(facts,[{units:'180000',cents:'17000000',current_units:'195000',revision:'3'}])
    }
    await verify()
    if (round===1) {
      await admin.query(`BEGIN; UPDATE business.decision SET snapshot=snapshot||'{"units":"195000"}' WHERE command='approve'`)
      await assert.rejects(verify(),assert.AssertionError)
      await admin.query('ROLLBACK')
      console.log('Negative control rejected rewritten approval')
    }
    // Exercise the same approval without contention for a byte-for-byte before capture.
    await reset(admin)
    await s.reload()
    await preview(s,[base,{...base,eventId:'test',environment:'sandbox',quantity:24000}],'csv')
    await confirm(s)
    await approve()
    await r.getByRole('button',{name:'Approve proposal'}).press('Enter')
    await r.getByText('Saved version 3.').waitFor()
    original = await frozen(r,url)
    assert.equal(JSON.parse(original[0]).approval.snapshot.basis.totals.eligible,120000)
    assert.match(original[1],/text:original/)
    await s.reload()
    const quoted = {...late,eventId:'row,"quoted"',environment:'sandbox'}
    await preview(s,[late,quoted],'ndjson')
    // A material correction has already advanced the period and inserted the batch
    // when this test-only trigger fires. Exercise rollback through the actual UI.
    const prior = await snapshot(admin)
    let receipt
    for (const [status,cause,body] of [[503,'transaction',`RAISE EXCEPTION 'redaction-canary';`],
      ...(round<=10 ? [[504,'statement_timeout','PERFORM pg_sleep(10);']] : [])]) {
      await admin.query(`CREATE FUNCTION public.interrupt_follow() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ${body} RETURN NEW; END $$;
        CREATE TRIGGER interrupt AFTER INSERT ON business.follow_up FOR EACH ROW EXECUTE FUNCTION public.interrupt_follow()`)
      try {
        const failed = s.waitForResponse(url+'/ndjson')
        await s.getByRole('button',{name:'Confirm import'}).press('Enter')
        const response = await failed
        assert.equal(response.status(),status)
        const ref = response.headers()['x-correlation-id']
        incidents.push([ref,status,cause])
        const key = response.request().headers()['x-request-id']
        if (receipt) assert.equal(key,receipt)
        receipt = key
        assert.notEqual(ref,key)
        await s.getByText(ref,{exact:false}).waitFor()
        assert.equal(await s.getByLabel('Account and period').inputValue(),'scope')
        await shot(s,status===504?'import-timeout':'import-failed')
        assert.deepEqual(await snapshot(admin),prior)
        assert.deepEqual(await frozen(r,url),original)
      } finally {
        await admin.query(`DROP TRIGGER interrupt ON business.follow_up; DROP FUNCTION public.interrupt_follow()`)
      }
    }
    await s.route(url+'/ndjson',async route=>{
      const response = await route.fetch({maxRetries:0})
      assert.equal(response.status(),200)
      assert.equal(route.request().headers()['x-request-id'],receipt)
      incidents.push([response.headers()['x-correlation-id'],200,'none'])
      await route.abort('connectionreset')
    },{times:1})
    // Earlier 5xx notices also contain 'Result unknown'. Wait for this
    // transport failure before inspecting the committed rows.
    const dropped = s.waitForEvent('requestfailed',request=>request.url()===url+'/ndjson')
    await s.getByRole('button',{name:'Confirm import'}).press('Enter')
    await dropped
    await s.getByText('Result unknown. Confirm again to retry the same import safely.',{exact:true}).waitFor()
    await shot(s,'import')
    const committed = await snapshot(admin)
    assert.equal((await admin.query('SELECT FROM business.batch')).rowCount,2)
    // A successful import reloads the document, discarding Chromium's response body.
    let recovered
    await s.route(url+'/ndjson',async route=>{
      const response = await route.fetch({maxRetries:0})
      recovered = await response.json()
      incidents.push([response.headers()['x-correlation-id'],200,'none'])
      await route.fulfill({response})
    },{times:1})
    await confirm(s)
    assert.deepEqual(await snapshot(admin),committed)
    assert.deepEqual(recovered,{status:200,outcome:'replayed',revision:'3'})
    await verify()
    await r.reload()
    await r.getByText('Request another commercial review').waitFor()
    await r.getByRole('region',{name:'Projected usage'}).locator('strong').and(r.getByText('195,000',{exact:true})).waitFor()
    // A material change must not displace the approved amount or next step below the fold.
    const trigger = r.getByRole('button',{name:'View revision 3 →',exact:true})
    const overview = r.getByRole('region',{name:'Projected usage'})
    for (const text of ['180,000','90%','195,000','97.5%']) {
      assert.ok((await overview.innerText()).includes(text),text)
    }
    const fixed = r.getByRole('region',{name:'Fixed offer'})
    assert.match(await fixed.innerText(),/Approved[\s\S]*\$170,000[\s\S]*Unchanged since approval/)
    assert.ok(await trigger.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
    const metrics = r.getByRole('table',{name:'Changes since approval'})
    for (const [label,change] of [['Eligible units observed','+10,000'],['Projected usage','+15,000'],
      ['Utilization','+7.5 pp'],['Projected unused units','-15,000']]) {
      const row = metrics.getByRole('row').filter({hasText:label})
      assert.equal(await row.getByRole('cell').last().innerText(),change)
    }
    // Enlarging the labels must not displace the utilization rates off the phone.
    if (width===390) {
      const pageWidth = await r.evaluate(()=>{
        const root = document.documentElement
        root.style.fontSize = '200%'
        const measured = root.scrollWidth
        root.style.removeProperty('font-size')
        return measured
      })
      assert.equal(pageWidth,width)
    }
    await shot(r,'comparison')
    if (round<=10) {
      const timeline = r.getByRole('button',{name:'History',exact:true})
      const download = r.getByRole('link',{name:'original json'})
      await admin.query('REVOKE SELECT ON business.batch FROM fd_domain')
      try {
        await timeline.press('Enter')
        await r.getByText(/Reopen the timeline/).waitFor()
        await shot(r,'timeline-error')
        await r.getByRole('button',{name:'Export evidence'}).press('Enter')
        await download.press('Enter')
        await r.getByText(/Download failed/).waitFor()
        await shot(r,'download-error')
      } finally { await admin.query('GRANT SELECT ON business.batch TO fd_domain') }
      const file = r.waitForEvent('download')
      await download.press('Enter')
      const stream = await (await file).createReadStream()
      let text = ''
      stream.setEncoding('utf8')
      for await (const chunk of stream) text+=chunk
      assert.equal(text,original[0])
      await r.keyboard.press('Escape')
    }
    await r.getByRole('button',{name:'Deliveries',exact:true}).press('Enter')
    await r.getByText('meter / late').waitFor()
    await shot(r,'timeline')
    const current = await (await r.request.get(url+'/current.json')).json()
    assert.equal(current.current.basis.reconstructed.forecast,195000)
    assert.equal(current.impact.delta,15000)
    const csv = await r.request.get(url+'/current.csv')
    assert.equal(csv.status(),200)
    const revised = await csv.text()
    for (const body of [original[1],revised]) {
      for (const line of body.trimEnd().split('\r\n')) {
        const cells = line.split(',')
        assert.equal(cells.length,2)
        assert.doesNotMatch(cells[1],/^[=+@\t\r]/)
      }
      assert.match(body,/evidence\.approval\.display_name,text:%3D1%2B2\r\n/)
      assert.match(body,/evidence\.approval\.snapshot\.units,text:180000\r\n/)
    }
    assert.doesNotMatch(original[1],/text:row%2C|evidence\.current\./)
    assert.match(revised,/eventId,text:row%2C%22quoted%22\r\n/)
    assert.match(revised,/evidence\.current\.units,text:195000\r\n/)
    console.log('Both CSV downloads: two cells per line, formula and quoted identifier encoded; 180000 original and 195000 current')
    assert.equal(current.rows.find(e=>e.eventId==='late').revision,'3')
    assert.equal((await correction()).status(),200)
    await verify()
    assert.deepEqual(await frozen(r,url),original)
    const state = async () => (await admin.query(`SELECT revision,projected_units,(SELECT count(*) FROM business.batch) AS batches
      FROM business.period WHERE workspace_id=$1 AND account_id='Aster Labs'`,[workspace])).rows
    // A newer duplicate changes ledger order but cannot become the trigger.
    await r.reload()
    await trigger.press('Enter')
    const focused = r.locator('#batch-3:focus')
    await focused.waitFor()
    assert.ok(await r.locator('#batch-4').isVisible())
    assert.match(await focused.innerText(),/meter \/ late/)
    await r.getByRole('button',{name:'Return to review'}).press('Enter')
    await trigger.and(r.locator(':focus')).waitFor()
    assert.equal(await r.getByRole('button',{name:'Comparison',exact:true}).getAttribute('aria-pressed'),'true')
    const before = await state()
    await admin.query('ALTER TABLE business.batch ADD CONSTRAINT forced_failure CHECK(false) NOT VALID')
    assert.equal((await correction()).status(),503)
    await admin.query('ALTER TABLE business.batch DROP CONSTRAINT forced_failure')
    assert.deepEqual(await state(),before)
    await control.query('BEGIN')
    await revoke(control)
    const denial = send(s,url,[late,quoted],receipt)
    await waiting(admin,(await control.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,'revocation first')
    await control.query('COMMIT')
    assert.equal((await denial).status(),404)
    assert.deepEqual(await state(),before)
    await grant()
    const [applied] = await contend(admin,'batch','import before revoke',correction,()=>revoke(control))
    assert.equal(applied.status(),200)
    assert.equal((await send(s,url,[late,quoted],receipt)).status(),404)
    await grant()
    await verify()
    assert.equal((await send(s,url,[{...late,quantity:1}])).status(),200)
    await r.reload()
    await r.getByText('Resolve evidence before review').waitFor()
    assert.equal((await (await r.request.get(url+'/current.json')).json()).impact.advice,'withheld')
    await shot(r,'disputed')
    await r.getByRole('button',{name:/View revision 3/}).press('Enter')
    await r.locator('#batch-3:focus').waitFor()
    assert.match(await r.locator('#batch-3').innerText(),/Movement reached five percentage points/)
    const huge = {...base,eventId:'oversize',quantity:Number.MAX_SAFE_INTEGER}
    assert.equal((await send(s,url,[huge])).status(),200)
    const unavailable = await (await r.request.get(url+'/current.json')).json()
    assert.equal(unavailable.current.units,null)
    assert.equal(unavailable.approval.snapshot.units,'180000')
    assert.equal(unavailable.impact.advice,'withheld')
    await admin.query(`UPDATE permissions.membership SET capability='usage' WHERE workspace_id=$1 AND actor=$2`,[workspace,reviewer.id])
    const restricted = await (await r.request.get(api)).json()
    assert.deepEqual(restricted,{label:'North',account:'Aster Labs',reference:'FD-001',starts:'2026-01-01',units:null,access:'usage'})
    await r.reload()
    await r.getByText('Unavailable',{exact:true}).waitFor()
    await admin.query(`UPDATE permissions.membership SET capability='reviewer' WHERE workspace_id=$1 AND actor=$2`,[workspace,reviewer.id])
    assert.deepEqual(await frozen(r,url),original)
    console.log('Correction round',round,width,'local only preview; HTTP 200/409 no stale decision; 180000 at 17000000 cents → 195000, one follow-up; lost 200 replayed, altered 409, rollback 503, revoked 404, conflict withheld; frozen JSON/CSV',original.map(x=>x.length))
  } finally {
    await a.close(); await b.close()
    const events = await stop()
    assert.equal(new Set(incidents.map(([id])=>id)).size,incidents.length)
    for (const args of incidents) assert.equal(correlate(events,'import',...args).import_records,2)
  }
  console.log('C/D nine tables and frozen exports unchanged on rollback, r3 committed once, replay unchanged')
  const restart = await start(env)
  const context = await browser.newContext(options)
  try {
    const tab = await login(context,reviewer,width,false)
    assert.deepEqual(await frozen(tab,url),original)
    console.log('Restart preserved both approval downloads')
  } finally {
    await context.close(); await restart()
    await admin.query('DELETE FROM identity.session')
    await admin.query('DELETE FROM permissions.membership WHERE workspace_id=$1 AND actor=$2',[workspace,reviewer.id])
  }
}

export async function benchmark({browser,admin,env,start,login,seller,url,n,layers}) {
  const stop = await start(env)
  const groups = new Map()
  const context = await browser.newContext({viewport:{width:1400,height:900}})
  try {
    await reset(admin)
    const tab = await login(context,seller,1400,false)
    console.log('Import benchmark',process.version,release(),cpus()[0].model,cpus().length,'logical CPUs',totalmem(),'bytes RAM, concurrency 1, two warmups, 20 measured, nearest rank')
    for (const format of ['csv','ndjson']) {
      const events = Array.from({length:n},(_,i)=>({ ...base,eventId:`event-${i%10===7?i-1:i}`,quantity:100,
        environment:i%10===8?'sandbox':'production',...(i%10===9 ? {occurredAt:'2026-01-21T00:00:00Z',receivedAt:'2026-01-21T01:00:00Z'} :
          i%10===5 ? {receivedAt:'2026-01-22T00:00:00Z'} : {}) }))
      const file = encode(events,format)
      const ids = []
      groups.set(format+n,ids)
      const samples = { parse:[],preview:[],validation:[],transaction:[],confirmation:[],total:[] }
      for (let i=-2;i<20;i++) {
        await reset(admin)
        await tab.reload()
        const begin = performance.now()
        const parsed = importUsage(file,format)
        const parse = performance.now()-begin
        assert.equal(parsed.diagnostics.length,n)
        const start = performance.now()
        await preview(tab,events,format)
        const ready = performance.now()
        const response = tab.waitForResponse(`${url}/${format}`)
        await confirm(tab)
        await tab.getByText('Usage evidence · r2').waitFor()
        await tab.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
        const end = performance.now()
        const headers = (await response).headers()
        if (i>=0) ids.push(headers['x-correlation-id'])
        const timing = headers['server-timing']
        const [validation,transaction] = timing.split(',').map(s=>Number(s.split('=')[1]))
        assert.ok(validation>0 && transaction>0)
        const row = (await admin.query(`SELECT jsonb_array_length(deliveries) AS records, evaluation#>>'{basis,totals,forecast}' AS forecast FROM business.batch`)).rows
        assert.deepEqual(row,[{records:n,forecast:String(n*105)}])
        const durations = {parse,preview:ready-start,validation,transaction,confirmation:end-ready,total:end-start}
        if (i>=0) for (const [k,v] of Object.entries(durations)) samples[k].push(v)
      }
      console.log('Import active rows/s',format,n,n*20000/samples.total.reduce((a,b)=>a+b))
      for (const [name,values] of Object.entries(samples)) {
        values.sort((a,b)=>a-b)
        console.log(format,n,file.length,'bytes',name,'n=20 errors=0 p50 ms',values[9].toFixed(2),'p95 ms',values[18].toFixed(2),'rows/s',Math.round(n*1000/values[9]))
      }
    }
  } finally { await context.close(); layers(await stop(),groups) }
}
