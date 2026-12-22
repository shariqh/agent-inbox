// The relay's store side: the `@relay` reserved project, the `relay_conn` and `relay_project` columns on
// items, and the three operations a relay connection may run (src/relay-ops.ts), each limited to that connection's
// own items. Real SQLite throughout; the MCP tools are driven in process.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type { EventEmitter } from 'node:events'
import Database from 'better-sqlite3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { getItem, insertItem, listPending, openDb, replyItem } from '../src/store.js'
import { createRelayOps } from '../src/relay-ops.js'
import type { RelayOps } from '../src/relay-ops.js'
import { buildMcpServer } from '../src/mcp.js'
import { isReservedProject } from '../public/reserved-projects.js'
import { quietPlace } from './quiet-place.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const CONN_A = `c_${'a'.repeat(32)}`
const CONN_B = `c_${'b'.repeat(32)}`

let dir: string
let path: string
let db: Database.Database
let ops: RelayOps

beforeEach(() => {
  dir = scratchDir('relay-store-')
  path = join(dir, 'inbox.db')
  db = openDb(path)
  ops = createRelayOps(path)
})

afterEach(() => {
  ops.close()
  db.close()
  removeScratchDirs()
})

const ask = (conn: string, args: unknown) => {
  const out = ops.call(conn, 'ask', args)
  if (!out.ok) throw new Error(`ask refused: ${out.error}`)
  return (out.data as { id: string }).id
}

describe('the @relay reserved project', () => {
  it('is reserved, beside @sessions and @mesh', () => {
    expect(['@sessions', '@mesh', '@relay', '@Relay', 'relay'].map(isReservedProject)).toEqual([true, true, true, false, false])
  })
})

describe('the relay_conn column', () => {
  it('is added to a hub made before it, and is null on every item written without it', () => {
    const old = join(dir, 'old.db')
    const raw = new Database(old)
    // the items table as the first hubs made it, before any added column
    raw.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '', action_owner TEXT, impact TEXT NOT NULL DEFAULT '', next_after TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open', annotation TEXT, annotated_at TEXT, annotation_seen_at TEXT, annotation_seen_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT, reply_kind TEXT, response_revision INTEGER NOT NULL DEFAULT 0, snoozed_until TEXT,
      outcome TEXT NOT NULL DEFAULT '', outcome_at TEXT, resolved_at TEXT)`)
    raw.prepare(`INSERT INTO items (id, project, kind, title, created_at) VALUES ('x', 'p', 'note', 't', '2026-01-01T00:00:00.000Z')`).run()
    raw.close()
    const migrated = openDb(old)
    try {
      const columns = migrated.prepare(`SELECT name FROM pragma_table_info('items')`).pluck().all()
      expect(columns).toContain('relay_conn')
      expect(getItem(migrated, 'x')?.relay_conn).toBeNull()
      const id = insertItem(migrated, { project: 'p', stream: '', agent: 'claude-code', kind: 'question', title: 'Ship it?' })
      expect(getItem(migrated, id)?.relay_conn).toBeNull()
    } finally {
      migrated.close()
    }
  })
})

describe('the relay_project column', () => {
  it('is added to a hub made before it, and is null on every item written without it', () => {
    const old = join(dir, 'old.db')
    const raw = new Database(old)
    // the items table as a hub made it once relay_conn was there, before the project label
    raw.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '', action_owner TEXT, impact TEXT NOT NULL DEFAULT '', next_after TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open', annotation TEXT, annotated_at TEXT, annotation_seen_at TEXT, annotation_seen_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT, reply_kind TEXT, response_revision INTEGER NOT NULL DEFAULT 0, snoozed_until TEXT,
      outcome TEXT NOT NULL DEFAULT '', outcome_at TEXT, resolved_at TEXT, relay_conn TEXT)`)
    raw.prepare(`INSERT INTO items (id, project, agent, kind, title, created_at, relay_conn)
      VALUES ('x', '@relay', 'relay', 'question', 'Water the beds?', '2026-01-01T00:00:00.000Z', ?)`).run(CONN_A)
    raw.close()
    const migrated = openDb(old)
    try {
      const columns = migrated.prepare(`SELECT name FROM pragma_table_info('items')`).pluck().all()
      expect(columns).toContain('relay_project')
      expect(getItem(migrated, 'x')).toMatchObject({ project: '@relay', relay_conn: CONN_A, relay_project: null })
      const id = insertItem(migrated, { project: 'garden', stream: '', agent: 'claude-code', kind: 'question', title: 'Ship it?' })
      expect(getItem(migrated, id)?.relay_project).toBeNull()
    } finally {
      migrated.close()
    }
  })
})

