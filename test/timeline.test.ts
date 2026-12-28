// Release 4 (T2): the launcher's agents picture draws one lane per working session from laneStretches. Pure: the
// spans, the sessions, the activity row and now go in; solid and quiet stretches in epoch ms come out.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { WINDOW_MS, buildLane, childIsRunning, claimEnds, graceMs, laneStretches, solidSegments } from '../public/timeline.js'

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
