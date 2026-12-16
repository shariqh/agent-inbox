// VIEWER PROCESS ONLY (#693, release 2). Counts the tokens each Copilot CLI chat on this Mac used, from the
// `session.shutdown` events of its `~/.copilot/session-state/<id>/events.jsonl`. It runs inside the token counter's
// thread (src/chat-usage.ts calls it), under the same rules. Read docs/architecture/chats.md ("Token counts") first.
//
// Copilot persists no per-turn usage (`assistant.usage` is ephemeral), only a total per resume leg at shutdown, so:
//  - a chat's tokens are known only once a leg ends; one with no shutdown yet says "pending";
//  - each leg's part (src/chat-parse.ts copilotLegDeltas) is placed at its shutdown's time, never spread over the work.
//
// Rules this file keeps:
//  - Only lines that hold `"session.shutdown"` or `"session.compaction_complete"` are parsed, and only a shutdown's
//    numbers and a compaction's `success` are kept. Every other line is passed over as bytes.
//  - Each log is read once, then only from its saved offset, keyed by {dev, ino, size, mtime}; a log that shrank,
//    changed inode or changed in place at the same size is read again from zero. Nothing changed means an lstat only.
//  - It reads in slices and yields between them, within the pass's own budget, newest chat first; the chats it did
//    not reach say "counting".
//  - It fails closed: a shutdown that does not read as expected, or one on a line too long to parse, makes its chat
//    "not counted".
//  - Every read is the index's rule: no symlink, no FIFO, a regular file this user owns; a chat folder is a UUID.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { copilotCompacted, copilotLegDeltas, copilotShutdownRecord, isChatId } from './chat-parse.js'
import type { CopilotLeg } from './chat-parse.js'
import type { ChatUsage, ClaudeUsageSummary, UsageSpan, UsageTimelineProject } from './chat-usage.js'

/** What a pass may still spend: the counter's own budget, shared by its Claude Code and Copilot halves' shapes. */
export interface UsageBudget {
  bytes: number
  files: number
  out(): boolean
  yield(): Promise<void>
  tick(): Promise<void>
}

export interface CopilotUsageLimits {
  sliceBytes: number
  /** a line longer than this is never parsed; if it names a shutdown, its chat is not counted */
  lineBytes: number
  /** chat folders listed, newest first; the rest are not counted */
  files: number
}

/** One tool's day windows: the same shape as Claude Code's. */
export type ToolUsageSummary = ClaudeUsageSummary

/** One tool's part of Home's timeline. `projects` has own keys only. */
export interface ToolTimeline {
  projects: Record<string, UsageTimelineProject>
  total: UsageSpan
  chats: number
  counting: boolean
  uncounted: number
}

const MiB = 1024 * 1024
export const COPILOT_LIMITS: CopilotUsageLimits = { sliceBytes: MiB, lineBytes: 8 * MiB, files: 20000 }
const NL = 0x0a
const MARKER = Buffer.from('"session.shutdown"')
// a successful compaction resets the counters the next shutdown reports (src/chat-parse.ts copilotLegDeltas)
const COMPACTED = Buffer.from('"session.compaction_complete"')

interface ChatState {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  offset: number
  partialAt: number
  /** inside a line past lineBytes: whether it named a shutdown, and its last bytes, so a name across two slices is seen */
  skip: { marker: boolean; tail: Buffer } | null
  legs: CopilotLeg[]
  parts: CopilotLeg[]
  /** a successful compaction since the last shutdown read */
  compacted: boolean
  bad: boolean
  readAt: number | null
  /** the log's mtime when last listed: a chat not counted or not reached yet is in a window it was written in */
  seenMs: number
}

interface Found { id: string; path: string; dev: number; ino: number; size: number; mtimeMs: number }

