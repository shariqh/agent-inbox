// The shared location's job: it scans the cards whose projects are turned on, records which of their
// files may be copied (src/shared-rule.ts), and uploads them one at a time into the person's own
// Drive, under "Agent Inbox/<project>". VIEWER PROCESS ONLY: nothing in the stdio MCP server's import
// graph may reach this module (test/prstate.test.ts). Started by src/viewer-server.ts alone.
//
// Fixed program code: no agent or AI model chooses a file, a folder or a call. Caps: 20 files per
// card, 300 uploads and 500 MB started per hub day, 5 copies and 60 s per tick. A lease in the
// database keeps two viewers from uploading the same file. Logs carry counts and words only.
// Architecture notes: docs/architecture/remote-inbox.md.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname } from 'node:path'
import type Database from 'better-sqlite3'
import {
  claimSharedLease, getSharedLocation, listDueSharedCopies, listSharedCandidates, listSharedRecheck, pruneSharedLinks, readSnapshotState,
  recordSharedCard, resetSharedUploading, setSharedFolders, sharedNameTaken, startSharedUpload, takeSharedDayToken, updateSharedCopy,
  type SharedCopy, type SharedCopyState,
} from './store.js'
import { fileStream, openLinkedFile } from './remote-file.js'
import { sharedCardFiles } from './shared-rule.js'
import { ProviderError } from './shared-provider.js'
import { hubDay, type SharedLocation } from './shared-location.js'

