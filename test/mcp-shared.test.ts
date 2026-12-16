// Shared project, task 3.2 (docs/superpowers/specs/2026-12-10-shared-project-design.md, "The friend's agents
// reach the project"): on the friend's Mac, a joined project's question and plan tools run on the hub. The
// stdio server sends each call over the app's Unix socket (electron/shared-socket.cjs) and writes nothing
// of the call locally; it keeps only the wake mirror (`shared_asks`) of the asks the hub says the call made.
// The app is faked here by a real Unix socket server in a short /tmp root (macOS keeps a socket path under
// 104 bytes), beside a real scratch database. Fixtures: the hub "studio", the project "garden".
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import type { Server } from 'node:net'
import { join } from 'node:path'
import type { EventEmitter } from 'node:events'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer } from '../src/mcp.js'
import { callShared } from '../src/shared-client.js'
import { joinProject } from '../src/shared-local.js'
import { claimHookWatch, getBoard, insertItem, listItems, openDb, replyItem, upsertActivity } from '../src/store.js'
import { quietPlace } from './quiet-place.js'

const HUB = 'a1b2c3d4'
const Q1 = '0b6c3f2e-4a5d-4e7f-8a9b-0c1d2e3f4a5b'
const Q2 = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
const R1 = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a'
const R2 = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b'
const QUESTION = {
  kind: 'question', title: 'Which bed gets the tomatoes?', detail: 'Two beds have room.', next_step: 'Pick a bed',
  action_owner: 'decision', impact: 'Planting can start', options: [{ label: 'North bed' }, { label: 'South bed' }],
}
const blocked = (label: string) => ({ label, status: 'blocked', note: 'Pick a stone.', next_step: 'Choose one', action_owner: 'task', impact: 'The path gets laid' })

interface Request { call: string; tool: string; project: string; args: Record<string, unknown>; caller: Record<string, unknown> }

const dirs: string[] = []
let dir: string
let db: Database.Database
let app: Server | null
let requests: Request[]
let answer: (request: Request) => unknown

function shortDir(): string {
  const made = mkdtempSync('/tmp/ai-')
  chmodSync(made, 0o700)
  dirs.push(made)
  return made
}

/** The Agent Inbox app's socket: one JSON line in, one out, as electron/shared-socket.cjs serves it. */
function startApp(path = join(dir, 'shared.sock')): Promise<void> {
  const server = createServer((connection) => {
    let text = ''
    connection.setEncoding('utf8')
    connection.on('data', (chunk: string) => {
      text += chunk
      const end = text.indexOf('\n')
      if (end === -1) return
      const request = JSON.parse(text.slice(0, end)) as Request
      requests.push(request)
      const reply = answer(request)
      if (reply === 'hang') return
      connection.end(`${typeof reply === 'string' ? reply : JSON.stringify(reply)}\n`)
    })
  })
  app = server
  return new Promise((resolve) => server.listen(path, () => resolve()))
}

beforeEach(() => {
  dir = shortDir()
  db = openDb(join(dir, 'inbox.db'))
  app = null
  requests = []
  answer = () => ({ ok: false, reason: 'bad_request', message: 'no answer set' })
  joinProject(db, 'garden', HUB, 'studio', 'garden-hub', 'ab12cd34ef567890')
  // the database a watch contract names: the one the server opened, as src/mcp-server.ts opens it
  vi.stubEnv('AGENT_INBOX_DB', join(dir, 'inbox.db'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await new Promise<void>((resolve) => (app ? app.close(() => resolve()) : resolve()))
  db.close()
  for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true })
})

type Call = (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>
interface Session { call: Call; raw: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }> }

