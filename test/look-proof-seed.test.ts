// test/look-proof-seed.test.ts: the proof tool's seeder (scripts/look-proof/seed.mjs) fills a scratch store
// through real MCP servers it starts and records. Every path lies in a scratch folder, the forbidden roots
// come from a fake home inside it, and no viewer runs here.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FIXED_ENV, UnsafeRunError, checkRun, childEnv, forbiddenRoots, macPaths, pickPort, portIsFree, startedOf } from '../scripts/look-proof/env.mjs'
import { createSeeder, type Seeder } from '../scripts/look-proof/seed.mjs'
import { checkPicture } from '../src/project-icons.js'
import { getBoard, getBoardByTitle, listItems, openDb, replyItem, sendSessionMessage } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const REPO = new URL('..', import.meta.url).pathname
const SLOW = 60_000

const COMBO = 'seed-this-mac-dark-1440x900'

const seeders: Seeder[] = []
const viewers: Server[] = []
afterEach(async () => {
  for (const seeder of seeders.splice(0)) await seeder.close().catch(() => {})
  for (const viewer of viewers.splice(0)) {
    viewer.closeAllConnections()
    await new Promise<void>((done) => viewer.close(() => done()))
  }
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

function seederFor(s: ReturnType<typeof setup>, guard: () => string[] = s.guard, viewerPort?: number): Seeder {
  const seeder = createSeeder({ repo: REPO, runRoot: s.runRoot, env: s.env, guard, viewerPort })
  seeders.push(seeder)
  return seeder
}

type Seen = { method: string; url: string; origin: string | undefined; type: string | undefined; body: string }

/** A stand-in for the viewer on 127.0.0.1, closed after each test through its own handle; `answer` gives each reply. */
async function standIn(answer: (seen: Seen) => unknown): Promise<{ port: number; seen: Seen[] }> {
  const port = await pickPort(portIsFree, new Set())
  const seen: Seen[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => {
      const one = { method: req.method ?? '', url: req.url ?? '', origin: req.headers.origin, type: req.headers['content-type'], body }
      seen.push(one)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(answer(one)))
    })
  })
  viewers.push(server)
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', () => done()))
  return { port, seen }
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
    await seeder.apply({ op: 'flag', session: 'a', ref: 'soil', title: 'Which soil?', options: [{ label: 'Loam', detail: 'Drains well.' }, 'Clay'], next_step: 'Pick the soil for the beds.' })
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
      // an answer seeded with its detail keeps it, and the first is still the recommended one
      expect(soil?.options).toEqual([{ label: 'Loam', detail: 'Drains well.', recommended: true }, { label: 'Clay' }])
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

  it('seeds a blocked task row with no options', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Water the beds', action_owner: 'task' } as Parameters<Seeder['apply']>[0])
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const [row] = getBoardByTitle(db, 'garden', 'Spring plan')!.rows
      expect(row).toMatchObject({ label: 'Water the beds', status: 'blocked', action_owner: 'task', next_step: 'Water the garden.', impact: 'The plan waits for this step.' })
      expect(row!.options ?? []).toEqual([])
    } finally {
      db.close()
    }
  }, SLOW)

  it('archive throws when the store refuses it', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Clear the beds', status: 'done' })
    await seeder.apply({ op: 'archive', session: 'a', board: 'Spring plan' })
    await expect(seeder.apply({ op: 'archive', session: 'a', board: 'Spring plan' })).rejects.toThrow('archive of Spring plan was refused')
  }, SLOW)

  it('seeds a done note, a note and a handoff', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'done', title: 'Beds dug' })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'note', title: 'Frost tonight' })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'done', title: 'Gate hung', next_step: 'Check the new gate.' })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      // listItems is newest first, so each item is found by its title
      const items = listItems(db)
      const byTitle = (title: string) => items.find((i) => i.title === title)!
      expect(['Beds dug', 'Frost tonight', 'Gate hung'].map((t) => byTitle(t).kind)).toEqual(['done', 'note', 'done'])
      for (const item of [byTitle('Beds dug'), byTitle('Frost tonight')]) {
        expect(item.next_step).toBe('No action')
        expect(item.options ?? []).toEqual([])
        expect(item.handoff).toBeNull()
      }
      expect(byTitle('Gate hung').next_step).toBe('Check the new gate.')
      expect(byTitle('Gate hung').handoff).toBe(1)
    } finally {
      db.close()
    }
  }, SLOW)

  it('seeds a done flag that landed with an outcome, resolved by its agent', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'done', ref: 'beds', title: 'Beds dug', outcome: 'All four beds are dug and edged.' })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'done', title: 'Path laid' })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const items = listItems(db)
      const beds = items.find((i) => i.title === 'Beds dug')!
      expect(beds).toMatchObject({ kind: 'done', status: 'resolved', outcome: 'All four beds are dug and edged.' })
      expect(beds.resolved_at).not.toBeNull()
      expect(beds.outcome_at).not.toBeNull()
      expect(seeder.refs.beds).toBe(beds.id)
      // a done flag without an outcome stays open, with no outcome
      expect(items.find((i) => i.title === 'Path laid')).toMatchObject({ status: 'open', outcome: '', resolved_at: null })
    } finally {
      db.close()
    }
  }, SLOW)

  it('a refused resolve of a done flag throws its reason', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    // the item picks up a response as it lands, so a resolve without its revision is refused
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      db.exec(`CREATE TRIGGER test_beds_have_a_response AFTER INSERT ON items WHEN NEW.title = 'Beds dug'
        BEGIN UPDATE items SET response_revision = 1 WHERE id = NEW.id; END`)
    } finally {
      db.close()
    }
    await expect(seeder.apply({ op: 'flag', session: 'a', kind: 'done', title: 'Beds dug', outcome: 'All four beds are dug and edged.' }))
      .rejects.toThrow('resolve of Beds dug was refused: response_revision_required')

    const after = openDb(s.env.AGENT_INBOX_DB!)
    try {
      expect(listItems(after).find((i) => i.title === 'Beds dug')).toMatchObject({ status: 'open', outcome: '' })
    } finally {
      after.close()
    }
  }, SLOW)

  it('starts an OpenCode session that the store names opencode', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'o', project: 'kitchen', doing: 'Baking bread', agent: 'opencode' })
    await seeder.apply({ op: 'flag', session: 'o', ref: 'oven', title: 'Which oven?', options: ['Top', 'Bottom'] })

    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      expect(listItems(db).find((i) => i.title === 'Which oven?')?.agent).toBe('opencode')
    } finally {
      db.close()
    }
  }, SLOW)

  it('closes a project through the viewer\'s route with the viewer\'s own origin', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: true }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await seeder.apply({ op: 'close', project: 'cellar' })
    expect(viewer.seen).toHaveLength(1)
    expect(viewer.seen[0]).toMatchObject({ method: 'POST', url: '/api/projects/close', origin: `http://127.0.0.1:${viewer.port}`, type: 'application/json' })
    expect(JSON.parse(viewer.seen[0]!.body)).toEqual({ project: 'cellar' })
  }, SLOW)

  it('close throws the viewer\'s refusal', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: false, reason: 'reserved_project' }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await expect(seeder.apply({ op: 'close', project: 'cellar' })).rejects.toThrow('close of cellar was refused: reserved_project')
  }, SLOW)

  it('close refuses without a viewer port', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await expect(seeder.apply({ op: 'close', project: 'cellar' })).rejects.toThrow(UnsafeRunError)
  }, SLOW)

  it('turns the mesh on in the run folder and waits for the viewer to read it', async () => {
    const s = setup()
    const file = join(macPaths(s.runRoot, COMBO, 'laptop').mesh, 'mesh.json')
    const viewer = await standIn((seen) => (seen.url === '/api/version' && existsSync(file) ? { current: 'x', mesh: { agents: 1 } } : { current: 'x' }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await seeder.apply({ op: 'mesh' })
    expect(readFileSync(file, 'utf8')).toBe('{"schema":1,"agents":{"unslop":{}}}\n')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(viewer.seen.every((one) => one.method === 'GET' && one.url === '/api/version')).toBe(true)
  }, SLOW)

  it('mesh fails when the viewer never reads it', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ current: 'x' }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await expect(seeder.apply({ op: 'mesh' })).rejects.toThrow('the viewer did not read mesh.json within 10 s')
  }, 20_000)

  it('mesh refuses when the guard reports a problem', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ current: 'x', mesh: { agents: 1 } }))
    const seeder = seederFor(s, () => ['outside'], viewer.port)
    await expect(seeder.apply({ op: 'mesh' })).rejects.toThrow(UnsafeRunError)
    expect(existsSync(join(macPaths(s.runRoot, COMBO, 'laptop').mesh, 'mesh.json'))).toBe(false)
  }, SLOW)

  it('mesh refuses a mesh folder outside the run folder, even when the guard does not look at it', async () => {
    const outside = join(realpathSync(scratchDir('look-proof-seed-mesh-')), 'mesh')
    const s = setup({ AGENT_INBOX_MESH_DIR: outside })
    const viewer = await standIn(() => ({ current: 'x', mesh: { agents: 1 } }))
    // attach mode's guard checks the database and the ports, not the mesh folder
    const seeder = seederFor(s, () => [], viewer.port)
    await expect(seeder.apply({ op: 'mesh' })).rejects.toThrow(UnsafeRunError)
    expect(existsSync(outside)).toBe(false)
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

  it('seeds a claim with a detail and helpers, then ends it with done (release 5, P1)', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Weeding the beds', detail: 'Two beds left.', children: [{ name: 'helper', doing: 'Raking', state: 'working' }] })
    let db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const row = db.prepare(`SELECT doing, detail, children FROM activity WHERE project = 'garden'`).get() as Record<string, unknown>
      expect(row).toMatchObject({ doing: 'Weeding the beds', detail: 'Two beds left.' })
      expect(JSON.parse(String(row.children))).toEqual([{ name: 'helper', doing: 'Raking', state: 'working' }])
    } finally { db.close() }
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', done: true })
    db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      expect(db.prepare(`SELECT doing, idle FROM activity WHERE project = 'garden'`).get()).toEqual({ doing: 'open', idle: 1 })
    } finally { db.close() }
    // a later age finds the ended claim by its doing, which reads 'open' now
    await expect(seeder.apply({ op: 'age', session: 'a', minutes: 5 })).resolves.toBeUndefined()
  }, SLOW)

  it('ages a claim silently: its span reads as quiet since then too (release 5, P1)', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Weeding the beds' })
    await seeder.apply({ op: 'age', session: 'a', minutes: 20, silent: true })
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const call = db.prepare(`SELECT last_call_at FROM activity WHERE project = 'garden'`).pluck().get() as string
      const active = db.prepare(`SELECT last_active_at FROM activity_spans WHERE project = 'garden' AND ended_at IS NULL`).pluck().get() as string
      expect(Math.round((Date.now() - Date.parse(call)) / 60_000)).toBe(20)
      expect(active).toBe(call)
    } finally { db.close() }
  }, SLOW)
  it('writes a closed span in the past by SQL, with no status before it (release 5, P1)', async () => {
    const s = setup()
    // the store a viewer would have made first: past opens it and never makes one
    openDb(s.env.AGENT_INBOX_DB!).close()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'past', session: 'attic-old', project: 'attic', agent: 'copilot', doing: 'Boxing the books', ago: 2880, minutes: 90 })
    await seeder.apply({ op: 'past', session: 'cellar-old', project: 'cellar', doing: 'Stacking the jars', ago: 30, minutes: 5 })
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const rows = db.prepare(`SELECT session, project, stream, agent, doing, started_at, last_active_at, ended_at FROM activity_spans ORDER BY id`).all() as Array<Record<string, string>>
      expect(rows.map(({ session, project, stream, agent, doing }) => ({ session, project, stream, agent, doing }))).toEqual([
        { session: 'attic-old', project: 'attic', stream: '', agent: 'copilot', doing: 'Boxing the books' },
        { session: 'cellar-old', project: 'cellar', stream: '', agent: 'claude-code', doing: 'Stacking the jars' },
      ])
      const now = Date.now()
      const [attic, cellar] = rows as [Record<string, string>, Record<string, string>]
      expect(Math.abs(Date.parse(attic.ended_at!) - (now - 2880 * 60_000))).toBeLessThan(5_000)
      expect(Date.parse(attic.ended_at!) - Date.parse(attic.started_at!)).toBe(90 * 60_000)
      expect(attic.last_active_at).toBe(attic.ended_at)
      expect(Math.abs(Date.parse(cellar.ended_at!) - (now - 30 * 60_000))).toBeLessThan(5_000)
      expect(Date.parse(cellar.ended_at!) - Date.parse(cellar.started_at!)).toBe(5 * 60_000)
      // ISO strings, as the store writes them
      expect(attic.started_at).toBe(new Date(Date.parse(attic.started_at!)).toISOString())
    } finally {
      db.close()
    }
    expect(seeder.pids).toEqual([])
  }, SLOW)

  it('refuses past when the database is outside the run folder', async () => {
    const root = realpathSync(scratchDir('look-proof-seed-outside-'))
    const s = setup({ AGENT_INBOX_DB: join(root, 'inbox.db') })
    const seeder = seederFor(s)
    await expect(seeder.apply({ op: 'past', session: 'attic-old', project: 'attic', doing: 'Boxing the books', ago: 60, minutes: 10 })).rejects.toThrow(UnsafeRunError)
    expect(existsSync(join(root, 'inbox.db'))).toBe(false)
  }, SLOW)

  it('sends a message to the seeded session through the viewer\'s route, with the viewer\'s origin (release 5, P1)', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: true }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await seeder.apply({ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' })
    await seeder.apply({ op: 'message', session: 'g1', text: 'Check the hose' })
    const db = openDb(s.env.AGENT_INBOX_DB!)
    let server: string
    try {
      server = db.prepare(`SELECT session FROM activity WHERE project = 'garden' AND ended_at IS NULL`).pluck().get() as string
    } finally {
      db.close()
    }
    expect(viewer.seen).toHaveLength(1)
    expect(viewer.seen[0]).toMatchObject({ method: 'POST', url: `/api/sessions/${encodeURIComponent(server)}/messages`, origin: `http://127.0.0.1:${viewer.port}`, type: 'application/json' })
    const body = JSON.parse(viewer.seen[0]!.body) as { id: string; text: string }
    expect(Object.keys(body).sort()).toEqual(['id', 'text'])
    expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(body.text).toBe('Check the hose')
  }, SLOW)

  it('a message the viewer refuses throws its reason', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: false, reason: 'session_cannot_receive' }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await seeder.apply({ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' })
    await expect(seeder.apply({ op: 'message', session: 'g1', text: 'Check the hose' })).rejects.toThrow('message to g1 was refused: session_cannot_receive')
  }, SLOW)

  it('message refuses without a viewer port, and before a status', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await expect(seeder.apply({ op: 'message', session: 'g1', text: 'Check the hose' })).rejects.toThrow('session g1 has no status yet')
    await seeder.apply({ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' })
    await expect(seeder.apply({ op: 'message', session: 'g1', text: 'Check the hose' })).rejects.toThrow(UnsafeRunError)
  }, SLOW)
  // C106 (PP-3): the second op that writes what no real call can. It moves what the case made at run time back, so a
  // rail, an answered ask's line and a mark sit where an older ask, answer, hand-over or message would
  it('moves an open ask, an answered ask and its answer, a done note, a message and a plan row\'s ask back by SQL (C106)', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'flag', session: 'a', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Clay'] })
    await seeder.apply({ op: 'flag', session: 'a', ref: 'water', title: 'Water at dawn?', options: ['Yes', 'No'] })
    await seeder.apply({ op: 'flag', session: 'a', kind: 'done', ref: 'beds', title: 'Beds planted' })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Pick the seeds', options: ['Tomatoes', 'Beans'] })
    let db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      // what the viewer's own routes would write: the answer and the message (no viewer runs here)
      replyItem(db, seeder.refs.water!, 'Yes')
      const server = db.prepare(`SELECT session FROM activity WHERE project = 'garden' AND ended_at IS NULL`).pluck().get() as string
      expect(sendSessionMessage(db, { id: '0b6c3c1e-8f0a-4d2b-9a51-3f1c2d4e5a6b', session: server, text: 'Check the hose' })).toMatchObject({ ok: true })
    } finally { db.close() }

    await seeder.apply({ op: 'back', ref: 'soil', minutes: 9 })
    await seeder.apply({ op: 'back', ref: 'water', minutes: 7, answered: 4 })
    await seeder.apply({ op: 'back', ref: 'beds', minutes: 3 })
    await seeder.apply({ op: 'back', session: 'a', message: 'Check the hose', minutes: 6 })
    await seeder.apply({ op: 'back', session: 'a', board: 'Spring plan', label: 'Pick the seeds', minutes: 16 })

    db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const ago = (iso: string | null | undefined) => Math.round((Date.now() - Date.parse(String(iso))) / 60_000)
      const item = (ref: string) => db.prepare(`SELECT created_at, replied_at, reply FROM items WHERE id = ?`).get(seeder.refs[ref]) as Record<string, string | null>
      expect(ago(item('soil').created_at)).toBe(9)
      expect(item('soil').replied_at).toBeNull()
      expect(ago(item('water').created_at)).toBe(7)
      expect(ago(item('water').replied_at)).toBe(4)
      expect(item('water').reply).toBe('Yes')
      expect(ago(item('beds').created_at)).toBe(3)
      const message = db.prepare(`SELECT created_at, status, delivered_at FROM session_messages WHERE text = 'Check the hose'`).get() as Record<string, string | null>
      expect(ago(message.created_at)).toBe(6)
      expect(message).toMatchObject({ status: 'open', delivered_at: null })
      const row = getBoard(db, 'garden', 'Spring plan')!.rows.find((r) => r.label === 'Pick the seeds')!
      expect(ago(row.action_started_at)).toBe(16)
      // the row is not made after its own ask
      expect(Date.parse(String(row.created_at))).toBeLessThanOrEqual(Date.parse(String(row.action_started_at)))
      // ISO strings, as the store writes them
      expect(item('soil').created_at).toBe(new Date(Date.parse(String(item('soil').created_at))).toISOString())
    } finally {
      db.close()
    }
  }, SLOW)

  it('back refuses a target that does not exist and a time out of range, with a clear error (C106)', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'a', project: 'garden', doing: 'Planting the beds' })
    await seeder.apply({ op: 'flag', session: 'a', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Clay'] })
    await seeder.apply({ op: 'row', session: 'a', board: 'Spring plan', label: 'Water the rows', status: 'done' })
    const refused = (op: Record<string, unknown>) => seeder.apply({ op: 'back', ...op } as never)
    await expect(refused({ ref: 'soil', minutes: 0 })).rejects.toThrow('back minutes must be 1 to 29, not 0')
    await expect(refused({ ref: 'soil', minutes: 30 })).rejects.toThrow('back minutes must be 1 to 29, not 30')
    await expect(refused({ ref: 'soil', minutes: 2.5 })).rejects.toThrow('back minutes must be 1 to 29, not 2.5')
    await expect(refused({ ref: 'soil', minutes: 5, answered: 5 })).rejects.toThrow('back answered must be 1 to 4 (after the ask), not 5')
    await expect(refused({ ref: 'soil', minutes: 5, answered: 2 })).rejects.toThrow('back soil: the ask has no answer to move')
    await expect(refused({ ref: 'loam', minutes: 5 })).rejects.toThrow('back loam: no flag was seeded as loam')
    await expect(refused({ minutes: 5 })).rejects.toThrow('back moves one thing: give ref, message or label')
    await expect(refused({ ref: 'soil', session: 'a', message: 'Hi', minutes: 5 })).rejects.toThrow('back moves one thing: give ref, message or label')
    await expect(refused({ session: 'a', message: 'Check the hose', minutes: 5 })).rejects.toThrow('back a: no message "Check the hose" to session a')
    await expect(refused({ session: 'a', message: 'Check the hose', minutes: 5, answered: 2 })).rejects.toThrow('back answered is only for an ask')
    await expect(refused({ session: 'b', message: 'Check the hose', minutes: 5 })).rejects.toThrow('session b has no status yet')
    await expect(refused({ session: 'a', board: 'Spring plan', label: 'Pick the seeds', minutes: 5 })).rejects.toThrow('back a: no row "Pick the seeds" on Spring plan in garden')
    await expect(refused({ session: 'a', board: 'Spring plan', label: 'Water the rows', minutes: 5 })).rejects.toThrow('back a: the row "Water the rows" is done, not blocked, so it asks nothing')
    // nothing moved
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const created = db.prepare(`SELECT created_at FROM items WHERE id = ?`).pluck().get(seeder.refs.soil) as string
      expect(Date.now() - Date.parse(created)).toBeLessThan(30_000)
    } finally { db.close() }
  }, SLOW)

  it('refuses back when the database is outside the run folder', async () => {
    const root = realpathSync(scratchDir('look-proof-seed-outside-'))
    const s = setup({ AGENT_INBOX_DB: join(root, 'inbox.db') })
    const seeder = seederFor(s)
    await expect(seeder.apply({ op: 'back', ref: 'soil', minutes: 5 } as never)).rejects.toThrow(UnsafeRunError)
    expect(existsSync(join(root, 'inbox.db'))).toBe(false)
  }, SLOW)
  // release 7: the pictures a project's folder holds and the one the owner picks
  it('a git session\'s flagged item records its work folder, by its real path, as the git top folder', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding', git: true })
    await seeder.apply({ op: 'flag', session: 'g1', kind: 'note', title: 'Frost tonight' })
    await seeder.apply({ op: 'status', session: 'o1', project: 'orchard', doing: 'Pruning' })
    await seeder.apply({ op: 'flag', session: 'o1', kind: 'note', title: 'Pears ripe' })
    const work = macPaths(s.runRoot, COMBO, 'laptop').work
    expect(existsSync(join(work, 'garden', '.git'))).toBe(true)
    const db = openDb(s.env.AGENT_INBOX_DB!)
    try {
      const roots = Object.fromEntries((db.prepare(`SELECT project, repo_root FROM items`).all() as Array<{ project: string; repo_root: string | null }>).map((r) => [r.project, r.repo_root]))
      expect(roots).toEqual({ garden: realpathSync(join(work, 'garden')), orchard: null })
    } finally {
      db.close()
    }
  }, SLOW)

  it('writes a picture of each kind into a session\'s work folder, a PNG padded to the size asked', async () => {
    const s = setup()
    const seeder = seederFor(s)
    await seeder.apply({ op: 'status', session: 'p1', project: 'pantry', doing: 'Filling jars' })
    await seeder.apply({ op: 'file', session: 'p1', path: 'public/favicon.svg', picture: 'svg' })
    await seeder.apply({ op: 'file', session: 'p1', path: 'icon.png', picture: 'png' })
    await seeder.apply({ op: 'file', session: 'p1', path: 'big/icon.png', picture: 'png', bytes: 102400 })
    await seeder.apply({ op: 'file', session: 'p1', path: 'favicon.ico', picture: 'ico' })
    const folder = join(macPaths(s.runRoot, COMBO, 'laptop').work, 'pantry')
    const read = (path: string) => readFileSync(join(folder, path))
    expect(checkPicture(read('public/favicon.svg'))).toBe('image/svg+xml')
    expect(checkPicture(read('icon.png'))).toBe('image/png')
    expect(checkPicture(read('favicon.ico'))).toBe('image/x-icon')
    // the padded one is a PNG over the 64 KiB a found picture may be, so the search reads it as too large
    const big = read('big/icon.png')
    expect(big.length).toBeGreaterThanOrEqual(102400)
    expect(big.subarray(0, 8)).toEqual(read('icon.png').subarray(0, 8))
    expect(checkPicture(big)).toBeNull()
    await expect(seeder.apply({ op: 'file', session: 'p1', path: 'icon.png', picture: 'png' })).rejects.toThrow('file icon.png: pantry already holds it')
  }, SLOW)

  it('refuses a file when the guard reports a problem, before writing', async () => {
    const s = setup()
    let problems: string[] = []
    const seeder = seederFor(s, () => problems)
    await seeder.apply({ op: 'status', session: 'p1', project: 'pantry', doing: 'Filling jars' })
    problems = ['outside']
    await expect(seeder.apply({ op: 'file', session: 'p1', path: 'icon.svg', picture: 'svg' })).rejects.toThrow(UnsafeRunError)
    expect(existsSync(join(macPaths(s.runRoot, COMBO, 'laptop').work, 'pantry', 'icon.svg'))).toBe(false)
  }, SLOW)

  it('picks a project\'s picture through the viewer\'s route with the viewer\'s own origin: a PNG the route takes', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: true }))
    const seeder = seederFor(s, s.guard, viewer.port)
    await seeder.apply({ op: 'pick', project: 'kitchen' })
    expect(viewer.seen).toHaveLength(1)
    expect(viewer.seen[0]).toMatchObject({ method: 'POST', url: '/api/projects/icon', origin: `http://127.0.0.1:${viewer.port}`, type: 'application/json' })
    const body = JSON.parse(viewer.seen[0]!.body) as { project: string; png: string }
    expect(Object.keys(body).sort()).toEqual(['png', 'project'])
    expect(body.project).toBe('kitchen')
    const png = Buffer.from(body.png, 'base64')
    expect(checkPicture(png)).toBe('image/png')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([64, 64])
  }, SLOW)

  it('pick throws the viewer\'s refusal, and refuses without a viewer port', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ ok: false, error: 'a project and a PNG of 32 to 256 px, at most 64 KiB' }))
    await expect(seederFor(s, s.guard, viewer.port).apply({ op: 'pick', project: 'kitchen' }))
      .rejects.toThrow('pick for kitchen was refused: a project and a PNG of 32 to 256 px, at most 64 KiB')
    await expect(seederFor(s).apply({ op: 'pick', project: 'kitchen' })).rejects.toThrow(UnsafeRunError)
  }, SLOW)

  it('reads the pictures list from the viewer, as the owner\'s page does each poll, so a folder first recorded is searched', async () => {
    const s = setup()
    const viewer = await standIn(() => ({ garden: 'abc123abc123' }))
    await seederFor(s, s.guard, viewer.port).apply({ op: 'icons' })
    expect(viewer.seen).toEqual([expect.objectContaining({ method: 'GET', url: '/api/projects/icons' })])
    await expect(seederFor(s).apply({ op: 'icons' })).rejects.toThrow(UnsafeRunError)
  }, SLOW)
})
