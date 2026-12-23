// #787 All view: two Macs in one test. Each Mac is a real createViewer on its own scratch database; the
// hub's half reaches the laptop through a fake channel that answers from the hub's app, so the real merge,
// cache and routes run over real bodies. Not a test file: it is imported, never collected.
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import allChannelModule from '../electron/all-channel.cjs'
import { allRoutes } from '../src/all-routes.js'
import type { ActResult, AllChannel, AllMac, AllStatus, ReadResult } from '../src/all-channel.js'
import { insertItem, listBoards, openDb, upsertActivity, upsertBoard } from '../src/store.js'
import type { ChatEntry, ChatIndex } from '../src/chat-index.js'
import type { ChatUsageCounter, ClaudeUsageSummary, ToolSummaries, UsageTimeline, UsageTimelineProject } from '../src/chat-usage.js'
import type { ToolTimeline } from '../src/copilot-usage.js'
import { createViewer } from '../src/viewer.js'
import type { ViewerOpts } from '../src/viewer.js'
import { scratchDir } from './scratch.js'

const { ALL_ROUTES, routeFor } = allChannelModule

/** The hub's 8-hex id in every All test. */
export const HUB = 'ab12cd34'

export function freshDb(prefix = 'all-'): Database.Database {
  return openDb(join(scratchDir(prefix), 'inbox.db'))
}

/** A Mac's own viewer, reading no real home. A test that lists chats or counts tokens gives its own `chatIndex` and `chatUsage`. */
export function viewerOf(db: Database.Database, opts: Partial<ViewerOpts> = {}): Hono {
  return createViewer(db, { agentHome: scratchDir('all-home-'), ...opts })
}

/** A chat index over the chats given, reading no file: what GET /api/chats lists. */
export function fakeChatIndex(chats: ChatEntry[], opts: { claudeDays?: number; truncated?: boolean } = {}): ChatIndex {
  return {
    read: () => ({ chats, truncated: opts.truncated ?? false, work: { filesRead: 0, bytesRead: 0 } }),
    readCopilot: () => null,
    claudeDays: () => opts.claudeDays ?? 30,
  }
}

/** One tool's figures on any grid: each list is padded with zeros (or cut) to the buckets the window has. */
type FakePart = { projects?: Record<string, { in: number[]; out: number[]; uncounted?: number }>; chats?: number; counting?: boolean; uncounted?: number }
/** `summary` and `tools` are the usage panel's day windows (GET /api/usage with no range), which the timeline does not carry. */
export type FakeFigures = FakePart & { copilot?: FakePart; opencode?: FakePart; summary?: ClaudeUsageSummary; tools?: ToolSummaries }

/**
 * A token counter that answers fixed figures on the grid `timeline(start, end, bucketMs)` is asked for, reading no
 * transcript. With `ignoresEnd` it answers on its own end instead, as a hub below the `end_ms` floor does:
 * `true` is 2 000 ms after the end asked, a number is that many ms. `asks` lists each window it was asked for.
 */
export function fakeUsage(figures: FakeFigures = {}, opts: { ignoresEnd?: boolean | number } = {}): ChatUsageCounter & { asks: Array<{ startMs: number; endMs: number; bucketMs: number }> } {
  const asks: Array<{ startMs: number; endMs: number; bucketMs: number }> = []
  const empty = { in: 0, out: 0 }
  const fit = (list: number[], n: number): number[] => Array.from({ length: n }, (_, index) => list[index] ?? 0)
  const partOf = (part: FakePart, n: number): ToolTimeline => {
    const projects: Record<string, UsageTimelineProject> = {}
    const total = { in: 0, out: 0 }
    for (const [name, project] of Object.entries(part.projects ?? {})) {
      const lists = { in: fit(project.in, n), out: fit(project.out, n) }
      total.in += lists.in.reduce((sum, value) => sum + value, 0)
      total.out += lists.out.reduce((sum, value) => sum + value, 0)
      projects[name] = { ...lists, uncounted: project.uncounted ?? 0 }
    }
    return { projects, total, chats: part.chats ?? 1, counting: part.counting ?? false, uncounted: part.uncounted ?? 0 }
  }
  return {
    asks,
    pass: async () => ({ files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }),
    chat: () => null,
    summary: () => figures.summary ?? { today: empty, week: empty, chats: 0, counting: false, uncounted: 0, readAt: null },
    ...(figures.tools ? { tools: () => figures.tools! } : {}),
    work: () => ({ passes: 0, filesRead: 0, bytesRead: 0 }),
    counts: () => { throw new Error('not used') },
    async timeline(startMs, endMs, bucketMs): Promise<UsageTimeline> {
      asks.push({ startMs, endMs, bucketMs })
      const shift = opts.ignoresEnd === undefined || opts.ignoresEnd === false ? 0 : opts.ignoresEnd === true ? 2_000 : opts.ignoresEnd
      const n = Math.ceil((endMs - startMs) / bucketMs)
      const timeline: UsageTimeline = { startMs: startMs + shift, bucketMs, ...partOf(figures, n) }
      if (figures.copilot) timeline.copilot = partOf(figures.copilot, n)
      if (figures.opencode) timeline.opencode = partOf(figures.opencode, n)
      return timeline
    },
  }
}