/** One stdio server, as one CLI's, connected in process; its process listeners are removed after. */
async function withServer<T>(name: string, body: (session: Session, more: (name: string) => Promise<Session>) => Promise<T>): Promise<T> {
  const events: EventEmitter = process
  const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
  const opened: Array<{ client: Client; server: ReturnType<typeof buildMcpServer> }> = []
  const open = async (client: string): Promise<Session> => {
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const mcp = new Client({ name: client, version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await mcp.connect(clientTransport)
    opened.push({ client: mcp, server })
    const raw = async (tool: string, args: Record<string, unknown> = {}) => {
      const result = await mcp.callTool({ name: tool, arguments: args })
      return { isError: result.isError as boolean | undefined, text: (result.content as Array<{ text: string }>)[0]!.text }
    }
    const call: Call = async (tool, args = {}) => {
      const result = await raw(tool, args)
      expect(result.isError, result.text).not.toBe(true)
      return JSON.parse(result.text) as Record<string, unknown>
    }
    await call('register', { project: 'garden' })
    return { call, raw }
  }
  try {
    return await body(await open(name), open)
  } finally {
    for (const { client, server } of opened) {
      await client.close()
      await server.close()
    }
    for (const [signal, before] of listeners) {
      for (const listener of events.listeners(signal)) {
        if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
      }
    }
  }
}

const sharedAsks = () => db.prepare(`SELECT key, project, session, answered_at, seen_at FROM shared_asks ORDER BY key`).all() as Array<Record<string, string | null>>
const localWrites = () => ({
  items: listItems(db).filter((it) => it.project === 'garden').length,
  boards: (db.prepare(`SELECT COUNT(*) AS n FROM boards`).get() as { n: number }).n,
})

describe('a joined project: the question and plan tools go to the hub', () => {
  it('flag goes to the socket with the local project and the caller, and nothing is written to items', async () => {
    await startApp()
    answer = () => ({ ok: true, result: { id: Q1 }, asks: [`item:${Q1}`] })
    await withServer('copilot', async ({ call }) => {
      const out = await call('flag', QUESTION)
      expect(out['id']).toBe(Q1)
      // Copilot gets the launch contract for the hub's ask, watched through the local mirror
      const watch = out['watch'] as { shell_command: string; on_completion: string; shell_id: string }
      expect(watch.shell_command).toContain(`'--shared' 'item:${Q1}' '${join(dir, 'inbox.db')}'`)
      expect(watch.on_completion).toContain('pending({project:"garden"})')
      expect(watch.shell_id).not.toContain(':')
    })
    expect(requests).toHaveLength(1)
    const [sent] = requests
    expect(sent).toMatchObject({ tool: 'flag', project: 'garden', args: QUESTION, caller: { agent: 'copilot' } })
    expect(sent!.call).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(Object.keys(sent!.caller).sort()).toEqual(expect.arrayContaining(['agent', 'session', 'stream']))
    expect(Object.keys(sent!.caller).every((key) => ['agent', 'session', 'stream', 'repo', 'issue', 'issue_ref', 'head_repo'].includes(key))).toBe(true)
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
    // the wake mirror: the hub's key, this Mac's project and the asking session
    expect(sharedAsks()).toEqual([{ key: `item:${Q1}`, project: 'garden', session: sent!.caller['session'], answered_at: null, seen_at: null }])
  })

  it('a note makes no ask: no mirror row and no watch', async () => {
    await startApp()
    answer = () => ({ ok: true, result: { id: Q2 }, asks: [] })
    await withServer('copilot', async ({ call }) => {
      expect(await call('flag', { kind: 'note', title: 'Seeds arrived', detail: 'They came today.', next_step: 'No action' })).toEqual({ id: Q2 })
    })
    expect(sharedAsks()).toEqual([])
  })

  it('without the app\'s socket, the tool says the app must be open, and nothing is saved', async () => {
    await withServer('claude-code', async ({ raw }) => {
      const out = await raw('flag', QUESTION)
      expect(out.isError).toBe(true)
      expect(out.text).toContain('Agent Inbox app must be open on this Mac')
    })
    // a socket file nobody serves reads the same
    await startApp()
    await new Promise<void>((resolve) => app!.close(() => resolve()))
    app = null
    await withServer('claude-code', async ({ raw }) => {
      const out = await raw('board_upsert', { title: 'Paths', rows: [blocked('Stones')] })
      expect(out.isError).toBe(true)
      expect(out.text).toContain('Agent Inbox app must be open on this Mac')
    })
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
    expect(sharedAsks()).toEqual([])
  })

  it('a refusal from the hub or the app is a tool error with its message, and nothing is saved', async () => {
    await startApp()
    for (const refusal of [
      { ok: false, reason: 'agents_off', message: 'The owner has not turned on your agents in this project.' },
      { ok: false, reason: 'not_joined', message: 'This project is not joined to a project on another Mac.' },
      { ok: false, reason: 'hub_not_connected', message: 'Agent Inbox is not connected to the other Mac right now. Nothing was sent. Try again once it is back.' },
    ]) {
      answer = () => refusal
      await withServer('claude-code', async ({ raw }) => {
        const out = await raw('flag', QUESTION)
        expect(out.isError).toBe(true)
        expect(out.text).toBe(refusal.message)
      })
    }
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
    expect(sharedAsks()).toEqual([])
  })

  it('unreachable, bad_answer, unavailable and an unreadable answer all say the call may or may not have run', async () => {
    await startApp()
    const replies: unknown[] = [
      { ok: false, reason: 'unreachable', message: 'x' },
      { ok: false, reason: 'bad_answer', message: 'y' },
      { ok: false, reason: 'unavailable', message: 'z' },
      'not json',
      { ok: true, result: { id: Q1 }, asks: ['note:1'] },
      { ok: true },
    ]
    for (const reply of replies) {
      answer = () => reply
      await withServer('claude-code', async ({ raw }) => {
        const out = await raw('flag', QUESTION)
        expect(out.isError, JSON.stringify(reply)).toBe(true)
        expect(out.text).toMatch(/may or may not have reached the other Mac/)
        expect(out.text).toMatch(/pending/)
        expect(out.text).toMatch(/board_get/)
      })
    }
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
    expect(sharedAsks()).toEqual([])
  })

  it('bad arguments are a normal tool error, and nothing is sent', async () => {
    await startApp()
    await withServer('claude-code', async ({ raw }) => {
      expect((await raw('board_row', { title: 'Paths' })).isError).toBe(true)
      expect((await raw('board_upsert', { title: 'Paths', rows: [{ label: 'a', status: 'nope' }] })).isError).toBe(true)
    })
    expect(requests).toEqual([])
  })

  it('board writes record each newly blocked step, and Copilot gets a watch for each', async () => {
    await startApp()
    answer = (request) => request.tool === 'board_upsert'
      ? { ok: true, result: { ok: true, revision: 1 }, asks: [`row:${R1}:1`, `row:${R2}:1`] }
      : { ok: true, result: { ok: true, revision: 2 }, asks: [`row:${R1}:2`] }
    await withServer('copilot', async ({ call }) => {
      const upsert = await call('board_upsert', { title: 'Paths', rows: [blocked('Stones'), blocked('Gravel')] })
      const watches = upsert['watches'] as Array<Record<string, unknown>>
      expect(watches.map((watch) => [watch['row_id'], watch['action_version']])).toEqual([[R1, 1], [R2, 1]])
      expect(String(watches[0]!['shell_command'])).toContain(`'--shared' 'row:${R1}:1'`)
      expect(String(watches[0]!['on_completion'])).toContain('board_get({title, watch:true})')
      const advanced = await call('board_advance', {
        title: 'Paths', label: 'Stones', board_version: 1, expected_revision: 1, note: 'Pick again.', next_step: 'Choose one', action_owner: 'task', impact: 'The path gets laid',
      })
      expect(advanced['watch']).toMatchObject({ row_id: R1, label: 'Stones', action_version: 2 })
    })
    expect(sharedAsks().map((ask) => ask['key'])).toEqual([`row:${R1}:1`, `row:${R1}:2`, `row:${R2}:1`])
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
    expect(getBoard(db, 'garden', 'Paths')).toBeUndefined()
  })

  it('board_get({watch:true}) re-arms the caller\'s own blocked steps from the hub, never another person\'s', async () => {
    await startApp()
    const row = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
      id, label, status: 'blocked', action_version: 3, watch_stopped_at: null, watch_stopped_until: null, ...extra,
    })
    answer = () => ({
      ok: true, asks: [], result: { title: 'Paths', status: 'active', revision: 4, rows: [row(R1, 'Mine'), row(R2, 'Theirs', { by: 'Owner' }), row(Q1, 'Done', { status: 'done' })] },
    })
    await withServer('opencode', async ({ call }) => {
      const read = await call('board_get', { title: 'Paths', watch: true })
      const watches = read['watches'] as Array<Record<string, unknown>>
      expect(watches.map((watch) => watch['row_id'])).toEqual([R1])
      expect(watches[0]).toMatchObject({ background: true, label: 'Mine', action_version: 3 })
      expect(String(watches[0]!['shell_command'])).toContain(`'--shared' 'row:${R1}:3'`)
    })
    expect(sharedAsks().map((ask) => ask['key'])).toEqual([`row:${R1}:3`])
  })

  // final review, finding 2: the hub's row ids and action versions reach a shell_id, a label and shared_asks
  it('board_get({watch:true}) skips a hub row whose id or action_version is not an ask key\'s, and still answers', async () => {
    await startApp()
    const hostile = `x' $(touch ${dir}/pwned) '`
    const row = (id: string, label: string, actionVersion: unknown) => ({
      id, label, status: 'blocked', action_version: actionVersion, watch_stopped_at: null, watch_stopped_until: null,
    })
    answer = () => ({
      ok: true, asks: [], result: {
        title: 'Paths', status: 'active', revision: 4,
        rows: [row(hostile, 'Crafted', 7), row(R2, 'Zero', 0), row(Q1, 'Negative', -1), row(Q2, 'Text', '2; touch x'), row(R1, 'Mine', 3)],
      },
    })
    await withServer('copilot', async ({ call }) => {
      const read = await call('board_get', { title: 'Paths', watch: true })
      const watches = read['watches'] as Array<Record<string, unknown>>
      expect(watches.map((watch) => [watch['row_id'], watch['label'], watch['action_version']])).toEqual([[R1, 'Mine', 3]])
      expect(JSON.stringify(watches)).not.toContain('pwned')
    })
    expect(sharedAsks().map((ask) => ask['key'])).toEqual([`row:${R1}:3`])
  })

  it('a project that is not joined never reaches the socket', async () => {
    await startApp()
    await withServer('copilot', async ({ call }) => {
      await call('register', { project: 'shed' })
      const flagged = await call('flag', QUESTION)
      expect(String((flagged['watch'] as { shell_command: string }).shell_command)).not.toContain('--shared')
      const pending = await call('pending', {})
      expect(Object.keys(pending)).not.toContain('shared_error')
      expect(await call('whoami')).not.toHaveProperty('shared_with')
    })
    expect(requests).toEqual([])
    expect(listItems(db).filter((it) => it.project === 'shed')).toHaveLength(1)
  })

  it('whoami names the other Mac in a joined project, and changes nothing else', async () => {
    await withServer('claude-code', async ({ call }) => {
      const joined = await call('whoami')
      expect(joined['shared_with']).toBe('studio')
      await call('register', { project: 'shed' })
      const plain = await call('whoami')
      expect(plain).not.toHaveProperty('shared_with')
      expect(Object.keys(joined).filter((key) => key !== 'shared_with').sort()).toEqual(Object.keys(plain).sort())
    })
  })

  it('board_get with no title reads the hub\'s summary of the joined project', async () => {
    await startApp()
    answer = () => ({ ok: true, result: { boards: [{ title: 'Paths', status: 'active', rows: 3 }] }, asks: [] })
    await withServer('claude-code', async ({ call }) => {
      expect(await call('board_get', {})).toEqual({ boards: [{ title: 'Paths', status: 'active', rows: 3 }] })
    })
    expect(requests.map((request) => [request.tool, request.project, request.args])).toEqual([['board_get', 'garden', {}]])
    expect(localWrites()).toEqual({ items: 0, boards: 0 })
  })

  it('messages, requests, status and register stay on this Mac', async () => {
    await startApp()
    await withServer('claude-code', async ({ call }) => {
      await call('status', { doing: 'Planting' })
      await call('request', { action: 'open', title: 'Plant the beds' })
      await call('register', { stream: 'other' })
    })
    expect(requests).toEqual([])
  })
})

