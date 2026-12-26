import { problem, reference } from '../../recovery'
import { serving } from '../../server/runtime'
import { observe } from '../../server/observe'
import { Evidence, Heading, price, takeImportResult } from '../../Evidence'
import Head from 'next/head'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { GetServerSidePropsContext, InferGetServerSidePropsType } from 'next'
import type { Request } from '../../../../postgres/proposal.ts'
import { read, type Offer } from '../../server/read'
import styles from './desk.module.css'

export async function getServerSideProps({ req, res, params }: GetServerSidePropsContext) {
  const props = await observe(res, 'workspace', () => serving(
    () => read(req, res, Array.isArray(params?.path) ? params.path : []), () => ({ status:503, offer:null })))
  res.statusCode = props.status
  if (props.status>=500) return { props:{ ...props, support:String(res.getHeader('X-Correlation-Id')) } }
  return { props: props.offer && props.offer.access !== 'usage' ? { ...props, propsPath: (params!.path as string[]).slice(0,3).map(encodeURIComponent) } : props }
}

const units = new Intl.NumberFormat('en-US')
export default function Desk(props: InferGetServerSidePropsType<typeof getServerSideProps>) {
  const { status, offer } = props
  const propsPath = 'propsPath' in props ? props.propsPath as string[] : []
  const channel = useRef<BroadcastChannel>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(true)
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload()
    }
    window.addEventListener('pageshow', restore)
    const changes = new BroadcastChannel('desk-session')
    channel.current = changes
    changes.onmessage = () => location.reload()
    return () => {
      changes.close()
      window.removeEventListener('pageshow', restore)
    }
  }, [])
  const [denial, deny] = useState('')
  function clear(detail: string) {
    deny(detail)
    document.getElementById('__NEXT_DATA__')?.remove()
    window.__NEXT_DATA__.props.pageProps = {}
  }
  const [importResult,setImportResult]=useState('')
  useEffect(()=>{
    const result=takeImportResult()
    if (offer?.access==='seller') setImportResult(result)
  },[offer])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function session(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (busy) return
    const body = event ? Object.fromEntries(new FormData(event.currentTarget)) : {}
    setMessage('')
    setBusy(true)
    try {
      const response = await fetch('/api/session', { method: event ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json', 'X-Desk-Request': '1' }, body: JSON.stringify(body) })
      if (response.ok) {
        channel.current?.postMessage('changed')
        return location.reload()
      }
      if (!event && [401,403,404].includes(response.status)) return clear(problem(response.status) + reference(response))
      setMessage((response.status === 401 && event ? 'Check your email and password.' :
        `${problem(response.status)} ${event ? 'Try signing in again.' : 'Sign-out not confirmed. Try again before leaving.'}`) + reference(response))
    } catch {
      setMessage(event ? 'Connection lost. Try signing in again.' : 'Sign-out not confirmed. Try again before leaving.')
    } finally {
      setBusy(false)
    }
  }
  return <main className={styles.desk}>
    <Head><title>Forecast Desk · Workspace</title><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
    <header><div className={styles.mast}>
      <strong><i aria-hidden="true" />Forecast Desk</strong>
      {offer && !denial && <><span>{offer.label}<span className={styles.wide}> workspace</span></span>
        <b>{offer.access === 'usage' ? 'Usage only' : offer.access}</b></>}
      {status !== 401 && <button aria-label="Sign out" disabled={!ready || busy} onClick={() => session()}><span className={styles.wide}>Sign out </span><svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M9 3H3v14h6m-2-7h11m-5-5 5 5-5 5"/></svg></button>}
    </div></header>
    {status !== 401 && message && <p role="alert">{message}</p>}
    {denial ? <article className={styles.empty}><h1>Check your access</h1><p role="alert">{denial}</p><a href="">Refresh access and data</a></article> :
    status === 401 ? <form method="post" action="/api/session" onSubmit={session} aria-busy={busy}>
      <small>Private workspace</small><h1>Sign in</h1>
      <label>Email<input name="email" autoComplete="username" type="email" required /></label>
      <label>Password<input name="password" autoComplete="current-password" type="password" required /></label>
      <button disabled={!ready || busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <div role="alert">{message}</div>
    </form> : offer ? <article>
      {offer.access !== 'usage' ? <Review initial={offer} importResult={importResult} url={'/api/evidence/'+propsPath.join('/')} deny={clear} /> : <>
        <Heading offer={offer} />
        <section className={styles.panel}><h2>Projected usage</h2>
          <strong className={styles.number}>{offer.units === null ? 'Unavailable' : `${units.format(BigInt(offer.units))} units`}</strong>
          <p>Projected usage is an estimate for this period.</p>
        </section>
      </>}
    </article> : <article className={styles.empty}><h1>{status === 404 ? 'Not found' : 'Unavailable'}</h1>
      {'support' in props && <p>{problem(status)} Try again shortly. Support reference: {props.support}</p>}
      <a href="">Try again</a></article>}
  </main>
}

type Pricing = Exclude<Offer, { access: 'usage' }>
function Review({ initial,url,deny,importResult }: { initial: Pricing; importResult:string; url:string; deny:(message:string)=>void }) {
  const [offer, setOffer] = useState(initial)
  const [pending, setPending] = useState<Request | null>(null)
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [notice, setNotice] = useState('')
  const { action, expected } = offer
  const [newer,setNewer]=useState('')
  const viewed=('comparison' in offer && offer.comparison?.revision) || offer.revision
  const stale=!!newer && !pending && !busy
  async function send() {
    if (!action || busy || blocked || stale) return
    const request = pending ?? { command: action, expected, requestId: crypto.randomUUID() }
    const decisionUrl = url.replace('/api/evidence/', '/api/offers/')
    setBusy(true)
    setNotice('Saving decision…')
    let detail = ''
    try {
      const response = await fetch(decisionUrl, { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Desk-Request': '1' }, body: JSON.stringify(request) })
      detail = (response.ok ? '' : problem(response.status)) + reference(response)
      if (response.status === 409) {
        setNotice((await response.json()).message + ' Refresh before continuing.' + reference(response))
        setBlocked(true)
      } else if ([401,403,404].includes(response.status)) {
        deny(detail)
      } else {
        if (!response.ok) throw Error()
        const result = await response.json()
        const confirmed = `${result.outcome === 'replayed' ? 'Already completed · recovered' : 'Saved'} version ${result.version}.`
        // A failed read cannot invalidate an acknowledged decision. Never
        // offer to repeat the write just to replace a stale view.
        let reason = 'Connection lost.'
        try {
          const latest = await fetch(decisionUrl, { cache: 'no-store' })
          reason = (latest.ok ? 'Could not load the latest data.' : problem(latest.status)) + reference(latest)
          if ([401,403,404].includes(latest.status)) return deny(confirmed + ' ' + reason)
          if (!latest.ok) throw Error()
          const updated: Offer = await latest.json()
          if (updated.access === 'usage') return location.reload()
          setNewer('')
          setOffer(updated)
          setNotice(confirmed)
        } catch {
          setBlocked(true)
          setNotice(`${confirmed} Refresh to see the latest decision. ${reason}`)
        }
      }
      setPending(null)
    } catch {
      setPending(request)
      setNotice(`Could not confirm the result. Retry this same request safely. ${detail}`)
    } finally {
      setBusy(false)
    }
  }
  return <>
    <div role="status" className={styles.notice}>
      {newer && <span>Viewed evidence r{viewed} is outdated. The ledger is now r{newer}. </span>}
      {notice || importResult}
    </div>
    <Evidence key={expected.fingerprint} offer={offer} url={url} deny={deny} onStale={setNewer}
      blocked={blocked || stale} busy={busy || !!pending}>
      {action && !blocked && !stale && <button disabled={busy} onClick={send}>{busy ? 'Saving…' : pending ? 'Retry request' :
        action === 'submit' ? 'Submit proposal' : `Approve proposal · ${price(offer.fixedCents)}`}</button>}
    </Evidence>
  </>
}
