// @vitest-environment jsdom
// Release 5 (F-D): the Agents tiles and panel, painted from the input, patched in place.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installAgentFigures } from '../../public/agent-figures.js'
import { readTimelineBody } from '../../public/dash-tokens.js'

const H = 3_600_000
const at = (hm: string) => Date.parse(`2026-03-04T${hm}:00Z`)
const iso = (hm: string) => new Date(at(hm)).toISOString()
const nowMs = at('15:00')
const sp = (session: string, project: string, agent: string, started: string, active: string, ended: string | null) =>
  ({ session, project, agent, stream: null, doing: 'Pick pears', started_at: iso(started), last_active_at: iso(active), ended_at: ended ? iso(ended) : null, effective_ended_at: null })
const SPANS = [sp('g1', 'garden', 'claude-code', '10:00', '12:00', '12:00'), sp('k1', 'kitchen', 'copilot', '13:00', '13:10', '13:30')]
const card = (session: string, base: string) => ({ id: `session:${session}`, session, sessions: [session], place: 'main', base })
const CARDS = [card('g1', 'working'), card('w1', 'working'), card('k1', 'idle')]

let stats: HTMLElement
let usage: HTMLElement
const deps = { slotOf: (p: string) => ({ garden: '1', kitchen: '2' } as Record<string, string>)[p] ?? '3', openTokenSettings: vi.fn() }
const input = (more: Record<string, unknown> = {}) => ({
  range: '24h', nowMs, spans: SPANS, error: false, rows: [], cards: CARDS, mode: 'off', timeline: null, include: () => true,
  place: 'This Mac', phrase: 'on This Mac', thisMacOnly: false, split: null, extraLines: [], ...more,
}) as never
const tile = (f: string) => stats.querySelector<HTMLElement>(`.stat[data-figure="${f}"]`)
const said = (f: string) => tile(f)!.querySelector('.stat-figure .visually-hidden')!.textContent

beforeEach(() => {
  document.body.innerHTML = '<section id="agentsStats" class="stats" hidden></section><section id="agentsUsage" class="usage-panel" hidden></section>'
  stats = document.getElementById('agentsStats')!
  usage = document.getElementById('agentsUsage')!
  deps.openTokenSettings.mockClear()
})