describe('resolve and answer in a joined project', () => {
  it('act on this Mac when the card is here, and on the hub otherwise', async () => {
    await startApp()
    // a question from before the join stays in this Mac's Inbox, and its answer still arrives here
    const local = insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Old question' })
    answer = () => ({ ok: true, result: { ok: true }, asks: [] })
    await withServer('claude-code', async ({ call }) => {
      expect(await call('resolve', { id: local, outcome: 'Done' })).toMatchObject({ ok: true })
      expect(requests).toEqual([])
      expect(await call('resolve', { id: Q1, outcome: 'Done' })).toEqual({ ok: true })
      expect(await call('answer', { id: Q2, text: 'North bed' })).toEqual({ ok: true })
    })
    expect(listItems(db).find((it) => it.id === local)!.status).toBe('resolved')
    expect(requests.map((request) => [request.tool, request.args['id']])).toEqual([['resolve', Q1], ['answer', Q2]])
  })
})

describe('pending in a joined project', () => {
  const hubPending = (items: Array<Record<string, unknown>>, rows: Array<Record<string, unknown>> = []) => ({ ok: true, result: { items, rows }, asks: [] })

  it('merges this Mac\'s items with the hub\'s, and sends no project argument', async () => {
    await startApp()
    const local = insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Old question' })
    replyItem(db, local, 'Yes')
    answer = () => hubPending(
      [{ id: Q1, kind: 'question', title: 'Which bed?', reply: 'North', context: 'long background' }],
      [{ row_id: R1, label: 'Stones', action_version: 1, annotation: 'Slate', context: 'long background' }],
    )
    await withServer('claude-code', async ({ call }) => {
      const out = await call('pending', { project: 'garden' })
      expect((out['items'] as Array<{ id: string }>).map((it) => it.id)).toEqual([local, Q1])
      expect((out['rows'] as Array<{ label: string }>).map((row) => row.label)).toEqual(['Stones'])
      expect(out).toHaveProperty('messages')
      expect(out).not.toHaveProperty('requests')
      expect(out).not.toHaveProperty('shared_error')
      // the default reply is lean: no context, so none counts as handed over
      const again = await call('pending', {})
      const item = (again['items'] as Array<Record<string, unknown>>).find((it) => it['id'] === Q1)!
      expect(item).toEqual({ id: Q1, title: 'Which bed?', reply: 'North' })
      // the hub's context is handed over on the first full read of this server process, as this Mac's own is
      const full = await call('pending', { full: true })
      expect((full['items'] as Array<Record<string, unknown>>).find((it) => it['id'] === Q1)!['context']).toBe('long background')
    })
    expect(requests.map((request) => [request.tool, request.args])).toEqual([['pending', {}], ['pending', {}], ['pending', { full: true }]])
  })

  it('keeps whose a guest\'s card is in the lean reply, and drops the rest of it', async () => {
    await startApp()
    answer = () => hubPending(
      [{ id: Q1, kind: 'question', title: 'Which bed?', detail: 'long', options: [{ label: 'North bed' }], context: 'c', reply: null, by: 'Friend' },
        { id: Q2, kind: 'question', title: 'Which tap?', reply: 'Left', reply_kind: 'answer', response_revision: 1, by: 'Friend', answered_by: 'Sam' }],
      [{ row_id: R1, board_title: 'Path', label: 'Stones', revision: 2, board_revision: 3, action_version: 1, status: 'blocked', annotation: 'Slate', options: [{ label: 'x' }], context: 'c', by: 'Friend', answered_by: 'Sam' }],
    )
    await withServer('claude-code', async ({ call }) => {
      const out = await call('pending', {})
      expect(out['items']).toEqual([
        { id: Q1, kind: 'question', title: 'Which bed?', by: 'Friend' },
        { id: Q2, title: 'Which tap?', reply: 'Left', reply_kind: 'answer', response_revision: 1, by: 'Friend', answered_by: 'Sam' },
      ])
      expect(out['rows']).toEqual([
        { board_title: 'Path', label: 'Stones', revision: 2, board_revision: 3, action_version: 1, status: 'blocked', annotation: 'Slate', by: 'Friend', answered_by: 'Sam' },
      ])
    })
  })

  it('keeps the local parts and adds shared_error when the hub cannot be reached', async () => {
    const local = insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Old question' })
    await withServer('claude-code', async ({ call }) => {
      const out = await call('pending', {})
      expect((out['items'] as Array<{ id: string }>).map((it) => it.id)).toEqual([local])
      expect(String(out['shared_error'])).toContain('Agent Inbox app must be open on this Mac')
    })
  })

  it('marks seen only the answered asks it delivered to this session, never another session\'s', async () => {
    await startApp()
    let next = 0
    const ids = [Q1, Q2]
    answer = (request) => request.tool === 'flag'
      ? { ok: true, result: { id: ids[next] }, asks: [`item:${ids[next++]}`] }
      : hubPending([{ id: Q1, kind: 'question', reply: 'North' }, { id: Q2, kind: 'question', reply: 'South' }])
    await withServer('claude-code', async (first, open) => {
      const second = await open('claude-code')
      await first.call('flag', QUESTION)
      await second.call('flag', QUESTION)
      // the app's poller marks both answered (Task 3.3); here, directly
      db.prepare(`UPDATE shared_asks SET answered_at = ?`).run(new Date().toISOString())
      await first.call('pending', {})
      const seen = Object.fromEntries(sharedAsks().map((ask) => [ask['key'], ask['seen_at']]))
      expect(seen[`item:${Q1}`]).toEqual(expect.any(String))
      expect(seen[`item:${Q2}`]).toBeNull()
      await second.call('pending', {})
      expect(sharedAsks().every((ask) => ask['seen_at'] !== null)).toBe(true)
    })
  })

  // PR 3b, ruling 4: a resumed session's pending delivers the answer to an ask its earlier server made, so it
  // marks it seen; an ask of another session whose server still runs is that session's to see
  it('marks seen the delivered answer of an ask whose session\'s server is gone, never a live session\'s', async () => {
    await startApp()
    answer = () => hubPending([{ id: Q1, kind: 'question', reply: 'North' }, { id: Q2, kind: 'question', reply: 'South' }])
    await withServer('claude-code', async (first) => {
      // Q1 was asked by this Claude Code's earlier server, gone now; Q2 by a server that still runs
      db.prepare(`INSERT INTO shared_asks (key, project, session, asked_at, answered_at) VALUES (?, 'garden', 'mcp-earlier', ?, ?)`)
        .run(`item:${Q1}`, new Date().toISOString(), new Date().toISOString())
      upsertActivity(db, { session: 'mcp-running', project: 'garden', stream: '', agent: 'claude-code', doing: 'open', idle: true, claim: false, server_pid: process.pid })
      db.prepare(`INSERT INTO shared_asks (key, project, session, asked_at, answered_at) VALUES (?, 'garden', 'mcp-running', ?, ?)`)
        .run(`item:${Q2}`, new Date().toISOString(), new Date().toISOString())
      await first.call('pending', {})
      const seen = Object.fromEntries(sharedAsks().map((ask) => [ask['key'], ask['seen_at']]))
      expect(seen[`item:${Q1}`]).toEqual(expect.any(String))
      expect(seen[`item:${Q2}`]).toBeNull()
    })
  })

  it('reads a joined project named by its argument from a session scoped to a project that is not joined', async () => {
    await startApp()
    answer = () => hubPending([{ id: Q1, kind: 'question', title: 'Which bed?', reply: null }])
    await withServer('claude-code', async ({ call }) => {
      await call('register', { project: 'shed' })
      const out = await call('pending', { project: 'garden' })
      expect((out['items'] as Array<{ id: string }>).map((it) => it.id)).toEqual([Q1])
      expect(out).not.toHaveProperty('shared_error')
      // its own project is this Mac's alone
      const own = await call('pending', {})
      expect(own['items']).toEqual([])
    })
    // the call names this Mac's joined project; the argument itself is never sent
    expect(requests.map((request) => [request.tool, request.project, request.args])).toEqual([['pending', 'garden', {}]])
  })

  it('reads one card on the hub by item_id', async () => {
    await startApp()
    answer = () => hubPending([{ id: Q1, kind: 'question', title: 'Which bed?', reply: 'North' }])
    await withServer('claude-code', async ({ call }) => {
      const out = await call('pending', { item_id: Q1 })
      expect((out['items'] as Array<{ id: string; reply: string }>).map((it) => [it.id, it.reply])).toEqual([[Q1, 'North']])
      expect(out).not.toHaveProperty('shared_error')
    })
    expect(requests.map((request) => [request.tool, request.args])).toEqual([['pending', { item_id: Q1 }]])
  })

  it('never says woken: pushed to a driven session in a joined project, whose driver cannot see the hub\'s answers', async () => {
    await startApp()
    answer = () => hubPending([])
    await withServer('claude-code', async ({ call }) => {
      await call('pending', {})
      const session = String(requests[0]!.caller['session'])
      claimHookWatch(db, `driven:${session}`, 'launch:1:n1')
      const joined = await call('pending', {})
      expect(joined).not.toHaveProperty('woken')
      // a project that is not joined still says so: its driver pushes the answers
      await call('register', { project: 'shed' })
      expect(await call('pending', {})).toMatchObject({ woken: 'pushed' })
    })
  })

  it('an unanswered ask it delivered stays unseen', async () => {
    await startApp()
    answer = (request) => request.tool === 'flag'
      ? { ok: true, result: { id: Q1 }, asks: [`item:${Q1}`] }
      : hubPending([{ id: Q1, kind: 'question', reply: null }])
    await withServer('claude-code', async ({ call }) => {
      await call('flag', QUESTION)
      await call('pending', {})
    })
    expect(sharedAsks()[0]).toMatchObject({ answered_at: null, seen_at: null })
  })
})

