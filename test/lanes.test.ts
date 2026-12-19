import { describe, expect, it } from 'vitest'
import {
  QUIET_MS, TRACE_MINUTES, buildLanes, isWorking, callTrace, linkedPlan, pinLaneOrder, sessionFocus, tracePath,
} from '../public/lanes.js'
import { attentionEntries, sortRail } from '../public/attention.js'
import type { Lane } from '../public/lanes.js'

const NOW = Date.parse('2026-10-28T20:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000

const session = (id: string, extra: Record<string, unknown> = {}) => ({
  session: id, project: 'alpha', stream: 'main', agent: 'copilot', doing: `Working on ${id}`, idle: false,
  started_at: ago(60 * MIN), updated_at: ago(0), last_call_at: ago(MIN), ...extra,
})
const lanesOf = (activity: ReturnType<typeof session>[], boards: any[] = [], items: any[] = []) =>
  buildLanes({
    activity,
    boards,
    asks: sortRail(attentionEntries(items, boards, NOW, activity.map((a) => a.session)), NOW),
    nowMs: NOW,
  })
const progress = (rows: Array<{ status: string }>) => {
  const counts: Record<string, number> = { done: 0, partial: 0, missing: 0, tracked: 0, na: 0, blocked: 0 }
  for (const row of rows) counts[row.status]! += 1
  return { ...counts, total: rows.length, countable: rows.length - counts.na!, fraction: 0 }
}
const plan = (id: string, updated: string, rows: any[], extra: Record<string, unknown> = {}) => ({
  id, project: 'alpha', stream: 'main', agent: 'copilot', title: `Plan ${id}`, updated_at: updated,
  rows: rows.map((row, i) => ({ id: `${id}-${i}`, label: `Step ${i}`, annotation: null, ...row })),
  progress: progress(rows), ...extra,
})

describe('lane model (#304)', () => {
  it('reads work from the claim and last_call_at, never from the updated_at heartbeat', () => {
    const model = lanesOf([
      session('calling'),
      session('first-call-pending', { last_call_at: null, started_at: ago(MIN) }),
      session('heartbeat-only', { last_call_at: ago(40 * MIN) }),
      session('never-called', { last_call_at: null, started_at: ago(40 * MIN) }),
      session('released', { idle: true, last_call_at: ago(0) }),
    ])
    expect(model.lanes.map((lane) => lane.session)).toEqual(['calling', 'first-call-pending'])
    expect(model.idle).toBe(3)
    // The heartbeat moving changes nothing.
    const heartbeat = lanesOf([session('calling', { updated_at: ago(29 * MIN) })])
    expect(heartbeat.lanes[0]!.sinceMs).toBe(MIN)
  })

  it('reads a claim as working past 30 minutes only while its claim_until has not passed (#724)', () => {
    const held = (until: number) => session('held', { last_call_at: ago(90 * MIN), claim_until: new Date(NOW + until).toISOString() })
    expect(isWorking(held(MIN), NOW)).toBe(true)
    expect(isWorking(held(-MIN), NOW)).toBe(false)
    expect(isWorking(session('held', { last_call_at: ago(90 * MIN), claim_until: 'soon' }), NOW)).toBe(false)
    expect(isWorking({ ...held(MIN), idle: true }, NOW)).toBe(false)
    expect(lanesOf([held(MIN)]).lanes.map((lane) => lane.session)).toEqual(['held'])
  })

  it('says quiet once a working lane has gone five minutes without a call', () => {
    expect(QUIET_MS).toBe(5 * MIN)
    const model = lanesOf([
      session('busy', { last_call_at: ago(QUIET_MS - 1000) }),
      session('quiet', { last_call_at: ago(12 * MIN) }),
    ])
    expect(model.lanes.map((lane) => [lane.session, lane.quiet, lane.sinceMs])).toEqual([
      ['busy', false, QUIET_MS - 1000],
      ['quiet', true, 12 * MIN],
    ])
  })

  it('joins the most recently updated active plan by project, branch and agent', () => {
    const boards = [
      plan('old', ago(30 * MIN), [{ status: 'done' }]),
      plan('new', ago(5 * MIN), [
        { status: 'done' }, { status: 'done' }, { status: 'partial' }, { status: 'blocked' },
        { status: 'blocked', annotation: 'answered' }, { status: 'blocked', snoozed_until: ago(-60 * MIN) },
        { status: 'missing' }, { status: 'tracked' }, { status: 'na' },
      ]),
      plan('other-branch', ago(0), [{ status: 'done' }], { stream: 'feature' }),
      plan('other-agent', ago(0), [{ status: 'done' }], { agent: 'claude-code' }),
      plan('other-project', ago(0), [{ status: 'done' }], { project: 'beta' }),
    ]
    const [lane] = lanesOf([session('s')], boards).lanes
    expect(lane!.plan).toEqual({
      id: 'new', title: 'Plan new', done: 2, countable: 8,
      // Only the row the attention predicate counts waits on you; answered and snoozed rows are to do.
      segments: { done: 2, partial: 1, waiting: 1, todo: 4 },
    })
    expect(lanesOf([session('s', { stream: 'elsewhere' })], boards).lanes[0]!.plan).toBeNull()
  })

  it('hands a lane its own asks in rail order, and its oldest as "waiting on you"', () => {
    const boards = [plan('p', ago(0), [{ status: 'blocked', action_started_at: ago(30 * MIN) }])]
    const items = [
      { id: 'mine-new', project: 'alpha', kind: 'question', status: 'open', title: 'Mine, new', session: 's', created_at: ago(10 * MIN) },
      { id: 'mine-old', project: 'alpha', kind: 'question', status: 'open', title: 'Mine, old', session: 's', created_at: ago(120 * MIN) },
      { id: 'theirs', project: 'alpha', kind: 'question', status: 'open', title: 'Theirs', session: 't', created_at: ago(300 * MIN) },
    ]
    const model = lanesOf([session('s'), session('t', { agent: 'claude-code' })], boards, items)
    const lane = model.lanes.find((l) => l.session === 's')!
    const ids = lane.asks.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id)
    expect(ids).toEqual(['mine-old', 'mine-new', 'p-0'])
    expect(lane.waiting).toEqual({ entry: lane.asks[0], ms: 120 * MIN })
    // the Now strip went with the lane chips (dashboard lanes design §3.1)
    expect(model).not.toHaveProperty('now')
    expect(model.lanes.find((l) => l.session === 't')!.asks).toHaveLength(1)
  })
})

