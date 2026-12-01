// The shared location's job (spec §3, §5.2, §6.4, §6.5, §8.2): real SQLite, the loopback stand-in for
// Google, the test vault, a scratch home, an injected clock and retryScale 0.001. Every tick is run by
// the test (the job's own first tick is pushed far away), so nothing runs between assertions.
import { appendFileSync, mkdirSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  archiveBoard, chooseSharedProjects, claimSharedLease, findBoard, getSharedLocation, insertItem, listDueSharedCopies, listSharedFiles, openDb, recordSharedCards, resolveItem, SHARED_DAY_BYTES,
  takeSharedDayToken, updateSharedCopy, upsertBoard, type SharedCopy,
} from '../src/store.js'
import { createSharedLocation, hubDay, type SharedLocation } from '../src/shared-location.js'
import { startSharedUploader } from '../src/shared-uploader.js'
import { googleDrive, testEndpoints } from '../src/shared-google.js'
import { testVault } from '../src/shared-vault.js'
import { FAKE_BUILT_IN, signInThrough, startCatcher, startFakeGoogle, type FakeGoogle } from './fake-google.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

// a seam into the file open and read, so a test can act between them, or make a file change while it is read
const hooks = vi.hoisted(() => ({
  failRead: false, onRead: null as (() => void) | null, afterOpen: null as ((path: string) => void) | null,
  // runs before each write of a copy, so a test can make the database answer busy
  beforeWrite: null as ((patch: Record<string, unknown>) => void) | null,
  listed: 0,
  passes: 0,
}))
vi.mock('../src/store.js', async (original) => {
  const real = await original<typeof import('../src/store.js')>()
  return {
    ...real,
    updateSharedCopy: (...args: Parameters<typeof real.updateSharedCopy>) => {
      hooks.beforeWrite?.(args[3] as Record<string, unknown>)
      return real.updateSharedCopy(...args)
    },
    listDueSharedCopies: (...args: Parameters<typeof real.listDueSharedCopies>) => {
      hooks.listed += 1
      return real.listDueSharedCopies(...args)
    },
    listSharedCandidates: (...args: Parameters<typeof real.listSharedCandidates>) => {
      hooks.passes += 1
      return real.listSharedCandidates(...args)
    },
  }
})
vi.mock('../src/remote-file.js', async (original) => {
  const real = await original<typeof import('../src/remote-file.js')>()
  const { closeSync } = await import('node:fs')
  return {
    ...real,
    openLinkedFile: (...args: Parameters<typeof real.openLinkedFile>) => {
      const opened = real.openLinkedFile(...args)
      hooks.afterOpen?.(args[0])
      return opened
    },
    fileStream: (...args: Parameters<typeof real.fileStream>) => {
      hooks.onRead?.()
      if (!hooks.failRead) return real.fileStream(...args)
      closeSync(args[0])
      return new ReadableStream({ pull: (c) => c.error(new Error('the file changed while it was read')) })
    },
  }
})

let fake: FakeGoogle
// the sitting Mac's listener: a loopback port this file holds, where the stand-in's redirect lands
let catcher: Awaited<ReturnType<typeof startCatcher>>
beforeAll(async () => { fake = await startFakeGoogle(); catcher = await startCatcher() })
afterAll(async () => { await fake.close(); await catcher.close() })

interface Rig {
  db: Database.Database
  dir: string
  home: string
  clock: { t: number }
  shared: SharedLocation
  jobs: Array<ReturnType<typeof startSharedUploader>>
  job: (shared?: SharedLocation, retryScale?: number) => ReturnType<typeof startSharedUploader>
  file: (rel: string, text?: string | Buffer) => string
  card: (paths: string[], over?: Record<string, unknown>) => string
  copy: (path: string) => SharedCopy
}
const rigs: Rig[] = []
beforeEach(async () => {
  hooks.failRead = false
  hooks.onRead = null
  hooks.afterOpen = null
  hooks.beforeWrite = null
  hooks.listed = 0
  hooks.passes = 0
  await fetch(`${fake.url}/_reset`, { method: 'POST' })
})
afterEach(() => {
  for (const r of rigs.splice(0)) {
    for (const job of r.jobs) job.stop()
    r.db.close()
  }
  removeScratchDirs()
})

async function rig(over: { fetchImpl?: typeof fetch; connect?: boolean; projects?: string[] } = {}): Promise<Rig> {
  const dir = scratchDir('shared-uploader-')
  const home = join(dir, 'home')
  mkdirSync(home)
  const db = openDb(join(dir, 'inbox.db'))
  const clock = { t: Date.UTC(2026, 10, 30, 12) }
  const timers: Array<() => void> = []
  const shared = createSharedLocation({
    db, dir, vault: testVault(), provider: googleDrive(testEndpoints(fake.url), over.fetchImpl), endpoints: 'test', now: () => clock.t, builtIn: FAKE_BUILT_IN,
    schedule: (fn) => { timers.push(fn); return { cancel: () => {} } },
  })
  const jobs: Rig['jobs'] = []
  const r: Rig = {
    db, dir, home, clock, shared, jobs,
    job: (s = shared, retryScale = 0.001) => {
      const job = startSharedUploader(db, s, { home, now: () => clock.t, retryScale, firstDelayMs: 1e9, tickMs: 1e9 })
      jobs.push(job)
      return job
    },
    file: (rel, text = `contents of ${rel}`) => {
      const path = join(dir, 'work', rel)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      return path
    },
    card: (paths, extra = {}) => insertItem(db, { project: 'app', stream: 'main', agent: 'claude', kind: 'note', title: 'Files', detail: paths.join('\n'), ...extra }),
    copy: (path) => db.prepare('SELECT * FROM shared_copies WHERE real_path = ?').get(path) as SharedCopy,
  }
  rigs.push(r)
  if (over.connect !== false) {
    await signInThrough(fake, shared, catcher.port)
    expect(shared.state()).toBe('connected')
    chooseSharedProjects(db, { all: false, names: over.projects ?? ['app'] })
  }
  return r
}

