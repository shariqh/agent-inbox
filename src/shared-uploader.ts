// The shared location's job: it scans the cards whose projects are turned on, records which of their
// files may be copied (src/shared-rule.ts), and uploads them one at a time into the person's own
// Drive, under "Agent Inbox/<project>". VIEWER PROCESS ONLY: nothing in the stdio MCP server's import
// graph may reach this module (test/prstate.test.ts). Started by src/viewer-server.ts alone.
//
// Fixed program code: no agent or AI model chooses a file, a folder or a call. Caps: 20 files per
// card, 300 uploads and 500 MB per hub day, charged as the bytes are about to leave, 5 copies and 60 s
// per tick, 8 attempts per copy. Trouble with the account or the link pauses the job, not the copy. A
// lease in the database keeps two viewers from uploading the same file. Logs carry counts and words only.
// Architecture notes: docs/architecture/remote-inbox.md.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname } from 'node:path'
import type Database from 'better-sqlite3'
import {
  claimSharedLease, getSharedLocation, listDueSharedCopies, listSharedCandidates, listSharedRecheck, readSnapshotState,
  keepSharedRemoteId, recordSharedCards, setSharedFolders, sharedDayLeft, sharedNameTaken, startSharedUpload, takeSharedDayToken, updateSharedCopy,
  type SharedCopy, type SharedCopyState,
} from './store.js'
import { fileStream, openLinkedFile } from './remote-file.js'
import { sharedCardFiles } from './shared-rule.js'
import { ProviderError } from './shared-provider.js'
import { hubDay, type SharedLocation } from './shared-location.js'

const LEASE_MS = 300_000
const LEASE_RENEW_MS = 240_000
const HOUR_MS = 3_600_000
// the least time between two full passes a nudge did not ask for
const PASS_MS = 30_000
const LONG_MS = 6 * HOUR_MS
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000]
// the attempts after which a copy gives up: tried again once a day, and at once when its file changes
const GIVE_UP = 8
const DAY_MS = 24 * HOUR_MS
// trouble with the account or the link: before the bytes leave, it pauses the job and puts the copy back
// (a client Google refuses, `bad_client`, ends the tick too, as a sign-in to renew)
const PAUSE_WORDS = new Set(['offline', 'busy', 'storage_full', 'upload_host'])
const MIME: Record<string, string> = {
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain', '.log': 'text/plain', '.json': 'application/json',
  '.yaml': 'application/yaml', '.yml': 'application/yaml', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.pdf': 'application/pdf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
}
// the job's own outcomes: a job told to stop, a sign-in to renew, a day used up
type Halt = 'aborted' | 'reconnect' | 'day'
class Halted extends Error {
  constructor(readonly why: Halt) { super(`shared location: ${why}`) }
}
type Card = Parameters<typeof sharedCardFiles>

/** A Drive folder name for a project: no slashes or control characters, at most 100 whole characters (code points). */
const folderName = (project: string): string =>
  Array.from(project.replace(/[/\\\u0000-\u001f\u007f]/g, '').trim()).slice(0, 100).join('').trim() || 'Project'

async function readWhole(fd: number, size: number, signal: AbortSignal): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  const reader = fileStream(fd, size, { signal }).getReader()
  for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value)
  return Buffer.concat(chunks)
}
const md5 = (bytes: Buffer): string => createHash('md5').update(bytes).digest('hex')

