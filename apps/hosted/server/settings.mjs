import { Pool } from 'pg'

/** @param {() => object | undefined} [current] */
export function settings(current = () => undefined) {
  const { FD_ORIGIN: origin, FD_SECRET: secret, FD_DATABASE: database,
    FD_IDENTITY_PASSWORD: identity, FD_DOMAIN_PASSWORD: domain } = process.env
  const port = Number(process.env.FD_DATABASE_PORT)
  if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin ||
      !(origin.startsWith('https://') || origin === 'http://127.0.0.1:3418') ||
      !secret || !/^(?:[0-9a-f]{2}){32,}$/i.test(secret) || !database || !identity || !domain || identity === domain ||
      !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid hosted configuration')
  const common = { host: process.env.FD_CONTAINER === '1' ? 'db' : '127.0.0.1', port, database, max: 3, connectionTimeoutMillis: 1000,
    lock_timeout: 2000, statement_timeout: 4000, query_timeout: 5000 }
  return { origin, secret,
    identity: monitored({ ...common, user: 'fd_identity', password: identity,
      options: '-c search_path=identity,pg_catalog,pg_temp' }, current),
    domain: monitored({ ...common, user: 'fd_domain', password: domain,
      options: '-c search_path=pg_catalog,pg_temp' }, current) }
}

function category(error) {
  if (error.code === '55P03') return 'lock_timeout'
  if (error.code === '57014') return 'statement_timeout'
  if (error.message === 'Query read timeout') return 'driver_timeout'
  if (error.code === 'P0001' || error.code?.startsWith('23')) return 'transaction'
  return 'database'
}

// The hosted adapters use promise-based checkouts and queries. Capture the caller
// before a queued checkout resumes on a different request's release.
function monitored(options, current) {
  const pool = new Pool(options)
  pool.on('error', () => console.log(JSON.stringify({event:'pool',outcome:'idle_disconnect'})))
  pool.on('connect', client => {
    // pg removes its idle listener during checkout. Broken clients are discarded by pg on release.
    client.on('error', () => console.log(JSON.stringify({event:'pool',outcome:'disconnect'})))
    const query = client.query.bind(client)
    client.query = function (...args) {
      const event = current(), start = performance.now()
      const result = query(...args)
      if (!result?.then) return result
      return result.catch(error => {
        if (event) event.failure ??= category(error)
        // A driver read timeout alone does not cancel the in-flight SQL.
        if (category(error)==='driver_timeout') void client.end()
        throw error
      }).finally(()=>{ if (event) event.query += performance.now()-start })
    }
  })
  const connect = pool.connect.bind(pool)
  pool.connect = function (callback) {
    if (callback) return connect(callback)
    const event = current(), start = performance.now()
    return connect().catch(error => {
      if (event) event.failure ??= /timeout/i.test(error.message) ? 'acquire_timeout' : 'database'
      throw error
    }).finally(()=>{ if (event) event.wait += performance.now()-start })
  }
  return pool
}
