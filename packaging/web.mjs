import { readFileSync } from 'node:fs'
import config from './next.config.mjs'

// Standalone loads a serialized config instead of running the production hook.
try {
  for (const key of ['FD_SECRET', 'FD_DOMAIN_PASSWORD', 'FD_IDENTITY_PASSWORD']) {
    process.env[key] = readFileSync(`/run/secrets/${key}`, 'utf8').trim()
  }
  await config('phase-production-server')
} catch {
  console.error('Hosted startup refused: check installation secrets and database access.')
  process.exit(1)
}
await import('./server.js')
