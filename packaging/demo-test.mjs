import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'

export function disposable() {
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.cwd(), `${process.env.RUNNER_TEMP}/candidate`)
  assert.equal(process.env.COMPOSE_PROJECT_NAME, `fddemo-${process.env.GITHUB_RUN_ID}`)
}

const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8' })
export const records = () => JSON.parse(compose('exec', '-T', 'demo', 'node', '-e', `
  const db = new (require('node:sqlite').DatabaseSync)('/state/next-demo.sqlite', { readOnly: true });
  console.log(JSON.stringify(db.prepare('SELECT * FROM reviews ORDER BY version').all()))`))

let warm = false
export async function start(base) {
  disposable()
  const before = performance.now()
  compose('up', '--build', '--wait')
  console.log(`demo ${warm ? 'warm' : 'clean'} up --build --wait ms`, Math.round(performance.now()-before))
  assert.equal(compose('ps', '--services').trim(), 'demo')
  warm = true
  return (await fetch(base + '/api/v1/review')).json()
}
export function stop() {
  disposable()
  compose('down')
}
export async function assets(page) {
  assert.ok(await page.evaluate(() => {
    const loaded = performance.getEntriesByType('resource').filter(r => r.decodedBodySize > 0)
    return ['.css', '.js'].every(ext => loaded.some(r => new URL(r.name).pathname.endsWith(ext))) &&
      [...document.styleSheets].some(sheet => sheet.cssRules.length > 0)
  }), 'Expected compiled JS and CSS')
}
