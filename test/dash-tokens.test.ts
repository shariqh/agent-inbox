// #693: Home's card, pure: agent time per project and tool, the token figures, and the exact words the owner approved.
import { describe, expect, it } from 'vitest'
import {
  CHART_RANGES, agentTimeSeries, sessionsSeries, RANGE_KEYS, TOOL_LABELS, agentTime, clipSpan, blockTip, bucketSum, figureFor, figuresFor, formatDuration, laneSentence, laneTail, projectBlocks, readTimelineBody, readUsageMacs,
  shares, splitTitle, studioToolLine, tipPlacement, tokenMode, toolFigures, toolMode, toolOf, toolsLine, tokenSeries, totalFigure,
} from '../public/dash-tokens.js'
import type { Tool } from '../public/dash-tokens.js'

const H = 3_600_000
const M = 60_000
const iso = (ms: number) => new Date(ms).toISOString()
const span = (session: string, project: string, agent: string, from: number, to: number | null) => ({
  session, project, agent, started_at: iso(from), ended_at: to == null ? null : iso(to), effective_ended_at: to == null ? null : iso(to),
})
const tools = (entries: Array<[Tool, number]>) => new Map(entries)
const tokens = (inTokens: number, out: number) => ({ kind: 'tokens' as const, in: inTokens, out })
const reply = (extra: Record<string, unknown> = {}) => ({
  timeline: { startMs: 0, bucketMs: 10, projects: { garden: { in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 0 } }, total: { in: 15, out: 1 }, chats: 1, counting: false, uncounted: 0, ...extra },
})

