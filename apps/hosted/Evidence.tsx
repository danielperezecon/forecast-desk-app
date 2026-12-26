import { problem, reference } from './recovery'
import { useEffect, useRef, useState } from 'react'
import { importUsage } from '../../replay/history.ts'
import { maxBytes, type Format } from '../../replay/import.ts'
import type { dossier } from '../../postgres/evidence.ts'
import type { proposal } from '../../postgres/proposal.ts'
import styles from './pages/w/desk.module.css'

type Pricing = NonNullable<Awaited<ReturnType<typeof proposal>>>
type Report = NonNullable<Awaited<ReturnType<typeof dossier>>>
const units = (n?:number) => n?.toLocaleString('en-US') ?? 'Unavailable'
const explanation:Record<string,string> = {
  'material-usage-change':'Movement reached five percentage points or more.',
  'crossed-80-percent':'Utilization crossed the 80% floor.', 'discount-changed':'The discount changed.',
}

export function price(cents: string) {
  const value = BigInt(cents)
  return `$${(value/100n).toLocaleString('en-US')}.${String(value%100n).padStart(2,'0')}`
}
const signed = (n:number) => (n>0?'+':'') + units(n)
const reasons = (codes:string[]) => codes.map(reason=>explanation[reason] ?? reason).join(' ')
const rate = (n:number, commitment:number) => (n/(commitment/100)).toLocaleString('en-US',{maximumFractionDigits:6})

export function Heading({offer, children}:{offer:Pick<Pricing,'reference'|'account'|'starts'>;children?:React.ReactNode}) {
  return <div className={styles.heading}>
    <div><small>Commitment review — {offer.reference}</small>
      <div className={styles.title}><h1>{offer.account}</h1><span>From {offer.starts}</span></div>
    </div>
    <div className={styles.tools}>
      <a href="" aria-label="Refresh access and data"><span aria-hidden="true">↻</span><span className={styles.wide}> Refresh</span></a>
      {children}
    </div>
  </div>
}

type Access = {url:string;deny:(message:string)=>void}
function Exports({url,deny,offer,revision}:Access & {offer:Pricing;revision:string}) {
  const scope=`${offer.label} / ${offer.account} · ${offer.reference} · ${offer.starts}`
  const labels={original:`Original approval · v${offer.expected.version}`,current:`Current reconciliation · latest at download (viewing r${revision})`}
  const [downloadNotice,setDownloadNotice] = useState('')
  const [downloading,setDownloading] = useState(false)
  async function download(file:string) {
    if (downloading) return
    setDownloading(true)
    setDownloadNotice('Preparing download…')
    try {
      const response = await fetch(`${url}/${file}`)
      if ([401,403,404].includes(response.status)) return deny(problem(response.status)+reference(response))
      if (!response.ok) return setDownloadNotice(problem(response.status) + ' Download failed. Try again.' + reference(response))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await response.blob())
      link.download = file
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href), 60000)
      setDownloadNotice('Download requested.')
    } catch { setDownloadNotice('Download interrupted. Try again.') }
    finally { setDownloading(false) }
  }
  return <div className={styles.exports}>
    <button popoverTarget="files" aria-label="Export evidence">⇩<span className={styles.wide}> Export evidence ⌄</span></button>
    <div popover="auto" id="files">
      <p>{scope}</p>
      {(['original','current'] as const).map(name=><div key={name}>
        <b>{labels[name]}</b>
        {['json','csv'].map(ext=><a key={ext} download href={`${url}/${name}.${ext}`} aria-disabled={downloading}
          onClick={event=>{event.preventDefault(); void download(`${name}.${ext}`)}} aria-label={`${name} ${ext.toUpperCase()} · ${scope} · ${labels[name]}`}>{ext.toUpperCase()}</a>)}
      </div>)}
      <div role="status">{downloadNotice}</div>
      <button popoverTarget="files" popoverTargetAction="hide">Close</button>
    </div>
  </div>
}

function estimates(offer:Pricing) {
  const comparison = 'comparison' in offer ? offer.comparison : null
  const original = 'basis' in offer ? offer.basis : undefined
  const basis = comparison?.basis ?? original
  const revision = comparison?.revision ?? offer.revision
  const before = offer.units === null ? undefined : Number(offer.units)
  // An approved DTO keeps its original units even when later evidence is unusable.
  const current = basis?.problems.length ? undefined : comparison ? basis?.totals?.forecast : before
  const delta = comparison?.delta
  const comparable = !!original && original.end === basis?.end && delta != null
  return {comparison,basis,original,revision,before,current,delta,comparable}
}
type Estimates = ReturnType<typeof estimates>