// real paths: the scratch folder is under $TMPDIR, a temp root
const real = (path: string) => path.replace(/^\/var\//, '/private/var/')
const files = () => fake.state().files
const folders = () => fake.state().folders
const puts = () => fake.state().log.filter((e) => e.method === 'PUT').length

describe('copies (§3, §6.4, §8.2)', () => {
  it('reach Agent Inbox/<project>/ byte for byte, each under its MIME type', async () => {
    const r = await rig()
    const md = r.file('docs/spec.md', '# Spec\n')
    const png = r.file('shots/screen.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
    r.card([md, png])
    await r.job().tick()
    const root = folders().find((f) => f.name === 'Agent Inbox')!
    const app = folders().find((f) => f.name === 'app')!
    expect(root.parents).toEqual([])
    expect(app.parents).toEqual([root.id])
    expect(files().map((f) => [f.name, f.mimeType, f.parents])).toEqual([['spec.md', 'text/markdown', [app.id]], ['screen.png', 'image/png', [app.id]]])
    expect(fake.bytes(files()[0]!.id)!.toString()).toBe('# Spec\n')
    expect([...fake.bytes(files()[1]!.id)!]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2])
    expect(r.copy(real(md))).toMatchObject({ state: 'shared', attempts: 0, remote_id: files()[0]!.id, link: `${fake.url}/file/d/${files()[0]!.id}/view`, sent_at: r.clock.t })
    expect(getSharedLocation(r.db)).toMatchObject({ root_id: root.id, root_link: `${fake.url}/drive/folders/${root.id}`, folders: { app: app.id }, day_count: 2 })
    expect(r.shared.status().counts).toEqual({ shared: 2, waiting: 0, failed: 0 })
  })

  it('leaves out what the rule leaves out, keeps 20 per card, and fails a file over 25 MB', async () => {
    const r = await rig()
    const many = Array.from({ length: 21 }, (_, i) => r.file(`many/f${String(i).padStart(2, '0')}.md`))
    r.card(many)
    r.card([r.file('.hidden/a.md'), r.file('tool.sh'), r.file('../home/Library/Preferences/x.json')])
    r.card([r.file('hooked.md')], { agent: 'hook' })
    resolveItem(r.db, r.card([r.file('closed.md')]))
    r.card([r.file('elsewhere.md')], { project: 'web' })
    const big = r.file('big.pdf', Buffer.alloc(25 * 1024 * 1024 + 1))
    r.card([big])
    const job = r.job()
    await job.tick()
    const linked = listSharedFiles(r.db, 100).files.map((f) => f.path)
    expect(linked).toHaveLength(21)
    expect(linked).toEqual(expect.arrayContaining([...many.slice(0, 20), big]))
    expect(linked).not.toContain(many[20])
    expect(r.copy(real(big))).toMatchObject({ state: 'failed', reason: 'too_large', attempts: 1 })
    expect(r.copy(real(big)).next_try_at).toBe(r.clock.t + 3_600)
    for (let i = 0; i < 4; i++) await job.tick()
    expect(files()).toHaveLength(20)
  })

  it('names two spec.md files of one project by their folders', async () => {
    const r = await rig()
    r.card([r.file('a/spec.md'), r.file('x/b/spec.md'), r.file('y/b/spec.md')])
    await r.job().tick()
    expect(files().map((f) => f.name)).toEqual(['spec.md', 'spec (b).md', 'spec (b 2).md'])
  })

  it('stops at both day caps, and goes on the next hub day', async () => {
    const r = await rig()
    const day = hubDay(r.clock.t)
    for (let i = 0; i < 300; i++) takeSharedDayToken(r.db, day, 0)
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path)).state).toBe('waiting')
    r.clock.t += 24 * 3_600_000
    takeSharedDayToken(r.db, hubDay(r.clock.t), SHARED_DAY_BYTES - 5)
    await job.tick()
    expect(r.copy(real(path)).state).toBe('waiting')
    r.clock.t += 24 * 3_600_000
    await job.tick()
    expect(r.copy(real(path)).state).toBe('shared')
    expect(r.shared.status().today).toMatchObject({ files: 1, bytes: 16 })
  })

  it('replaces a file changed within the hour only after it, in the same Drive file', async () => {
    const r = await rig()
    const job = r.job()
    r.card([r.file('first.md')])
    await job.tick()
    // sent 30 minutes in, and changed at once
    r.clock.t += 30 * 60_000
    const path = r.file('plan.md', 'one')
    r.card([path])
    await job.tick()
    const id = r.copy(real(path)).remote_id!
    const link = r.copy(real(path)).link
    appendFileSync(path, ' two')
    // an hour in, a new card makes the job scan and recheck: the change is not an hour old yet
    r.clock.t += 31 * 60_000
    r.card([r.file('second.md')])
    await job.tick()
    expect(files().find((f) => f.id === id)!.revisions).toBe(1)
    r.clock.t += 61 * 60_000
    r.card([r.file('third.md')])
    await job.tick()
    expect(files().find((f) => f.id === id)).toMatchObject({ revisions: 2, size: 7 })
    expect(fake.bytes(id)!.toString()).toBe('one two')
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', link, remote_id: id })
  })

  it('sends nothing for an unchanged file, nor for one only touched', async () => {
    const r = await rig()
    const path = r.file('plan.md', 'same')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 61 * 60_000
    await job.tick()
    utimesSync(path, new Date(r.clock.t), new Date(r.clock.t))
    r.clock.t += 61 * 60_000
    await job.tick()
    expect(puts()).toBe(1)
    expect(r.copy(real(path)).mtime_ms).toBe(Math.floor(r.clock.t - 61 * 60_000))
    // a waiting copy Drive already holds with this checksum is marked shared with no upload
    updateSharedCopy(r.db, real(path), 'shared', { state: 'waiting' })
    await job.tick()
    expect(r.copy(real(path)).state).toBe('shared')
    expect(puts()).toBe(1)
  })

  it('rechecks a changed file after a nudge aborted the last tick’s requests (needs_reconnect)', async () => {
    const r = await rig()
    const path = r.file('plan.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 61 * 60_000
    writeFileSync(path, 'one two')
    r.shared.markNeedsReconnect()
    // the nudge the service sends aborts what is in flight, and runs a tick at once
    job.nudge()
    await waitUntil(() => r.copy(real(path)).state === 'waiting', 'the change noticed')
    expect(listSharedFiles(r.db, 10).files[0]).toMatchObject({ state: 'waiting', reason: 'needs_reconnect' })
  })

  it('makes a binned root again at the next job’s start', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    await r.job().tick()
    const first = getSharedLocation(r.db).root_id!
    const firstApp = getSharedLocation(r.db).folders.app
    fake.trash(first)
    // a restart: the old job's lease runs out
    r.jobs.pop()!.stop()
    r.clock.t += 5 * 60_000 + 1
    r.card([r.file('b.md')])
    await r.job().tick()
    const s = getSharedLocation(r.db)
    expect(s.root_id).not.toBe(first)
    expect(folders().filter((f) => f.name === 'Agent Inbox' && !f.trashed)).toEqual([expect.objectContaining({ id: s.root_id })])
    expect(files().find((f) => f.name === 'b.md')!.parents).toEqual([s.folders.app])
    // a new root starts with no project folders: the old one sits in the bin
    expect(s.folders.app).not.toBe(firstApp)
    expect(folders().find((f) => f.id === s.folders.app)!.parents).toEqual([s.root_id])
  })

  it('writes nothing in three ticks on a fresh hub, nor when connected with no project on', async () => {
    const fresh = await rig({ connect: false })
    const changes = () => fresh.db.prepare('SELECT total_changes()').pluck().get()
    const before = changes()
    const job = fresh.job()
    for (let i = 0; i < 3; i++) await job.tick()
    expect(changes()).toBe(before)
    const r = await rig({ projects: [] })
    r.card([r.file('a.md')])
    const was = JSON.stringify(getSharedLocation(r.db))
    await r.job().tick()
    expect(JSON.stringify(getSharedLocation(r.db))).toBe(was)
    expect(listSharedFiles(r.db, 10).files).toEqual([])
  })
})