describe('public/dash-tokens.js (#693)', () => {
  it('keys the three ranges the route answers', () => {
    expect([...RANGE_KEYS]).toEqual([[86_400_000, '24h'], [604_800_000, '7d'], [2_592_000_000, '30d']])
    expect(TOOL_LABELS).toEqual({ 'claude-code': 'Claude Code', copilot: 'Copilot', opencode: 'OpenCode', other: 'Other' })
  })

  it('formats a duration as the card always has', () => {
    expect(formatDuration(0)).toBe('0m')
    expect(formatDuration(65 * M)).toBe('1h 5m')
    expect(formatDuration(2 * H)).toBe('2h')
  })

  it('names the tool behind an agent', () => {
    expect(toolOf('claude-code')).toBe('claude-code')
    expect(toolOf('claude')).toBe('claude-code')
    expect(toolOf('copilot')).toBe('copilot')
    expect(toolOf('opencode')).toBe('opencode')
    expect(toolOf('gemini')).toBe('other')
    expect(toolOf(undefined)).toBe('other')
  })

  describe('agentTime', () => {
    const START = 100 * H
    const END = START + 24 * H

    it('clips to the range and adds up chats working at once', () => {
      const spans = [
        span('a', 'garden', 'claude-code', START + 2 * H, START + 3 * H),
        span('b', 'garden', 'claude-code', START + 2 * H, START + 3 * H),
        span('c', 'garden', 'claude', START + 2 * H, START + 3 * H),
        span('d', 'garden', 'claude-code', START - H, START + 30 * M),
        span('e', 'kitchen', 'copilot', END - H, null),
        span('f', '', 'claude-code', START, START + H),
        span('g', 'orchard', 'gemini', START + H, START + 2 * H),
      ]
      const got = agentTime(spans, START, END)
      expect(got.byTool.get('claude-code')).toBe(3 * H + 30 * M)
      expect(got.byTool.get('copilot')).toBe(H)
      expect(got.byTool.get('other')).toBe(H)
      expect(got.byProject.get('garden')?.chats).toBe(4)
      expect(got.byProject.get('garden')?.tools.get('claude-code')).toBe(3 * H + 30 * M)
      expect(got.byProject.has('')).toBe(false)
      expect(got.totalMs).toBe([...got.byTool.values()].reduce((a, b) => a + b, 0))
      expect(got.totalMs).toBe(5 * H + 30 * M)
    })

    it('counts a chat once however many spans it has, and skips spans outside the range or unreadable', () => {
      const got = agentTime([
        span('a', 'garden', 'copilot', START, START + H),
        span('a', 'garden', 'copilot', START + 2 * H, START + 3 * H),
        span('z', 'garden', 'copilot', START - 2 * H, START - H),
        { session: 'y', project: 'garden', agent: 'copilot', started_at: 'nope', ended_at: null, effective_ended_at: null },
      ], START, END)
      expect(got.byProject.get('garden')).toEqual({ tools: tools([['copilot', 2 * H]]), chats: 1 })
    })

    it('counts a project named __proto__ like any other', () => {
      const got = agentTime([span('a', '__proto__', 'copilot', START, START + H)], START, END)
      expect(got.byProject.get('__proto__')?.chats).toBe(1)
    })
  })

  describe('readTimelineBody', () => {
    it('reads the reply into a Map of projects', () => {
      const t = readTimelineBody(reply())
      expect(t).toMatchObject({ startMs: 0, bucketMs: 10, buckets: 4, chats: 1, counting: false, uncounted: 0 })
      expect(t?.projects.get('garden')).toEqual({ in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 0 })
    })

    it('refuses what it cannot trust', () => {
      const bad = (extra: Record<string, unknown>) => readTimelineBody(reply(extra))
      expect(readTimelineBody({})).toBeNull()
      expect(readTimelineBody(null)).toBeNull()
      expect(bad({ bucketMs: 0 })).toBeNull()
      expect(bad({ bucketMs: -5 })).toBeNull()
      expect(bad({ startMs: Number.NaN })).toBeNull()
      expect(bad({ counting: 'no' })).toBeNull()
      expect(bad({ chats: -1 })).toBeNull()
      expect(bad({ uncounted: Number.POSITIVE_INFINITY })).toBeNull()
      expect(bad({ projects: { garden: { in: [1, 2], out: [1], uncounted: 0 } } })).toBeNull()
      expect(bad({ projects: { garden: { in: [1], out: [1], uncounted: 0 }, kitchen: { in: [1, 2], out: [1, 2], uncounted: 0 } } })).toBeNull()
      expect(bad({ projects: { garden: { in: new Array(1001).fill(0), out: new Array(1001).fill(0), uncounted: 0 } } })).toBeNull()
      expect(bad({ projects: { garden: { in: [-1], out: [0], uncounted: 0 } } })).toBeNull()
      expect(bad({ projects: { garden: { in: [Number.NaN], out: [0], uncounted: 0 } } })).toBeNull()
      expect(bad({ projects: { garden: { in: [1], out: [0], uncounted: -1 } } })).toBeNull()
      expect(bad({ projects: { garden: null } })).toBeNull()
      expect(bad({ projects: [] })).toBeNull()
    })

    it('keeps projects named __proto__ and constructor as plain keys', () => {
      const one = '{"in":[1],"out":[2],"uncounted":0}'
      const t = readTimelineBody(JSON.parse(`{"timeline":{"startMs":0,"bucketMs":10,"chats":1,"counting":false,"uncounted":0,"projects":{"__proto__":${one},"constructor":${one}}}}`))
      expect([...(t?.projects.keys() ?? [])].sort()).toEqual(['__proto__', 'constructor'])
      expect(bucketSum(t, '__proto__')).toEqual({ in: 1, out: 2 })
      expect(bucketSum(t, 'toString')).toBeNull()
    })
  })

  describe('bucketSum', () => {
    const t = readTimelineBody(reply())!

    it('counts each bucket whole when its midpoint is in the window', () => {
      expect(bucketSum(t, 'garden', 0, 40)).toEqual({ in: 15, out: 1 })
      expect(bucketSum(t, 'garden', 5, 25)).toEqual({ in: 3, out: 0 })
      expect(bucketSum(t, 'garden')).toEqual({ in: 15, out: 1 })
    })

    it('takes the bucket holding its own midpoint when the window has none', () => {
      expect(bucketSum(t, 'garden', 16, 19)).toEqual({ in: 2, out: 0 })
      expect(bucketSum(t, 'garden', 38, 99)).toEqual({ in: 8, out: 1 })
    })

    it('sums nothing for a window the timeline does not cover, and null for an unknown project', () => {
      expect(bucketSum(t, 'garden', 50, 60)).toEqual({ in: 0, out: 0 })
      expect(bucketSum(t, 'garden', -20, -10)).toEqual({ in: 0, out: 0 })
      expect(bucketSum(t, 'kitchen')).toBeNull()
      expect(bucketSum(null, 'garden')).toBeNull()
    })
  })

  describe('tokenMode', () => {
    const t = (extra: Record<string, unknown> = {}) => readTimelineBody(reply(extra))
    it('picks the one thing the card says about tokens', () => {
      expect(tokenMode({ owner: false, on: true, timeline: t(), failed: false })).toBe('hidden')
      expect(tokenMode({ owner: true, on: false, timeline: t(), failed: false })).toBe('off')
      expect(tokenMode({ owner: true, on: true, timeline: null, failed: false })).toBe('counting')
      expect(tokenMode({ owner: true, on: true, timeline: null, failed: true })).toBe('uncounted')
      expect(tokenMode({ owner: true, on: true, timeline: t({ counting: true }), failed: false })).toBe('counting')
      expect(tokenMode({ owner: true, on: true, timeline: t({ chats: 0, uncounted: 2 }), failed: false })).toBe('uncounted')
      expect(tokenMode({ owner: true, on: true, timeline: t(), failed: false })).toBe('ready')
      expect(tokenMode({ owner: true, on: true, timeline: t({ chats: 0, uncounted: 0 }), failed: false })).toBe('ready')
    })

    it('says "not counted" for the timeline of a failed counter thread, never 0 or "no tokens counted"', () => {
      const failed = readTimelineBody({ timeline: { startMs: 0, bucketMs: 10, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 1 } })
      const mode = tokenMode({ owner: true, on: true, timeline: failed, failed: false })
      expect(mode).toBe('uncounted')
      const lane = tools([['claude-code', 30 * M]])
      expect(laneTail(30 * M, figureFor({ mode, timeline: failed, project: 'garden', tools: lane }))).toBe('30m · not counted')
    })
  })

  describe('figureFor', () => {
    const timeline = readTimelineBody(reply())
    const claude = tools([['claude-code', H]])
    const copilot = tools([['copilot', H]])
    // release 1 gave a Copilot lane no tokens in every mode; release 2 counts Copilot, and a reply without a Copilot
    // part (a stalled timeline, a failed thread) words it as Claude Code's
    it('words a Copilot lane as Claude Code\'s when the reply has no Copilot part', () => {
      expect(figureFor({ mode: 'ready', timeline, project: 'garden', tools: copilot })).toEqual({ kind: 'none' })
      for (const mode of ['counting', 'uncounted']) expect(figureFor({ mode, timeline, project: 'garden', tools: copilot })).toEqual({ kind: mode })
      expect(figureFor({ mode: 'off', timeline, project: 'garden', tools: copilot })).toEqual({ kind: 'off' })
      expect(figureFor({ mode: 'hidden', timeline, project: 'garden', tools: copilot })).toEqual({ kind: 'hidden' })
    })

    it('reads the buckets of a lane with Claude Code time', () => {
      expect(figureFor({ mode: 'ready', timeline, project: 'garden', tools: claude })).toEqual(tokens(15, 1))
      expect(figureFor({ mode: 'ready', timeline, project: 'garden', tools: claude, fromMs: 0, toMs: 20 })).toEqual(tokens(3, 0))
      expect(figureFor({ mode: 'ready', timeline, project: 'garden', tools: claude, fromMs: 50, toMs: 60 })).toEqual({ kind: 'none' })
      expect(figureFor({ mode: 'ready', timeline, project: 'kitchen', tools: claude })).toEqual({ kind: 'none' })
      expect(figureFor({ mode: 'counting', timeline: null, project: 'garden', tools: claude })).toEqual({ kind: 'counting' })
      expect(figureFor({ mode: 'uncounted', timeline: null, project: 'garden', tools: claude })).toEqual({ kind: 'uncounted' })
    })

    it('says not counted for a lane whose chats could not be counted while other projects counted', () => {
      const mixed = readTimelineBody(reply({
        projects: { garden: { in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 0 }, orchard: { in: [0, 0, 0, 0], out: [0, 0, 0, 0], uncounted: 1 }, kitchen: { in: [0, 0, 0, 0], out: [0, 0, 0, 0], uncounted: 0 } },
      }))
      expect(tokenMode({ owner: true, on: true, timeline: mixed, failed: false })).toBe('ready')
      expect(figureFor({ mode: 'ready', timeline: mixed, project: 'orchard', tools: claude })).toEqual({ kind: 'uncounted' })
      expect(figureFor({ mode: 'ready', timeline: mixed, project: 'orchard', tools: claude, fromMs: 0, toMs: 20 })).toEqual({ kind: 'uncounted' })
      expect(figureFor({ mode: 'ready', timeline: mixed, project: 'kitchen', tools: claude })).toEqual({ kind: 'none' })
      expect(figureFor({ mode: 'ready', timeline: mixed, project: 'garden', tools: claude })).toEqual(tokens(15, 1))
    })

    it('keeps no tokens counted for a lane with some counted tokens elsewhere in its range', () => {
      const some = readTimelineBody(reply({ projects: { garden: { in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 2 } } }))
      expect(figureFor({ mode: 'ready', timeline: some, project: 'garden', tools: claude, fromMs: 50, toMs: 60 })).toEqual({ kind: 'none' })
    })
  })

  describe('totalFigure', () => {
    const timeline = readTimelineBody({
      timeline: {
        startMs: 0, bucketMs: 10, total: { in: 0, out: 0 }, chats: 2, counting: false, uncounted: 3,
        projects: {
          garden: { in: [100, 0], out: [10, 0], uncounted: 1 },
          kitchen: { in: [5, 0], out: [5, 0], uncounted: 0 },
          orchard: { in: [1000, 0], out: [0, 0], uncounted: 2 },
        },
      },
    })
    const byProject = new Map([
      ['garden', { tools: tools([['claude-code', H]]), chats: 1 }],
      ['kitchen', { tools: tools([['copilot', H]]), chats: 1 }],
      ['orchard', { tools: tools([['claude-code', H]]), chats: 1 }],
    ])

    // under an agent lens (`include` lets no other project in) the total keeps to the projects with time, as release 1 did
    const lens = () => false

    it('sums every project of the reply, with Claude Code time or without, and their uncounted chats', () => {
      // kitchen has only Copilot time and orchard's Claude Code tokens have a lane: each counted once
      expect(totalFigure({ mode: 'ready', timeline, byProject })).toEqual({ figure: tokens(1105, 15), uncounted: 3 })
      // garden alone has a lane, and kitchen's and orchard's chats are in the total all the same
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map([['garden', byProject.get('garden')!]]) })).toEqual({ figure: tokens(1105, 15), uncounted: 3 })
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map() })).toEqual({ figure: tokens(1105, 15), uncounted: 3 })
      // the lens decides which projects without time come in
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map(), include: (p: string) => p === 'kitchen' })).toEqual({ figure: tokens(5, 5), uncounted: 0 })
    })

    it('sums only the projects with Claude Code time, and their uncounted chats, under an agent lens', () => {
      expect(totalFigure({ mode: 'ready', timeline, byProject, include: lens })).toEqual({ figure: tokens(1100, 10), uncounted: 3 })
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map([['garden', byProject.get('garden')!]]), include: lens })).toEqual({ figure: tokens(100, 10), uncounted: 1 })
    })

    it('says not counted when the projects in view have no counted tokens and chats that could not be counted', () => {
      const bad = readTimelineBody({
        timeline: { startMs: 0, bucketMs: 10, total: { in: 0, out: 0 }, chats: 1, counting: false, uncounted: 1, projects: { garden: { in: [5, 0], out: [0, 0], uncounted: 0 }, orchard: { in: [0, 0], out: [0, 0], uncounted: 1 } } },
      })
      const only = new Map([['orchard', byProject.get('orchard')!]])
      expect(totalFigure({ mode: 'ready', timeline: bad, byProject: only, include: lens })).toEqual({ figure: { kind: 'uncounted' }, uncounted: 1 })
      // with every project in, garden's 5 are counted beside orchard's chat that was not
      expect(totalFigure({ mode: 'ready', timeline: bad, byProject: only })).toEqual({ figure: tokens(5, 0), uncounted: 1 })
      expect(toolsLine({ byTool: tools([['claude-code', H]]), figure: { kind: 'uncounted' }, uncounted: 1, mode: 'ready' })[0]!.rest).toBe('1h · not counted')
    })

    it('has no figure without such a project, and follows the mode otherwise', () => {
      // release 2: a Copilot project (kitchen) has a figure when the reply has a Copilot part, and none without one
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map([['kitchen', byProject.get('kitchen')!]]), include: lens })).toEqual({ figure: null, uncounted: 0 })
      const withParts = { ...timeline!, parts: { copilot: { ...timeline!, projects: new Map(), chats: 0, uncounted: 0 }, opencode: null } }
      expect(totalFigure({ mode: 'ready', timeline: withParts, byProject: new Map([['kitchen', byProject.get('kitchen')!]]), include: lens })).toEqual({ figure: { kind: 'none' }, uncounted: 0 })
      expect(totalFigure({ mode: 'counting', timeline: null, byProject }).figure).toEqual({ kind: 'counting' })
      expect(totalFigure({ mode: 'uncounted', timeline: null, byProject }).figure).toEqual({ kind: 'uncounted' })
      expect(totalFigure({ mode: 'off', timeline: null, byProject }).figure).toEqual({ kind: 'off' })
      expect(totalFigure({ mode: 'hidden', timeline: null, byProject }).figure).toEqual({ kind: 'hidden' })
      expect(totalFigure({ mode: 'ready', timeline, byProject: new Map([['garden', { tools: tools([['claude-code', H]]), chats: 1 }]]), include: lens }).figure).toEqual(tokens(100, 10))
      const empty = readTimelineBody({ timeline: { startMs: 0, bucketMs: 10, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0, projects: {} } })
      expect(totalFigure({ mode: 'ready', timeline: empty, byProject }).figure).toEqual({ kind: 'none' })
    })
  })

  describe('the owner-approved words', () => {
    describe('toolsLine', () => {
      const byTool = tools([['claude-code', 5 * H + 47 * M], ['copilot', H + 35 * M], ['opencode', 20 * M], ['other', 20 * M]])
      it('lists each tool in order with its words', () => {
        // release 2: Copilot and OpenCode show their own figures (release 1 said "tokens n/a")
        const figures = new Map([['copilot', tokens(300_000, 10_000)], ['opencode', tokens(40_000, 8_000)]])
        expect(toolsLine({ byTool, figure: tokens(2_000_000, 200_000), uncounted: 0, mode: 'ready', figures })).toEqual([
          { name: 'Claude Code', rest: '5h 47m · 2.2M tokens', tool: 'claude-code', time: '5h 47m' },
          { name: 'Copilot', rest: '1h 35m · 310k tokens', tool: 'copilot', time: '1h 35m' },
          { name: 'OpenCode', rest: '20m · 48k tokens', tool: 'opencode', time: '20m' },
          { name: 'Other', rest: '20m', tool: 'other', time: '20m' },
        ])
      })

      it('says why Copilot or OpenCode has no tokens, and shows only their time without a figure (release 2)', () => {
        const rest = (figures: Map<string, Parameters<typeof toolsLine>[0]['figure']>) => toolsLine({ byTool, figure: tokens(1, 0), uncounted: 0, mode: 'ready', figures: figures as never }).slice(1, 3).map((l) => l.rest)
        expect(rest(new Map([['copilot', { kind: 'none' }], ['opencode', { kind: 'none' }]]))).toEqual(['1h 35m · counted when chats end', '20m · no tokens counted'])
        expect(rest(new Map([['copilot', { kind: 'counting' }], ['opencode', { kind: 'uncounted' }]]))).toEqual(['1h 35m · calculating…', '20m · not counted'])
        expect(rest(new Map())).toEqual(['1h 35m', '20m'])
      })

      it('leaves out a tool with no time', () => {
        expect(toolsLine({ byTool: tools([['claude-code', H], ['copilot', 0], ['other', 5 * M]]), figure: tokens(1000, 0), uncounted: 0, mode: 'ready' }).map((l) => l.name)).toEqual(['Claude Code', 'Other'])
        expect(toolsLine({ byTool: new Map(), figure: null, uncounted: 0, mode: 'ready' })).toEqual([])
      })

      it('adds the chats that could not be counted, only when tokens are ready', () => {
        const one = (uncounted: number, mode: string, figure: Parameters<typeof toolsLine>[0]['figure']) =>
          toolsLine({ byTool: tools([['claude-code', H]]), figure, uncounted, mode })[0]!.rest
        expect(one(2, 'ready', tokens(2_000_000, 200_000))).toBe('1h · 2.2M tokens · 2 chats not counted')
        expect(one(1, 'ready', tokens(2_000_000, 200_000))).toBe('1h · 2.2M tokens · 1 chat not counted')
        expect(one(2, 'counting', { kind: 'counting' })).toBe('1h · calculating…')
        expect(one(2, 'uncounted', { kind: 'uncounted' })).toBe('1h · not counted')
        expect(one(0, 'ready', { kind: 'none' })).toBe('1h · no tokens counted')
      })

      it('shows times only while tokens are off', () => {
        expect(toolsLine({ byTool, figure: { kind: 'off' }, uncounted: 2, mode: 'off' })).toEqual([
          { name: 'Claude Code', rest: '5h 47m', tool: 'claude-code', time: '5h 47m' },
          { name: 'Copilot', rest: '1h 35m', tool: 'copilot', time: '1h 35m' },
          { name: 'OpenCode', rest: '20m', tool: 'opencode', time: '20m' },
          { name: 'Other', rest: '20m', tool: 'other', time: '20m' },
        ])
        expect(toolsLine({ byTool, figure: { kind: 'hidden' }, uncounted: 0, mode: 'hidden' }).map((l) => l.rest)).toEqual(['5h 47m', '1h 35m', '20m', '20m'])
      })
    })

    it('laneTail', () => {
      expect(laneTail(3 * H + 12 * M, tokens(1_000_000, 200_000))).toBe('3h 12m · 1.2M')
      expect(laneTail(30 * M, { kind: 'none' })).toBe('30m · —')
      expect(laneTail(3 * H + 12 * M, { kind: 'counting' })).toBe('3h 12m · calculating…')
      expect(laneTail(3 * H + 12 * M, { kind: 'uncounted' })).toBe('3h 12m · not counted')
      expect(laneTail(3 * H + 12 * M, { kind: 'off' })).toBe('3h 12m')
      expect(laneTail(3 * H + 12 * M, { kind: 'hidden' })).toBe('3h 12m')
    })

    describe('laneSentence', () => {
      const garden = { project: 'garden', workMs: 3 * H + 12 * M, chats: 3 }
      const claude = tools([['claude-code', 3 * H]])
      const split = tokens(1_100_000, 40_000)
      it('says tokens with the split', () => {
        expect(laneSentence({ ...garden, tools: claude, figure: split })).toBe('garden: 3h 12m of agent time over 3 chats · 1.1M tokens (1.1M in · 40k out)')
      })

      it('names the tools whose tokens are not in the figure, and why (release 2)', () => {
        const mixed = tools([['claude-code', 3 * H], ['copilot', H + 5 * M], ['opencode', 20 * M]])
        const figures = (copilot: string, opencode: string) => new Map<string, unknown>([['claude-code', split], ['copilot', { kind: copilot }], ['opencode', { kind: opencode }]]) as never
        expect(laneSentence({ ...garden, tools: mixed, figure: split, figures: figures('none', 'none') }))
          .toBe('garden: 3h 12m of agent time over 3 chats · 1.1M tokens (1.1M in · 40k out); Copilot\'s 1h 5m counted when its chats end')
        expect(laneSentence({ ...garden, tools: mixed, figure: split, figures: figures('uncounted', 'uncounted') }))
          .toBe('garden: 3h 12m of agent time over 3 chats · 1.1M tokens (1.1M in · 40k out); Copilot\'s 1h 5m and OpenCode\'s 20m not counted')
        expect(laneSentence({ ...garden, tools: mixed, figure: split, figures: figures('counting', 'none') }))
          .toBe('garden: 3h 12m of agent time over 3 chats · 1.1M tokens (1.1M in · 40k out); Copilot\'s 1h 5m still calculating')
        expect(laneSentence({ ...garden, tools: tools([['claude-code', 3 * H], ['copilot', H + 5 * M]]), figure: split }))
          .toBe('garden: 3h 12m of agent time over 3 chats · 1.1M tokens (1.1M in · 40k out)')
      })

      it('words a lane with no Claude Code time by its tool', () => {
        const lane = (project: string, workMs: number, entries: Array<[Tool, number]>) => laneSentence({ project, workMs, chats: 1, tools: tools(entries), figure: { kind: 'none' } })
        // release 2: a Copilot lane says when its tokens come; an OpenCode one is counted like Claude Code's
        expect(lane('kitchen', H + 5 * M, [['copilot', H + 5 * M]])).toBe('kitchen: 1h 5m of agent time over 1 chat · Copilot: counted when its chats end')
        expect(lane('greenhouse', 20 * M, [['opencode', 20 * M]])).toBe('greenhouse: 20m of agent time over 1 chat · no tokens counted')
        const both = laneSentence({ project: 'orchard', workMs: H, chats: 1, tools: tools([['copilot', 40 * M], ['opencode', 20 * M]]), figure: { kind: 'none' }, figures: new Map([['copilot', { kind: 'none' }], ['opencode', { kind: 'none' }]]) as never })
        expect(both).toBe('orchard: 1h of agent time over 1 chat · no tokens counted; Copilot\'s 40m counted when its chats end')
        expect(lane('studio', 20 * M, [['other', 20 * M]])).toBe('studio: 20m of agent time over 1 chat')
        expect(laneSentence({ project: 'kitchen', workMs: H, chats: 1, tools: tools([['copilot', H]]), figure: tokens(300_000, 10_000) }))
          .toBe('kitchen: 1h of agent time over 1 chat · 310k tokens (300k in · 10k out)')
      })

      it('says counting, not counted and no tokens counted', () => {
        expect(laneSentence({ ...garden, tools: claude, figure: { kind: 'counting' } })).toBe('garden: 3h 12m of agent time over 3 chats · calculating…')
        expect(laneSentence({ ...garden, tools: claude, figure: { kind: 'uncounted' } })).toBe('garden: 3h 12m of agent time over 3 chats · not counted')
        expect(laneSentence({ ...garden, tools: claude, figure: { kind: 'none' } })).toBe('garden: 3h 12m of agent time over 3 chats · no tokens counted')
      })

      it('adds nothing while tokens are off or hidden', () => {
        const mixed = tools([['claude-code', 3 * H], ['copilot', H]])
        expect(laneSentence({ ...garden, tools: mixed, figure: { kind: 'off' } })).toBe('garden: 3h 12m of agent time over 3 chats')
        expect(laneSentence({ ...garden, tools: mixed, figure: { kind: 'hidden' } })).toBe('garden: 3h 12m of agent time over 3 chats')
      })
    })

    describe('blockTip', () => {
      const claude = tools([['claude-code', H]])
      const base = { from: '10:05', to: '11:40', ms: H + 35 * M }
      it('says the block\'s times, length and tokens', () => {
        expect(blockTip({ ...base, figure: tokens(170_000, 12_000), tools: claude })).toBe('10:05–11:40 · 1h 35m · 182k tokens (170k in · 12k out)')
        expect(blockTip({ ...base, to: 'now', figure: tokens(170_000, 12_000), tools: claude })).toBe('10:05–now · 1h 35m · 182k tokens (170k in · 12k out)')
      })

      it('says what a block with no tokens says', () => {
        expect(blockTip({ ...base, figure: { kind: 'none' }, tools: claude })).toBe('10:05–11:40 · 1h 35m · no tokens counted')
        // release 2: a block never holds Copilot's tokens (they sit where its chat ended), and its tip says so
        expect(blockTip({ ...base, figure: { kind: 'none' }, tools: tools([['copilot', H]]) })).toBe('10:05–11:40 · 1h 35m · Copilot tokens are counted per chat')
        expect(blockTip({ ...base, figure: tokens(170_000, 12_000), tools: tools([['claude-code', H], ['copilot', H]]) }))
          .toBe('10:05–11:40 · 1h 35m · 182k tokens (170k in · 12k out) · Copilot tokens are counted per chat')
        expect(blockTip({ ...base, figure: { kind: 'none' }, tools: tools([['opencode', H]]) })).toBe('10:05–11:40 · 1h 35m · no tokens counted')
        expect(blockTip({ ...base, figure: tokens(9_000, 1_000), tools: tools([['opencode', H]]) })).toBe('10:05–11:40 · 1h 35m · 10k tokens (9k in · 1k out)')
        expect(blockTip({ ...base, figure: { kind: 'none' }, tools: tools([['other', H]]) })).toBe('10:05–11:40 · 1h 35m')
        expect(blockTip({ ...base, figure: { kind: 'counting' }, tools: claude })).toBe('10:05–11:40 · 1h 35m · calculating…')
        expect(blockTip({ ...base, figure: { kind: 'uncounted' }, tools: claude })).toBe('10:05–11:40 · 1h 35m · not counted')
      })

      it('says only times and length while tokens are off', () => {
        expect(blockTip({ ...base, figure: { kind: 'off' }, tools: claude })).toBe('10:05–11:40 · 1h 35m')
        expect(blockTip({ ...base, figure: { kind: 'hidden' }, tools: claude })).toBe('10:05–11:40 · 1h 35m')
      })
    })
  })

  describe('Copilot and OpenCode (release 2)', () => {
    const part = (projects: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ projects, chats: 1, counting: false, uncounted: 0, total: { in: 0, out: 0 }, ...extra })
    // garden: Claude Code 15 in over four buckets; Copilot ended a chat in bucket 3; OpenCode worked in buckets 1 and 2
    const body = (extra: Record<string, unknown> = {}) => reply({
      copilot: part({ garden: { in: [0, 0, 0, 300], out: [0, 0, 0, 30], uncounted: 0 }, kitchen: { in: [0, 50, 0, 0], out: [0, 5, 0, 0], uncounted: 0 } }),
      opencode: part({ garden: { in: [0, 40, 60, 0], out: [0, 4, 6, 0], uncounted: 0 } }),
      ...extra,
    })
    const t = readTimelineBody(body())!
    const all = tools([['claude-code', H], ['copilot', H], ['opencode', H]])

    it('reads each tool\'s part beside Claude Code\'s, and drops only a part it cannot trust', () => {
      expect(t.parts.copilot?.projects.get('garden')).toEqual({ in: [0, 0, 0, 300], out: [0, 0, 0, 30], uncounted: 0 })
      expect(t.parts.opencode).toMatchObject({ startMs: 0, bucketMs: 10, buckets: 4, chats: 1, counting: false })
      expect(readTimelineBody(reply())!.parts).toEqual({ copilot: null, opencode: null })
      const bad = readTimelineBody(body({ copilot: part({ garden: { in: [1, 2], out: [1, 2], uncounted: 0 } }), opencode: part({}, { counting: 'no' }) }))!
      expect(bad.parts).toEqual({ copilot: null, opencode: null })
      expect(bad.projects.get('garden')).toEqual({ in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 0 })
    })

    it('gives each tool its own mode from its part, and Claude Code\'s when the reply has none', () => {
      expect(toolMode('copilot', 'ready', readTimelineBody(body({ copilot: part({}, { counting: true }) })))).toBe('counting')
      expect(toolMode('opencode', 'ready', readTimelineBody(body({ opencode: part({}, { chats: 0, uncounted: 1 }) })))).toBe('uncounted')
      expect(toolMode('opencode', 'counting', t)).toBe('ready')
      expect(toolMode('copilot', 'uncounted', readTimelineBody(reply()))).toBe('uncounted')
      expect(toolMode('copilot', 'off', t)).toBe('off')
      expect(toolMode('claude-code', 'counting', t)).toBe('counting')
    })

    it('adds every counted tool on a lane, and leaves Copilot out of a block', () => {
      expect(figureFor({ mode: 'ready', timeline: t, project: 'garden', tools: all })).toEqual(tokens(15 + 300 + 100, 1 + 30 + 10))
      expect(figureFor({ mode: 'ready', timeline: t, project: 'garden', tools: all, fromMs: 20, toMs: 40, block: true })).toEqual(tokens(4 + 8 + 60, 1 + 6))
      expect(figureFor({ mode: 'ready', timeline: t, project: 'garden', tools: all, fromMs: 20, toMs: 40 })).toEqual(tokens(4 + 8 + 300 + 60, 1 + 30 + 6))
      expect([...figuresFor({ mode: 'ready', timeline: t, project: 'garden', tools: all, block: true }).keys()]).toEqual(['claude-code', 'opencode'])
      expect(figureFor({ mode: 'ready', timeline: t, project: 'garden', tools: tools([['copilot', H]]), block: true })).toEqual({ kind: 'none' })
      expect(figureFor({ mode: 'ready', timeline: t, project: 'kitchen', tools: tools([['copilot', H]]) })).toEqual(tokens(50, 5))
    })

    it('counts a tool\'s tokens while Claude Code is still calculating', () => {
      expect(figureFor({ mode: 'counting', timeline: t, project: 'garden', tools: all })).toEqual(tokens(400, 40))
      expect(figureFor({ mode: 'counting', timeline: t, project: 'garden', tools: tools([['claude-code', H]]) })).toEqual({ kind: 'counting' })
    })

    it('totals each tool over the projects it has time in, and all of them in the total', () => {
      const byProject = new Map([
        ['garden', { tools: all, chats: 3 }],
        ['kitchen', { tools: tools([['copilot', H]]), chats: 1 }],
      ])
      const figures = toolFigures({ mode: 'ready', timeline: t, byProject })
      expect(figures).toEqual(new Map([['claude-code', tokens(15, 1)], ['copilot', tokens(350, 35)], ['opencode', tokens(100, 10)]]))
      expect(totalFigure({ mode: 'ready', timeline: t, byProject })).toEqual({ figure: tokens(465, 46), uncounted: 0 })
      expect(totalFigure({ mode: 'counting', timeline: t, byProject }).figure).toEqual({ kind: 'counting' })
      // under an agent lens, only the projects with time count: kitchen's Copilot chat while Claude Code calculates
      const lens = () => false
      expect(totalFigure({ mode: 'counting', timeline: t, byProject: new Map([['kitchen', byProject.get('kitchen')!]]), include: lens }).figure).toEqual(tokens(50, 5))
      // with every project in, garden's Claude Code tokens are in the total too, so it says calculating while they are
      expect(totalFigure({ mode: 'counting', timeline: t, byProject: new Map([['kitchen', byProject.get('kitchen')!]]) }).figure).toEqual({ kind: 'counting' })
      expect(toolFigures({ mode: 'off', timeline: t, byProject })).toEqual(new Map([['claude-code', { kind: 'off' }], ['copilot', { kind: 'off' }], ['opencode', { kind: 'off' }]]))
    })

    // the owner's week: Copilot's chats are review runs in throwaway folders and OpenCode's one chat is in a folder no
    // agent session names, so neither has agent time; Claude Code has a lane (garden) and a project with no lane (orchard)
    describe('every chat in the range, with agent time or without', () => {
      const week = readTimelineBody(reply({
        projects: { garden: { in: [1, 2, 4, 8], out: [0, 0, 0, 1], uncounted: 0 }, orchard: { in: [0, 100, 0, 0], out: [0, 10, 0, 0], uncounted: 1 } },
        copilot: part({ 'ai-code-review-1-1': { in: [0, 0, 90_000, 0], out: [0, 0, 1_000, 0], uncounted: 0 }, 'ai-code-review-2-1': { in: [0, 0, 0, 97_047], out: [0, 0, 0, 2_000], uncounted: 0 } }),
        opencode: part({ kitchen: { in: [0, 11_800_000, 0, 0], out: [0, 40_000, 0, 0], uncounted: 0 } }),
      }))!
      const byProject = new Map([['garden', { tools: tools([['claude-code', 2 * H]]), chats: 2 }]])
      const byTool = tools([['claude-code', 2 * H]])

      it('adds every project of each tool to the total, each once: the sum is the parts', () => {
        const figures = toolFigures({ mode: 'ready', timeline: week, byProject })
        expect(figures).toEqual(new Map([
          ['claude-code', tokens(115, 11)],
          ['copilot', tokens(187_047, 3_000)],
          ['opencode', tokens(11_800_000, 40_000)],
        ]))
        const total = totalFigure({ mode: 'ready', timeline: week, byProject })
        expect(total).toEqual({ figure: tokens(115 + 187_047 + 11_800_000, 11 + 3_000 + 40_000), uncounted: 1 })
        const parts = [...figures.values()] as Array<{ in: number; out: number }>
        expect(total.figure).toEqual(tokens(parts.reduce((n, f) => n + f.in, 0), parts.reduce((n, f) => n + f.out, 0)))
        // a project with time and tokens in the reply is counted once, not once for its lane and once for the reply
        const both = new Map([...byProject, ['orchard', { tools: tools([['claude-code', H]]), chats: 1 }]])
        expect(totalFigure({ mode: 'ready', timeline: week, byProject: both })).toEqual(total)
      })

      it('puts a tool with tokens and no agent time on the tools line with its tokens only', () => {
        const figures = toolFigures({ mode: 'ready', timeline: week, byProject })
        const { figure, uncounted } = totalFigure({ mode: 'ready', timeline: week, byProject })
        expect(toolsLine({ byTool, figure: figures.get('claude-code')!, uncounted, mode: 'ready', figures })).toEqual([
          { name: 'Claude Code', rest: '2h · 126 tokens · 1 chat not counted', tool: 'claude-code', time: '2h' },
          { name: 'Copilot', rest: '190k tokens', tool: 'copilot', time: '' },
          { name: 'OpenCode', rest: '11M tokens', tool: 'opencode', time: '' },
        ])
      })

      it('says calculating or not counted for such a tool, and leaves it out while tokens are off or hidden', () => {
        const line = (timeline: typeof week, mode = 'ready') => {
          const figures = toolFigures({ mode, timeline, byProject })
          return toolsLine({ byTool, figure: figures.get('claude-code') ?? null, uncounted: 0, mode, figures }).map((l) => `${l.name} ${l.rest}`)
        }
        const counting = readTimelineBody(reply({ copilot: part({ 'ai-code-review-1-1': { in: [0, 0, 5, 0], out: [0, 0, 1, 0], uncounted: 0 } }, { counting: true }) }))!
        expect(line(counting)).toEqual(['Claude Code 2h · 16 tokens', 'Copilot calculating…'])
        const bad = readTimelineBody(reply({ opencode: part({ kitchen: { in: [0, 0, 0, 0], out: [0, 0, 0, 0], uncounted: 1 } }, { chats: 0, uncounted: 1 }) }))!
        expect(line(bad)).toEqual(['Claude Code 2h · 16 tokens', 'OpenCode not counted'])
        expect(line(week, 'off')).toEqual(['Claude Code 2h'])
        expect(line(week, 'hidden')).toEqual(['Claude Code 2h'])
        // a part whose projects hold nothing in the range puts no tool on the line
        const quiet = readTimelineBody(reply({ copilot: part({ 'ai-code-review-1-1': { in: [0, 0, 0, 0], out: [0, 0, 0, 0], uncounted: 0 } }) }))!
        expect(line(quiet)).toEqual(['Claude Code 2h · 16 tokens'])
      })

      it('leaves the lanes as they were: a lane counts only the tools with time in it', () => {
        expect(figureFor({ mode: 'ready', timeline: week, project: 'garden', tools: byProject.get('garden')!.tools })).toEqual(tokens(15, 1))
        expect([...figuresFor({ mode: 'ready', timeline: week, project: 'garden', tools: byProject.get('garden')!.tools }).keys()]).toEqual(['claude-code'])
      })
    })
  })

  describe('tipPlacement', () => {
    const card = { left: 100, top: 50, right: 500, bottom: 400, width: 400, height: 350 }
    const tip = { width: 200, height: 30 }
    const bar = (top: number) => ({ left: 250, right: 350, top, bottom: top + 14, width: 100, height: 14 })
    const place = (b: ReturnType<typeof bar>, pointerX: number, t = tip) => tipPlacement({ bar: b, card, tip: t, pointerX })

    it('centres on the pointer above the bar, with a gap', () => {
      expect(place(bar(150), 300)).toEqual({ left: 100, top: 64 })
    })

    it('stays inside the card sideways', () => {
      expect(place(bar(150), 480).left).toBe(192)
      expect(place(bar(150), 105).left).toBe(8)
      expect(place(bar(150), 300, { width: 390, height: 30 }).left).toBe(8)
    })

    it('goes below the bar when there is no room above', () => {
      expect(place(bar(60), 300)).toEqual({ left: 100, top: 30 })
    })

    describe('with a lane\'s own name and tail above the track (the phone card)', () => {
      // the name and tail share a line directly over the track
      const row = { left: 100, right: 500, top: 128, bottom: 146, width: 400, height: 18 }
      const placeAvoiding = (b: ReturnType<typeof bar>, avoid = [row], t = tip) => tipPlacement({ bar: b, card, tip: t, pointerX: 300, avoid })

      it('goes below the track when above would cover them', () => {
        expect(placeAvoiding(bar(150))).toEqual({ left: 100, top: 120 })
      })

      it('stays above when it clears them', () => {
        expect(placeAvoiding(bar(150), [{ ...row, top: 90, bottom: 108 }])).toEqual({ left: 100, top: 64 })
      })

      it('looks only at a name or tail the tip would cross sideways', () => {
        expect(placeAvoiding(bar(150), [{ ...row, left: 250, right: 320, width: 70 }]).top).toBe(120)
        expect(placeAvoiding(bar(150), [{ ...row, left: 100, right: 150, width: 50 }]).top).toBe(64)
        expect(placeAvoiding(bar(150), [{ ...row, left: 420, right: 470, width: 50 }]).top).toBe(64)
      })

      it('ignores a rectangle with no size', () => {
        expect(placeAvoiding(bar(150), [{ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }]).top).toBe(64)
      })

      it('stays inside the card when below would run past its bottom', () => {
        const low = tipPlacement({ bar: bar(385), card, tip, pointerX: 300, avoid: [{ ...row, top: 363, bottom: 381 }] })
        expect(low.top + tip.height).toBeLessThanOrEqual(card.height)
        expect(low.top).toBe(card.height - tip.height)
      })
    })

    it('never covers the bar', () => {
      for (const top of [60, 150, 300]) for (const pointerX of [105, 300, 480]) {
        const b = bar(top)
        const { top: y } = place(b, pointerX)
        const [from, to] = [b.top - card.top, b.bottom - card.top]
        expect(y + tip.height <= from || y >= to, `bar at ${top}, pointer ${pointerX}`).toBe(true)
      }
    })
  })

  describe('the card across two Macs (#787 All view)', () => {
    const body = (macs: unknown) => ({ ...reply(), usage_macs: macs })
    const THIS = { mac: 'this', added: true, why: null, tokens: { garden: 1_000_000, kitchen: 925_000 } }
    const STUDIO = { mac: 'ab12cd34', added: true, why: null, tokens: { garden: 1_405_900, orchard: 577_500 } }

    it('reads each Mac\'s part of the reply', () => {
      expect(readUsageMacs(body([THIS, STUDIO]))).toEqual([THIS, STUDIO])
      expect(readUsageMacs(body([THIS, { mac: 'ab12cd34', added: false, why: 'update', tokens: null }, { mac: 'bb12cd34', added: false, why: 'not_counted', tokens: null }, { mac: 'cc12cd34', added: false, why: 'away', tokens: null }])))
        .toEqual([THIS, { mac: 'ab12cd34', added: false, why: 'update', tokens: null }, { mac: 'bb12cd34', added: false, why: 'not_counted', tokens: null }, { mac: 'cc12cd34', added: false, why: 'away', tokens: null }])
    })

    it('is null when the reply has none or one the page cannot trust', () => {
      expect(readUsageMacs(reply())).toBeNull()
      expect(readUsageMacs(null)).toBeNull()
      expect(readUsageMacs(body('studio'))).toBeNull()
      const bad: unknown[] = [
        null, { ...STUDIO, mac: 'studio' }, { ...STUDIO, mac: 7 }, { ...STUDIO, added: 'yes' }, { ...STUDIO, why: 'later' }, { ...STUDIO, tokens: [1] },
        { ...STUDIO, tokens: { garden: 'many' } }, { ...STUDIO, tokens: { garden: -1 } }, { ...STUDIO, tokens: { garden: Number.NaN } },
      ]
      for (const entry of bad) expect(readUsageMacs(body([THIS, entry])), JSON.stringify(entry)).toBeNull()
    })

    it('splits the sum by Mac, in order, with two decimals, over the projects the lens keeps', () => {
      const label = (mac: string) => (mac === 'this' ? 'This Mac' : 'studio')
      expect(splitTitle([THIS, STUDIO], () => true, label)).toBe('This Mac 1.92M · studio 1.98M')
      expect(splitTitle([THIS, STUDIO], (project) => project !== 'orchard', label)).toBe('This Mac 1.92M · studio 1.4M')
    })

    it('leaves out a closed project', () => {
      const label = (mac: string) => (mac === 'this' ? 'This Mac' : 'studio')
      expect(splitTitle([THIS, STUDIO], (project) => project !== 'garden', label)).toBe('This Mac 925k · studio 577k')
    })

    it('says why a Mac is not in the sum as a tools-line entry, and nothing for a Mac added or not asked', () => {
      expect(studioToolLine({ mac: 'ab12cd34', added: false, why: 'update', tokens: null }, 'studio')).toEqual({ name: 'studio', rest: 'update to add its figures', joiner: ': ' })
      expect(studioToolLine({ mac: 'ab12cd34', added: false, why: 'not_counted', tokens: null }, 'studio')).toEqual({ name: 'studio', rest: 'not counted', joiner: ': ' })
      expect(studioToolLine({ mac: 'ab12cd34', added: false, why: 'away', tokens: null }, 'studio')).toBeNull()
      expect(studioToolLine(STUDIO, 'studio')).toBeNull()
    })

    it('skips a Mac that has no figures', () => {
      expect(splitTitle([THIS, { mac: 'ab12cd34', added: false, why: 'update', tokens: null }], () => true, () => 'This Mac')).toBe('This Mac 1.92M')
    })
  })
})

