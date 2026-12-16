// #693 release 2: OpenCode's tokens from its own SQLite database (src/opencode-usage.ts). Synthetic databases in a
// scratch folder only: the owner's real opencode.db is never opened.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { opencodeSummary, opencodeTimeline, opencodeUsageReader } from '../src/opencode-usage.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(() => removeScratchDirs())

const NOW = new Date(2026, 11, 14, 12, 0, 0).getTime()
const HOUR = 3_600_000
const DAY = 24 * HOUR

// the two tables as opencode v2.4.5 declares them (packages/core/src/session/sql.ts), trimmed to the columns used here
// plus a few it has that this never reads
const SCHEMA = `
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL, directory TEXT NOT NULL, title TEXT,
    tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0, tokens_reasoning INTEGER NOT NULL DEFAULT 0,
    tokens_cache_read INTEGER NOT NULL DEFAULT 0, tokens_cache_write INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
  CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE session_part (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL, data TEXT NOT NULL);
`

type Tokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
const tok = (input: number, output: number, reasoning = 0, read = 0, write = 0): Tokens => ({ input, output, reasoning, cache: { read, write } })

function makeDb(dir: string) {
  const path = join(dir, 'opencode.db')
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(SCHEMA)
  let seq = 0
  return {
    path,
    db,
    session(id: string, directory: string, parent: string | null = null) {
      db.prepare('INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, 'p', parent, id, directory, 'SECRET title', NOW - DAY, NOW)
    },
    message(session: string, at: number, tokens: Tokens | null | unknown, type = 'assistant', extra: Record<string, unknown> = {}) {
      seq++
      const data = { agent: 'build', model: { id: 'model-a', providerID: 'p' }, content: [{ type: 'text', text: 'SECRET reply' }], cost: 0.1, time: { created: at - 1000, completed: at }, ...(tokens === null ? {} : { tokens }), ...extra }
      db.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(`m${seq}`, session, type, seq, at - 1000, at, JSON.stringify(data))
    },
    close() { db.close() },
  }
}

describe('OpenCode token counts (#693 release 2)', () => {
  it('reads each assistant message: in is input plus the cache, out is output plus reasoning', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/Users/example/dev/garden')
    d.message('ses_a', NOW - HOUR, tok(100, 20, 5, 1000, 50))
    d.message('ses_a', NOW - 2 * HOUR, tok(10, 2))
    d.close()
    const r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(r.state).toBe('read')
    expect(r.records.map(({ atMs, in: i, out }) => [atMs, i, out]).sort()).toEqual([[NOW - 2 * HOUR, 10, 2], [NOW - HOUR, 1150, 25]].sort())
    expect(r.folders.get('ses_a')).toBe('/Users/example/dev/garden')
    expect(JSON.stringify([...r.folders], null, 0) + JSON.stringify(r.records)).not.toContain('SECRET')
  })

  it('opens a database opencode is not running on without leaving a file behind', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - HOUR, tok(1, 1))
    d.close()
    expect(existsSync(`${d.path}-wal`)).toBe(false)
    expect(opencodeUsageReader(() => d.path, () => NOW).read().records).toHaveLength(1)
    expect(readdirSync(dir).sort()).toEqual(['opencode.db'])
  })

  it('reads a database opencode holds open, its write-ahead log included', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - HOUR, tok(7, 3))
    try {
      expect(existsSync(`${d.path}-wal`)).toBe(true)
      const r = opencodeUsageReader(() => d.path, () => NOW).read()
      expect(r.state).toBe('read')
      expect(r.records.map((x) => x.in)).toEqual([7])
    } finally {
      d.close()
    }
  })

  it('counts compaction requests, leaves out messages without tokens, and those older than 31 days', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - HOUR, tok(5, 5), 'compaction')
    d.message('ses_a', NOW - HOUR, null)
    d.message('ses_a', NOW - 40 * DAY, tok(9, 9))
    d.message('ses_a', NOW - HOUR, tok(9, 9), 'user')
    d.close()
    expect(opencodeUsageReader(() => d.path, () => NOW).read().records.map((r) => r.in)).toEqual([5])
  })

  it('marks a session whose tokens do not read as numbers, rather than counting it low', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.session('ses_b', '/w/kitchen')
    d.message('ses_a', NOW - HOUR, { input: 'many', output: 1, reasoning: 0, cache: { read: 0, write: 0 } })
    d.message('ses_a', NOW - HOUR, tok(3, 3))
    d.message('ses_b', NOW - HOUR, tok(4, 4))
    d.close()
    const r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect([...r.bad.keys()]).toEqual(['ses_a'])
    expect(r.records.map((x) => x.session)).toEqual(['ses_b'])
  })

  it('fails open: no file is absent, a missing table or column or a broken file is failed, never an error', () => {
    const dir = scratchDir('oc-usage-')
    expect(opencodeUsageReader(() => join(dir, 'none.db'), () => NOW).read().state).toBe('absent')
    expect(opencodeUsageReader(() => null, () => NOW).read().state).toBe('absent')
    const odd = new DatabaseSync(join(dir, 'odd.db'))
    odd.exec('CREATE TABLE session_v2 (id TEXT, directory TEXT); CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, data TEXT)')
    odd.close()
    expect(opencodeUsageReader(() => join(dir, 'odd.db'), () => NOW).read().state).toBe('failed')
    const junk = join(dir, 'junk.db')
    new DatabaseSync(junk).close()
    expect(opencodeUsageReader(() => junk, () => NOW).read().state).toBe('failed')
  })

  it('reads again only when the database or its log changed', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - HOUR, tok(1, 1))
    const reader = opencodeUsageReader(() => d.path, () => NOW)
    try {
      reader.read()
      reader.read()
      expect(reader.queries()).toBe(1)
      d.message('ses_a', NOW - HOUR / 2, tok(2, 2))
      expect(reader.read().records).toHaveLength(2)
      expect(reader.queries()).toBe(2)
    } finally {
      d.close()
    }
  })

  it('sums the day windows and buckets each message by its own time, keyed by folder', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.session('ses_sub', '/w/garden', 'ses_a')
    d.session('ses_b', '/w/kitchen')
    d.message('ses_a', NOW - HOUR, tok(100, 10))
    d.message('ses_sub', NOW - 2 * HOUR, tok(50, 5))
    d.message('ses_b', NOW - 3 * DAY, tok(7, 1))
    d.message('ses_b', NOW - 10 * DAY, tok(1000, 1000))
    d.close()
    const r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(opencodeSummary(r, NOW)).toMatchObject({ today: { in: 150, out: 15 }, week: { in: 157, out: 16 }, chats: 3, counting: false, uncounted: 0 })
    const t = opencodeTimeline(r, NOW - 4 * DAY, NOW, DAY)
    expect(t.projects['/w/garden']).toEqual({ in: [0, 0, 0, 150], out: [0, 0, 0, 15], uncounted: 0 })
    expect(t.projects['/w/kitchen']).toEqual({ in: [0, 7, 0, 0], out: [0, 1, 0, 0], uncounted: 0 })
    expect(t).toMatchObject({ total: { in: 157, out: 16 }, chats: 3, counting: false, uncounted: 0 })
  })

  it('counts a forked session\'s copies of its parent\'s messages once, as opencode\'s own stats do', () => {
    // opencode's projectFork (packages/core/src/session/projector.ts) copies the parent's settled messages into the new
    // session with their original time_created and tokens, and sets session_v2.fork_session_id on the new session
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.db.exec('ALTER TABLE session_v2 ADD COLUMN fork_session_id TEXT')
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - 2 * HOUR, tok(1000, 100))
    d.db.prepare('INSERT INTO session_v2 (id, project_id, parent_id, fork_session_id, slug, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('ses_b', 'p', null, 'ses_a', 'ses_b', '/w/garden', 'SECRET title', NOW - HOUR, NOW)
    d.message('ses_b', NOW - 2 * HOUR, tok(1000, 100))
    d.close()
    let r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(opencodeSummary(r, NOW)).toMatchObject({ today: { in: 1000, out: 100 }, week: { in: 1000, out: 100 }, chats: 1 })
    expect(opencodeTimeline(r, NOW - DAY, NOW, HOUR)).toMatchObject({ total: { in: 1000, out: 100 }, chats: 1 })
    const again = new DatabaseSync(d.path)
    again.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('m-new', 'ses_b', 'assistant', 99, NOW - HOUR / 2, NOW - HOUR / 2, JSON.stringify({ tokens: tok(10, 1), time: { created: NOW - HOUR / 2, completed: NOW - HOUR / 2 } }))
    again.close()
    r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(opencodeSummary(r, NOW)).toMatchObject({ week: { in: 1010, out: 101 }, chats: 2 })
  })

  it('names the folder of every session it counts, however many sessions the database has', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.db.exec('BEGIN')
    for (let i = 0; i < 20000; i++) d.session(`ses_old${i}`, `/w/old${i}`)
    d.db.exec('COMMIT')
    d.session('ses_new', '/w/garden')
    d.message('ses_new', NOW - HOUR, tok(30, 3))
    d.close()
    const r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(opencodeSummary(r, NOW)).toMatchObject({ week: { in: 30, out: 3 }, chats: 1 })
    const t = opencodeTimeline(r, NOW - DAY, NOW, DAY)
    expect(t.projects['/w/garden']).toEqual({ in: [30], out: [3], uncounted: 0 })
    expect(t).toMatchObject({ total: { in: 30, out: 3 }, chats: 1, uncounted: 0 })
  })

  it('says not counted, in the windows and on Home alike, for a message whose session has no folder', () => {
    const dir = scratchDir('oc-usage-')
    const d = makeDb(dir)
    d.session('ses_a', '/w/garden')
    d.message('ses_a', NOW - HOUR, tok(5, 5))
    d.message('ses_gone', NOW - HOUR, tok(7, 7))
    d.close()
    const r = opencodeUsageReader(() => d.path, () => NOW).read()
    expect(opencodeSummary(r, NOW)).toMatchObject({ week: { in: 5, out: 5 }, chats: 1, uncounted: 1 })
    expect(opencodeTimeline(r, NOW - DAY, NOW, DAY)).toMatchObject({ total: { in: 5, out: 5 }, chats: 1, uncounted: 1 })
  })

  it('says not counted in the windows for a failed read and for a marked session', () => {
    const failed = { state: 'failed' as const, folders: new Map(), records: [], bad: new Map<string, number>() }
    expect(opencodeSummary(failed, NOW)).toMatchObject({ chats: 0, uncounted: 1 })
    expect(opencodeTimeline(failed, NOW - DAY, NOW, HOUR)).toMatchObject({ chats: 0, uncounted: 1, projects: {} })
    const absent = { state: 'absent' as const, folders: new Map(), records: [], bad: new Map<string, number>() }
    expect(opencodeSummary(absent, NOW)).toMatchObject({ chats: 0, uncounted: 0 })
    const marked = { state: 'read' as const, folders: new Map([['ses_a', '/w/garden']]), records: [], bad: new Map([['ses_a', NOW - HOUR]]) }
    expect(opencodeTimeline(marked, NOW - DAY, NOW, HOUR).projects['/w/garden']).toMatchObject({ uncounted: 1 })
  })
})