export function createCopilotUsage(opts: { home: string; limits?: Partial<CopilotUsageLimits> }) {
  const limits: CopilotUsageLimits = { ...COPILOT_LIMITS, ...opts.limits }
  const root = join(opts.home, '.copilot', 'session-state')
  const chats = new Map<string, ChatState>()
  let buf = Buffer.allocUnsafe(limits.sliceBytes)
  let lastPassAt: number | null = null
  let dropped = 0
  let listedFiles = 0
  const work = { filesRead: 0, bytesRead: 0 }

  async function list(budget: UsageBudget): Promise<Found[]> {
    let names: string[]
    try {
      if (!statSync(root).isDirectory()) return []
      names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && isChatId(d.name)).map((d) => d.name)
    } catch {
      return []
    }
    const found: Found[] = []
    for (const id of names) {
      await budget.tick()
      const path = join(root, id, 'events.jsonl')
      try {
        const s = lstatSync(path)
        if (s.isFile()) found.push({ id, path, dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs })
      } catch { /* no log: nothing was said */ }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs)
    dropped = Math.max(0, found.length - limits.files)
    return found.slice(0, limits.files)
  }

  const fresh = (f: Found): ChatState => ({ dev: f.dev, ino: f.ino, size: 0, mtimeMs: 0, offset: 0, partialAt: 0, skip: null, legs: [], parts: [], compacted: false, bad: false, readAt: null, seenMs: f.mtimeMs })

  function addLine(chat: ChatState, line: string): void {
    if (copilotCompacted(line)) { chat.compacted = true; return }
    const leg = copilotShutdownRecord(line)
    if (leg === null) return
    if (leg === 'bad') { chat.bad = true; return }
    if (chat.compacted) leg.compacted = true
    chat.compacted = false
    chat.legs.push(leg)
  }

  /** The complete lines of `data` that name a shutdown or a compaction, parsed; returns the bytes after the last newline. */
  function scan(chat: ChatState, data: Buffer): Buffer {
    let from = 0
    // the next place each name is at, searched for again only once passed (Infinity: none left in `data`)
    const find = (name: Buffer) => { const i = data.indexOf(name, from); return i === -1 ? Infinity : i }
    let shut = -1
    let compact = -1
    while (!chat.bad) {
      if (shut < from) shut = find(MARKER)
      if (compact < from) compact = find(COMPACTED)
      const p = Math.min(shut, compact)
      if (p === Infinity) break
      const end = data.indexOf(NL, p)
      if (end === -1) break
      const start = Math.max(from, p === 0 ? 0 : data.lastIndexOf(NL, p - 1) + 1)
      addLine(chat, data.toString('utf8', start, end))
      from = end + 1
    }
    const last = data.lastIndexOf(NL)
    return last === -1 ? data : data.subarray(last + 1)
  }

  async function readLog(chat: ChatState, f: Found, budget: UsageBudget): Promise<'done' | 'budget' | 'moved'> {
    let fd: number
    try {
      fd = openSync(f.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'moved'
      chat.bad = true
      return 'done'
    }
    try {
      const s = fstatSync(fd)
      if (s.isFile() && (s.dev !== f.dev || s.ino !== f.ino)) return 'moved'
      if (!s.isFile() || (process.getuid && s.uid !== process.getuid())) {
        chat.bad = true
        return 'done'
      }
      budget.files++
      work.filesRead++
      let pos = chat.offset
      let carry = 0
      // where the saved offset stood when the budget ran out: the line under way then is read to its end, and the read
      // stops at the next slice, so every pass gets further (chat.offset, saved after each slice, is where the next starts)
      let outAt = -1
      while (pos < f.size && !chat.bad) {
        if (budget.out()) {
          if (carry === 0 || (outAt !== -1 && chat.offset > outAt)) return 'budget'
          if (outAt === -1) outAt = chat.offset
        }
        const len = Math.min(limits.sliceBytes, f.size - pos)
        if (buf.length < carry + len) {
          const grown = Buffer.allocUnsafe(Math.max(carry + len, buf.length * 2))
          buf.copy(grown, 0, 0, carry)
          buf = grown
        }
        let got = 0
        while (got < len) {
          const n = readSync(fd, buf, carry + got, len - got, pos + got)
          if (n === 0) break
          got += n
        }
        if (got === 0) break
        budget.bytes += got
        work.bytesRead += got
        pos += got
        let data = buf.subarray(0, carry + got)
        if (chat.skip !== null) {
          // inside an overlong line: dropped, remembering only whether it named a shutdown
          const nl = data.indexOf(NL)
          const part = nl === -1 ? data : data.subarray(0, nl)
          const seen = Buffer.concat([chat.skip.tail, part.subarray(0, Math.min(part.length, MARKER.length))])
          chat.skip.marker ||= seen.includes(MARKER) || part.includes(MARKER)
          chat.skip.tail = Buffer.from(part.subarray(Math.max(0, part.length - MARKER.length)))
          if (nl === -1) {
            chat.offset = pos
            carry = 0
            await budget.yield()
            continue
          }
          if (chat.skip.marker) chat.bad = true
          chat.skip = null
          data = data.subarray(nl + 1)
        }
        const rest = scan(chat, data)
        chat.offset = pos - rest.length
        if (rest.length > limits.lineBytes) {
          chat.skip = { marker: rest.includes(MARKER), tail: Buffer.from(rest.subarray(rest.length - MARKER.length)) }
          chat.offset = pos
          carry = 0
        } else {
          const at = rest.byteOffset - buf.byteOffset
          buf.copyWithin(0, at, at + rest.length)
          carry = rest.length
        }
        await budget.yield()
      }
      chat.partialAt = carry > 0 ? pos : 0
      return 'done'
    } catch {
      chat.bad = true
      return 'done'
    } finally {
      closeSync(fd)
    }
  }

  const pending = (c: ChatState, f: Found) => f.size > Math.max(c.offset, c.partialAt) || (c.skip !== null && f.size > c.offset)

  /** One pass within `budget`; true when every chat is read to its end. Never throws. */
  async function pass(budget: UsageBudget, passAt: number): Promise<boolean> {
    let done = true
    try {
      const found = await list(budget)
      listedFiles = found.length
      const seen = new Set(found.map((f) => f.id))
      for (const id of chats.keys()) if (!seen.has(id)) chats.delete(id)
      for (const f of found) {
        await budget.tick()
        let chat = chats.get(f.id)
        const stale = chat !== undefined && (chat.dev !== f.dev || chat.ino !== f.ino || f.size < Math.max(chat.size, chat.offset)
          || (f.size === chat.size && chat.size > 0 && f.mtimeMs !== chat.mtimeMs))
        if (!chat || stale) chats.set(f.id, chat = fresh(f))
        chat.seenMs = f.mtimeMs
        if (chat.bad || !pending(chat, f)) {
          if (!chat.bad) chat.readAt = passAt
          continue
        }
        if (budget.out()) { done = false; continue }
        const read = await readLog(chat, f, budget)
        if (read === 'budget') { chat.readAt = null; done = false; continue }
        if (read === 'moved') { chats.delete(f.id); done = false; continue }
        chat.size = f.size
        chat.mtimeMs = f.mtimeMs
        chat.parts = copilotLegDeltas(chat.legs)
        chat.readAt = passAt
      }
      lastPassAt = passAt
      if (buf.length > 2 * limits.sliceBytes) buf = Buffer.allocUnsafe(limits.sliceBytes)
      return done
    } catch {
      return false
    }
  }

  const iso = (ms: number) => new Date(ms).toISOString()

  function chat(id: string): ChatUsage | null {
    const c = chats.get(id)
    if (!c) return null
    if (c.bad) return { state: 'uncounted' }
    if (c.readAt === null) return { state: 'counting' }
    if (!c.legs.length) return { state: 'pending' }
    const sum = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, subagentsIn: 0, subagentsOut: 0 }
    for (const p of c.parts) for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] += p[k]
    return { state: 'counted', readAt: iso(c.readAt), ...sum, input: Math.max(0, sum.in - sum.cacheRead - sum.cacheWrite) }
  }

  return {
    pass,
    chat,
    all: (): Array<[string, ChatUsage]> => [...chats.keys()].map((id) => [id, chat(id)!]),

    /** Today and the 7 local dates ending today, by each leg's shutdown time. */
    summary(nowMs: number): ToolUsageSummary {
      const midnight = new Date(nowMs)
      midnight.setHours(0, 0, 0, 0)
      const today = midnight.getTime()
      const weekStart = new Date(midnight)
      weekStart.setDate(weekStart.getDate() - 6)
      const week = weekStart.getTime()
      const out: ToolUsageSummary = { today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: dropped, readAt: lastPassAt === null ? null : iso(lastPassAt) }
      for (const c of chats.values()) {
        if (c.bad) { out.uncounted++; continue }
        if (c.readAt === null) out.counting = true
        let used = false
        for (const p of c.parts) {
          if (p.atMs === null || p.atMs < week) continue
          used = true
          out.week.in += p.in
          out.week.out += p.out
          if (p.atMs >= today) {
            out.today.in += p.in
            out.today.out += p.out
          }
        }
        if (used) out.chats++
      }
      if (lastPassAt === null) out.counting = true
      return out
    },

    /** Each project's tokens in fixed buckets over [startMs, endMs), each leg's part in the bucket of its shutdown. */
    timeline(startMs: number, endMs: number, bucketMs: number, projectOf: ReadonlyMap<string, string>): ToolTimeline {
      const n = Math.ceil((endMs - startMs) / bucketMs)
      const projects = new Map<string, UsageTimelineProject>()
      const named = (name: string): UsageTimelineProject => {
        let p = projects.get(name)
        if (!p) projects.set(name, p = { in: new Array<number>(n).fill(0), out: new Array<number>(n).fill(0), uncounted: 0 })
        return p
      }
      const out: ToolTimeline = { projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: lastPassAt === null, uncounted: 0 }
      for (const [id, c] of chats) {
        const name = projectOf.get(id)
        if (name === undefined) continue
        if (c.bad) {
          if (c.seenMs >= startMs) { named(name).uncounted++; out.uncounted++ }
          continue
        }
        if (c.readAt === null) {
          if (c.seenMs >= startMs) out.counting = true
          continue
        }
        let used = false
        for (const p of c.parts) {
          if (p.atMs === null || p.atMs < startMs || p.atMs >= endMs) continue
          used = true
          const k = Math.floor((p.atMs - startMs) / bucketMs)
          const project = named(name)
          project.in[k]! += p.in
          project.out[k]! += p.out
          out.total.in += p.in
          out.total.out += p.out
        }
        if (used) out.chats++
      }
      out.projects = Object.fromEntries(projects)
      return out
    },

    counts() {
      let legs = 0
      let pendingChats = 0
      let bad = 0
      let counting = 0
      for (const c of chats.values()) {
        legs += c.legs.length
        if (c.bad) bad++
        else if (c.readAt === null) counting++
        else if (!c.legs.length) pendingChats++
      }
      return { files: listedFiles, chats: chats.size, legs, pending: pendingChats, counting, uncounted: bad + dropped }
    },

    work: () => ({ ...work }),
  }
}

export type CopilotUsage = ReturnType<typeof createCopilotUsage>
