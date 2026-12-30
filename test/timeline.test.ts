// Release 4 (T2): the launcher's agents picture draws one lane per working session from laneStretches. Pure: the
// spans, the sessions, the activity row and now go in; solid and quiet stretches in epoch ms come out.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BAND_H, HOME_GAP, HOME_ROWS, WINDOW_MS, buildLane, buildTimeline, childIsRunning, claimEnds, clockTime, describeTimeline, foldTight, graceMs, homeLineBudget, homeTimelineHeight, homeTimelineRoom, hourBand, hoverCard, laneStretches, lineForm, liveWords, pickHomeStage, sessionLog, solidMs, solidSegments } from '../public/timeline.js'
import { agentTimeSeries } from '../public/dash-tokens.js'
import { buildRelay } from '../public/relay.js'
import { sessionCards } from '../public/sessions.js'

const DAY = '2026-03-04'
const at = (hm: string): number => Date.parse(`${DAY}T${hm.length === 5 ? `${hm}:00` : hm}Z`)
const iso = (hm: string): string => new Date(at(hm)).toISOString()
const nowMs = at('15:00')

interface SpanIn {
  session: string
  agent: string
  started: string
  active: string | null
  ended?: string | null
  effective?: string | null
}

let nextId = 0
const span = ({ session, agent, started, active, ended = null, effective = null }: SpanIn) => ({
  id: ++nextId,
  session,
  project: 'garden',
  stream: null,
  agent,
  doing: 'Pick pears',
  started_at: iso(started),
  last_active_at: active ? iso(active) : null,
  ended_at: ended ? iso(ended) : null,
  effective_ended_at: effective ? iso(effective) : null,
})

const workedSpans = () => [
  span({ session: 's1', agent: 'claude-code', started: '14:12', active: '14:44', ended: '14:48' }),
  span({ session: 's2', agent: 'copilot', started: '13:50', active: '14:20', effective: '14:50' }),
  span({ session: 's1', agent: 'claude-code', started: '14:52', active: '14:56' }),
  span({ session: 'x9', agent: 'claude-code', started: '14:40', active: '14:59' }),
]

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner)
    Object.freeze(value)
  }
  return value
}

describe('laneStretches', () => {
  it('the worked example', () => {
    const spans = workedSpans()
    const out = laneStretches({ spans, sessions: ['s1', 's2'], row: { session: 's1', host_tool_at: iso('14:58:30') }, nowMs })
    expect(out).toMatchObject([
      { session: 's1', kind: 'solid', from: at('14:30'), to: at('14:44'), cut: true, live: false },
      { session: 's2', kind: 'quiet', from: at('14:30'), to: at('14:50'), cut: true, live: false },
      { session: 's1', kind: 'quiet', from: at('14:44'), to: at('14:48'), cut: true, live: false },
      { session: 's1', kind: 'solid', from: at('14:52'), to: at('15:00'), cut: false, live: true },
    ])
    expect(out).toHaveLength(4)
    expect(out[3]?.claim).toBe(`s1@${spans[2]?.started_at}`)
    expect(out[3]?.span).toBe(spans[2])
  })

  it('without the host\'s tool time the open claim goes quiet after 3 minutes', () => {
    const out = laneStretches({ spans: workedSpans(), sessions: ['s1', 's2'], row: null, nowMs })
    expect(out).toHaveLength(5)
    expect(out.slice(3)).toMatchObject([
      { session: 's1', kind: 'solid', from: at('14:52'), to: at('14:56'), cut: false, live: false },
      { session: 's1', kind: 'quiet', from: at('14:56'), to: at('15:00'), cut: false, live: true },
    ])
  })

  it('a held claim stays solid to now', () => {
    const out = laneStretches({ spans: workedSpans(), sessions: ['s1', 's2'], row: { session: 's1', claim_until: iso('15:05') }, nowMs })
    expect(out).toHaveLength(4)
    expect(out.at(-1)).toMatchObject({ session: 's1', kind: 'solid', from: at('14:52'), to: at('15:00'), live: true })
  })

  it('another session\'s row is ignored', () => {
    const row = { session: 's2', host_tool_at: iso('14:58:30'), claim_until: iso('15:05') }
    const spans = workedSpans()
    const out = laneStretches({ spans, sessions: ['s1', 's2'], row, nowMs })
    expect(out).toEqual(laneStretches({ spans, sessions: ['s1', 's2'], row: null, nowMs }))
    expect(out.slice(3)).toMatchObject([
      { session: 's1', kind: 'solid', from: at('14:52'), to: at('14:56') },
      { session: 's1', kind: 'quiet', from: at('14:56'), to: at('15:00'), live: true },
    ])
  })

  it('spans outside the window draw nothing', () => {
    const before = span({ session: 's1', agent: 'claude-code', started: '13:00', active: '14:05', ended: '14:10' })
    expect(laneStretches({ spans: [before], sessions: ['s1'], nowMs })).toEqual([])
    const after = span({ session: 's1', agent: 'claude-code', started: '15:01', active: '15:01' })
    expect(laneStretches({ spans: [after], sessions: ['s1'], nowMs })).toEqual([])
  })

  it('OpenCode stays solid for 10 minutes', () => {
    const fresh = span({ session: 's3', agent: 'opencode', started: '14:40', active: '14:55' })
    expect(laneStretches({ spans: [fresh], sessions: ['s3'], nowMs })).toMatchObject([
      { session: 's3', kind: 'solid', from: at('14:40'), to: at('15:00'), cut: false, live: true },
    ])
    const stale = span({ session: 's3', agent: 'opencode', started: '14:40', active: '14:49' })
    const out = laneStretches({ spans: [stale], sessions: ['s3'], nowMs })
    expect(out).toMatchObject([
      { session: 's3', kind: 'solid', from: at('14:40'), to: at('14:49'), live: false },
      { session: 's3', kind: 'quiet', from: at('14:49'), to: at('15:00'), live: true },
    ])
    expect(out).toHaveLength(2)
  })

  it('Copilot\'s host_tool_at keeps it solid', () => {
    const open = span({ session: 's2', agent: 'copilot', started: '14:40', active: '14:50' })
    const out = laneStretches({ spans: [open], sessions: ['s2'], row: { session: 's2', host_tool_at: iso('14:59') }, nowMs })
    expect(out).toMatchObject([{ session: 's2', kind: 'solid', from: at('14:40'), to: at('15:00'), live: true }])
    expect(out).toHaveLength(1)
  })

  it('two claims of one session are two claims', () => {
    const first = span({ session: 's1', agent: 'claude-code', started: '14:35', active: '14:40', ended: '14:41' })
    const second = span({ session: 's1', agent: 'claude-code', started: '14:50', active: '14:59' })
    const out = laneStretches({ spans: [first, second], sessions: ['s1'], nowMs })
    const claims = new Set(out.map((s) => s.claim))
    expect(claims).toEqual(new Set([`s1@${first.started_at}`, `s1@${second.started_at}`]))
  })

  it('null spans give nothing', () => {
    expect(laneStretches({ spans: null, sessions: ['s1'], nowMs })).toEqual([])
    expect(laneStretches({ spans: undefined, sessions: ['s1'], nowMs })).toEqual([])
  })

  it('inputs are not changed', () => {
    const spans = deepFreeze(workedSpans())
    const sessions = deepFreeze(['s1', 's2'])
    const row = deepFreeze({ session: 's1', host_tool_at: iso('14:58:30'), claim_until: iso('15:05') })
    const before = structuredClone({ spans, sessions, row })
    expect(() => laneStretches({ spans, sessions, row, nowMs })).not.toThrow()
    expect({ spans, sessions, row }).toEqual(before)
  })
})

describe('claimEnds: one solid rule for pills, the session header and charts (release 5, L2)', () => {
  const s1 = (active: string, more: Partial<SpanIn> = {}) => span({ session: 's1', agent: 'claude-code', started: '14:12', active, ...more })

  it('ends a closed claim solid at its last sign of life, with a tail to its end', () => {
    expect(claimEnds(s1('14:44', { ended: '14:48' }), { nowMs })).toEqual({ startMs: at('14:12'), solidEndMs: at('14:44'), tailEndMs: at('14:48'), live: false, held: false })
  })
  it('keeps a silence under the grace solid: 2 minutes for Claude Code', () => {
    expect(claimEnds(s1('14:46', { ended: '14:48' }), { nowMs })!.solidEndMs).toBe(at('14:48'))
  })
  it("ends an open claim at now, live, and its own row's tool use raises the last sign", () => {
    const open = span({ session: 's1', agent: 'claude-code', started: '14:52', active: '14:56' })
    expect(claimEnds(open, { nowMs })).toEqual({ startMs: at('14:52'), solidEndMs: at('14:56'), tailEndMs: nowMs, live: true, held: false })
    expect(claimEnds(open, { nowMs, row: { session: 's1', host_tool_at: iso('14:58') } })!.solidEndMs).toBe(nowMs)
    expect(claimEnds(open, { nowMs, row: { session: 'x9', host_tool_at: iso('14:59') } })!.solidEndMs).toBe(at('14:56'))
  })
  it("holds a claim solid to now while its row's claim_until is after now (L12)", () => {
    const open = span({ session: 's1', agent: 'claude-code', started: '14:20', active: '14:40' })
    expect(claimEnds(open, { nowMs, row: { session: 's1', claim_until: iso('15:30') } })).toEqual({ startMs: at('14:20'), solidEndMs: nowMs, tailEndMs: nowMs, live: true, held: true })
  })
  it('gives OpenCode 10 minutes of grace', () => {
    expect(claimEnds(span({ session: 'o1', agent: 'opencode', started: '14:20', active: '14:51' }), { nowMs })!.solidEndMs).toBe(nowMs)
    expect(claimEnds(span({ session: 'o1', agent: 'opencode', started: '14:20', active: '14:49' }), { nowMs })!.solidEndMs).toBe(at('14:49'))
  })
  it("ends an unlisted session's open claim 30 minutes after its last sign, never live", () => {
    expect(claimEnds(span({ session: 'g', agent: 'claude-code', started: '14:00', active: '14:10' }), { nowMs, listed: false }))
      .toEqual({ startMs: at('14:00'), solidEndMs: at('14:10'), tailEndMs: at('14:40'), live: false, held: false })
    expect(claimEnds(span({ session: 'g', agent: 'claude-code', started: '14:00', active: '14:45' }), { nowMs, listed: false })!.tailEndMs).toBe(nowMs)
  })
  it('reads effective_ended_at as the end', () => {
    expect(claimEnds(span({ session: 's2', agent: 'copilot', started: '13:50', active: '14:20', effective: '14:50' }), { nowMs })!.tailEndMs).toBe(at('14:50'))
  })
  it('ends a silence of exactly the grace solid at the last sign, and does not hold on a claim_until of now', () => {
    expect(claimEnds(s1('14:45', { ended: '14:48' }), { nowMs })!.solidEndMs).toBe(at('14:45'))
    const open = span({ session: 's1', agent: 'claude-code', started: '14:20', active: '14:40' })
    expect(claimEnds(open, { nowMs, row: { session: 's1', claim_until: iso('15:00') } })).toMatchObject({ solidEndMs: at('14:40'), held: false })
  })
  it('never puts the last sign before the start', () => {
    expect(claimEnds(span({ session: 's1', agent: 'claude-code', started: '14:40', active: '14:00', ended: '14:50' }), { nowMs }))
      .toEqual({ startMs: at('14:40'), solidEndMs: at('14:40'), tailEndMs: at('14:50'), live: false, held: false })
  })
  it('gives each tool its grace', () => {
    expect([graceMs('claude-code'), graceMs('copilot'), graceMs('opencode'), graceMs('something')]).toEqual([180_000, 180_000, 600_000, 600_000])
    expect(WINDOW_MS).toBe(1_800_000)
  })
})

