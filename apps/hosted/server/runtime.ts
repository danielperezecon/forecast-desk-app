import type { NextApiHandler } from 'next'
import { span, observe, failureStatus, type Operation } from './observe'
import { betterAuth } from 'better-auth'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { settings } from './settings.mjs'

function initialize() {
  const { origin, secret, identity, domain } = settings(span)
  const auth = betterAuth({
    database: identity, baseURL: origin, secret, trustedOrigins: [origin],
    emailAndPassword: { enabled: true, disableSignUp: true },
    session: { cookieCache: { enabled: false }, disableSessionRefresh: true },
    advanced: { useSecureCookies: origin.startsWith('https:'), cookiePrefix: 'forecast',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', path: '/' } },
    telemetry: { enabled: false }, logger: { disabled: true },
  })
  // Next stops accepting HTTP on these signals. Do not end a pool while a
  // request is still moving from session lookup to the account transaction.
  const state = { active:0, draining:false, auth, identity, domain, origin: new URL(origin), until: 0, requests: 0, attempts: 0 }
  function drain() {
    if (state.draining) return
    state.draining = true
    if (!state.active) void closePools(state)
  }
  process.once('SIGINT', drain)
  process.once('SIGTERM', drain)
  return state
}

async function closePools(state:ReturnType<typeof initialize>) {
  await Promise.all([state.identity.end(), state.domain.end()])
}

export async function serving<T>(work:()=>Promise<T>, declined:()=>T) {
  const state = runtime()
  if (state.draining) return declined()
  state.active++
  try { return await work() }
  finally {
    if (!--state.active && state.draining) await closePools(state)
  }
}

// Next can load the same server module in several route bundles per process.
const shared = globalThis as typeof globalThis & { desk?: ReturnType<typeof initialize> }
export function runtime() {
  return shared.desk ??= initialize()
}

export function guard(req: IncomingMessage, res: ServerResponse, login = false) {
  res.setHeader('Cache-Control', 'private, no-store')
  const state = runtime()
  if (req.headers.host !== state.origin.host ||
      (req.headers.origin !== undefined && req.headers.origin !== state.origin.origin) ||
      (req.method === 'POST' && req.headers.origin !== state.origin.origin)) return 403
  // Bound the entire single-process pilot, never a caller-selected forwarded IP.
  const now = Date.now()
  if (state.until <= now) {
    state.until = now + 60_000
    state.requests = state.attempts = 0
  }
  if (++state.requests > 240 || (login && ++state.attempts > 10)) return 429
  return 0
}

export function sessionHeaders(req: IncomingMessage) {
  return new Headers({ cookie: req.headers.cookie ?? '', origin: runtime().origin.origin })
}

export function endpoint(operation:Operation, handler:NextApiHandler):NextApiHandler {
  return (req,res) => observe(res,operation,async ()=>{
    try { await serving(async ()=>{ await handler(req,res) }, ()=>{ res.status(503).end() }) }
    catch { if (!res.headersSent) res.status(failureStatus()).end(); else res.destroy() }
  })
}
