// #787 All view, PR 2: every hub id carries the hub's 8-hex id, and every merged record says which Mac holds it.
import { describe, expect, it } from 'vitest'
import { markThis, prefixActivity, prefixBoard, prefixChat, prefixId, prefixItem, prefixMessage, prefixSpan, splitId } from '../src/all-ids.js'
import { etagMatches } from '../src/http-tags.js'
import { ownStream } from '../public/people.js'

const HUB = 'ab12cd34'

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

const item = () => ({
  id: 'i-1', session: 's-1', relay_conn: 'c_0123', person: null, reply_by: null, annotation_by: null,
  project: 'garden', stream: 'main', agent: 'planter', title: 'Water?', kind: 'question', status: 'open',
  response_revision: 3, created_at: '2026-12-01T00:00:00.000Z',
})
const board = () => ({
  id: 'b-1', session: 's-2', person: null, project: 'garden', stream: 'main', agent: 'planter', title: 'Spring planting', revision: 7,
  rows: [
    { id: 'r-1', label: 'Dig', status: 'done', revision: 2, action_version: 1, position: 0, waits_on: [], person: null, handled_by: null },
    { id: 'r-2', label: 'Sow', status: 'blocked', revision: 4, action_version: 2, position: 1, waits_on: ['Dig'], person: null, handled_by: null },
  ],
  progress: { done: 1, countable: 2, fraction: 0.5 },
})
const brief = () => ({
  id: 'b-2', session: null, person: null, project: 'kitchen', stream: 'main', agent: 'cook', title: 'Old', revision: 1,
  rows: [{ id: 'r-9', label: 'Bake', status: 'done', issue_repo: null, issue_number: null, person: null }],
  progress: { done: 1, countable: 1, fraction: 1 }, omitted: { outcomes: 0, latest: null },
})
const activity = () => ({ session: 's-3', parent_session: 's-4', driven_launch: 'l-1', project: 'garden', agent: 'planter', host_session: 'h-1', machine: 'studio-host' })
const span = () => ({ id: 41, session: 's-5', project: 'garden', started_at: '2026-12-01T00:00:00.000Z' })
const message = () => ({ id: 'm-1', session: 's-6', revision: 2, text: 'hi', status: 'open', created_at: '2026-12-01T00:00:00.000Z' })