describe('outcomes (§6.5)', () => {
  const due = (r: Rig, path: string) => { r.clock.t = Math.max(r.clock.t, r.copy(real(path)).next_try_at ?? 0) }

  it.each([
    ['offline', null, 30],
    ['drive_busy', { route: 'put' as const, count: 1, status: 429 }, 30],
    ['drive_busy', { route: 'put' as const, count: 1, status: 503 }, 30],
    ['refused', { route: 'start' as const, count: 1, status: 400, error: 'badRequest' }, 21_600],
    ['refused', { route: 'start' as const, count: 2, status: 404 }, 21_600],
  ])('fails with %s and waits its time, then copies', async (reason, rule, waitMs) => {
    let offline = rule === null
    const r = await rig({ fetchImpl: (input, init) => (offline && init?.method === 'PUT' ? Promise.reject(new Error('down')) : fetch(input, init)) })
    const path = r.file('a.md')
    r.card([path])
    if (rule) fake.fail(rule)
    const job = r.job()
    await job.tick()
    const failed = r.copy(real(path))
    expect(failed).toMatchObject({ state: 'failed', reason, attempts: 1 })
    expect(failed.next_try_at! - r.clock.t).toBeGreaterThanOrEqual(waitMs)
    expect(failed.next_try_at! - r.clock.t).toBeLessThanOrEqual(waitMs + 1)
    expect(r.shared.status().paused).toBeNull()
    offline = false
    due(r, path)
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, reason: null })
    expect(files()).toHaveLength(1)
  })

  it.each([
    ['403 userRateLimitExceeded', { route: 'start' as const, count: 1, status: 403, error: 'userRateLimitExceeded' }],
    ['503', { route: 'start' as const, count: 1, status: 503 }],
  ])('a busy answer before the bytes leave (%s) counts an attempt, charges nothing and pauses the job, then copies', async (_case, rule) => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail(rule)
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'drive_busy', attempts: 1, size: statSync(path).size })
    expect(getSharedLocation(r.db).day_count).toBe(0)
    expect(r.shared.status().paused).toMatchObject({ reason: 'busy' })
    expect(Date.parse(r.shared.status().paused!.until) - r.clock.t).toBe(30)
    r.clock.t = Math.max(Date.parse(r.shared.status().paused!.until), r.copy(real(path)).next_try_at!)
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0 })
  })

  it.each([
    ['storage_full', { route: 'start' as const, count: 1, status: 403, error: 'storageQuotaExceeded' }, 21_600],
    ['upload_host', { route: 'start' as const, count: 1, location: 'http://127.0.0.2:1/upload/session/x' }, 30],
  ])('trouble with the account before the bytes leave (%s) pauses the job, not the copy, then copies', async (word, rule, waitMs) => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail(rule)
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0, reason: null, next_try_at: null })
    expect(getSharedLocation(r.db).day_count).toBe(0)
    const paused = r.shared.status().paused!
    expect(paused.reason).toBe(word)
    expect(Date.parse(paused.until) - r.clock.t).toBe(waitMs)
    // nothing is tried while paused
    const sent = fake.state().log.length
    r.clock.t += waitMs - 1
    await job.tick()
    expect(fake.state().log.length).toBe(sent)
    r.clock.t += 1
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(r.shared.status().paused).toBeNull()
  })

  it.each([
    ['times out after the bytes landed', async (landed: Promise<Response>) => { await landed; throw new Error('timeout') }],
    ['answers 200 with a body that is not JSON', async (landed: Promise<Response>) => new Response('ok', { status: (await landed).status, headers: { 'content-type': 'text/plain' } })],
  ])('keeps one Drive file when the PUT %s', async (_case, lose) => {
    let puts = 0
    const r = await rig({ fetchImpl: (input, init) => (init?.method === 'PUT' && ++puts === 1 ? lose(fetch(input, init)) : fetch(input, init)) })
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 31_000
    await job.tick()
    expect(files()).toHaveLength(1)
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, remote_id: files()[0]!.id })
  })

  it('refreshes once after a 401; a second 401 waits for a reconnect, with no attempt counted', async () => {
    const r = await rig()
    const a = r.file('a.md')
    r.card([a])
    fake.fail({ route: 'start', count: 1, status: 401 })
    const job = r.job()
    await job.tick()
    expect(r.copy(real(a))).toMatchObject({ state: 'shared', attempts: 0 })
    const b = r.file('b.md')
    r.card([b])
    // a new full pass, 30 s after the last
    r.clock.t += 30_000
    fake.fail({ route: 'start', count: 2, status: 401 })
    await job.tick()
    expect(r.shared.state()).toBe('needs_reconnect')
    expect(r.copy(real(b))).toMatchObject({ state: 'waiting', attempts: 0 })
    expect(listSharedFiles(r.db, 10).files.find((f) => f.path === b)).toEqual({ kind: 'item', id: expect.any(String), path: b, state: 'waiting', reason: 'needs_reconnect' })
    // while it lasts the scan still runs, and nothing is uploaded
    const c = r.file('c.md')
    r.card([c])
    r.clock.t += 30_000
    await job.tick()
    expect(r.copy(real(c)).state).toBe('waiting')
    expect(files()).toHaveLength(1)
  })

  it('waits for a reconnect when the refresh answers invalid_grant', async () => {
    const r = await rig()
    const a = r.file('a.md')
    r.card([a])
    fake.revokeAll()
    r.shared.dropAccess()
    await r.job().tick()
    expect(r.shared.state()).toBe('needs_reconnect')
    expect(r.copy(real(a))).toMatchObject({ state: 'waiting', attempts: 0 })
  })

  it('uploads as new at once when the file it replaces is gone', async () => {
    const r = await rig()
    const path = r.file('a.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    const first = files()[0]!.id
    appendFileSync(path, ' two')
    r.clock.t += 61 * 60_000
    fake.fail({ route: 'patch', count: 1, status: 404 })
    await job.tick()
    const second = files().find((f) => f.id !== first)!
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, remote_id: second.id })
  })

  it('makes a binned project folder again at its next hourly check', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    const job = r.job()
    await job.tick()
    fake.trash(getSharedLocation(r.db).folders.app!)
    r.clock.t += 61 * 60_000
    const b = r.file('b.md')
    r.card([b])
    await job.tick()
    expect(r.copy(real(b))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(folders().filter((f) => f.name === 'app' && !f.trashed)).toHaveLength(1)
    expect(files().find((f) => f.name === 'b.md')!.parents).toEqual([getSharedLocation(r.db).folders.app])
  })

  it('a bad link on the upload’s answer asks the file’s metadata once: one Drive file; a checksum mismatch replaces', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail({ route: 'put', count: 1, link: 'https://example.com/x' })
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, remote_id: files()[0]!.id, link: `${fake.url}/file/d/${files()[0]!.id}/view` })
    expect(fake.state().log.filter((e) => e.method === 'GET' && e.path === `/drive/v3/files/${files()[0]!.id}`)).toHaveLength(1)
    writeFileSync(path, 'changed')
    updateSharedCopy(r.db, real(path), 'shared', { state: 'waiting' })
    fake.fail({ route: 'put', count: 1, md5: '0'.repeat(32) })
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'mismatch', md5: null, attempts: 1 })
    due(r, path)
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(files()).toEqual([expect.objectContaining({ revisions: 3 })])
  })

  it('fails a file that changed while read for 30 s, and a vanished one for an hour', async () => {
    const r = await rig()
    const a = r.file('a.md')
    const b = r.file('b.md')
    r.card([a, b])
    hooks.failRead = true
    const job = r.job()
    await job.tick()
    expect(r.copy(real(a))).toMatchObject({ state: 'failed', reason: 'changed', attempts: 1 })
    expect(r.copy(real(a)).next_try_at! - r.clock.t).toBe(30)
    hooks.failRead = false
    unlinkSync(b)
    r.clock.t += 30
    await job.tick()
    expect(r.copy(real(a))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(r.copy(real(b))).toMatchObject({ state: 'failed', reason: 'not_found', attempts: 2 })
    expect(r.copy(real(b)).next_try_at! - r.clock.t).toBe(3_600)
  })
})