export async function body(app: Hono, path: string): Promise<unknown> {
  const response = await app.request(path)
  if (response.status !== 200) throw new Error(`${path} answered ${response.status}`)
  return response.json()
}

/** An open question, created at `at` when given. */
export function ask(db: Database.Database, input: { project: string; title: string; at?: string; session?: string; kind?: 'question' | 'note' }): string {
  const id = insertItem(db, { project: input.project, stream: 'main', agent: 'planter', kind: input.kind ?? 'question', title: input.title, session: input.session })
  if (input.at) db.prepare('UPDATE items SET created_at = ? WHERE id = ?').run(input.at, id)
  return id
}

/** A plan with its rows, made or changed; `at` sets its updated_at. */
export function plan(db: Database.Database, input: { project: string; title: string; rows: string[]; at?: string }): string {
  const existing = listBoards(db).find((board) => board.project === input.project && board.title === input.title)
  const made = upsertBoard(db, {
    project: input.project, stream: 'main', agent: 'planter', title: input.title, expectedVersion: existing?.revision,
    rows: input.rows.map((label) => {
      const row = existing?.rows.find((candidate) => candidate.label === label)
      return { label, status: 'partial' as const, ...(row ? { revision: row.revision } : {}) }
    }),
  })
  if (input.at) db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(input.at, made.boardId)
  return made.boardId
}

/** A session on `project`; `idle` sessions sort after working ones. */
export function session(db: Database.Database, input: { session: string; project: string; started: string; idle?: boolean }): void {
  upsertActivity(db, { session: input.session, project: input.project, stream: 'main', agent: 'planter', doing: input.idle ? 'open' : 'digging', idle: input.idle === true })
  // a working session's claim stays live by its last call; an idle one sorts by when it started
  db.prepare('UPDATE activity SET started_at = ?, last_call_at = ? WHERE session = ?').run(input.started, input.idle ? null : new Date().toISOString(), input.session)
}

/** The gate secret every All test sends: 64 lowercase hex, the only shape the preload and the page accept. */
export const ALL_GATE = 'a'.repeat(64)

export type FakeChannel = AllChannel & {
  /** Change the hub's app (a restart), its state or the status's reason. */
  set(change: Partial<Omit<AllMac, 'id'>> & { hub?: Hono; reason?: AllStatus['reason'] }): void
  /** Hold every read from now until the returned function is called. */
  hang(): () => void
  /** Each read the channel was asked for, by route key. */
  reads: string[]
  /** The path each accepted read asked the hub for, query included. */
  paths: string[]
  /** The most reads it held at once, and how many it refused as `busy`. */
  most: number
  busy: number
  /** Each write the channel was asked for, refused or sent. */
  acts: Array<Parameters<AllChannel['act']>[0]>
  /** Hold every write from now until the returned function is called. */
  hangWrites(): () => void
  /**
   * Fail every write from now: `not_sent` or `unreadable`, before reaching the hub or, with `sent`, after
   * the hub wrote it (the answer was lost). null sends them again.
   */
  failWrites(reason: 'not_sent' | 'unreadable' | null, opts?: { sent?: boolean }): void
}

/** Whether the plain x.y.z `version` is below `floor`, compared as numbers. */
function below(version: string, floor: string): boolean {
  const left = version.split('.').map(Number)
  const right = floor.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index]! < right[index]!
  return false
}

/**
 * The hub through main's channel, as the viewer sees it: reads go to the hub's own app by the route
 * table (electron/all-channel.cjs routeFor), a read while the hub is not online is refused, a seventh
 * read at once is `busy` as in the real channel, and only the ETag and boot of an answer come back.
 * Writes are checked the same way, with the real channel's own limit of 4 at once, and answer with the
 * hub's status and JSON body.
 */
