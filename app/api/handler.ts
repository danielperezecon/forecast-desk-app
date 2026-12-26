// The demo adapter is for local synthetic data only. It never authenticates anyone.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { desk, Fault } from '../../store.ts'

function assertLocal(request: Request) {
  const host = request.headers.get('host') ?? ''
  const origin = request.headers.get('origin')
  if (
    !/^(localhost|127[.]0[.]0[.]1)(:[0-9]+)?$/.test(host) ||
    (origin !== null && origin !== 'http://' + host)
  )
    throw new Fault(403, 'Open on loopback only.')
}

async function parse(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    throw new Fault(415, 'Expected JSON.')
  const reader = request.body?.getReader()
  if (!reader) throw new Fault(400, 'Missing JSON.')
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const part = await reader.read()
    if (part.done) break
    total += part.value.byteLength
    if (total > 4096) {
      await reader.cancel()
      throw new Fault(413, 'Request too large.')
    }
    chunks.push(part.value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new Fault(400, 'Malformed JSON.')
  }
}

export async function respond(request: Request, kind: 'read' | 'change') {
  const send = (v: unknown, status = 200) =>
    Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } })
  try {
    assertLocal(request)
    const params = new URL(request.url).searchParams
    const discount = params.get('discountBps')
    if (discount !== null && (!/^\d{1,4}$/.test(discount) || params.getAll('discountBps').length !== 1))
      throw new Fault(400, 'Invalid discount.')
    const body = kind === 'change' ? await parse(request) : undefined
    const directory = process.env.FD_DEMO_DIR || '.data'
    mkdirSync(directory, { recursive: true })
    const db = desk(join(directory, 'next-demo.sqlite'))
    try {
      return send(
        kind === 'change'
          ? db.apply(request.headers.get('x-demo-role') ?? '', body)
          : db.review(discount === null ? undefined : Number(discount)),
      )
    } finally {
      db.close()
    }
  } catch (e) {
    if (e instanceof Fault) return send({ error: e.message }, e.status)
    return send({ error: 'Review unavailable. Refresh before continuing.' }, 500)
  }
}
