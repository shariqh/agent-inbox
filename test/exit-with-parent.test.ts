// #786: the desktop app spawns `node dist/viewer-server.js` with its owner token. When that app is
// killed or crashes, the viewer must not keep running (it ran for days from removed worktrees).
// These tests start the real src/viewer-server.ts as the app does, under a parent of their own, kill the
// parent with SIGKILL (which lets it run nothing) and check the viewer's pid with process.kill(pid, 0).
// Ports 4400-4499 only, state in a scratch folder.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { exitWithParent } from '../src/exit-with-parent.js'
import { scratchDir } from './scratch.js'

const REPO = new URL('..', import.meta.url).pathname
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const bound: number[] = []
const parents: ChildProcess[] = []
afterEach(() => {
  // only the ids this file recorded
  for (const pid of bound.splice(0)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  for (const parent of parents.splice(0)) parent.kill('SIGKILL')
})

async function port4400s(): Promise<number> {
  for (let port = 4400 + Math.floor(Math.random() * 100), tried = 0; tried < 100; port = 4400 + ((port - 4400 + 1) % 100), tried++) {
    const free = await new Promise<boolean>((resolve) => {
      const server = createServer()
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error('no free port in 4400-4499')
}

/** Starts the viewer under a parent process of the test's own, as the desktop app does; returns both pids and the port. */
async function startUnderParent(env: Record<string, string>): Promise<{ parent: ChildProcess; viewerPid: number; port: number }> {
  const dir = scratchDir('exit-with-parent-')
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const port = await port4400s()
  const script = join(dir, 'parent.cjs')
  writeFileSync(script, [
    "const { spawn } = require('node:child_process')",
    'const viewer = spawn(process.execPath, ["--import", "tsx", "src/viewer-server.ts"], { cwd: process.env.REPO, stdio: "ignore", env: JSON.parse(process.env.VIEWER_ENV) })',
    'console.log(viewer.pid)',
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const viewerEnv = { PATH: process.env['PATH'], HOME: home, CI: 'true', TZ: 'UTC', AGENT_INBOX_DB: join(dir, 'db', 'inbox.db'), AGENT_INBOX_MESH_DIR: join(dir, 'mesh'), AGENT_INBOX_PORT: String(port), ...env }
  const parent = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env['PATH'], REPO, VIEWER_ENV: JSON.stringify(viewerEnv) } })
  parents.push(parent)
  const viewerPid = await new Promise<number>((resolve, reject) => {
    parent.stdout!.once('data', (chunk: Buffer) => resolve(Number(String(chunk).trim())))
    parent.once('exit', () => reject(new Error('the parent ended before it started the viewer')))
  })
  bound.push(viewerPid)
  for (const deadline = Date.now() + 30_000; ;) {
    if (await fetch(`http://127.0.0.1:${port}/api/version`).then(() => true, () => false)) break
    if (Date.now() > deadline) throw new Error('the viewer never answered')
    await wait(100)
  }
  return { parent, viewerPid, port }
}

describe('a viewer the desktop app started goes away with the app (#786)', () => {
  it('exits within a few seconds of its parent being killed, when it holds the owner token', async () => {
    const { parent, viewerPid } = await startUnderParent({ AGENT_INBOX_OWNER_TOKEN: 'owner-token-for-the-test' })
    expect(alive(viewerPid)).toBe(true)
    parent.kill('SIGKILL')
    for (let i = 0; i < 60 && alive(viewerPid); i++) await wait(100)
    expect(alive(viewerPid)).toBe(false)
  }, 60_000)

  it('keeps running when it has no owner token (`npm run view` from a shell is not the app’s)', async () => {
    const { parent, viewerPid } = await startUnderParent({})
    parent.kill('SIGKILL')
    await wait(3_000)
    expect(alive(viewerPid)).toBe(true)
  }, 60_000)
})

describe('exitWithParent', () => {
  it('exits once the parent id changes, and not while it holds', async () => {
    let parent = 100
    let exits = 0
    const timer = exitWithParent({ current: () => parent, parent: 100, intervalMs: 10, exit: () => { exits++ } })
    await wait(60)
    expect(exits).toBe(0)
    parent = 1
    await wait(60)
    clearInterval(timer)
    expect(exits).toBeGreaterThan(0)
  })
})
