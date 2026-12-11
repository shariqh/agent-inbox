// Shared project, release 1, task 1.2: an agent keeps its own steps. A step, a card or a plan has
// one person (NULL is the owner); another person's agent may add its own steps and read its own
// questions, but never change, answer, resolve or remove what is not its own.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  acknowledgeHandoff, advanceBoardRow, answerItem, archiveBoard, findBoard, getItem, insertItem, listBoards, listPending, listPendingRows,
  listUnansweredBoardRows, NotYoursError, openDb, resolveItem, updateBoardRow, upsertBoard, upsertPerson,
} from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

let db: Database.Database
let friend: string

beforeEach(() => {
  db = openDb(join(scratchDir('ai-own-'), 'inbox.db'))
  friend = upsertPerson(db, 'friend@example.com', 'Friend')
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

type Rows = Parameters<typeof upsertBoard>[1]['rows']
type Extra = Partial<Parameters<typeof upsertBoard>[1]>

const PLAN = { project: 'garden', title: 'beds' }
const board = () => findBoard(db, 'garden', 'beds')!
const rowsOf = () => listBoards(db, { status: 'active' })[0]!.rows
const row = (label: string) => rowsOf().find((r) => r.label === label)!
const labels = () => rowsOf().map((r) => `${r.label}@${r.position}`)

// the owner writes the plan: no person
const asOwner = (rows: Rows, extra: Extra = {}) => {
  const before = findBoard(db, 'garden', 'beds')
  return upsertBoard(db, {
    ...PLAN, stream: 'owner-stream', agent: 'owner-agent', session: 'owner-session', repo: 'owner/garden',
    repoRoot: '/owner/garden', rows, ...(before ? { expectedVersion: before.revision } : {}), ...extra,
  })
}
// the friend writes the same plan
const asFriend = (rows: Rows, extra: Extra = {}) => {
  const before = findBoard(db, 'garden', 'beds')
  return upsertBoard(db, {
    ...PLAN, stream: 'friend-stream', agent: 'friend-agent', session: 'friend-session', repo: 'friend/garden',
    repoRoot: '/friend/garden', person: friend, rows, ...(before ? { expectedVersion: before.revision } : {}), ...extra,
  })
}
// an existing step as an agent echoes it back in a whole-plan write
const keep = (label: string, extra: Partial<Rows[number]> = {}): Rows[number] => {
  const r = row(label)
  return { label, status: r.status, revision: r.revision, ...extra }
}

describe('a plan the owner made', () => {
  beforeEach(() => {
    asOwner([{ label: 'dig', status: 'tracked', note: 'beds first' }, { label: 'sow', status: 'missing' }])
  })

  it('the friend adds its own step; the owner steps keep their positions and the plan keeps its writer fields', () => {
    const before = board()
    const dig = row('dig')
    asFriend([{ label: 'water', status: 'tracked', note: 'every day' }])
    expect(labels()).toEqual(['dig@0', 'sow@1', 'water@2'])
    expect(row('water').person).toBe(friend)
    expect(row('dig').person).toBeNull()
    expect(row('dig').revision).toBe(dig.revision)
    const after = board()
    expect(after.person).toBeNull()
    for (const k of ['stream', 'agent', 'session', 'repo', 'issue_ref', 'head_repo', 'repo_root'] as const) {
      expect(after[k], k).toEqual(before[k])
    }
    expect(after.stream).toBe('owner-stream')
    expect(after.repo_root).toBe('/owner/garden')
    expect(after.revision).toBeGreaterThan(before.revision)
  })

  it('a friend write that changes no step leaves the plan revision alone', () => {
    asFriend([{ label: 'water', status: 'tracked' }])
    const revision = board().revision
    asFriend([keep('water')])
    expect(board().revision).toBe(revision)
  })

  it('a whole-plan write from the friend does not delete the owner steps', () => {
    asFriend([{ label: 'water', status: 'tracked' }])
    asFriend([keep('water')])
    expect(labels()).toEqual(['dig@0', 'sow@1', 'water@2'])
  })

  it('the friend may echo an owner step unchanged, with any revision, but not change it', () => {
    asFriend([{ label: 'dig', status: 'tracked', note: 'beds first', revision: 99 }, { label: 'water', status: 'tracked' }])
    expect(labels()).toEqual(['dig@0', 'sow@1', 'water@2'])
    expect(row('dig').revision).toBe(1)
    expect(() => asFriend([{ label: 'dig', status: 'done', note: 'beds first' }])).toThrow(NotYoursError)
    expect(() => asFriend([{ label: 'dig', status: 'tracked', note: 'mine now' }])).toThrow(NotYoursError)
    expect(row('dig').note).toBe('beds first')
  })

  it('a refused write leaves nothing behind', () => {
    expect(() => asFriend([{ label: 'water', status: 'tracked' }, { label: 'dig', status: 'done' }])).toThrow(NotYoursError)
    expect(labels()).toEqual(['dig@0', 'sow@1'])
  })

  it('each field the friend sends must equal the stored step', () => {
    asOwner([
      { label: 'dig', status: 'blocked', note: 'n', next_step: 'ns', action_owner: 'decision', impact: 'i', next_after: 'na',
        options: [{ label: 'A', detail: 'a' }, { label: 'B', detail: 'b' }], context: 'ctx', outcome: '',
        issue: { repo: 'owner/garden', number: 4 }, waits_on: ['sow'], revision: row('dig').revision },
      keep('sow'),
    ])
    const same = {
      label: 'dig', status: 'blocked' as const, note: 'n', next_step: 'ns', action_owner: 'decision' as const, impact: 'i',
      next_after: 'na', options: [{ label: 'A', detail: 'a' }, { label: 'B', detail: 'b' }], context: 'ctx', outcome: '',
      issue: { repo: 'Owner/Garden', number: 4 }, waits_on: ['sow'],
    }
    asFriend([same])
    const differs: Array<Record<string, unknown>> = [
      { next_step: 'x' }, { action_owner: 'task' }, { impact: 'x' }, { next_after: 'x' }, { context: 'x' }, { outcome: 'done it' },
      { options: [{ label: 'A', detail: 'a' }] }, { options: [] }, { issue: { repo: 'owner/garden', number: 5 } }, { issue: null },
      { waits_on: [] }, { waits_on: ['other'] }, { status: 'tracked' },
    ]
    for (const d of differs) {
      expect(() => asFriend([{ ...same, ...d } as Rows[number]]), JSON.stringify(d)).toThrow(NotYoursError)
    }
  })

  it('the step error names whose step it is', () => {
    let error: unknown
    try { asFriend([{ label: 'dig', status: 'done' }]) } catch (e) { error = e }
    expect(error).toBeInstanceOf(NotYoursError)
    expect((error as NotYoursError).owner).toBeNull()
    expect((error as Error).message).toBe("This step is the owner's. Leave it, or ask the owner.")
  })

  it('only the owner may change the pin; the friend may send the stored one', () => {
    asOwner([keep('dig'), keep('sow')], { issuePin: { repo: 'owner/garden', number: 7 } })
    asFriend([{ label: 'water', status: 'tracked' }], { issuePin: { repo: 'owner/garden', number: 7 } })
    expect(board().issue_pin_number).toBe(7)
    let error: unknown
    try { asFriend([keep('water')], { issuePin: { repo: 'owner/garden', number: 8 } }) } catch (e) { error = e }
    expect(error).toBeInstanceOf(NotYoursError)
    expect((error as NotYoursError).owner).toBeNull()
    expect((error as Error).message).toBe("This plan is the owner's.")
    expect(() => asFriend([{ label: 'water', status: 'tracked' }], { issuePin: null })).toThrow(NotYoursError)
    expect(board().issue_pin_number).toBe(7)
    asOwner([keep('dig'), { label: 'mulch', status: 'tracked' }], { issuePin: { repo: 'owner/garden', number: 9 } })
    expect(board().issue_pin_number).toBe(9)
  })
})

describe('whole-plan writes and positions', () => {
  it('the owner whole-plan write keeps the friend step, and one that sends it unchanged passes', () => {
    asOwner([{ label: 'dig', status: 'tracked' }])
    asFriend([{ label: 'water', status: 'tracked', note: 'daily' }])
    asOwner([keep('dig')])
    expect(labels()).toEqual(['dig@0', 'water@1'])
    asOwner([keep('dig'), { label: 'water', status: 'tracked', note: 'daily', revision: 42 }])
    expect(labels()).toEqual(['dig@0', 'water@1'])
    expect(row('water').revision).toBe(1)
  })

  it('the owner sending a changed friend step is refused with the friend name', () => {
    asOwner([{ label: 'dig', status: 'tracked' }])
    asFriend([{ label: 'water', status: 'tracked', note: 'daily' }])
    let error: unknown
    try { asOwner([keep('dig'), { label: 'water', status: 'tracked', note: 'weekly' }]) } catch (e) { error = e }
    expect(error).toBeInstanceOf(NotYoursError)
    expect((error as NotYoursError).owner).toBe(friend)
    expect((error as Error).message).toBe("This step is Friend's. Leave it, or ask Friend.")
    expect(row('water').note).toBe('daily')
  })

  it("the writer's rows fill the slots the other person's rows do not hold, in the order sent", () => {
    asOwner([{ label: 'a', status: 'tracked' }, { label: 'b', status: 'tracked' }])
    asFriend([{ label: 'f', status: 'tracked' }])
    expect(labels()).toEqual(['a@0', 'b@1', 'f@2'])
    // put the friend step in the middle: owner rewrites the order a, f, b
    db.prepare(`UPDATE board_rows SET position = CASE label WHEN 'a' THEN 0 WHEN 'f' THEN 1 ELSE 2 END`).run()
    asOwner([keep('b'), keep('a'), { label: 'c', status: 'tracked' }])
    expect(labels().sort()).toEqual(['a@2', 'b@0', 'c@3', 'f@1'].sort())
  })

  it('an echoed friend step is skipped when placing the owner rows', () => {
    asOwner([{ label: 'a', status: 'tracked' }])
    asFriend([{ label: 'f', status: 'tracked' }])
    asOwner([keep('a'), { label: 'f', status: 'tracked' }, { label: 'b', status: 'tracked' }])
    expect(labels()).toEqual(['a@0', 'f@1', 'b@2'])
  })

  it('a friend row that the friend omits is removed by the store', () => {
    asOwner([{ label: 'a', status: 'tracked' }])
    asFriend([{ label: 'f', status: 'tracked' }, { label: 'g', status: 'tracked' }])
    asFriend([keep('g')])
    expect(labels()).toEqual(['a@0', 'g@1'])
  })

  it('a plan the friend made belongs to the friend; the owner may add steps but never moves it', () => {
    asFriend([{ label: 'water', status: 'tracked' }])
    expect(board().person).toBe(friend)
    expect(board().stream).toBe('friend-stream')
    asOwner([{ label: 'dig', status: 'tracked' }])
    expect(board().person).toBe(friend)
    expect(board().stream).toBe('friend-stream')
    expect(board().session).toBe('friend-session')
    expect(board().repo_root).toBe('/friend/garden')
    expect(labels()).toEqual(['water@0', 'dig@1'])
    expect(row('dig').person).toBeNull()
    let error: unknown
    try { asOwner([keep('dig')], { issuePin: { repo: 'friend/garden', number: 1 } }) } catch (e) { error = e }
    expect((error as NotYoursError).owner).toBe(friend)
    expect((error as Error).message).toBe("This plan is Friend's.")
  })
})

describe('updateBoardRow and advanceBoardRow', () => {
  beforeEach(() => {
    asOwner([{ label: 'dig', status: 'tracked' }])
    asFriend([{ label: 'water', status: 'tracked' }])
  })
  const base = () => ({ ...PLAN, stream: 'friend-stream', agent: 'friend-agent', expectedBoardVersion: board().revision })

  it('the friend cannot update the owner step, and the owner cannot update the friend step', () => {
    expect(() => updateBoardRow(db, { ...base(), person: friend, label: 'dig', note: 'x', expectedRevision: row('dig').revision }))
      .toThrow("This step is the owner's. Leave it, or ask the owner.")
    expect(() => updateBoardRow(db, { ...base(), label: 'water', note: 'x', expectedRevision: row('water').revision }))
      .toThrow(NotYoursError)
    expect(row('dig').note).toBe('')
    expect(row('water').note).toBe('')
  })

  it('an update from the writer works and a new label becomes a step of the writer', () => {
    updateBoardRow(db, { ...base(), person: friend, label: 'water', note: 'x', expectedRevision: row('water').revision })
    expect(row('water').note).toBe('x')
    updateBoardRow(db, { ...base(), person: friend, label: 'mulch', status: 'tracked' })
    expect(row('mulch').person).toBe(friend)
    updateBoardRow(db, { ...base(), label: 'prune', status: 'tracked' })
    expect(row('prune').person).toBeNull()
  })

  it('a friend update leaves the plan writer fields as they were', () => {
    updateBoardRow(db, { ...base(), person: friend, repo: 'friend/garden', repoRoot: '/friend/garden', session: 'fs', label: 'mulch', status: 'tracked' })
    expect(board().stream).toBe('owner-stream')
    expect(board().agent).toBe('owner-agent')
    expect(board().repo).toBe('owner/garden')
    expect(board().session).toBe('owner-session')
  })

  it('advance refuses the other person step and works on your own', () => {
    const adv = (label: string, person?: string | null) => advanceBoardRow(db, {
      project: 'garden', title: 'beds', label, expectedBoardVersion: board().revision, expectedRevision: row(label).revision,
      note: 'n', next_step: 's', action_owner: 'decision', impact: 'i', ...(person !== undefined ? { person } : {}),
    })
    expect(() => adv('dig', friend)).toThrow("This step is the owner's. Leave it, or ask the owner.")
    expect(() => adv('water')).toThrow("This step is Friend's. Leave it, or ask Friend.")
    expect(adv('water', friend)).toMatchObject({ ok: true })
    expect(adv('dig')).toMatchObject({ ok: true })
  })
})

describe('archiveBoard', () => {
  it('the friend cannot archive the owner plan; the owner can archive any plan', () => {
    asOwner([{ label: 'dig', status: 'tracked' }])
    expect(() => archiveBoard(db, board().id, board().revision, friend)).toThrow("This plan is the owner's.")
    expect(board().status).toBe('active')
    expect(archiveBoard(db, board().id, board().revision)).toBe(true)
    expect(board().status).toBe('archived')
  })

  it('the friend may archive its own plan', () => {
    asFriend([{ label: 'water', status: 'tracked' }])
    expect(archiveBoard(db, board().id, board().revision, friend)).toBe(true)
    expect(board().status).toBe('archived')
  })

  it('the owner archives a plan of the friend, and the old call shape still archives', () => {
    asFriend([{ label: 'water', status: 'tracked' }])
    expect(archiveBoard(db, board().id, board().revision)).toBe(true)
    expect(board().status).toBe('archived')
  })
})

describe('cards', () => {
  const ask = (person: string | null, title: string) =>
    insertItem(db, { project: 'garden', stream: '', agent: 'claude', kind: 'question', title, person })

  it('answerItem and resolveItem refuse the other person card', () => {
    const mine = ask(null, 'owner asks')
    const theirs = ask(friend, 'friend asks')
    expect(answerItem(db, theirs, 'yes')).toEqual({ ok: false, reason: 'not_yours' })
    expect(answerItem(db, mine, 'yes', undefined, 'answer', { person: friend })).toEqual({ ok: false, reason: 'not_yours' })
    expect(resolveItem(db, theirs, 'done')).toEqual({ ok: false, reason: 'not_yours' })
    expect(resolveItem(db, mine, 'done', undefined, { person: friend })).toEqual({ ok: false, reason: 'not_yours' })
    expect(getItem(db, theirs)).toMatchObject({ status: 'open', reply: null })
    expect(getItem(db, mine)).toMatchObject({ status: 'open', reply: null })
  })

  it('a person answers and resolves its own card', () => {
    const mine = ask(null, 'owner asks')
    const theirs = ask(friend, 'friend asks')
    expect(answerItem(db, mine, 'yes')).toMatchObject({ ok: true })
    expect(answerItem(db, theirs, 'yes', undefined, 'answer', { person: friend })).toMatchObject({ ok: true })
    expect(resolveItem(db, mine, 'done')).toEqual({ ok: true })
    expect(resolveItem(db, theirs, 'done', undefined, { person: friend })).toEqual({ ok: true })
  })

  it('Acknowledge closes a friend’s hand-off: it is the human’s action, so the person does not gate it', () => {
    const handoff = insertItem(db, { project: 'garden', stream: '', agent: 'claude', kind: 'done', title: 'Beds dug', next_step: 'Check the beds.', person: friend })
    expect(getItem(db, handoff)).toMatchObject({ status: 'open', handoff: 1 })
    expect(acknowledgeHandoff(db, handoff)).toEqual({ ok: true })
    expect(getItem(db, handoff)).toMatchObject({ status: 'resolved', outcome: 'Acknowledged' })
  })

  it('a missing card is still not_found, not not_yours', () => {
    expect(answerItem(db, 'nope', 'yes', undefined, 'answer', { person: friend })).toEqual({ ok: false, reason: 'not_found' })
    expect(resolveItem(db, 'nope', 'x', undefined, { person: friend })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('listPending returns one person cards only', () => {
    const mine = ask(null, 'owner asks')
    const theirs = ask(friend, 'friend asks')
    expect(listPending(db, 'garden').map((i) => i.id)).toEqual([mine])
    expect(listPending(db, 'garden', { person: friend }).map((i) => i.id)).toEqual([theirs])
    expect(listPending(db, 'garden', { itemId: theirs }).map((i) => i.id)).toEqual([])
    expect(listPending(db, 'garden', { itemId: theirs, person: friend }).map((i) => i.id)).toEqual([theirs])
  })

  it('names a person with no stored name as another person', () => {
    const stranger = upsertPerson(db, 'stranger@example.com', null)
    const theirs = ask(stranger, 'stranger asks')
    expect(answerItem(db, theirs, 'yes')).toEqual({ ok: false, reason: 'not_yours' })
    asOwner([{ label: 'dig', status: 'tracked' }])
    asFriend([{ label: 'water', status: 'tracked' }], { person: stranger })
    expect(() => asOwner([keep('dig'), { label: 'water', status: 'done' }]))
      .toThrow("This step is another person's. Leave it, or ask another person.")
  })
})

describe('pending rows', () => {
  it('listPendingRows and listUnansweredBoardRows return one person steps only', () => {
    asOwner([{ label: 'mine', status: 'blocked', note: 'n', next_step: 's', action_owner: 'decision', impact: 'i',
      options: [{ label: 'a', detail: 'a' }, { label: 'b', detail: 'b' }] }])
    asFriend([{ label: 'theirs', status: 'blocked', note: 'n', next_step: 's', action_owner: 'decision', impact: 'i',
      options: [{ label: 'a', detail: 'a' }, { label: 'b', detail: 'b' }] }])
    expect(listPendingRows(db, 'garden').length).toBe(0) // nothing answered yet; blocked rows need an annotation to be pending
    db.prepare(`UPDATE board_rows SET annotation = 'yes', annotation_kind = 'answer', annotated_at = ?`).run(new Date().toISOString())
    expect(listPendingRows(db, 'garden').map((r) => r.label)).toEqual(['mine'])
    expect(listPendingRows(db, 'garden', { person: friend }).map((r) => r.label)).toEqual(['theirs'])
    db.prepare(`UPDATE board_rows SET annotation = NULL, annotation_kind = NULL, annotated_at = NULL`).run()
    expect(listUnansweredBoardRows(db, 'garden').map((r) => r.id)).toEqual([row('mine').id])
    expect(listUnansweredBoardRows(db, 'garden', { person: friend }).map((r) => r.id)).toEqual([row('theirs').id])
  })
})

describe('agents started before the update', () => {
  beforeEach(() => {
    asOwner([{ label: 'dig', status: 'tracked' }])
    asFriend([{ label: 'water', status: 'tracked' }])
  })

  it("a raw DELETE of the friend's step leaves it there", () => {
    db.prepare(`DELETE FROM board_rows WHERE id = ?`).run(row('water').id)
    expect(labels()).toEqual(['dig@0', 'water@1'])
    db.prepare(`DELETE FROM board_rows WHERE label = 'water'`).run()
    expect(labels()).toEqual(['dig@0', 'water@1'])
  })

  it("a raw DELETE of the owner's step still works", () => {
    db.prepare(`DELETE FROM board_rows WHERE id = ?`).run(row('dig').id)
    expect(labels()).toEqual(['water@1'])
  })

  it("the store's own delete removes the friend's step when the friend omits it", () => {
    asFriend([{ label: 'mulch', status: 'tracked' }])
    expect(labels()).toEqual(['dig@0', 'mulch@1'])
    expect(db.prepare(`SELECT COUNT(*) FROM board_rows WHERE label = 'water'`).pluck().get()).toBe(0)
  })

  it('a friend step the owner omits stays, and is still protected afterwards', () => {
    asOwner([keep('dig')])
    expect(labels()).toEqual(['dig@0', 'water@1'])
    expect(db.prepare(`SELECT removing FROM board_rows WHERE label = 'water'`).pluck().get()).toBeNull()
    db.prepare(`DELETE FROM board_rows WHERE label = 'water'`).run()
    expect(labels()).toEqual(['dig@0', 'water@1'])
  })
})