describe('what the first tests left loose (the checkers’ surviving mutants)', () => {
  const due = (r: Rig, path: string) => { r.clock.t = Math.max(r.clock.t, r.copy(real(path)).next_try_at ?? 0) }
  const starts = () => fake.state().log.filter((e) => e.method === 'POST' && e.path === '/upload/drive/v3/files').length

  it('starts at most 5 copies, and none after 60 s, in a tick', async () => {
    const r = await rig()
    r.card(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => r.file(`${n}.md`)))
    await r.job().tick()
    expect(files()).toHaveLength(5)
    const slow = await rig()
    slow.card([slow.file('a.md'), slow.file('b.md')])
    hooks.onRead = () => { slow.clock.t += 61_000 }
    await slow.job().tick()
    expect(files()).toHaveLength(6)
  })

  it('rechecks at most once an hour, and only copies sent in the last 14 days', async () => {
    const r = await rig()
    const path = r.file('a.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 61 * 60_000
    r.card([r.file('b.md')])
    await job.tick()
    // half an hour after that recheck, a change and a scan: no recheck yet
    r.clock.t += 30 * 60_000
    writeFileSync(path, 'one two')
    r.card([r.file('c.md')])
    await job.tick()
    expect(files().find((f) => f.name === 'a.md')!.revisions).toBe(1)
    // a copy sent 15 days ago is not rechecked
    r.clock.t += 15 * 24 * 3_600_000
    r.card([r.file('d.md')])
    await job.tick()
    expect(files().find((f) => f.name === 'a.md')!.revisions).toBe(1)
  })

  it('backs off 30 s, 2, 10 and 30 minutes, then an hour', async () => {
    const r = await rig({ fetchImpl: (input, init) => (init?.method === 'PUT' ? Promise.reject(new Error('down')) : fetch(input, init)) })
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    const waits: number[] = []
    for (let i = 0; i < 6; i++) {
      await job.tick()
      waits.push(r.copy(real(path)).next_try_at! - r.clock.t)
      due(r, path)
    }
    // retryScale 0.001: seconds become milliseconds, plus up to one of jitter
    expect(waits.map((w, i) => w - [30, 120, 600, 1_800, 3_600, 3_600][i]!).every((d) => d === 0 || d === 1)).toBe(true)
  })

  it('a file swapped after it was opened, or for a link elsewhere, is not_found and sends nothing', async () => {
    const r = await rig()
    const a = r.file('a.md', 'one')
    const other = r.file('other.md', 'two')
    r.card([a])
    hooks.afterOpen = (path) => {
      if (path !== real(a)) return
      hooks.afterOpen = null
      renameSync(other, a)
    }
    await r.job().tick()
    expect(r.copy(real(a))).toMatchObject({ state: 'failed', reason: 'not_found' })
    expect(files()).toEqual([])

    const s = await rig()
    const b = s.file('b.md', 'BBB')
    const secret = s.file('elsewhere/private.md', 'private')
    s.card([b])
    let state: ReturnType<SharedLocation['state']> = 'needs_reconnect'
    const job = s.job({ ...s.shared, state: () => state })
    await job.tick()
    unlinkSync(b)
    symlinkSync(secret, b)
    state = 'connected'
    await job.tick()
    expect(s.copy(real(b))).toMatchObject({ state: 'failed', reason: 'not_found' })
    expect(files()).toEqual([])
  })

  it('names a project’s folder without slashes or control characters, at most 100 characters, else Project', async () => {
    const r = await rig({ projects: [] })
    chooseSharedProjects(r.db, { all: true, names: [] })
    r.card([r.file('a.md')], { project: 'we/b\\x\u0001y' })
    r.card([r.file('b.md')], { project: 'p'.repeat(150) })
    r.card([r.file('c.md')], { project: '/\\' })
    await r.job().tick()
    expect(folders().map((f) => f.name).sort()).toEqual(['Agent Inbox', 'Project', 'p'.repeat(100), 'webxy'].sort())
  })

  it('a new job checks a project folder before its first upload into it', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    await r.job().tick()
    fake.trash(getSharedLocation(r.db).folders.app!)
    r.jobs.pop()!.stop()
    r.clock.t += 5 * 60_000 + 1
    r.card([r.file('b.md')])
    await r.job().tick()
    expect(files().find((f) => f.name === 'b.md')!.parents).toEqual([getSharedLocation(r.db).folders.app])
    // no upload was started into the binned folder
    expect(starts()).toBe(2)
  })

  it('a folder Drive says is gone is forgotten, and the root checked again', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    const job = r.job()
    await job.tick()
    const first = getSharedLocation(r.db).folders.app
    fake.fail({ route: 'start', count: 1, status: 404 })
    const b = r.file('b.md')
    r.card([b])
    r.clock.t += 30_000
    await job.tick()
    expect(r.copy(real(b)).state).toBe('shared')
    expect(getSharedLocation(r.db).folders.app).not.toBe(first)
    // a project folder Drive says is gone sends the root to be checked again: binned, it is made again too
    fake.trash(getSharedLocation(r.db).root_id!)
    fake.fail({ route: 'start', count: 1, status: 404 })
    const c = r.file('c.md')
    r.card([c])
    r.clock.t += 30_000
    await job.tick()
    expect(r.copy(real(c)).state).toBe('shared')
    expect(folders().filter((f) => f.name === 'Agent Inbox' && !f.trashed)).toHaveLength(1)
  })

  it('takes a copy with no checksum from Drive, and never keeps a checksum a mismatch put in doubt', async () => {
    const r = await rig()
    const path = r.file('a.md', 'one')
    r.card([path])
    fake.fail({ route: 'put', count: 1, md5: null })
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path)).state).toBe('shared')
    const id = files()[0]!.id
    writeFileSync(path, 'two')
    updateSharedCopy(r.db, real(path), 'shared', { state: 'waiting' })
    fake.fail({ route: 'put', count: 1, md5: '0'.repeat(32) })
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'mismatch' })
    // the file goes back to what was last confirmed: Drive holds the doubtful copy, so it is sent again
    writeFileSync(path, 'one')
    due(r, path)
    await job.tick()
    expect(fake.bytes(id)!.toString()).toBe('one')
  })

  it('a nudge after Disconnect aborts the upload in flight', async () => {
    let aborted = false
    let held = false
    const r = await rig({ fetchImpl: (input, init) => {
      if (init?.method !== 'PUT' || held) return fetch(input, init)
      held = true
      return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }))
    } })
    r.card([r.file('a.md')])
    const job = r.job()
    r.shared.onChange(() => job.nudge())
    const ticking = job.tick()
    await waitUntil(() => held, 'the PUT')
    await r.shared.disconnect()
    await Promise.race([ticking, new Promise((resolve) => setTimeout(resolve, 2_000))])
    expect(aborted).toBe(true)
  })

  it('writes nothing while disconnected with a project still on, and uploads nothing while a reconnect is needed', async () => {
    const r = await rig()
    await r.shared.disconnect()
    r.card([r.file('a.md')])
    const changes = () => r.db.prepare('SELECT total_changes()').pluck().get()
    const before = changes()
    const job = r.job()
    for (let i = 0; i < 3; i++) await job.tick()
    expect(changes()).toBe(before)
    const s = await rig()
    const path = s.file('b.md')
    s.card([path])
    await s.job({ ...s.shared, state: () => 'needs_reconnect' }).tick()
    expect(files()).toEqual([])
    expect(getSharedLocation(s.db).day_count).toBe(0)
    expect(s.copy(real(path)).state).toBe('waiting')
  })

  it('stores the mtime it sent, asks for the link of a copy that has none, and leaves an untouched file alone at a recheck', async () => {
    const r = await rig()
    const path = r.file('a.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path)).mtime_ms).toBe(Math.floor(statSync(path).mtimeMs))
    const stamped = r.copy(real(path)).updated_at
    r.clock.t += 61 * 60_000
    await job.tick()
    expect(r.copy(real(path)).updated_at).toBe(stamped)
    // a copy Drive holds with this checksum but no link: its metadata is asked, and no bytes are sent
    updateSharedCopy(r.db, real(path), 'shared', { state: 'waiting', link: null })
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', link: `${fake.url}/file/d/${files()[0]!.id}/view` })
    expect(files()[0]!.revisions).toBe(1)
    expect(getSharedLocation(r.db).day_count).toBe(1)
  })

  it('a touched file found the same at a recheck stays shared, even while a reconnect is needed', async () => {
    const r = await rig()
    const path = r.file('a.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 61 * 60_000
    utimesSync(path, new Date(r.clock.t), new Date(r.clock.t))
    r.shared.markNeedsReconnect()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', mtime_ms: Math.floor(statSync(path).mtimeMs) })
  })

  it('takes no day token when the lease is lost before an upload', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    hooks.onRead = () => {
      hooks.onRead = null
      r.clock.t += 5 * 60_000 + 1
      claimSharedLease(r.db, 'another viewer', r.clock.t, 300_000)
    }
    await r.job().tick()
    expect(getSharedLocation(r.db).day_count).toBe(0)
    expect(r.copy(real(path)).state).toBe('waiting')
  })

  it('renews its lease only when under 4 minutes are left', async () => {
    const r = await rig()
    const job = r.job()
    await job.tick()
    const until = getSharedLocation(r.db).lease_until
    r.clock.t += 60_000
    await job.tick()
    expect(getSharedLocation(r.db).lease_until).toBe(until)
    r.clock.t += 1_000
    await job.tick()
    expect(getSharedLocation(r.db).lease_until).toBe(r.clock.t + 300_000)
  })

  it('a replace whose file is gone clears the old link as well as the id', async () => {
    let offline = false
    const r = await rig({ fetchImpl: (input, init) => (offline && init?.method === 'PUT' ? Promise.reject(new Error('down')) : fetch(input, init)) })
    const path = r.file('a.md', 'one')
    r.card([path])
    const job = r.job()
    await job.tick()
    appendFileSync(path, ' two')
    r.clock.t += 61 * 60_000
    fake.fail({ route: 'patch', count: 1, status: 404 })
    offline = true
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'offline', remote_id: null, link: null })
  })

  it('logs counts only', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await r.job().tick()
      expect(log.mock.calls).toEqual([['shared location: 1 handled']])
    } finally {
      log.mockRestore()
    }
  })

  it('runs no second tick over one in flight', async () => {
    const put = { held: false, release: () => {} }
    const r = await rig({ fetchImpl: (input, init) => (init?.method === 'PUT' && !put.held
      ? (put.held = true, new Promise<Response>((resolve) => { put.release = () => resolve(fetch(input, init)) }))
      : fetch(input, init)) })
    r.card([r.file('a.md')])
    const job = r.job()
    const first = job.tick()
    await waitUntil(() => put.held, 'the PUT')
    r.card([r.file('b.md')])
    await job.tick()
    expect(files()).toEqual([])
    put.release()
    await first
  })

  it('stops reading at once when stopped mid-read, with no failure counted', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    hooks.failRead = true
    hooks.onRead = () => job.stop()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
  })

  it('ticks first after 5 s, then every 15 s, on timers that keep no process alive', async () => {
    const r = await rig()
    const spy = vi.spyOn(globalThis, 'setTimeout')
    r.job()
    expect((spy.mock.results.at(-1)!.value as NodeJS.Timeout).hasRef()).toBe(false)
    spy.mockRestore()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let reads = 0
      r.jobs.push(startSharedUploader(r.db, r.shared, { home: r.home, now: () => { reads += 1; return r.clock.t }, retryScale: 0.001 }))
      await vi.advanceTimersByTimeAsync(4_999)
      expect(reads).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(reads).toBeGreaterThan(0)
      const after = reads
      await vi.advanceTimersByTimeAsync(14_999)
      expect(reads).toBe(after)
      await vi.advanceTimersByTimeAsync(1)
      expect(reads).toBeGreaterThan(after)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('stopping at once (§2 hard limit 2)', () => {
  // both files shared once, then changed, so both copies wait with a Drive id the orphan rule keeps;
  // the first upload of the next tick is held until `meanwhile` has run
  async function heldBatch(meanwhile: (r: Rig, card: string, a: string) => void) {
    const r = await rig()
    const a = r.file('a.md', 'one')
    const b = r.file('b.md', 'two')
    const card = r.card([a, b])
    const job = r.job()
    await job.tick()
    expect(files()).toHaveLength(2)
    writeFileSync(a, 'one!')
    writeFileSync(b, 'two!')
    r.db.prepare(`UPDATE shared_copies SET state = 'waiting'`).run()
    const upload = r.shared.provider.upload.bind(r.shared.provider)
    let calls = 0
    let release = () => {}
    ;(r.shared.provider as { upload: typeof upload }).upload = async (...args) => {
      calls += 1
      if (calls === 1) await new Promise<void>((resolve) => { release = resolve })
      return upload(...args)
    }
    const ticking = job.tick()
    await waitUntil(() => calls === 1, 'the first upload')
    meanwhile(r, card, a)
    release()
    await ticking
    return { r, calls: () => calls, b }
  }

  it('turning the project off stops the copies this tick already listed', async () => {
    const { r, calls, b } = await heldBatch((r) => expect(r.shared.chooseProjects({ all: false, names: [] })).toEqual({ ok: true }))
    expect(calls()).toBe(1)
    expect(files().map((f) => f.revisions)).toEqual([2, 1])
    // Drive holds it, so the orphan rule keeps it, waiting, for a card that names it again
    expect(r.copy(real(b))).toMatchObject({ state: 'waiting', remote_id: expect.any(String) })
  })

  it('a path that has just left its card is not uploaded', async () => {
    const { r, calls, b } = await heldBatch((r, card, a) => recordSharedCards(r.db, [{ kind: 'item', id: card, project: 'app', links: [{ path: a, real_path: real(a) }] }], new Date(r.clock.t).toISOString()))
    expect(calls()).toBe(1)
    expect(r.copy(real(b)).state).toBe('waiting')
  })
})

describe('counting and pacing (R3)', () => {
  const due = (r: Rig, ...paths: string[]) => {
    const next = paths.map((p) => r.copy(real(p)).next_try_at).filter((t): t is number => t !== null)
    if (next.length > 0) r.clock.t = Math.max(r.clock.t, Math.min(...next))
  }
  const MB = 1024 * 1024

  it('one always-failing 21 MB file next to a small one: the small one is copied, the big one gives up after 8, and the day’s bytes stay bounded', async () => {
    let bigPuts = 0
    const r = await rig({ fetchImpl: (input, init) => {
      if (init?.method === 'PUT' && ((init.body as Uint8Array | undefined)?.byteLength ?? 0) >= 21 * MB) {
        bigPuts += 1
        return Promise.reject(new Error('the link is too slow'))
      }
      return fetch(input, init)
    } })
    const big = r.file('big.pdf', Buffer.alloc(21 * MB, 1))
    r.card([big])
    const job = r.job(undefined, 1)
    await job.tick()
    const small = r.file('small.md', 'hi')
    r.card([small])
    r.clock.t += 30_000
    for (let i = 0; i < 12 && r.copy(real(big)).reason !== 'gave_up'; i++) {
      due(r, big)
      await job.tick()
    }
    expect(r.copy(real(small))).toMatchObject({ state: 'shared' })
    expect(r.copy(real(big))).toMatchObject({ state: 'failed', reason: 'gave_up', attempts: 8, next_try_at: r.clock.t + 86_400_000, size: 21 * MB, mtime_ms: Math.floor(statSync(big).mtimeMs) })
    expect(bigPuts).toBe(8)
    expect(getSharedLocation(r.db)).toMatchObject({ day_count: 9, day_bytes: 8 * 21 * MB + 2 })
    expect(r.shared.status().failures).toEqual([{ reason: 'gave_up', count: 1 }])
    // the hourly recheck: an unchanged file stays given up; a changed one waits again from 0
    r.clock.t += 61 * 60_000
    await job.tick()
    expect(r.copy(real(big))).toMatchObject({ state: 'failed', reason: 'gave_up' })
    expect(bigPuts).toBe(8)
    appendFileSync(big, 'more')
    r.clock.t += 61 * 60_000
    await job.tick()
    expect(r.copy(real(big))).toMatchObject({ attempts: 1, state: 'failed', reason: 'offline' })
    expect(bigPuts).toBe(9)
  }, 60_000)

  it('a copy that gave up is tried again once a day: nothing for 23 hours, one bytes request at 24, a day more when it fails, shared when it succeeds', async () => {
    let offline = true
    let sent = 0
    const r = await rig({ fetchImpl: (input, init) => {
      if (init?.method !== 'PUT') return fetch(input, init)
      if (((init.body as Uint8Array | undefined)?.byteLength ?? 0) > 0) sent += 1
      return offline ? Promise.reject(new Error('down')) : fetch(input, init)
    } })
    const path = r.file('a.md')
    r.card([path])
    const job = r.job(undefined, 1)
    await job.tick()
    for (let i = 0; i < 12 && r.copy(real(path)).reason !== 'gave_up'; i++) {
      due(r, path)
      await job.tick()
    }
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'gave_up', attempts: 8 })
    expect(sent).toBe(8)
    for (let day = 1; day <= 2; day++) {
      const gaveUp = r.clock.t
      expect(r.copy(real(path)).next_try_at).toBe(gaveUp + 24 * 3_600_000)
      for (let hour = 1; hour <= 23; hour++) {
        r.clock.t = gaveUp + hour * 3_600_000
        await job.tick()
      }
      expect(sent).toBe(7 + day)
      if (day === 2) offline = false
      r.clock.t = gaveUp + 24 * 3_600_000
      await job.tick()
      expect(sent).toBe(8 + day)
    }
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, reason: null, next_try_at: null })
    expect(files()).toHaveLength(1)
  }, 60_000)

  it('twelve due copies while the start request answers storageQuotaExceeded: nothing charged, no attempts, one paused job, copies untouched', async () => {
    const r = await rig()
    const paths = Array.from({ length: 12 }, (_, i) => r.file(`f${String(i).padStart(2, '0')}.md`))
    r.card(paths)
    fake.fail({ route: 'start', count: 1000, status: 403, error: 'storageQuotaExceeded' })
    // the read takes a moment, so the failure comes after the copies were recorded
    hooks.afterOpen = () => { r.clock.t += 1 }
    const job = r.job()
    for (let i = 0; i < 3; i++) {
      await job.tick()
      r.clock.t += 1_000
    }
    const starts = fake.state().log.filter((e) => e.method === 'POST' && e.path === '/upload/drive/v3/files')
    expect(starts).toHaveLength(1)
    expect(getSharedLocation(r.db)).toMatchObject({ day_count: 0, day_bytes: 0 })
    for (const path of paths) expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0, reason: null })
    expect(r.shared.status().paused).toEqual({ reason: 'storage_full', until: new Date(r.clock.t - 3_000 + 21_600).toISOString() })
    // the copy that was tried went to the back of the queue
    expect(listDueSharedCopies(r.db, r.clock.t, 50).map((c) => c.real_path)).toEqual([...paths.slice(1), paths[0]!].map(real))
  })

  it('a copy whose start request always answers 503 does not hold the head of the queue: the other is copied, and it gives up after 8', async () => {
    const r = await rig({ fetchImpl: async (input, init) => {
      if (init?.method === 'POST' && String(input).includes('uploadType=resumable') && typeof init.body === 'string' && init.body.includes('"x.md"')) {
        return new Response(JSON.stringify({ error: { code: 503, errors: [{ reason: 'backendError' }] } }), { status: 503, headers: { 'content-type': 'application/json' } })
      }
      return fetch(input, init)
    } })
    const x = r.file('x.md')
    r.card([x])
    const job = r.job()
    await job.tick()
    r.clock.t += 40_000
    const y = r.file('y.md')
    r.card([y])
    r.clock.t += 40_000
    for (let i = 0; i < 40 && r.copy(real(x)).reason !== 'gave_up'; i++) {
      r.clock.t = Math.max(r.clock.t, Date.parse(r.shared.status().paused?.until ?? '0'), r.copy(real(x)).next_try_at ?? 0)
      await job.tick()
    }
    expect(r.copy(real(y))).toMatchObject({ state: 'shared' })
    expect(r.copy(real(x))).toMatchObject({ state: 'failed', reason: 'gave_up', attempts: 8 })
    expect(getSharedLocation(r.db).day_count).toBe(1)
  })

  it('twelve due copies while offline: nothing charged, no attempts, the job paused 30 s, 2 min, and over again after a success', async () => {
    let offline = false
    const r = await rig({ fetchImpl: (input, init) => (offline ? Promise.reject(new Error('down')) : fetch(input, init)) })
    const paths = Array.from({ length: 12 }, (_, i) => r.file(`f${String(i).padStart(2, '0')}.md`))
    r.card(paths)
    offline = true
    const job = r.job()
    await job.tick()
    expect(Date.parse(r.shared.status().paused!.until) - r.clock.t).toBe(30)
    r.clock.t += 30
    await job.tick()
    expect(r.shared.status().paused).toMatchObject({ reason: 'offline' })
    expect(Date.parse(r.shared.status().paused!.until) - r.clock.t).toBe(120)
    expect(getSharedLocation(r.db)).toMatchObject({ day_count: 0, day_bytes: 0 })
    for (const path of paths) expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
    offline = false
    r.clock.t += 120
    await job.tick()
    expect(r.shared.status().paused).toBeNull()
    expect(files()).toHaveLength(5)
    // after a success the pause starts over at 30 s
    offline = true
    await job.tick()
    expect(Date.parse(r.shared.status().paused!.until) - r.clock.t).toBe(30)
  })

  it('the bytes request answers storageQuotaExceeded every time: counted against the copy, the job paused too, and given up after 8 bytes requests', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail({ route: 'put', count: 1000, status: 403, error: 'storageQuotaExceeded' })
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'storage_full', attempts: 1, size: statSync(path).size, mtime_ms: Math.floor(statSync(path).mtimeMs) })
    expect(r.shared.status().paused).toMatchObject({ reason: 'storage_full' })
    expect(Date.parse(r.shared.status().paused!.until) - r.clock.t).toBe(21_600)
    for (let i = 0; i < 20 && r.copy(real(path)).reason !== 'gave_up'; i++) {
      r.clock.t = Math.max(r.clock.t, Date.parse(r.shared.status().paused?.until ?? '0'), r.copy(real(path)).next_try_at ?? 0)
      await job.tick()
    }
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'gave_up', attempts: 8 })
    expect(puts()).toBe(8)
    expect(getSharedLocation(r.db).day_count).toBe(8)
  })

  it('the day’s count used up: no file is opened, read or hashed until the next hub day', async () => {
    const r = await rig()
    const day = hubDay(r.clock.t)
    for (let i = 0; i < 300; i++) takeSharedDayToken(r.db, day, 0)
    const path = r.file('a.md', 'one')
    r.card([path])
    let opens = 0
    let reads = 0
    hooks.afterOpen = () => { opens += 1 }
    hooks.onRead = () => { reads += 1 }
    const job = r.job()
    for (let i = 0; i < 10; i++) {
      await job.tick()
      r.clock.t += 61 * 60_000 / 10
    }
    expect([opens, reads]).toEqual([0, 0])
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
    r.clock.t = Date.UTC(2026, 11, 1, 12)
    await job.tick()
    expect(r.copy(real(path)).state).toBe('shared')
    expect(opens).toBeGreaterThan(0)
  })

  it('a day stored far ahead (a clock that was once ahead) does not freeze the caps: the real day starts over at 1', async () => {
    const r = await rig()
    for (let i = 0; i < 300; i++) takeSharedDayToken(r.db, '2099-01-01', 1)
    expect(r.shared.status().today).toMatchObject({ files: 0, bytes: 0 })
    const path = r.file('a.md')
    r.card([path])
    await r.job().tick()
    expect(r.copy(real(path)).state).toBe('shared')
    expect(getSharedLocation(r.db)).toMatchObject({ day: hubDay(r.clock.t), day_count: 1 })
    expect(r.shared.status().today).toMatchObject({ files: 1 })
  })

  it('only this copy’s size not fitting the day’s bytes skips it, unread, and the tick goes on', async () => {
    const r = await rig()
    takeSharedDayToken(r.db, hubDay(r.clock.t), SHARED_DAY_BYTES - 10)
    const big = r.file('big.md', 'x'.repeat(11))
    const small = r.file('small.md', 'x'.repeat(10))
    r.card([big, small])
    let reads = 0
    hooks.onRead = () => { reads += 1 }
    await r.job().tick()
    expect(r.copy(real(big))).toMatchObject({ state: 'waiting', attempts: 0 })
    expect(r.copy(real(small)).state).toBe('shared')
    expect(reads).toBe(1)
  })

  it('a link that never passes: one upload, then the metadata only, then given up after 8', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail({ route: 'put', count: 1000, link: 'https://example.com/x' })
    fake.fail({ route: 'get', count: 1000, link: 'https://example.com/x' })
    const job = r.job()
    await job.tick()
    const id = files()[0]!.id
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'link', attempts: 1, remote_id: id, link: null, md5: files()[0]!.md5 })
    expect(r.copy(real(path)).next_try_at! - r.clock.t).toBe(21_600)
    for (let i = 0; i < 10 && r.copy(real(path)).reason !== 'gave_up'; i++) {
      due(r, path)
      await job.tick()
    }
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'gave_up', attempts: 8, next_try_at: r.clock.t + 86_400 })
    expect(puts()).toBe(1)
    expect(fake.state().log.filter((e) => e.method === 'GET' && e.path === `/drive/v3/files/${id}`)).toHaveLength(8)
    expect(getSharedLocation(r.db).day_count).toBe(1)
  })
})