describe('solidSegments', () => {
  it('is the solid piece, unclipped, or nothing', () => {
    expect(solidSegments(span({ session: 's1', agent: 'claude-code', started: '13:00', active: '14:44', ended: '14:48' }), { nowMs })).toEqual([{ from: at('13:00'), to: at('14:44') }])
    expect(solidSegments(span({ session: 's1', agent: 'claude-code', started: '14:50', active: '14:50', ended: '14:58' }), { nowMs })).toEqual([])
  })
  it('gives nothing for a claim that ends before it starts', () => {
    const inverted = span({ session: 's1', agent: 'claude-code', started: '14:50', active: '14:50', ended: '14:40' })
    expect(claimEnds(inverted, { nowMs })).toMatchObject({ solidEndMs: at('14:40'), tailEndMs: at('14:40') })
    expect(solidSegments(inverted, { nowMs })).toEqual([])
    expect(buildLane([inverted], { nowMs })).toEqual([])
  })
})

describe('childIsRunning (release 5, parity with src/store.ts)', () => {
  it("uses the server's words, character for character", () => {
    const words = (path: string) => /const CHILD_OVER = (\/.+\/i)/.exec(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))![1]
    expect(words('public/timeline.js')).toBe(words('src/store.ts'))
  })
  it('reads a helper as running unless its state starts with an ending word', () => {
    const c = (state?: string) => childIsRunning({ name: 'reader', doing: 'Reading', ...(state === undefined ? {} : { state }) })
    expect([c(), c(''), c('working'), c('doneish'), c('  Done: all four'), c('FAILED')]).toEqual([true, true, true, true, false, false])
  })
})

describe('buildLane: the sweep (release 5)', () => {
  const cc = (session: string, started: string, active: string, ended: string | null = null) => span({ session, agent: 'claude-code', started, active, ended })
  const shape = (pills: ReturnType<typeof buildLane>) => pills.map((p) => [p.key, p.from, p.solidTo, p.to])

  it('lets the later claim win a solid overlap: A, B, A', () => {
    const a = cc('s1', '14:30', '14:55', '14:55')
    const b = cc('s1', '14:40', '14:45', '14:45')
    expect(shape(buildLane([a, b], { nowMs }))).toEqual([
      [`s1@${iso('14:30')}:0`, at('14:30'), at('14:40'), at('14:40')],
      [`s1@${iso('14:40')}:0`, at('14:40'), at('14:45'), at('14:45')],
      [`s1@${iso('14:30')}:1`, at('14:45'), at('14:55'), at('14:55')],
    ])
    const pills = buildLane([a, b], { nowMs })
    expect([pills[0]!.claimSolidEnd, pills[0]!.claimEnd]).toEqual([at('14:55'), at('14:55')])
    expect(pills.map((p) => p.cut)).toEqual([false, false, false])
  })
  it('lets solid beat a tail', () => {
    const a = cc('s1', '14:20', '14:30', '14:50')
    const b = cc('s1', '14:35', '14:45', '14:45')
    expect(shape(buildLane([a, b], { nowMs }))).toEqual([
      [`s1@${iso('14:20')}:0`, at('14:30'), at('14:30'), at('14:35')],
      [`s1@${iso('14:35')}:0`, at('14:35'), at('14:45'), at('14:45')],
      [`s1@${iso('14:20')}:1`, at('14:45'), at('14:45'), at('14:50')],
    ])
  })
  it('clips to the window and marks a pill cut', () => {
    const [p] = buildLane([cc('s1', '14:00', '14:40', '14:40')], { nowMs })
    expect([p!.from, p!.solidTo, p!.to, p!.cut, p!.claimStart, p!.claimEnd]).toEqual([at('14:30'), at('14:40'), at('14:40'), true, at('14:00'), at('14:40')])
  })
  it('keeps the claim times unclipped on each pill (R4)', () => {
    const [p] = buildLane([cc('s1', '12:00', '12:00', '14:50')], { nowMs })
    expect([p!.from, p!.solidTo, p!.to, p!.claimSolidEnd, p!.claimEnd]).toEqual([at('14:30'), at('14:30'), at('14:50'), at('12:00'), at('14:50')])
  })
  it('does not mark cut a claim that starts at the window start', () => {
    const [p] = buildLane([cc('s1', '14:30', '14:40', '14:40')], { nowMs })
    expect([p!.from, p!.cut]).toEqual([at('14:30'), false])
  })
  it('clips to a window of the given length', () => {
    const [p] = buildLane([cc('s1', '14:00', '14:55', '14:55')], { nowMs, windowMs: 600_000 })
    expect([p!.from, p!.solidTo, p!.to, p!.cut]).toEqual([at('14:50'), at('14:55'), at('14:55'), true])
  })
  it('drops a tail under 60 seconds left in the window (L2)', () => {
    expect(buildLane([cc('s1', '13:50', '14:00', '14:30:30')], { nowMs })).toEqual([])
  })
  it('trims a short tail off a pill with a solid part, and keeps a tail of 60 seconds (L2)', () => {
    expect(shape(buildLane([cc('s1', '14:40', '14:50', '14:58'), cc('s1', '14:50:30', '14:59', '14:59')], { nowMs }))).toEqual([
      [`s1@${iso('14:40')}:0`, at('14:40'), at('14:50'), at('14:50')],
      [`s1@${iso('14:50:30')}:0`, at('14:50:30'), at('14:59'), at('14:59')],
    ])
    const [p] = buildLane([cc('s1', '13:50', '14:00', '14:31')], { nowMs })
    expect([p!.from, p!.solidTo, p!.to]).toEqual([at('14:30'), at('14:30'), at('14:31')])
  })
  it('starts the tail at the start when the last sign is earlier', () => {
    expect(shape(buildLane([cc('s1', '14:40', '14:00', '14:50')], { nowMs }))).toEqual([[`s1@${iso('14:40')}:0`, at('14:40'), at('14:40'), at('14:50')]])
  })
  it('marks live only the pill that reaches now', () => {
    const pills = buildLane([cc('s1', '14:40', '14:59'), cc('s1', '14:50', '14:55', '14:55')], { nowMs })
    expect(pills.map((p) => [p.key, p.from, p.to, p.live])).toEqual([
      [`s1@${iso('14:40')}:0`, at('14:40'), at('14:50'), false],
      [`s1@${iso('14:50')}:0`, at('14:50'), at('14:55'), false],
      [`s1@${iso('14:40')}:1`, at('14:55'), nowMs, true],
    ])
  })
  it("ends an unlisted session's open claim as a cold one, never live (R4)", () => {
    const pills = buildLane([cc('s1', '14:00', '14:10')], { nowMs, listed: () => false })
    expect(pills.map((p) => [p.from, p.solidTo, p.to, p.live, p.cut])).toEqual([[at('14:30'), at('14:30'), at('14:40'), false, true]])
  })
  it('marks the open claim live and held as claimEnds says', () => {
    const pills = buildLane([cc('s1', '14:52', '14:56')], { nowMs, rows: [{ session: 's1', claim_until: iso('15:30') }] })
    expect(pills.map((p) => [p.solidTo, p.to, p.live, p.held, p.doing])).toEqual([[nowMs, nowMs, true, true, 'Pick pears']])
  })
})

