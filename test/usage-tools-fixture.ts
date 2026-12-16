// #693 release 2: a scratch home with one Copilot chat (two resume legs) and an OpenCode database (two sessions), for
// the counter, thread, route and page tests. Made-up folders only (garden, kitchen); never the owner's files.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const COPILOT_CHAT = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const iso = (ms: number) => new Date(ms).toISOString()

export function copilotShutdownLine(atMs: number, inputTokens: number, outputTokens: number, cacheReadTokens = 0): string {
  return JSON.stringify({
    type: 'session.shutdown', id: `s${atMs}`, parentId: null, timestamp: iso(atMs),
    data: {
      shutdownType: 'routine', totalApiDurationMs: 1, sessionStartTime: 0, codeChanges: { filesModified: [], linesAdded: 0, linesRemoved: 0 },
      modelMetrics: { 'model-a': { requests: { count: 1, cost: 1 }, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 } } },
    },
  }) + '\n'
}

/** A Copilot chat in `home` whose legs ended at the given times with cumulative totals; returns its log's path. */
export function copilotChat(home: string, id: string, legs: Array<[number, number, number]>, cwd = '/Users/example/dev/garden'): string {
  const dir = join(home, '.copilot', 'session-state', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'workspace.yaml'), `id: ${id}\ncwd: ${cwd}\nsummary: Plant the beds\ncreated_at: ${iso(legs[0]?.[0] ?? 0)}\nupdated_at: ${iso(legs.at(-1)?.[0] ?? 0)}\n`)
  const said = JSON.stringify({ type: 'user.message', id: 'u', parentId: null, timestamp: iso(legs[0]?.[0] ?? 0), data: { content: 'SECRET prompt' } }) + '\n'
  const path = join(dir, 'events.jsonl')
  writeFileSync(path, said + legs.map(([at, i, o]) => copilotShutdownLine(at, i, o)).join(''))
  return path
}

/** An OpenCode database at `path` (WAL mode, closed) with each message's [session, folder, time, input, output, reasoning, cacheRead]. */
export function opencodeDb(path: string, messages: Array<[string, string, number, number, number, number?, number?]>): string {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL, directory TEXT NOT NULL, title TEXT,
    tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`)
  const sessions = new Set<string>()
  let seq = 0
  for (const [session, folder, at, input, output, reasoning = 0, cacheRead = 0] of messages) {
    if (!sessions.has(session)) {
      sessions.add(session)
      db.prepare('INSERT INTO session_v2 (id, project_id, slug, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)').run(session, 'p', session, folder, 'SECRET title', at, at)
    }
    const data = { content: [{ type: 'text', text: 'SECRET reply' }], tokens: { input, output, reasoning, cache: { read: cacheRead, write: 0 } }, time: { created: at - 1000, completed: at } }
    db.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`m${++seq}`, session, 'assistant', seq, at - 1000, at, JSON.stringify(data))
  }
  db.close()
  return path
}
