import type { Pool, PoolClient } from 'pg'

type Access = 'seller' | 'reviewer' | 'usage' | 'admin'
type ServerScope = { verifiedActor: string; workspace: string; account: string }

// Only the server may supply identity. Custom settings guard against omitted
// filters, not against an untrusted client able to issue arbitrary SQL.
export async function inAccount<T>(pool: Pool, scope: ServerScope,
  work: (client: PoolClient, access: Access) => Promise<T>): Promise<T> {
  const { verifiedActor, workspace, account } = scope
  if (!verifiedActor || !workspace || !account) throw new Error('No access')
  const client = await pool.connect()
  let discard = false
  // A backend may disappear between statements while pg has removed the
  // pool's idle listener. Release only after the owner has finished unwinding.
  const disconnected = () => { discard = true }
  client.on('error',disconnected)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    await client.query("SET LOCAL lock_timeout = '2s'")
    await client.query("SELECT set_config('fd.actor', $1, true)", [verifiedActor])
    const { rows } = await client.query<{ access: Access | null }>(
      'SELECT permissions.resolve($1::uuid, $2) AS access', [workspace, account])
    const access = rows[0]?.access
    if (!access) throw new Error('No access')
    await client.query(`SELECT set_config('fd.workspace', $1, true),
      set_config('fd.account', $2, true), set_config('fd.access', $3, true)`,
      [workspace, account, access])
    const result = await work(client, access)
    // COMMIT on a transaction aborted by a caught query error reports ROLLBACK.
    if ((await client.query('COMMIT')).command !== 'COMMIT') throw new Error('Transaction aborted')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.off('error',disconnected)
    client.release(discard)
  }
}
