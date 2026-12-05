// Run records (cards view V5 §5.3-§5.6, slice V5a): one JSON line per client run in
// `<mesh dir>/mesh/runs/<agent>-<YYYY-MM-DD>.jsonl`, appended by the meshctl entry that ran
// the client. A closed schema: fixed vocabularies and tight patterns only, so no field can
// carry a draft, brief, title, URL, query, key or token (§5.5). Node core only; meshctl
// imports it to write, src/mesh-agents.ts to read (V5b's readRuns), never the stdio MCP
// server, and no viewer, page or Electron file names it.
// Writing is best effort and silent: it never changes a client's exit, stdout or stderr.
// An agent added with `meshctl add` (#530) records under its id, `<id>-<date>.jsonl`, with the
// common fields only and `op` always `call`. A model agent's record also names the model server
// and the model that handled the run, by their names only (unslop's and unslop-code's from their
// result, a made agent's from what it reported to call): one server per run, never a card-level value.
import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmdirSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export type RunAgent = 'unslop' | 'unslop-code' | 'request-post' | 'web-search'
/** What decides a record's fields: a built-in agent, or `added` for any id `meshctl add` wrote. */
type Kind = RunAgent | 'added'
type Json = Record<string, unknown>

/** What a client run collects for its record (§5.3). Nothing is written until `armed` is set. */
export interface RunCollector {
  /** when the agent's mesh.json key passed its rule (ms since the epoch) */
  armed?: number
  op?: string
  /** the result's data part; only the fields §5.4 names are read from it */
  data?: Json
  task?: string
  bytesIn?: number
  /** unslop-code: the files sent, and the comment lines removed and suggestions in its result */
  files?: number
  removed?: number
  suggestions?: number
  /** request-post: the last phase a `wait` saw, and the caller's own arguments */
  phase?: string
  throughGo?: boolean
  channels?: string[]
  brand?: string
  /** set by the entry's catch: an internal error */
  internal?: boolean
  /** call: the model server's name and the model a made agent reported for this run */
  server?: string
  model?: string
}
export type RunEnd = { exit: number } | { exit: null; signal: NodeJS.Signals }

