// Issue #709 — opencode subagent sessions under their parent's card, read from opencode's own
// sessions table (src/opencode-sessions.ts). Retiring deleted sessions moved to #729.
// Every database here is a scratch file shaped like opencode v2.4.5's `session_v2`
// (packages/core/src/session/sql.ts); the real one is never opened.
import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeOpencodeSessionReader, opencodeDbPath, opencodeLinks } from '../src/opencode-sessions.js'
import type { OpencodeSessionReader } from '../src/opencode-sessions.js'
import { openDb, upsertActivity } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { scratchDir } from './scratch.js'

const open: Database.Database[] = []
afterEach(() => {
  for (const db of open.splice(0)) db.close()
})

type Session = { id: string; parent?: string }

// opencode's columns that matter here, plus a few it has that are never read. Like a running
// opencode, the fixture keeps a connection open in WAL mode (the reader reads only then), unless
// `running` is false.
let opencode: Database.Database | null = null
function opencodeDb(sessions: Session[], opts: { table?: string; columns?: string; running?: boolean } = {}): string {
  const file = join(scratchDir('ai709-opencode-db-'), 'opencode.db')
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  const table = opts.table ?? 'session_v2'
  db.exec(`CREATE TABLE ${table} (${opts.columns ?? 'id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, directory TEXT NOT NULL, title TEXT, time_created INTEGER, time_updated INTEGER'})`)
  if (!opts.columns) {
    const insert = db.prepare(`INSERT INTO ${table} (id, project_id, parent_id, directory, title, time_created, time_updated) VALUES (?, 'p', ?, '/w', 'secret title', 1, 1)`)
    for (const s of sessions) insert.run(s.id, s.parent ?? null)
  }
  if (opts.running === false) db.close()
  else {
    open.push(db)
    opencode = db
  }
  return file
}

const FAMILY: Session[] = [
  { id: 'ses_parent' },
  { id: 'ses_child', parent: 'ses_parent' },
  { id: 'ses_grandchild', parent: 'ses_child' },
  { id: 'ses_hidden_child', parent: 'ses_parent' },
  { id: 'ses_deep', parent: 'ses_hidden_child' },
  { id: 'ses_root' },
]

const fixtureReader = (): OpencodeSessionReader => {
  const file = opencodeDb(FAMILY)
  return makeOpencodeSessionReader(() => file)
}

const row = (session: string, host: string | undefined, started_at = '2026-12-06T10:00:00.000Z', agent = 'opencode') =>
  ({ session, agent, started_at, ...(host === undefined ? {} : { host_session: host }) })

describe('opencode database path (opencode v2.4.5 global-roots.ts, database-path.ts)', () => {
  it('follows XDG_DATA_HOME, then ~/.local/share, and OPENCODE_DB against that root', () => {
    expect(opencodeDbPath({}, '/h')).toBe('/h/.local/share/opencode/opencode.db')
    expect(opencodeDbPath({ XDG_DATA_HOME: '' }, '/h')).toBe('/h/.local/share/opencode/opencode.db')
    expect(opencodeDbPath({ XDG_DATA_HOME: '/x' }, '/h')).toBe('/x/opencode/opencode.db')
    expect(opencodeDbPath({ XDG_DATA_HOME: '/x', OPENCODE_DB: 'other.db' }, '/h')).toBe('/x/opencode/other.db')
    expect(opencodeDbPath({ OPENCODE_DB: '/abs/o.db' }, '/h')).toBe('/abs/o.db')
    expect(opencodeDbPath({ OPENCODE_DB: ':memory:' }, '/h')).toBeNull()
    expect(opencodeDbPath({}, '')).toBeNull()
  })
})

describe('reading opencode\'s sessions table (#709)', () => {
  it('maps each session to its parent, walking up past sessions it was not asked about', () => {
    const read = fixtureReader()
    const parents = read(['ses_child', 'ses_deep', 'ses_root', 'ses_gone'])!
    expect(Object.fromEntries(parents)).toEqual({
      ses_child: 'ses_parent',
      ses_parent: null,
      ses_deep: 'ses_hidden_child',
      ses_hidden_child: 'ses_parent',
      ses_root: null,
    })
  })

  it('needs only id and parent_id', () => {
    const file = opencodeDb([], { columns: 'id TEXT PRIMARY KEY, parent_id TEXT' })
    opencode!.prepare('INSERT INTO session_v2 (id, parent_id) VALUES (?, ?), (?, ?)').run('a', null, 'b', 'a')
    expect(Object.fromEntries(makeOpencodeSessionReader(() => file)(['b'])!)).toEqual({ b: 'a', a: null })
  })

  it.each([
    ['no file', () => join(scratchDir('ai709-none-'), 'opencode.db')],
    ['no path', () => null],
    ['no session_v2 table', () => opencodeDb(FAMILY, { table: 'session' })],
    ['no parent_id column', () => opencodeDb([], { columns: 'id TEXT PRIMARY KEY, parent TEXT' })],
    ['opencode not running (no WAL file, which a read would create)', () => opencodeDb(FAMILY, { running: false })],
    ['a file that is not SQLite', () => {
      const file = join(scratchDir('ai709-junk-'), 'opencode.db')
      writeFileSync(file, 'not a database at all, just text')
      writeFileSync(`${file}-wal`, '')
      writeFileSync(`${file}-shm`, '')
      return file
    }],
  ])('answers null for %s, without throwing', (_label, path) => {
    const file = path()
    const read = makeOpencodeSessionReader(() => file)
    expect(read(['ses_child'])).toBeNull()
    expect(opencodeLinks([row('s-child', 'ses_child'), row('s-parent', 'ses_parent')], read)).toEqual(new Map())
  })

  it('creates nothing in opencode\'s folder when opencode is not running', () => {
    const file = opencodeDb(FAMILY, { running: false })
    expect(makeOpencodeSessionReader(() => file)(['ses_child'])).toBeNull()
    expect(readdirSync(dirname(file))).toEqual(['opencode.db'])
  })

  // review of #728: a read-only open in a writable folder can create a missing -shm
  it('reads nothing, and creates no shared-memory file, when the WAL is there but the -shm is not', () => {
    const file = opencodeDb(FAMILY, { running: false })
    writeFileSync(`${file}-wal`, '')
    expect(makeOpencodeSessionReader(() => file)(['ses_child'])).toBeNull()
    expect(readdirSync(dirname(file)).sort()).toEqual(['opencode.db', 'opencode.db-wal'])
  })

  it('answers null while opencode holds the database locked, quickly and without throwing', () => {
    const file = opencodeDb(FAMILY)
    const writer = opencode!
    writer.pragma('locking_mode = EXCLUSIVE')
    writer.prepare(`UPDATE session_v2 SET title = 'held' WHERE id = 'ses_root'`).run() // takes and keeps the lock
    const read = makeOpencodeSessionReader(() => file)
    const started = Date.now()
    expect(read(['ses_child'])).toBeNull()
    expect(Date.now() - started).toBeLessThan(2000)
    expect(opencodeLinks([row('s-child', 'ses_child'), row('s-parent', 'ses_parent')], read)).toEqual(new Map())
  })

  it('keeps an answer while the database is unchanged, and reads again after a write', () => {
    const file = opencodeDb(FAMILY)
    const read = makeOpencodeSessionReader(() => file)
    const first = read(['ses_child'])
    expect(read(['ses_child'])).toBe(first)
    opencode!.prepare(`UPDATE session_v2 SET parent_id = 'ses_root' WHERE id = 'ses_child'`).run()
    const second = read(['ses_child'])
    expect(second).not.toBe(first)
    expect(second?.get('ses_child')).toBe('ses_root')
  })
})