describe('callShared', () => {
  it('gives up after its time limit, saying the call may have run', async () => {
    await startApp()
    answer = () => 'hang'
    const started = Date.now()
    const out = await callShared(join(dir, 'shared.sock'), {
      call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    }, { timeoutMs: 200 })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(out).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(out.ok === false && out.message).toMatch(/may or may not/)
  })

  it('refuses a request over 256 KiB without sending it', async () => {
    await startApp()
    const out = await callShared(join(dir, 'shared.sock'), {
      call: Q1, tool: 'flag', project: 'garden', args: { context: 'x'.repeat(300 * 1024) }, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    })
    expect(out).toMatchObject({ ok: false, reason: 'bad_request' })
    expect(requests).toEqual([])
  })

  it('counts the chunk that holds the newline against the 256 KiB answer limit', async () => {
    await startApp()
    // one line just over the limit, its newline in the last chunk read
    answer = () => JSON.stringify({ ok: true, result: { pad: 'x'.repeat(256 * 1024) }, asks: [] })
    const out = await callShared(join(dir, 'shared.sock'), {
      call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    })
    expect(out).toMatchObject({ ok: false, reason: 'bad_answer' })
    // and one just under it passes
    answer = () => JSON.stringify({ ok: true, result: { pad: 'x'.repeat(256 * 1024 - 64) }, asks: [] })
    const fits = await callShared(join(dir, 'shared.sock'), {
      call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    })
    expect(fits).toMatchObject({ ok: true })
  })

  it('an error before the connection is made means nothing was sent', async () => {
    const request = { call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' } }
    // ENOTSOCK: a regular file where the socket should be
    writeFileSync(join(dir, 'file.sock'), 'not a socket')
    // EACCES: a socket this process may not write to
    await startApp(join(dir, 'closed.sock'))
    chmodSync(join(dir, 'closed.sock'), 0o000)
    // ENOTDIR: a path through a file
    for (const path of [join(dir, 'file.sock'), join(dir, 'closed.sock'), join(dir, 'file.sock', 'shared.sock')]) {
      const out = await callShared(path, request)
      expect(out, path).toMatchObject({ ok: false })
      expect(out.ok === false && out.message, path).toMatch(/Nothing was sent/)
      expect(out.ok === false && out.message, path).not.toMatch(/may or may not/)
    }
    expect(requests).toEqual([])
  })

  it('reads ENOENT and ECONNREFUSED as the app not being open', async () => {
    const missing = await callShared(join(dir, 'nothing.sock'), {
      call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    })
    expect(missing).toMatchObject({ ok: false, reason: 'app_closed' })
    // a socket file left behind by an app that is gone
    const other = shortDir()
    await startApp(join(other, 'shared.sock'))
    const left = join(other, 'left.sock')
    renameSync(join(other, 'shared.sock'), left)
    await new Promise<void>((resolve) => app!.close(() => resolve()))
    app = null
    const refused = await callShared(left, {
      call: Q1, tool: 'pending', project: 'garden', args: {}, caller: { stream: 'main', agent: 'claude-code', session: 's1' },
    })
    expect(refused).toMatchObject({ ok: false })
    expect(refused.ok === false && refused.message).toMatch(/Agent Inbox app must be open/)
  })
})