describe('an upload’s result is never lost (R4)', () => {
  it('the bytes land and the answer is 503: the session is asked, and there is one Drive file', async () => {
    let puts = 0
    const r = await rig({ fetchImpl: async (input, init) => {
      const res = await fetch(input, init)
      if (init?.method !== 'PUT' || ++puts !== 1) return res
      return new Response(JSON.stringify({ error: { code: 503, errors: [{ reason: 'backendError' }] } }), { status: 503, headers: { 'content-type': 'application/json' } })
    } })
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    await job.tick()
    r.clock.t += 2 * 3_600_000
    await job.tick()
    expect(files()).toHaveLength(1)
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, remote_id: files()[0]!.id })
  })

  it('the clock jumps 6 minutes during every bytes request: one Drive file after three ticks, the copy shared', async () => {
    const holder: { r?: Rig } = {}
    const r = await rig({ fetchImpl: (input, init) => {
      if (init?.method === 'PUT' && init.body instanceof Uint8Array && init.body.byteLength > 0) holder.r!.clock.t += 6 * 60_000
      return fetch(input, init)
    } })
    holder.r = r
    const path = r.file('big.md', 'big')
    r.card([path])
    const job = r.job()
    for (let i = 0; i < 3; i++) await job.tick()
    expect(files()).toHaveLength(1)
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', remote_id: files()[0]!.id })
    expect(getSharedLocation(r.db).day_count).toBe(1)
  })

  it('a project turned off and on (and off, on) during a new file’s first upload leaves one Drive file', async () => {
    const r = await rig()
    const path = r.file('a.md')
    const card = r.card([path])
    const upload = r.shared.provider.upload.bind(r.shared.provider)
    let release = () => {}
    let calls = 0
    ;(r.shared.provider as { upload: typeof upload }).upload = async (...args) => {
      calls += 1
      if (calls === 1) await new Promise<void>((resolve) => { release = resolve })
      return upload(...args)
    }
    const job = r.job()
    const ticking = job.tick()
    await waitUntil(() => calls === 1, 'the upload')
    for (let i = 0; i < 2; i++) {
      r.shared.chooseProjects({ all: false, names: [] })
      r.shared.chooseProjects({ all: false, names: ['app'] })
      // the scan that follows records the card's link again
      recordSharedCards(r.db, [{ kind: 'item', id: card, project: 'app', links: [{ path, real_path: real(path) }] }], new Date(r.clock.t).toISOString())
    }
    release()
    await ticking
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', remote_id: files()[0]!.id })
    r.clock.t += 2 * 3_600_000
    await job.tick()
    expect(files()).toHaveLength(1)
  })

  it('a busy database at the write of the Drive id: the id is recorded on the second try', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    let busy = 0
    hooks.beforeWrite = (patch) => {
      if (typeof patch.remote_id === 'string' && busy++ === 0) throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
    }
    const job = r.job()
    await job.tick()
    expect(busy).toBe(2)
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', remote_id: files()[0]!.id })
    r.clock.t += 2 * 3_600_000
    await job.tick()
    expect(files()).toHaveLength(1)
  })
})