function Summary({offer,values}:{offer:Pricing;values:Estimates}) {
  const {before,current,comparison,basis,delta,comparable}=values
  const target = 'commitment' in offer ? offer.commitment : undefined
  const previous = comparable ? before : !comparison && !basis?.problems.length ? basis?.totals?.eligible : undefined
  const extent = Math.max(target ?? 0,current ?? 0,previous ?? 0)
  const approved = offer.status==='Approved'
  return <div className={styles.grid}>
    <section className={styles.panel} aria-label="Projected usage">
      <div className={styles.row}><h2><span aria-hidden="true">↗</span> Projected usage</h2>
        {basis && <span>Days 1–20 of 30</span>}</div>
      <div className={styles.value}><strong className={styles.number}>{units(current)}</strong>{current!=null && ' units'}
        {delta!=null && <b>{signed(delta)}</b>}</div>
      {target && current!=null && <>
        {previous!=null && <div className={styles.bars}>{[previous,current].map((n,i)=><div key={i}>
          <span>{comparable ? (i?'Current':'At approval') : (i?'Projected':'Observed')}</span>
          <div aria-hidden="true"><i style={{width:`${100*n/extent}%`}}/><em style={{left:`${100*target/extent}%`}}/></div>
          <span>{units(n)}</span><b>{rate(n,target)}%</b>
        </div>)}</div>}
        <div className={styles.foot}><span>Commitment <b>{units(target)} units</b></span>
          <span><b>{units(Math.abs(target-current))} units</b> {target>=current?'projected unused':'over commitment'}</span></div>
      </>}
      {comparison && !comparable && <p>At approval: {units(before)} units. {comparison.advice==='withheld'?'Advice withheld.':'Source windows not comparable.'}</p>}
      {!values.original && <p>{approved?'Incomplete approval evidence':'Aggregate estimate only'} · No historical source rows recorded.</p>}
    </section>
    <section className={styles.offer} aria-label="Fixed offer">
      <div className={styles.row}><h2>Fixed offer</h2><b>{offer.status}</b></div>
      <div className={styles.value}><strong className={styles.number}>{price(offer.fixedCents).replace(/\.00$/,'')}</strong> USD</div>
      {'commitment' in offer && <p>{approved && 'Approved: '}{offer.discount/100}% discount on {price(String(offer.listCents)).replace(/\.00$/,'')} list price</p>}
      {comparison && comparison.discount!==offer.discount && <p>Current discount: {comparison.discount===null?'Unavailable':`${comparison.discount/100}%`}</p>}
      <div className={styles.foot}>{approved ? `✓ Unchanged since approval · v${offer.expected.version}` : `Proposal v${offer.expected.version} · Terms v${offer.terms}`}</div>
    </section>
  </div>
}

