// The shared location's tables and store functions (spec §4, piece (a)): its one settings row, a copy
// per real path and a link per card path, and what each event does to them. Every case runs on a
// fresh scratch hub; "no write" is total_changes() unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  archiveBoard, chooseSharedProjects, claimSharedLease, clearSharedAccount, dismissItem, findBoard, getSharedLocation, insertItem,
  listDueSharedCopies, listSharedCandidates, resolveItem, startSharedUpload, listSharedFiles, listSharedFilesFor, listSharedRecheck, openDb,
  recordSharedCards, setSharedConnection, setSharedFolders, sharedCounts, sharedDayLeft, sharedNameTaken, takeSharedDayToken,
  updateSharedCopy, upsertBoard, upsertPerson, listArchivedSummary, listBoards, listItemsPage, listIssueEntities, listLinkTargets, listSourceLinks, upsertSourceLink,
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
  recordSharedCards(db, [{ kind, id, project, links: paths.map((p) => ({ path: p, real_path: `/real${p}` })) }], T)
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
    recordSharedCards(db, [], T, { prune: true })
    expect(changes()).toBe(n)
    db.prepare('DELETE FROM items WHERE id = ?').run(gone)
    upsertBoard(db, { project: 'web', stream: '', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial', revision: 1 }], expectedVersion: findBoard(db, 'web', 'Plan')!.revision })
    recordSharedCards(db, [], T, { prune: true })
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

  it('an owner’s own lease, expired or not, is held and resets nothing; only taking a free lease or another owner’s expired one resets every upload', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    record('i1', 'app', ['/a.md', '/b.md', '/c.md'])
    const uploading = () => db.prepare(`SELECT real_path FROM shared_copies WHERE state = 'uploading' ORDER BY real_path`).pluck().all()
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'uploading', updated_at: '2026-11-30T11:00:00.000Z' })
    expect(claimSharedLease(db, 'a', 1000, 300_000)).toBe('taken')
    // a free lease: every upload belonged to a job that is gone; the row keeps its place in the queue
    expect(copy('/real/a.md')).toMatchObject({ state: 'waiting', updated_at: '2026-11-30T11:00:00.000Z' })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'uploading' })
    // its own lease long expired (a Mac asleep during an upload): held, and its upload is not reset
    expect(claimSharedLease(db, 'a', 10_000_000, 300_000)).toBe('held')
    expect(uploading()).toEqual(['/real/b.md'])
    expect(getSharedLocation(db)).toMatchObject({ lease_owner: 'a', lease_until: 10_300_000 })
    expect(claimSharedLease(db, 'b', 10_299_999, 300_000)).toBe('refused')
    expect(uploading()).toEqual(['/real/b.md'])
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'uploading' })
    expect(claimSharedLease(db, 'b', 10_300_000, 300_000)).toBe('taken')
    expect(uploading()).toEqual([])
    expect(copy('/real/a.md')!.state).toBe('waiting')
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

  it('an earlier day (a clock set back, a time zone moved west) keeps counting against the stored day', () => {
    for (let n = 0; n < 300; n += 1) expect(takeSharedDayToken(db, '2026-12-01', 1)).toBe(true)
    expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(false)
    expect(takeSharedDayToken(db, '2026-12-01', 1)).toBe(false)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-12-01', day_count: 300, day_bytes: 300 })
    expect(takeSharedDayToken(db, '2026-12-02', 1)).toBe(true)
    expect(takeSharedDayToken(db, '2026-12-01', 5)).toBe(true)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-12-02', day_count: 2, day_bytes: 6 })
  })

  it('a stored day more than one day ahead (a clock that was once ahead) starts the counts over; one day ahead keeps counting', () => {
    for (let n = 0; n < 300; n += 1) expect(takeSharedDayToken(db, '2099-01-01', 1)).toBe(true)
    expect(sharedDayLeft(db, '2026-11-30')).toEqual({ files: 300, bytes: 524_288_000 })
    expect(takeSharedDayToken(db, '2026-11-30', 7)).toBe(true)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-11-30', day_count: 1, day_bytes: 7 })
    for (let n = 1; n < 300; n += 1) expect(takeSharedDayToken(db, '2026-12-01', 1)).toBe(true)
    expect(sharedDayLeft(db, '2026-11-30')).toEqual({ files: 1, bytes: 524_288_000 - 299 })
    expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(true)
    expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(false)
    expect(getSharedLocation(db)).toMatchObject({ day: '2026-12-01', day_count: 300 })
    expect(sharedDayLeft(db, '2026-11-29')).toEqual({ files: 300, bytes: 524_288_000 })
  })
})