describe('buildTimeline: lanes, rails, marks and words (release 5)', () => {
  const t = (hm: string) => clockTime(at(hm))
  const rowOf = (session: string, more: Record<string, unknown> = {}) => ({ session, project: 'garden', agent: 'claude-code', doing: 'Weeding the beds', detail: '', last_call_at: iso('14:58'), ...more })
  const cardOf = (session: string, more: Record<string, unknown> = {}) => ({
    id: `session:${session}`, session, sessions: [session], project: 'garden', branch: 'main', agent: 'claude-code',
    base: 'working', place: 'main', asks: [], answered: [], unreported: false, children: [], line: 'Weeding the beds', row: rowOf(session), ...more,
  })
  const input = (more: Record<string, unknown> = {}) => ({ view: 'agents', nowMs, spans: [], cards: [], rows: [], items: [], messages: { open: [], closed: [] }, ...more }) as never
  const cc = (session: string, started: string, active: string, ended: string | null = null) => span({ session, agent: 'claude-code', started, active, ended })

  it("keeps clock times in the Mac's own form (L6)", () => {
    expect(clockTime(at('14:11'))).toBe(new Date(at('14:11')).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
  })

  it('draws a lane for a session with a claim in the window and counts the others quiet', () => {
    const g1 = cardOf('g1')
    const k1 = cardOf('k1', { project: 'kitchen', base: 'idle', row: rowOf('k1', { project: 'kitchen' }) })
    const d1 = cardOf('d1', { base: 'idle', place: 'dormant' })
    const w9 = cardOf('w9')
    const m = buildTimeline(input({ cards: [g1, k1, d1, w9], rows: [g1.row, k1.row, d1.row, w9.row], spans: [cc('g1', '14:12', '14:58')] }))
    expect([m.startMs, m.endMs, m.error, m.empty]).toEqual([at('14:30'), nowMs, false, false])
    expect(m.lanes.map((l) => [l.key, l.state, l.who, l.front, l.grey])).toEqual([['session:g1', 'working', 'garden · main', false, false]])
    expect(m.quiet).toEqual([{ session: 'k1', project: 'kitchen' }])
    expect(m.quietWord).toBe('1 quiet session')
  })

  it('with no lane says only that there was no agent work (L8)', () => {
    const k1 = cardOf('k1', { base: 'idle' })
    const m = buildTimeline(input({ cards: [k1], rows: [k1.row] }))
    expect([m.empty, m.lanes, m.quietWord]).toEqual([true, [], ''])
    expect(describeTimeline(m)).toBe('No agent work in the last 30 minutes')
  })

  it('says "more quiet" when a quiet session has a lane, and counts only countable sessions (V2)', () => {
    const cards = [cardOf('g1'), cardOf('a1', { base: 'idle' }), cardOf('k1', { base: 'idle' }), cardOf('p1', { base: 'idle' })]
    const spans = [cc('g1', '14:40', '14:59'), cc('a1', '14:35', '14:40', '14:40')]
    expect(buildTimeline(input({ cards, rows: cards.map((c) => c.row), spans })).quietWord).toBe('2 more quiet')
    expect(buildTimeline(input({ cards, rows: cards.map((c) => c.row), spans, countable: (c: { session: string }) => c.session !== 'p1' })).quietWord).toBe('1 more quiet')
  })

  it('runs a rail from an open ask to now and says the waiting line (L7)', () => {
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'a1', agent: 'copilot', created_at: iso('14:11'), status: 'open' }
    const a1 = cardOf('a1', { base: 'idle', agent: 'copilot', asks: [{ kind: 'item', item: ask }] })
    const stopped = buildTimeline(input({ cards: [a1], rows: [a1.row], items: [ask], spans: [span({ session: 'a1', agent: 'copilot', started: '14:00', active: '14:11', ended: '14:11' })] }))
    const lane = stopped.lanes[0]!
    expect(lane.state).toBe('waiting')
    expect(lane.rails).toEqual([{ ask: 'q1', title: 'Keep the old boxes?', askedAt: at('14:11'), from: at('14:30'), to: nowMs }])
    expect(lane.wait).toEqual({ text: `Stopped ${t('14:11')} to ask you`, since: '49m' })
    expect(hoverCard({ kind: 'rail', key: 'q1' }, lane, { nowMs })).toMatchObject({ dot: 'waits', kind: 'Waits on you', lines: [`Asked ${t('14:11')}, 49m ago.`], time: `open since ${t('14:11')} · 49m` })
    const working = buildTimeline(input({ cards: [a1], rows: [a1.row], items: [ask], spans: [span({ session: 'a1', agent: 'copilot', started: '14:00', active: '14:59' })] }))
    expect(working.lanes[0]!.wait).toEqual({ text: `Waiting on you since ${t('14:11')}`, since: '49m' })
    const earlier = buildTimeline(input({ cards: [a1], rows: [a1.row], items: [ask], spans: [span({ session: 'a1', agent: 'copilot', started: '13:40', active: '14:00', ended: '14:00' })] }))
    expect(earlier.lanes[0]!.wait).toEqual({ text: `Waiting on you since ${t('14:11')}`, since: '49m' })
  })

  it('gives a hook ask no rail and no lane', () => {
    const ask = { id: 'h1', kind: 'question', title: 'Allow the edit?', session: 'a1', agent: 'hook', created_at: iso('14:40'), status: 'open' }
    const a1 = cardOf('a1', { base: 'idle', asks: [{ kind: 'item', item: ask }] })
    const m = buildTimeline(input({ cards: [a1], rows: [a1.row], items: [ask] }))
    expect([m.lanes.length, m.quiet]).toEqual([0, [{ session: 'a1', project: 'garden' }]])
  })

  it('marks a done note and tells how a past claim ended', () => {
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso('14:48'), handoff: null, status: 'open' }
    const g1 = cardOf('g1', { base: 'idle' })
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], items: [done], spans: [cc('g1', '14:34', '14:47:30', '14:48')] })).lanes[0]!
    expect(lane.marks).toEqual([{ mark: 'done', id: 'd1', at: at('14:48'), title: 'Beds dug' }])
    const pill = lane.pills[0]!
    expect(pill.ending).toEqual({ kind: 'done', title: 'Beds dug', at: at('14:48') })
    expect(hoverCard({ kind: 'pill', key: pill.key }, lane, { nowMs, macLabel: 'This Mac' })).toEqual({
      dot: 'working', title: 'Pick pears', kind: 'Working', lines: [`Handed over “Beds dug” at ${t('14:48')}.`],
      time: `${t('14:34')} to ${t('14:48')} · 14m`, place: 'garden · main · This Mac',
    })
    expect(hoverCard({ kind: 'mark', key: `done@${at('14:48')}` }, lane, { nowMs })).toMatchObject({ dot: 'done', title: 'Beds dug', kind: 'Handed over', lines: [], time: t('14:48') })
  })

  it('marks an answered ask under a pill that kept working, worded for a guest (L13)', () => {
    const q = { id: 'q2', kind: 'question', title: 'Which shelf for the jars?', session: 'c1', agent: 'claude-code', created_at: iso('14:40'), reply: 'Top', replied_at: iso('14:43'), status: 'open' }
    const c1 = cardOf('c1')
    const base = { cards: [c1], rows: [c1.row], items: [q], spans: [cc('c1', '14:30', '14:59')] }
    const lane = buildTimeline(input(base)).lanes[0]!
    expect(lane.marks).toEqual([{ mark: 'answer', id: 'q2', from: at('14:40'), at: at('14:43'), title: 'Which shelf for the jars?', reply: 'Top', place: 'under' }])
    expect(sessionLog(lane, { nowMs }).find((r) => r.kind === 'answer')).toEqual({ kind: 'answer', label: 'You answered “Top”', time: t('14:43'), length: '', at: at('14:43') })
    const guest = buildTimeline(input({ ...base, guest: true })).lanes[0]!
    expect(sessionLog(guest, { nowMs, guest: true }).find((r) => r.kind === 'answer')!.label).toBe('Answered “Top”')
    const key = `answer@${at('14:43')}`
    expect(hoverCard({ kind: 'mark', key }, lane, { nowMs })).toMatchObject({
      dot: 'answer', title: 'Which shelf for the jars?', kind: 'Answered', lines: [`Asked you at ${t('14:40')}. You answered at ${t('14:43')}.`], time: `${t('14:40')} to ${t('14:43')} · 3m`,
    })
    expect(hoverCard({ kind: 'mark', key }, guest, { nowMs, guest: true })!.lines).toEqual(['Answered “Top”.'])
  })

  it('marks a message not picked up, which a guest never sees (L13)', () => {
    const msg = { id: 'm1', session: 'g1', text: 'Check the hose', status: 'open', created_at: iso('14:54'), delivered_at: null }
    const g1 = cardOf('g1', { row: rowOf('g1', { host_tool_at: iso('14:50') }) })
    const base = { cards: [g1], rows: [g1.row], messages: { open: [msg], closed: [] }, spans: [cc('g1', '14:30', '14:50')] }
    const lane = buildTimeline(input(base)).lanes[0]!
    expect(lane.marks).toEqual([{ mark: 'message', id: 'm1', at: at('14:54'), text: 'Check the hose' }])
    expect(hoverCard({ kind: 'mark', key: `message@${at('14:54')}` }, lane, { nowMs })).toMatchObject({ dot: 'message', title: 'Your message', kind: 'Not picked up', lines: ['Check the hose'], time: t('14:54') })
    expect(hoverCard({ kind: 'tail', key: lane.pills[0]!.key }, lane, { nowMs })!.lines).toEqual([
      `No Agent Inbox call or tool use since ${t('14:50')}.`, `Your message from ${t('14:54')} is not picked up yet.`,
    ])
    expect(sessionLog(lane, { nowMs }).find((r) => r.kind === 'message')).toEqual({ kind: 'message', label: 'Your message, not picked up yet', time: t('14:54'), length: '', at: at('14:54') })
    const guest = buildTimeline(input({ ...base, guest: true })).lanes[0]!
    expect(guest.marks).toEqual([])
    expect(sessionLog(guest, { nowMs, guest: true }).some((r) => r.kind === 'message')).toBe(false)
  })

  it('says "or tool use" only for the newest claim of a row with hook stamps (L4), and how long a claim went on (L5)', () => {
    const g1 = cardOf('g1', { row: rowOf('g1', { host_tool_at: iso('14:59') }) })
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], spans: [cc('g1', '13:00', '14:32', '14:38'), cc('g1', '14:45', '14:59')] })).lanes[0]!
    expect(hoverCard({ kind: 'tail', key: lane.pills[0]!.key }, lane, { nowMs })!.lines).toEqual([`No Agent Inbox call since ${t('14:32')}.`, 'The claim ended 6 minutes after that.'])
    const o1 = cardOf('o1', { agent: 'opencode', base: 'idle', row: rowOf('o1', { agent: 'opencode' }) })
    const held = buildTimeline(input({ cards: [o1], rows: [o1.row], spans: [span({ session: 'o1', agent: 'opencode', started: '11:00', active: '11:30', ended: '14:40' })] })).lanes[0]!
    expect(hoverCard({ kind: 'tail', key: held.pills[0]!.key }, held, { nowMs })).toMatchObject({
      lines: [`No Agent Inbox call since ${t('11:30')}.`, 'The claim ended 3h 10m after that.'], time: `${t('11:30')} to ${t('14:40')} · 3h 10m`,
    })
  })

  it("draws \"Task not reported\" from the turn's start to now", () => {
    const g1 = cardOf('g1', { unreported: true, row: rowOf('g1', { host_turn_at: iso('14:50'), host_idle_at: iso('14:40') }) })
    const pill = buildTimeline(input({ cards: [g1], rows: [g1.row] })).lanes[0]!.pills[0]!
    expect([pill.key, pill.label, pill.from, pill.solidTo, pill.to, pill.unreported]).toEqual(['unreported:g1', 'Task not reported', at('14:50'), nowMs, nowMs, true])
  })

  it('lets "Task not reported" cut an earlier claim where the turn starts (R23)', () => {
    const g1 = cardOf('g1', { unreported: true, row: rowOf('g1', { host_turn_at: iso('14:50') }) })
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], spans: [cc('g1', '14:40', '14:44', '14:56')] })).lanes[0]!
    expect(lane.pills.map((p) => [p.key, p.from, p.solidTo, p.to])).toEqual([
      [`g1@${iso('14:40')}:0`, at('14:40'), at('14:44'), at('14:50')], ['unreported:g1', at('14:50'), nowMs, nowMs],
    ])
  })

  it('keeps a held claim solid (L12) and counts running helpers', () => {
    const children = [{ name: 'a', doing: 'x', state: 'working' }, { name: 'b', doing: 'y', state: 'done' }, { name: 'c', doing: 'z' }]
    const g1 = cardOf('g1', { children, row: rowOf('g1', { claim_until: iso('15:30') }) })
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], spans: [cc('g1', '14:20', '14:40')] })).lanes[0]!
    expect([lane.pills[0]!.solidTo, lane.pills[0]!.held, lane.helpers]).toEqual([nowMs, true, 2])
  })

  it('puts the live line under the first working lane only', () => {
    const g1 = cardOf('g1', { row: rowOf('g1', { detail: 'Two beds left.', host_turn_at: iso('14:45'), host_idle_at: iso('14:30'), host_tool_at: iso('14:59:40') }) })
    const w1 = cardOf('w1', { project: 'workshop' })
    const m = buildTimeline(input({ cards: [w1, g1], rows: [g1.row, w1.row], spans: [cc('w1', '14:40', '14:59'), cc('g1', '14:50', '14:59')] }))
    expect(m.lanes.map((l) => [l.session, l.live])).toEqual([['g1', { sentence: 'Two beds left.', words: 'turn running 15m · last tool use just now' }], ['w1', null]])
    expect(m.lanes[0]!.turn).toBe('turn running 15m')
  })

  it("orders working, waiting, quiet, keeping the last paint's order inside a group", () => {
    const ask = { id: 'q1', kind: 'question', title: 'Keep?', session: 'a1', agent: 'copilot', created_at: iso('14:40'), status: 'open' }
    const cards = [cardOf('q1s', { session: 'q1s', base: 'idle' }), cardOf('a1', { base: 'idle', asks: [{ kind: 'item', item: ask }] }), cardOf('w1'), cardOf('w2')]
    const spans = [cc('q1s', '14:31', '14:35', '14:35'), cc('w1', '14:50', '14:59'), cc('w2', '14:40', '14:59')]
    const rows = cards.map((c) => c.row)
    expect(buildTimeline(input({ cards, rows, spans, items: [ask] })).lanes.map((l) => l.session)).toEqual(['w1', 'w2', 'a1', 'q1s'])
    expect(buildTimeline(input({ cards, rows, spans, items: [ask], order: ['session:w2', 'session:w1'] })).lanes.map((l) => l.session)).toEqual(['w2', 'w1', 'a1', 'q1s'])
  })

  it('never makes a launch lane the front lane, and keys it by its card (L14)', () => {
    const launch = cardOf('c7', { id: 'launch:7', session: null, sessions: ['c7'] })
    const m = buildTimeline(input({ cards: [launch], rows: [launch.row], spans: [cc('c7', '14:40', '14:59')] }))
    expect(m.lanes.map((l) => [l.key, l.front])).toEqual([['launch:7', false]])
  })

  it('marks the front lane only when one is given (L14)', () => {
    const g1 = cardOf('g1')
    const base = { cards: [g1], rows: [g1.row], spans: [cc('g1', '14:40', '14:59')] }
    expect(buildTimeline(input(base)).lanes[0]!.front).toBe(false)
    expect(buildTimeline(input({ ...base, frontSession: 'g1' })).lanes[0]!.front).toBe(true)
  })

  it('names the other Mac in All, on the lane and its card, and greys an offline one (V2)', () => {
    const g1 = cardOf('g1')
    const base = { cards: [g1], rows: [g1.row], spans: [cc('g1', '14:40', '14:59')], all: true, macName: () => 'studio' }
    const m = buildTimeline(input(base))
    const lane = m.lanes[0]!
    expect([lane.who, m.all, lane.grey]).toEqual(['garden · main · studio', true, false])
    expect(hoverCard({ kind: 'pill', key: lane.pills[0]!.key }, lane, { nowMs })!.place).toBe('garden · main · studio')
    const offline = buildTimeline(input({ ...base, grey: (r: { session: string }) => r.session === 'g1' }))
    expect([offline.lanes[0]!.grey, offline.key === m.key]).toEqual([true, false])
    expect(buildTimeline(input({ cards: [g1], rows: [g1.row], spans: [] })).all).toBe(false)
  })

  it("names a lane's Mac on its card as the lane does in All, and by its row's machine otherwise", () => {
    const g1 = cardOf('g1', { row: rowOf('g1', { machine: 'laptop' }) })
    const base = { cards: [g1], rows: [g1.row], spans: [cc('g1', '14:40', '14:59')] }
    const place = (m: ReturnType<typeof buildTimeline>) => hoverCard({ kind: 'pill', key: m.lanes[0]!.pills[0]!.key }, m.lanes[0]!, { nowMs, macLabel: 'This Mac' })!.place
    expect(place(buildTimeline(input({ ...base, all: true, macName: () => 'studio' })))).toBe('garden · main · studio')
    expect(place(buildTimeline(input(base)))).toBe('garden · main · laptop')
    const bare = cardOf('g1', { row: rowOf('g1') })
    expect(place(buildTimeline(input({ ...base, cards: [bare], rows: [bare.row] })))).toBe('garden · main · This Mac')
  })

  it('keys the model by its records and the minute only (L11)', () => {
    const g1 = cardOf('g1')
    const base = { cards: [g1], rows: [g1.row], spans: [cc('g1', '14:12', '14:58')] }
    const k = buildTimeline(input(base)).key
    expect(buildTimeline(input({ ...base, nowMs: nowMs + 50_000 })).key).toBe(k)
    expect(buildTimeline(input({ ...base, nowMs: nowMs + 60_000 })).key).not.toBe(k)
    expect(buildTimeline(input({ ...base, rows: [rowOf('g1', { host_tool_at: iso('14:59') })] })).key).not.toBe(k)
    expect(buildTimeline(input({ cards: [g1], spans: null, historyError: true })).key).not.toBe(buildTimeline(input({ cards: [g1], spans: [] })).key)
  })

  it("keys Agents by its own lanes' records only, and reads no claim that ended before it could be drawn (L11)", () => {
    const g1 = cardOf('g1')
    const base = { cards: [g1], rows: [g1.row], spans: [cc('g1', '14:12', '14:58')] }
    const m = buildTimeline(input(base))
    // another project's session, which the lens leaves out of the cards and spans
    const other = { rows: [g1.row, rowOf('k9', { project: 'kitchen', last_call_at: iso('14:59') })], items: [{ id: 'n9', kind: 'note', title: 'Shelves', session: 'k9', created_at: iso('14:59'), status: 'open' }], messages: { open: [{ id: 'm9', session: 'k9', text: 'Hi', status: 'open', created_at: iso('14:59'), delivered_at: null }], closed: [] } }
    expect(buildTimeline(input({ ...base, ...other })).key).toBe(m.key)
    // claims of the lane's own session that ended days ago draw nothing and leave the key as it was
    const old = [cc('g1', '09:00', '09:30', '09:30'), cc('g1', '10:00', '10:30', '10:30')].map((s) => ({ ...s, started_at: s.started_at.replace('03-04', '02-20'), last_active_at: s.last_active_at!.replace('03-04', '02-20'), ended_at: s.ended_at!.replace('03-04', '02-20') }))
    const withOld = buildTimeline(input({ ...base, spans: [...old, ...base.spans] }))
    expect([withOld.key, withOld.lanes]).toEqual([m.key, m.lanes])
  })

  it('keys the model by every record that can redraw within the minute (L11)', () => {
    const ask = { id: 'q1', kind: 'question', title: 'Keep?', session: 'g1', agent: 'claude-code', created_at: iso('14:40'), status: 'open' }
    const msg = { id: 'm1', session: 'g1', text: 'Check the hose', status: 'open', created_at: iso('14:54'), delivered_at: null }
    const child = { name: 'a', doing: 'x', state: 'working' }
    const g1 = cardOf('g1', { asks: [{ kind: 'item', item: ask }], children: [child] })
    const base = { cards: [g1], rows: [g1.row], items: [ask], messages: { open: [msg], closed: [] }, spans: [cc('g1', '14:12', '14:58')] }
    const k = buildTimeline(input(base)).key
    const changed = [
      { items: [{ ...ask, reply: 'Yes', replied_at: iso('14:59') }] },
      { messages: { open: [{ ...msg, delivered_at: iso('14:59') }], closed: [] } },
      { cards: [{ ...g1, asks: [] }] },
      { cards: [{ ...g1, answered: [{ kind: 'item', item: ask }] }] },
      { cards: [{ ...g1, children: [{ ...child, state: 'done' }] }] },
      { rows: [rowOf('g1', { claim_until: iso('15:30') })] },
    ]
    for (const more of changed) expect(buildTimeline(input({ ...base, ...more })).key, JSON.stringify(Object.keys(more))).not.toBe(k)
  })

  it('counts solid time for the session header and describes the picture once (L15, K6)', () => {
    const g1 = cardOf('g1')
    const spans = [cc('g1', '14:34', '14:48', '14:48'), cc('g1', '14:52', '14:59')]
    const page = buildTimeline(input({ view: 'session', cards: [g1], rows: [g1.row], spans }))
    expect(solidMs(page.lanes[0]!)).toBe(22 * 60_000)
    expect(describeTimeline(page)).toBe('Last 30 minutes. Working 22m of the last 30m.')
    expect(describeTimeline(buildTimeline(input({ cards: [g1], rows: [g1.row], spans })))).toBe('Last 30 minutes: 1 working, 0 waiting on you, 0 quiet.')
  })

  it('says History unavailable when history failed', () => {
    const m = buildTimeline(input({ spans: null, historyError: true, cards: [cardOf('g1')] }))
    expect([m.error, m.lanes, describeTimeline(m)]).toEqual([true, [], 'History unavailable'])
  })

  it('logs newest first, and names the last task when nothing is in the window', () => {
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso('14:48'), handoff: null, status: 'open' }
    const ask = { id: 'q1', kind: 'question', title: 'Water the roses?', session: 'g1', agent: 'claude-code', created_at: iso('14:52'), status: 'open' }
    const g1 = cardOf('g1', { base: 'idle', asks: [{ kind: 'item', item: ask }] })
    const lane = buildTimeline(input({ view: 'session', cards: [g1], rows: [g1.row], items: [done, ask], spans: [cc('g1', '14:34', '14:48', '14:48')] })).lanes[0]!
    expect(sessionLog(lane, { nowMs }).map((r) => [r.kind, r.label, r.time, r.length])).toEqual([
      ['ask', 'Water the roses?', t('14:52'), 'still open'], ['done', 'Handed over “Beds dug”', t('14:48'), ''], ['solid', 'Pick pears', t('14:34'), '14m'],
    ])
    const tail = buildTimeline(input({ view: 'session', cards: [g1], rows: [g1.row], spans: [cc('g1', '14:00', '14:20', '14:45')] })).lanes[0]!
    expect(sessionLog(tail, { nowMs }).find((r) => r.kind === 'tail')).toEqual({ kind: 'tail', label: 'No sign of life', time: t('14:20'), length: '25m', at: at('14:20') })
    expect(sessionLog(tail, { nowMs }).find((r) => r.kind === 'solid')).toEqual({ kind: 'solid', label: 'Pick pears', time: t('14:00'), length: '20m', at: at('14:00') })
    const empty = buildTimeline(input({ view: 'session', cards: [cardOf('k1', { base: 'idle' })], rows: [rowOf('k1')] })).lanes[0]!
    expect(sessionLog(empty, { nowMs })).toEqual([{ kind: 'empty', label: 'Nothing in the last 30 minutes. Its last task: “Weeding the beds”', time: '', length: '', at: nowMs }])
  })

  it('waits from the oldest rail, and counts the waiting lanes in the description (L7, K6)', () => {
    const ask = (id: string, hm: string) => ({ id, kind: 'question', title: 'Keep?', session: 'a1', agent: 'copilot', created_at: iso(hm), status: 'open' })
    const asks = [ask('q2', '14:40'), ask('q1', '14:11')]
    const a1 = cardOf('a1', { base: 'idle', agent: 'copilot', asks: asks.map((item) => ({ kind: 'item', item })) })
    const k1 = cardOf('k1', { base: 'idle' })
    const m = buildTimeline(input({ cards: [a1, k1], rows: [a1.row, k1.row], items: asks, spans: [cc('a1', '14:50', '14:59'), cc('k1', '14:31', '14:35', '14:35')] }))
    expect(m.lanes[0]!.wait).toEqual({ text: `Waiting on you since ${t('14:11')}`, since: '49m' })
    expect(describeTimeline(m)).toBe('Last 30 minutes: 0 working, 1 waiting on you, 1 quiet.')
  })

  it('leaves "Task not reported" out of the solid time, and starts it at the last tool use after an idle turn (L15, R23)', () => {
    const g1 = cardOf('g1', { unreported: true, row: rowOf('g1', { host_turn_at: iso('14:40'), host_idle_at: iso('14:45'), host_tool_at: iso('14:50') }) })
    const lane = buildTimeline(input({ view: 'session', cards: [g1], rows: [g1.row], spans: [cc('g1', '14:31', '14:35', '14:35')] })).lanes[0]!
    expect(lane.pills.map((p) => [p.from, p.unreported ?? false])).toEqual([[at('14:31'), false], [at('14:50'), true]])
    expect(solidMs(lane)).toBe(4 * 60_000)
  })

  it('marks an answer in the gap when no solid claim covered the wait, and takes answers from the card', () => {
    const q = { id: 'q2', kind: 'question', title: 'Which shelf?', session: 'c1', agent: 'claude-code', created_at: iso('14:36'), reply: 'Top', replied_at: iso('14:45'), status: 'resolved' }
    const c1 = cardOf('c1', { base: 'idle', answered: [{ kind: 'item', item: q }] })
    const lane = buildTimeline(input({ cards: [c1], rows: [c1.row], items: [], spans: [cc('c1', '14:30', '14:35', '14:35')] })).lanes[0]!
    expect(lane.marks.map((mk) => [mk.mark, mk.id, 'place' in mk ? mk.place : null])).toEqual([['answer', 'q2', 'gap']])
  })

  it('says how a claim ended with a question asked within a minute of its end, and nothing later', () => {
    const q = (hm: string) => ({ id: 'q3', kind: 'question', title: 'Water the roses?', session: 'g1', agent: 'claude-code', created_at: iso(hm), status: 'open' })
    const g1 = cardOf('g1', { base: 'idle' })
    const laneAt = (hm: string) => buildTimeline(input({ cards: [g1], rows: [g1.row], items: [q(hm)], spans: [cc('g1', '14:34', '14:47:30', '14:48')] })).lanes[0]!
    const lane = laneAt('14:48:30')
    expect(hoverCard({ kind: 'pill', key: lane.pills[0]!.key }, lane, { nowMs })!.lines).toEqual([`Asked “Water the roses?” at ${clockTime(at('14:48:30'))}.`])
    expect(laneAt('14:51').pills[0]!.ending).toBeNull()
  })

  it('marks no done note handed off, or before the window, and no message already picked up', () => {
    const done = (id: string, hm: string, handoff: number | null) => ({ id, kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso(hm), handoff, status: 'open' })
    const msg = { id: 'm1', session: 'g1', text: 'Check the hose', status: 'open', created_at: iso('14:54'), delivered_at: iso('14:55') }
    const g1 = cardOf('g1')
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], items: [done('d1', '14:45', 1), done('d2', '14:20', null), done('d3', '14:50', null)], messages: { open: [msg], closed: [] }, spans: [cc('g1', '14:40', '14:59')] })).lanes[0]!
    expect(lane.marks.map((mk) => [mk.mark, mk.id])).toEqual([['done', 'd3']])
  })

  it('draws a lane for a session no card lists, none for a closed card, and greys a lane only by its row (V2)', () => {
    const gone = cardOf('c9', { place: 'closed', base: 'idle' })
    const bare = cardOf('b1', { row: null })
    const spans = [cc('x9', '14:40', '14:50', '14:50'), cc('c9', '14:40', '14:50', '14:50'), cc('b1', '14:40', '14:59')]
    const m = buildTimeline(input({ cards: [gone, bare], rows: [], spans, all: true, grey: () => true }))
    expect(m.lanes.map((l) => [l.key, l.grey])).toEqual([['session:b1', false], ['span:x9', true]])
  })

  it('never says a time below zero when the clock is set back 5 minutes, and keeps a rail inside the window', () => {
    const back = at('14:55')
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'a1', agent: 'claude-code', created_at: iso('14:58'), status: 'open' }
    const a1 = cardOf('a1', { base: 'idle', asks: [{ kind: 'item', item: ask }] })
    const lane = buildTimeline(input({ nowMs: back, cards: [a1], rows: [a1.row], items: [ask], spans: [cc('a1', '14:40', '14:50', '14:50')] })).lanes[0]!
    expect(lane.rails.map((r) => [r.from, r.to])).toEqual([[back, back]])
    expect(lane.wait).toEqual({ text: `Waiting on you since ${t('14:58')}`, since: '0m' })
    expect(hoverCard({ kind: 'rail', key: 'q1' }, lane, { nowMs: back })).toMatchObject({ lines: [`Asked ${t('14:58')}, 0m ago.`], time: `open since ${t('14:58')} · 0m` })
    expect(liveWords({ session: 'g1', agent: 'claude-code', host_turn_at: iso('14:58'), host_tool_at: iso('14:58') } as never, back)).toEqual({ turn: 'turn running 0m', last: 'last tool use just now' })
  })

  it('logs a withdrawn message only when it was picked up, and the tail card names only an open one (L13)', () => {
    const msg = (id: string, more: Record<string, unknown>) => ({ id, session: 'g1', text: 'Check the hose', status: 'open', created_at: iso('14:54'), delivered_at: null, ...more })
    const withdrawn = msg('m1', { status: 'withdrawn', closed_at: iso('14:55') })
    const late = msg('m2', { status: 'withdrawn', created_at: iso('14:52'), delivered_at: iso('14:53'), closed_at: iso('14:56') })
    const g1 = cardOf('g1', { row: rowOf('g1', { host_tool_at: iso('14:50') }) })
    const lane = buildTimeline(input({ cards: [g1], rows: [g1.row], messages: { open: [], closed: [withdrawn, late] }, spans: [cc('g1', '14:30', '14:50')] })).lanes[0]!
    expect(lane.marks).toEqual([])
    expect(sessionLog(lane, { nowMs }).filter((r) => r.kind === 'message').map((r) => r.label)).toEqual([`Your message, picked up ${t('14:53')}`])
    expect(hoverCard({ kind: 'tail', key: lane.pills[0]!.key }, lane, { nowMs })!.lines).toEqual([`No Agent Inbox call or tool use since ${t('14:50')}.`])
  })
})

