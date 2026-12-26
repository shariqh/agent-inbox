// test/look-proof-seed.test.ts: the proof tool's seeder (scripts/look-proof/seed.mjs) fills a scratch store
// through real MCP servers it starts and records. Every path lies in a scratch folder, the forbidden roots
// come from a fake home inside it, and no viewer runs here.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FIXED_ENV, UnsafeRunError, checkRun, childEnv, forbiddenRoots, macPaths, startedOf } from '../scripts/look-proof/env.mjs'
import { createSeeder, type Seeder } from '../scripts/look-proof/seed.mjs'
import { getBoard, getBoardByTitle, listItems, openDb } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const REPO = new URL('..', import.meta.url).pathname
const SLOW = 60_000

const COMBO = 'seed-this-mac-dark-1440x900'

const seeders: Seeder[] = []
afterEach(async () => {
  for (const seeder of seeders.splice(0)) await seeder.close().catch(() => {})
  removeScratchDirs()
  vi.unstubAllEnvs()
})

/** The environment a running process of ours was started with: `ps -E` on macOS, /proc on Linux. */
function environmentOf(pid: number): Record<string, string> {
  const pairs = process.platform === 'linux'
    ? readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean)
    // the command line, then each variable as NAME=value; the fixed values hold no spaces
    : execFileSync('/bin/ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(' ').filter((w) => /^[A-Z_][A-Z0-9_]*=/.test(w))
  return Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]))
}

/** A run folder in scratch, laid out as makeRun() lays one out, with the laptop's environment and guard. */
function setup(over: Record<string, string> = {}) {
  const root = realpathSync(scratchDir('look-proof-seed-'))
  mkdirSync(join(root, 'fakehome', '.agent-inbox'), { recursive: true })
  const runRoot = join(root, 'run')
  mkdirSync(join(runRoot, 'tmp'), { recursive: true })
  const forbidden = forbiddenRoots([join(root, 'fakehome')])
  const env = { ...childEnv({ runRoot, combo: COMBO, mac: 'laptop', port: 4401, ownerToken: 'seed-test' }), ...over }
  const guard = () => checkRun(env, { runRoot, forbidden })
  return { root, runRoot, env, guard }
}

function seederFor(s: ReturnType<typeof setup>, guard: () => string[] = s.guard): Seeder {
  const seeder = createSeeder({ repo: REPO, runRoot: s.runRoot, env: s.env, guard })
  seeders.push(seeder)
  return seeder
}