const LEASE_MS = 300_000
const LEASE_RENEW_MS = 240_000
const HOUR_MS = 3_600_000
const LONG_MS = 6 * HOUR_MS
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000]
const MIME: Record<string, string> = {
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain', '.log': 'text/plain', '.json': 'application/json',
  '.yaml': 'application/yaml', '.yml': 'application/yaml', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.pdf': 'application/pdf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
}
// the job's own outcomes: a lease another viewer holds, a job told to stop, a sign-in to renew
type Halt = 'lease' | 'aborted' | 'reconnect'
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
  let rootChecked = false
  const folderChecked = new Set<string>()
  let controller = new AbortController()
  let timer: NodeJS.Timeout | null = null
  const iso = () => new Date(now()).toISOString()
  const write = (copy: SharedCopy, expected: SharedCopyState, patch: Partial<SharedCopy>) =>
    updateSharedCopy(db, copy.real_path, expected, { ...patch, updated_at: iso() })
  const fail = (copy: SharedCopy, expected: SharedCopyState, reason: string, waitMs?: number, extra: Partial<SharedCopy> = {}) => {
    const attempts = copy.attempts + 1
    const wait = waitMs ?? BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1]! + Math.random() * 1000
    write(copy, expected, { ...extra, state: 'failed', reason, attempts, next_try_at: Math.round(now() + wait * scale) })
  }

  /** Holds the lease, renewing it only when under 4 minutes are left; false when another viewer holds it. */
  function lease(): boolean {
    if (leaseUntil - now() >= LEASE_RENEW_MS) return true
    const got = claimSharedLease(db, owner, now(), LEASE_MS)
    if (got === 'refused') return false
    // a lease that was free or had expired: every upload in flight belonged to a job that is gone
    if (got === 'taken') resetSharedUploading(db)
    leaseUntil = now() + LEASE_MS
    return true
  }

  async function fullPass(): Promise<void> {
    const versions = readSnapshotState(db).domains
    const seen = `${versions.items}|${versions.board_rows}`
    if (!fullDue && seen === domains && now() - lastFull < HOUR_MS) return
    fullDue = false
    domains = seen
    lastFull = now()
    const { items, rows } = listSharedCandidates(db)
    for (const item of items) recordSharedCard(db, 'item', item.id, item.project, sharedCardFiles(...([item, item, home] as unknown as Card)), iso())
    for (const { row, board } of rows) recordSharedCard(db, 'row', row.id, board.project, sharedCardFiles(...([row, board, home] as unknown as Card)), iso())
    pruneSharedLinks(db)
    if (now() - lastRecheck < HOUR_MS) return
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
        const sum = md5(await readWhole(file.fd, file.size, controller.signal))
        write(copy, 'shared', sum === copy.md5 ? { mtime_ms: mtime } : { state: 'waiting' })
      } catch {
        // a file that can't be read now is looked at again next hour
      }
    }
  }

  /** The project's Drive folder, made (with the root) when absent or no longer usable. */
  async function projectFolder(project: string, signal: AbortSignal): Promise<string> {
    let s = getSharedLocation(db)
    let root = s.root_id
    if (root !== null && !rootChecked) {
      if (!(await provider.check(await shared.accessToken(), root, signal)).usable) root = null
      rootChecked = root !== null
    }
    if (root === null) {
      const made = await provider.makeFolder(await shared.accessToken(), { name: 'Agent Inbox', parentId: null }, signal)
      setSharedFolders(db, { root_id: made.id, root_link: made.link, folders: {} })
      rootChecked = true
      folderChecked.clear()
      s = getSharedLocation(db)
      root = made.id
    }
    // an own key only: a project named `constructor` or `__proto__` is a name like any other
    let id = Object.hasOwn(s.folders, project) ? s.folders[project]! : null
    if (id !== null && !folderChecked.has(project) && !(await provider.check(await shared.accessToken(), id, signal)).usable) id = null
    if (id === null) {
      id = (await provider.makeFolder(await shared.accessToken(), { name: folderName(project), parentId: root }, signal)).id
      setSharedFolders(db, { root_id: root, root_link: s.root_link, folders: { ...s.folders, [project]: id } })
    }
    folderChecked.add(project)
    return id
  }
  function forgetFolder(project: string): void {
    const s = getSharedLocation(db)
    const { [project]: _gone, ...folders } = s.folders
    setSharedFolders(db, { root_id: s.root_id, root_link: s.root_link, folders })
    folderChecked.delete(project)
    rootChecked = false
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

  /** Requests the upload, with §6.5's repeats: a fresh token after a 401, a new file for a missing one, a folder made again. */
  async function send(copy: SharedCopy, bytes: Buffer, signal: AbortSignal) {
    let remoteId = copy.remote_id
    let authRetried = false
    let folderRetried = false
    const name = copy.name ?? chooseName(copy)
    for (;;) {
      try {
        const parentId = await projectFolder(copy.project, signal)
        return await provider.upload(await shared.accessToken(), { remoteId, name, parentId, mime: MIME[extname(name).toLowerCase()] ?? 'application/octet-stream', bytes }, signal)
      } catch (error) {
        if (signal.aborted) throw new Halted('aborted')
        const word = error instanceof ProviderError ? error.word : 'refused'
        if (word === 'auth' && !authRetried) {
          authRetried = true
          shared.dropAccess()
        } else if (word === 'auth' || word === 'invalid_grant') {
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

  /** One copy, by §8.2's steps; false ends this tick's uploads. */
  async function upload(copy: SharedCopy, signal: AbortSignal): Promise<boolean> {
    let real: string | null = null
    try {
      real = realpathSync.native(copy.real_path)
    } catch {
      // gone
    }
    const file = real === copy.real_path ? openLinkedFile(copy.real_path, home) : ({ ok: false, reason: 'not_found' } as const)
    if (!file.ok) return fail(copy, copy.state, file.reason, HOUR_MS), true
    let mtime = 0
    try {
      const opened = fstatSync(file.fd)
      const named = statSync(copy.real_path)
      mtime = Math.floor(opened.mtimeMs)
      if (opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('replaced')
    } catch {
      closeSync(file.fd)
      return fail(copy, copy.state, 'not_found', HOUR_MS), true
    }
    let bytes: Buffer
    try {
      bytes = await readWhole(file.fd, file.size, signal)
    } catch {
      if (signal.aborted) return false
      return fail(copy, copy.state, 'changed', 30_000), true
    }
    const sum = md5(bytes)
    const sent = { reason: null, attempts: 0, next_try_at: null, size: bytes.length, mtime_ms: mtime }
    if (copy.remote_id !== null && copy.link !== null && sum === copy.md5) return write(copy, copy.state, { state: 'shared', ...sent }), true
    if (!lease() || !takeSharedDayToken(db, hubDay(now()), bytes.length)) return false
    if (!startSharedUpload(db, copy.real_path, copy.state, iso())) return true
    try {
      const answer = await send(copy, bytes, signal)
      if (!lease()) throw new Halted('lease')
      write(copy, 'uploading', { remote_id: answer.id })
      if (answer.link === null || !provider.linkOk(answer.link)) fail(copy, 'uploading', 'refused', LONG_MS)
      else if (answer.md5 !== null && answer.md5 !== sum) fail(copy, 'uploading', 'mismatch', undefined, { md5: null })
      else write(copy, 'uploading', { state: 'shared', ...sent, md5: sum, link: answer.link, sent_at: now() })
      return true
    } catch (error) {
      if (error instanceof Halted) {
        // a stopped job writes nothing more (the next lease holder sets the copy waiting again); a job
        // refused the lease drops its result and gives the copy back
        if (!stopped) write(copy, 'uploading', { state: 'waiting' })
        return false
      }
      const word = error instanceof ProviderError ? error.word : 'refused'
      if (word === 'offline' || word === 'busy') fail(copy, 'uploading', word === 'busy' ? 'drive_busy' : 'offline')
      else fail(copy, 'uploading', word === 'storage_full' || word === 'upload_host' ? word : 'refused', LONG_MS)
      return true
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
      await fullPass()
      const started = now()
      let copied = 0
      for (const copy of shared.state() === 'connected' ? listDueSharedCopies(db, now(), 5) : []) {
        if (stopped || now() - started > 60_000 || shared.state() !== 'connected' || !(await upload(copy, controller.signal))) break
        copied += 1
      }
      if (copied > 0) console.log(`shared location: ${copied} handled`)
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