describe('lane order and motion (#304, proposal §10)', () => {
  it('pins lane order between forced paints and appends new sessions', () => {
    const lanes = (...ids: string[]) => ids.map((id) => ({ session: id }))
    expect(pinLaneOrder([], lanes('a', 'b'))).toEqual(['a', 'b'])
    expect(pinLaneOrder(['a', 'b'], lanes('c', 'b', 'a'))).toEqual(['a', 'b', 'c'])
    expect(pinLaneOrder(['a', 'b', 'c'], lanes('c', 'a'))).toEqual(['a', 'c'])
  })

})

describe('the session-to-plan link in All (#787)', () => {
  const HUB = 'ab12cd34'
  it('never joins a session to the other Mac\'s plan', () => {
    const studioPlan = plan(`${HUB}_b1`, ago(MIN), [{ status: 'partial' }], { mac: HUB })
    const laptopPlan = plan('b2', ago(10 * MIN), [{ status: 'partial' }], { mac: 'this' })
    const laptop = session('s1', { mac: 'this' })
    const studio = session(`${HUB}_s2`, { mac: HUB })
    // the same project, branch and agent on both Macs: each session takes its own Mac's plan
    const both = [studioPlan, laptopPlan] as never
    expect(linkedPlan(laptop, both)?.id).toBe('b2')
    expect(linkedPlan(studio, both)?.id).toBe(`${HUB}_b1`)
    expect(linkedPlan(laptop, [studioPlan] as never)).toBeNull()
    // a hub row that arrived with mac 'this' is still the hub's, by its id
    expect(linkedPlan(session('s3', { mac: 'this' }), [{ ...studioPlan, mac: 'this' }] as never)).toBeNull()
    expect(lanesOf([laptop], [studioPlan]).lanes[0]!.plan).toBeNull()
  })
})

