// Issue #704 — the evidence that the server issued a watcher's contract for an ask, which the
// viewer needs before it draws the wait-stop control for an opencode ask (an older server
// recorded the same action_agent and issued none).
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import {
  advanceBoardRow, getBoard, getItem, insertItem, markItemWatchIssued, markRowWatchIssued, openDb, upsertBoard,
} from '../src/store.js'
import { scratchDir } from './scratch.js'

const AGENT = { project: 'p', stream: 'main', agent: 'opencode' } as const
const ASK = { action_owner: 'task', impact: 'Ships.', note: 'Ready.', next_step: 'Do it.' } as const
const fresh = () => openDb(join(scratchDir('watch-issued-'), 'inbox.db'))

describe('watch evidence (#704)', () => {
  it('a legacy hub migrates to carry both columns, empty', () => {
    const path = join(scratchDir('watch-issued-legacy-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT
      );
      INSERT INTO items (id, project, kind, title, created_at) VALUES ('old', 'p', 'question', 'legacy?', '2026-01-01T00:00:00.000Z');
    `)
    legacy.close()
    const db = openDb(path)
    try {
      expect(getItem(db, 'old')!.watch_issued_at).toBeNull()
      const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
      expect(columns('items')).toContain('watch_issued_at')
      expect(columns('board_rows')).toContain('watch_issued_version')
    } finally {
      db.close()
    }
  })

  it('records once per question, and moves neither updated_at nor the response revision', () => {
    const db = fresh()
    try {
      const id = insertItem(db, { ...AGENT, kind: 'question', title: 'Which?', ...ASK })
      const before = getItem(db, id)!
      expect(before.watch_issued_at).toBeNull()
      expect(markItemWatchIssued(db, id)).toBe(true)
      const issued = getItem(db, id)!
      expect(issued.watch_issued_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(issued).toMatchObject({ updated_at: before.updated_at, response_revision: before.response_revision })
      expect(markItemWatchIssued(db, id)).toBe(false)
      expect(getItem(db, id)!.watch_issued_at).toBe(issued.watch_issued_at)
    } finally {
      db.close()
    }
  })

  it('names the action of a row: a later action, even one an older server starts, is not covered', () => {
    const db = fresh()
    try {
      upsertBoard(db, { ...AGENT, title: 'Plan', rows: [{ label: 'a', status: 'blocked', ...ASK }] })
      let board = getBoard(db, 'p', 'Plan')!
      const row = board.rows[0]!
      expect(row).toMatchObject({ action_version: 1, watch_issued_version: null })
      // a version that is not the row's current one is refused
      expect(markRowWatchIssued(db, row.id, 2)).toBe(false)
      expect(markRowWatchIssued(db, row.id, 1)).toBe(true)
      expect(markRowWatchIssued(db, row.id, 1)).toBe(false)
      board = getBoard(db, 'p', 'Plan')!
      expect(board.rows[0]).toMatchObject({ watch_issued_version: 1, revision: row.revision, updated_at: row.updated_at })

      // the next action by a server that issues no contract: the evidence is for version 1 only
      db.prepare(`UPDATE board_rows SET action_version = action_version + 1 WHERE id = ?`).run(row.id)
      expect(getBoard(db, 'p', 'Plan')!.rows[0]).toMatchObject({ action_version: 2, watch_issued_version: 1 })

      // and one this server starts is a new ask until it issues its own
      const now = getBoard(db, 'p', 'Plan')!
      annotateAndAdvance(db, now)
      const advanced = getBoard(db, 'p', 'Plan')!.rows[0]!
      expect(advanced.action_version).toBe(3)
      expect(advanced.watch_issued_version).toBe(1)
      expect(markRowWatchIssued(db, row.id, 3)).toBe(true)
      expect(getBoard(db, 'p', 'Plan')!.rows[0]!.watch_issued_version).toBe(3)
    } finally {
      db.close()
    }
  })
})

function annotateAndAdvance(db: ReturnType<typeof openDb>, board: NonNullable<ReturnType<typeof getBoard>>): void {
  expect(advanceBoardRow(db, {
    project: 'p', title: 'Plan', label: 'a', agent: 'opencode', expectedBoardVersion: board.revision,
    expectedRevision: board.rows[0]!.revision, note: 'Next.', next_step: 'Again.', action_owner: 'task', impact: 'Ships.',
  }).ok).toBe(true)
}
