// The shared location's job (spec §3, §5.2, §6.4, §6.5, §8.2): real SQLite, the loopback stand-in for
// Google, the test vault, a scratch home, an injected clock and retryScale 0.001. Every tick is run by
// the test (the job's own first tick is pushed far away), so nothing runs between assertions.
import { appendFileSync, mkdirSync, utimesSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chooseSharedProjects, claimSharedLease, getSharedLocation, insertItem, listSharedFiles, openDb, recordSharedCard, resolveItem, SHARED_DAY_BYTES, takeSharedDayToken, updateSharedCopy,
  type SharedCopy,
} from '../src/store.js'
import { createSharedLocation, hubDay, type SharedLocation } from '../src/shared-location.js'
import { startSharedUploader } from '../src/shared-uploader.js'
import { googleDrive, testEndpoints } from '../src/shared-google.js'
import { testVault } from '../src/shared-vault.js'
import { FAKE_CLIENT, startFakeGoogle, type FakeGoogle } from './fake-google.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

// a seam into the file read, so a test can make a file change while it is read
const hooks = vi.hoisted(() => ({ failRead: false }))
vi.mock('../src/remote-file.js', async (original) => {
  const real = await original<typeof import('../src/remote-file.js')>()
  const { closeSync } = await import('node:fs')
  return { ...real, fileStream: (...args: Parameters<typeof real.fileStream>) => {
    if (!hooks.failRead) return real.fileStream(...args)
    closeSync(args[0])
    return new ReadableStream({ pull: (c) => c.error(new Error('the file changed while it was read')) })
  } }
})

let fake: FakeGoogle
beforeAll(async () => { fake = await startFakeGoogle() })
afterAll(async () => { await fake.close() })

interface Rig {
  db: Database.Database
  dir: string
  home: string
  clock: { t: number }
  shared: SharedLocation
  jobs: Array<ReturnType<typeof startSharedUploader>>
  job: (shared?: SharedLocation) => ReturnType<typeof startSharedUploader>
  file: (rel: string, text?: string | Buffer) => string
  card: (paths: string[], over?: Record<string, unknown>) => string
  copy: (path: string) => SharedCopy
}
const rigs: Rig[] = []
beforeEach(async () => {
  hooks.failRead = false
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
    db, dir, vault: testVault(), provider: googleDrive(testEndpoints(fake.url), over.fetchImpl), endpoints: 'test', now: () => clock.t,
    schedule: (fn) => { timers.push(fn); return { cancel: () => {} } },
  })
  const jobs: Rig['jobs'] = []
  const r: Rig = {
    db, dir, home, clock, shared, jobs,
    job: (s = shared) => {
      const job = startSharedUploader(db, s, { home, now: () => clock.t, retryScale: 0.001, firstDelayMs: 1e9, tickMs: 1e9 })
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
    await shared.connect({ client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret })
    fake.approve(shared.status().code!.user_code)
    clock.t += 5_000
    timers.shift()!()
    await waitUntil(() => shared.state() === 'connected', 'connected')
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
    ['drive_busy', { route: 'start' as const, count: 1, status: 403, error: 'userRateLimitExceeded' }, 30],
    ['storage_full', { route: 'start' as const, count: 1, status: 403, error: 'storageQuotaExceeded' }, 21_600],
    ['upload_host', { route: 'start' as const, count: 1, location: 'http://127.0.0.2:1/upload/session/x' }, 21_600],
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
    offline = false
    due(r, path)
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'shared', attempts: 0, reason: null })
    expect(files()).toHaveLength(1)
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
    fake.fail({ route: 'start', count: 2, status: 401 })
    await job.tick()
    expect(r.shared.state()).toBe('needs_reconnect')
    expect(r.copy(real(b))).toMatchObject({ state: 'waiting', attempts: 0 })
    expect(listSharedFiles(r.db, 10).files.find((f) => f.path === b)).toEqual({ kind: 'item', id: expect.any(String), path: b, state: 'waiting', reason: 'needs_reconnect' })
    // while it lasts the scan still runs, and nothing is uploaded
    const c = r.file('c.md')
    r.card([c])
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

  it('makes a binned project folder again once, in the same tick', async () => {
    const r = await rig()
    r.card([r.file('a.md')])
    const job = r.job()
    await job.tick()
    fake.trash(getSharedLocation(r.db).folders.app!)
    const b = r.file('b.md')
    r.card([b])
    await job.tick()
    expect(r.copy(real(b))).toMatchObject({ state: 'shared', attempts: 0 })
    expect(folders().filter((f) => f.name === 'app' && !f.trashed)).toHaveLength(1)
    expect(files().find((f) => f.name === 'b.md')!.parents).toEqual([getSharedLocation(r.db).folders.app])
  })

  it('keeps one Drive file after a bad link, and replaces after a checksum mismatch', async () => {
    const r = await rig()
    const path = r.file('a.md')
    r.card([path])
    fake.fail({ route: 'put', count: 1, link: 'https://example.com/x' })
    const job = r.job()
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'refused', link: null, remote_id: files()[0]!.id })
    due(r, path)
    fake.fail({ route: 'put', count: 1, md5: '0'.repeat(32) })
    await job.tick()
    expect(r.copy(real(path))).toMatchObject({ state: 'failed', reason: 'mismatch', md5: null, attempts: 2 })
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
    const { r, calls, b } = await heldBatch((r, card, a) => recordSharedCard(r.db, 'item', card, 'app', [{ path: a, real_path: real(a) }], new Date(r.clock.t).toISOString()))
    expect(calls()).toBe(1)
    expect(r.copy(real(b)).state).toBe('waiting')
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

  it('writes a copy back to waiting when its job is refused the lease before the result', async () => {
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
    // the upload outlives the lease and another viewer claims it
    r.clock.t += 5 * 60_000 + 1
    expect(claimSharedLease(r.db, 'another viewer', r.clock.t, 300_000)).toBe('taken')
    put.release()
    await ticking
    // its result is dropped: the next holder replaces nothing and starts again
    expect(r.copy(real(path))).toMatchObject({ state: 'waiting', attempts: 0, remote_id: null })
  })
})
