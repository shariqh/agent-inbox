// VIEWER PROCESS ONLY (#693, release 1). Counts the tokens each Claude Code chat on this Mac used, from the `usage`
// numbers of its transcripts' assistant records. Read docs/architecture/chats.md ("Token counts") first.
//
// Rules this file keeps:
//  - It runs only when a pass is asked for: GET /api/usage and GET /api/chats?usage=1. Nothing is read at start.
//  - It keeps numbers only: per message id an 8-byte hash and its output count, per chat a few sums. No text, no
//    id string, nothing on disk. Totals go when Claude Code deletes the chat.
//  - It keeps each assistant record's time and counts for 31 days, for Home's card (timeline()); older ones live
//    only in their chat's sums.
//  - Each file is read once, then only from its saved offset, keyed by {dev, ino, size}. A file that shrank, changed
//    inode or changed in place at the same size is counted again from zero, with its chat.
//  - It reads 1 MiB slices and yields to the event loop between them, and a pass stops after 512 MiB or 5 s. The
//    chats it did not reach say "counting" until a later pass.
//  - It fails closed: an assistant record that does not read exactly as expected, or one too long to parse, makes
//    its chat "not counted" rather than a wrong total.
//  - Every read goes through the index's rule: no symlink, no FIFO, a regular file this user owns.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as setImmediatePromise } from 'node:timers/promises'
import { claudeUsageRecord, isChatId } from './chat-parse.js'
import { createCopilotUsage } from './copilot-usage.js'
import type { CopilotUsageLimits, ToolTimeline, ToolUsageSummary } from './copilot-usage.js'
import { opencodeSummary, opencodeTimeline, opencodeUsageReader } from './opencode-usage.js'
import type { OpencodeUsageRead } from './opencode-usage.js'

export interface ChatUsageLimits {
  /** bytes a pass may read before it stops */
  passBytes: number
  /** milliseconds a pass may run before it stops */
  passMs: number
  /** bytes per read; the counter yields to the event loop between reads */
  sliceBytes: number
  /** a line longer than this is never parsed (an assistant record that long makes its chat not counted) */
  lineBytes: number
  /**
   * message ids kept across all chats; past it the remaining chats are not counted. Their tables and recent records
   * are typed arrays, outside the V8 heap and its limits, so this is what bounds them: about 41 bytes an id in the
   * tables and 20 more in the 31-day records, about 61 in all. The cost corpus's 1.45M ids (1.88M records, all within
   * 31 days) held 178 to 182 MB above start, so the design's 200 MB leaves room for about 1.5M ids.
   */
  maxIds: number
  /** listing work between yields, in milliseconds */
  yieldMs: number
  claudeFiles: number
  subagentFiles: number
  /** #693 release 2: Copilot's logs get a budget of their own in each pass, after Claude Code's */
  copilotPassBytes: number
  copilotPassMs: number
  copilot: Partial<CopilotUsageLimits>
}

export interface ChatTokens {
  /** input + cache writes + cache reads */
  in: number
  out: number
  input: number
  cacheWrite: number
  cacheRead: number
  subagentsIn: number
  subagentsOut: number
}

export type ChatUsage =
  | ({ state: 'counted'; readAt: string } & ChatTokens)
  | { state: 'counting' }
  | { state: 'uncounted' }
  /** Copilot only (#693 release 2): read to its end with no shutdown yet, so its tokens come when the chat ends */
  | { state: 'pending' }

export interface UsageSpan { in: number; out: number }

export interface ClaudeUsageSummary {
  today: UsageSpan
  week: UsageSpan
  /** chats with tokens in the last 7 days */
  chats: number
  /** some chats are not counted yet */
  counting: boolean
  /** chats whose records did not read as expected */
  uncounted: number
  readAt: string | null
}

export const TIMELINE_MAX_BUCKETS = 1000

export interface UsageTimelineProject { in: number[]; out: number[]; uncounted: number }

export interface UsageTimeline {
  startMs: number
  bucketMs: number
  /** own keys only (built with Object.fromEntries) */
  projects: Record<string, UsageTimelineProject>
  total: UsageSpan
  /** counted chats with a record in the window */
  chats: number
  counting: boolean
  uncounted: number
  /** #693 release 2: Copilot's legs by the project of their chat */
  copilot?: ToolTimeline
  /** #693 release 2: OpenCode's messages by the folder their session ran in (the viewer names the project) */
  opencode?: ToolTimeline
}

/** #693 release 2: the panel's day windows for the tools counted besides Claude Code. */
export interface ToolSummaries { copilot: ToolUsageSummary; opencode: ToolUsageSummary }

/** The number of buckets of a timeline window, or a RangeError when the window is not one the counter answers. */
export function timelineBuckets(startMs: number, endMs: number, bucketMs: number): number {
  const n = Math.ceil((endMs - startMs) / bucketMs)
  if (![startMs, endMs, bucketMs].every(Number.isFinite) || bucketMs <= 0 || endMs <= startMs || n > TIMELINE_MAX_BUCKETS) throw new RangeError('timeline window')
  return n
}

export interface UsagePassStats {
  /** transcripts looked at (main and subagent) */
  files: number
  filesRead: number
  bytesRead: number
  ms: number
  /** the longest stretch between two yields to the event loop */
  longestSliceMs: number
  /** the same stretch in this thread's CPU time, which a busy machine does not stretch */
  longestSliceCpuMs: number
  /** no chat is left counting */
  done: boolean
}

