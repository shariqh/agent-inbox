// VIEWER PROCESS ONLY (#693, release 2). OpenCode's tokens, from its own SQLite database. It runs inside the token
// counter's thread (src/chat-usage.ts calls it). Read docs/architecture/chats.md ("Token counts") first.
//
// The same rules as src/opencode-sessions.ts: neither table nor column is a documented interface, so it reads named
// columns only, checks they exist first, and fails open (no file, a locked or odd database, a missing column = no
// counts, never an error). It never reads message text or parts: SQLite takes the numbers out of each assistant
// message's `data` (json_extract), and nothing else of it leaves the database.
//
// Where the numbers are, in opencode v2.4.5:
//  - `session_message` (packages/core/src/session/sql.ts): one row per message, `type` 'assistant' or 'compaction'
//    for a model request, `data` its JSON.
//  - `data.tokens` is TokenUsage.Info (packages/schema/src/token-usage.ts): {input, output, reasoning, cache: {read,
//    write}}, five apart figures whose total() adds all five, so input leaves the cache out and output leaves reasoning
//    out. `data.time` is {created, completed} in milliseconds (packages/schema/src/session-message.ts, Assistant).
//  - `session_v2.directory` is the folder a session ran in; a subagent's session is a row of its own.
// "In" is input + cache read + cache write and "out" is output + reasoning: reasoning is billed as output and
// opencode keeps it apart.
//
// How it opens the file. opencode runs its database in WAL mode. While opencode runs, the -wal and -shm files exist and
// a read-only open reads the log too (opencode's writers never wait on it: a 100 ms timeout). When opencode is not
// running it removed both on close, and a read-only open would create them in its folder; so then the file is opened
// as immutable (no lock, no -shm), which is right exactly because nothing writes it. With only one of the two, nothing
// is read. This uses node:sqlite (in Node 24 and in Electron 43's Node), which takes the `immutable` URI parameter;
// better-sqlite3 is built without URI support.
import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import type { ToolTimeline, ToolUsageSummary } from './copilot-usage.js'
import type { UsageTimelineProject } from './chat-usage.js'

export interface OpencodeRecord { session: string; atMs: number; in: number; out: number }

export interface OpencodeUsageRead {
  /** absent: no database to read; failed: one that could not be read as expected */
  state: 'absent' | 'failed' | 'read'
  /** session id to the folder it ran in */
  folders: Map<string, string>
  /** each counted message from the last 31 days: numbers only */
  records: OpencodeRecord[]
  /** sessions with a message whose tokens did not read as numbers, to that message's time: not counted */
  bad: Map<string, number>
}

const DAY_MS = 86_400_000
const RECENT_MS = 31 * DAY_MS
const MAX_RECORDS = 500_000
// a cached read is used again for at most this long, so the 31-day edge moves on a database nobody writes
const KEEP_MS = 3_600_000

const nothing = (state: 'absent' | 'failed'): OpencodeUsageRead => ({ state, folders: new Map(), records: [], bad: new Map() })
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function stamp(path: string): { key: string; live: boolean } | 'absent' | 'failed' {
  let db
  try { db = statSync(path) } catch { return 'absent' }
  if (!db.isFile()) return 'failed'
  const side = (suffix: string) => { try { return statSync(`${path}${suffix}`) } catch { return null } }
  const wal = side('-wal')
  const shm = side('-shm')
  if ((wal === null) !== (shm === null)) return 'failed'
  return { key: `${db.ino}:${db.size}:${db.mtimeMs}:${wal ? `${wal.ino}:${wal.size}:${wal.mtimeMs}` : '-'}`, live: wal !== null }
}

function columnsOf(db: DatabaseSync, table: string): Set<unknown> {
  return new Set((db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as Array<{ name: unknown }>).map((c) => c.name))
}