describe('the sign-in and the folders tell the truth (R5)', () => {
  it('a refresh answered invalid_client: needs_reconnect, the tick ends, the copy put back, nothing charged', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    r.shared.dropAccess()
    fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })
    await r.job().tick()
    expect(r.shared.status()).toMatchObject({ state: 'needs_reconnect', problem: 'bad_client', paused: null })
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
    expect(getSharedLocation(r.db).day_count).toBe(0)
  })

  it('Disconnect stops the job’s upload before it tells Google', async () => {
    const gates = { put: false, revoke: false, releaseRevoke: () => {} }
    let aborted = false
    const r = await rig({ fetchImpl: (input, init) => {
      if (init?.method === 'PUT' && !gates.put) {
        gates.put = true
        return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }))
      }
      if (String(input).endsWith('/revoke')) {
        gates.revoke = true
        return new Promise<Response>((resolve) => { gates.releaseRevoke = () => resolve(fetch(input, init)) })
      }
      return fetch(input, init)
    } })
    r.card([r.file('a.md')])
    const job = r.job()
    r.shared.onChange(() => job.nudge())
    const ticking = job.tick()
    await waitUntil(() => gates.put, 'the PUT')
    const disconnecting = r.shared.disconnect()
    await waitUntil(() => gates.revoke, 'the revoke')
    expect(aborted).toBe(true)
    gates.releaseRevoke()
    expect(await disconnecting).toEqual({ ok: true, told_google: true })
    await ticking
    expect(files()).toEqual([])
  })

  it('a root binned while the job runs gets a new root at the next hourly check, not copies filed into the bin for ever', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    const job = r.job()
    await job.tick()
    const first = getSharedLocation(r.db).root_id!
    fake.trash(first)
    r.clock.t += 61 * 60_000
    const b = r.file('b.md')
    r.card([b])
    await job.tick()
    const s = getSharedLocation(r.db)
    expect(s.root_id).not.toBe(first)
    const bFile = files().find((f) => f.name === 'b.md')!
    expect(bFile).toMatchObject({ trashed: false, parents: [s.folders.app] })
    expect(folders().find((f) => f.id === s.folders.app)).toMatchObject({ parents: [s.root_id], trashed: false })
    expect(r.copy(real(b))).toMatchObject({ state: 'shared', remote_id: bFile.id })
  })
})