export interface ChatUsageCounter {
  /** One pass; a pass already running is joined, never doubled. Never throws. */
  pass(): Promise<UsagePassStats>
  /** A chat's usage by its id, or null when no pass has seen a transcript by that id. */
  chat(id: string): ChatUsage | null
  /** The day windows, each message id counted once across chats. */
  summary(nowMs: number): ClaudeUsageSummary
  /** What every pass so far has read, for tests and the check command. */
  work(): { passes: number; filesRead: number; bytesRead: number }
  /** Counts only, for the read-only check command (npm run usage:check). */
  counts(): UsageCounts
  /**
   * Per project, tokens in fixed buckets over [startMs, endMs), each message id once across chats; chats projectOf does
   * not name are left out. Copilot's chats are named by copilotProjectOf; OpenCode's come keyed by folder.
   */
  timeline(startMs: number, endMs: number, bucketMs: number, projectOf: ReadonlyMap<string, string>, copilotProjectOf?: ReadonlyMap<string, string>): Promise<UsageTimeline>
  /** #693 release 2: a Copilot chat's usage by its id, or null when no pass has seen its log. Absent in a stand-in. */
  copilotChat?(id: string): ChatUsage | null
  /** #693 release 2: Copilot's and OpenCode's day windows. Absent in a stand-in. */
  tools?(nowMs: number): ToolSummaries
}

export interface UsageCounts {
  mainFiles: number
  subagentFiles: number
  chats: number
  counting: number
  uncounted: number
  /** assistant records read */
  records: number
  /** message ids counted */
  ids: number
  /** records under an id already counted (parallel tool calls) */
  repeats: number
  /** records whose output count was higher than an earlier record's under the same id */
  raised: number
  /** messages whose output count is 5 or less */
  smallOutput: number
  /** assistant records that did not read as expected */
  bad: number
  /** lines too long to parse */
  overlong: number
  /** counts or times a 31-day record could not hold whole and kept at its largest */
  clamped: number
  /** spare record slots the counter holds: 0 once a pass is done */
  recentSlack: number
  tokens: ChatTokens
  /** #693 release 2 */
  copilot?: { files: number; chats: number; legs: number; pending: number; counting: number; uncounted: number; bytesRead: number; tokens: ChatTokens }
  opencode?: { state: OpencodeUsageRead['state']; sessions: number; messages: number; uncounted: number; tokens: { in: number; out: number } }
}

export interface ChatUsageOpts {
  home: string
  /** #693 release 2: OpenCode's database file, or null for none (the thread passes src/opencode-sessions.ts opencodeDbPath) */
  opencodeDb?: string | null
  now?: () => number
  limits?: Partial<ChatUsageLimits>
}

const MiB = 1024 * 1024
export const DEFAULT_LIMITS: ChatUsageLimits = {
  passBytes: 512 * MiB, passMs: 5000, sliceBytes: MiB, lineBytes: 8 * MiB, maxIds: 1_500_000, yieldMs: 10, claudeFiles: 10000, subagentFiles: 50000,
  copilotPassBytes: 256 * MiB, copilotPassMs: 2500, copilot: {},
}
export const SLUG_DIR = /^[A-Za-z0-9_-][\w.-]*$/
export const TRANSCRIPT = /^([0-9a-f-]{36})\.jsonl$/
export const SUBAGENT = /^agent-[A-Za-z0-9_-]{1,100}\.jsonl$/
const DAY_MS = 86_400_000
// records older than this when counted can never be in Home's 30-day card, so only their chat's sums keep them
const RECENT_MS = 31 * DAY_MS
const NL = 0x0a
const ASSISTANT = Buffer.from('"assistant"')
// what an overlong line's last bytes are checked for: its record type comes after the message
const TYPE_ASSISTANT = [Buffer.from('"type":"assistant"'), Buffer.from('"type": "assistant"')]
const SKIP_TAIL = 4096

// an assistant line longer than this is parsed without its long strings (its message text, a tool's input), so
// counting makes little garbage: a few hundred bytes a record instead of its whole text, twice
const LONG_LINE = 1024
const LONG_STRING = 256
const QUOTE = 0x22
const BACKSLASH = 0x5c
let shrunk = Buffer.allocUnsafe(64 * 1024)

/**
 * One JSON line with every string longer than LONG_STRING bytes replaced by "": its keys, numbers, id and time are
 * short and stay. Strings are found by their unescaped quotes, which JSON never lets appear inside one. The kept bytes
 * are copied into one reused buffer, so only the result is a new string. A string that does not end is left as it
 * is, so the line fails to parse as it would have.
 */
