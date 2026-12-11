// Shared project, release 1, task 1.1: who is who. A `people` table, and a `person` on every
// card, plan and step, which is NULL for the owner. Nothing reads these yet.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  NotYoursError, advanceBoardRow, archiveBoard, findBoard, getItem, insertItem, listBoards, listPeople, openDb, personName, readSnapshotState, setOwnerName,
  updateBoardRow, upsertBoard, upsertPerson,
} from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

let db: Database.Database
let dir: string

beforeEach(() => {
  dir = scratchDir('ai-person-')
  db = openDb(join(dir, 'inbox.db'))
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

const FRIEND = 'p_0123456789abcdef'
const ask = (extra: Partial<Parameters<typeof insertItem>[1]> = {}) =>
  insertItem(db, { project: 'garden', stream: '', agent: 'claude', kind: 'question', title: 'water the beds?', ...extra })
type Rows = Parameters<typeof upsertBoard>[1]['rows']
const plan = (rows: Rows = [{ label: 'dig', status: 'tracked' }], extra: Partial<Parameters<typeof upsertBoard>[1]> = {}) =>
  upsertBoard(db, { project: 'garden', stream: '', agent: 'claude', title: 'beds', rows, ...extra })
const firstBoard = () => listBoards(db, { status: 'active' })[0]!

describe('people', () => {
  it('upsertPerson gives one id to a login however it is cased, and keeps it when the name changes', () => {
    const id = upsertPerson(db, 'Friend@Example.com', 'Friend')
    expect(id).toMatch(/^p_[0-9a-f]{16}$/)
    expect(upsertPerson(db, 'friend@example.com', 'Friend B')).toBe(id)
    expect(listPeople(db)).toEqual([{ id, name: 'Friend B' }])
    expect(db.prepare('SELECT login FROM people WHERE id = ?').pluck().get(id)).toBe('friend@example.com')
  })

  it('a null name keeps the name already stored', () => {
    const id = upsertPerson(db, 'friend@example.com', 'Friend')
    expect(upsertPerson(db, 'FRIEND@example.com', null)).toBe(id)
    expect(personName(db, id)).toBe('Friend')
  })

  it('a person first met without a name has a null name until one arrives', () => {
    const id = upsertPerson(db, 'friend@example.com', null)
    expect(personName(db, id)).toBeNull()
    upsertPerson(db, 'friend@example.com', 'Friend')
    expect(personName(db, id)).toBe('Friend')
  })

  it('different logins get different ids', () => {
    expect(upsertPerson(db, 'friend@example.com', 'Friend')).not.toBe(upsertPerson(db, 'other@example.com', 'Other'))
  })

  it('personName is null for an unknown id', () => {
    expect(personName(db, 'p_ffffffffffffffff')).toBeNull()
  })

  it('the owner name lives in a reserved row: personName(null) reads it, listPeople never shows it', () => {
    expect(personName(db, null)).toBeNull()
    setOwnerName(db, 'Owner')
    expect(personName(db, null)).toBe('Owner')
    expect(listPeople(db)).toEqual([])
    const id = upsertPerson(db, 'friend@example.com', 'Friend')
    expect(listPeople(db)).toEqual([{ id, name: 'Friend' }])
    setOwnerName(db, 'Owner B')
    expect(personName(db, null)).toBe('Owner B')
    setOwnerName(db, null)
    expect(personName(db, null)).toBeNull()
  })

  it('a login that starts with @ is refused, so nobody becomes the reserved owner', () => {
    expect(() => upsertPerson(db, '@owner', 'Impostor')).toThrow()
    setOwnerName(db, 'Owner')
    expect(personName(db, null)).toBe('Owner')
  })
})

describe('person on cards, plans and steps', () => {
  it('a new item, board and row belong to the owner: person is null', () => {
    const id = ask()
    expect(getItem(db, id)!.person).toBeNull()
    expect(getItem(db, id)!.reply_by).toBeNull()
    plan()
    const board = firstBoard()
    expect(board.person).toBeNull()
    expect(board.rows[0]!.person).toBeNull()
    expect(board.rows[0]!.annotation_by).toBeNull()
    expect(board.rows[0]!.handled_by).toBeNull()
  })

  it('an item reads back with the person it was written for', () => {
    expect(getItem(db, ask({ person: FRIEND }))!.person).toBe(FRIEND)
  })

  it('a plan and its new rows read back with the person the plan was written for', () => {
    plan([{ label: 'dig', status: 'tracked' }, { label: 'sow', status: 'tracked' }], { person: FRIEND })
    const board = firstBoard()
    expect(board.person).toBe(FRIEND)
    expect(board.rows.map((r) => r.person)).toEqual([FRIEND, FRIEND])
  })

  it('a row added by updateBoardRow carries the person too', () => {
    updateBoardRow(db, { project: 'garden', stream: '', agent: 'claude', title: 'beds', label: 'dig', status: 'tracked', person: FRIEND })
    const board = findBoard(db, 'garden', 'beds')!
    expect(board.person).toBe(FRIEND)
    expect(firstBoard().rows[0]!.person).toBe(FRIEND)
  })

  it('rewriting an existing plan does not change whose it is', () => {
    plan([{ label: 'dig', status: 'tracked' }], { person: FRIEND })
    const before = findBoard(db, 'garden', 'beds')!
    plan([{ label: 'dig', status: 'tracked', revision: 1 }, { label: 'sow', status: 'tracked' }], { expectedVersion: before.revision })
    expect(findBoard(db, 'garden', 'beds')!.person).toBe(FRIEND)
    expect(firstBoard().rows.map((r) => r.person)).toEqual([FRIEND, null])
  })
})

// The final review of PR 2, finding 1: an archived plan comes back to active only by its own person's
// write. Anyone else's write that would bring it back is refused, whichever way round.
describe('an archived plan comes back only by its own person', () => {
  let friend: string
  beforeEach(() => {
    friend = upsertPerson(db, 'friend@example.com', 'Friend')
  })
  const archived = (person: string | null, title = 'beds') => {
    plan([{ label: 'dig', status: 'partial' }], { person, title })
    const board = findBoard(db, 'garden', title)!
    expect(archiveBoard(db, board.id, board.revision)).toBe(true)
    return findBoard(db, 'garden', title)!
  }

  it('the owner\'s agents cannot bring back a friend\'s archived plan, with upsertBoard or updateBoardRow', () => {
    const board = archived(friend)
    const tries = [
      () => plan([{ label: 'sow', status: 'tracked' }], { expectedVersion: board.revision }),
      () => updateBoardRow(db, { project: 'garden', stream: '', agent: 'claude', title: 'beds', label: 'sow', status: 'tracked', expectedBoardVersion: board.revision }),
    ]
    for (const attempt of tries) {
      let error: unknown
      try {
        attempt()
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(NotYoursError)
      expect((error as Error).message).toBe('This plan is archived. Ask Friend.')
      const after = findBoard(db, 'garden', 'beds')!
      expect([after.status, after.revision]).toEqual(['archived', board.revision])
      expect(listBoards(db, { status: 'archived' })[0]!.rows.map((r) => r.label)).toEqual(['dig'])
    }
  })

  it('a friend cannot bring back the owner\'s archived plan, and the message names the owner', () => {
    setOwnerName(db, 'Owner')
    const board = archived(null)
    expect(() => plan([{ label: 'sow', status: 'tracked' }], { expectedVersion: board.revision, person: friend })).toThrow('This plan is archived. Ask Owner.')
    expect(() => updateBoardRow(db, { project: 'garden', stream: '', agent: 'claude', title: 'beds', label: 'sow', status: 'tracked', expectedBoardVersion: board.revision, person: friend }))
      .toThrow(NotYoursError)
    expect(findBoard(db, 'garden', 'beds')!.status).toBe('archived')
    // advancing a step of an archived plan finds nothing, as before, and brings nothing back
    expect(advanceBoardRow(db, {
      project: 'garden', title: 'beds', label: 'dig', expectedBoardVersion: board.revision, expectedRevision: 1, person: null,
      note: 'n', next_step: 'Do it', action_owner: 'task', impact: 'i',
    })).toEqual({ ok: false, reason: 'not_found' })
    expect(findBoard(db, 'garden', 'beds')!.status).toBe('archived')
  })

  it('the plan\'s own person still brings it back, as before, and a write that keeps it complete is no revival', () => {
    const board = archived(friend)
    plan([{ label: 'dig', status: 'partial', revision: 1 }], { expectedVersion: board.revision, person: friend })
    expect(findBoard(db, 'garden', 'beds')!.status).toBe('active')
    const owners = archived(null, 'paths')
    updateBoardRow(db, { project: 'garden', stream: '', agent: 'claude', title: 'paths', label: 'dig', status: 'partial', expectedRevision: 1, expectedBoardVersion: owners.revision })
    expect(findBoard(db, 'garden', 'paths')!.status).toBe('active')
    // a friend's step marked done on the owner's archived, complete plan leaves it archived and is let through
    const done = archived(null, 'fence')
    upsertBoard(db, { project: 'garden', stream: '', agent: 'claude', title: 'fence', rows: [{ label: 'dig', status: 'done', revision: 1 }], expectedVersion: done.revision })
    const complete = findBoard(db, 'garden', 'fence')!
    expect(complete.status).toBe('archived')
    updateBoardRow(db, { project: 'garden', stream: '', agent: 'claude', title: 'fence', label: 'paint', status: 'done', expectedBoardVersion: complete.revision, person: friend })
    expect(findBoard(db, 'garden', 'fence')!.status).toBe('archived')
  })
})

describe('the snapshot triggers', () => {
  it('already watch the new columns: setting one moves its domain, with no change to SNAPSHOT_DOMAINS', () => {
    const itemId = ask()
    plan()
    const rowId = db.prepare('SELECT id FROM board_rows').pluck().get() as string
    for (const [domain, sql] of [
      ['items', `UPDATE items SET person = '${FRIEND}' WHERE id = '${itemId}'`],
      ['items', `UPDATE items SET reply_by = '${FRIEND}' WHERE id = '${itemId}'`],
      ['boards', `UPDATE boards SET person = '${FRIEND}'`],
      ['board_rows', `UPDATE board_rows SET person = '${FRIEND}' WHERE id = '${rowId}'`],
      ['board_rows', `UPDATE board_rows SET annotation_by = '${FRIEND}' WHERE id = '${rowId}'`],
      ['board_rows', `UPDATE board_rows SET handled_by = '${FRIEND}' WHERE id = '${rowId}'`],
    ] as const) {
      const before = readSnapshotState(db).domains[domain]
      expect(typeof before, `${domain} has a trusted version`).toBe('number')
      db.exec(sql)
      expect(readSnapshotState(db).domains[domain], sql).not.toBe(before)
    }
  })
})

describe('migrating a database made by the previous schema', () => {
  it('keeps every row, each with person null, and opens again', () => {
    const path = join(scratchDir('ai-person-legacy-'), 'inbox.db')
    const legacy = openDb(path)
    const itemId = insertItem(legacy, { project: 'garden', stream: '', agent: 'claude', kind: 'question', title: 'old ask' })
    upsertBoard(legacy, { project: 'garden', stream: '', agent: 'claude', title: 'old plan', rows: [{ label: 'dig', status: 'tracked' }] })
    // put the file back to what the last release wrote: no people table, none of the new columns
    for (const trigger of legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'snapshot_%'`).pluck().all() as string[]) {
      legacy.exec(`DROP TRIGGER "${trigger}"`)
    }
    legacy.exec(`DROP TRIGGER keep_other_persons_rows`)
    legacy.exec(`DROP TABLE people`)
    for (const [table, column] of [
      ['items', 'person'], ['items', 'reply_by'], ['boards', 'person'],
      ['board_rows', 'person'], ['board_rows', 'annotation_by'], ['board_rows', 'handled_by'], ['board_rows', 'removing'],
    ] as const) legacy.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
    legacy.close()

    const migrated = openDb(path)
    try {
      expect(getItem(migrated, itemId)).toMatchObject({ title: 'old ask', person: null, reply_by: null })
      const board = listBoards(migrated, { status: 'active' })[0]!
      expect(board).toMatchObject({ title: 'old plan', person: null })
      expect(board.rows[0]).toMatchObject({ label: 'dig', person: null, annotation_by: null, handled_by: null })
      expect(listPeople(migrated)).toEqual([])
      upsertPerson(migrated, 'friend@example.com', 'Friend')
      expect(listPeople(migrated)).toHaveLength(1)
    } finally {
      migrated.close()
    }
    openDb(path).close()
  })
})