describe('ask', () => {
  it('files a question in @relay, agent relay, carrying the connection', () => {
    const id = ask(CONN_A, { title: 'Pick a name', detail: 'Two are left.', options: [{ label: 'Ada' }, { label: 'Grace', detail: 'Shorter.' }], context: 'Long background.' })
    const item = getItem(db, id)!
    expect(item).toMatchObject({
      project: '@relay', agent: 'relay', kind: 'question', status: 'open', relay_conn: CONN_A,
      title: 'Pick a name', detail: 'Two are left.', context: 'Long background.', session: null,
      options: [{ label: 'Ada' }, { label: 'Grace', detail: 'Shorter.' }],
    })
    // no agent reads it through the project
    expect(listPending(db, '@relay')).toEqual([])
  })

  it('files the connection’s label as the item’s stream, cleaned, and a later label leaves older items as they were', () => {
    const first = ops.call(CONN_A, 'ask', { title: 'One' }, { label: 'Claude' })
    const second = ops.call(CONN_A, 'ask', { title: 'Two' }, { label: 'Claude on the phone' })
    const odd = ops.call(CONN_A, 'ask', { title: 'Three' }, { label: 'bad\u0007label' })
    const long = ops.call(CONN_A, 'ask', { title: 'Four' }, { label: 'x'.repeat(61) })
    const none = ops.call(CONN_A, 'ask', { title: 'Five' })
    const id = (out: typeof first) => (out.ok ? (out.data as { id: string }).id : '')
    expect(getItem(db, id(first))?.stream).toBe('Claude')
    expect(getItem(db, id(second))?.stream).toBe('Claude on the phone')
    expect(getItem(db, id(odd))?.stream).toBe('')
    expect(getItem(db, id(long))?.stream).toBe('')
    expect(getItem(db, id(none))?.stream).toBe('')
  })

  it('takes a title alone', () => {
    const id = ask(CONN_A, { title: 'Ready?' })
    expect(getItem(db, id)).toMatchObject({ title: 'Ready?', detail: '', options: null, context: '' })
  })

  it.each([
    ['no title', { detail: 'x' }],
    ['a blank title', { title: '   ' }],
    ['a title of 121 characters', { title: 'x'.repeat(121) }],
    ['a title with a control character', { title: 'a\u0007b' }],
    ['a detail of 241 characters', { title: 't', detail: 'x'.repeat(241) }],
    ['a context of 4001 characters', { title: 't', context: 'x'.repeat(4001) }],
    ['one option', { title: 't', options: [{ label: 'a' }] }],
    ['five options', { title: 't', options: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ label })) }],
    ['an option label of 61 characters', { title: 't', options: [{ label: 'x'.repeat(61) }, { label: 'b' }] }],
    ['an option detail of 201 characters', { title: 't', options: [{ label: 'a', detail: 'x'.repeat(201) }, { label: 'b' }] }],
    ['an option with another key', { title: 't', options: [{ label: 'a', recommended: true }, { label: 'b' }] }],
    ['another key', { title: 't', stream: 'garden' }],
    ['a number for a title', { title: 7 }],
    ['an array', [{ title: 't' }]],
    ['nothing', null],
  ])('refuses %s, and writes nothing', (_name, args) => {
    expect(ops.call(CONN_A, 'ask', args)).toEqual({ ok: false, error: 'bad_request' })
    expect(db.prepare(`SELECT COUNT(*) FROM items`).pluck().get()).toBe(0)
  })

  it('takes every field at its cap', () => {
    const id = ask(CONN_A, {
      title: 'x'.repeat(120), detail: 'd'.repeat(240), context: 'c'.repeat(4000),
      options: [{ label: 'l'.repeat(60), detail: 'o'.repeat(200) }, { label: 'b' }, { label: 'c' }, { label: 'e' }],
    })
    expect(getItem(db, id)?.title).toHaveLength(120)
  })

  it('refuses a 51st unanswered ask from one connection (too_many), while answered ones and other connections still count apart', () => {
    const ids = Array.from({ length: 50 }, (_, n) => ask(CONN_A, { title: `Q${n}` }))
    expect(ops.call(CONN_A, 'ask', { title: 'One more' })).toEqual({ ok: false, error: 'too_many' })
    expect(ops.call(CONN_B, 'ask', { title: 'Theirs' })).toMatchObject({ ok: true })
    replyItem(db, ids[0]!, 'Answered')
    expect(ops.call(CONN_A, 'ask', { title: 'Now there is room' })).toMatchObject({ ok: true })
    expect(ops.call(CONN_A, 'ask', { title: 'Full again' })).toEqual({ ok: false, error: 'too_many' })
  })

  it('refuses a connection id that is not one, and an unknown tool', () => {
    expect(ops.call('c_short', 'ask', { title: 't' })).toEqual({ ok: false, error: 'bad_connection' })
    expect(ops.call(CONN_A, 'flag', { title: 't' })).toEqual({ ok: false, error: 'unknown_tool' })
    expect(ops.call(CONN_A, 'answer', { id: 'x', text: 'y' })).toEqual({ ok: false, error: 'unknown_tool' })
  })
})