function shrinkLine(data: Buffer, start: number, end: number): string {
  if (shrunk.length < end - start) shrunk = Buffer.allocUnsafe(end - start)
  let w = 0
  let i = start
  while (i < end) {
    const open = data.indexOf(QUOTE, i)
    if (open === -1 || open >= end) {
      w += data.copy(shrunk, w, i, end)
      break
    }
    let close = -1
    for (let j = open + 1; j < end;) {
      const k = data.indexOf(QUOTE, j)
      if (k === -1 || k >= end) break
      let slashes = 0
      while (data[k - 1 - slashes] === BACKSLASH) slashes++
      if (slashes % 2 === 0) { close = k; break }
      j = k + 1
    }
    if (close === -1) return data.toString('utf8', start, end)
    w += data.copy(shrunk, w, i, open)
    if (close - open - 1 > LONG_STRING) {
      shrunk[w++] = QUOTE
      shrunk[w++] = QUOTE
    } else {
      w += data.copy(shrunk, w, open, close + 1)
    }
    i = close + 1
  }
  const line = shrunk.toString('utf8', 0, w)
  if (shrunk.length > 1024 * 1024) shrunk = Buffer.allocUnsafe(64 * 1024)
  return line
}

// the module's own setImmediate: a page test's fake timers replace the global one, and a pass must still end
const yieldNow = (): Promise<void> => setImmediatePromise()

/** Two 32-bit FNV-1a style hashes of a message id: an 8-byte key, never the id itself. */
function hashId(s: string): [number, number] {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995)
    b ^= b >>> 15
  }
  a >>>= 0
  b >>>= 0
  // 0:0 marks an empty slot
  return a === 0 && b === 0 ? [0, 1] : [a, b]
}

/** Message ids seen in one chat (open addressing, 8-byte keys) with the output count kept for each. */
class IdTable {
  hi = new Uint32Array(16)
  lo = new Uint32Array(16)
  out = new Uint32Array(16)
  /** bit 0: a subagent's; the rest: the index in the chat's recent list plus one, or 0 */
  meta = new Uint32Array(16)
  size = 0

  private slot(hi: number, lo: number): number {
    const mask = this.hi.length - 1
    let i = (lo ^ Math.imul(hi, 0x9e3779b1)) & mask
    while (this.hi[i] !== 0 || this.lo[i] !== 0) {
      if (this.hi[i] === hi && this.lo[i] === lo) return i
      i = (i + 1) & mask
    }
    return i
  }

  find(hi: number, lo: number): number {
    const i = this.slot(hi, lo)
    return this.hi[i] === 0 && this.lo[i] === 0 ? -1 : i
  }

  add(hi: number, lo: number, out: number, meta: number): void {
    if ((this.size + 1) * 4 > this.hi.length * 3) this.grow()
    const i = this.slot(hi, lo)
    this.hi[i] = hi
    this.lo[i] = lo
    this.out[i] = out
    this.meta[i] = meta
    this.size++
  }

  private grow(): void {
    const { hi, lo, out, meta } = this
    const n = hi.length * 2
    this.hi = new Uint32Array(n)
    this.lo = new Uint32Array(n)
    this.out = new Uint32Array(n)
    this.meta = new Uint32Array(n)
    this.size = 0
    for (let i = 0; i < hi.length; i++) if (hi[i] !== 0 || lo[i] !== 0) this.add(hi[i]!, lo[i]!, out[i]!, meta[i]!)
  }
}

const U32_MAX = 0xffffffff

/**
 * A chat's records from the last 31 days when counted, for the day windows and Home's timeline: numbers only, 20 bytes
 * each. A time is kept in whole seconds (to 2106) and read back in milliseconds, which only moves a record that is
 * within a second of a window's edge when the edge is not a whole second. A count past 2^32 - 1 is kept as 2^32 - 1
 * and counted in `clamped`; the chat's own sums stay exact.
 */
export class Recent {
  hi = new Uint32Array(0)
  lo = new Uint32Array(0)
  at = new Uint32Array(0)
  tokensIn = new Uint32Array(0)
  tokensOut = new Uint32Array(0)
  length = 0
  clamped = 0

  private fit(v: number): number {
    if (v <= U32_MAX) return v
    this.clamped++
    return U32_MAX
  }

  push(hi: number, lo: number, atMs: number, tokensIn: number, out: number): number {
    if (this.length === this.hi.length) this.resize(Math.max(16, this.length * 2))
    const i = this.length++
    this.hi[i] = hi
    this.lo[i] = lo
    this.at[i] = this.fit(Math.max(0, Math.floor(atMs / 1000)))
    this.tokensIn[i] = this.fit(tokensIn)
    this.tokensOut[i] = this.fit(out)
    return i
  }

  setOut(i: number, out: number): void {
    this.tokensOut[i] = this.fit(out)
  }

  atMs(i: number): number {
    return this.at[i]! * 1000
  }

  /** Cuts the room left by doubling: after a pass, so a chat that is not growing holds exactly its records. */
  trim(): void {
    if (this.hi.length !== this.length) this.resize(this.length)
  }

  private resize(n: number): void {
    const to = (a: Uint32Array): Uint32Array<ArrayBuffer> => {
      const b = new Uint32Array(n)
      b.set(a.length > n ? a.subarray(0, n) : a)
      return b
    }
    this.hi = to(this.hi)
    this.lo = to(this.lo)
    this.at = to(this.at)
    this.tokensIn = to(this.tokensIn)
    this.tokensOut = to(this.tokensOut)
  }
}

interface FileState {
  sub: boolean
  dev: number
  ino: number
  /** the size the last read went to, and the file's mtime then */
  size: number
  mtimeMs: number
  /** bytes consumed: up to the last complete line */
  offset: number
  /** the size at which only a line still being written was left; nothing more to read until it grows */
  partialAt: number
  /** inside a line past lineBytes: its last bytes, to tell whether it was an assistant record */
  skipTail: Buffer | null
}

