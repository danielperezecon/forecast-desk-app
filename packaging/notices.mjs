import { readFileSync, readdirSync, existsSync } from 'node:fs'

const lock = JSON.parse(readFileSync('package-lock.json'))
console.log('npm lockfile inventory (includes development and optional platforms); not an image SBOM.\n')
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path) continue
  if (!entry.resolved.startsWith('https://registry.npmjs.org/') || !entry.integrity || !entry.license)
    throw Error(`Review provenance: ${path}`)
  console.log(path, entry.version, entry.license, entry.resolved)
}
for (const path of Object.keys(lock.packages)) {
  if (!path || !existsSync(path)) continue
  for (const name of readdirSync(path, { withFileTypes: true })) {
    if (!name.isFile() || !/^(licen[cs]e|notice|copyright)(\.|$)/i.test(name.name)) continue
    console.log(`\n--- ${path}/${name.name} ---\n`, readFileSync(`${path}/${name.name}`, 'utf8'))
  }
}
