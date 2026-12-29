// Release 4 (T2): the launcher's agents picture draws one lane per working session from laneStretches. Pure: the
// spans, the sessions, the activity row and now go in; solid and quiet stretches in epoch ms come out.
import { describe, expect, it } from 'vitest'
import { laneStretches } from '../public/timeline.js'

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
