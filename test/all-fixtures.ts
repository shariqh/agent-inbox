// #787 All view: two Macs in one test. Each Mac is a real createViewer on its own scratch database; the
// hub's half reaches the laptop through a fake channel that answers from the hub's app, so the real merge,
// cache and routes run over real bodies. Not a test file: it is imported, never collected.
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { insertItem, listBoards, openDb, upsertActivity, upsertBoard } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { scratchDir } from './scratch.js'

/** The hub's 8-hex id in every All test. */
export const HUB = 'ab12cd34'

export function freshDb(prefix = 'all-'): Database.Database {
  return openDb(join(scratchDir(prefix), 'inbox.db'))
}

/** A Mac's own viewer, reading no real home. */
export function viewerOf(db: Database.Database): Hono {
  return createViewer(db, { agentHome: scratchDir('all-home-') })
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