const running = (pid: number): boolean => {
  try {
    execFileSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe('createSeeder', () => {
  it('seeds a claim, two asks (one with its own next step) and a blocked row', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'flag', session: 'a', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Clay'], next_step: 'Pick the soil for the beds.' })
    await seeder.apply({ op: 'flag', session: 'a', ref: 'water', title: 'Water at dawn?', options: ['Yes', 'No', 'Later'] })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Pick the seeds', options: ['Tomatoes', 'Beans'] })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const items = listItems(db)
      const soil = items.find((i) => i.title === 'Which soil?')
      const water = items.find((i) => i.title === 'Water at dawn?')
      for (const item of [soil, water]) {
        expect(item).toMatchObject({ project: 'garden', agent: 'claude-code', kind: 'question' })
      }
      // a flag's own next step, which the page shows as the row's headline, or the default
      expect(soil?.next_step).toBe('Pick the soil for the beds.')
      expect(water?.next_step).toBe('Choose one option.')
      expect(seeder.refs.soil).toBe(soil!.id)
      expect(seeder.refs.water).toBe(water!.id)
      const board = getBoard(db, 'garden', 'Spring plan')
      expect(board?.rows.filter((r) => r.status === 'blocked').map((r) => r.label)).toEqual(['Pick the seeds'])
    } finally {
      db.close()
    }
    expect(seeder.pids).toHaveLength(1)
    const recorded = JSON.parse(readFileSync(join(s.runRoot, 'pids.json'), 'utf8')) as Array<{ pid: number; command: string }>
    expect(recorded).toEqual([expect.objectContaining({ pid: seeder.pids[0], command: expect.stringContaining('mcp-server.ts --project garden') })])
    // the whole recorded command is what ps shows for the running server, so close() can recognise it
    const shown = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(seeder.pids[0])], { encoding: 'utf8' }).trimEnd()
    expect(shown).toBe(recorded[0]!.command)
    expect(shown.startsWith(`${process.execPath} --import `)).toBe(true)
    // and the record keeps the start time ps shows for it, which tells it from another run's server with the same command
    expect(recorded[0]).toMatchObject({ started: startedOf(seeder.pids[0]!, recorded[0]!.command) })
    expect(typeof (recorded[0] as { started?: unknown }).started).toBe('string')
    expect(existsSync(join(macPaths(s.runRoot, COMBO, 'laptop').work, 'garden'))).toBe(true)
  }, SLOW)

  it('seeds a row of every status on one plan, with waits_on, and archives another plan', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    const row = (label: string, extra: Record<string, unknown>) =>
      seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label, ...extra } as Parameters<Seeder['apply']>[0])
    await row('Clear the beds', { status: 'done' })
    await row('Turn the soil', { status: 'partial', waits_on: ['Clear the beds'] })
    await row('Order seeds', { status: 'blocked', options: ['Order now', 'Wait'] })
    await row('Mend the fence', { status: 'missing' })
    await row('Plant the beans', { status: 'tracked', waits_on: ['Turn the soil', 'Order seeds'] })
    await row('Paint the shed', { status: 'na' })
    await row('Approve the budget', { status: 'blocked', action_owner: 'approval', options: ['Approve', 'Decline'] })
    await seeder.apply({ op: 'row', session: 'a', board: 'Autumn plan', label: 'Rake the leaves', status: 'done' })
    await seeder.apply({ op: 'archive', session: 'a', board: 'Autumn plan' })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const spring = getBoardByTitle(db, 'garden', 'Spring plan')!
      expect(spring.rows.map((r) => [r.label, r.status])).toEqual([
        ['Clear the beds', 'done'],
        ['Turn the soil', 'partial'],
        ['Order seeds', 'blocked'],
        ['Mend the fence', 'missing'],
        ['Plant the beans', 'tracked'],
        ['Paint the shed', 'na'],
        ['Approve the budget', 'blocked'],
      ])
      const byLabel = (label: string) => spring.rows.find((r) => r.label === label)!
      expect(byLabel('Turn the soil').waits_on).toEqual(['Clear the beds'])
      expect(byLabel('Approve the budget').action_owner).toBe('approval')
      expect(byLabel('Order seeds').action_owner).toBe('decision')
      expect(byLabel('Clear the beds').options ?? []).toEqual([])
      expect(getBoardByTitle(db, 'garden', 'Autumn plan')?.status).toBe('archived')
    } finally {
      db.close()
    }
    expect(seeder.pids).toHaveLength(1)
  }, SLOW)

  it('archive throws when the store refuses it', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Clear the beds', status: 'done' })
    await seeder.apply({ op: 'archive', session: 'a', board: 'Spring plan' })
    await expect(seeder.apply({ op: 'archive', session: 'a', board: 'Spring plan' })).rejects.toThrow('archive of Spring plan was refused')
  }, SLOW)

  it('ages a claim by 20 minutes', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'age', session: 'a', minutes: 20 })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const row = db.prepare(`SELECT started_at, last_call_at, updated_at FROM activity WHERE doing = ? AND ended_at IS NULL`)
        .get('Planting the beds') as { started_at: string; last_call_at: string; updated_at: string }
      const span = db.prepare(`SELECT started_at FROM activity_spans WHERE doing = ? AND ended_at IS NULL`)
        .get('Planting the beds') as { started_at: string }
      const now = Date.now()
      const twenty = now - 20 * 60_000
      expect(Math.abs(Date.parse(row.started_at) - twenty)).toBeLessThan(5_000)
      expect(Math.abs(Date.parse(row.last_call_at) - twenty)).toBeLessThan(5_000)
      expect(Math.abs(Date.parse(span.started_at) - twenty)).toBeLessThan(5_000)
      expect(Math.abs(Date.parse(row.updated_at) - now)).toBeLessThan(5_000)
    } finally {
      db.close()
    }
  }, SLOW)

  it('refuses age when the database is outside the run folder', async () => {
    const root = realpathSync(scratchDir('look-proof-seed-outside-'))
    const s = setup({ AGENT_INBOX_DB: join(root, 'inbox.db') })
    const seeder = seederFor(s)
    await expect(seeder.apply({ op: 'age', session: 'a', minutes: 20 })).rejects.toThrow(UnsafeRunError)
    expect(existsSync(join(root, 'inbox.db'))).toBe(false)
  }, SLOW)

  it('refuses to start a session when the guard reports a problem', async () => {
    const s = setup()
    const seeder = seederFor(s, () => ['x'])
    await expect(seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })).rejects.toThrow(UnsafeRunError)
    expect(seeder.pids).toEqual([])
    expect(existsSync(join(s.runRoot, 'pids.json'))).toBe(false)
  }, SLOW)

  it('a refused tool call throws its text', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await expect(seeder.apply({ op: 'flag', session: 'a', ref: 'soil', title: 'Which soil?', options: ['Loam'] }))
      .rejects.toThrow(/^flag for session a was refused: .*requires 2-4 options/)
    expect(seeder.refs.soil).toBeUndefined()
  }, SLOW)

  it('starts the server with the fixed values, not the parent\'s, where the MCP SDK would copy them', async () => {
    vi.stubEnv('LOGNAME', 'parent-logname')
    vi.stubEnv('SHELL', '/bin/parent-shell')
    vi.stubEnv('TERM', 'parent-term')
    vi.stubEnv('USER', 'parent-user')
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    const handed = environmentOf(seeder.pids[0]!)
    expect(handed).toMatchObject(FIXED_ENV)
    expect(Object.keys(handed).sort()).toEqual(Object.keys(s.env).sort())
  }, SLOW)

  it('close leaves no recorded pid running', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'status', session: 'b', project: 'kitchen', doing: 'Baking bread', agent: 'copilot' })
    expect(seeder.pids).toHaveLength(2)
    const pids = [...seeder.pids]
    for (const pid of pids) expect(running(pid)).toBe(true)
    await seeder.close()
    for (const pid of pids) await waitUntil(() => !running(pid), `pid ${pid} to end`)
  }, SLOW)
})