const KEPT_DAYS = 30
const FILE_CAP = 256 * 1024
// the 256 KiB cap plus 64 KiB for concurrent writers' overshoot (§5.7)
const READ_MAX = 320 * 1024
// the record and its newline; the leading newline adds one more byte, so a write is at most 512
const LINE_MAX = 511
// mesh-add.ts's id rule (1-40 lower-case letters, digits and inner hyphens); the built-in names fit it too
const ADDED_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
const FILE_NAME = /^([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)-(\d{4}-\d{2}-\d{2})\.jsonl$/
const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
const { O_RDONLY, O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants

const OUTCOMES: Record<Kind, Record<number, string>> = {
  unslop: { 0: 'ok', 10: 'kept-original', 11: 'refused', 12: 'busy', 13: 'failed', 14: 'unavailable' },
  'unslop-code': { 0: 'ok', 11: 'refused', 12: 'busy', 13: 'failed', 14: 'unavailable' },
  'request-post': { 0: 'ok', 11: 'refused', 12: 'busy', 13: 'unknown', 14: 'unavailable', 15: 'unavailable', 16: 'conflict', 124: 'timed-out' },
  'web-search': { 0: 'ok', 10: 'sources-only', 11: 'refused', 12: 'busy', 13: 'failed', 14: 'unavailable' },
  added: { 0: 'ok', 11: 'refused', 12: 'busy', 13: 'failed', 14: 'unavailable', 15: 'unavailable', 16: 'card-changed' },
}
const OPS: Record<Kind, string[]> = {
  unslop: ['pr', 'issue', 'release-notes', 'docs', 'blog'], 'unslop-code': ['clean'], 'request-post': ['file', 'status', 'wait'], 'web-search': ['answer', 'sources'], added: ['call'],
}
const COMMON = ['v', 'id', 'agent', 'op', 'at', 'ms', 'exit', 'signal', 'outcome', 'reason', 'classes', 'task']
// what a model agent's run spent: its model calls, and the tokens its replies reported in and out
const SPENT = ['calls', 'tokensIn', 'tokensOut']
const FIELDS: Record<Kind, string[]> = {
  unslop: [...COMMON, 'status', 'bytesIn', 'attempts', 'server', 'model', 'rules', 'timing', 'warnings', ...SPENT],
  'unslop-code': [...COMMON, 'status', 'files', 'bytesIn', 'removed', 'suggestions', 'server', 'model', 'timing', ...SPENT],
  'request-post': [...COMMON, 'phase', 'created', 'throughGo', 'channels', 'brand', 'fields'],
  'web-search': COMMON,
  added: [...COMMON, 'server', 'model'],
}
const CLASS = /^[a-z][a-z0-9-]{0,23}$/
const CHANNELS = ['blog', 'x-thread', 'x-standalone', 'linkedin']
const ARGUMENTS = ['brand', 'channels', 'title', 'category', 'slug', 'sourceUrl', 'brief', 'idempotencyKey', 'keyOverride', 'requestKey', 'pageId']
const SIGNALS = ['SIGTERM', 'SIGHUP', 'SIGINT']
const int = (v: unknown, max = Number.MAX_SAFE_INTEGER): boolean => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max
const names = (v: unknown, max: number, ok: (s: string) => boolean): boolean =>
  Array.isArray(v) && v.length <= max && v.every((s) => typeof s === 'string' && ok(s))
const test = (re: RegExp) => (v: unknown): boolean => typeof v === 'string' && re.test(v)
const BUILT_IN = ['unslop', 'unslop-code', 'request-post', 'web-search']
// each agent's status words and timing keys (unslop-code's result has no check time)
const STATUS: Partial<Record<Kind, string[]>> = {
  unslop: ['rewritten', 'unchanged', 'kept-original', 'rejected', 'busy', 'failed'], 'unslop-code': ['cleaned', 'unchanged', 'rejected', 'busy', 'failed'],
}
const TIMING: Partial<Record<Kind, string>> = { unslop: 'queued,load,model,check', 'unslop-code': 'queued,load,model' }
const kindOf = (agent: unknown): Kind | undefined =>
  typeof agent !== 'string' ? undefined : BUILT_IN.includes(agent) ? agent as RunAgent : ADDED_ID.test(agent) ? 'added' : undefined

// one rule per field, applied by the builder (a bad value is omitted) and by validRun
const RULES: Record<string, (v: unknown, r: Json) => boolean> = {
  v: (v) => v === 1,
  id: test(/^[a-z2-7]{10}$/),
  agent: (v) => kindOf(v) !== undefined,
  op: (v, r) => OPS[kindOf(r['agent'])!].includes(v as string),
  at: test(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  ms: (v) => int(v),
  exit: (v, r) => (v === null ? SIGNALS.includes(r['signal'] as string) : typeof v === 'number' && Object.hasOwn(OUTCOMES[kindOf(r['agent'])!], v)),
  signal: (v, r) => r['exit'] === null && SIGNALS.includes(v as string),
  // an internal error is `failed` whatever the agent's own word for its exit (§5.3)
  outcome: (v, r) => v === (r['exit'] === null ? 'interrupted' : OUTCOMES[kindOf(r['agent'])!][r['exit'] as number]) || (r['exit'] === 13 && v === 'failed'),
  reason: test(/^[a-z][a-z0-9-]{0,39}$/),
  classes: (v) => names(v, 8, (s) => CLASS.test(s)),
  task: test(/^[A-Za-z0-9-]{1,64}$/),
  status: (v, r) => STATUS[kindOf(r['agent'])!]?.includes(v as string) ?? false,
  bytesIn: (v) => int(v),
  files: (v) => int(v, 40),
  removed: (v) => int(v),
  suggestions: (v) => int(v),
  attempts: (v) => int(v, 9),
  calls: (v) => int(v, 100_000),
  tokensIn: (v) => int(v, 1e12),
  tokensOut: (v) => int(v, 1e12),
  // a model server's name (servers.json's rule): never an address, a key or a key source
  server: test(/^[a-z0-9][a-z0-9-]{0,39}$/),
  model: test(/^[A-Za-z0-9._:/-]{1,64}$/),
  rules: test(/^[0-9a-f]{12}$/),
  timing: (v, r) => !!v && typeof v === 'object' && Object.keys(v).join() === TIMING[kindOf(r['agent'])!] && Object.values(v).every((n) => int(n)),
  warnings: (v) => names(v, 8, (s) => CLASS.test(s)),
  phase: test(/^[a-z][a-z-]{0,23}$/),
  created: (v, r) => typeof v === 'boolean' && r['op'] === 'file',
  throughGo: (v, r) => typeof v === 'boolean' && r['op'] === 'wait',
  channels: (v, r) => r['exit'] === 0 && names(v, 4, (s) => CHANNELS.includes(s)),
  brand: (v, r) => r['exit'] === 0 && test(/^[a-z0-9-]{1,40}$/)(v),
  fields: (v) => names(v, 8, (s) => ARGUMENTS.includes(s)),
}

/** The record as the reader takes it (§5.7): every required field, each field by its rule, unknown fields dropped. */
function validRun(value: unknown): Json | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const r = value as Json
  if (!RULES['agent']!(r['agent'], r)) return undefined
  const out: Json = {}
  for (const key of FIELDS[kindOf(r['agent'])!]) {
    if (r[key] === undefined) {
      if (['v', 'id', 'op', 'at', 'ms', 'exit', 'outcome'].includes(key)) return undefined
      continue
    }
    if (!RULES[key]!(r[key], r)) return undefined
    out[key] = r[key]
  }
  return out
}

const whole = (v: unknown): unknown => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : v)

const list = (v: unknown, max: number): string[] | undefined => {
  const kept = (Array.isArray(v) ? v : []).filter((s): s is string => typeof s === 'string' && CLASS.test(s)).slice(0, max)
  return kept.length ? kept : undefined
}

/** The record's line, newline included, or undefined when the run was never armed or cannot fit. */
function buildLine(agent: string, c: RunCollector, end: RunEnd, now: number): string | undefined {
  const kind = kindOf(agent)
  if (c.armed === undefined || kind === undefined) return undefined
  const d = c.data ?? {}
  const ms = d['ms'] && typeof d['ms'] === 'object' ? d['ms'] as Json : {}
  const reason = c.internal ? 'internal' : d['reason']
  const tokens = d['tokens'] && typeof d['tokens'] === 'object' ? d['tokens'] as Json : {}
  // the result's own counts (the agent sums its replies' usage), for the two model agents
  const spent: Json = { calls: d['calls'], tokensIn: tokens['in'], tokensOut: tokens['out'] }
  const r: Json = {
    v: 1, id: [...randomBytes(10)].map((b) => B32[b & 31]).join(''), agent, op: c.op, at: new Date(now).toISOString(), ms: Math.max(0, Math.round(now - c.armed)),
    exit: end.exit, signal: end.exit === null ? end.signal : undefined, reason,
  }
  r['outcome'] = end.exit === null ? 'interrupted' : reason === 'internal' ? 'failed' : OUTCOMES[kind][end.exit]
  const candidates: Json = kind === 'unslop'
    ? {
        classes: list(d['screen'], 8), task: c.task, status: d['status'], bytesIn: c.bytesIn, attempts: d['attempts'], server: d['server'], model: d['model'],
        rules: typeof d['rulesSha256'] === 'string' ? d['rulesSha256'].slice(0, 12) : undefined,
        timing: { queued: ms['queued'], load: ms['load'], model: ms['model'], check: ms['check'] },
        warnings: list((Array.isArray(d['warnings']) ? d['warnings'] : []).map((w) => (w && typeof w === 'object' ? (w as Json)['class'] : undefined)), 8),
        ...spent,
      }
    : kind === 'unslop-code'
      ? {
          task: c.task, status: d['status'], files: c.files, bytesIn: c.bytesIn, removed: c.removed, suggestions: c.suggestions, server: d['server'], model: d['model'],
          // its agent measures with performance.now(), so the timings come with fractions
          timing: { queued: whole(ms['queued']), load: whole(ms['load']), model: whole(ms['model']) },
          ...spent,
        }
      : kind === 'request-post'
        ? {
            classes: list(d['classes'], 8), phase: d['phase'] ?? c.phase, created: d['created'], throughGo: c.throughGo,
            channels: c.channels, brand: c.brand, fields: Array.isArray(d['fields']) ? d['fields'].filter((f) => ARGUMENTS.includes(f as string)).slice(0, 8) : undefined,
          }
        : { task: c.task, server: c.server, model: c.model }
  for (const [key, value] of Object.entries(candidates)) if (value !== undefined && RULES[key]!(value, r)) r[key] = value
  if (r['reason'] !== undefined && !RULES['reason']!(r['reason'], r)) delete r['reason']
  // the builder's last cap (§5.4): what the run spent goes first, as one unit, then the lists
  // shorten and the other optional fields drop, until the line fits
  const optional = [...SPENT, 'warnings', 'classes', 'fields', 'model', 'server', 'task', 'timing', 'rules', 'channels', 'brand']
  for (;;) {
    const record = validRun(r)
    if (!record) return undefined
    const line = `${JSON.stringify(record)}\n`
    if (Buffer.byteLength(line) <= LINE_MAX) return line
    const key = optional.find((k) => r[k] !== undefined)
    if (!key) return undefined
    // the three counts go together: the page shows none of them without all three
    if (SPENT.includes(key)) {
      for (const k of SPENT) delete r[k]
      continue
    }
    const value = r[key]
    if (Array.isArray(value) && value.length > 1) r[key] = value.slice(0, -1)
    else delete r[key]
  }
}

const uid = (): number | undefined => process.getuid?.()

/** The runs folder, when it is a real directory this user owns that no one else can write. */
function checkedRuns(dir: string): string | undefined {
  const runs = join(dir, 'mesh', 'runs')
  try {
    const s = lstatSync(runs)
    return s.isDirectory() && (uid() === undefined || s.uid === uid()) && !(s.mode & 0o022) ? runs : undefined
  } catch {
    return undefined
  }
}

/** YYYY-MM-DD in local time, as packages/mesh dates its own files. */
function localDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The first local date of the kept period: the 30 local dates ending today (§5.6). */
function oldestKept(now: number): string {
  const today = new Date(now)
  return localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (KEPT_DAYS - 1)).getTime())
}