describe('chart ranges, clipping, shares and blocks (release 5)', () => {
  const H = 3_600_000
  const at = (hm: string) => Date.parse(`2026-03-04T${hm}:00Z`)
  it('names the three ranges with their buckets (design 5 Chart range)', () => {
    expect(CHART_RANGES).toEqual({ '24h': { ms: 86_400_000, bucketMs: 3_600_000, n: 24 }, '7d': { ms: 604_800_000, bucketMs: 14_400_000, n: 42 }, '30d': { ms: 2_592_000_000, bucketMs: 86_400_000, n: 30 } })
    for (const r of Object.values(CHART_RANGES)) expect(r.ms / r.bucketMs).toBe(r.n)
    expect([CHART_RANGES, ...Object.values(CHART_RANGES)].every((r) => Object.isFrozen(r))).toBe(true)
  })
  it('clips a span as agentTime does, a live one to the end', () => {
    const closed = { started_at: '2026-03-04T13:30:00Z', ended_at: '2026-03-04T14:30:00Z', effective_ended_at: null }
    const live = { started_at: '2026-03-04T14:30:00Z', ended_at: null, effective_ended_at: null }
    expect(clipSpan(closed, at('14:00'), at('15:00'))).toEqual({ from: at('14:00'), to: at('14:30') })
    expect(clipSpan(live, at('14:00'), at('15:00'))).toEqual({ from: at('14:30'), to: at('15:00') })
    expect(clipSpan(closed, at('14:30'), at('15:00'))).toBeNull()
  })
  it('gives shares by largest remainder that add to 100 (spec 4.4)', () => {
    expect(shares([430, 395, 200])).toEqual([42, 39, 19])
    expect(shares([1, 1, 1])).toEqual([34, 33, 33])
    expect(shares([0, 0])).toEqual([])
    expect(shares([])).toEqual([])
  })
  it('names six projects, a lone seventh, and folds two or more into "others" (F1)', () => {
    const by = (n: number) => new Map(Array.from({ length: n }, (_, i) => [`p${i}`, { tools: tools([['claude-code', (n - i) * H]]), chats: 1 }] as const))
    expect(projectBlocks(by(7)).map((b) => ('others' in b ? `others ${b.others}` : b.project))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'])
    const eight = projectBlocks(by(8))
    expect(eight.map((b) => ('others' in b ? `others ${b.others}` : b.project))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'others 2'])
    expect(eight.at(-1)!.ms).toBe(3 * H)
    expect(eight.reduce((sum, b) => sum + b.share, 0)).toBe(100)
    expect(eight.map((b) => b.share)).toEqual([22, 20, 17, 14, 11, 8, 8])
    expect(projectBlocks(new Map([['b', { tools: tools([['copilot', H]]), chats: 1 }], ['a', { tools: tools([['copilot', H]]), chats: 1 }], ['z', { tools: new Map(), chats: 1 }]]))
      .map((b) => ('project' in b ? b.project : ''))).toEqual(['a', 'b'])
  })
  it('groups token buckets into chart buckets only when tokens are ready and the buckets divide', () => {
    const timeline = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [1, 2, 3, 4, 5, 6, 7, 8], out: [10, 10, 10, 10, 10, 10, 10, 10], uncounted: 0 } } } })
    const byProject = new Map([['garden', { tools: tools([['claude-code', H]]), chats: 1 }]])
    const include = () => true
    expect(tokenSeries({ mode: 'ready', timeline, byProject, include, chartBucketMs: H })).toEqual([11, 12, 13, 14, 15, 16, 17, 18])
    expect(tokenSeries({ mode: 'ready', timeline, byProject, include, chartBucketMs: 4 * H })).toEqual([50, 66])
    expect(tokenSeries({ mode: 'ready', timeline, byProject, include, chartBucketMs: 1.5 * H })).toBeNull()
    expect(tokenSeries({ mode: 'counting', timeline, byProject, include, chartBucketMs: H })).toBeNull()
    expect(tokenSeries({ mode: 'ready', timeline, byProject, include, chartBucketMs: 0 })).toBeNull()
  })
  it("adds the parts the card's lens keeps, the same sum as totalFigure (L3)", () => {
    const timeline = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [1, 2], out: [10, 10], uncounted: 0 }, orchard: { in: [100, 0], out: [0, 0], uncounted: 0 } } } })
    const byProject = new Map([['garden', { tools: tools([['claude-code', H]]), chats: 1 }]])
    const sum = (series: number[] | null) => series!.reduce((total, n) => total + n, 0)
    for (const [include, series] of [[() => true, [111, 12]], [(project: string) => project !== 'orchard', [11, 12]]] as const) {
      const got = tokenSeries({ mode: 'ready', timeline, byProject, include, chartBucketMs: H })
      expect(got).toEqual(series)
      const figure = totalFigure({ mode: 'ready', timeline, byProject, include }).figure as { in: number; out: number }
      expect(sum(got)).toBe(figure.in + figure.out)
    }
  })
  it('adds only the parts totalFigure counts: none missing, none still counting', () => {
    const include = () => true
    const body = (copilot?: object) => ({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [1, 2], out: [10, 10], uncounted: 0 } }, ...(copilot ? { copilot } : {}) } })
    const kitchen = (counting: boolean) => ({ counting, chats: 1, uncounted: 0, projects: { kitchen: { in: [100, 0], out: [5, 0], uncounted: 0 } } })
    const both = new Map([['garden', { tools: tools([['claude-code', H]]), chats: 1 }], ['kitchen', { tools: tools([['copilot', H]]), chats: 1 }]])
    expect(tokenSeries({ mode: 'ready', timeline: readTimelineBody(body()), byProject: both, include, chartBucketMs: H })).toEqual([11, 12])
    expect(tokenSeries({ mode: 'ready', timeline: readTimelineBody(body(kitchen(true))), byProject: both, include, chartBucketMs: H })).toEqual([11, 12])
    const ready = readTimelineBody(body(kitchen(false)))
    expect(tokenSeries({ mode: 'ready', timeline: ready, byProject: both, include, chartBucketMs: H })).toEqual([116, 12])
    expect(totalFigure({ mode: 'ready', timeline: ready, byProject: both, include }).figure).toEqual({ kind: 'tokens', in: 103, out: 25 })
  })
  it('gives zero tokens a series of zeros', () => {
    const zero = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [0, 0], out: [0, 0], uncounted: 0 } } } })
    expect(tokenSeries({ mode: 'ready', timeline: zero, byProject: new Map([['garden', { tools: tools([['claude-code', H]]), chats: 1 }]]), include: () => true, chartBucketMs: H })).toEqual([0, 0])
  })
})

