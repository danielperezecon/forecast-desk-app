import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import type { Client } from 'pg'

const directory = new URL('./migrations/', import.meta.url)

// A dedicated migration connection, never a request pool. The history and DDL
// commit together; an edited or reordered applied prefix requires investigation.
export async function migrate(client: Client, through?: string) {
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
  if (through !== undefined) {
    const end = files.indexOf(through)
    if (end < 0) throw new Error('Unknown migration target')
    files.splice(end + 1)
  }
  await client.query('BEGIN')
  try {
    await client.query('SELECT pg_advisory_xact_lock(61596450)')
    await client.query(`CREATE TABLE IF NOT EXISTS changes.history (
      ordinal integer PRIMARY KEY, filename text UNIQUE NOT NULL, digest text NOT NULL)`)
    const { rows } = await client.query('SELECT * FROM changes.history ORDER BY ordinal')
    if (!files.length || rows.length > files.length) throw new Error('Missing migrations')
    for (const [index, filename] of files.entries()) {
      const sql = await readFile(new URL(filename, directory), 'utf8')
      const digest = createHash('sha256').update(sql).digest('hex')
      const applied = rows[index]
      if (applied) {
        if (applied.ordinal !== index + 1 || applied.filename !== filename || applied.digest !== digest)
          throw new Error(`Migration mismatch at ${filename}`)
        continue
      }
      await client.query(sql)
      await client.query('RESET ROLE')
      await client.query('INSERT INTO changes.history VALUES ($1,$2,$3)', [index + 1, filename, digest])
    }
    await client.query('COMMIT')
    return files.slice(rows.length)
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
