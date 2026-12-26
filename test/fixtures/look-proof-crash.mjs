// test/fixtures/look-proof-crash.mjs: a preload (`node --import`) that makes the proof command die the way a real
// crash would, once a file exists (test/look-proof-crash.test.ts, test/look-proof-live.test.ts). The file is named by
// LOOK_PROOF_CRASH_AT, and the way to die by LOOK_PROOF_CRASH: `throw` (an uncaught exception), `reject` (an
// unhandled rejection) or `stdout` (a write to a stdout whose reader has closed). It does nothing without both.
import { existsSync } from 'node:fs'

const kind = process.env.LOOK_PROOF_CRASH
const trigger = process.env.LOOK_PROOF_CRASH_AT

if (kind && trigger) {
  const timer = setInterval(() => {
    if (!existsSync(trigger)) return
    clearInterval(timer)
    if (kind === 'throw') throw new Error('injected crash')
    if (kind === 'reject') Promise.reject(new Error('injected rejection'))
    if (kind === 'stdout') process.stdout.write('written after the reader closed\n')
  }, 25)
}
