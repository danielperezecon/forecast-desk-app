import type { Pool } from 'pg'
import { endpoint, runtime } from '../../server/runtime'

async function check(pool:Pool, sql:string) {
  const client = await pool.connect()
  try { return (await client.query(sql)).rows[0].ready === true }
  finally { client.release() }
}

// Validate names and SELECT grants without reading customer rows. Check both
// roles in parallel and settle both checkouts before responding.
export default endpoint('ready', async (req,res)=>{
  if (req.method!=='GET' && req.method!=='HEAD') return res.status(405).end()
  const { identity, domain } = runtime()
  const checks = await Promise.allSettled([
    check(identity, `WITH schema_check AS (
      SELECT s.token,u.id,a.id FROM identity.session s, identity."user" u, identity.account a LIMIT 0)
      SELECT NOT EXISTS (SELECT FROM schema_check) AND has_table_privilege('identity.session','INSERT') AND has_table_privilege('identity.session','DELETE') AS ready`),
    check(domain, `WITH schema_check AS (
      SELECT r.reference,o.terms_version,p.revision,b.evaluation,d.snapshot,f.reasons,t.payload,w.label,a.policy_version
      FROM permissions.usage_reference r,business.offer o,business.period p,business.batch b,
      business.decision d,business.follow_up f,business.receipt t,business.workspace w,business.account a LIMIT 0)
      SELECT NOT EXISTS (SELECT FROM schema_check) AND has_function_privilege('permissions.resolve(uuid,text)','EXECUTE')
        AND has_function_privilege('business.lock_offer(uuid,text,text)','EXECUTE')
        AND has_function_privilege('business.lock_import(uuid,text,date,text)','EXECUTE')
        AND has_table_privilege('business.decision','INSERT')
        AND has_table_privilege('business.receipt','INSERT')
        AND has_table_privilege('business.batch','INSERT')
        AND has_table_privilege('business.follow_up','INSERT')
        AND has_function_privilege('business.advance(uuid,text,date,bigint)','EXECUTE') AS ready`),
  ])
  res.status(checks.every(result=>result.status==='fulfilled' && result.value) ? 200 : 503).end()
})
