// The shared location's tables and store functions (spec §4, piece (a)): its one settings row, a copy
// per real path and a link per card path, and what each event does to them. Every case runs on a
// fresh scratch hub; "no write" is total_changes() unchanged.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  archiveBoard, chooseSharedProjects, claimSharedLease, clearSharedAccount, dismissItem, findBoard, getSharedLocation, insertItem,
  listDueSharedCopies, listSharedCandidates, listSharedFiles, listSharedFilesFor, listSharedRecheck, openDb, pruneSharedLinks,
  recordSharedCard, resetSharedUploading, setSharedConnection, setSharedFolders, sharedCounts, sharedNameTaken, takeSharedDayToken,
  updateSharedCopy, upsertBoard,
} from '../src/store.js'
import type { SharedCopy } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const T = '2026-11-30T12:00:00.000Z'
let db: Database.Database
let dir: string

beforeEach(() => {
  dir = scratchDir('shared-store-')
  db = openDb(join(dir, 'inbox.db'))
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

const changes = (): number => db.prepare('SELECT total_changes()').pluck().get() as number
const copy = (real: string): SharedCopy | undefined => db.prepare('SELECT * FROM shared_copies WHERE real_path = ?').get(real) as SharedCopy | undefined
const links = (): unknown[] => db.prepare('SELECT kind, entity_id, path, project, real_path FROM shared_links ORDER BY rowid').all()
const record = (id: string, project: string, paths: string[], kind: 'item' | 'row' = 'item') =>
  recordSharedCard(db, kind, id, project, paths.map((p) => ({ path: p, real_path: `/real${p}` })), T)
const item = (project: string, extra: Partial<Parameters<typeof insertItem>[1]> = {}) =>
  insertItem(db, { project, stream: '', agent: 'claude', kind: 'note', title: `note in ${project}`, ...extra })

describe('the tables', () => {
  it('a fresh hub has the one disconnected settings row, with nothing chosen', () => {
    const s = getSharedLocation(db)
    expect(s).toMatchObject({
      state: 'disconnected', account_id: null, account_email: null, root_id: null, root_link: null, folders: {},
      projects_all: false, projects: [], day: null, day_count: 0, day_bytes: 0, lease_owner: null, lease_until: null,
    })
    expect(typeof s.updated_at).toBe('string')
    const indexes = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'shared_links'`).pluck().all()
    expect(indexes).toContain('shared_links_real_path')
    expect(() => db.prepare(`INSERT INTO shared_location (id, updated_at) VALUES (2, 'x')`).run()).toThrow()
  })

  it('an existing hub gains them, and opening again keeps the row as it was', () => {
    const old = join(dir, 'old.db')
    const raw = new Database(old)
    raw.exec(readFileSync(new URL('./fixtures/v1.3.1-schema.sql', import.meta.url), 'utf8'))
    raw.close()
    const hub = openDb(old)
    setSharedConnection(hub, { state: 'connected', account_id: 'perm-1' })
    const before = getSharedLocation(hub)
    hub.close()
    const again = openDb(old)
    expect(getSharedLocation(again)).toEqual(before)
    expect(again.prepare('SELECT COUNT(*) FROM shared_location').pluck().get()).toBe(1)
    again.close()
  })
})

describe('the sign-in and folders', () => {
  it('records a connection and the folders, and a disconnect forgets Google but keeps projects and the day', () => {
    setSharedConnection(db, { state: 'connected', account_id: 'perm-1', account_email: 'owner@example.com' })
    setSharedFolders(db, { root_id: 'root', root_link: 'https://drive.google.com/drive/folders/root', folders: { app: 'f1' } })
    setSharedConnection(db, { state: 'needs_reconnect' })
    chooseSharedProjects(db, { all: false, names: ['app'] })
    expect(takeSharedDayToken(db, '2026-11-30', 10)).toBe(true)
    record('i1', 'app', ['/a.md'])
    expect(getSharedLocation(db)).toMatchObject({
      state: 'needs_reconnect', account_id: 'perm-1', account_email: 'owner@example.com', root_id: 'root', folders: { app: 'f1' },
    })
    clearSharedAccount(db)
    expect(getSharedLocation(db)).toMatchObject({
      state: 'disconnected', account_id: null, account_email: null, root_id: null, root_link: null, folders: {},
      projects_all: false, projects: ['app'], day: '2026-11-30', day_count: 1, day_bytes: 10,
    })
    expect(links()).toEqual([])
    expect(db.prepare('SELECT COUNT(*) FROM shared_copies').pluck().get()).toBe(0)
  })
})

describe('a card scanned, changed, closed, deleted', () => {
  beforeEach(() => chooseSharedProjects(db, { all: false, names: ['app', 'web'] }))

  it('makes its links equal its list, a waiting copy per new real path, and writes nothing the second time', () => {
    record('i1', 'app', ['/a.md', '/b.md'])
    expect(links()).toEqual([
      { kind: 'item', entity_id: 'i1', path: '/a.md', project: 'app', real_path: '/real/a.md' },
      { kind: 'item', entity_id: 'i1', path: '/b.md', project: 'app', real_path: '/real/b.md' },
    ])
    expect(copy('/real/a.md')).toMatchObject({ project: 'app', state: 'waiting', attempts: 0, remote_id: null, updated_at: T })
    const n = changes()
    record('i1', 'app', ['/a.md', '/b.md'])
    expect(changes()).toBe(n)
  })

  it('drops a path no longer named: its copy goes unless Drive already holds it', () => {
    record('i1', 'app', ['/a.md', '/b.md', '/c.md'])
    expect(updateSharedCopy(db, '/real/b.md', 'waiting', { remote_id: 'drive-b' })).toBe(true)
    record('i1', 'app', ['/a.md', '/d.md'])
    expect(links()).toHaveLength(2)
    expect(copy('/real/c.md')).toBeUndefined()
    expect(copy('/real/b.md')).toMatchObject({ remote_id: 'drive-b' })
    expect(copy('/real/d.md')).toMatchObject({ state: 'waiting' })
  })

  it('two cards naming one file make two links, one copy, in the first project', () => {
    record('i1', 'app', ['/a.md'])
    record('r1', 'web', ['/a.md'], 'row')
    expect(links()).toHaveLength(2)
    expect(copy('/real/a.md')).toMatchObject({ project: 'app' })
    expect(db.prepare('SELECT COUNT(*) FROM shared_copies').pluck().get()).toBe(1)
  })

  it('a copy no card of its own project names any more moves to a project that still names it, until Drive holds it', () => {
    record('i1', 'app', ['/a.md', '/b.md'])
    record('r1', 'web', ['/a.md', '/b.md'], 'row')
    updateSharedCopy(db, '/real/b.md', 'waiting', { remote_id: 'drive-b' })
    chooseSharedProjects(db, { all: false, names: ['web'] })
    expect(copy('/real/a.md')).toMatchObject({ project: 'web' })
    expect(copy('/real/b.md')).toMatchObject({ project: 'app' })
  })

  it('a closed card keeps its links; a deleted item or row, or a project turned off, loses them', () => {
    const open = item('app')
    const closed = item('app')
    const gone = item('app')
    upsertBoard(db, { project: 'web', stream: '', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial' }, { label: 'two', status: 'partial' }] })
    const [one, two] = db.prepare(`SELECT id FROM board_rows ORDER BY position`).pluck().all() as string[]
    record(open, 'app', ['/open.md'])
    record(closed, 'app', ['/closed.md'])
    record(gone, 'app', ['/gone.md'])
    record(one!, 'web', ['/one.md'], 'row')
    record(two!, 'web', ['/two.md'], 'row')
    dismissItem(db, closed)
    const n = changes()
    pruneSharedLinks(db)
    expect(changes()).toBe(n)
    db.prepare('DELETE FROM items WHERE id = ?').run(gone)
    upsertBoard(db, { project: 'web', stream: '', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial', revision: 1 }], expectedVersion: findBoard(db, 'web', 'Plan')!.revision })
    pruneSharedLinks(db)
    expect(links().map((l) => (l as { path: string }).path)).toEqual(['/open.md', '/closed.md', '/one.md'])
    expect(copy('/real/gone.md')).toBeUndefined()
    expect(copy('/real/two.md')).toBeUndefined()
    const before = changes()
    chooseSharedProjects(db, { all: false, names: ['web', 'app'] })
    chooseSharedProjects(db, { all: false, names: ['app', 'web'] })
    expect(changes()).toBe(before)
    chooseSharedProjects(db, { all: false, names: ['web'] })
    expect(links().map((l) => (l as { path: string }).path)).toEqual(['/one.md'])
    chooseSharedProjects(db, { all: true, names: [] })
    record(open, 'app', ['/open.md'])
    expect(links()).toHaveLength(2)
  })
})

describe('the lease and the day', () => {
  it('a lease is taken when free, held by its owner, refused to another until it expires', () => {
    expect(claimSharedLease(db, 'a', 1000, 300_000)).toBe('taken')
    expect(claimSharedLease(db, 'a', 2000, 300_000)).toBe('held')
    expect(getSharedLocation(db)).toMatchObject({ lease_owner: 'a', lease_until: 302_000 })
    expect(claimSharedLease(db, 'b', 301_999, 300_000)).toBe('refused')
    expect(claimSharedLease(db, 'b', 302_000, 300_000)).toBe('taken')
    expect(claimSharedLease(db, 'a', 302_001, 300_000)).toBe('refused')
  })

  it('a day allows 300 uploads and 500 MB, and a new day starts again', () => {
    for (let n = 0; n < 300; n += 1) expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(true)
    const n = changes()
    expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(false)
    expect(changes()).toBe(n)
    expect(takeSharedDayToken(db, '2026-12-01', 524_288_000)).toBe(true)
    expect(takeSharedDayToken(db, '2026-12-01', 1)).toBe(false)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-12-01', day_count: 1, day_bytes: 524_288_000 })
    expect(takeSharedDayToken(db, '2026-12-02', 524_288_001)).toBe(false)
    expect(takeSharedDayToken(db, '2026-12-02', 100)).toBe(true)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-12-02', day_count: 1, day_bytes: 100 })
  })
})

describe('the copies', () => {
  beforeEach(() => chooseSharedProjects(db, { all: false, names: ['app'] }))

  it('lists due waiting and failed copies with a link, oldest first, and moves one only from the expected state', () => {
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md', '/e.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { updated_at: '2026-11-30T12:00:05.000Z' })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'failed', reason: 'offline', next_try_at: 5000, updated_at: '2026-11-30T11:00:00.000Z' })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'failed', reason: 'offline', next_try_at: 9000 })
    updateSharedCopy(db, '/real/d.md', 'waiting', { state: 'uploading' })
    updateSharedCopy(db, '/real/e.md', 'waiting', { remote_id: 'drive-e' })
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md'])
    expect(listDueSharedCopies(db, 5000, 5).map((c) => c.real_path)).toEqual(['/real/b.md', '/real/a.md'])
    expect(listDueSharedCopies(db, 5000, 1).map((c) => c.real_path)).toEqual(['/real/b.md'])
    const n = changes()
    expect(updateSharedCopy(db, '/real/a.md', 'uploading', { state: 'shared' })).toBe(false)
    expect(changes()).toBe(n)
    expect(sharedNameTaken(db, 'app', 'a.md')).toBe(false)
    updateSharedCopy(db, '/real/a.md', 'waiting', { name: 'a.md' })
    expect(sharedNameTaken(db, 'app', 'a.md')).toBe(true)
    expect(sharedNameTaken(db, 'web', 'a.md')).toBe(false)
  })

  it('rechecks shared copies sent in the window, and resets uploads left behind', () => {
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'shared', sent_at: 1000 })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'shared', sent_at: 5000 })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'shared', sent_at: 9000 })
    expect(listSharedRecheck(db, 5000, 1000).map((c) => c.real_path)).toEqual(['/real/a.md', '/real/b.md'])
    updateSharedCopy(db, '/real/c.md', 'shared', { state: 'uploading', updated_at: '2026-11-30T11:00:00.000Z' })
    updateSharedCopy(db, '/real/d.md', 'waiting', { state: 'uploading', updated_at: '2026-11-30T11:59:00.000Z' })
    // a takeover resets every upload, however recent, and nothing else; the row keeps its place in the queue
    expect(resetSharedUploading(db)).toBe(2)
    expect(copy('/real/c.md')).toMatchObject({ state: 'waiting', updated_at: '2026-11-30T11:00:00.000Z' })
    expect(copy('/real/d.md')).toMatchObject({ state: 'waiting', updated_at: '2026-11-30T11:59:00.000Z' })
    expect(copy('/real/a.md')!.state).toBe('shared')
    expect(resetSharedUploading(db)).toBe(0)
  })

  it('counts and lists copies by their links; needs_reconnect shows only on waiting ones while it lasts', () => {
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md'])
    record('r1', 'app', ['/a.md'], 'row')
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'shared', link: 'https://drive.google.com/file/d/a/view' })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'failed', reason: 'too_large' })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'uploading' })
    expect(sharedCounts(db)).toEqual({ shared: 1, waiting: 2, failed: 1, failures: [{ reason: 'too_large', count: 1 }] })
    const link = 'https://drive.google.com/file/d/a/view'
    expect(listSharedFiles(db, 3)).toEqual({
      files: [
        { kind: 'row', id: 'r1', path: '/a.md', state: 'shared', link },
        { kind: 'item', id: 'i1', path: '/d.md', state: 'waiting' },
        { kind: 'item', id: 'i1', path: '/c.md', state: 'uploading' },
      ],
      more: 2,
    })
    setSharedConnection(db, { state: 'needs_reconnect' })
    expect(listSharedFilesFor(db, 'item', ['i1', 'none'])).toEqual(new Map([['i1', [
      { path: '/a.md', state: 'shared', link },
      { path: '/b.md', state: 'failed', reason: 'too_large' },
      { path: '/c.md', state: 'uploading', reason: 'needs_reconnect' },
      { path: '/d.md', state: 'waiting', reason: 'needs_reconnect' },
    ]]]))
    expect(listSharedFilesFor(db, 'row', ['r1']).get('r1')).toEqual([{ path: '/a.md', state: 'shared', link }])
  })
})

describe('the cards scanned', () => {
  it('open items and rows of active plans of chosen projects, never a hook’s item or a reserved project', () => {
    const ids = { app: item('app'), hook: item('app', { agent: 'hook', kind: 'question' }), closed: item('app'), other: item('web'), sessions: item('@sessions') }
    dismissItem(db, ids.closed)
    upsertBoard(db, { project: 'app', stream: '', agent: 'claude', title: 'Active', rows: [{ label: 'one', status: 'partial' }], repoRoot: '/Users/owner/dev/app' })
    upsertBoard(db, { project: 'app', stream: '', agent: 'claude', title: 'Old', rows: [{ label: 'old', status: 'partial' }] })
    const old = findBoard(db, 'app', 'Old')!
    archiveBoard(db, old.id, old.revision)
    expect(listSharedCandidates(db)).toEqual({ items: [], rows: [] })
    chooseSharedProjects(db, { all: false, names: ['app', '@sessions'] })
    const some = listSharedCandidates(db)
    expect(some.items.map((i) => i.id)).toEqual([ids.app])
    expect(some.items[0]!.options).toBeNull()
    expect(some.rows.map((r) => [r.row.label, r.board.title, r.board.repo_root])).toEqual([['one', 'Active', '/Users/owner/dev/app']])
    chooseSharedProjects(db, { all: true, names: [] })
    expect(listSharedCandidates(db).items.map((i) => i.id)).toEqual([ids.app, ids.other])
  })
})
