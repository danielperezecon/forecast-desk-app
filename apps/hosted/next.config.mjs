import { resolve } from 'node:path'
import { settings } from './server/settings.mjs'

export default async function config(phase) {
  if (phase === 'phase-production-server') {
    const { identity, domain } = settings()
    try {
      await identity.query('SELECT token FROM identity.session LIMIT 0')
      await domain.query('SELECT reference FROM permissions.usage_reference LIMIT 0')
    } catch {
      throw new Error('Hosted database unavailable')
    } finally {
      await Promise.all([identity.end(), domain.end()])
    }
  }
  return {
    ...(process.env.FD_STANDALONE === '1' ? { output: 'standalone', outputFileTracingRoot: resolve(import.meta.dirname, '../..') } : {}),
    poweredByHeader: false,
    turbopack: { root: resolve(import.meta.dirname, '../..') },
    serverExternalPackages: ['better-auth', 'pg'],
    async headers() {
      return [{ source: '/:path*', headers: [
        { key: 'Content-Security-Policy', value: "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
      ] }]
    },
  }
}
