import { failureStatus } from './observe'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { inAccount } from '../../../postgres/transaction.ts'
import { guard, runtime, sessionHeaders } from './runtime'

import { proposal } from '../../../postgres/proposal.ts'

type Usage = { label: string; account: string; reference: string; starts: string; units: string | null }
export type Offer = (Usage & { access: 'usage' }) | NonNullable<Awaited<ReturnType<typeof proposal>>>
type Result = { status: number; offer: Offer | null }

export async function read(req: IncomingMessage, res: ServerResponse, path: string[]): Promise<Result> {
  const denied = guard(req, res)
  const fail = (status: number) => ({ status, offer: null })
  if (denied) return fail(denied)
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405)
  const { auth, domain } = runtime()
  try {
    const session = await auth.api.getSession({ headers: sessionHeaders(req) })
    if (!session) return fail(401)
    const [workspace, account, reference, action] = path
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(workspace) ||
        !account || account.length > 96 || !reference || reference.length > 96 ||
        path.length > 4 || (action && action !== 'pricing')) return fail(404)
    return await inAccount<Result>(domain, { verifiedActor: session.user.id, workspace, account }, async (client, access) => {
      if (access === 'admin') return fail(403)
      if (access !== 'usage') {
        const offer = await proposal(client, [workspace,account,reference], session.user.id, access)
        return offer ? { status: 200, offer } : fail(404)
      }
      const { rows: [row] } = await client.query<Usage>(`
        SELECT w.label, o.account_id AS account, o.reference, p.starts::text, p.projected_units AS units
        FROM permissions.usage_reference o JOIN business.workspace w USING (workspace_id)
        JOIN business.period p USING (workspace_id, account_id, starts)
        WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.reference=$3`, [workspace, account, reference])
      if (!row) return fail(404)
      if (action) return fail(403)
      return { status: 200, offer: { ...row, access } }
    })
  } catch (error) {
    return fail(error instanceof Error && error.message === 'No access' ? 404 : failureStatus())
  }
}