interface ChatState {
  stats: { records: number; repeats: number; raised: number; bad: number; overlong: number }
  id: string
  main: string
  files: Map<string, FileState>
  ids: IdTable
  recent: Recent
  sums: ChatTokens
  bad: boolean
  /** some of its subagent files were past the listing cap: not counted rather than a low total */
  cut: boolean
  readAt: number | null
  mtimeMs: number
}

interface Found { path: string; sub: boolean; dev: number; ino: number; size: number; mtimeMs: number }

const emptyTokens = (): ChatTokens => ({ in: 0, out: 0, input: 0, cacheWrite: 0, cacheRead: 0, subagentsIn: 0, subagentsOut: 0 })

const SEEN_KEYS_PER_PASS = 390_000
const MAX_SEEN_PARTS = 256

interface KeyedRecords { length: number; hi: Uint32Array; lo: Uint32Array; atMs(i: number): number }

/** Open-addressing set of 8-byte message keys; `clear` empties it for the next pass. */
function seenSet(cap: number) {
  const seenHi = new Uint32Array(cap)
  const seenLo = new Uint32Array(cap)
  const mask = cap - 1
  return {
    add(hi: number, lo: number): boolean {
      let j = (lo ^ Math.imul(hi, 0x9e3779b1)) & mask
      while (seenHi[j] !== 0 || seenLo[j] !== 0) {
        if (seenHi[j] === hi && seenLo[j] === lo) return false
        j = (j + 1) & mask
      }
      seenHi[j] = hi
      seenLo[j] = lo
      return true
    },
    clear() { seenHi.fill(0); seenLo.fill(0) },
  }
}

const partOf = (hi: number, lo: number, parts: number): number => (Math.imul(lo ^ Math.imul(hi, 0x85ebca6b), 0xc2b2ae35) >>> 24) & (parts - 1)

/**
 * Calls `visit(list, index, isNew)` once for every record with `from <= at < to`, `isNew` true for the first of each message key
 * across the lists. The keys are split by hash into passes so one small set serves them all, sized from the busiest pass's exact count:
 * the set's arrays sit outside the thread's heap limit, so one set for all keys would add tens of MB to the counter's peak.
 */
export function eachFirstSeen(
  lists: readonly KeyedRecords[], from: number, to: number, visit: (list: number, i: number, isNew: boolean) => void, maxKeys = SEEN_KEYS_PER_PASS,
): { parts: number; slots: number } {
  // a time that is not a number is in no range
  const inRange = (at: number) => at >= from && at < to
  let n = 0
  for (const r of lists) for (let i = 0; i < r.length; i++) if (inRange(r.atMs(i))) n++
  let parts = 1
  while (n > parts * maxKeys && parts < MAX_SEEN_PARTS) parts *= 2
  const counts = new Array<number>(parts).fill(0)
  if (parts === 1) counts[0] = n
  else for (const r of lists) for (let i = 0; i < r.length; i++) if (inRange(r.atMs(i))) counts[partOf(r.hi[i]!, r.lo[i]!, parts)]!++
  let slots = 16
  while (slots * 3 < Math.max(...counts) * 4) slots *= 2
  const seen = seenSet(slots)
  for (let p = 0; p < parts; p++) {
    if (counts[p] === 0) continue
    if (p > 0) seen.clear()
    for (let l = 0; l < lists.length; l++) {
      const r = lists[l]!
      for (let i = 0; i < r.length; i++) {
        if (!inRange(r.atMs(i))) continue
        const hi = r.hi[i]!
        const lo = r.lo[i]!
        if (parts === 1 || partOf(hi, lo, parts) === p) visit(l, i, seen.add(hi, lo))
      }
    }
  }
  return { parts, slots }
}