describe('liveWords (design 5)', () => {
  it('says the turn and the last tool use for Claude Code and Copilot', () => {
    expect(liveWords({ session: 'g1', agent: 'claude-code', host_turn_at: iso('14:45'), host_idle_at: iso('14:30'), host_tool_at: iso('14:59:40') } as never, nowMs)).toEqual({ turn: 'turn running 15m', last: 'last tool use just now' })
    expect(liveWords({ session: 'k1', agent: 'copilot', host_turn_at: iso('14:20'), host_idle_at: iso('14:30'), host_tool_at: iso('14:57') } as never, nowMs)).toEqual({ turn: 'no turn running', last: 'last tool use 3m ago' })
  })
  it('says the last Agent Inbox call for OpenCode and for a row with no hook stamps', () => {
    expect(liveWords({ session: 'o1', agent: 'opencode', last_call_at: iso('14:59') } as never, nowMs)).toEqual({ turn: null, last: 'last Agent Inbox call 1m ago' })
    expect(liveWords({ session: 'g1', agent: 'claude-code', last_call_at: iso('14:59:30') } as never, nowMs)).toEqual({ turn: null, last: 'last Agent Inbox call just now' })
  })
})

describe('buildTimeline: the edges the plan leaves open (release 5)', () => {
  const card = (more: Record<string, unknown> = {}) => ({
    id: 'session:g1', session: 'g1', sessions: ['g1'], project: 'garden', branch: '', agent: 'claude-code', base: 'working', place: 'main',
    asks: [], answered: [], unreported: true, children: [], row: { session: 'g1', agent: 'claude-code', host_turn_at: iso('13:10') }, ...more,
  })
  const input = (g1: ReturnType<typeof card>) => ({ view: 'agents', nowMs, spans: [], cards: [g1], rows: [g1.row], items: [], messages: null }) as never

  it('cuts "Task not reported" at the window when its turn began before it, and times it from the turn', () => {
    const lane = buildTimeline(input(card())).lanes[0]!
    const pill = lane.pills[0]!
    expect([pill.from, pill.cut, pill.claimStart, lane.who]).toEqual([at('14:30'), true, at('13:10'), 'garden'])
    expect(hoverCard({ kind: 'pill', key: pill.key }, lane, { nowMs })!.time).toBe(`since ${clockTime(at('13:10'))} · 1h 50m so far`)
  })

  it('gives no card for a key the lane no longer holds', () => {
    const lane = buildTimeline(input(card())).lanes[0]!
    expect([hoverCard({ kind: 'pill', key: 'gone' }, lane, { nowMs }), hoverCard({ kind: 'mark', key: 'done@1' }, lane, { nowMs })]).toEqual([null, null])
  })
})

