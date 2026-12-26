// test/fixtures/look-proof-parent.mjs: stands in for the proof command in the fast test of stopAndKeep
// (test/look-proof-live.test.ts). Asked to stop, it first starts one more process, the sleeper, and records it in
// the run folder its argument names, as a proof command that started a child just before its stop would; then it
// exits. It prints "ready" once it listens for the signal, and exits on its own after a minute.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { commandOf, recordPid, startedOf } from '../../scripts/look-proof/env.mjs'

const [runFolder] = process.argv.slice(2)
const SLEEPER = join(import.meta.dirname, 'look-proof-sleeper.mjs')

process.once('SIGTERM', () => {
  const child = spawn(process.execPath, [SLEEPER], { stdio: 'ignore' })
  child.once('spawn', () => {
    const command = commandOf(process.execPath, [SLEEPER])
    recordPid(runFolder, { pid: child.pid, command, started: startedOf(child.pid, command), what: 'a child started late' })
    child.unref()
    process.exit(0)
  })
})
setTimeout(() => process.exit(0), 60_000)
process.stdout.write('ready\n')
