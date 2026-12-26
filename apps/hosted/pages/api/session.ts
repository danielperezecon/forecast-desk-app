import { span, failureStatus, jsonBody } from '../../server/observe'
import type { NextApiRequest, NextApiResponse } from 'next'
import { endpoint, guard, runtime, sessionHeaders } from '../../server/runtime'

export const config = { api: { bodyParser: false } }

async function session(req: NextApiRequest, res: NextApiResponse) {
  const login = req.method === 'POST'
  span().operation = login ? 'login' : req.method === 'DELETE' ? 'logout' : 'session'
  const denied = guard(req, res, login)
  if (denied) return res.status(denied).end()
  if (!login && req.method !== 'DELETE') return res.status(405).end()
  const { auth, origin } = runtime()
  if (req.headers.origin !== origin.origin || req.headers['x-desk-request'] !== '1') return res.status(403).end()
  if (req.headers['content-type'] !== 'application/json') return res.status(415).end()
  const invalid = await jsonBody(req)
  if (invalid) return res.status(invalid).end()
  const headers = sessionHeaders(req)
  try {
    const { email, password } = req.body ?? {}
    if (login && (typeof email !== 'string' || typeof password !== 'string' ||
        Object.keys(req.body).length !== 2)) return res.status(400).end()
    const response = login
      ? await auth.api.signInEmail({ headers, body: { email, password }, asResponse: true })
      : await auth.api.signOut({ headers, asResponse: true })
    if (span().failure || response.status >= 500) return res.status(failureStatus()).end()
    if (!response.ok) return res.status(401).end()
    if (!login && await auth.api.getSession({ headers })) return res.status(failureStatus()).end()
    // Never forward Better Auth's raw session token or user record in the body.
    res.setHeader('Set-Cookie', response.headers.getSetCookie())
    res.status(204).end()
  } catch {
    res.status(failureStatus()).end()
  }
}

export default endpoint('session', session)
