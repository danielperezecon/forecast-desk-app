import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { NextApiRequest } from 'next'

const routes = {
  login:'/api/session', logout:'/api/session', session:'/api/session', workspace:'/w/[...path]',
  read:'/api/offers/[...path]', decision:'/api/offers/[...path]', submit:'/api/offers/[...path]', approve:'/api/offers/[...path]',
  import:'/api/evidence/[...path]', original:'/api/evidence/[...path]', current:'/api/evidence/[...path]',
  evidence:'/api/evidence/[...path]', live:'/api/live', ready:'/api/ready',
}
export type Operation = keyof typeof routes
type Span = { operation:Operation; wait:number; query:number; records?:number; failure?:string }
// Route bundles must share the same context as the process-wide pools.
const shared = globalThis as typeof globalThis & { deskSpans?: AsyncLocalStorage<Span> }
const spans = shared.deskSpans ??= new AsyncLocalStorage<Span>()
export const span = () => spans.getStore()!
const ms = (value:number) => Math.round(value*100)/100

export function observe<T>(res:ServerResponse, operation:Operation, work:()=>Promise<T>) {
  const start = performance.now(), id = randomUUID()
  const event:Span = { operation, wait:0, query:0 }
  res.setHeader('X-Correlation-Id',id)
  res.setHeader('Cache-Control','private, no-store')
  function complete() {
    res.off('finish',complete)
    res.off('close',complete)
    const status = res.writableFinished ? res.statusCode : 499
    const category = status===499 ? 'aborted' : status<400 ? 'none' : status>=500 ? event.failure ?? 'unavailable' :
      status===409 ? 'conflict' : status===429 ? 'limited' : [401,403,404].includes(status) ? 'denied' : 'invalid'
    console.log(JSON.stringify({ event:'request', request_id:id, operation:event.operation, 'http.route':routes[event.operation],
      'http.response.status_code':status, outcome:status===499?'aborted':status>=500?'error':status>=400?'rejected':'ok',
      'error.type':category, duration_ms:ms(performance.now()-start), db_wait_ms:ms(event.wait), db_query_ms:ms(event.query),
      import_records:event.records }))
  }
  res.once('finish',complete).once('close',complete)
  return spans.run(event,work)
}

export function failureStatus() {
  return span().failure?.endsWith('_timeout') ? 504 : 503
}

// Next's built-in parser rejects malformed input before the handler can correlate it.
export async function jsonBody(req:NextApiRequest) {
  const chunks:Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    length+=chunk.length
    if (length>2048) { req.resume(); return 413 }
    chunks.push(chunk)
  }
  try { req.body = length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; return 0 }
  catch { return 400 }
}