describe('the pass is cheap, and the two guards (R6)', () => {
  it('a full pass runs at most once every 30 seconds unless a nudge asks for one', async () => {
    const r = await rig()
    const job = r.job()
    await job.tick()
    expect(hooks.passes).toBe(1)
    const a = r.file('a.md')
    r.card([a])
    r.clock.t += 15_000
    await job.tick()
    expect(hooks.passes).toBe(1)
    expect(r.copy(real(a))).toBeUndefined()
    r.clock.t += 15_000
    await job.tick()
    expect(hooks.passes).toBe(2)
    expect(r.copy(real(a)).state).toBe('shared')
    // a nudge asks for one at once
    const b = r.file('b.md')
    r.card([b])
    job.nudge()
    await waitUntil(() => hooks.passes === 3 && r.copy(real(b))?.state === 'shared', 'the nudged pass')
  })

  it('no copy is listed or uploaded while the state is needs_reconnect', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    r.shared.markNeedsReconnect()
    const job = r.job()
    for (let i = 0; i < 3; i++) {
      await job.tick()
      r.clock.t += 30_000
    }
    expect(hooks.listed).toBe(0)
    expect(files()).toEqual([])
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
  })

  it('each copy is started only while the state is still connected', async () => {
    let state: ReturnType<SharedLocation['state']> = 'connected'
    const r = await rig({ fetchImpl: (input, init) => {
      // the sign-in needs renewing while the first copy's bytes leave
      if (init?.method === 'PUT') state = 'needs_reconnect'
      return fetch(input, init)
    } })
    r.card([r.file('a.md'), r.file('b.md')])
    await r.job({ ...r.shared, state: () => state }).tick()
    expect(files().map((f) => f.name)).toEqual(['a.md'])
    expect(hooks.listed).toBe(1)
  })
})