describe('Home’s timeline: heights and stages (release 6)', () => {
  let n = 0
  const lane = (state: 'working' | 'waiting' | 'quiet', extra: { tall?: boolean; live?: unknown } = {}) => ({ key: `${state}-${++n}`, state, tall: false, live: null, ...extra })
  // the mockup's five lanes: the first working lane carries the live line, the waiting lane an open rail (6 px taller)
  const five = () => [lane('working', { live: { sentence: 'Weeding the beds' } }), lane('working'), lane('waiting', { tall: true }), lane('quiet'), lane('quiet')]
  const pick = (room: number, extra: Partial<Parameters<typeof pickHomeStage>[0]> = {}) =>
    pickHomeStage({ room, lanes: five(), width: 1440, calm: false, canBand: true, previous: null, loosen: true, ...extra })

  it('pins the rows and the band', () => {
    expect(HOME_ROWS).toEqual({ full: 26, tight: 24, tall: 6, live: 20, head: 36, headTight: 30, line: 24, empty: 26, axis: 20, lineNarrow: 36 })
    expect(BAND_H).toBe(74)
  })

  it('takes row 1 and the gap off Home’s room (H2, U9)', () => {
    expect(HOME_GAP).toEqual({ wide: 32, narrow: 12 })
    const parts = { listTop: 120, slot: 40, undo: 60, compact: 0, foot: 0, endPad: 40, gap: 32 }
    expect(homeTimelineRoom(900, { ...parts, askHeight: 400 })).toBe(208)
    expect(homeTimelineRoom(900, { ...parts, askHeight: 640 })).toBe(0)
  })

  it('gives the mockup’s heights: Full 192 and Tight 128 for five lanes, one tall (H3)', () => {
    const lanes = five()
    expect(homeTimelineHeight({ lanes, stage: 'full', band: false, live: false })).toBe(192)
    expect(homeTimelineHeight({ lanes, stage: 'full', band: false, live: true })).toBe(212)
    expect(homeTimelineHeight({ lanes, stage: 'full', band: true, live: true })).toBe(286)
    expect(homeTimelineHeight({ lanes, stage: 'tight', band: false, live: false })).toBe(128)
    expect(homeTimelineHeight({ lanes, stage: 'line', band: false, live: false })).toBe(24)
    expect(homeTimelineHeight({ lanes, stage: 'line', band: false, live: false, narrow: true })).toBe(36)
    expect(homeTimelineHeight({ lanes, stage: 'gone', band: true, live: true })).toBe(0)
  })

  it('gives no lanes the head and the 26 px empty line (H4)', () => {
    expect(homeTimelineHeight({ lanes: [], stage: 'full', band: false, live: false })).toBe(62)
    expect(homeTimelineHeight({ lanes: [], stage: 'full', band: true, live: false })).toBe(136)
    expect(homeTimelineHeight({ lanes: [], stage: 'line', band: false, live: false })).toBe(24)
  })

  it('picks the first stage that fits the room, in H2’s order', () => {
    expect([286, 285, 212, 211, 192, 191, 128, 127, 24, 23].map((room) => pick(room))).toEqual([
      { stage: 'full', band: true, live: true },
      { stage: 'full', band: false, live: true },
      { stage: 'full', band: false, live: true },
      { stage: 'full', band: false, live: false },
      { stage: 'full', band: false, live: false },
      { stage: 'tight', band: false, live: false },
      { stage: 'tight', band: false, live: false },
      { stage: 'line', band: false, live: false },
      { stage: 'line', band: false, live: false },
      { stage: 'gone', band: false, live: false },
    ])
  })

  it('never offers the band where it may not show (H5) nor a live line with no working lane', () => {
    expect(pick(900, { canBand: false })).toEqual({ stage: 'full', band: false, live: true })
    const resting = [lane('waiting'), lane('quiet')]
    expect(pickHomeStage({ room: 900, lanes: resting, width: 1440, calm: false, canBand: false, previous: null, loosen: true }))
      .toEqual({ stage: 'full', band: false, live: false })
  })

  it('starts at one line at 1180 or narrower (L4)', () => {
    expect(pick(900, { width: 1180 })).toEqual({ stage: 'line', band: false, live: false })
    expect(pick(36, { width: 1180 })).toEqual({ stage: 'line', band: false, live: false })
    expect(pick(35, { width: 1180 })).toEqual({ stage: 'gone', band: false, live: false })
    expect(pick(900, { width: 1181 })).toEqual({ stage: 'full', band: true, live: true })
  })

  it('lets a paint tighten but never loosen; a refit (coming back to Home, a resize, a new row 1) may (H2, T24)', () => {
    const tight = { stage: 'tight', band: false, live: false } as const
    expect(pick(900, { previous: tight, loosen: false })).toEqual(tight)
    expect(pick(900, { previous: tight, loosen: true })).toEqual({ stage: 'full', band: true, live: true })
    expect(pick(150, { previous: { stage: 'full', band: false, live: true }, loosen: false })).toEqual(tight)
    expect(pick(23, { previous: { stage: 'line', band: false, live: false }, loosen: false })).toEqual({ stage: 'gone', band: false, live: false })
    expect(pick(900, { previous: { stage: 'gone', band: false, live: false }, loosen: false })).toEqual({ stage: 'gone', band: false, live: false })
  })

  it('never adds the band or the live line on a poll or an answer’s frame (H2, T24)', () => {
    // five() has a live lane now; the last pick had none (an answer turned a waiting lane working: its frame paints with loosen false)
    const restful = { stage: 'full', band: true, live: false } as const
    expect(pick(900, { previous: restful, loosen: false })).toEqual(restful)
    expect(pick(900, { previous: { stage: 'full', band: false, live: true }, loosen: false })).toEqual({ stage: 'full', band: false, live: true })
    expect(pick(900, { previous: restful, loosen: true })).toEqual({ stage: 'full', band: true, live: true })
    // the band goes before the live line on a poll too: 270 px holds the band without the live line (192 + 74 = 266)
    // but not with it (286), and the pick keeps the live line (212), never the band alone
    expect(pick(270, { previous: { stage: 'full', band: true, live: true }, loosen: false })).toEqual({ stage: 'full', band: false, live: true })
  })

  it('shows calm Home Full with band at any width and any room (H6)', () => {
    expect(pick(0, { calm: true, width: 1000 })).toEqual({ stage: 'full', band: true, live: true })
    expect(pick(0, { calm: true, canBand: false })).toEqual({ stage: 'full', band: false, live: true })
    expect(pickHomeStage({ room: 0, lanes: [], width: 1000, calm: true, canBand: true, previous: null, loosen: false })).toEqual({ stage: 'full', band: true, live: false })
  })

  it('offers no Tight to an empty timeline (H4)', () => {
    const empty = (room: number) => pickHomeStage({ room, lanes: [], width: 1440, calm: false, canBand: true, previous: null, loosen: true })
    expect([136, 135, 62, 61, 24, 23].map(empty).map((p) => `${p.stage}${p.band ? '+band' : ''}`)).toEqual(['full+band', 'full', 'full', 'line', 'line', 'gone'])
  })

  it('folds the quiet lanes for Tight', () => {
    const lanes = five()
    const { shown, folded } = foldTight(lanes)
    expect(shown.map((l) => l.state)).toEqual(['working', 'working', 'waiting'])
    expect(folded.map((l) => l.key)).toEqual([lanes[3]!.key, lanes[4]!.key])
  })

  it('gives way in the one-line form: the last working lane first, waiting lanes last', () => {
    const lanes = [lane('working'), lane('working'), lane('working'), lane('waiting'), lane('waiting'), lane('quiet')]
    const keys = (budget: number) => lineForm(lanes, budget).shown.map((l) => lanes.indexOf(l))
    expect(keys(9)).toEqual([0, 1, 2, 3, 4])
    expect(keys(4)).toEqual([0, 1, 3, 4])
    expect(keys(3)).toEqual([0, 3, 4])
    expect(keys(1)).toEqual([3])
    expect(keys(0)).toEqual([])
    expect(lineForm(lanes, 3)).toMatchObject({ moreWorking: 2, quiet: 1 })
    expect(lineForm(lanes, -2)).toMatchObject({ moreWorking: 5, quiet: 1 })
  })

  it('sums the last 24 hours by the hour, each project stacked, as the series counts them (P5)', () => {
    const now = at('15:00')
    // release 5's span shape (RE-CHECK 5); each span is solid to its end, since its last sign of life is its end
    const sp = (session: string, project: string | null, started: string, ended: string) =>
      ({ session, project, agent: 'claude-code', stream: null, doing: 'Weeding the beds', started_at: iso(started), last_active_at: iso(ended), ended_at: iso(ended), effective_ended_at: null })
    const spans = [sp('g1', 'garden', '14:10', '14:40'), sp('k1', 'kitchen', '09:00', '10:30'), sp('n1', null, '12:00', '12:20')]
    const band = hourBand(spans, now)
    expect(band.startMs).toBe(now - 86_400_000)
    expect(band.hours).toHaveLength(24)
    expect(band.hours[23]).toEqual({ ms: 1_800_000, parts: [{ project: 'garden', ms: 1_800_000 }] })
    expect(band.hours[18]).toEqual({ ms: 3_600_000, parts: [{ project: 'kitchen', ms: 3_600_000 }] })
    expect(band.hours[19]).toEqual({ ms: 1_800_000, parts: [{ project: 'kitchen', ms: 1_800_000 }] })
    // agentTimeSeries skips a span with no project (dash-tokens' solidPieces), so the band counts it nowhere and still equals the series (P5)
    expect(band.hours[21]).toEqual({ ms: 0, parts: [] })
    expect(band.hours[0]).toEqual({ ms: 0, parts: [] })
    const series = (p: string | null, ctx = {}) => agentTimeSeries(spans as never, now - 86_400_000, now, 3_600_000, p, ctx).reduce((a: number, b: number) => a + b, 0)
    expect(band.sum).toBe(7_200_000)
    expect(band.sum).toBe(series(null))
    expect(band.max).toBe(3_600_000)
    expect(hourBand(spans, now, 'kitchen').sum).toBe(series('kitchen'))
    expect(hourBand(spans, now, 'kitchen').hours[23]!.ms).toBe(0)
    expect(hourBand(null, now)).toMatchObject({ sum: 0, max: 0 })
    // ctx reaches agentTimeSeries: a claim still open and silent since 14:10 counts to now only while its row holds it
    const open = [{ ...sp('h1', 'garden', '14:00', '14:10'), ended_at: null }]
    const rows = [{ session: 'h1', claim_until: iso('15:30') }]
    expect(hourBand(open, now).sum).toBe(600_000)
    expect(hourBand(open, now, null, { rows }).sum).toBe(3_600_000)
  })
})