/** The day files in a checked runs folder: regular files this user owns, for the agents asked (every agent without a list). */
function dayFiles(runs: string, agents?: string[]): Array<{ path: string; date: string; agent: string }> {
  const found: Array<{ path: string; date: string; agent: string }> = []
  for (const name of readdirSync(runs).sort()) {
    const m = FILE_NAME.exec(name)
    if (!m || (agents && !agents.includes(m[1]!))) continue
    const path = join(runs, name)
    try {
      const s = lstatSync(path)
      if (s.isFile() && (uid() === undefined || s.uid === uid())) found.push({ path, date: m[2]!, agent: m[1]! })
    } catch { /* gone */ }
  }
  return found
}

/**
 * Deletes the agents' day files dated before the kept period: the 30 local dates ending today
 * (§5.6), every agent's when `agents` is not given, added agents' included. Symlinks, other
 * owners and other names stay; a concurrent deletion is ignored. With `apply` false it deletes
 * nothing and only returns what it would delete.
 */
export function pruneRuns(dir: string, now: number, agents?: string[], apply = true): string[] {
  const runs = checkedRuns(dir)
  if (!runs) return []
  const oldest = oldestKept(now)
  try {
    const expired = dayFiles(runs, agents).filter((file) => file.date < oldest).map((file) => file.path)
    if (apply) for (const path of expired) try { unlinkSync(path) } catch { /* ENOENT: another process deleted it */ }
    return expired
  } catch {
    return []
  }
}