describe('a file is copied only while a card that is still open names it (R2)', () => {
  it('a card closed, or a plan archived, before the first upload sends nothing', async () => {
    const r = await rig()
    const a = r.file('closed-item.md')
    const b = r.file('archived-row.md')
    const card = r.card([a])
    upsertBoard(r.db, { project: 'app', stream: 'main', agent: 'claude', title: 'Plan', rows: [{ label: 'one', status: 'partial', note: b }] })
    // a scan records both links while the hub waits for a reconnect, so nothing is sent yet
    await r.job({ ...r.shared, state: () => 'needs_reconnect' }).tick()
    expect(listSharedFiles(r.db, 10).files.map((f) => f.path).sort()).toEqual([a, b].sort())
    resolveItem(r.db, card)
    const plan = findBoard(r.db, 'app', 'Plan')!
    expect(archiveBoard(r.db, plan.id, plan.revision)).toBe(true)
    const job = r.job()
    for (let i = 0; i < 3; i++) {
      r.clock.t += 61 * 60_000
      await job.tick()
    }
    expect(files()).toEqual([])
    expect(getSharedLocation(r.db).day_count).toBe(0)
    // the closed card keeps its links, so it can still show them
    expect(listSharedFiles(r.db, 10).files).toHaveLength(2)
  })

  it('after a first upload, a change to the file is not sent again once the card is closed', async () => {
    const r = await rig()
    const path = r.file('plan.md', 'one')
    const card = r.card([path])
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path)).state).toBe('shared')
    writeFileSync(path, 'one two')
    resolveItem(r.db, card)
    r.clock.t += 61 * 60_000
    r.card([r.file('other.md')])
    await job.tick()
    r.clock.t += 61 * 60_000
    await job.tick()
    expect(files().find((f) => f.name === 'plan.md')!.revisions).toBe(1)
    expect(r.copy(real(path)).state).toBe('shared')
  })
})

describe('the folders map and folder names (R2)', () => {
  it.each(['constructor', 'toString', '__proto__'])('a project named %s gets its folder', async (project) => {
    const r = await rig({ projects: [project] })
    const path = r.file('a.md')
    r.card([path], { project })
    await r.job().tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0 })
    const folder = folders().find((f) => f.name === project)!
    expect(Object.hasOwn(getSharedLocation(r.db).folders, project)).toBe(true)
    expect(getSharedLocation(r.db).folders[project]).toBe(folder.id)
    expect(files()[0]!.parents).toEqual([folder.id])
  })

  it('a folder name is cut to 100 whole characters, never half of a pair', async () => {
    const r = await rig({ projects: [] })
    chooseSharedProjects(r.db, { all: true, names: [] })
    r.card([r.file('a.md')], { project: `${'p'.repeat(99)}😀x` })
    r.card([r.file('b.md')], { project: `${'q'.repeat(100)}😀` })
    await r.job().tick()
    expect(folders().map((f) => f.name).sort()).toEqual(['Agent Inbox', `${'p'.repeat(99)}😀`, 'q'.repeat(100)].sort())
  })
})

describe('two viewers (§8.2)', () => {
  it('upload each file once', async () => {
    const r = await rig()
    r.card(['a.md', 'b.md', 'c.md'].map((name) => r.file(name)))
    await Promise.all([r.job().tick(), r.job().tick()])
    await r.jobs[0]!.tick()
    await r.jobs[1]!.tick()
    expect(files().map((f) => f.name).sort()).toEqual(['a.md', 'b.md', 'c.md'])
    expect(puts()).toBe(3)
    // the second viewer was refused the lease, so it counted no upload
    expect(getSharedLocation(r.db).day_count).toBe(3)
  })

  it('leaves a copy stop() cut off uploading, until another viewer takes the expired lease', async () => {
    let held = false
    const r = await rig({
      fetchImpl: (input, init) => (init?.method === 'PUT' && !held
        ? (held = true, new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))))
        : fetch(input, init)),
    })
    const path = r.file('a.md')
    r.card([path])
    const first = r.job()
    const ticking = first.tick()
    await waitUntil(() => held, 'the PUT')
    first.stop()
    await ticking
    expect(r.copy(real(path)).state).toBe('uploading')
    // another viewer, signed in but waiting for a reconnect, scans and takes the lease, and uploads nothing
    r.clock.t += 5 * 60_000 + 1
    await r.job({ ...r.shared, state: () => 'needs_reconnect' }).tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0 })
    expect(files()).toEqual([])
  })

  it('picks up a copy a restart cut off, however late in the dead job’s lease it started', async () => {
    let held = false
    const r = await rig({
      fetchImpl: (input, init) => (init?.method === 'PUT' && !held
        ? (held = true, new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))))
        : fetch(input, init)),
    })
    const first = r.job()
    // the lease is claimed at t0; the upload starts 30 s later, so its row is younger than the lease
    await first.tick()
    r.clock.t += 30_000
    const path = r.file('a.md')
    r.card([path])
    const ticking = first.tick()
    await waitUntil(() => held, 'the PUT')
    first.stop()
    await ticking
    expect(r.copy(real(path)).state).toBe('uploading')
    // the dead job's lease runs out at t0 + 5 min; the new job takes it at the first tick after that
    r.clock.t += 5 * 60_000 - 30_000 + 1_000
    await r.job().tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(files()).toHaveLength(1)
  })

  it('another owner’s takeover during a send: the Drive id is still recorded, so the next upload replaces that file', async () => {
    const put = { held: false, release: () => {} }
    const r = await rig({
      fetchImpl: (input, init) => (init?.method === 'PUT' && !put.held
        ? (put.held = true, new Promise<Response>((resolve) => { put.release = () => resolve(fetch(input, init)) }))
        : fetch(input, init)),
    })
    const path = r.file('a.md')
    r.card([path])
    const job = r.job()
    const ticking = job.tick()
    await waitUntil(() => put.held, 'the PUT')
    // before the upload, the job claimed the lease for the bytes request's limit plus two minutes
    expect(getSharedLocation(r.db).lease_until).toBe(r.clock.t + r.shared.provider.sendLimitMs(statSync(path).size) + 120_000)
    // the upload outlives the lease and another viewer takes it over
    r.clock.t = getSharedLocation(r.db).lease_until!
    expect(claimSharedLease(r.db, 'another viewer', r.clock.t, 300_000)).toBe('taken')
    expect(r.copy(real(path)).state).toBe('waiting')
    put.release()
    await ticking
    const id = files()[0]!.id
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0, remote_id: id })
    r.clock.t += 300_000
    await r.job().tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', remote_id: id })
    expect(files()).toEqual([expect.objectContaining({ id, revisions: 2 })])
  })
})