export function fakeChannel(hub: Hono, opts: Partial<AllMac> = {}): FakeChannel {
  let app = hub
  let reason: AllStatus['reason'] = null
  let held: Promise<void> | null = null
  let writesHeld: Promise<void> | null = null
  let failure: { reason: 'not_sent' | 'unreadable'; sent: boolean } | null = null
  const reads: string[] = []
  const paths: string[] = []
  let out = 0
  let writing = 0
  const holdUntilReleased = (set: (hold: Promise<void> | null) => void): () => void => {
    let release = () => {}
    set(new Promise<void>((resolve) => { release = resolve }))
    return () => {
      set(null)
      release()
    }
  }
  const mac: AllMac = { id: HUB, label: 'studio', state: 'online', since: null, version: '3.11.1', clock_offset_ms: 0, ...opts }
  const fake: FakeChannel = {
    reads,
    paths,
    most: 0,
    busy: 0,
    async read(request): Promise<ReadResult> {
      reads.push(request.route)
      const built = routeFor(request.route, request.params ?? {}, request.query ?? {})
      if (built === null || !request.route.startsWith('GET ')) return { ok: false, reason: 'route' }
      if (mac.state !== 'online') return { ok: false, reason: mac.state === 'checking' ? 'checking' : 'offline' }
      // electron/all-channel.cjs `queryFloors`: a query a hub's version is known to be below is refused, the whole read with it
      const floors = ALL_ROUTES.find((entry) => entry.key === request.route)?.queryFloors ?? {}
      for (const name of Object.keys(request.query ?? {})) {
        const floor = floors[name]
        if (floor !== undefined && mac.version !== null && below(mac.version, floor)) return { ok: false, reason: 'needs_update' }
      }
      paths.push(built.path)
      // electron/all-channel.cjs READS_MAX
      if (out >= 6) {
        fake.busy += 1
        return { ok: false, reason: 'busy' }
      }
      out += 1
      fake.most = Math.max(fake.most, out)
      try {
        if (held) await held
        const response = await app.request(built.path, { headers: request.ifNoneMatch ? { 'If-None-Match': request.ifNoneMatch } : {} })
        if (response.status !== 200 && response.status !== 304) return { ok: false, reason: 'unreadable' }
        const head = { etag: response.headers.get('etag'), boot: response.headers.get('x-inbox-boot') }
        return response.status === 304 ? { ok: true, status: 304, ...head, body: null } : { ok: true, status: 200, ...head, body: await response.json() }
      } finally {
        out -= 1
      }
    },
    acts: [],
    async act(request): Promise<ActResult> {
      fake.acts.push(request)
      const built = routeFor(request.route, request.params, {})
      if (built === null || !request.route.startsWith('POST ')) return { ok: false, reason: 'route' }
      if (reason === 'guest') return { ok: false, reason: 'guest' }
      if (mac.state === 'refused' || mac.state === 'needs_update') return { ok: false, reason: mac.state }
      if (mac.state !== 'online') return { ok: false, reason: mac.state === 'checking' ? 'checking' : 'offline' }
      // electron/all-channel.cjs WRITES_MAX
      if (writing >= 4) {
        fake.busy += 1
        return { ok: false, reason: 'busy' }
      }
      writing += 1
      try {
        if (writesHeld) await writesHeld
        const failed = failure
        if (failed && !failed.sent) return { ok: false, reason: failed.reason }
        const response = await app.request(built.path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: request.body })
        const answer: unknown = await response.json()
        return failed ? { ok: false, reason: failed.reason } : { ok: true, status: response.status, body: answer }
      } finally {
        writing -= 1
      }
    },
    hangWrites: () => holdUntilReleased((hold) => { writesHeld = hold }),
    failWrites(why, opts = {}) {
      failure = why === null ? null : { reason: why, sent: opts.sent === true }
    },
    status: () => ({ available: reason === null && mac.state !== 'refused' && mac.state !== 'needs_update', reason, macs: [{ ...mac }] }),
    set(change) {
      const { hub: next, reason: why, ...rest } = change
      if (next) app = next
      if (why !== undefined) reason = why
      Object.assign(mac, rest)
    },
    hang: () => holdUntilReleased((hold) => { held = hold }),
  }
  return fake
}

/** The laptop's viewer with the All routes on it, its hub behind a fake channel. */
export function allApp(laptopDb: Database.Database, hubDb: Database.Database, opts: { hub?: Hono; now?: () => number; mac?: Partial<AllMac>; laptop?: Partial<ViewerOpts>; settleMs?: number } = {}) {
  const hub = opts.hub ?? viewerOf(hubDb)
  const channel = fakeChannel(hub, opts.mac)
  const app = viewerOf(laptopDb, opts.laptop)
  allRoutes(app, { channel, gate: ALL_GATE, local: (path, init) => app.request(path, init), now: opts.now, settleMs: opts.settleMs })
  return { app, channel, hub }
}

/** A read the page makes: with the gate secret, and any other header given. */
export function gated(app: Hono, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(app.request(path, { headers: { 'x-agent-inbox-shared': ALL_GATE, ...headers } }))
}