describe('the home view (release 6)', () => {
  // four sessions working since 14:35, in the card shape the timeline's other tests use
  const rowOf = (session: string) => ({ session, project: 'garden', agent: 'claude-code', doing: 'Weeding the beds', detail: '', last_call_at: iso('14:58') })
  const cardOf = (session: string, asks: unknown[] = []) => ({
    id: `session:${session}`, session, sessions: [session], project: 'garden', branch: 'main', agent: 'claude-code',
    base: 'working', place: 'main', asks, answered: [], unreported: false, children: [], line: 'Weeding the beds', row: rowOf(session),
  })
  const ask = (id: string, session: string, at: string, more: Record<string, unknown> = {}) =>
    ({ id, kind: 'question', title: `Ask ${id}`, session, agent: 'claude-code', created_at: iso(at), status: 'open', ...more })
  const open = ask('q1', 's1', '14:50')                                                 // s1: open, so a rail
  const answered = ask('q2', 's2', '14:40', { reply: 'Yes', replied_at: iso('14:45') })  // s2: answered, so an answer mark
  const held = ask('q4', 's4', '14:52', { onHold: true })                                // s4: held, out of card.asks
  const cards = [cardOf('s1', [{ kind: 'item', item: open }]), cardOf('s2'), cardOf('s3'), cardOf('s4')]
  const input = (view: string) => ({
    view, nowMs, cards, rows: cards.map((c) => c.row), items: [open, answered, held], messages: { open: [], closed: [] },
    spans: ['s1', 's2', 's3', 's4'].map((s) => span({ session: s, agent: 'claude-code', started: '14:35', active: '14:59' })),
  }) as never

  it('marks a lane tall while its session has an open, held or answered ask, and draws no waiting line (H3)', () => {
    const model = buildTimeline(input('home'))
    expect(model.view).toBe('home')
    expect(Object.fromEntries(model.lanes.map((lane) => [lane.session, lane.tall]))).toEqual({ s1: true, s2: true, s3: false, s4: true })
    expect(model.lanes.every((lane) => lane.wait === null)).toBe(true)
    expect(buildTimeline(input('agents')).lanes.some((lane) => 'tall' in lane)).toBe(false)
  })

  it('keeps a lane tall while its card holds an answered plan row, which has no answer mark (H3)', () => {
    const plain = cardOf('s3')
    // as sessionCards gives it: the row not picked up yet is in the panel's `answered` and among the card's `held`
    const entry = { kind: 'row', row: { id: 'r1' } }
    const rowCard = { ...cardOf('s4'), answered: [entry], held: [entry] }
    const withRow = { ...(input('home') as object), cards: [cards[0], plain, rowCard], items: [] } as never
    const lanes = buildTimeline(withRow).lanes.filter((lane) => lane.key.startsWith('session:'))
    expect(Object.fromEntries(lanes.map((lane) => [lane.session, lane.tall]))).toEqual({ s1: true, s3: false, s4: true })
  })

  it('keeps a lane tall and its key moving while its card holds a plan row under the Undo line (H3)', () => {
    const rowCard = (held: unknown[]) => ({ ...cardOf('s4'), held })
    const spans = ['s1', 's3', 's4'].map((s) => span({ session: s, agent: 'claude-code', started: '14:35', active: '14:59' }))
    const build = (held: unknown[]) => buildTimeline({ ...(input('home') as object), spans, cards: [cards[0], cardOf('s3'), rowCard(held)], items: [] } as never)
    const holding = build([{ kind: 'row', row: { id: 'r1' } }])
    expect(Object.fromEntries(holding.lanes.map((lane) => [lane.session, lane.tall]))).toEqual({ s1: true, s3: false, s4: true })
    expect(holding.key).not.toBe(build([]).key)
  })

  it('keeps a quiet lane whose ask is held in the active band, and draws it with nothing else in the window (H3)', () => {
    // s4 ended its turn and asked before the window; its only mark in the last 30 minutes was the rail, now held
    const idle = { ...cardOf('s4'), base: 'idle' }
    const old = ask('q9', 's4', '13:00', { onHold: true })
    const model = buildTimeline({
      view: 'home', nowMs, cards: [cardOf('s1'), idle], rows: [rowOf('s1'), rowOf('s4')], items: [old], messages: { open: [], closed: [] },
      spans: [span({ session: 's1', agent: 'claude-code', started: '14:35', active: '14:59' })],
    } as never)
    expect(model.lanes.map((lane) => [lane.session, lane.state, lane.held, lane.tall])).toEqual([['s1', 'working', false, false], ['s4', 'quiet', true, true]])
    expect(foldTight(model.lanes).shown.map((lane) => lane.session)).toEqual(['s1', 's4'])
  })

  describe('the order on Home: an answer moves no lane', () => {
    const lanesOf = (model: ReturnType<typeof buildTimeline>) => model.lanes.map((lane) => lane.session)
    const homeOf = (list: ReturnType<typeof cardOf>[], order: string[], extra: Record<string, unknown> = {}) => buildTimeline({
      view: 'home', nowMs, cards: list, rows: list.map((c) => c.row), items: [], messages: { open: [], closed: [] }, order,
      spans: list.map((c) => span({ session: c.session, agent: 'claude-code', started: '14:35', active: '14:59' })), ...extra,
    } as never)
    const asking = (session: string, at = '14:50') => cardOf(session, [{ kind: 'item', item: ask(`a-${session}`, session, at) }])
    const drawn = ['session:s2', 'session:s1', 'session:s3', 'session:s4']

    it('keeps the drawn order when a waiting lane is answered, and when a working lane asks', () => {
      const waiting = homeOf([asking('s1'), cardOf('s2'), cardOf('s3'), cardOf('s4')], drawn)
      expect(lanesOf(waiting)).toEqual(['s2', 's1', 's3', 's4'])
      expect(waiting.lanes.map((l) => l.state)).toEqual(['working', 'waiting', 'working', 'working'])
      const answered = homeOf([cardOf('s1'), cardOf('s2'), cardOf('s3'), cardOf('s4')], drawn)
      expect(lanesOf(answered)).toEqual(['s2', 's1', 's3', 's4'])
      expect(answered.lanes.map((l) => l.state)).toEqual(['working', 'working', 'working', 'working'])
      const asks = homeOf([cardOf('s1'), cardOf('s2'), asking('s3'), cardOf('s4')], drawn)
      expect(lanesOf(asks)).toEqual(['s2', 's1', 's3', 's4'])
    })

    it('draws a quiet lane that wakes, and a new lane, at the end of the active band, above the quiet lanes', () => {
      const idle = (session: string) => ({ ...cardOf(session), base: 'idle' })
      const quiet = (session: string) => span({ session, agent: 'claude-code', started: '14:31', active: '14:35', ended: '14:35' })
      const order = ['session:s1', 'session:s2', 'session:s3', 'session:z9', 'session:q1']
      const before = homeOf([cardOf('s1'), asking('s2'), cardOf('s3'), idle('q1'), idle('z9')], order, { spans: [...['s1', 's2', 's3'].map((s) => span({ session: s, agent: 'claude-code', started: '14:35', active: '14:59' })), quiet('q1'), quiet('z9')] })
      expect(lanesOf(before)).toEqual(['s1', 's2', 's3', 'z9', 'q1'])
      // q1 wakes and n5 is new: both join the active band's end, whatever the lanes' states are
      const woke = homeOf([cardOf('s1'), asking('s2'), cardOf('s3'), cardOf('q1'), idle('z9'), asking('n5')], ['session:s1', 'session:s2', 'session:s3', 'session:z9', 'session:q1'], {
        spans: [...['s1', 's2', 's3', 'q1', 'n5'].map((s) => span({ session: s, agent: 'claude-code', started: '14:35', active: '14:59' })), quiet('z9')],
      })
      expect(lanesOf(woke)).toEqual(['s1', 's2', 's3', 'q1', 'n5', 'z9'])
      expect(woke.lanes.map((l) => l.state)).toEqual(['working', 'waiting', 'working', 'working', 'waiting', 'quiet'])
    })

    it('orders the active band by working, then waiting, then newest, when it has no order to keep', () => {
      expect(lanesOf(homeOf([asking('s1'), cardOf('s2'), asking('s3', '14:55'), cardOf('s4')], []))).toEqual(['s2', 's4', 's3', 's1'])
    })

    it('puts the live line on the first working lane in the drawn order, after an answer too', () => {
      const liveOn = (model: ReturnType<typeof buildTimeline>) => model.lanes.filter((l) => l.live).map((l) => l.session)
      const order = ['session:s2', 'session:s1', 'session:s3', 'session:s4']
      expect(liveOn(homeOf([cardOf('s1'), asking('s2'), cardOf('s3'), cardOf('s4')], order))).toEqual(['s1'])
      expect(liveOn(homeOf([cardOf('s1'), cardOf('s2'), cardOf('s3'), cardOf('s4')], order))).toEqual(['s2'])
    })

    it('keeps the live line on the lane that carries it while that lane works, so an answer shifts nothing below it', () => {
      const liveOn = (model: ReturnType<typeof buildTimeline>) => model.lanes.filter((l) => l.live).map((l) => l.session)
      const order = ['session:s2', 'session:s1', 'session:s3', 'session:s4']
      const carried = { live: 'session:s1' }
      // s2 is drawn above s1, which carries the line; s2's answer leaves it on s1
      expect(liveOn(homeOf([cardOf('s1'), cardOf('s2'), cardOf('s3'), cardOf('s4')], order, carried))).toEqual(['s1'])
      // the carrying lane asks: the line goes to the first working lane in the drawn order, once
      expect(liveOn(homeOf([asking('s1'), cardOf('s2'), cardOf('s3'), cardOf('s4')], order, carried))).toEqual(['s2'])
      // a lane that is gone from the model carries nothing
      expect(liveOn(homeOf([cardOf('s1'), cardOf('s2')], order, { live: 'session:s9' }))).toEqual(['s2'])
    })

    it('keys the lane that carries the live line, so moving the line is drawn when it happens', () => {
      const order = ['session:s2', 'session:s1']
      const list = [cardOf('s1'), cardOf('s2')]
      // one set of spans for every build, so the live line is the only thing that differs between them
      const spans = list.map((c) => span({ session: c.session, agent: 'claude-code', started: '14:35', active: '14:59' }))
      const onFirst = homeOf(list, order, { spans })
      const onSecond = homeOf(list, order, { spans, live: 'session:s1' })
      expect(onFirst.lanes.filter((l) => l.live).map((l) => l.session)).toEqual(['s2'])
      expect(onSecond.lanes.filter((l) => l.live).map((l) => l.session)).toEqual(['s1'])
      expect(onSecond.key).not.toBe(onFirst.key)
      expect(homeOf(list, order, { spans, live: 'session:s1' }).key).toBe(onSecond.key)
    })

    it('keeps a lane in the active band while its answer waits to be picked up, though its agent ended its turn', () => {
      const idle = (session: string, more: Record<string, unknown> = {}) => ({ ...cardOf(session), base: 'idle', ...more })
      const order = ['session:s1', 'session:s2', 'session:s3']
      const waiting = homeOf([cardOf('s1'), idle('s2', { asks: [{ kind: 'item', item: ask('a-s2', 's2', '14:50') }] }), cardOf('s3')], order)
      expect(waiting.lanes.map((l) => l.state)).toEqual(['working', 'waiting', 'working'])
      const replied = ask('a-s2', 's2', '14:50', { reply: 'Yes', replied_at: iso('14:55') })
      const answered = homeOf([cardOf('s1'), idle('s2', { answered: [{ kind: 'item', item: replied }] }), cardOf('s3')], order)
      expect(lanesOf(answered)).toEqual(['s1', 's2', 's3'])
      expect(answered.lanes.map((l) => [l.state, l.held])).toEqual([['working', false], ['quiet', true], ['working', false]])
      // the lane still shows in Tight and counts in the line, as it did while it waited
      expect(foldTight(answered.lanes).shown.map((l) => l.session)).toEqual(['s1', 's2', 's3'])
      expect(lineForm(answered.lanes, 3).shown.map((l) => l.session)).toEqual(['s1', 's2', 's3'])
      // once the agent picks the answer up, it is quiet like any other
      const picked = homeOf([cardOf('s1'), idle('s2'), cardOf('s3')], order)
      expect(lanesOf(picked)).toEqual(['s1', 's3', 's2'])
      expect(foldTight(picked.lanes).folded.map((l) => l.session)).toEqual(['s2'])
    })
  })

  it('describes Home in the words of Agents', () => {
    expect(describeTimeline(buildTimeline(input('home')))).toBe('Last 30 minutes: 3 working, 1 waiting on you, 0 quiet.')
  })

  it('gives the one-line form its lanes from the window\u2019s width (T18)', () => {
    // the section is no wider than 760 px at 1180 or narrower and 1048 above (it sits under the ask and the queue)
    expect([300, 1000, 1180, 1440, 2000].map(homeLineBudget)).toEqual([0, 2, 2, 3, 3])
  })
})