describe('ask with a project label', () => {
  const stored = (id: string) => db.prepare(`SELECT project, relay_project, stream, agent, title, relay_conn FROM items WHERE id = ?`).get(id)
  const count = () => db.prepare(`SELECT COUNT(*) FROM items`).pluck().get()

  it('ask files a garden question under @relay with its label', () => {
    const out = ops.call(CONN_A, 'ask', { title: 'Water the beds?', project: 'garden' }, { label: 'Claude' })
    expect(out).toMatchObject({ ok: true })
    const id = (out as { data: { id: string } }).data.id
    expect(stored(id)).toEqual({ project: '@relay', relay_project: 'garden', stream: 'Claude', agent: 'relay', title: 'Water the beds?', relay_conn: CONN_A })
    expect(getItem(db, id)).toMatchObject({ project: '@relay', relay_project: 'garden', kind: 'question', status: 'open' })
  })

  it('without a project stores no label, and everything else as before', () => {
    const id = ask(CONN_A, { title: 'Pick a name', detail: 'Two are left.', options: [{ label: 'Ada' }, { label: 'Grace' }] })
    expect(stored(id)).toEqual({ project: '@relay', relay_project: null, stream: '', agent: 'relay', title: 'Pick a name', relay_conn: CONN_A })
    expect(getItem(db, id)).toMatchObject({ detail: 'Two are left.', action_owner: 'decision', options: [{ label: 'Ada' }, { label: 'Grace' }] })
  })

  it.each([
    ['empty', ''],
    ['all spaces', '   '],
  ])('takes a blank project (%s) as no label', (_name, project) => {
    const id = ask(CONN_A, { title: 'Water the beds?', project })
    expect(stored(id)).toMatchObject({ project: '@relay', relay_project: null, title: 'Water the beds?' })
  })

  it('cleans the label to NFC and trims it', () => {
    // a decomposed é: a letter only once composed
    const id = ask(CONN_A, { title: 'Which oven?', project: '  kitche\u0301n  ' })
    expect(stored(id)).toMatchObject({ relay_project: 'kitch\u00e9n' })
  })

  it.each([
    ['garden', 'garden: Water the beds?', 'Water the beds?'],
    ['kitchen', 'KITCHEN \u2014 Which oven?', 'Which oven?'],
    ['orchard', 'orchards need pruning?', 'orchards need pruning?'],
    ['garden', 'garden:', 'garden:'],
    ['garden', 'Garden | Water the beds?', 'Water the beds?'],
    ['garden', 'garden - Water the beds?', 'Water the beds?'],
    ['garden', 'garden- Water the beds?', 'Water the beds?'],
    // a hyphen inside a word is not a separator
    ['garden', 'garden-party: Which day?', 'garden-party: Which day?'],
    ['garden', 'garden \u2013 Water the beds?', 'Water the beds?'],
    ['garden', 'garden Water the beds?', 'garden Water the beds?'],
    ['garden++', 'garden++: Which bed?', 'Which bed?'],
    // a decomposed title matches the composed label
    ['kitch\u00e9n', 'kitche\u0301n: Which oven?', 'Which oven?'],
  ])('names the project once: label %s, title %j is stored as %j', (project, title, expected) => {
    const id = ask(CONN_A, { title, project })
    expect(stored(id)).toMatchObject({ relay_project: project, title: expected })
  })

  it('leaves the title as sent when no label is given', () => {
    const id = ask(CONN_A, { title: 'garden: Water the beds?' })
    expect(stored(id)).toMatchObject({ relay_project: null, title: 'garden: Water the beds?' })
  })

  it.each([
    ['a leading @', '@garden'],
    ['a slash', 'a/b'],
    ['41 characters', 'g'.repeat(41)],
    ['a right-to-left override', '\u202egarden'],
    ['a zero-width space', 'a\u200bb'],
    ['a control character', 'gar\u0007den'],
    ['a line break', 'gar\nden'],
    ['a leading dot', '.garden'],
    ['a middle dot separator', 'garden \u00b7 Duet'],
    ['a number', 5],
    ['an object', { name: 'garden' }],
    ['null', null],
  ])('refuses a project with %s, and writes nothing', (_name, project) => {
    expect(ops.call(CONN_A, 'ask', { title: 'Water the beds?', project })).toEqual({ ok: false, error: 'bad_request' })
    expect(count()).toBe(0)
  })

  it.each(['R&D', 'garden++', "orchard's (beta) #2", 'garden.v2', 'g'.repeat(40), 'k\u00fcche', '2026 plan'])('takes the project %j', (project) => {
    const id = ask(CONN_A, { title: 'Ready?', project })
    expect(stored(id)).toMatchObject({ project: '@relay', relay_project: project })
  })

  it('pending returns the stored title and the project for a labelled question, and no project key for one without', () => {
    const labelled = ask(CONN_A, { title: 'garden: Water the beds?', project: 'garden' })
    const plain = ask(CONN_A, { title: 'Pick a name' })
    replyItem(db, labelled, 'Tonight')
    replyItem(db, plain, 'Ada')
    const out = ops.call(CONN_A, 'pending', {})
    if (!out.ok) throw new Error(out.error)
    const answers = (out.data as { answers: Array<Record<string, unknown>> }).answers
    expect(answers.find((a) => a.id === labelled)).toEqual({
      id: labelled, title: 'Water the beds?', answer: 'Tonight', answered_at: expect.any(String), project: 'garden',
    })
    expect(answers.find((a) => a.id === plain)).toEqual({ id: plain, title: 'Pick a name', answer: 'Ada', answered_at: expect.any(String) })
  })
})