describe('hub ids carry the hub id (all-ids)', () => {
  it('prefixes every id the design lists, nested ones too', () => {
    const one = prefixItem(HUB, item())
    expect([one.id, one.session, one.relay_conn, one.mac]).toEqual([`${HUB}_i-1`, `${HUB}_s-1`, `${HUB}_c_0123`, HUB])
    expect(one.response_revision).toBe(3)

    const plan = prefixBoard(HUB, board())
    expect([plan.id, plan.session, plan.mac, plan.revision]).toEqual([`${HUB}_b-1`, `${HUB}_s-2`, HUB, 7])
    expect(plan.rows.map((row) => [row.id, row.mac, row.revision, row.action_version, row.position])).toEqual([
      [`${HUB}_r-1`, HUB, 2, 1, 0], [`${HUB}_r-2`, HUB, 4, 2, 1],
    ])
    expect(plan.rows[1]!.waits_on).toEqual(['Dig'])

    const archived = prefixBoard(HUB, brief())
    expect([archived.id, archived.session, archived.mac, archived.rows[0]!.id, archived.rows[0]!.mac]).toEqual([`${HUB}_b-2`, null, HUB, `${HUB}_r-9`, HUB])

    const row = prefixActivity(HUB, activity())
    expect([row.session, row.parent_session, row.driven_launch, row.host_session, row.machine, row.mac])
      .toEqual([`${HUB}_s-3`, `${HUB}_s-4`, `${HUB}_l-1`, 'h-1', 'studio-host', HUB])

    const piece = prefixSpan(HUB, span())
    expect([piece.id, piece.session, piece.mac]).toEqual([41, `${HUB}_s-5`, HUB])

    const sent = prefixMessage(HUB, message())
    expect([sent.id, sent.session, sent.revision, sent.mac]).toEqual([`${HUB}_m-1`, `${HUB}_s-6`, 2, HUB])
  })

  it('prefixes a chat\'s id and session and sets mac last', () => {
    const chat = { id: '0f1e2d3c-0000-4000-8000-000000000001', session: 's-7', tool: 'claude', mac: 'this', cwd: '/Users/owner/garden', project: 'garden', pr: null }
    const one = prefixChat(HUB, chat)
    expect([one.id, one.session, one.mac]).toEqual([`${HUB}_0f1e2d3c-0000-4000-8000-000000000001`, `${HUB}_s-7`, HUB])
    expect([one.cwd, one.project, one.pr, one.tool]).toEqual(['/Users/owner/garden', 'garden', null, 'claude'])
    // a chat with no live session has none to prefix, and none is made up
    const quiet = prefixChat(HUB, { id: 'c-2', tool: 'copilot' })
    expect(quiet).toEqual({ id: `${HUB}_c-2`, tool: 'copilot', mac: HUB })
    expect(Object.keys(prefixChat(HUB, chat)).at(-1)).toBe('mac')
  })

  it('leaves person ids as the hub wrote them', () => {
    const shared = prefixItem(HUB, { ...item(), person: 'p_0123456789abcdef', stream: 'p_0123456789abcdef/main', reply_by: 'p_0123456789abcdef' })
    expect(shared.person).toBe('p_0123456789abcdef')
    expect(shared.reply_by).toBe('p_0123456789abcdef')
    expect(shared.stream).toBe('p_0123456789abcdef/main')
    expect(ownStream(shared)).toBe('main')
    expect(prefixItem(HUB, item()).person).toBeNull()
    const plan = prefixBoard(HUB, { ...board(), rows: [{ ...board().rows[0]!, handled_by: 'p_0123456789abcdef' }] })
    expect(plan.rows[0]!.handled_by).toBe('p_0123456789abcdef')
  })

  it('overwrites a mac the hub sent', () => {
    const one = prefixItem(HUB, { ...item(), mac: 'this' })
    expect(one.mac).toBe(HUB)
    const plan = prefixBoard(HUB, { ...board(), mac: 'this', rows: [{ ...board().rows[0]!, mac: 'this' }] })
    expect(plan.mac).toBe(HUB)
    expect(plan.rows[0]!.mac).toBe(HUB)
  })

  it('marks the laptop\'s records, nested rows too, and keeps their ids', () => {
    const plan = markThis({ ...board(), mac: HUB, rows: [{ ...board().rows[0]!, mac: HUB }] })
    expect([plan.id, plan.mac, plan.rows[0]!.id, plan.rows[0]!.mac]).toEqual(['b-1', 'this', 'r-1', 'this'])
    expect(markThis(item())).toMatchObject({ id: 'i-1', session: 's-1', mac: 'this' })
  })

  it('splitId never reads a laptop id as prefixed', () => {
    for (const id of ['0f8fad5b-d9cb-469f-a165-70867728950e', 'ses_01HXABCDEF0123456789', 'p_0123456789abcdef', 'abcd1234-0000-4000-8000-000000000000', 'AB12CD34_x', 'ab12cd3_x', 'ab12cd34_', '']) {
      expect(splitId(id), id).toEqual({ mac: null, id })
    }
    expect(splitId('ab12cd34_x')).toEqual({ mac: 'ab12cd34', id: 'x' })
    expect(splitId(prefixId(HUB, '0f8fad5b-d9cb-469f-a165-70867728950e'))).toEqual({ mac: HUB, id: '0f8fad5b-d9cb-469f-a165-70867728950e' })
  })

  it('does not change the record it was given', () => {
    const records = deepFreeze({ item: item(), board: board(), brief: brief(), activity: activity(), span: span(), message: message() })
    expect(() => {
      prefixItem(HUB, records.item)
      prefixBoard(HUB, records.board)
      prefixBoard(HUB, records.brief)
      prefixActivity(HUB, records.activity)
      prefixSpan(HUB, records.span)
      prefixMessage(HUB, records.message)
      markThis(records.board)
    }).not.toThrow()
    expect(records.item.id).toBe('i-1')
    expect(records.board.rows[0]!.id).toBe('r-1')
  })
})

describe('one ETag matcher (http-tags)', () => {
  it('matches *, a comma list and a weak tag', () => {
    expect(etagMatches('*', '"a"')).toBe(true)
    expect(etagMatches('"b", W/"a"', '"a"')).toBe(true)
    expect(etagMatches(' "a" ', '"a"')).toBe(true)
    expect(etagMatches('"b"', '"a"')).toBe(false)
    expect(etagMatches(undefined, '"a"')).toBe(false)
  })
})