function query(path: string, live: boolean, sinceMs: number): OpencodeUsageRead {
  let db: DatabaseSync | null = null
  try {
    if (live) db = new DatabaseSync(path, { readOnly: true, timeout: 100 })
    else {
      const url = pathToFileURL(path)
      url.searchParams.set('immutable', '1')
      db = new DatabaseSync(url, { readOnly: true })
    }
    const sessions = columnsOf(db, 'session_v2')
    const messages = columnsOf(db, 'session_message')
    if (!['id', 'directory'].every((c) => sessions.has(c))) return nothing('failed')
    if (!['session_id', 'type', 'time_created', 'data'].every((c) => messages.has(c))) return nothing('failed')
    // each figure alone, so no text of the message leaves SQLite; a row that is not JSON gives nulls
    const t = (path: string) => `json_extract(CASE WHEN json_valid(m.data) THEN m.data END, '${path}')`
    // A fork copies the parent's settled messages into the new session with their own time_created and tokens
    // (projectFork in packages/core/src/session/projector.ts), so only a fork's messages from after it was made are
    // its own. This is opencode's own condition (packages/core/src/session/stats.ts, read 2026-12-16 at dc83e8dd). A
    // database without the columns has no forks to leave out.
    const forks = sessions.has('fork_session_id') && sessions.has('time_created')
    const rows = db.prepare(`
      SELECT m.session_id AS s, m.time_created AS created, session.directory AS dir,
        coalesce(${t('$.time.completed')}, ${t('$.time.created')}) AS at,
        json_type(CASE WHEN json_valid(m.data) THEN m.data END, '$.tokens') AS kind,
        ${t('$.tokens.input')} AS i, ${t('$.tokens.output')} AS o, ${t('$.tokens.reasoning')} AS r,
        ${t('$.tokens.cache.read')} AS cr, ${t('$.tokens.cache.write')} AS cw
      FROM session_message AS m
      LEFT JOIN session_v2 AS session ON session.id = m.session_id
      WHERE m.type IN ('assistant', 'compaction') AND m.time_created >= ?
        ${forks ? 'AND (session.fork_session_id IS NULL OR m.time_created >= session.time_created)' : ''}
      LIMIT ${MAX_RECORDS}`).all(sinceMs) as Array<Record<string, unknown>>
    // the folder comes with each message, from its own session's row, so every session counted has one
    const folders = new Map<string, string>()
    const records: OpencodeRecord[] = []
    const bad = new Map<string, number>()
    for (const row of rows) {
      const session = row['s']
      if (typeof session !== 'string') continue
      if (typeof row['dir'] === 'string') folders.set(session, row['dir'])
      const at = typeof row['at'] === 'number' && Number.isFinite(row['at']) ? row['at'] : typeof row['created'] === 'number' ? row['created'] : NaN
      // a message with no tokens yet (still streaming, or one that failed before any) adds nothing
      if (row['kind'] === null || row['kind'] === undefined) continue
      const [i, o, r, cr, cw] = ['i', 'o', 'r', 'cr', 'cw'].map((k) => row[k] ?? 0)
      // a message whose session has no folder could not be placed on Home: not counted anywhere, so the two agree
      if (row['kind'] !== 'object' || ![i, o, r, cr, cw].every(count) || !Number.isFinite(at) || !folders.has(session)) {
        bad.set(session, Math.max(bad.get(session) ?? 0, Number.isFinite(at) ? at : 0))
        continue
      }
      records.push({ session, atMs: at, in: (i as number) + (cr as number) + (cw as number), out: (o as number) + (r as number) })
    }
    return { state: 'read', folders, records: records.filter((x) => !bad.has(x.session)), bad }
  } catch {
    return nothing('failed')
  } finally {
    try { db?.close() } catch { /* closed */ }
  }
}

/** The counter's reader: one read kept while the database and its log are unchanged (for at most an hour); a failure is never kept. */
export function opencodeUsageReader(path: () => string | null, now: () => number = Date.now) {
  let kept: { key: string; at: number; value: OpencodeUsageRead } | null = null
  let queries = 0
  return {
    read(): OpencodeUsageRead {
      const file = path()
      if (!file) return nothing('absent')
      const s = stamp(file)
      if (s === 'absent' || s === 'failed') { kept = null; return nothing(s) }
      const at = now()
      if (kept && kept.key === `${file}\n${s.key}` && at - kept.at < KEEP_MS) return kept.value
      queries++
      const value = query(file, s.live, at - RECENT_MS)
      kept = value.state === 'read' ? { key: `${file}\n${s.key}`, at, value } : null
      return value
    },
    /** how many times it asked the database, for tests */
    queries: () => queries,
  }
}

export type OpencodeUsageReader = ReturnType<typeof opencodeUsageReader>

/** Today and the 7 local dates ending today, as the panel counts them. */
export function opencodeSummary(read: OpencodeUsageRead, nowMs: number, readAt: string | null = null): ToolUsageSummary {
  const midnight = new Date(nowMs)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime()
  const weekStart = new Date(midnight)
  weekStart.setDate(weekStart.getDate() - 6)
  const week = weekStart.getTime()
  const out: ToolUsageSummary = { today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: read.state === 'failed' ? 1 : 0, readAt }
  const used = new Set<string>()
  for (const r of read.records) {
    if (r.atMs < week) continue
    used.add(r.session)
    out.week.in += r.in
    out.week.out += r.out
    if (r.atMs >= today) {
      out.today.in += r.in
      out.today.out += r.out
    }
  }
  for (const at of read.bad.values()) if (at >= week) out.uncounted++
  out.chats = used.size
  return out
}

/** Tokens in fixed buckets over [startMs, endMs), keyed by each session's folder; the viewer names the projects. */
export function opencodeTimeline(read: OpencodeUsageRead, startMs: number, endMs: number, bucketMs: number): ToolTimeline {
  const n = Math.ceil((endMs - startMs) / bucketMs)
  const folders = new Map<string, UsageTimelineProject>()
  const named = (folder: string): UsageTimelineProject => {
    let p = folders.get(folder)
    if (!p) folders.set(folder, p = { in: new Array<number>(n).fill(0), out: new Array<number>(n).fill(0), uncounted: 0 })
    return p
  }
  const out: ToolTimeline = { projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: read.state === 'failed' ? 1 : 0 }
  const used = new Set<string>()
  for (const r of read.records) {
    if (r.atMs < startMs || r.atMs >= endMs) continue
    const folder = read.folders.get(r.session)
    if (folder === undefined) continue
    used.add(r.session)
    const k = Math.floor((r.atMs - startMs) / bucketMs)
    const p = named(folder)
    p.in[k]! += r.in
    p.out[k]! += r.out
    out.total.in += r.in
    out.total.out += r.out
  }
  for (const [session, at] of read.bad) {
    if (at < startMs || at >= endMs) continue
    const folder = read.folders.get(session)
    if (folder !== undefined) named(folder).uncounted++
    out.uncounted++
  }
  out.chats = used.size
  out.projects = Object.fromEntries(folders)
  return out
}
