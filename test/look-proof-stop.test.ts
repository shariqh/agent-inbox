// test/look-proof-stop.test.ts: how the proof tool stops what it started (scripts/look-proof/env.mjs startChild,
// scripts/look-proof/proof.mjs makeStopper). A child is known to the run's stop from the moment it is recorded; a ps
// that fails right after a start leaves the child recorded and, if its start then fails, stopped; a mismatch is reported
// through the run's `report`, without the other program's arguments; and one stop that is slow does not delay another.
// ps is stood in for here (and only here) to make it fail or show another program; the children are real node processes.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandOf, startChild, startedOf, stopRecorded, type Started } from '../scripts/look-proof/env.mjs'
import { makeStopper } from '../scripts/look-proof/proof.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const ps = vi.hoisted(() => ({ mode: 'real' as 'real' | 'fail' | 'other' }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: ((file: string, args: string[], options: object) => {
      if (file === '/bin/ps' && ps.mode === 'fail') throw Object.assign(new Error('ps: fork: Resource temporarily unavailable'), { status: 71 })
      if (file === '/bin/ps' && ps.mode === 'other') {
        return `${args[args.indexOf('-p') + 1]} Mon Nov 23 01:49:39 2026 /usr/bin/other-tool --token=hunter2 --home=/elsewhere\n`
      }
      return (actual.execFileSync as (...a: unknown[]) => unknown)(file, args, options)
    }) as typeof actual.execFileSync,
  }
})

type Recorded = { pid: number; command: string; started?: string; what: string }
const SLEEP = ['-e', "console.log('up'); setTimeout(() => {}, 30000)"]
const UP = /^up$/m
const command = commandOf(process.execPath, SLEEP)
const roots: string[] = []
// start times read by a test itself, for a child whose record has none because ps was failing at its start
const readLater = new Map<number, string>()

const gone = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 1
const recordsIn = (root: string): Recorded[] => (existsSync(join(root, 'pids.json')) ? JSON.parse(readFileSync(join(root, 'pids.json'), 'utf8')) : [])
const run = () => {
  const root = scratchDir('look-proof-stop-')
  roots.push(root)
  return root
}
const spec = (root: string, extra: object = {}) => ({
  executable: process.execPath, args: SLEEP, options: { env: { PATH: process.env.PATH ?? '' } }, runRoot: root, what: 'a sleeper',
  printed: UP, ready: async () => true, ...extra,
})

afterEach(() => {
  ps.mode = 'real'
  // a test's own children, by the pid it recorded, and only while ps shows the command and the start time it had then;
  // one with no known start time is left to end by itself (the sleeper lives 30 s)
  for (const root of roots.splice(0)) {
    for (const { pid, command: recorded, started } of recordsIn(root)) {
      const then = started ?? readLater.get(pid)
      if (then) stopRecorded(pid, { command: recorded, started: then }, () => process.kill(pid, 'SIGKILL'), () => {})
    }
  }
  readLater.clear()
  removeScratchDirs()
})

describe('startChild', () => {
  it('is known to the run from the moment its pid is recorded, so a stop that comes while it starts reaches it', async () => {
    const root = run()
    const seen: Started[] = []
    // never ready: the child is in its wait when the stop comes
    const starting = startChild(spec(root, { ready: async () => false, track: (child: Started) => seen.push(child) }))
    const failed = expect(starting).rejects.toThrow(/exited before it was ready/)
    const child = await waitUntil(() => seen[0], 'the child to be tracked')
    expect(recordsIn(root).map((r) => r.pid)).toEqual([child.pid])
    await child.stop()
    await failed
    expect(gone(child.pid)).toBe(true)
  })

  it('records the pid when ps fails, says it has no start time, and then leaves it alone', async () => {
    const root = run()
    const said: string[] = []
    ps.mode = 'fail'
    const child = await startChild(spec(root, { report: (text: string) => said.push(text) }))
    expect(child.started).toBeNull()
    expect(recordsIn(root)).toEqual([{ pid: child.pid, command, what: 'a sleeper' }])
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(`pid ${child.pid}`)
    expect(said[0]).toContain('without a start time')
    ps.mode = 'real'
    const then = startedOf(child.pid, command)
    if (then) readLater.set(child.pid, then)
    said.length = 0
    await child.stop()
    expect(gone(child.pid)).toBe(false)
    expect(said[0]).toContain('no recorded start time')
  })

  it('stops a child whose start fails after a ps that failed, through its own handle, before the error leaves', async () => {
    const root = run()
    ps.mode = 'fail'
    const failure = startChild(spec(root, { report: () => {}, ready: async () => { throw new Error('the readiness check broke') } }))
    await expect(failure).rejects.toThrow('the readiness check broke')
    const entries = recordsIn(root)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.started).toBeUndefined()
    expect(gone(entries[0]!.pid)).toBe(true)
  })

  it('reports through `report` a pid that now shows another program, naming its executable and start time but not its arguments', async () => {
    const root = run()
    const said: string[] = []
    const child = await startChild(spec(root, { report: (text: string) => said.push(text) }))
    ps.mode = 'other'
    await child.stop()
    ps.mode = 'real'
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(`pid ${child.pid} is not the process this run recorded`)
    expect(said[0]).toContain('/usr/bin/other-tool (started Mon Nov 23 01:49:39 2026')
    expect(said[0]).not.toContain('hunter2')
    expect(said[0]).not.toContain('/elsewhere')
    expect(gone(child.pid)).toBe(false)
  })
})

describe('makeStopper', () => {
  it('starts every stop at once, runs each once, and goes on past one that fails', async () => {
    const { track, stopAll } = makeStopper()
    const started: string[] = []
    const stop = (name: string, ms: number, fail = false) => track(async () => {
      started.push(name)
      await new Promise((done) => setTimeout(done, ms))
      if (fail) throw new Error(`${name} failed`)
    })
    stop('slow', 300)
    stop('failing', 50, true)
    stop('last', 50)
    const begun = Date.now()
    const all = stopAll()
    // all three began before the slow one ended
    expect(started).toEqual(['slow', 'failing', 'last'])
    await all
    expect(Date.now() - begun).toBeLessThan(550)
    await stopAll()
    expect(started).toHaveLength(3)
  })
})
