import { span, failureStatus, jsonBody } from '../../../server/observe'
import type { NextApiRequest, NextApiResponse } from 'next'
import { decide, valid } from '../../../../../postgres/proposal.ts'
import { inAccount } from '../../../../../postgres/transaction.ts'
import { read } from '../../../server/read'
import { endpoint, guard, runtime, sessionHeaders } from '../../../server/runtime'

export const config = { api: { bodyParser: false } }

async function offer(req: NextApiRequest, res: NextApiResponse) {
  const path = Array.isArray(req.query.path) ? req.query.path : []
  if (req.method !== 'POST') {
    const result = await read(req, res, path)
    return res.status(result.status).json(result.offer)
  }
  span().operation = 'decision'
  const denied = guard(req, res)
  if (denied || req.headers['x-desk-request'] !== '1') return res.status(denied || 403).end()
  if (req.headers['content-type'] !== 'application/json') return res.status(415).end()
  const invalid = await jsonBody(req)
  if (invalid) return res.status(invalid).end()
  if (req.body?.command === 'submit') span().operation = 'submit'
  if (req.body?.command === 'approve') span().operation = 'approve'
  const { auth, domain } = runtime()
  try {
    const session = await auth.api.getSession({ headers: sessionHeaders(req) })
    if (!session) return res.status(401).end()
    const [workspace, account, reference] = path
    if (path.length !== 3 || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(workspace) ||
        !account || account.length > 96 || !reference || reference.length > 96) return res.status(404).end()
    if (!valid(req.body)) return res.status(400).end()
    const verifiedActor = session.user.id
    const result = await inAccount(domain, { verifiedActor, workspace, account }, (client, access) =>
      decide(client, [workspace,account,reference], verifiedActor, session.user.name, access, req.body))
    return res.status(result.status).json(result)
  } catch (error) {
    return res.status(error instanceof Error && error.message === 'No access' ? 404 : failureStatus()).end()
  }
}

export default endpoint('read', offer)