// One rule (H3 with T5's held asks): an answered plan row the agent has not picked up yet counts wherever a held one
// does, so neither the press, the hold, the write landing nor Undo moves a lane, and the idle card keeps its joined plan
describe('Home through a press, its hold, the write and Undo: one lane drawn only by its rail (release 6)', () => {
  const activity = [
    { session: 's1', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'Weeding the beds', detail: '', started_at: iso('14:35'), updated_at: iso('14:59'), last_call_at: iso('14:59') },
    // s4 ended its turn at 13:00 and asked then, before the window: its only mark in the last 30 minutes is the rail
    { session: 's4', project: 'garden', stream: 'dev', agent: 'copilot', doing: 'open', idle: true, last_doing: 'Pick', detail: '', started_at: iso('12:30'), updated_at: iso('14:59'), last_call_at: iso('13:00') },
  ]
  const spans = [
    span({ session: 's1', agent: 'claude-code', started: '14:35', active: '14:59' }),
    span({ session: 's4', agent: 'copilot', started: '12:30', active: '12:59', ended: '13:00' }),
  ]
  const row = { id: 'r1', label: 'Pick a bed', status: 'blocked', revision: 1, created_at: iso('13:00') }
  const plan = (session: string | null, rowNow: Record<string, unknown>) =>
    ({ id: 'beds', title: 'Beds', project: 'garden', stream: 'dev', agent: 'copilot', session, revision: 1, updated_at: iso('13:00'), rows: [rowNow] })
  const item = { id: 'q9', kind: 'question', status: 'open', title: 'Keep the hedge?', project: 'garden', stream: 'dev', agent: 'copilot', session: 's4', created_at: iso('13:00') }
  const rowPhases = {
    before: row,
    held: { ...row, onHold: true },
    landed: { ...row, annotation: 'Bed 2' },
    pickedUp: { ...row, annotation: 'Bed 2', annotation_seen_at: iso('14:59:30') },
    undone: row,
  }
  const itemPhases = {
    before: item,
    held: { ...item, onHold: true },
    landed: { ...item, reply: 'Yes', replied_at: iso('14:59') },
    pickedUp: { ...item, reply: 'Yes', replied_at: iso('14:59'), reply_seen_at: iso('14:59:30') },
    undone: item,
  }
  const modelOf = (items: unknown[], boards: unknown[]) => {
    const relay = buildRelay(items as never, boards as never, [], nowMs, ['s1', 's4'])
    const cards = sessionCards({ activity: activity as never, boards: boards as never, attention: relay.human as never, answered: relay.agent as never, nowMs })
    const model = buildTimeline({
      view: 'home', nowMs, cards, rows: activity, items, messages: { open: [], closed: [] }, spans, order: ['session:s1', 'session:s4'],
    } as never)
    return { model, s4: cards.find((card) => card.id === 'session:s4')! }
  }
  // what moves on Home: which lanes are drawn and in what order, their 6 px, their band, and where the quiet ones go
  const look = ({ model, s4 }: ReturnType<typeof modelOf>) => ({
    lanes: model.lanes.map((lane) => [lane.session, lane.tall, lane.state !== 'quiet' || lane.held === true]),
    quiet: model.quiet.map((q) => q.session),
    plan: s4.plan?.id ?? null,
  })
  const still = { lanes: [['s1', false, true], ['s4', true, true]], quiet: [], plan: 'beds' }
  const gone = { lanes: [['s1', false, true]], quiet: ['s4'], plan: null }

  for (const [name, session] of [['a stamped plan', 's4'], ['a plan its idle card took by the join', null]] as const) {
    it(`holds the lane still for a row of ${name} until the agent picks the answer up`, () => {
      const phase = (rowNow: Record<string, unknown>) => modelOf([], [plan(session, rowNow)])
      const before = phase(rowPhases.before)
      expect(look(before)).toEqual(still)
      expect(before.model.lanes[1]!.state).toBe('waiting')
      for (const [step, rowNow] of [['held', rowPhases.held], ['landed', rowPhases.landed]] as const) {
        const now = phase(rowNow)
        expect(look(now), step).toEqual(still)
        expect(now.model.lanes[1]!.held, step).toBe(true)
        expect(now.s4.held.map((entry) => (entry as { row: { id: string } }).row.id), step).toEqual(['r1'])
      }
      // the write landed: the panel shows the answer, and the plan keeps its owner
      expect(phase(rowPhases.landed).s4.answered).toHaveLength(1)
      // Undo gives back exactly the lanes before the press
      expect(phase(rowPhases.undone).model.lanes).toEqual(before.model.lanes)
      expect(phase(rowPhases.undone).model.key).toBe(before.model.key)
      // picked up, the row is the agent's again: the lane follows the rules for a quiet lane with nothing in the window
      const picked = phase(rowPhases.pickedUp)
      expect(look(picked)).toEqual(session ? { ...gone, plan: 'beds' } : gone)
      expect([picked.s4.held, picked.s4.answered]).toEqual([[], []])
    })
  }

  it('holds the lane still for a question until the agent picks the answer up, as for a plan row', () => {
    const phase = (now: Record<string, unknown>) => modelOf([now], [])
    const before = phase(itemPhases.before)
    const noPlan = { ...still, plan: null }
    expect(look(before)).toEqual(noPlan)
    for (const step of ['held', 'landed'] as const) {
      expect(look(phase(itemPhases[step])), step).toEqual(noPlan)
      expect(phase(itemPhases[step]).model.lanes[1]!.held, step).toBe(true)
    }
    expect(phase(itemPhases.undone).model.lanes).toEqual(before.model.lanes)
    // picked up: its answer mark is in the window, so the lane is still drawn and tall, but quiet
    expect(look(phase(itemPhases.pickedUp))).toEqual({ lanes: [['s1', false, true], ['s4', true, false]], quiet: [], plan: null })
  })
})