describe('chart series on solid time (release 5, L3)', () => {
  const at = (hm: string) => Date.parse(`2026-03-04T${hm}:00Z`)
  const stamp = (hm: string) => new Date(at(hm)).toISOString()
  const sp = (session: string, project: string, agent: string, started: string, active: string, ended: string | null) =>
    ({ session, project, agent, stream: null, doing: 'Pick pears', started_at: stamp(started), last_active_at: stamp(active), ended_at: ended ? stamp(ended) : null, effective_ended_at: null })
  const spans = [
    sp('s1', 'garden', 'claude-code', '12:30', '13:30', '13:30'),
    sp('s2', 'kitchen', 'copilot', '13:00', '13:10', '13:30'),
    sp('s3', 'garden', 'opencode', '14:40', '14:58', null),
  ]

  it("puts each claim's solid time in the buckets it crosses, and zeros in a range with none", () => {
    expect(agentTimeSeries(spans, at('12:00'), at('15:00'), H)).toEqual([30 * M, 40 * M, 20 * M])
    expect(agentTimeSeries(spans, at('12:00'), at('15:00'), H, 'kitchen')).toEqual([0, 10 * M, 0])
    expect([agentTimeSeries([], at('12:00'), at('15:00'), H), sessionsSeries([], at('12:00'), at('15:00'), H)]).toEqual([[0, 0, 0], [0, 0, 0]])
  })
  it('skips a claim with no project, as agentTime does', () => {
    const bare = [{ ...sp('s5', '', 'claude-code', '12:00', '12:30', '12:30'), project: null }]
    expect([agentTimeSeries(bare, at('12:00'), at('13:00'), H), sessionsSeries(bare, at('12:00'), at('13:00'), H), agentTime(bare, at('12:00'), at('13:00')).totalMs]).toEqual([[0], [0], 0])
  })
  it('counts less than agentTime, which counts claim time', () => {
    const solid = agentTimeSeries(spans, at('12:00'), at('15:00'), H).reduce((a, b) => a + b, 0)
    expect(solid).toBe(90 * M)
    expect(agentTime(spans, at('12:00'), at('15:00')).totalMs).toBe(110 * M)
  })
  it('honours a held claim through ctx.rows', () => {
    const held = [sp('s4', 'garden', 'claude-code', '14:00', '14:10', null)]
    expect(agentTimeSeries(held, at('14:00'), at('15:00'), H)).toEqual([10 * M])
    expect(agentTimeSeries(held, at('14:00'), at('15:00'), H, null, { rows: [{ session: 's4', claim_until: stamp('15:30') }] })).toEqual([60 * M])
  })
  it('counts the most sessions with solid time at once in each bucket', () => {
    expect(sessionsSeries(spans, at('12:00'), at('15:00'), H)).toEqual([1, 2, 1])
    const twice = [sp('s1', 'garden', 'claude-code', '12:10', '12:40', '12:40'), sp('s1', 'garden', 'claude-code', '12:20', '12:50', '12:50')]
    expect(sessionsSeries(twice, at('12:00'), at('13:00'), H)).toEqual([1])
    const one = (session: string, from: string, to: string) => sp(session, 'garden', 'claude-code', from, to, to)
    // two sessions one after the other in the hour, two back to back, two that overlap
    expect(sessionsSeries([one('a', '12:00', '12:20'), one('b', '12:30', '12:50')], at('12:00'), at('13:00'), H)).toEqual([1])
    expect(sessionsSeries([one('a', '12:00', '12:30'), one('b', '12:30', '13:00')], at('12:00'), at('13:00'), H)).toEqual([1])
    expect(sessionsSeries([one('a', '12:00', '12:40'), one('b', '12:30', '13:00')], at('12:00'), at('13:00'), H)).toEqual([2])
  })
})