describe('the copies', () => {
  beforeEach(() => chooseSharedProjects(db, { all: false, names: ['app'] }))

  it('lists due waiting and failed copies with a link, oldest first, and moves one only from the expected state', () => {
    // an open card names them: only an open card's links are listed, started and rechecked
    const i1 = item('app')
    record(i1, 'app', ['/a.md', '/b.md', '/c.md', '/d.md', '/e.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { updated_at: '2026-11-30T12:00:05.000Z' })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'failed', reason: 'offline', next_try_at: 5000, updated_at: '2026-11-30T11:00:00.000Z' })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'failed', reason: 'offline', next_try_at: 9000 })
    updateSharedCopy(db, '/real/d.md', 'waiting', { state: 'uploading' })
    updateSharedCopy(db, '/real/e.md', 'waiting', { remote_id: 'drive-e' })
    record(i1, 'app', ['/a.md', '/b.md', '/c.md', '/d.md'])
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

  it('rechecks shared copies sent in the window', () => {
    const i1 = item('app')
    record(i1, 'app', ['/a.md', '/b.md', '/c.md', '/d.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'shared', sent_at: 1000 })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'shared', sent_at: 5000 })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'shared', sent_at: 9000 })
    expect(listSharedRecheck(db, 5000, 1000).map((c) => c.real_path)).toEqual(['/real/a.md', '/real/b.md'])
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

describe('what the first tests left loose (the checkers’ surviving mutants)', () => {
  const OLD = '2000-01-01T00:00:00.000Z'
  const stampOld = () => db.prepare(`UPDATE shared_location SET updated_at = ?`).run(OLD)

  it('stamps updated_at on a sign-in, a projects choice and a disconnect, and stores each folder field', () => {
    stampOld()
    setSharedConnection(db, { state: 'connected' })
    expect(getSharedLocation(db).updated_at).not.toBe(OLD)
    stampOld()
    chooseSharedProjects(db, { all: false, names: ['app', 'app', 'web'] })
    expect(getSharedLocation(db)).toMatchObject({ projects: ['app', 'web'] })
    expect(getSharedLocation(db).updated_at).not.toBe(OLD)
    setSharedFolders(db, { root_id: 'r1', root_link: 'https://drive.google.com/drive/folders/r1', folders: { app: 'f1' } })
    setSharedFolders(db, { root_id: 'r2', root_link: 'https://drive.google.com/drive/folders/r2', folders: {} })
    expect(getSharedLocation(db)).toMatchObject({ root_id: 'r2', root_link: 'https://drive.google.com/drive/folders/r2', folders: {} })
    stampOld()
    clearSharedAccount(db)
    expect(getSharedLocation(db).updated_at).not.toBe(OLD)
  })

  it('moves a copy to the oldest remaining link’s project with no name, never an uploading one; an uploading copy with no link left stays until its upload ends', () => {
    chooseSharedProjects(db, { all: false, names: ['app', 'web', 'ops'] })
    record('i1', 'app', ['/a.md', '/u.md', '/gone.md'])
    record('r1', 'web', ['/a.md', '/u.md'], 'row')
    record('i2', 'ops', ['/a.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { name: 'a.md' })
    updateSharedCopy(db, '/real/u.md', 'waiting', { state: 'uploading' })
    updateSharedCopy(db, '/real/gone.md', 'waiting', { state: 'uploading' })
    chooseSharedProjects(db, { all: false, names: ['web', 'ops'] })
    expect(copy('/real/a.md')).toMatchObject({ project: 'web', name: null })
    expect(copy('/real/u.md')).toMatchObject({ project: 'app', state: 'uploading' })
    // no link left and no Drive id: deleted, but not while its upload runs; the next pass after it ends
    expect(copy('/real/gone.md')).toMatchObject({ state: 'uploading' })
    updateSharedCopy(db, '/real/gone.md', 'uploading', { state: 'failed', reason: 'offline' })
    recordSharedCards(db, [], T, { prune: true })
    expect(copy('/real/gone.md')).toBeUndefined()
    // one that ended with a Drive id stays, so a card naming it again replaces that Drive file
    record('i3', 'web', ['/kept.md'])
    updateSharedCopy(db, '/real/kept.md', 'waiting', { state: 'uploading' })
    chooseSharedProjects(db, { all: false, names: ['ops'] })
    updateSharedCopy(db, '/real/kept.md', 'uploading', { state: 'shared', remote_id: 'd-kept' })
    recordSharedCards(db, [], T, { prune: true })
    expect(copy('/real/kept.md')).toMatchObject({ state: 'shared', remote_id: 'd-kept' })
  })

  it('a card path that now leads elsewhere, or a card moved to another project, updates its link', () => {
    record('i1', 'app', ['/a.md'])
    recordSharedCards(db, [{ kind: 'item', id: 'i1', project: 'app', links: [{ path: '/a.md', real_path: '/real/elsewhere.md' }] }], T)
    expect(links()).toEqual([{ kind: 'item', entity_id: 'i1', path: '/a.md', project: 'app', real_path: '/real/elsewhere.md' }])
    expect(copy('/real/a.md')).toBeUndefined()
    expect(copy('/real/elsewhere.md')).toMatchObject({ state: 'waiting' })
    chooseSharedProjects(db, { all: true, names: [] })
    recordSharedCards(db, [{ kind: 'item', id: 'i1', project: 'web', links: [{ path: '/a.md', real_path: '/real/elsewhere.md' }] }], T)
    expect(links()).toEqual([{ kind: 'item', entity_id: 'i1', path: '/a.md', project: 'web', real_path: '/real/elsewhere.md' }])
  })

  it('an item and a row with the same id keep their own links and views', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    record('same', 'app', ['/i.md', '/both.md'])
    record('same', 'web', ['/r.md', '/both.md'], 'row')
    expect(links()).toHaveLength(4)
    expect(listSharedFilesFor(db, 'row', ['same']).get('same')).toEqual([{ path: '/r.md', state: 'waiting' }, { path: '/both.md', state: 'waiting' }])
    expect(listSharedFilesFor(db, 'item', ['same']).get('same')).toEqual([{ path: '/i.md', state: 'waiting' }, { path: '/both.md', state: 'waiting' }])
  })

  it('a full pass drops the links of a project turned off by any writer', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    const open = item('app')
    record(open, 'app', ['/a.md'])
    db.prepare(`UPDATE shared_location SET projects = '[]'`).run()
    recordSharedCards(db, [], T, { prune: true })
    expect(links()).toEqual([])
  })

  it('orders due copies by path when they waited as long, and lists them by link order and time', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    const i1 = item('app')
    record(i1, 'app', ['/b.md', '/a.md'])
    expect(listDueSharedCopies(db, 0, 5).map((c) => c.real_path)).toEqual(['/real/a.md', '/real/b.md'])
    expect(listSharedFilesFor(db, 'item', [i1]).get(i1)!.map((f) => f.path)).toEqual(['/b.md', '/a.md'])
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'shared', sent_at: 1000 })
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'shared', sent_at: 2000 })
    expect(listSharedRecheck(db, 5000, 0).map((c) => c.real_path)).toEqual(['/real/b.md', '/real/a.md'])
    updateSharedCopy(db, '/real/b.md', 'shared', { sent_at: 3000 })
    expect(listSharedRecheck(db, 5000, 0).map((c) => c.real_path)).toEqual(['/real/a.md', '/real/b.md'])
  })

  it('clears a column with null and writes attempts', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    record('i1', 'app', ['/a.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { remote_id: 'd1', link: 'https://drive.google.com/file/d/d1/view', attempts: 3 })
    expect(copy('/real/a.md')).toMatchObject({ remote_id: 'd1', attempts: 3 })
    updateSharedCopy(db, '/real/a.md', 'waiting', { remote_id: null, link: null })
    expect(copy('/real/a.md')).toMatchObject({ remote_id: null, link: null, attempts: 3 })
  })

  it('rechecks only shared copies a card of a project turned on still names', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    const i1 = item('app')
    record(i1, 'app', ['/a.md', '/b.md', '/c.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { sent_at: 1000 })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'shared', sent_at: 1000, remote_id: 'd-b' })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'shared', sent_at: 1000 })
    // a waits, and no card names b any more (Drive holds it, so it is kept)
    record(i1, 'app', ['/a.md', '/c.md'])
    expect(copy('/real/b.md')).toBeDefined()
    expect(listSharedRecheck(db, 5000, 0).map((c) => c.real_path)).toEqual(['/real/c.md'])
  })

  it('a day takes exactly its 500 MB', () => {
    expect(takeSharedDayToken(db, '2026-11-30', 524_288_000 - 10)).toBe(true)
    expect(takeSharedDayToken(db, '2026-11-30', 10)).toBe(true)
    expect(takeSharedDayToken(db, '2026-11-30', 0)).toBe(true)
    expect(takeSharedDayToken(db, '2026-11-30', 1)).toBe(false)
  })

  it('counts only copies a link names, failures most first then by word, a failure with no word as refused', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md', '/e.md', '/kept.md'])
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'failed', reason: 'too_large' })
    updateSharedCopy(db, '/real/b.md', 'waiting', { state: 'failed', reason: 'offline' })
    updateSharedCopy(db, '/real/c.md', 'waiting', { state: 'failed', reason: 'offline' })
    updateSharedCopy(db, '/real/d.md', 'waiting', { state: 'failed', reason: 'changed' })
    updateSharedCopy(db, '/real/e.md', 'waiting', { state: 'failed' })
    updateSharedCopy(db, '/real/kept.md', 'waiting', { state: 'shared', remote_id: 'd-k' })
    record('i1', 'app', ['/a.md', '/b.md', '/c.md', '/d.md', '/e.md'])
    expect(copy('/real/kept.md')).toBeDefined()
    expect(sharedCounts(db)).toEqual({
      shared: 0, waiting: 0, failed: 5,
      failures: [{ reason: 'offline', count: 2 }, { reason: 'changed', count: 1 }, { reason: 'refused', count: 1 }, { reason: 'too_large', count: 1 }],
    })
  })

  it('the files route shows needs_reconnect too', () => {
    chooseSharedProjects(db, { all: false, names: ['app'] })
    record('i1', 'app', ['/a.md'])
    setSharedConnection(db, { state: 'needs_reconnect' })
    expect(listSharedFiles(db, 10).files).toEqual([{ kind: 'item', id: 'i1', path: '/a.md', state: 'waiting', reason: 'needs_reconnect' }])
  })

  it('a card path has one link', () => {
    record('i1', 'app', ['/a.md'])
    expect(() => db.prepare(`INSERT INTO shared_links (kind, entity_id, path, project, real_path) VALUES ('item', 'i1', '/a.md', 'app', '/x')`).run()).toThrow()
  })

  it('lists cards oldest first, rows by position, and no reserved project’s plan', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    const first = item('app')
    const second = item('app')
    db.prepare(`UPDATE items SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(second)
    expect(listSharedCandidates(db).items.map((i) => i.id)).toEqual([second, first])
    upsertBoard(db, { project: 'app', stream: '', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial' }, { label: 'two', status: 'partial' }] })
    db.prepare(`UPDATE board_rows SET position = CASE label WHEN 'one' THEN 9 ELSE 1 END`).run()
    upsertBoard(db, { project: '@sessions', stream: '', agent: 'claude', title: 'Reserved', rows: [{ label: 'hidden', status: 'partial' }] })
    expect(listSharedCandidates(db).rows.map((r) => r.row.label)).toEqual(['two', 'one'])
  })
})

describe('only a card that is still open names a copy for an upload (R2)', () => {
  it('a closed item or a row of an archived plan: its copy is not listed, started or rechecked, and keeps its link', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    const open = item('app')
    const closed = item('app')
    upsertBoard(db, { project: 'app', stream: '', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial' }] })
    const row = db.prepare(`SELECT id FROM board_rows`).pluck().get() as string
    record(open, 'app', ['/open.md'])
    record(closed, 'app', ['/closed.md', '/both.md'])
    record(row, 'app', ['/row.md'], 'row')
    record(open, 'app', ['/open.md', '/both.md'])
    for (const path of ['/real/open.md', '/real/closed.md', '/real/row.md', '/real/both.md']) updateSharedCopy(db, path, 'waiting', { state: 'shared', sent_at: 1000 })
    updateSharedCopy(db, '/real/closed.md', 'shared', { state: 'waiting' })
    resolveItem(db, closed)
    const plan = findBoard(db, 'app', 'Plan')!
    archiveBoard(db, plan.id, plan.revision)
    expect(listSharedRecheck(db, 5000, 0).map((c) => c.real_path)).toEqual(['/real/both.md', '/real/open.md'])
    expect(listDueSharedCopies(db, 5000, 5)).toEqual([])
    expect(startSharedUpload(db, '/real/closed.md', 'waiting', T)).toBe(false)
    updateSharedCopy(db, '/real/row.md', 'shared', { state: 'waiting' })
    expect(startSharedUpload(db, '/real/row.md', 'waiting', T)).toBe(false)
    expect(links()).toHaveLength(5)
  })
})

describe('the full pass is cheap (R6)', () => {
  it('compares with a plain read: all of a pass’s writes in one transaction, and a pass with nothing to change opens none', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    const ids = Array.from({ length: 50 }, () => item('app'))
    const cards = ids.map((id, n) => ({ kind: 'item' as const, id, project: 'app', links: [{ path: `/f${n}.md`, real_path: `/real/f${n}.md` }] }))
    const transactions = vi.spyOn(db, 'transaction')
    recordSharedCards(db, cards, T, { prune: true })
    expect(transactions).toHaveBeenCalledTimes(1)
    expect(links()).toHaveLength(50)
    // the same cards again: nothing written, no transaction, even while another connection holds the write lock
    transactions.mockClear()
    const n = changes()
    const other = new Database(join(dir, 'inbox.db'))
    other.prepare('BEGIN IMMEDIATE').run()
    db.pragma('busy_timeout = 0')
    try {
      recordSharedCards(db, cards, T, { prune: true })
      expect(transactions).not.toHaveBeenCalled()
      expect(changes()).toBe(n)
      // a pass with a change does take the write lock
      expect(() => recordSharedCards(db, [{ ...cards[0]!, links: [] }], T, { prune: true })).toThrow(/locked|busy/i)
    } finally {
      other.prepare('ROLLBACK').run()
      other.close()
      db.pragma('busy_timeout = 5000')
    }
    // one change among many: one transaction, the one link written
    recordSharedCards(db, [{ ...cards[0]!, links: [] }, ...cards.slice(1)], T, { prune: true })
    expect(transactions).toHaveBeenCalledTimes(2)
    expect(links()).toHaveLength(49)
    expect(copy('/real/f0.md')).toBeUndefined()
  })

  it('a pass with nothing to record still runs the orphan rule when an upload has ended, and prunes a deleted card', () => {
    chooseSharedProjects(db, { all: true, names: [] })
    const id = item('app')
    const card = { kind: 'item' as const, id, project: 'app', links: [{ path: '/a.md', real_path: '/real/a.md' }] }
    recordSharedCards(db, [card], T, { prune: true })
    updateSharedCopy(db, '/real/a.md', 'waiting', { state: 'uploading' })
    recordSharedCards(db, [{ ...card, links: [] }], T, { prune: true })
    expect(copy('/real/a.md')!.state).toBe('uploading')
    updateSharedCopy(db, '/real/a.md', 'uploading', { state: 'failed' })
    recordSharedCards(db, [{ ...card, links: [] }], T, { prune: true })
    expect(copy('/real/a.md')).toBeUndefined()
    const gone = item('app')
    recordSharedCards(db, [{ kind: 'item', id: gone, project: 'app', links: [{ path: '/b.md', real_path: '/real/b.md' }] }], T)
    db.prepare('DELETE FROM items WHERE id = ?').run(gone)
    recordSharedCards(db, [], T, { prune: true })
    expect(links()).toEqual([])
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

// Task 2.3: a friend's cards never reach the owner's files or the owner's GitHub sign-in beyond the
// repositories the owner's own cards use in the same project.
describe('a friend\'s cards on the owner\'s Mac', () => {
  const OWNER_REPO = 'example/garden'
  const FOREIGN = 'example/secret'
  const KEY = '/Users/owner/.ssh/id_ed25519'
  let friend: string
  beforeEach(() => {
    friend = upsertPerson(db, 'friend@example.com', 'Friend')
    chooseSharedProjects(db, { all: true, names: [] })
  })
  const mine = (over: Partial<Parameters<typeof insertItem>[1]> = {}) =>
    insertItem(db, { project: 'garden', stream: 'main', agent: 'claude', kind: 'question', title: 'owner card', repo: OWNER_REPO, ...over })
  const theirs = (over: Partial<Parameters<typeof insertItem>[1]> = {}) =>
    insertItem(db, { project: 'garden', stream: `${friend}/feature`, agent: 'claude', kind: 'question', title: 'friend card', person: friend, repo: OWNER_REPO, issue_ref: 7, ...over })

  describe('the shared location', () => {
    it('lists the owner\'s cards and never a friend\'s item, plan or step, whatever the text names', () => {
      const own = mine({ detail: `see ${KEY}` })
      theirs({ detail: `see ${KEY}` })
      upsertBoard(db, { project: 'garden', stream: 'main', agent: 'claude', title: 'Owner plan', rows: [{ label: 'a', status: 'partial', note: '/Users/owner/a.md' }] })
      upsertBoard(db, { project: 'garden', stream: `${friend}/x`, agent: 'claude', title: 'Friend plan', person: friend, rows: [{ label: 'b', status: 'partial', note: KEY }] })
      const found = listSharedCandidates(db)
      expect(found.items.map((i) => i.id)).toEqual([own])
      expect(found.rows.map((r) => [r.board.title, r.row.label])).toEqual([['Owner plan', 'a']])
    })

    it('skips a friend\'s step in an owner\'s plan, and keeps the owner\'s step beside it', () => {
      upsertBoard(db, { project: 'garden', stream: 'main', agent: 'claude', title: 'Shared plan', rows: [{ label: 'mine', status: 'partial' }, { label: 'theirs', status: 'partial', note: KEY }] })
      db.prepare(`UPDATE board_rows SET person = ? WHERE label = 'theirs'`).run(friend)
      expect(listSharedCandidates(db).rows.map((r) => r.row.label)).toEqual(['mine'])
    })

    it('never lists, starts or rechecks a copy that only a friend\'s card names, even from a link written before', () => {
      const id = theirs()
      recordSharedCards(db, [{ kind: 'item', id, project: 'garden', links: [{ path: KEY, real_path: `/real${KEY}` }] }], T)
      expect(listDueSharedCopies(db, Date.now() + 1000, 10)).toEqual([])
      expect(startSharedUpload(db, `/real${KEY}`, 'waiting', T)).toBe(false)
      expect(listSharedRecheck(db, Date.now() + 1000, 0)).toEqual([])
      // the full pass drops the link, and with it the copy
      recordSharedCards(db, [], T, { prune: true })
      expect(links()).toEqual([])
      expect(copy(`/real${KEY}`)).toBeUndefined()
    })

    it('still lists an owner\'s link beside it', () => {
      const own = mine()
      recordSharedCards(db, [{ kind: 'item', id: own, project: 'garden', links: [{ path: '/Users/owner/a.md', real_path: '/real/Users/owner/a.md' }] }], T, { prune: true })
      expect(listDueSharedCopies(db, Date.now() + 1000, 10).map((c) => c.real_path)).toEqual(['/real/Users/owner/a.md'])
    })
  })

  describe('GitHub', () => {
    const entity = (kind: string) => listIssueEntities(db).filter((e) => e.kind === kind).map((e) => e.id)
    const targets = () => listLinkTargets(db).map((t) => `${t.repo}@${t.branch}`)

    it('a friend\'s card in a repository the owner\'s cards use in that project still gets its issue chip, and no branch lookup', () => {
      mine()
      const id = theirs()
      expect(entity('item')).toContain(id)
      // final review, finding 3: a friend's prefixed branch never names a real one, so it costs no gh call
      expect(targets()).toEqual([`${OWNER_REPO}@main`])
    })

    it('another repository, or a head repository, or a pin, or a step\'s issue link that the owner does not use gets none', () => {
      mine()
      const foreign = theirs({ repo: FOREIGN })
      const head = theirs({ head_repo: FOREIGN })
      const hole = theirs({ repo: null })
      upsertBoard(db, { project: 'garden', stream: `${friend}/p`, agent: 'claude', title: 'Pinned', person: friend, repo: OWNER_REPO, issuePin: { repo: FOREIGN, number: 3 }, rows: [] })
      upsertBoard(db, { project: 'garden', stream: `${friend}/q`, agent: 'claude', title: 'Foreign plan', person: friend, repo: FOREIGN, rows: [{ label: 'x', status: 'partial', issue: { repo: OWNER_REPO, number: 2 } }] })
      upsertBoard(db, { project: 'garden', stream: `${friend}/r`, agent: 'claude', title: 'Linked step', person: friend, repo: OWNER_REPO, rows: [{ label: 'y', status: 'partial', issue: { repo: FOREIGN, number: 4 } }, { label: 'z', status: 'partial', issue: { repo: OWNER_REPO, number: 5 } }] })
      const ids = listIssueEntities(db).map((e) => e.id)
      for (const id of [foreign, head, hole]) expect(ids).not.toContain(id)
      const plans = listIssueEntities(db).filter((e) => e.kind === 'plan').map((e) => e.stream)
      expect(plans).toEqual([`${friend}/r`])
      const rows = listIssueEntities(db).filter((e) => e.kind === 'row').map((e) => `${e.issue_repo}#${e.issue_number}`)
      // a step is looked up by its own link: an owner repository's, not the foreign plan's
      expect(rows.sort()).toEqual([`${OWNER_REPO}#2`, `${OWNER_REPO}#5`])
      // branch lookups are the owner's alone
      expect(targets()).toEqual([`${OWNER_REPO}@main`])
    })

    it('another project\'s repository does not count, and a repository the owner stops using stops counting', () => {
      const own = mine({ project: 'other' })
      const id = theirs()
      expect(entity('item')).not.toContain(id)
      expect(targets().some((t) => t.endsWith(`@${friend}/feature`))).toBe(false)
      const later = mine()
      expect(entity('item')).toContain(id)
      db.prepare('DELETE FROM items WHERE id = ?').run(later)
      expect(entity('item')).not.toContain(id)
      expect(entity('item')).toContain(own)
    })

    it('a person\'s card of the owner\'s repository does not make that repository the owner\'s', () => {
      const id = theirs()
      theirs({ repo: FOREIGN })
      expect(entity('item')).not.toContain(id)
      expect(listIssueEntities(db).some((e) => e.repo === FOREIGN)).toBe(false)
      expect(targets()).toEqual([])
    })

    // final review, finding 3, the probe's shape: 55 friend notes on distinct branches of a repository the
    // owner uses in garden pushed the owner's target in an unshared project out of the first 50
    it('a friend\'s many cards never crowd the owner\'s branch lookups out', () => {
      mine()
      insertItem(db, { project: 'kitchen', stream: 'feature/x', agent: 'claude', kind: 'note', title: 'kitchen', repo: 'zeta/app' })
      for (let i = 0; i < 55; i += 1) theirs({ kind: 'note', stream: `${friend}/b${String(i).padStart(3, '0')}` })
      upsertBoard(db, { project: 'garden', stream: `${friend}/plan`, agent: 'claude', title: 'Friend plan', person: friend, repo: OWNER_REPO, rows: [] })
      expect(targets()).toEqual([`${OWNER_REPO}@main`, 'zeta/app@feature/x'])
    })

    it('lists the owner\'s issue entities first, then at most 20 of friends\' cards, plans and steps, the newest', () => {
      const own = Array.from({ length: 30 }, (_, i) => mine({ title: `owner ${i}` }))
      const kitchen = insertItem(db, { project: 'kitchen', stream: 'feature/x', agent: 'claude', kind: 'note', title: 'kitchen', repo: 'zeta/app' })
      const many = Array.from({ length: 55 }, (_, i) => theirs({ kind: 'note', stream: `${friend}/b${String(i).padStart(3, '0')}` }))
      many.forEach((id, i) => db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(new Date(Date.parse(T) + i * 1000).toISOString(), id))
      upsertBoard(db, { project: 'garden', stream: `${friend}/plan`, agent: 'claude', title: 'Friend plan', person: friend, repo: OWNER_REPO, rows: [{ label: 'x', status: 'partial', issue: { repo: OWNER_REPO, number: 2 } }] })
      const list = listIssueEntities(db)
      const owners = new Set([...own, kitchen])
      const firstFriend = list.findIndex((e) => !owners.has(e.id))
      expect(firstFriend).toBe(owners.size)
      expect(list.slice(0, owners.size).every((e) => owners.has(e.id))).toBe(true)
      const friends = list.slice(owners.size)
      expect(friends).toHaveLength(20)
      // the plan and its step are the newest friend entities; the rest are the newest cards
      const kinds = friends.map((e) => e.kind)
      expect(kinds.filter((k) => k === 'plan')).toHaveLength(1)
      expect(kinds.filter((k) => k === 'row')).toHaveLength(1)
      expect(friends.filter((e) => e.kind === 'item').map((e) => e.id).sort()).toEqual(many.slice(-18).sort())
      // the entity carries nothing new
      expect(Object.keys(list[0]!).sort()).toEqual(Object.keys(friends[0]!).sort())
      expect(list[0]).not.toHaveProperty('friend')
    })

    it('a guest\'s own page lists cached branches only for the friend\'s cards in a repository the owner uses', () => {
      mine()
      theirs()
      theirs({ repo: FOREIGN, stream: `${friend}/secret` })
      upsertSourceLink(db, { repo: OWNER_REPO, branch: `${friend}/feature`, pr_number: 8, pr_state: 'OPEN', pr_title: 'Ok' })
      upsertSourceLink(db, { repo: FOREIGN, branch: `${friend}/secret`, pr_number: 9, pr_state: 'OPEN', pr_title: 'Secret title' })
      expect(listSourceLinks(db, ['garden']).map((l) => l.repo)).toEqual([OWNER_REPO])
    })
  })
  describe('what the page reads', () => {
    it('carries `person` on every item, plan, step and archived brief it draws, so the page can show paths as text', () => {
      const own = mine()
      const id = theirs({ title: `Closed ${KEY}` })
      dismissItem(db, id)
      upsertBoard(db, { project: 'garden', stream: 'main', agent: 'claude', title: 'Plan', rows: [{ label: 'mine', status: 'partial', outcome: 'ok' }, { label: 'theirs', status: 'partial', outcome: KEY }] })
      db.prepare(`UPDATE board_rows SET person = ? WHERE label = 'theirs'`).run(friend)
      const page = listItemsPage(db, 10, 10).items
      expect(page.filter((i) => [own, id].includes(i.id)).map((i) => [i.id === own, i.person ?? null])).toEqual(expect.arrayContaining([[true, null], [false, friend]]))
      const plan = listBoards(db)[0]!
      expect(plan.rows.map((r) => [r.label, r.person ?? null]).sort()).toEqual([['mine', null], ['theirs', friend]])
      archiveBoard(db, plan.id, plan.revision)
      const brief = listArchivedSummary(db, 10).plans[0]!
      expect(brief.rows.map((r) => [r.label, r.person ?? null]).sort()).toEqual([['mine', null], ['theirs', friend]])
    })
  })
})
