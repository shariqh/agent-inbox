// test/look-proof-crash.test.ts: the proof command, run for real in attach mode, dies from an uncaught exception, an
// unhandled rejection, and a write to a closed stdout, with its MCP servers running; each time it must stop what it
// started (by the recorded pid) before it exits non-zero. No browser starts: attach mode starts none, and the
// DevTools and viewer it asks are small servers of this test, the viewer one never answering, so the command waits
// there with its servers up until a preload (test/fixtures/look-proof-crash.mjs) makes it die. The same dying with a
// real Chrome is in test/look-proof-live.test.ts, which is off without the switch.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commandOf, pickPort, portIsFree, recordPid, startedOf } from '../scripts/look-proof/env.mjs'
import { USED_METHODS } from '../scripts/look-proof/measure.mjs'
import { stopAndKeep } from './look-proof-keep.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
const PRELOAD = join(REPO, 'test', 'fixtures', 'look-proof-crash.mjs')
const SLOW = 60_000

const servers: Server[] = []
const evidence: string[] = []
const children: ChildProcess[] = []

afterEach(async (context) => {
  // a failed test first stops what it recorded, by the recorded pid, and keeps its folders as the live test does
  if (context.task.result?.state === 'fail') {
    const { stopped, kept } = await stopAndKeep(evidence.splice(0))
    console.warn(`look-proof-crash: the test failed; stopped ${stopped.length} recorded process(es), kept ${kept.join(', ')}`)
  }
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  for (const server of servers.splice(0)) await new Promise((done) => { server.close(done); server.closeAllConnections() })
  removeScratchDirs()
})

// ps exits 1 when no process has the id
const gone = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 1

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const port = await pickPort(portIsFree, new Set())
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((done) => server.listen({ port, host: '127.0.0.1' }, done))
  return port
}

type Crash = 'throw' | 'reject' | 'stdout'

/** Runs the command in attach mode until it has seeded and waits on the viewer; then it dies as `kind` says, and the result is what it left. */
async function crash(kind: Crash, { closeStdout = false, closeStderr = false } = {}) {
  const root = scratchDir('look-proof-crash-')
  evidence.push(root)
  const tmp = join(root, 'tmp')
  const dbDir = join(tmp, 'attached')
  mkdirSync(dbDir, { recursive: true })
  const trigger = join(root, 'now')
  const file = join(root, 'case.json')
  writeFileSync(file, JSON.stringify({
    name: 'crash',
    about: 'One working session and one ask, then the viewer never answers.',
    seed: [
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' },
      { op: 'flag', session: 'g1', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Clay'] },
    ],
    steps: [{ do: 'picture', name: 'home' }],
  }))
  const protocol = { domains: [...new Set(USED_METHODS.map((m) => m.split('.')[0]))].map((domain) => ({
    domain, commands: USED_METHODS.filter((m) => m.startsWith(`${domain}.`)).map((m) => ({ name: m.split('.')[1] })),
  })) }
  const devtools = await listen((_req, res) => res.end(JSON.stringify(protocol)))
  // the viewer is asked for its items once the asks are seeded; it never answers, so the command waits there
  const viewer = await listen(() => writeFileSync(trigger, 'now'))
  const argv = ['--import', PRELOAD, SCRIPT, 'run', '--out', join(root, 'out'), '--attach', String(devtools), '--viewer-port', String(viewer),
    '--db', join(dbDir, 'inbox.db'), '--case', file, '--theme', 'dark', '--size', '1440x900', '--view', 'this-mac', '--chrome', join(root, 'no-chrome')]
  const env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp, LOOK_PROOF_CRASH: kind, LOOK_PROOF_CRASH_AT: trigger }
  const child = spawn(process.execPath, argv, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  if (child.pid !== undefined) {
    const command = commandOf(process.execPath, argv)
    recordPid(tmp, { pid: child.pid, command, started: startedOf(child.pid, command), what: 'the proof command' })
  }
  let stdout = ''
  let stderr = ''
  if (closeStdout) child.stdout!.destroy()
  else child.stdout!.on('data', (chunk) => { stdout += chunk })
  if (closeStderr) child.stderr!.destroy()
  else child.stderr!.on('data', (chunk) => { stderr += chunk })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once('exit', (code, signal) => done({ code, signal })))
  const { code, signal } = await Promise.race([
    exited,
    new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`the command did not exit within ${SLOW / 2} ms\n${stderr}`)), SLOW / 2)),
  ])
  const runs = readdirSync(tmp).filter((name) => name.startsWith('look-proof-'))
  const recorded = runs.flatMap((name) => JSON.parse(readFileSync(join(tmp, name, 'pids.json'), 'utf8')) as Array<{ pid: number; command: string; started?: string; what: string }>)
  return { code, signal, stdout, stderr, recorded }
}

describe('the command dies with its MCP servers running', () => {
  it.each([
    ['throw', /look-proof: stopped by an uncaught error: Error: injected crash/],
    ['reject', /look-proof: stopped by an unhandled rejection: Error: injected rejection/],
  ] as const)('on an injected %s, it stops each recorded child, says so, and exits 1', async (kind, said) => {
    const result = await crash(kind)
    expect(result.stderr).toMatch(said)
    expect(result.stderr).toMatch(/run folder: .*look-proof-/)
    expect(result.code).toBe(1)
    expect(result.recorded.filter((r) => r.what.startsWith('MCP server'))).toHaveLength(1)
    for (const { pid, started } of result.recorded) {
      expect(typeof started).toBe('string')
      await waitUntil(() => gone(pid), `pid ${pid} to be gone`, 15_000)
    }
  }, SLOW)

  it('on a write to a stdout nobody reads, it stops each recorded child and exits 1, with one report', async () => {
    const result = await crash('stdout', { closeStdout: true })
    expect(result.stderr).toMatch(/look-proof: stopped by an error on stdout: write EPIPE\nrun folder: /)
    expect(result.stderr.match(/look-proof:/g)).toHaveLength(1)
    expect(result.code).toBe(1)
    expect(result.recorded.filter((r) => r.what.startsWith('MCP server'))).toHaveLength(1)
    for (const { pid } of result.recorded) await waitUntil(() => gone(pid), `pid ${pid} to be gone`, 15_000)
  }, SLOW)

  it('with stderr closed too, the handler does not fail a second time: it still stops each child and exits 1', async () => {
    const result = await crash('throw', { closeStderr: true })
    expect(result.code).toBe(1)
    expect(result.recorded.filter((r) => r.what.startsWith('MCP server'))).toHaveLength(1)
    for (const { pid } of result.recorded) await waitUntil(() => gone(pid), `pid ${pid} to be gone`, 15_000)
  }, SLOW)

  it('with stdout and stderr both closed, it still stops each child and exits 1', async () => {
    const result = await crash('stdout', { closeStdout: true, closeStderr: true })
    expect(result.code).toBe(1)
    for (const { pid } of result.recorded) await waitUntil(() => gone(pid), `pid ${pid} to be gone`, 15_000)
  }, SLOW)
})