describe('pending', () => {
  it('returns only this connection’s answered, open items, oldest first, and counts its unanswered ones', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'))
      const first = ask(CONN_A, { title: 'First' })
      vi.setSystemTime(new Date('2026-12-04T10:01:00.000Z'))
      const second = ask(CONN_A, { title: 'Second' })
      vi.setSystemTime(new Date('2026-12-04T10:02:00.000Z'))
      ask(CONN_A, { title: 'Third, unanswered' })
      const other = ask(CONN_B, { title: 'Theirs' })
      const local = insertItem(db, { project: 'agent-inbox', stream: '', agent: 'claude-code', kind: 'question', title: 'Local' })
      vi.setSystemTime(new Date('2026-12-04T10:03:00.000Z'))
      replyItem(db, second, 'Yes', 'Only on weekdays.')
      replyItem(db, first, 'No')
      replyItem(db, other, 'Theirs answered')
      replyItem(db, local, 'Local answered')

      const out = ops.call(CONN_A, 'pending', {})
      expect(out).toEqual({
        ok: true,
        data: {
          answers: [
            { id: first, title: 'First', answer: 'No', answered_at: '2026-12-04T10:03:00.000Z' },
            { id: second, title: 'Second', answer: 'Yes', answered_at: '2026-12-04T10:03:00.000Z', note: 'Only on weekdays.' },
          ],
          open: 1,
        },
      })
      // read: the card no longer says it waits for pickup
      expect(getItem(db, first)?.reply_seen_at).not.toBeNull()
      expect(getItem(db, other)?.reply_seen_at).toBeNull()
      expect(ops.call(CONN_B, 'pending', {})).toMatchObject({ ok: true, data: { answers: [{ id: other }], open: 0 } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('caps an answer and its note at 2000 characters, and returns at most 50', () => {
    // each answered as it is asked: at most 50 may wait unanswered
    const ids = Array.from({ length: 52 }, (_, n) => {
      const id = ask(CONN_A, { title: `Q${n}` })
      replyItem(db, id, n === 0 ? 'a'.repeat(2500) : 'ok', n === 0 ? 'n'.repeat(2500) : undefined)
      return id
    })
    expect(ids).toHaveLength(52)
    const out = ops.call(CONN_A, 'pending', {})
    if (!out.ok) throw new Error(out.error)
    const answers = (out.data as { answers: Array<{ answer: string; note: string }> }).answers
    expect(answers).toHaveLength(50)
    expect(answers[0]!.answer).toHaveLength(2000)
    expect(answers[0]!.note).toHaveLength(2000)
  })

  it('fits one relay frame (64 KiB): answers that do not fit wait for the next call, unread', () => {
    const ids = Array.from({ length: 30 }, (_, n) => ask(CONN_A, { title: `Q${n}` }))
    for (const id of ids) replyItem(db, id, 'é'.repeat(2000), 'n'.repeat(2000))
    const out = ops.call(CONN_A, 'pending', {})
    if (!out.ok) throw new Error(out.error)
    const answers = (out.data as { answers: Array<{ id: string }> }).answers
    expect(Buffer.byteLength(JSON.stringify({ t: 'result', id: '6d1f3c1e-0000-4000-8000-000000000001', ok: true, data: out.data }))).toBeLessThanOrEqual(64 * 1024)
    expect(answers.length).toBeGreaterThan(0)
    expect(answers.length).toBeLessThan(30)
    expect(answers.map((a) => a.id)).toEqual(ids.slice(0, answers.length))
    const left = ids[answers.length]!
    expect(getItem(db, left)?.reply_seen_at).toBeNull()
  })

  it('says when the answer is a request to clarify or a decline (kind), and nothing for a plain answer', () => {
    const plain = ask(CONN_A, { title: 'Plain' })
    const unclear = ask(CONN_A, { title: 'Unclear' })
    const no = ask(CONN_A, { title: 'No' })
    replyItem(db, plain, 'Yes')
    replyItem(db, unclear, 'Which one?', undefined, 'clarify')
    replyItem(db, no, 'Not this', undefined, 'decline')
    const out = ops.call(CONN_A, 'pending', {})
    if (!out.ok) throw new Error(out.error)
    const answers = (out.data as { answers: Array<Record<string, unknown>> }).answers
    expect(answers.find((a) => a.id === plain)).not.toHaveProperty('kind')
    expect(answers.find((a) => a.id === unclear)).toMatchObject({ kind: 'clarify', answer: 'Which one?' })
    expect(answers.find((a) => a.id === no)).toMatchObject({ kind: 'decline', answer: 'Not this' })
  })

  it('leaves out a resolved item', () => {
    const id = ask(CONN_A, { title: 'Done already' })
    replyItem(db, id, 'Yes')
    expect(ops.call(CONN_A, 'resolve', { id })).toEqual({ ok: true, data: { ok: true } })
    expect(ops.call(CONN_A, 'pending', {})).toEqual({ ok: true, data: { answers: [], open: 0 } })
  })

  it('refuses any argument', () => {
    expect(ops.call(CONN_A, 'pending', { project: 'agent-inbox' })).toEqual({ ok: false, error: 'bad_request' })
    expect(ops.call(CONN_A, 'pending', [])).toEqual({ ok: false, error: 'bad_request' })
  })
})

describe('resolve', () => {
  it('closes the connection’s own item with its outcome', () => {
    const id = ask(CONN_A, { title: 'Ship?' })
    expect(ops.call(CONN_A, 'resolve', { id, outcome: 'Shipped.' })).toEqual({ ok: true, data: { ok: true } })
    expect(getItem(db, id)).toMatchObject({ status: 'resolved', outcome: 'Shipped.' })
  })

  it('refuses another connection’s item, a local item, and an unknown id, and changes nothing', () => {
    const theirs = ask(CONN_B, { title: 'Theirs' })
    const local = insertItem(db, { project: 'agent-inbox', stream: '', agent: 'claude-code', kind: 'question', title: 'Local' })
    for (const id of [theirs, local, '00000000-0000-4000-8000-000000000000']) {
      expect(ops.call(CONN_A, 'resolve', { id })).toEqual({ ok: false, error: 'not_found' })
    }
    expect(getItem(db, theirs)?.status).toBe('open')
    expect(getItem(db, local)?.status).toBe('open')
  })

  it('refuses a second close and bad fields', () => {
    const id = ask(CONN_A, { title: 'Once' })
    expect(ops.call(CONN_A, 'resolve', { id })).toMatchObject({ ok: true })
    expect(ops.call(CONN_A, 'resolve', { id })).toEqual({ ok: false, error: 'not_open' })
    expect(ops.call(CONN_A, 'resolve', { id: 'not-an-id' })).toEqual({ ok: false, error: 'bad_request' })
    expect(ops.call(CONN_A, 'resolve', { id, outcome: 'x'.repeat(241) })).toEqual({ ok: false, error: 'bad_request' })
    expect(ops.call(CONN_A, 'resolve', { id, extra: 1 })).toEqual({ ok: false, error: 'bad_request' })
  })
})

describe('every other session’s tools refuse relay items', () => {
  let server: McpServer | undefined
  let client: Client | undefined
  const removers: Array<() => void> = []

  afterEach(async () => {
    await client?.close()
    await server?.close()
    for (const remove of removers.splice(0)) remove()
  })

  async function connect() {
    const events: EventEmitter = process
    for (const signal of ['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      const before = events.listeners(signal)
      removers.push(() => {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      })
    }
    server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    client = new Client({ name: 'claude-code', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
  }
  const refused = async (name: string, args: Record<string, unknown>) => {
    const result = await client!.callTool({ name, arguments: args })
    expect(result.isError, JSON.stringify(result)).toBe(true)
    return (result.content as Array<{ text: string }>)[0]!.text
  }

  it('answer, resolve, pending and register: none reaches a relay item or @relay', async () => {
    await connect()
    const id = ask(CONN_A, { title: 'From the relay' })
    replyItem(db, id, 'Yes')
    expect(await refused('answer', { id, text: 'No' })).toMatch(/reserved|relay/)
    expect(await refused('resolve', { id, outcome: 'Done.' })).toMatch(/reserved|relay/)
    expect(await refused('pending', { project: '@relay' })).toMatch(/reserved/)
    expect(await refused('register', { project: '@relay' })).toMatch(/reserved/)
    expect(getItem(db, id)).toMatchObject({ status: 'open', reply: 'Yes', reply_source: 'inbox', reply_seen_at: null })
  })

  it('a labelled question stays out of agents\u2019 reach: no project named like its label reads it, and answer and resolve refuse it', async () => {
    await connect()
    const id = ask(CONN_A, { title: 'Water the beds?', project: 'garden' })
    expect(listPending(db, 'garden')).toEqual([])
    expect(listPending(db, '@relay')).toEqual([])
    replyItem(db, id, 'Tonight')
    expect(await refused('answer', { id, text: 'No' })).toMatch(/reserved|relay/)
    expect(await refused('resolve', { id, outcome: 'Done.' })).toMatch(/reserved|relay/)
    const read = await client!.callTool({ name: 'pending', arguments: { project: 'garden' } })
    expect(JSON.stringify(read)).not.toContain(id)
    expect(getItem(db, id)).toMatchObject({ status: 'open', reply: 'Tonight', reply_seen_at: null })
  })

  it('answer refuses an item carrying a relay connection even outside @relay', async () => {
    await connect()
    const id = insertItem(db, { project: 'agent-inbox', stream: '', agent: 'relay', kind: 'question', title: 'Odd', relay_conn: CONN_A })
    expect(await refused('answer', { id, text: 'No' })).toMatch(/relay/)
    expect(await refused('resolve', { id })).toMatch(/relay/)
    expect(getItem(db, id)?.reply).toBeNull()
  })
})