export function startSharedUploader(db: Database.Database, shared: SharedLocation, opts: {
  home?: string; now?: () => number; retryScale?: number; firstDelayMs?: number; tickMs?: number
} = {}): { stop(): void; nudge(): void; tick(): Promise<void> } {
  const home = opts.home ?? homedir()
  const now = opts.now ?? Date.now
  const scale = opts.retryScale ?? 1
  const owner = randomUUID()
  const provider = shared.provider
  let leaseUntil = 0
  let busy = false
  let again = false
  let stopped = false
  let fullDue = true
  let lastFull = 0
  let lastRecheck = 0
  let domains = ''
  // when the root and each project folder were last found usable: each is checked again after an hour
  let rootCheckedAt: number | null = null
  const folderCheckedAt = new Map<string, number>()
  const recent = (at: number | null | undefined): boolean => at !== null && at !== undefined && now() - at < HOUR_MS
  let controller = new AbortController()
  let timer: NodeJS.Timeout | null = null
  let pause: { reason: string; until: number } | null = null
  let pauseStep = 0
  const iso = () => new Date(now()).toISOString()
  const write = (copy: SharedCopy, expected: SharedCopyState, patch: Partial<SharedCopy>) =>
    updateSharedCopy(db, copy.real_path, expected, { ...patch, updated_at: iso() })
  const fail = (copy: SharedCopy, expected: SharedCopyState, reason: string, waitMs?: number, extra: Partial<SharedCopy> = {}): void => {
    const attempts = copy.attempts + 1
    if (attempts >= GIVE_UP) {
      write(copy, expected, { ...extra, state: 'failed', reason: 'gave_up', attempts, next_try_at: Math.round(now() + DAY_MS * scale) })
      return
    }
    const wait = waitMs ?? BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1]! + Math.random() * 1000
    write(copy, expected, { ...extra, state: 'failed', reason, attempts, next_try_at: Math.round(now() + wait * scale) })
  }
  // a copy put back as it was, no attempt counted: in its place in the queue, or with `last` at its back
  const putBack = (copy: SharedCopy, last = false) =>
    updateSharedCopy(db, copy.real_path, 'uploading', { state: copy.state, reason: copy.reason, updated_at: last ? iso() : copy.updated_at })
  /** Pauses the job for trouble with the account or the link: 30 s, 2, 10, 30, then 60 minutes; 6 hours for a full Drive. */
  function holdJob(word: string): void {
    const wait = word === 'storage_full' ? LONG_MS : BACKOFF_MS[Math.min(pauseStep, BACKOFF_MS.length - 1)]!
    pauseStep += 1
    pause = { reason: word, until: now() + Math.round(wait * scale) }
    shared.setPause(pause)
  }

  /** Claims the lease until `ms` from now (taking it over resets the uploads a gone job left); false when another viewer holds it. */
  function claim(ms: number): boolean {
    if (claimSharedLease(db, owner, now(), ms) === 'refused') return false
    leaseUntil = now() + ms
    return true
  }
  /** Holds the lease, renewing it only when under 4 minutes are left. */
  const lease = (): boolean => leaseUntil - now() >= LEASE_RENEW_MS || claim(LEASE_MS)
  /** A write of the Drive id, tried up to three times, 100 ms apart, while the database answers busy. */
  async function written(write: () => boolean): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      try {
        return write()
      } catch (error) {
        if (tries === 3 || (error as { code?: unknown }).code !== 'SQLITE_BUSY') throw error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }

  /** The scan; with `readFiles`, also the hourly recheck, which reads files (not on a day whose files are used up). */
  async function fullPass(readFiles: boolean): Promise<void> {
    const versions = readSnapshotState(db).domains
    const seen = `${versions.items}|${versions.board_rows}`
    if (!fullDue && (now() - lastFull < PASS_MS || (seen === domains && now() - lastFull < HOUR_MS))) return
    fullDue = false
    domains = seen
    lastFull = now()
    const { items, rows } = listSharedCandidates(db)
    recordSharedCards(db, [
      ...items.map((item) => ({ kind: 'item' as const, id: item.id, project: item.project, links: sharedCardFiles(...([item, item, home] as unknown as Card)) })),
      ...rows.map(({ row, board }) => ({ kind: 'row' as const, id: row.id, project: board.project, links: sharedCardFiles(...([row, board, home] as unknown as Card)) })),
    ], iso(), { prune: true })
    if (!readFiles || now() - lastRecheck < HOUR_MS) return
    lastRecheck = now()
    for (const copy of listSharedRecheck(db, now() - HOUR_MS, now() - 14 * 24 * HOUR_MS)) {
      const file = openLinkedFile(copy.real_path, home)
      if (!file.ok) continue
      try {
        const mtime = Math.floor(fstatSync(file.fd).mtimeMs)
        if (file.size === copy.size && mtime === copy.mtime_ms) {
          closeSync(file.fd)
          continue
        }
        // a copy that gave up waits again, from no attempts, once its file changes
        if (copy.state === 'failed') {
          closeSync(file.fd)
          write(copy, 'failed', { state: 'waiting', reason: null, attempts: 0, next_try_at: null })
          continue
        }
        const sum = md5(await readWhole(file.fd, file.size, controller.signal))
        write(copy, 'shared', sum === copy.md5 ? { mtime_ms: mtime } : { state: 'waiting' })
      } catch {
        // a file that can't be read now is looked at again next hour
      }
    }
  }

  /**
   * The project's Drive folder, made (with the root) when absent or no longer usable. The root and each
   * folder are checked (a binned one, or one in a binned folder, is not usable) at most once an hour.
   */
  async function projectFolder(project: string, signal: AbortSignal): Promise<string> {
    let s = getSharedLocation(db)
    let root = s.root_id
    if (root !== null && !recent(rootCheckedAt)) {
      if ((await provider.check(await shared.accessToken(), root, signal)).usable) rootCheckedAt = now()
      else root = null
    }
    if (root === null) {
      const made = await provider.makeFolder(await shared.accessToken(), { name: 'Agent Inbox', parentId: null }, signal)
      setSharedFolders(db, { root_id: made.id, root_link: made.link, folders: {} })
      rootCheckedAt = now()
      folderCheckedAt.clear()
      s = getSharedLocation(db)
      root = made.id
    }
    // an own key only: a project named `constructor` or `__proto__` is a name like any other
    let id = Object.hasOwn(s.folders, project) ? s.folders[project]! : null
    if (id !== null && !recent(folderCheckedAt.get(project)) && !(await provider.check(await shared.accessToken(), id, signal)).usable) id = null
    if (id === null) {
      id = (await provider.makeFolder(await shared.accessToken(), { name: folderName(project), parentId: root }, signal)).id
      setSharedFolders(db, { root_id: root, root_link: s.root_link, folders: { ...s.folders, [project]: id } })
    }
    if (!recent(folderCheckedAt.get(project))) folderCheckedAt.set(project, now())
    return id
  }
  function forgetFolder(project: string): void {
    const s = getSharedLocation(db)
    const { [project]: _gone, ...folders } = s.folders
    setSharedFolders(db, { root_id: s.root_id, root_link: s.root_link, folders })
    folderCheckedAt.delete(project)
    rootCheckedAt = null
  }

  /** The file's Drive name, chosen once: its own, or with its folder's name when the project has it already. */
  function chooseName(copy: SharedCopy): string {
    const base = basename(copy.real_path)
    const ext = extname(base)
    const parent = basename(dirname(copy.real_path))
    let name = base
    for (let n = 1; sharedNameTaken(db, copy.project, name); n++) name = `${base.slice(0, base.length - ext.length)} (${parent}${n === 1 ? '' : ` ${n}`})${ext}`
    write(copy, 'uploading', { name })
    return name
  }

  /** Runs a Drive request for the copy in its project's folder, with §6.5's repeats: a fresh token after a 401, a new file for a missing one, a folder made again. */
  async function inFolder<T>(copy: SharedCopy, signal: AbortSignal, request: (access: string, parentId: string, remoteId: string | null) => Promise<T>): Promise<T> {
    let remoteId = copy.remote_id
    let authRetried = false
    let folderRetried = false
    for (;;) {
      try {
        const parentId = await projectFolder(copy.project, signal)
        return await request(await shared.accessToken(), parentId, remoteId)
      } catch (error) {
        if (signal.aborted) throw new Halted('aborted')
        const word = error instanceof ProviderError ? error.word : 'refused'
        if (word === 'auth' && !authRetried) {
          authRetried = true
          shared.dropAccess()
        } else if (word === 'auth' || word === 'invalid_grant' || word === 'bad_client') {
          shared.markNeedsReconnect()
          throw new Halted('reconnect')
        } else if (word === 'not_found' && remoteId !== null) {
          remoteId = null
          write(copy, 'uploading', { remote_id: null, link: null })
        } else if (word === 'parent_gone' && !folderRetried) {
          folderRetried = true
          forgetFolder(copy.project)
        } else throw word === 'parent_gone' ? new ProviderError('refused') : error
      }
    }
  }

  /** The copy's link is `link` (a good one, or null): shared, or failed `link` with the Drive id and checksum kept, so a retry asks for the link only. */
  function linked(copy: SharedCopy, link: string | null, sent: Partial<SharedCopy>): void {
    if (link === null) return fail(copy, 'uploading', 'link', LONG_MS, { md5: sent.md5, size: sent.size, mtime_ms: sent.mtime_ms })
    write(copy, 'uploading', { state: 'shared', ...sent, link, sent_at: now() })
    pauseStep = 0
    pause = null
    shared.setPause(null)
  }

  /**
   * One copy, by §8.2's steps. `skip`: it does not fit the day's bytes, and the tick goes on; `stop`
   * ends this tick's uploads (the day's files used up, a pause, the lease, a job told to stop).
   */
  async function upload(copy: SharedCopy, signal: AbortSignal): Promise<'done' | 'skip' | 'stop'> {
    let real: string | null = null
    try {
      real = realpathSync.native(copy.real_path)
    } catch {
      // gone
    }
    const file = real === copy.real_path ? openLinkedFile(copy.real_path, home) : ({ ok: false, reason: 'not_found' } as const)
    if (!file.ok) return fail(copy, copy.state, file.reason, HOUR_MS), 'done'
    let mtime = 0
    try {
      const opened = fstatSync(file.fd)
      const named = statSync(copy.real_path)
      mtime = Math.floor(opened.mtimeMs)
      if (opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('replaced')
    } catch {
      closeSync(file.fd)
      return fail(copy, copy.state, 'not_found', HOUR_MS), 'done'
    }
    // the day's room, by the size alone: nothing is read for a copy that can't leave today
    const left = sharedDayLeft(db, hubDay(now()))
    if (left.files <= 0 || file.size > left.bytes) {
      closeSync(file.fd)
      return left.files <= 0 ? 'stop' : 'skip'
    }
    let bytes: Buffer
    try {
      bytes = await readWhole(file.fd, file.size, signal)
    } catch {
      if (signal.aborted) return 'stop'
      return fail(copy, copy.state, 'changed', 30_000, { size: file.size, mtime_ms: mtime }), 'done'
    }
    const sum = md5(bytes)
    const tried = { size: bytes.length, mtime_ms: mtime }
    const sent = { reason: null, attempts: 0, next_try_at: null, md5: sum, ...tried }
    // Drive already holds these bytes
    const held = copy.remote_id !== null && sum === copy.md5
    if (held && copy.link !== null) return write(copy, copy.state, { state: 'shared', ...sent }), 'done'
    // the lease, until the bytes request's limit plus two minutes
    if (!claim(provider.sendLimitMs(bytes.length) + 120_000)) return 'stop'
    if (!startSharedUpload(db, copy.real_path, copy.state, iso())) return 'done'
    let bytesLeft = false
    try {
      if (held) {
        // only the link is missing: the file's metadata is asked, and no bytes are sent
        const found = await inFolder(copy, signal, (access) => provider.check(access, copy.remote_id!, signal))
        if (found.usable) return linked(copy, found.link, sent), 'done'
      }
      const name = copy.name ?? chooseName(copy)
      const mime = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
      // the day's count and bytes are charged here, as the bytes are about to leave
      const charge = () => {
        bytesLeft = true
        if (!takeSharedDayToken(db, hubDay(now()), bytes.length)) throw new Halted('day')
      }
      const answer = await inFolder(copy, signal, (access, parentId, remoteId) => provider.upload(access, { remoteId, name, parentId, mime, bytes }, signal, charge))
      // the result is written, the lease not asked again; when another viewer took the copy over meanwhile,
      // the Drive id is kept where the copy has none, so a later upload replaces this file
      if (!(await written(() => write(copy, 'uploading', { remote_id: answer.id })))) {
        await written(() => keepSharedRemoteId(db, copy.real_path, answer.id))
        return 'done'
      }
      if (answer.md5 !== null && answer.md5 !== sum) fail(copy, 'uploading', 'mismatch', undefined, { md5: null, ...tried })
      else if (answer.link !== null && provider.linkOk(answer.link)) linked(copy, answer.link, sent)
      else {
        // the bytes reached Drive and only the link is bad: its checksum is kept, and the metadata asked once
        write(copy, 'uploading', { md5: sum, ...tried })
        let link: string | null = null
        try {
          link = (await inFolder(copy, signal, (access) => provider.check(access, answer.id, signal))).link
        } catch (error) {
          if (error instanceof Halted) throw error
        }
        linked(copy, link, sent)
      }
      return 'done'
    } catch (error) {
      if (error instanceof Halted) {
        // a stopped job writes nothing more (the next lease holder sets the copy waiting again)
        if (!stopped) putBack(copy)
        return 'stop'
      }
      const word = error instanceof ProviderError ? error.word : 'refused'
      if (PAUSE_WORDS.has(word) && !bytesLeft) {
        // the copy goes to the back of the queue, so the next tick starts with another; a busy answer counts an attempt
        if (word === 'busy') fail(copy, 'uploading', 'drive_busy', undefined, tried)
        else putBack(copy, true)
        holdJob(word)
        return 'stop'
      }
      // once the bytes were charged, any failure counts against the copy; trouble with the account pauses the job too
      const sending = word === 'offline' || word === 'busy'
      if (sending) fail(copy, 'uploading', word === 'busy' ? 'drive_busy' : 'offline', undefined, tried)
      else fail(copy, 'uploading', PAUSE_WORDS.has(word) ? word : 'refused', LONG_MS, tried)
      if (!PAUSE_WORDS.has(word) || sending) return 'done'
      holdJob(word)
      return 'stop'
    }
  }

  async function tick(): Promise<void> {
    if (busy || stopped) {
      again ||= busy
      return
    }
    busy = true
    // a fresh controller each tick: one a nudge aborted (needs_reconnect, a Disconnect) stops only that tick's requests
    controller = new AbortController()
    try {
      const state = shared.state()
      const s = getSharedLocation(db)
      if ((state !== 'connected' && state !== 'needs_reconnect') || (!s.projects_all && s.projects.length === 0) || !lease()) return
      // a day whose files are used up reads no file until the next hub day
      const room = sharedDayLeft(db, hubDay(now())).files > 0
      await fullPass(room)
      if (!room || (pause !== null && now() < pause.until)) return
      const started = now()
      let handled = 0
      // more are listed than are handled, so a copy too big for the day's bytes does not hold up the rest
      for (const copy of shared.state() === 'connected' ? listDueSharedCopies(db, now(), 50) : []) {
        if (handled === 5 || stopped || now() - started > 60_000 || shared.state() !== 'connected') break
        const done = await upload(copy, controller.signal)
        if (done === 'stop') break
        if (done === 'done') handled += 1
      }
      if (handled > 0) console.log(`shared location: ${handled} handled`)
    } finally {
      busy = false
    }
  }
  const run = () => tick().catch((error: unknown) => console.error(`shared location: a tick failed (${error instanceof ProviderError ? error.word : 'error'})`))
  // one chain of timers: a tick that finds another running asks it to run once more when it ends
  function soon(ms: number): void {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (busy) {
        again = true
        return
      }
      void run().then(() => {
        if (stopped || timer !== null) return
        soon(again ? 0 : opts.tickMs ?? 15_000)
        again = false
      })
    }, ms)
    timer.unref()
  }
  soon(opts.firstDelayMs ?? 5_000)

  return {
    tick,
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      controller.abort()
    },
    nudge() {
      fullDue = true
      if (shared.state() !== 'connected') controller.abort()
      if (!stopped) soon(0)
    },
  }
}
