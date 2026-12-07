// Issue #709 — which opencode sessions are subagents of which, read from opencode's own
// database so the Agents view can draw a subagent session under its parent's card, and so a
// session deleted in opencode stops showing as live. Viewer-only: never in the MCP import graph.
//
// opencode keeps its sessions in SQLite, table `session_v2`, where a subagent's row has
// `parent_id` set to its parent's id. Neither the table nor its columns are a documented
// interface, so this reads two columns only (`id`, `parent_id`), checks they exist first, and
// fails open: no file, no table, no column, a locked or unreadable database all answer null,
// which means "no grouping, nothing retired", never an error and never a hidden card.
//
// Where the file is, as opencode v2.4.5 resolves it: `packages/util/src/global-roots.ts` (data
// root is $XDG_DATA_HOME, else ~/.local/share, joined with `opencode`) and
// `packages/cli/src/database-path.ts` (`OPENCODE_DB` resolved against that root, else
// `opencode.db`). A non-default release channel's `opencode-<channel>.db` is not looked for.
import Database from 'better-sqlite3'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** opencode's database file, or null when it cannot be named. */
export function opencodeDbPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string | null {
  const data = env.XDG_DATA_HOME || (home ? join(home, '.local', 'share') : '')
  if (!data) return null
  const name = env.OPENCODE_DB ?? 'opencode.db'
  if (!name || name === ':memory:') return null
  return resolve(join(data, 'opencode'), name)
}

/** id → parent id (null for a root session) for each id the table holds; an id it lacks is absent. */
export type SessionParents = Map<string, string | null>
export type OpencodeSessionReader = (ids: readonly string[]) => SessionParents | null

// Subagents can start subagents; their chain is walked this far up.
const MAX_DEPTH = 8
const MAX_IDS = 500

// opencode runs its database in WAL mode, so while it runs (and only then can a session of it
// call Agent Inbox) the WAL file exists. Without one this reads nothing: a read-only open would
// create the WAL and shared-memory files in opencode's folder, and there is nothing to group.
const stampOf = (path: string): string | null => {
  try {
    const db = statSync(path)
    const wal = statSync(`${path}-wal`)
    return `${db.ino}:${db.size}:${db.mtimeMs}:${wal.ino}:${wal.size}:${wal.mtimeMs}`
  } catch {
    return null
  }
}

function query(path: string, ids: readonly string[]): SessionParents | null {
  let db: Database.Database | null = null
  try {
    // read-only, never created, and a short wait: opencode's WAL writers never wait on us
    db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 })
    const columns = new Set((db.prepare(`SELECT name FROM pragma_table_info('session_v2')`).all() as Array<{ name: unknown }>).map((c) => c.name))
    if (!columns.has('id') || !columns.has('parent_id')) return null
    const select = db.prepare(`SELECT id, parent_id FROM session_v2 WHERE id IN (SELECT value FROM json_each(?))`)
    const out: SessionParents = new Map()
    let wanted = [...new Set(ids)].slice(0, MAX_IDS)
    for (let depth = 0; depth < MAX_DEPTH && wanted.length; depth++) {
      const asked = wanted
      for (const row of select.all(JSON.stringify(asked)) as Array<{ id: unknown; parent_id: unknown }>) {
        if (typeof row.id !== 'string') continue
        out.set(row.id, typeof row.parent_id === 'string' && row.parent_id ? row.parent_id : null)
      }
      wanted = [...new Set(asked.map((id) => out.get(id)).filter((p): p is string => typeof p === 'string' && !out.has(p)))]
    }
    return out
  } catch {
    return null
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

/**
 * The viewer's reader. A few answers are kept, each for the same ids while the database and
 * its WAL are unchanged; a failure is never kept.
 */
export function makeOpencodeSessionReader(path: () => string | null = () => opencodeDbPath()): OpencodeSessionReader {
  const kept = new Map<string, SessionParents>()
  return (ids) => {
    const file = path()
    if (!file || !ids.length) return null
    const stamp = stampOf(file)
    if (!stamp) return null
    const key = `${file}\n${stamp}\n${[...ids].sort().join('\n')}`
    const hit = kept.get(key)
    if (hit) return hit
    const parents = query(file, ids)
    if (!parents) return null
    kept.set(key, parents)
    // the owner's and each guest's ids differ; older answers are dropped
    for (const old of kept.keys()) if (kept.size > 4) kept.delete(old)
    return parents
  }
}

interface SessionRow {
  session: string
  agent: string
  host_session?: string
  started_at: string
}

// A presence row this new may not be in opencode's table yet, so it is never called deleted.
const GRACE_MS = 60_000

/**
 * The parent card each opencode subagent row goes under, and the rows whose opencode session
 * no longer exists. `parentOf` maps a row's session to the session of its nearest listed
 * ancestor that is not itself a subagent row. `gone` is empty unless the table holds at least
 * one listed opencode session, which shows this is the database those sessions live in.
 */
export function opencodeLinks<R extends SessionRow>(rows: readonly R[], read: OpencodeSessionReader | null | undefined, nowMs = Date.now()): { parentOf: Map<string, string>; gone: R[] } {
  const none = { parentOf: new Map<string, string>(), gone: [] as R[] }
  const scoped = rows.filter((row) => row.agent === 'opencode' && typeof row.host_session === 'string' && row.host_session)
  if (!read || !scoped.length) return none
  let parents: SessionParents | null
  try { parents = read(scoped.map((row) => row.host_session!)) } catch { parents = null }
  if (!parents) return none
  // the newest listed row for each opencode session
  const byHost = new Map<string, R>()
  for (const row of scoped) {
    const prior = byHost.get(row.host_session!)
    if (!prior || row.started_at > prior.started_at) byHost.set(row.host_session!, row)
  }
  const direct = new Map<string, string>()
  for (const row of scoped) {
    let up = parents.get(row.host_session!)
    for (let depth = 0; typeof up === 'string' && depth < MAX_DEPTH; depth++) {
      const owner = byHost.get(up)
      if (owner && owner.session !== row.session) {
        direct.set(row.session, owner.session)
        break
      }
      up = parents.get(up)
    }
  }
  const parentOf = new Map<string, string>()
  for (const [child, parent] of direct) {
    let top = parent
    const seen = new Set([child])
    while (direct.has(top) && !seen.has(top)) {
      seen.add(top)
      top = direct.get(top)!
    }
    if (top !== child) parentOf.set(child, top)
  }
  const proven = scoped.some((row) => parents!.has(row.host_session!))
  const gone = proven
    ? scoped.filter((row) => !parents!.has(row.host_session!) && nowMs - (Date.parse(row.started_at) || nowMs) >= GRACE_MS)
    : []
  return { parentOf, gone }
}