describe('heartbeat trace and the session-to-plan link (#306)', () => {
  const MINUTE = Math.floor(NOW / MIN)

  it('rolls the stored buckets to the clock: newest last, older ones shifted, expired ones gone', () => {
    expect(TRACE_MINUTES).toBe(30)
    const zeros = Array<number>(30).fill(0)
    expect(callTrace(session('s'), NOW)).toEqual(zeros)
    const stored = session('s', { calls: [3, 0, 1], calls_at: MINUTE })
    expect(callTrace(stored, NOW)).toEqual([...zeros.slice(3), 3, 0, 1])
    // two minutes on with no call, the same buckets sit two minutes back
    expect(callTrace(stored, NOW + 2 * MIN)).toEqual([...zeros.slice(5), 3, 0, 1, 0, 0])
    // a bucket that has left the window is dropped, and so is everything 30 minutes on
    expect(callTrace(stored, NOW + 28 * MIN)).toEqual([0, 1, ...zeros.slice(2)])
    expect(callTrace(stored, NOW + 30 * MIN)).toEqual(zeros)
    // a newest minute ahead of the clock counts as now; a malformed trace draws nothing
    expect(callTrace(session('s', { calls: [2], calls_at: MINUTE + 90 }), NOW)).toEqual([...zeros.slice(1), 2])
    expect(callTrace(session('s', { calls: 'x', calls_at: MINUTE }), NOW)).toEqual(zeros)
    expect(lanesOf([stored]).lanes[0]!.trace).toEqual(callTrace(stored, NOW))
  })

  it('draws bars scaled to the busiest minute, and nothing for an empty trace', () => {
    expect(tracePath(Array<number>(30).fill(0))).toBe('')
    const trace = [...Array<number>(27).fill(0), 4, 0, 1]
    expect(tracePath(trace)).toBe('M54 12v-12h1.5v12zM58 12v-3h1.5v3z')
    // a single call among many still shows
    expect(tracePath([...Array<number>(28).fill(0), 999, 1])).toBe('M56 12v-12h1.5v12zM58 12v-1h1.5v1z')
  })

  it('puts a plan on the lane its session stamped, ahead of the project, branch and agent join', () => {
    const boards = [
      plan('joined', ago(0), [{ status: 'done' }]),
      plan('stamped', ago(30 * MIN), [{ status: 'partial' }], { session: 's', stream: 'elsewhere', agent: 'claude-code' }),
      plan('stamped-older', ago(60 * MIN), [{ status: 'partial' }], { session: 's' }),
    ]
    expect(lanesOf([session('s')], boards).lanes[0]!.plan?.id).toBe('stamped')
    expect(lanesOf([session('t')], boards).lanes[0]!.plan?.id).toBe('joined')
  })

  it('never joins a plan another working session stamped; a stamp whose session is idle or gone joins as before', () => {
    const boards = [
      plan('theirs', ago(0), [{ status: 'done' }], { session: 'other' }),
      plan('older', ago(10 * MIN), [{ status: 'done' }]),
    ]
    const both = lanesOf([session('s'), session('other', { stream: 'feature' })], boards).lanes
    expect(both.find((lane) => lane.session === 's')!.plan?.id).toBe('older')
    expect(both.find((lane) => lane.session === 'other')!.plan?.id).toBe('theirs')
    // a plan an open but idle session stamped shows on the working lane on its branch
    expect(lanesOf([session('s'), session('other', { idle: true })], boards).lanes[0]!.plan?.id).toBe('theirs')
    // so does one stamped by a session whose claim went cold
    expect(lanesOf([session('s'), session('other', { last_call_at: ago(40 * MIN) })], boards).lanes[0]!.plan?.id).toBe('theirs')
    // once `other` is gone, its stamp no longer keeps the plan from the join
    expect(lanesOf([session('s')], boards).lanes[0]!.plan?.id).toBe('theirs')
  })
})

describe('quick filters and the session focus panel (#307)', () => {
  const two = () => lanesOf([
    session('a1'), session('b1', { project: 'beta', agent: 'claude-code' }), session('a2', { agent: 'claude-code' }),
  ]).lanes

  it("collects a session's plan, its newest item and its recent outcomes", () => {
    const board = plan('p', ago(MIN), [{ status: 'done', outcome: 'Merged' }])
    const [lane] = lanesOf([session('s')], [board]).lanes
    const items = [
      { id: 'old', session: 's', created_at: ago(9 * MIN) },
      { id: 'new', session: 's', created_at: ago(2 * MIN) },
      { id: 'other', session: 'x', created_at: ago(0) },
    ]
    const outcomes = [
      { kind: 'item', item: { id: 'o1', session: 'x' } },
      { kind: 'row', row: board.rows[0], board },
      { kind: 'item', item: { id: 'o2', session: 's' } },
    ]
    const focus = sessionFocus(lane!, { items, boards: [board], outcomes })
    expect(focus.board).toBe(board)
    expect(focus.source).toBe(board)
    expect(focus.outcomes.map((entry: any) => entry.item?.id ?? entry.row.id)).toEqual(['p-0', 'o2'])
    const [bare] = lanesOf([session('s')]).lanes
    expect(sessionFocus(bare!, { items, boards: [], outcomes }).source).toBe(items[1])
  })
})