/** Every agent, built-in or added, with a day file in a checked runs folder (`forget-runs --all`). */
export function runAgents(dir: string): string[] {
  const runs = checkedRuns(dir)
  try {
    return runs ? [...new Set(dayFiles(runs).map((file) => file.agent))] : []
  } catch {
    return []
  }
}

/** One agent's day files with their line counts, for `forget-runs`, `--purge` and `remove` (§5.9). */
export function runFiles(dir: string, agent: string): Array<{ path: string; runs: number }> {
  const runs = checkedRuns(dir)
  if (!runs) return []
  try {
    return dayFiles(runs, [agent]).map(({ path }) => {
      let count = 0
      try {
        const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        try {
          const buf = Buffer.alloc(READ_MAX)
          const text = buf.toString('utf8', 0, readSync(fd, buf, 0, READ_MAX, 0))
          count = text.split('\n').slice(0, -1).filter((line) => line.trim()).length
        } finally { closeSync(fd) }
      } catch { /* counted as none */ }
      return { path, runs: count }
    })
  } catch {
    return []
  }
}

type Day = { runs: Json[]; skipped: number; truncated: boolean }
/** Parsed day files by path, under the identity they were read at; the caller keeps it between reads. */
export type RunsCache = Map<string, { key: string; day: Day }>
export interface RunsRead { runs: Json[]; skipped: number; truncated: boolean; keptDays: number }

/**
 * One day file (§5.7): opened `O_NOFOLLOW | O_NONBLOCK`, a regular file this user owns that no
 * one else can write, else undefined. At most 320 KiB in one bounded read from the checked
 * descriptor; complete lines only, each through the writer's validator for this agent.
 */