export function createChatUsage(opts: ChatUsageOpts): ChatUsageCounter & {
  all(): Array<[string, ChatUsage]>
  copilotAll(): Array<[string, ChatUsage]>
  copilotChat(id: string): ChatUsage | null
  tools(nowMs: number): ToolSummaries
} {
  const limits: ChatUsageLimits = { ...DEFAULT_LIMITS, ...opts.limits }
  const now = opts.now ?? Date.now
  const claudeRoot = join(opts.home, '.claude', 'projects')
  const chats = new Map<string, ChatState>()
  // one work buffer for every read: a slice, after the line it continues; it grows only for a long line
  let buf = Buffer.allocUnsafe(limits.sliceBytes)
  let inflight: Promise<UsagePassStats> | null = null
  let generation = 0
  let summaryCache: { key: string; value: ClaudeUsageSummary } | null = null
  let lastPassAt: number | null = null
  let listed = { mainFiles: 0, subagentFiles: 0 }
  // transcripts a listing cap left out, which count as not counted, and the message ids every chat keeps
  let dropped = 0
  let idsKept = 0
  const total = { passes: 0, filesRead: 0, bytesRead: 0 }
  // #693 release 2: the other tools, read in the same pass after Claude Code
  const copilot = createCopilotUsage({ home: opts.home, limits: limits.copilot })
  const opencodeFile = opts.opencodeDb ?? null
  const opencode = opencodeUsageReader(() => opencodeFile, now)
  let opencodeRead: OpencodeUsageRead = { state: 'absent', folders: new Map(), records: [], bad: new Map() }

  const listDir = (path: string): Dirent[] => {
    try {
      return readdirSync(path, { withFileTypes: true })
    } catch {
      return []
    }
  }

  const lstat = (path: string, sub: boolean): Found | null => {
    try {
      const s = lstatSync(path)
      return s.isFile() ? { path, sub, dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs } : null
    } catch {
      return null
    }
  }

  const newChat = (id: string, main: string, cut: boolean): ChatState => ({
    stats: { records: 0, repeats: 0, raised: 0, bad: 0, overlong: 0 },
    id, main, files: new Map(), ids: new IdTable(), recent: new Recent(), sums: emptyTokens(), bad: cut, cut, readAt: null, mtimeMs: 0,
  })
  const forget = (id: string) => {
    idsKept -= chats.get(id)?.ids.size ?? 0
    chats.delete(id)
  }

  const pending = (f: FileState, s: Found): boolean => s.size > Math.max(f.offset, f.partialAt) || f.skipTail !== null && s.size > f.offset

  function addRecord(chat: ChatState, line: string, sub: boolean, recentFrom: number): void {
    const rec = claudeUsageRecord(line)
    if (rec === null) return
    if (rec === 'bad') {
      chat.bad = true
      chat.stats.bad++
      return
    }
    chat.stats.records++
    const [hi, lo] = hashId(rec.id)
    const isSub = sub || rec.sidechain
    const at = chat.ids.find(hi, lo)
    const s = chat.sums
    if (at === -1) {
      if (idsKept >= limits.maxIds) {
        chat.bad = true
        return
      }
      idsKept++
      const tokensIn = rec.input + rec.cacheWrite + rec.cacheRead
      let recentIdx = 0
      if (rec.atMs !== null && rec.atMs >= recentFrom) recentIdx = chat.recent.push(hi, lo, rec.atMs, tokensIn, rec.output) + 1
      chat.ids.add(hi, lo, rec.output, (recentIdx << 1) | (isSub ? 1 : 0))
      s.input += rec.input
      s.cacheWrite += rec.cacheWrite
      s.cacheRead += rec.cacheRead
      s.in += tokensIn
      s.out += rec.output
      if (isSub) {
        s.subagentsIn += tokensIn
        s.subagentsOut += rec.output
      }
      return
    }
    // parallel tool calls repeat a message under one id, and an early record may hold a running output count:
    // the record with the largest output_tokens is the one kept
    chat.stats.repeats++
    const old = chat.ids.out[at]!
    if (rec.output <= old) return
    chat.stats.raised++
    const delta = rec.output - old
    chat.ids.out[at] = rec.output
    s.out += delta
    const meta = chat.ids.meta[at]!
    if (meta & 1) s.subagentsOut += delta
    const recentIdx = meta >>> 1
    if (recentIdx > 0) chat.recent.setOut(recentIdx - 1, rec.output)
  }

  /** The complete lines of `data` (assistant ones parsed), returning the bytes after the last newline. */
  function scan(chat: ChatState, data: Buffer, sub: boolean, recentFrom: number): Buffer {
    let from = 0
    while (!chat.bad) {
      const p = data.indexOf(ASSISTANT, from)
      if (p === -1) break
      const end = data.indexOf(NL, p)
      if (end === -1) break
      const start = p === 0 ? 0 : data.lastIndexOf(NL, p - 1) + 1
      const from0 = Math.max(start, from)
      addRecord(chat, end - from0 > LONG_LINE ? shrinkLine(data, from0, end) : data.toString('utf8', from0, end), sub, recentFrom)
      from = end + 1
    }
    const last = data.lastIndexOf(NL)
    return last === -1 ? data : data.subarray(last + 1)
  }

  const looksAssistant = (tail: Buffer): boolean => TYPE_ASSISTANT.some((t) => tail.includes(t))

  /**
   * Reads one file from its offset to `to` (its size when listed), slice by slice. 'budget' when the pass's budget ran
   * out first (the offset says where the next pass starts); 'moved' when the file was replaced after it was listed.
   * A file that cannot be opened as a regular file this user owns makes its chat not counted.
   */
  async function readFile(chat: ChatState, f: FileState, path: string, to: number, budget: Budget, recentFrom: number): Promise<'done' | 'budget' | 'moved'> {
    let fd: number
    try {
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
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
      total.filesRead++
      let pos = f.offset
      // a line still being written stays at the start of the work buffer, and the next slice is read after it
      let carry = 0
      // where the saved offset stood when the budget ran out: a pass stops only between lines, so the line under way
      // then is read to its end, and the read stops at the next slice (f.offset, saved after each slice, is where the
      // next pass starts), so every pass gets further
      let outAt = -1
      while (pos < to && !chat.bad) {
        if (budget.out()) {
          if (carry === 0 || (outAt !== -1 && f.offset > outAt)) return 'budget'
          if (outAt === -1) outAt = f.offset
        }
        const len = Math.min(limits.sliceBytes, to - pos)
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
        total.bytesRead += got
        pos += got
        let data = buf.subarray(0, carry + got)
        if (f.skipTail !== null) {
          // inside an overlong line: drop it, keeping its last bytes to tell what it was
          const nl = data.indexOf(NL)
          const part = nl === -1 ? data : data.subarray(0, nl)
          const tail = Buffer.concat([f.skipTail, part.subarray(Math.max(0, part.length - SKIP_TAIL))])
          f.skipTail = tail.length > SKIP_TAIL ? Buffer.from(tail.subarray(tail.length - SKIP_TAIL)) : tail
          if (nl === -1) {
            f.offset = pos
            await budget.yield()
            continue
          }
          chat.stats.overlong++
          if (looksAssistant(f.skipTail)) chat.bad = true
          f.skipTail = null
          data = data.subarray(nl + 1)
        }
        const rest = scan(chat, data, f.sub, recentFrom)
        f.offset = pos - rest.length
        if (rest.length > limits.lineBytes) {
          // an overlong line: never parsed, its last bytes kept to tell whether it was an assistant record
          f.skipTail = Buffer.from(rest.subarray(rest.length - SKIP_TAIL))
          f.offset = pos
          carry = 0
        } else {
          const at = rest.byteOffset - buf.byteOffset
          buf.copyWithin(0, at, at + rest.length)
          carry = rest.length
        }
        await budget.yield()
      }
      // what is left is a line still being written: it is read again once the file grows
      f.partialAt = carry > 0 ? pos : 0
      return 'done'
    } catch {
      chat.bad = true
      return 'done'
    } finally {
      closeSync(fd)
    }
  }

  interface Budget {
    bytes: number; files: number; start: number; mark: number; cpuMark: number; longest: number; longestCpu: number
    out(): boolean; yield(): Promise<void>; tick(): Promise<void>; end(): void
  }

  function budgetOf(passBytes = limits.passBytes, passMs = limits.passMs): Budget {
    const t = () => performance.now()
    const cpu = () => {
      const u = process.threadCpuUsage?.() ?? process.cpuUsage()
      return (u.user + u.system) / 1000
    }
    const b: Budget = {
      bytes: 0,
      files: 0,
      start: t(),
      mark: t(),
      cpuMark: cpu(),
      longest: 0,
      longestCpu: 0,
      out: () => b.bytes >= passBytes || t() - b.start >= passMs,
      end: () => {
        b.longest = Math.max(b.longest, t() - b.mark)
        b.longestCpu = Math.max(b.longestCpu, cpu() - b.cpuMark)
      },
      yield: async () => {
        b.end()
        await yieldNow()
        b.mark = t()
        b.cpuMark = cpu()
      },
      // listing work yields only once it has run yieldMs
      tick: async () => {
        if (t() - b.mark >= limits.yieldMs) await b.yield()
      },
    }
    return b
  }

  /**
   * Every transcript and its subagents' files, by chat id. One id in two project folders keeps the path it was counted
   * from, else the first seen. Past a cap the newest transcripts are kept; the rest count as not counted, and a chat
   * whose subagent files were cut is not counted.
   */
  async function list(budget: Budget): Promise<{ found: Map<string, { files: Found[]; cut: boolean }>; files: number }> {
    const found = new Map<string, { files: Found[]; cut: boolean }>()
    dropped = 0
    let rootOk = false
    try { rootOk = statSync(claudeRoot).isDirectory() } catch { /* no Claude Code here */ }
    if (!rootOk) return { found, files: 0 }
    const dirs = listDir(claudeRoot).filter((d) => d.isDirectory() && SLUG_DIR.test(d.name))
    const mains = new Map<string, { main: Found; base: string; folders: Set<string> }>()
    // every folder is listed (cheap), so the newest-first cap below sees every transcript
    for (const dir of dirs) {
      const base = join(claudeRoot, dir.name)
      const entries = listDir(base)
      const names = entries.filter((e) => e.isFile() && isChatId(TRANSCRIPT.exec(e.name)?.[1] ?? ''))
      const folders = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name))
      for (const e of names) {
        await budget.tick()
        const id = TRANSCRIPT.exec(e.name)![1]!
        const main = lstat(join(base, e.name), false)
        const prev = mains.get(id)
        if (main && (!prev || (prev.main.path !== chats.get(id)?.main && main.path === chats.get(id)?.main))) mains.set(id, { main, base, folders })
      }
    }
    const newest = [...mains].sort((x, y) => y[1].main.mtimeMs - x[1].main.mtimeMs)
    // one id in two folders is one chat, so it counts once
    dropped = Math.max(0, newest.length - limits.claudeFiles)
    let subs = 0
    for (const [id, { main, base, folders }] of newest.slice(0, limits.claudeFiles)) {
      await budget.tick()
      const files = [main]
      let cut = false
      // a subagent's records are in their own files beside the chat; a folder whose chat is gone is never listed
      const subDir = join(base, id, 'subagents')
      let real = false
      if (folders.has(id)) try { real = lstatSync(subDir).isDirectory() } catch { /* none */ }
      for (const s of real ? listDir(subDir) : []) {
        if (!SUBAGENT.test(s.name) || !s.isFile()) continue
        if (subs >= limits.subagentFiles) { cut = true; break }
        const sub = lstat(join(subDir, s.name), true)
        if (sub) { files.push(sub); subs++ }
      }
      found.set(id, { files, cut })
    }
    listed = { mainFiles: found.size, subagentFiles: subs }
    return { found, files: found.size + subs }
  }

  async function run(): Promise<UsagePassStats> {
    const budget = budgetOf()
    total.passes++
    const passAt = now()
    const recentFrom = passAt - RECENT_MS
    let done = true
    let changed = false
    try {
      const { found, files } = await list(budget)
      for (const id of chats.keys()) if (!found.has(id)) { forget(id); changed = true }
      const work: Array<{ chat: ChatState; files: Found[]; mtimeMs: number }> = []
      for (const [id, { files: listed, cut }] of found) {
        await budget.tick()
        let chat = chats.get(id)
        const main = listed[0]!
        // recounted from zero: another main file, a file gone, replaced, shrunk, or changed in place at the same size
        const byPath = new Map(listed.map((l) => [l.path, l]))
        const stale = chat !== undefined && (chat.main !== main.path || chat.cut !== cut || [...chat.files].some(([path, f]) => {
          const s = byPath.get(path)
          return !s || s.dev !== f.dev || s.ino !== f.ino || s.size < Math.max(f.size, f.offset) || (s.size === f.size && f.size > 0 && s.mtimeMs !== f.mtimeMs)
        }))
        if (!chat || stale) {
          forget(id)
          chat = newChat(id, main.path, cut)
          chats.set(id, chat)
          changed = true
        }
        chat.mtimeMs = Math.max(...listed.map((l) => l.mtimeMs))
        for (const l of listed) {
          if (!chat.files.has(l.path)) chat.files.set(l.path, { sub: l.sub, dev: l.dev, ino: l.ino, size: 0, mtimeMs: 0, offset: 0, partialAt: 0, skipTail: null })
        }
        const due = !chat.bad && listed.some((l) => pending(chat!.files.get(l.path)!, l))
        if (due) work.push({ chat, files: listed, mtimeMs: chat.mtimeMs })
        else if (chat.files.size) chat.readAt = passAt
      }
      // newest first, so the budget goes to the chats in use
      work.sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const { chat, files: listed } of work) {
        if (budget.out()) { done = false; break }
        let finished = true
        let moved = false
        for (const l of listed) {
          const f = chat.files.get(l.path)!
          if (chat.bad || !pending(f, l)) continue
          changed = true
          const read = await readFile(chat, f, l.path, l.size, budget, recentFrom)
          if (read === 'budget') { finished = false; break }
          // replaced since it was listed: the next pass sees the new file and counts the chat again
          if (read === 'moved') { moved = true; continue }
          f.size = l.size
          f.mtimeMs = l.mtimeMs
        }
        chat.recent.trim()
        chat.readAt = finished && !moved ? passAt : null
        if (moved) done = false
        // the rest waits for the next pass; until then the chat says counting
        if (!finished) { done = false; break }
      }
      lastPassAt = passAt
      if (changed) generation++
      if (buf.length > 2 * limits.sliceBytes) buf = Buffer.allocUnsafe(limits.sliceBytes)
      budget.end()
      // #693 release 2: Copilot's logs on a budget of their own, so neither tool's first count starves the other
      const side = budgetOf(limits.copilotPassBytes, limits.copilotPassMs)
      const before = copilot.work()
      if (!(await copilot.pass(side, passAt))) done = false
      const after = copilot.work()
      total.filesRead += after.filesRead - before.filesRead
      total.bytesRead += after.bytesRead - before.bytesRead
      // a query of a few thousand rows, read again only when opencode's database or its log changed
      opencodeRead = opencode.read()
      side.end()
      return {
        files: files + copilot.counts().files,
        filesRead: budget.files + side.files,
        bytesRead: budget.bytes + side.bytes,
        ms: performance.now() - budget.start,
        longestSliceMs: Math.max(budget.longest, side.longest),
        longestSliceCpuMs: Math.max(budget.longestCpu, side.longestCpu),
        done,
      }
    } catch {
      budget.end()
      return { files: 0, filesRead: budget.files, bytesRead: budget.bytes, ms: performance.now() - budget.start, longestSliceMs: budget.longest, longestSliceCpuMs: budget.longestCpu, done: false }
    }
  }

  const iso = (ms: number) => new Date(ms).toISOString()

  function usageOf(id: string): ChatUsage | null {
    const chat = chats.get(id)
    if (!chat) return null
    if (chat.bad) return { state: 'uncounted' }
    if (chat.readAt === null) return { state: 'counting' }
    return { state: 'counted', readAt: iso(chat.readAt), ...chat.sums }
  }

  return {
    pass() {
      inflight ??= run().finally(() => { inflight = null })
      return inflight
    },

    chat: usageOf,

    /** every chat's usage, for the counter's thread to send */
    all: () => [...chats.keys()].map((id) => [id, usageOf(id)!]),
    copilotAll: () => copilot.all(),
    copilotChat: (id: string) => copilot.chat(id),

    tools(nowMs: number) {
      const readAt = lastPassAt === null ? null : iso(lastPassAt)
      const days = opencodeSummary(opencodeRead, nowMs, readAt)
      return { copilot: copilot.summary(nowMs), opencode: { ...days, counting: lastPassAt === null } }
    },

    summary(nowMs) {
      const midnight = new Date(nowMs)
      midnight.setHours(0, 0, 0, 0)
      const today = midnight.getTime()
      const weekStart = new Date(midnight)
      weekStart.setDate(weekStart.getDate() - 6)
      const week = weekStart.getTime()
      const key = `${generation}:${today}:${dropped}`
      if (summaryCache?.key === key) return { ...summaryCache.value, readAt: lastPassAt === null ? null : iso(lastPassAt) }
      // each message id once across chats: a /branch copy repeats its source's ids
      const value: ClaudeUsageSummary = { today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: dropped, readAt: null }
      const counted: ChatState[] = []
      for (const chat of chats.values()) {
        if (chat.bad) { value.uncounted++; continue }
        if (chat.readAt === null) value.counting = true
        counted.push(chat)
      }
      const used = new Uint8Array(counted.length)
      eachFirstSeen(counted.map((c) => c.recent), week, Infinity, (l, i, isNew) => {
        used[l] = 1
        if (!isNew) return
        const r = counted[l]!.recent
        value.week.in += r.tokensIn[i]!
        value.week.out += r.tokensOut[i]!
        if (r.atMs(i) >= today) {
          value.today.in += r.tokensIn[i]!
          value.today.out += r.tokensOut[i]!
        }
      })
      for (const u of used) value.chats += u
      summaryCache = { key, value }
      return { ...value, readAt: lastPassAt === null ? null : iso(lastPassAt) }
    },

    async timeline(startMs, endMs, bucketMs, projectOf, copilotProjectOf = new Map()) {
      const n = timelineBuckets(startMs, endMs, bucketMs)
      const projects = new Map<string, UsageTimelineProject>()
      // a project is named once it has a first-seen record in the window or a chat that could not be counted
      const named = (name: string): UsageTimelineProject => {
        let project = projects.get(name)
        if (!project) projects.set(name, project = { in: new Array<number>(n).fill(0), out: new Array<number>(n).fill(0), uncounted: 0 })
        return project
      }
      const out: UsageTimeline = { startMs, bucketMs, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: lastPassAt === null, uncounted: dropped }
      const mapped: Array<[ChatState, string]> = []
      for (const [id, chat] of chats) {
        const name = projectOf.get(id)
        if (name === undefined) continue
        if (chat.bad) {
          if (chat.mtimeMs >= startMs) { named(name).uncounted++; out.uncounted++ }
          continue
        }
        if (chat.readAt === null && chat.mtimeMs >= startMs) out.counting = true
        mapped.push([chat, name])
      }
      const used = new Uint8Array(mapped.length)
      eachFirstSeen(mapped.map(([chat]) => chat.recent), startMs, endMs, (l, i, isNew) => {
        if (!isNew) return
        used[l] = 1
        const r = mapped[l]![0].recent
        const project = named(mapped[l]![1])
        const k = Math.floor((r.atMs(i) - startMs) / bucketMs)
        project.in[k]! += r.tokensIn[i]!
        project.out[k]! += r.tokensOut[i]!
        out.total.in += r.tokensIn[i]!
        out.total.out += r.tokensOut[i]!
      })
      for (const u of used) out.chats += u
      out.projects = Object.fromEntries(projects)
      out.copilot = copilot.timeline(startMs, endMs, bucketMs, copilotProjectOf)
      const opencodePart = opencodeTimeline(opencodeRead, startMs, endMs, bucketMs)
      out.opencode = { ...opencodePart, counting: lastPassAt === null }
      return out
    },

    work: () => ({ ...total }),

    counts() {
      const c: UsageCounts = {
        ...listed, chats: chats.size, counting: 0, uncounted: dropped, records: 0, ids: 0, repeats: 0, raised: 0, smallOutput: 0, bad: 0, overlong: 0, clamped: 0, recentSlack: 0, tokens: emptyTokens(),
      }
      for (const chat of chats.values()) {
        for (const k of ['records', 'repeats', 'raised', 'bad', 'overlong'] as const) c[k] += chat.stats[k]
        c.clamped += chat.recent.clamped
        c.recentSlack += chat.recent.hi.length - chat.recent.length
        if (chat.bad) { c.uncounted++; continue }
        if (chat.readAt === null) c.counting++
        c.ids += chat.ids.size
        const { hi, lo, out } = chat.ids
        for (let i = 0; i < hi.length; i++) if ((hi[i] !== 0 || lo[i] !== 0) && out[i]! <= 5) c.smallOutput++
        for (const k of Object.keys(c.tokens) as Array<keyof ChatTokens>) c.tokens[k] += chat.sums[k]
      }
      const cc = copilot.counts()
      const ct = emptyTokens()
      for (const [, u] of copilot.all()) if (u.state === 'counted') for (const k of Object.keys(ct) as Array<keyof ChatTokens>) ct[k] += u[k]
      c.copilot = { ...cc, bytesRead: copilot.work().bytesRead, tokens: ct }
      const ot = { in: 0, out: 0 }
      for (const r of opencodeRead.records) { ot.in += r.in; ot.out += r.out }
      c.opencode = { state: opencodeRead.state, sessions: new Set(opencodeRead.records.map((r) => r.session)).size, messages: opencodeRead.records.length, uncounted: opencodeRead.bad.size, tokens: ot }
      return c
    },
  }
}
