// Two tests that each start a fake copilot with its stubborn child, then fail or time out. They are not part
// of the suite: test/copilot-fake-cleanup.test.ts runs them as their own vitest run and then checks that
// the recorded process ids are gone. Each started pair is appended to the file LEAK_FIXTURE_OUT names.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { fakeCopilot } from '../copilot-fake.js'

async function startPair(): Promise<void> {
  const f = fakeCopilot({ hangWithChild: true })
  const run = spawn(f.program, [], { stdio: ['pipe', 'ignore', 'ignore'] })
  run.stdin.end()
  for (let i = 0; i < 500 && !f.seen().length; i++) await new Promise((r) => setTimeout(r, 20))
  const [seen] = f.seen()
  if (!seen) throw new Error('the fake never started')
  appendFileSync(process.env['LEAK_FIXTURE_OUT']!, `${seen.pid} ${seen.childPid}\n`)
}

it('fails after it started a pair', async () => {
  await startPair()
  expect('a failure').toBe('not this')
})

it('times out after it started a pair', async () => {
  await startPair()
  await new Promise(() => {})
}, 3000)