function readDay(path: string, agent: string, cache: RunsCache): Day | undefined {
  let fd: number
  try {
    fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  } catch {
    return undefined
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || (uid() !== undefined && s.uid !== uid()) || s.mode & 0o022) return undefined
    const key = [s.dev, s.ino, s.size, s.mtimeMs].join(':')
    const hit = cache.get(path)
    if (hit?.key === key) return hit.day
    const buf = Buffer.alloc(READ_MAX + 1)
    const size = readSync(fd, buf, 0, buf.length, 0)
    const lines = buf.toString('utf8', 0, Math.min(size, READ_MAX)).split('\n')
    // what follows the last newline is empty, a write in progress or cut by the bound: never counted
    lines.pop()
    const day: Day = { runs: [], skipped: 0, truncated: size > READ_MAX }
    for (const line of lines) {
      if (!line) continue
      let run: Json | undefined
      try { run = validRun(JSON.parse(line)) } catch { /* not JSON */ }
      if (run && run['agent'] === agent) day.runs.push(run)
      else day.skipped++
    }
    cache.set(path, { key, day })
    return day
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}

/**
 * One agent's runs in the kept period (§5.7), for the viewer, a built-in or an added one (Agent cards step 1): only from a checked runs folder,
 * only day files named for this agent and dated within the 30 local dates ending today, merged
 * and sorted by `at` (the end) newest first, `id` breaking ties. Every record is the validator's
 * output, so unknown fields never pass. A file refused by its checks or a line that does not
 * validate counts in `skipped`; a file past 320 KiB is read to the bound and sets `truncated`.
 * Reads only: never writes, deletes or prunes.
 */
export function readRuns(dir: string, agent: string, now: number, cache: RunsCache = new Map()): RunsRead {
  const read: RunsRead = { runs: [], skipped: 0, truncated: false, keptDays: KEPT_DAYS }
  const runs = checkedRuns(dir)
  let names: string[] = []
  try { if (runs) names = readdirSync(runs) } catch { /* unreadable: no runs */ }
  const oldest = oldestKept(now)
  const seen = new Set<string>()
  for (const name of names) {
    const m = FILE_NAME.exec(name)
    if (!m || m[1] !== agent || m[2]! < oldest) continue
    const path = join(runs!, name)
    seen.add(path)
    const day = readDay(path, agent, cache)
    if (!day) {
      read.skipped++
      continue
    }
    read.runs.push(...day.runs)
    read.skipped += day.skipped
    read.truncated ||= day.truncated
  }
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
  const by = (a: Json, b: Json, k: string): number => (a[k] as string) < (b[k] as string) ? 1 : (a[k] as string) > (b[k] as string) ? -1 : 0
  read.runs.sort((a, b) => by(a, b, 'at') || by(a, b, 'id'))
  return read
}

/** Removes the runs folder when it is empty. */
export function tidyRuns(dir: string): void {
  try { rmdirSync(join(dir, 'mesh', 'runs')) } catch { /* not empty, or not there */ }
}

/**
 * Appends one run's record (§5.6): only once armed, only into an existing `<dir>/mesh`, through
 * a 0700 folder and a 0600 day file that are real, this user's and not group or other writable;
 * one checked write, never retried, of at most 512 bytes; nothing once the file would pass
 * 256 KiB. Synchronous, so a signal handler can call it. Never throws.
 *
 * Every write is `\n<record>\n`: the leading newline seals a line an earlier writer left torn,
 * so the next record always parses, and the reader ignores the empty lines it leaves. It is
 * written unconditionally because checking the file's last byte first races: on Linux a
 * concurrent append grows the size page by page while it copies, and neither fstat nor a
 * positioned read waits for it, so a writer could see another's record half-written and add a
 * newline that record never needed.
 */
export function appendRun(dir: string, agent: string, run: RunCollector, end: RunEnd, now = Date.now()): void {
  try {
    const line = buildLine(agent, run, end, now)
    if (!line) return
    const runs = join(dir, 'mesh', 'runs')
    try {
      mkdirSync(runs, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return
    }
    if (!checkedRuns(dir)) return
    const path = join(runs, `${agent}-${localDate(now)}.jsonl`)
    const fd = openSync(path, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600)
    let size: number
    try {
      const s = fstatSync(fd)
      if (!s.isFile() || (uid() !== undefined && s.uid !== uid()) || s.mode & 0o022) return
      size = s.size
      const bytes = Buffer.from(`\n${line}`)
      if (size + bytes.length > FILE_CAP) return
      // one write, never retried: a second could land after another writer's line
      if (writeSync(fd, bytes) !== bytes.length) return
    } finally {
      closeSync(fd)
    }
    if (size === 0) pruneRuns(dir, now, [agent])
  } catch { /* best effort: a record is never worth a changed exit or a word on stderr */ }
}
