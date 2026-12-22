// #787 All view, release 2: adding two Macs' token timelines (src/all-usage.ts).
import { describe, expect, it } from 'vitest'
import { readTimelineBody } from '../public/dash-tokens.js'
import { addTimelines, gaveUp, projectTokens, usageBody } from '../src/all-usage.js'

const START = 1_800_000_000_000
const part = (projects: Record<string, { in: number[]; out: number[]; uncounted?: number }>, over: Record<string, unknown> = {}) => ({
  projects: Object.fromEntries(Object.entries(projects).map(([name, p]) => [name, { in: p.in, out: p.out, uncounted: p.uncounted ?? 0 }])),
  total: { in: 0, out: 0 }, chats: 1, counting: false, uncounted: 0, ...over,
})
const timeline = (projects: Record<string, { in: number[]; out: number[]; uncounted?: number }>, over: Record<string, unknown> = {}) =>
  ({ startMs: START, bucketMs: 300_000, ...part(projects, over) }) as Parameters<typeof addTimelines>[0]
const summary = { today: { in: 1, out: 2 }, week: { in: 3, out: 4 }, chats: 1, counting: false, uncounted: 0, readAt: null }

describe('adding two Macs\' timelines', () => {
  it('adds per project and tool on the same grid', () => {
    const laptop = timeline({ garden: { in: [1, 2], out: [0, 5] } }, { total: { in: 3, out: 5 } })
    const hub = timeline({ garden: { in: [10, 20], out: [1, 1], uncounted: 1 } }, {
      total: { in: 30, out: 2 },
      copilot: part({ orchard: { in: [4, 4], out: [2, 2] } }),
    })
    const added = addTimelines(laptop, hub)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.timeline.projects['garden']).toEqual({ in: [11, 22], out: [1, 6], uncounted: 1 })
    expect(added.timeline.total).toEqual({ in: 33, out: 7 })
    expect(added.timeline.chats).toBe(2)
    expect(added.timeline.copilot?.projects['orchard']).toEqual({ in: [4, 4], out: [2, 2], uncounted: 0 })
    expect(laptop.projects['garden']!.in).toEqual([1, 2])
  })

  it('says update for another window', () => {
    const laptop = timeline({ garden: { in: [1, 2], out: [0, 0] } })
    const hub = { in: [1, 2], out: [0, 0] }
    expect(addTimelines(laptop, timeline({ garden: hub }, { startMs: START + 1000 }))).toEqual({ ok: false, why: 'update' })
    expect(addTimelines(laptop, timeline({ garden: hub }, { bucketMs: 1_800_000 }))).toEqual({ ok: false, why: 'update' })
    const short = { in: Array.from({ length: 287 }, () => 0), out: Array.from({ length: 287 }, () => 0) }
    const long = { in: Array.from({ length: 288 }, () => 0), out: Array.from({ length: 288 }, () => 0) }
    expect(addTimelines(timeline({ garden: long }), timeline({ garden: short }))).toEqual({ ok: false, why: 'update' })
    expect(addTimelines(timeline({ garden: long }), timeline({ garden: long })).ok).toBe(true)
  })

  it('says not_counted for a count that gave up', () => {
    const gaveUp = { startMs: START, bucketMs: 300_000, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 1 }
    expect(addTimelines(timeline({ garden: { in: [1], out: [1] } }), gaveUp)).toEqual({ ok: false, why: 'not_counted' })
    // a count with nothing in it, and nothing unreadable, is a real zero
    expect(addTimelines(timeline({ garden: { in: [1], out: [1] } }), { ...gaveUp, uncounted: 0 }).ok).toBe(true)
  })

  it('says not_counted when this Mac\'s own count gave up, and adds nothing', () => {
    const stalled = { startMs: START, bucketMs: 300_000, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 1 } as Parameters<typeof addTimelines>[0]
    const hub = timeline({ garden: { in: [1], out: [1] } })
    expect(addTimelines(stalled, hub)).toEqual({ ok: false, why: 'not_counted' })
    expect(gaveUp(stalled)).toBe(true)
    expect(gaveUp(hub)).toBe(false)
    expect(gaveUp({ ...stalled, uncounted: 0 })).toBe(false)
  })

  it('counts while either Mac counts', () => {
    const base = { garden: { in: [1], out: [1] } }
    const read = (laptop: boolean, hub: boolean) => {
      const added = addTimelines(timeline(base, { counting: laptop }), timeline(base, { counting: hub }))
      return added.ok ? added.timeline.counting : null
    }
    expect(read(false, false)).toBe(false)
    expect(read(true, false)).toBe(true)
    expect(read(false, true)).toBe(true)
  })

  it('keeps a part only one Mac has', () => {
    const laptop = timeline({ garden: { in: [1], out: [1] } }, { opencode: part({ kitchen: { in: [7], out: [8] } }) })
    const hub = timeline({ garden: { in: [1], out: [1] } }, { copilot: part({ orchard: { in: [5], out: [6] } }) })
    const added = addTimelines(laptop, hub)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.timeline.opencode?.projects['kitchen']?.in).toEqual([7])
    expect(added.timeline.copilot?.projects['orchard']?.out).toEqual([6])
    // a project one Mac has is that Mac's
    const lone = addTimelines(timeline({ garden: { in: [1], out: [1] } }), timeline({ orchard: { in: [2], out: [3] } }))
    expect(lone.ok && Object.keys(lone.timeline.projects).sort()).toEqual(['garden', 'orchard'])
  })

  it('adds projects named like object members as own keys', () => {
    const hub = JSON.parse('{"startMs":1800000000000,"bucketMs":300000,"projects":{"__proto__":{"in":[2],"out":[2],"uncounted":0}},"total":{"in":0,"out":0},"chats":1,"counting":false,"uncounted":0}')
    const added = addTimelines(timeline({ garden: { in: [1], out: [1] } }), hub)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(Object.keys(added.timeline.projects).sort()).toEqual(['__proto__', 'garden'])
    expect(Object.getPrototypeOf(added.timeline.projects)).toBe(Object.prototype)
  })

  it('sums tokens per project over every bucket and tool', () => {
    const both = timeline({ garden: { in: [1, 2], out: [3, 4] } }, {
      copilot: part({ garden: { in: [10, 0], out: [0, 10] }, orchard: { in: [5], out: [5] } }),
      opencode: part({ kitchen: { in: [100, 100], out: [1, 1] } }),
    })
    expect(projectTokens(both)).toEqual({ garden: 30, orchard: 10, kitchen: 202 })
  })

  it('keeps Copilot\'s whole shape when both Macs have it', () => {
    const copilot = (chats: number, counting: boolean) => part({ garden: { in: [1, 1], out: [1, 1] } }, { total: { in: 2, out: 2 }, chats, counting, uncounted: chats })
    const added = addTimelines(timeline({ garden: { in: [1, 1], out: [1, 1] } }, { copilot: copilot(2, false) }), timeline({ garden: { in: [1, 1], out: [1, 1] } }, { copilot: copilot(3, true) }))
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.timeline.copilot).toMatchObject({ total: { in: 4, out: 4 }, chats: 5, counting: true, uncounted: 5 })
    expect(added.timeline.copilot?.projects['garden']).toEqual({ in: [2, 2], out: [2, 2], uncounted: 0 })
    const read = readTimelineBody({ timeline: added.timeline })
    expect(read?.parts.copilot).not.toBeNull()
    expect(read?.parts.copilot?.chats).toBe(5)
    expect(read?.parts.copilot?.projects.get('garden')?.in).toEqual([2, 2])
  })

  it('reads a body from 3.9 to 3.10 that has no Copilot or OpenCode part', () => {
    const body = { claude: summary, models: { on: false }, timeline: timeline({ garden: { in: [1], out: [1] } }) }
    expect(usageBody(body)).toBe(true)
    const laptop = timeline({ garden: { in: [1], out: [1] } }, { copilot: part({ orchard: { in: [9], out: [9] } }) })
    const added = addTimelines(laptop, body.timeline)
    expect(added.ok && added.timeline.copilot).toEqual(laptop.copilot)
  })

  it('refuses a body whose timeline the page would not read, so one Mac\'s bad body never costs the other\'s figures', () => {
    const body = (tl: object) => ({ claude: summary, models: {}, timeline: tl })
    const good = timeline({ garden: { in: [1], out: [1] } })
    expect(usageBody(body(good))).toBe(true)
    const bad: Array<[string, object]> = [
      ['a project with no uncounted', { ...good, projects: { orchard: { in: [1], out: [1] } } }],
      ['a negative bucket', { ...good, projects: { orchard: { in: [-1], out: [1], uncounted: 0 } } }],
      ['a negative uncounted', { ...good, uncounted: -1 }],
      ['a Copilot part with no chats', { ...good, copilot: { ...part({ orchard: { in: [1], out: [1] } }), chats: undefined } }],
      ['an OpenCode part with no counting', { ...good, opencode: { ...part({ orchard: { in: [1], out: [1] } }), counting: undefined } }],
      ['an OpenCode part with no uncounted', { ...good, opencode: { ...part({ orchard: { in: [1], out: [1] } }), uncounted: undefined } }],
      ['a list past the page\'s limit', { ...good, projects: { orchard: { in: Array.from({ length: 1001 }, () => 0), out: Array.from({ length: 1001 }, () => 0), uncounted: 0 } } }],
    ]
    for (const [name, tl] of bad) {
      expect(usageBody(body(tl)), name).toBe(false)
    }
    // and what passes is read by the page, once added to a laptop timeline
    const sum = addTimelines(good, timeline({ orchard: { in: [2], out: [2] } }, { copilot: part({ kitchen: { in: [3], out: [3] } }) }))
    expect(sum.ok && readTimelineBody({ timeline: sum.timeline })).toBeTruthy()
  })

  it('refuses a usage body of another shape', () => {
    expect(usageBody({})).toBe(false)
    expect(usageBody(null)).toBe(false)
    expect(usageBody({ claude: summary })).toBe(false)
    expect(usageBody({ claude: { ...summary, week: undefined }, models: {} })).toBe(false)
    expect(usageBody({ claude: summary, models: {} })).toBe(true)
    expect(usageBody({ claude: summary, models: {}, copilot: summary, opencode: summary })).toBe(true)
    expect(usageBody({ claude: summary, models: {}, copilot: { today: 1 } })).toBe(false)
    expect(usageBody({ claude: summary, models: {}, timeline: timeline({ garden: { in: [1, 2], out: [1] } }) })).toBe(false)
    expect(usageBody({ claude: summary, models: {}, timeline: timeline({ garden: { in: [1, 2], out: [1, 2] }, orchard: { in: [1], out: [1] } }) })).toBe(false)
    expect(usageBody({ claude: summary, models: {}, timeline: timeline({}, { bucketMs: 0 }) })).toBe(false)
    expect(usageBody({ claude: summary, models: {}, timeline: timeline({}, { startMs: Number.NaN }) })).toBe(false)
    expect(usageBody({ claude: summary, models: {}, timeline: timeline({ garden: { in: [1, 2], out: [1, 2] } }, { copilot: part({ orchard: { in: [1], out: [1] } }) }) })).toBe(false)
  })
})