describe('opencodeLinks (#709)', () => {
  const read = fixtureReader

  it('puts a child under its parent, a grandchild under the top card, and leaves a root alone', () => {
    const parentOf = opencodeLinks([
      row('s-parent', 'ses_parent'),
      row('s-child', 'ses_child'),
      row('s-grandchild', 'ses_grandchild'),
      row('s-deep', 'ses_deep'),
      row('s-root', 'ses_root'),
      row('s-unknown', 'ses_not_in_table'),
      row('s-claude', undefined, undefined, 'claude-code'),
    ], read())
    expect(Object.fromEntries(parentOf)).toEqual({ 's-child': 's-parent', 's-grandchild': 's-parent', 's-deep': 's-parent' })
  })

  it('leaves a child its own card when its parent has no row', () => {
    expect(opencodeLinks([row('s-child', 'ses_child')], read()).size).toBe(0)
  })
})

describe('/api/activity links subagent sessions to their parent card (#709)', () => {
  function inbox(): Database.Database {
    const db = openDb(join(scratchDir('ai709-inbox-'), 'inbox.db'))
    open.push(db)
    return db
  }
  const present = (db: Database.Database, session: string, host?: string, doing = 'open') =>
    upsertActivity(db, { session, project: 'alpha', stream: 'main', agent: 'opencode', doing, idle: doing === 'open', ...(host ? { host_session: host } : {}), receives_messages: true })

  async function activity(app: ReturnType<typeof createViewer>): Promise<Array<Record<string, unknown>>> {
    return await (await app.request('/api/activity')).json() as Array<Record<string, unknown>>
  }

  it('names the parent card on a child row, and leaves every other row, an unknown session\'s included, as it was', async () => {
    const db = inbox()
    present(db, 's-parent', 'ses_parent', 'Porting the importer')
    present(db, 's-child', 'ses_child', 'Reading the schema')
    present(db, 's-unknown', 'ses_not_in_table', 'Other work')
    present(db, 's-process')
    const app = createViewer(db, { opencodeSessions: fixtureReader() })

    const rows = await activity(app)
    const by = Object.fromEntries(rows.map((r) => [r.session, r]))
    expect(Object.keys(by).sort()).toEqual(['s-child', 's-parent', 's-process', 's-unknown'])
    expect(by['s-child']).toMatchObject({ parent_session: 's-parent', doing: 'Reading the schema' })
    for (const session of ['s-parent', 's-process', 's-unknown']) expect(by[session]).not.toHaveProperty('parent_session')
    expect(by['s-unknown']).toMatchObject({ doing: 'Other work' })
  })

  it('a guest gets the parent link too, and no host session', async () => {
    const db = inbox()
    present(db, 's-parent', 'ses_parent')
    present(db, 's-child', 'ses_child')
    const app = createViewer(db, { scope: ['alpha'], opencodeSessions: fixtureReader() })
    const rows = await activity(app)
    expect(rows.find((r) => r.session === 's-child')).toMatchObject({ parent_session: 's-parent' })
    expect(rows.every((r) => !('host_session' in r))).toBe(true)
  })

  it.each([
    ['no reader', undefined],
    ['a reader that fails', makeOpencodeSessionReader(() => join(scratchDir('ai709-missing-'), 'opencode.db'))],
    ['a reader that throws', (() => { throw new Error('boom') }) as OpencodeSessionReader],
  ])('with %s, every row is its own card', async (_label, reader) => {
    const db = inbox()
    present(db, 's-parent', 'ses_parent')
    present(db, 's-child', 'ses_child')
    const app = createViewer(db, reader ? { opencodeSessions: reader } : {})
    const rows = await activity(app)
    expect(rows.map((r) => r.session).sort()).toEqual(['s-child', 's-parent'])
    expect(rows.some((r) => 'parent_session' in r)).toBe(false)
  })
})