function Comparison({offer,values}:{offer:Pricing;values:Estimates}) {
  const {before,current,original,basis,revision,delta,comparable}=values
  if (!('commitment' in offer) || !comparable || before==null || current==null || !original?.totals || !basis?.totals || delta==null)
    return <p className={styles.pad}>No comparable source estimates. Review the terms and available evidence.</p>
  const target=offer.commitment
  const unused=(n:number)=>Math.max(0,target-n)
  const rows=[
    ['Eligible units observed', units(original.totals.eligible), units(basis.totals.eligible), signed(basis.totals.eligible-original.totals.eligible)],
    ['Projected usage',units(before),units(current),signed(delta)],
    ['Utilization',rate(before,target)+'%',rate(current,target)+'%',(delta>0?'+':'')+rate(delta,target)+' pp'],
    ['Projected unused units',units(unused(before)),units(unused(current)),signed(unused(current)-unused(before))],
  ]
  const labels=['Metric',`At approval · R${offer.revision}`,`Current · R${revision}`,'Change']
  return <><table aria-label="Changes since approval" className={styles.metrics}>
    <thead><tr>{labels.map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{rows.map(([name,...cells])=><tr key={name}><th scope="row">{name}</th>
      {cells.map((cell,i)=><td key={i}><span>{labels[i+1]}</span>{cell}</td>)}</tr>)}</tbody>
  </table>
  <details className={styles.calc}><summary>How the forecast is calculated</summary>
    <p>{units(basis.totals.eligible)} eligible units ÷ 20 observed days × 30, rounded once to {units(current)} units. Utilization change is in percentage points (pp). Usage does not set the price.</p>
  </details></>
}

function Terms({offer,values}:{offer:Pricing;values:Estimates}) {
  const projection=offer.status==='Approved'?values.before:values.current
  return <div className={styles.pad}>
    <h2>Review basis · Terms v{offer.terms}</h2>
    <p>Evidence r{offer.revision} · {price(offer.fixedCents)} USD · {projection==null?'Unavailable':`${units(projection)} projected units`}</p>
    {'commitment' in offer ? <>
      <p>{units(offer.commitment)} committed units · {projection==null?'Utilization unavailable':`${rate(projection,offer.commitment)}% estimated utilization`}. Usage does not change the fixed price.</p>
      {offer.status==='Pending review' && <p>Submitted for independent approval. {offer.discount>offer.discountLimit && 'Discount above limit.'} {offer.utilization<offer.utilizationFloor && 'Below utilization floor.'}</p>}
      <p>Policy v{offer.policy} · Independent review for discounts above {offer.discountLimit/100}% or utilization below {offer.utilizationFloor/100}%. All pilot offers require a second person.</p>
    </> : <p>{offer.units===null?'No safe current projection.':'This legacy offer has no supported discount.'} Decisions are unavailable.</p>}
  </div>
}

function Decisions({offer}:{offer:Pricing}) {
  return <div className={styles.pad}><h2>Decision history · Terms v{offer.terms}</h2>
    {!offer.history.length && <p>No submission yet.</p>}
    {offer.history.slice().reverse().map(entry=><details key={entry.version}>
      <summary>v{entry.version} · {entry.command==='submit'?'Submitted':'Approved'} by {entry.name}</summary>
      {entry.recorded} · {entry.actor}<br/>{price(entry.snapshot.fixedCents)} · {entry.snapshot.discount/100}% off · {units(Number(entry.snapshot.units))} units · Evidence r{entry.snapshot.revision} · Terms v{entry.snapshot.terms} · Policy v{entry.snapshot.policy}
    </details>)}
  </div>
}
function Source({row}:{row:Report['rows'][number]}) {
  return <div className={styles.source}>
    <b>{row.source} / {row.eventId}</b> · {units(row.quantity)} units · r{row.revision} · {row.status}
    <p>{row.reason} {row.target && `Target: ${row.target}`}</p>
    <div className={styles.row}><span>Usage occurred<br/>{row.occurredAt}</span><span>Received by source<br/>{row.receivedAt}</span></div>
  </div>
}

function History({report,offer,values}:{report:Report;offer:Pricing;values:Estimates}) {
  const follow=values.comparison?.follow
  const linked=report.rows.filter(row=>row.revision===follow?.revision)
  return <ol className={styles.timeline}>{report.timeline.slice().reverse().map(item=>{
    const trigger=follow?.revision===item.revision
    return <li tabIndex={-1} id={`batch-${item.revision}`} key={item.revision} data-trigger={trigger}>
      <h2>Revision {item.revision}{trigger?' · Follow-up required':offer.status==='Approved' && item.revision===offer.revision?' · Approved basis':''}</h2>
      <p>Recorded in Forecast Desk: {item.ingested} · {item.count} {item.count===1?'row':'rows'}</p>
      {trigger && follow && <><b>{reasons(follow.reasons)}</b>
        <p>Recorded after approval on r{offer.revision}. Classifications below reflect current evidence.</p>
        {linked.slice(0,10).map((row,i)=><Source key={i} row={row}/>)}
        {linked.length>10 && <p>First 10 shown. See Deliveries for the full ledger.</p>}
      </>}
    </li>
  })}</ol>
}

type View = 'Comparison'|'Terms'|'Deliveries'|'History'
export function Evidence({offer,url,deny,onStale,blocked,busy,children}:Access & {
  offer:Pricing;onStale:(revision:string)=>void;blocked:boolean;busy:boolean;children:React.ReactNode
}) {
  const values=estimates(offer)
  const {basis,comparison,revision,delta,original}=values
  const follow=comparison?.follow
  const main:View=comparison?'Comparison':'Terms'
  const [previewing,setPreviewing]=useState(false)
  const [view,setView]=useState<View>(main)
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState('')
  const [page,setPage]=useState(0)
  const [target,setTarget]=useState('')
  const trigger=useRef<HTMLButtonElement>(null)
  const [previous,setPrevious]=useState<{view:View;y:number}>()
  const loading=useRef(false)
  useEffect(()=>{
    if (!target || view!=='History' || !report) return
    const item=document.getElementById(`batch-${target}`)
    item?.focus({preventScroll:true})
    item?.scrollIntoView({block:'start'})
    setTarget('')
  },[target,report,view])
  async function inspect() {
    if (loading.current || report || !basis) return
    loading.current=true
    setError('')
    try {
      const response=await fetch(url+'/current.json')
      if ([401,403,404].includes(response.status)) return deny(problem(response.status)+reference(response))
      if (!response.ok) return setError(problem(response.status)+' Reopen the timeline to retry.'+reference(response))
      const result=await response.json()
      if (result.current.revision!==revision) {
        onStale(result.current.revision)
        return setError(problem(409)+reference(response))
      }
      setReport(result)
    } catch { setError('Refresh to check your access and the latest revision.') }
    finally { loading.current=false }
  }
  function select(next:View) {
    setTarget('')
    setPrevious(undefined)
    setView(next)
    if (next==='Deliveries'||next==='History') void inspect()
  }
  const withheld=comparison?.advice==='withheld'
  const advice=withheld?'Resolve evidence before review':comparison?.advice==='retain'?'Keep the approval':'Request another commercial review'
  const observed=values.comparable && original?.totals && basis?.totals ? basis.totals.eligible-original.totals.eligible : null
  const views:View[]=[main]
  if (basis) views.push('Deliveries')
  views.push('History')
  if (comparison) views.push('Terms')
  return <>
    <Heading offer={offer}>{offer.status==='Approved' && <Exports url={url} deny={deny} offer={offer} revision={revision}/>}</Heading>
    <Summary offer={offer} values={values}/>
    <section aria-label="Next action" className={styles.action} data-warning={!!follow} data-error={blocked || withheld || !!basis?.problems.length}>
      <div>
        {previewing && !blocked ? <><h2>Review import</h2><p>Confirm only after checking this file against {offer.label} / {offer.account}. Server checks include existing deliveries.</p></> : blocked ? <h2>Refresh proposal v{offer.expected.version} before continuing</h2> : comparison ? <>
          <h2>{follow?'Follow-up required':advice}</h2>
          {follow && <p>{advice}. Trigger at r{follow.revision}: {reasons(follow.reasons)}</p>}
          {(!follow || withheld || follow.revision!==revision) && <p>Current evidence: {reasons(comparison.reasons) || 'No threshold crossed.'}</p>}
          {delta!=null && 'commitment' in offer && <p>Since approval: {observed!=null && `${signed(observed)} eligible units, `}{signed(delta)} projected units ({delta>0?'+':''}{rate(delta,offer.commitment)} percentage points).</p>}
        </> : <>
          <h2>{offer.action==='submit'?'Submit for independent review':offer.action==='approve'?'Review the submitted terms':
            offer.status==='Approved'?'Approval recorded':offer.status==='Pending review'?'Awaiting independent review':
            offer.status==='Draft'||offer.status==='Needs resubmission'?'Seller submission required':'Decision unavailable'}</h2>
          {offer.ownSubmission && offer.status==='Pending review' && <p>A different reviewer must approve your submission.</p>}
          {basis?.problems.map(reason=><p key={reason}>{reason}</p>)}
          {basis && <p>Usage evidence · r{revision}{!basis.problems.length && ` · ${units(basis.totals?.eligible)} eligible observed units`}</p>}
        </>}
      </div>
      {(!previewing || busy) && children}
      {!previewing && follow && <button ref={trigger} onClick={()=>{
        setPrevious({view,y:window.scrollY})
        setView('History');setTarget(follow.revision);void inspect()
      }}>View revision {follow.revision} →</button>}
      {blocked && <a href="">Refresh</a>}
    </section>
    {offer.access==='seller' && !busy && <Import blocked={blocked} url={url} offer={offer} baseline={!basis} revision={revision} deny={deny} onPreview={setPreviewing}/>}
    <section className={styles.detail} aria-label="Review evidence">
      <div className={styles.nav} role="group" aria-label="Evidence views">
        {views.map(name=><button key={name} aria-pressed={view===name} onClick={()=>select(name)}>{name}</button>)}
        <span>Evidence revision {revision}</span>
      </div>
      {view==='Comparison' && <Comparison offer={offer} values={values}/>}
      {view==='Terms' && <Terms offer={offer} values={values}/>}
      {(view==='History'||view==='Deliveries') && basis && <>
        {!report ? <div role="status" className={styles.pad}>{error||'Loading…'}{error && <button onClick={inspect}>Reopen timeline</button>}</div> :
          view==='History' ? <History report={report} offer={offer} values={values}/> : <div className={styles.pad}>
            <h2>Usage evidence · r{revision}</h2>
            <p>{units(basis.problems.length?undefined:basis.totals?.eligible)} eligible observed units · {units(basis.count)} deliveries. {Object.entries(basis.excluded).map(([k,v])=>`${v} ${k}`).join(' · ')}</p>
            <p>Observation through {basis.end}. Latest source cutoff {basis.cutoff}. Reconstructed from today’s receipts at day 20: {units(basis.reconstructed?.forecast)} projected units, not the reviewer’s knowledge.</p>
            {report.rows.slice(page*10,page*10+10).map((row,i)=><Source key={i} row={row}/>)}
            {report.rows.length>10 && <div className={styles.row}><button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
              Page {page+1} of {Math.ceil(report.rows.length/10)}<button disabled={(page+1)*10>=report.rows.length} onClick={()=>setPage(page+1)}>Next</button></div>}
          </div>}
      </>}
      {(view==='History'||(view==='Terms' && !comparison)) && <Decisions offer={offer}/>}
      {view==='History' && previous && <button className={styles.back} onClick={()=>{
        const saved=previous
        select(saved.view)
        requestAnimationFrame(()=>{trigger.current?.focus({preventScroll:true});window.scrollTo(0,saved.y)})
      }}>Return to review</button>}
    </section>
  </>
}

type Preview = { file:File; format:Format; id:string; count:number; quality:string; rows:ReturnType<typeof importUsage>['diagnostics'] }
const receiptKey='desk-import-result'
export function takeImportResult() {
  try {
    const result=sessionStorage.getItem(receiptKey)
    sessionStorage.removeItem(receiptKey)
    if (result==='applied') return 'Import saved.'
    if (result==='replayed') return 'Import already saved · recovered.'
  } catch {
    // Storage can be disabled. Never retry a confirmed write to recover a notice.
    return ''
  }
  return ''
}

function Import({url,offer,baseline,revision,deny,onPreview,blocked}:Access & {
  offer:Pricing;baseline:boolean;revision:string;blocked:boolean;onPreview:(value:boolean)=>void
}) {
  const input=useRef<HTMLInputElement>(null)
  const [sent,setSent]=useState(false)
  const [stale,setStale]=useState(false)
  const [page,setPage]=useState(0)
  const [preview,setPreview] = useState<Preview>()
  const [selected,setSelected] = useState(false)
  const [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState('')
  const sequence = useRef(0)
  useEffect(()=>()=>{ sequence.current++ },[])
  async function select(file?:File) {
    const token = ++sequence.current
    setPreview(undefined)
    onPreview(false)
    setSent(false)
    setPage(0)
    setSelected(false)
    setNotice('')
    if (!file) return
    try {
      if (file.size>maxBytes) throw Error('File exceeds 5 MiB')
      const format = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'ndjson'
      const data = importUsage(new Uint8Array(await file.arrayBuffer()),format)
      if (token !== sequence.current) return
      const bad = data.diagnostics.filter(d=>d.status==='invalid')
      if (bad.length) throw Error(bad.slice(0,5).map(d=>`Line ${d.line}: ${d.reason}`).join(' · '))
      if (data.scopes.length!==1 || data.scopes[0].accountId!==offer.account || data.scopes[0].periodStart!==offer.starts)
        throw Error('Choose a file for this account and period only.')
      const counts:Record<string,number> = {}
      for (const d of data.diagnostics) counts[d.status]=(counts[d.status] ?? 0)+1
      onPreview(true)
      setPreview({file,rows:data.diagnostics,format,id:crypto.randomUUID(),count:data.diagnostics.length,
        quality:Object.entries(counts).map(([name,n])=>`${n} ${name}`).join(' · ') })
    } catch (error) { if (token===sequence.current) setNotice((error as Error).message) }
  }
  async function confirm() {
    if (!preview || busy || !selected || stale || (blocked && !sent)) return
    setSent(true)
    setNotice('')
    setBusy(true)
    try {
      const result = await fetch(`${url}/${preview.format}`, { method:'POST',body:preview.file,
        headers:{'content-type':'application/octet-stream','x-desk-request':'1','x-confirm-import':'yes',
          'x-import-mode':baseline?'baseline':'append','x-period':offer.starts,'x-request-id':preview.id} })
      if (result.ok) {
        // Only a one-use outcome crosses the reload, never a file, identity or request key.
        try {
          const {outcome}=await result.json()
          if (outcome==='replayed' || outcome==='applied') sessionStorage.setItem(receiptKey,outcome)
        } catch {
          setNotice('Import confirmed. Refreshing…')
        }
        return location.reload()
      }
      if ([401,403,404].includes(result.status)) return deny(problem(result.status)+reference(result))
      if (result.status===409) setStale(true)
      const retry = result.status>=500 ? ' Result unknown. Confirm again to retry the same import safely.' : ''
      setNotice(problem(result.status) + retry + reference(result))
    } catch { setNotice('Result unknown. Confirm again to retry the same import safely.') }
    finally { setBusy(false) }
  }
  if (blocked && !sent) return null
  return <details className={styles.importer}>
    <summary>Import synthetic usage</summary>
    <p>{baseline?'Supply the complete baseline. It replaces the aggregate estimate, not the original approval.':'Append deliveries to this period.'} Open another offer to change the destination.</p>
    <label>CSV or NDJSON · up to 5 MiB<input id="usage-file" ref={input} type="file" accept=".csv,.ndjson" disabled={busy || stale || blocked} onChange={e=>void select(e.target.files?.[0])}/></label>
    {preview && <>
      <div className={styles.file}>
        <h2>{preview.file.name}</h2>
        <strong>{sent?'Confirmation attempted':'Local preview only · No data sent'}</strong>
        <p>{preview.count} {preview.count===1?'row':'rows'} · {preview.quality} · 0 invalid</p>
      </div>
      <div className={styles.row}>
        <div><small>Target</small><br/>{offer.label} / {offer.account} · {offer.reference}</div>
        <label>Account and period<select value={selected?'scope':''} onChange={e=>setSelected(Boolean(e.target.value))} disabled={busy || stale}>
          <option value="">Choose destination</option><option value="scope">{offer.account} · {offer.starts}</option>
        </select></label>
        <div><small>Mode</small><br/>{baseline?'Complete baseline':'Append'} · viewed r{revision}</div>
      </div>
      <table className={styles.fileRows} aria-label="File diagnostics before server reconciliation">
        <thead><tr>{['Line / event','Occurred (UTC)','In this file','Units'].map(title=><th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{preview.rows.slice(page*10,page*10+10).map(row=><tr key={row.line}>
          <th scope="row">{row.line} / {row.event?.eventId}</th><td>{row.event?.occurredAt.slice(0,10)}</td>
          <td>{row.status}{row.late && ' · late'}<br/>{row.reason}</td><td>{units(row.event?.quantity)}</td>
        </tr>)}</tbody>
      </table>
      {preview.count>10 && <div className={styles.row}>
        <button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button> Page {page+1} of {Math.ceil(preview.count/10)}
        <button disabled={(page+1)*10>=preview.count} onClick={()=>setPage(page+1)}>Next</button>
      </div>}
      <p>Confirmation sends this file for validation. The server checks its effect on the forecast.{offer.status==='Approved' && ' The original approval stays fixed.'}</p>
      <div className={styles.buttons}>
        <button disabled={busy || stale} onClick={()=>{
          void select()
          input.current!.value=''
          input.current!.focus()
        }}>{sent?'Clear file':'Cancel'}</button>
        {!stale && <button disabled={busy || !selected} onClick={confirm}>{busy?'Importing…':'Confirm import'}</button>}
      </div>
    </>}
    <div role="alert">{notice && <><span>{notice}</span> {stale?<a href="">Refresh</a>:!preview && <a href="#usage-file">Choose another file</a>}</>}</div>
  </details>
}
