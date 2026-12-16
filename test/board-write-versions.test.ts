// Board writes hand back the new board_version and row revisions, so an agent chains its own
// edits without a board_get in between; a titled board_get leaves out what is empty.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { annotateBoardRow, openDb } from '../src/store.js'
import { makeContextLedger } from '../src/shape.js'
import { runInboxTool } from '../src/inbox-tools.js'
import type { ToolCaller } from '../src/inbox-tools.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

let db: Database.Database

beforeEach(() => {
  db = openDb(join(scratchDir('bwv-'), 'inbox.db'))
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

const caller: ToolCaller = {
  project: 'garden',
  stream: 'main',
  agent: 'claude-code',
  session: 's-owner',
  person: null,
  repo: null,
  issue: null,
  issueRef: () => null,
  headRepo: () => null,
  repoRoot: null,
}
const run = (tool: Parameters<typeof runInboxTool>[2], args: unknown) =>
  runInboxTool(db, caller, tool, args, makeContextLedger()).result
const get = (full = false) => run('board_get', { title: 'beds', ...(full ? { full: true } : {}) }) as { revision: number; rows: Array<Record<string, unknown>> } & Record<string, unknown>

const seed = () => run('board_upsert', { title: 'beds', rows: [{ label: 'rake', status: 'tracked' }, { label: 'seed', status: 'partial', note: 'half sown' }] })
const blocked = { status: 'blocked', note: 'The spade is lost.', next_step: 'Find the spade.', action_owner: 'task', impact: 'Nothing gets dug.' }

describe('board writes return the versions they produced', () => {
  it('board_row returns the board_version and revision that board_get then reports', () => {
    const first = seed() as { rows: Array<{ label: string; revision: number }> }
    const out = run('board_row', { title: 'beds', board_version: get().revision, label: 'rake', expected_revision: first.rows[0]!.revision, status: 'done' })
    expect(out).toMatchObject({ boardId: expect.any(String), rowId: expect.any(String) })
    const read = get()
    expect(out.board_version).toBe(read.revision)
    expect(out.revision).toBe(read.rows.find((r) => r.label === 'rake')!.revision)
  })

  it('board_row edits chain on the returned versions with no board_get between them', () => {
    seed()
    const read = get()
    const a = run('board_row', { title: 'beds', board_version: read.revision, label: 'rake', expected_revision: read.rows[0]!.revision, status: 'partial' })
    const b = run('board_row', { title: 'beds', board_version: a.board_version, label: 'rake', expected_revision: a.revision, status: 'done' })
    const c = run('board_row', { title: 'beds', board_version: b.board_version, label: 'rake', expected_revision: b.revision, note: 'raked' })
    expect(c.board_version).toBe(get().revision)
    expect(get().rows.find((r) => r.label === 'rake')).toMatchObject({ status: 'done', note: 'raked' })
  })

  it('a new row written with board_row reports its revision', () => {
    seed()
    const out = run('board_row', { title: 'beds', board_version: get().revision, label: 'water', status: 'tracked' })
    expect(out.revision).toBe(get().rows.find((r) => r.label === 'water')!.revision)
    expect(out.board_version).toBe(get().revision)
  })

  it('board_upsert returns the board_version and every row\'s revision, usable by the next board_row', () => {
    const out = seed() as { boardId: string; rowCount: number; board_version: number; rows: Array<{ label: string; revision: number }> }
    expect(out.rowCount).toBe(2)
    expect(out.board_version).toBe(get().revision)
    expect(out.rows.map((r) => r.label).sort()).toEqual(['rake', 'seed'])
    const next = run('board_row', {
      title: 'beds', board_version: out.board_version, label: 'seed',
      expected_revision: out.rows.find((r) => r.label === 'seed')!.revision, status: 'done',
    })
    expect(next.board_version).toBe(get().revision)
  })

  it('a second board_upsert reports the revisions it left, changed rows included', () => {
    const first = seed() as { board_version: number; rows: Array<{ label: string; revision: number }> }
    const second = run('board_upsert', {
      title: 'beds', board_version: first.board_version,
      rows: [
        { label: 'rake', status: 'done', revision: first.rows.find((r) => r.label === 'rake')!.revision },
        { label: 'seed', status: 'partial', revision: first.rows.find((r) => r.label === 'seed')!.revision },
      ],
    }) as { board_version: number; rows: Array<{ label: string; revision: number }> }
    const read = get()
    expect(second.board_version).toBe(read.revision)
    for (const row of second.rows) expect(row.revision).toBe(read.rows.find((r) => r.label === row.label)!.revision)
  })

  it('board_advance returns board_version, and a following board_row with it succeeds', () => {
    seed()
    const read = get()
    const asked = run('board_row', { title: 'beds', board_version: read.revision, label: 'rake', expected_revision: read.rows[0]!.revision, ...blocked })
    const advanced = run('board_advance', {
      title: 'beds', label: 'rake', board_version: asked.board_version, expected_revision: asked.revision,
      note: 'Found it.', next_step: 'Buy a new spade.', action_owner: 'task', impact: 'Digging waits.',
    })
    expect(advanced.ok).toBe(true)
    expect(advanced.board_version).toBe(get().revision)
    const after = run('board_row', { title: 'beds', board_version: advanced.board_version, label: 'rake', expected_revision: advanced.revision, status: 'done', outcome: 'bought' })
    expect(after.board_version).toBe(get().revision)
  })

  it('a sibling write between two of yours still makes the second one refused', () => {
    seed()
    const read = get()
    const mine = run('board_row', { title: 'beds', board_version: read.revision, label: 'rake', expected_revision: read.rows[0]!.revision, status: 'partial' })
    run('board_row', { title: 'beds', board_version: mine.board_version, label: 'seed', expected_revision: read.rows[1]!.revision, status: 'done' })
    expect(() => run('board_row', { title: 'beds', board_version: mine.board_version, label: 'rake', expected_revision: mine.revision, status: 'done' }))
      .toThrow(/board version mismatch/)
  })

  it('a sibling edit of the same row refuses a stale revision even with a fresh board_version', () => {
    seed()
    const read = get()
    const mine = run('board_row', { title: 'beds', board_version: read.revision, label: 'rake', expected_revision: read.rows[0]!.revision, status: 'partial' })
    const sibling = run('board_row', { title: 'beds', board_version: mine.board_version, label: 'rake', expected_revision: mine.revision, status: 'done' })
    expect(() => run('board_row', { title: 'beds', board_version: sibling.board_version, label: 'rake', expected_revision: mine.revision, status: 'na' }))
      .toThrow(/row revision mismatch/)
  })
})

describe('a titled board_get leaves out what is empty', () => {
  it('drops null, empty-string and empty-array fields but keeps label, status, revision and action_version', () => {
    seed()
    const read = get()
    const row = read.rows.find((r) => r.label === 'rake')!
    expect(Object.keys(row).sort()).toEqual(['action_agent', 'action_started_at', 'action_version', 'annotation_unseen', 'created_at', 'id', 'label', 'position', 'revision', 'status', 'updated_at'].sort())
    for (const [key, value] of Object.entries(read)) {
      expect(value, key).not.toBeNull()
      expect(value, key).not.toBe('')
    }
    expect(read).not.toHaveProperty('repo')
    expect(read).not.toHaveProperty('last_read_at')
    expect(read.rows.find((r) => r.label === 'seed')).toMatchObject({ note: 'half sown' })
  })

  it('keeps waits_on and a cleared annotation, and drops history_count while it is 0', () => {
    run('board_upsert', { title: 'beds', rows: [{ label: 'rake', ...blocked }, { label: 'seed', status: 'tracked', waits_on: ['rake'] }] })
    const rowId = (label: string) => (db.prepare(`SELECT r.id FROM board_rows r WHERE r.label = ?`).get(label) as { id: string }).id
    annotateBoardRow(db, rowId('rake'), 'yes')
    annotateBoardRow(db, rowId('rake'), '')
    const read = get()
    const rake = read.rows.find((r) => r.label === 'rake')!
    expect(rake).toHaveProperty('annotation', '')
    expect(rake.annotated_at).toEqual(expect.any(String))
    expect(rake).not.toHaveProperty('history_count')
    expect(read.rows.find((r) => r.label === 'seed')).toHaveProperty('waits_on', ['rake'])
  })

  it('keeps context_chars and history_count when they have a value', () => {
    seed()
    const read = get()
    const asked = run('board_row', { title: 'beds', board_version: read.revision, label: 'rake', expected_revision: read.rows[0]!.revision, ...blocked, context: 'the long story' })
    run('board_advance', {
      title: 'beds', label: 'rake', board_version: asked.board_version, expected_revision: asked.revision,
      note: 'Found it.', next_step: 'Buy a new spade.', action_owner: 'task', impact: 'Digging waits.',
    })
    const rake = get().rows.find((r) => r.label === 'rake')!
    expect(rake.history_count).toBeGreaterThan(0)
    expect(rake).toHaveProperty('context_chars', 'the long story'.length)
    expect(rake).not.toHaveProperty('context')
  })

  it('full: true keeps every field, empty ones included', () => {
    seed()
    const row = get(true).rows.find((r) => r.label === 'rake')!
    expect(row).toHaveProperty('note', '')
    expect(row).toHaveProperty('annotation', null)
    expect(row).toHaveProperty('options', null)
    expect(row).toHaveProperty('context', '')
    expect(get(true)).toHaveProperty('repo', null)
  })

  it('the title-less summary keeps its shape', () => {
    seed()
    const summary = run('board_get', {}) as { boards: Array<{ rows: Array<Record<string, unknown>> } & Record<string, unknown>> }
    expect(Object.keys(summary.boards[0]!).sort()).toEqual(['agent', 'progress', 'revision', 'rows', 'status', 'stream', 'title', 'updated_at'].sort())
    expect(Object.keys(summary.boards[0]!.rows[0]!).sort()).toEqual(['action_started_at', 'action_version', 'label', 'revision', 'status', 'updated_at'])
  })
})
