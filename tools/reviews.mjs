import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export function openReviews(source) {
  if (typeof source === 'function') return { records: source, close() {} }
  const db = new DatabaseSync(join(source, 'next-demo.sqlite'), { readOnly: true })
  return { records: () => db.prepare('SELECT * FROM reviews ORDER BY version').all(), close: () => db.close() }
}
