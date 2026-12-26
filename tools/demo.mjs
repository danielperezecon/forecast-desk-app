// Allocate new state for every demonstration. Never reset a user's existing data.
import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
if (!existsSync('.next/BUILD_ID')) throw Error('Run make production first')
const dir = mkdtempSync(resolve('.demo-'))
console.log('New synthetic database directory', dir)
const server = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3417'],
  { env: { ...process.env, FD_DEMO_DIR: dir }, stdio: 'inherit' },
)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (!server.killed) server.kill(signal)
  })
server.once('exit', (code) => {
  process.exitCode = code ?? 1
})
