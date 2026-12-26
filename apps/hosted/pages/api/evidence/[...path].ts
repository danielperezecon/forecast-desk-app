import { span, failureStatus } from '../../../server/observe'
import type { NextApiRequest, NextApiResponse } from 'next'
import { dossier, ingest, spreadsheet } from '../../../../../postgres/evidence.ts'
import type { Resource } from '../../../../../postgres/proposal.ts'
import { inAccount } from '../../../../../postgres/transaction.ts'
import { maxBytes, parseFile } from '../../../../../replay/import.ts'
import { endpoint, guard, runtime, sessionHeaders } from '../../../server/runtime'

export const config = { api: { bodyParser:false, responseLimit:false } }

async function evidence(req:NextApiRequest,res:NextApiResponse) {
  const path = Array.isArray(req.query.path) ? req.query.path : []
  const [workspace,account,reference,action] = path
  if (req.method === 'POST') span().operation = 'import'
  else if (action === 'original.json' || action === 'original.csv') span().operation = 'original'
  else if (action === 'current.json' || action === 'current.csv') span().operation = 'current'
  const denied = guard(req,res)
  if (denied) return res.status(denied).end()
  const { auth,domain } = runtime()
  try {
    const session = await auth.api.getSession({ headers:sessionHeaders(req) })
    if (!session) return res.status(401).end()
    const verifiedActor = session.user.id
    const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
    if (path.length !== 4 || !uuid.test(workspace) || !account || account.length>96 || !reference || reference.length>96)
      return res.status(404).end()
    const key: Resource = [workspace,account,reference]
    const scope = { verifiedActor,workspace,account }
    if (req.method === 'GET' && /^(original|current)\.(json|csv)$/.test(action)) {
      const result = await inAccount(domain,scope,async (client,access) => {
        if (access !== 'seller' && access !== 'reviewer') return false
        return dossier(client,key,action.startsWith('original'))
      })
      if (!result) return res.status(result === false ? 403 : 404).end()
      const csv = action.endsWith('csv')
      res.setHeader('Content-Disposition',`attachment; filename="${action}"`)
      res.setHeader('Content-Type',csv ? 'text/csv; charset=utf-8' : 'application/json')
      return res.status(200).send(csv ? spreadsheet(result) : JSON.stringify(result))
    }
    if (req.method !== 'POST' || (action !== 'csv' && action !== 'ndjson')) return res.status(404).end()
    if (req.headers['x-desk-request'] !== '1' || req.headers['x-confirm-import'] !== 'yes') return res.status(403).end()
    if (req.headers['content-type'] !== 'application/octet-stream') return res.status(415).end()
    const mode = req.headers['x-import-mode']
    if (mode !== 'baseline' && mode !== 'append') return res.status(400).end()
    const id = req.headers['x-request-id']
    if (typeof id !== 'string' || !uuid.test(id)) return res.status(400).end()
    const chunks:Buffer[] = []
    let size = 0
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      size += chunk.length
      if (size>maxBytes) { req.resume(); return res.status(413).end() }
      chunks.push(chunk)
    }
    const start = performance.now()
    let parsed
    try { parsed = parseFile(Buffer.concat(chunks),action) }
    catch (error) { return res.status(400).json({ message:(error as Error).message }) }
    if (parsed.issues.length) return res.status(400).json({ issues:parsed.issues })
    span().records = parsed.rows.length
    const events = parsed.rows.map(row => row.event)
    if (events.some(e => e.accountId !== account || e.periodStart !== req.headers['x-period']))
      return res.status(400).json({ message:'Choose one account and period.' })
    const validated = performance.now()
    const result = await inAccount(domain,scope,async (client,access) => access === 'seller' ?
      ingest(client,key,verifiedActor,id,events,mode) : { status:403 })
    res.setHeader('Server-Timing',`validation;dur=${validated-start}, transaction;dur=${performance.now()-validated}`)
    return res.status(result.status).json(result)
  } catch (error) {
    return res.status(error instanceof Error && error.message === 'No access' ? 404 : failureStatus()).end()
  }
}

export default endpoint('evidence', evidence)