describe('installAgentFigures (release 5)', () => {
  it("writes each tile's text from its own attributes (L3, F4)", () => {
    installAgentFigures({ stats, usage, deps }).paint(input())
    expect(stats.hidden).toBe(false)
    expect(stats.getAttribute('aria-label')).toBe('Usage on This Mac, last 24 hours')
    expect([...stats.querySelectorAll('.stat')].map((el) => (el as HTMLElement).dataset.figure)).toEqual(['time', 'tokens', 'sessions'])
    const time = tile('time')!
    expect([time.dataset.range, time.dataset.endMs, time.dataset.ms]).toEqual(['24h', String(nowMs), String(9_000_000)])
    expect(said('time')).toBe('2h 30m')
    expect(time.querySelectorAll('svg.dot-fig')).toHaveLength(2)
    expect([...time.querySelectorAll('.fig-unit')].map((el) => el.textContent)).toEqual(['h', 'm'])
    expect(time.querySelector('.stat-label')!.textContent).toBe('Agent time')
    expect(time.querySelector('.stat-sub')!.textContent).toBe('This Mac, last 24 hours')
    const chart = time.querySelector('svg.stat-chart')!
    expect([chart.hasAttribute('hidden'), chart.getAttribute('data-sum')]).toEqual([false, String(7_800_000)])
    expect(chart.querySelector('.stat-line')!.getAttribute('d')!.split('L')).toHaveLength(24)
    expect(chart.querySelector('.stat-line')!.getAttribute('d')).toContain('L198.26,6')
    expect([...time.querySelectorAll('.stat-axis span')].map((el) => el.textContent)).toEqual(['24h ago', '12h', 'now'])
    const sessions = tile('sessions')!
    expect([sessions.dataset.working, said('sessions'), sessions.querySelector('.stat-sub')!.textContent]).toEqual(['2', '2 working', '1 quiet'])
  })

  it('puts each chart first in its tile, so the text is drawn over it (spec 4.4)', () => {
    installAgentFigures({ stats, usage, deps }).paint(input())
    for (const f of ['time', 'tokens', 'sessions']) expect(tile(f)!.firstElementChild!.matches('svg.stat-chart'), f).toBe(true)
  })

  it('splits time by project in whole shares that add to 100, and by tool (F1, F3)', () => {
    installAgentFigures({ stats, usage, deps }).paint(input())
    const blocks = [...usage.querySelectorAll<HTMLElement>('.ap-block')]
    expect(blocks.map((b) => [b.dataset.project, b.dataset.share, b.dataset.ms])).toEqual([['garden', '80', String(2 * H)], ['kitchen', '20', String(H / 2)]])
    expect(blocks.map((b) => b.querySelector('.ap-name')!.textContent)).toEqual(['garden', 'kitchen'])
    expect([...usage.querySelectorAll<HTMLElement>('.ap-seg')].map((s) => s.dataset.slot)).toEqual(['1', '2'])
    expect([...usage.querySelectorAll<HTMLElement>('.at-seg')].map((s) => [s.dataset.tool, s.dataset.ms])).toEqual([['claude-code', String(2 * H)], ['copilot', String(H / 2)]])
    expect([...usage.querySelectorAll('.at-legend .at-name')].map((el) => el.textContent)).toEqual(['Claude Code', 'Copilot'])
    expect(usage.querySelector('.ap-empty')!.hasAttribute('hidden')).toBe(true)
  })

  it('names six projects, then folds the rest into stone "others"', () => {
    const end = (i: number) => `0${i}:${String((8 - i) * 5).padStart(2, '0')}`
    const eight = Array.from({ length: 8 }, (_, i) => sp(`s${i}`, `p${i}`, 'claude-code', `0${i}:00`, end(i), end(i)))
    installAgentFigures({ stats, usage, deps }).paint(input({ spans: eight }))
    const last = usage.querySelector<HTMLElement>('.ap-block[data-others]')!
    expect([usage.querySelectorAll('.ap-block').length, last.dataset.others, last.querySelector('.ap-name')!.textContent]).toEqual([7, '2', '2 others'])
    expect(usage.querySelector<HTMLElement>('.ap-seg[data-others]')!.dataset.slot).toBe('stone')
  })

  it("shows tokens only while they are counted, and today's words otherwise (F7)", () => {
    const timeline = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [1000, 0], out: [200, 0], uncounted: 0 } } } })
    const figures = installAgentFigures({ stats, usage, deps })
    figures.paint(input({ mode: 'ready', timeline }))
    const tokens = tile('tokens')!
    expect([said('tokens'), tokens.dataset.tokensIn, tokens.dataset.tokensOut, tokens.querySelector('.stat-sub')!.textContent]).toEqual(['1.2k', '1000', '200', '1k in · 200 out'])
    figures.paint(input({ mode: 'ready', timeline, thisMacOnly: true, split: 'This Mac 1.2k · studio 300' }))
    expect([tokens.querySelector('.stat-sub')!.textContent, tokens.getAttribute('title')]).toEqual(['This Mac only', 'This Mac 1.2k · studio 300'])
    figures.paint(input({ mode: 'counting' }))
    expect([tokens.querySelector('.stat-word')!.textContent, tokens.hasAttribute('data-tokens-in')]).toEqual(['calculating…', false])
    figures.paint(input({ mode: 'off' }))
    expect(tokens.querySelector('.stat-word')!.textContent).toBe('Off')
    const button = tokens.querySelector<HTMLButtonElement>('.stat-sub button.stat-action')!
    expect(button.textContent).toBe('Turn on in Settings')
    button.click()
    expect(deps.openTokenSettings).toHaveBeenCalledTimes(1)
    expect(tile('tokens')).toBe(tokens)
  })

  it('puts each tool its own tokens on the by-tool legend, and says when none were counted', () => {
    const copilot = { counting: false, chats: 1, uncounted: 0, projects: { kitchen: { in: [300, 0], out: [30, 0], uncounted: 0 } } }
    const timeline = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [1000, 0], out: [200, 0], uncounted: 0 } }, copilot } })
    const figures = installAgentFigures({ stats, usage, deps })
    figures.paint(input({ mode: 'ready', timeline }))
    expect(said('tokens')).toBe('1.5k')
    const rest = (tool: string) => usage.querySelector(`.at-legend li[data-tool="${tool}"] .at-rest`)!.textContent
    expect([rest('claude-code'), rest('copilot')]).toEqual([' · 1.2k tokens', ' · 330 tokens'])
    const zero = readTimelineBody({ timeline: { startMs: at('00:00'), bucketMs: H, counting: false, chats: 1, uncounted: 0, projects: { garden: { in: [0, 0], out: [0, 0], uncounted: 0 } } } })
    figures.paint(input({ mode: 'ready', timeline: zero }))
    const tokens = tile('tokens')!
    expect([tokens.querySelector('.stat-word')!.textContent, tokens.hasAttribute('data-tokens-in'), tokens.querySelector('svg.stat-chart:not([hidden])')]).toEqual(['no tokens counted', false, null])
  })

  it('gives a guest two tiles (F7)', () => {
    installAgentFigures({ stats, usage, deps }).paint(input({ mode: 'hidden' }))
    expect([stats.querySelectorAll('.stat').length, stats.dataset.tiles]).toEqual([2, '2'])
  })

  it("says 0m with no chart and the panel's empty line, for each range (F6, F4)", () => {
    const figures = installAgentFigures({ stats, usage, deps })
    figures.paint(input({ spans: [] }))
    expect([said('time'), tile('time')!.querySelector('svg.stat-chart')!.hasAttribute('hidden')]).toEqual(['0m', true])
    expect(usage.querySelector('.ap-empty:not([hidden])')!.textContent).toBe('No agent time in the last 24 hours')
    figures.paint(input({ spans: [], range: '7d' }))
    expect(usage.querySelector('.ap-empty')!.textContent).toBe('No agent time in the last 7 days')
    expect([...tile('time')!.querySelectorAll('.stat-axis span')].map((el) => el.textContent)).toEqual(['7d ago', '3.5d', 'now'])
  })

  it('says History unavailable and hides the panel when history failed (F6)', () => {
    installAgentFigures({ stats, usage, deps }).paint(input({ spans: null, error: true }))
    expect([tile('time')!.querySelector('.stat-word')!.textContent, tile('time')!.hasAttribute('data-ms'), usage.hidden]).toEqual(['History unavailable', false, true])
  })

  it('shows no money sign, and patches in place', () => {
    const figures = installAgentFigures({ stats, usage, deps })
    figures.paint(input())
    const time = tile('time')
    const block = usage.querySelector('.ap-block[data-project="garden"]')
    figures.paint(input({ range: '7d' }))
    expect([tile('time'), usage.querySelector('.ap-block[data-project="garden"]')]).toEqual([time, block])
    expect(`${stats.textContent}${usage.textContent}`).not.toContain('$')
  })
  it('writes nothing when painted again with the same input (L1, L11)', () => {
    const figures = installAgentFigures({ stats, usage, deps })
    for (const more of [{}, { mode: 'off' }, { spans: null, error: true }, { mode: 'hidden', range: '30d' }]) {
      figures.paint(input(more))
      const seen: MutationRecord[] = []
      const watch = new MutationObserver((records) => seen.push(...records))
      for (const host of [stats, usage]) watch.observe(host, { subtree: true, childList: true, attributes: true, characterData: true })
      figures.paint(input(more))
      seen.push(...watch.takeRecords())
      watch.disconnect()
      expect(seen, JSON.stringify(more)).toHaveLength(0)
    }
    figures.paint(input())
    expect([...usage.querySelectorAll<HTMLElement>('.ap-seg')].map((s) => s.style.flexGrow)).toEqual(['120', '30'])
  })
})
