// @vitest-environment jsdom
// #693: agent time and tokens on Home's activity card. The total, the tools line, each lane's tail and sentence, the read
// of /api/usage?range= (only when the card shows, counting is on and the reader is the owner) and Settings' switch.
// The route is answered by a made-up body, except the last test, which runs the real route over a scratch home. Synthetic only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { createChatUsage } from '../../src/chat-usage.js'
import { endActivity, insertItem, upsertActivity } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import type { ViewerOpts } from '../../src/viewer.js'
import { blockTip } from '../../public/dash-tokens.js'
import { formatTokens } from '../../public/usage.js'
import { scratchDir } from '../scratch.js'
import { T0, answerInput, bootApp, click, expectConsoleError, freshDb, pollTick, row, settle, showAgents, showInbox, type, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; Reflect.deleteProperty(window, 'agentInboxDesk') })

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const COUNT_KEY = 'agent-inbox-count-tokens'

function span(d: Database.Database, session: string, project: string, agent: string, startMs: number, endMs: number): void {
  vi.setSystemTime(startMs)
  upsertActivity(d, { project, stream: 'main', agent, session, doing: `Work for ${session}` })
  vi.setSystemTime(endMs)
  endActivity(d, session)
}

/** garden: three overlapping Claude Code chats and a Copilot chat (1h 20m); kitchen: Copilot; greenhouse: OpenCode; studio: Gemini. */
function seed(d: Database.Database): void {
  const at = T0 - 5 * HOUR
  for (const n of [1, 2, 3]) span(d, `garden-${n}`, 'garden', 'claude-code', at, at + 20 * MIN)
  span(d, 'garden-copilot', 'garden', 'copilot', at + HOUR, at + HOUR + 20 * MIN)
  span(d, 'kitchen-1', 'kitchen', 'copilot', at + 2 * HOUR, at + 2 * HOUR + 20 * MIN)
  span(d, 'greenhouse-1', 'greenhouse', 'opencode', at + 3 * HOUR, at + 3 * HOUR + 20 * MIN)
  span(d, 'studio-1', 'studio', 'gemini', at + 4 * HOUR, at + 4 * HOUR + 20 * MIN)
  vi.setSystemTime(T0)
}

interface BodyOpts {
  startMs?: number
  bucketMs?: number
  buckets?: number
  projects?: Record<string, Array<[number, number, number]>>
  uncountedBy?: Record<string, number>
  counting?: boolean
  chats?: number
  uncounted?: number
  /** #693 release 2: Copilot's and OpenCode's parts, as `projects`; null leaves them out, as an older viewer's reply */
  parts?: { copilot?: Record<string, Array<[number, number, number]>>; opencode?: Record<string, Array<[number, number, number]>> } | null
}

/** The route's reply for a range: each project's tokens in buckets, from [msFromStart, in, out] events. */
function timelineBody({ startMs = T0 - DAY, bucketMs = 5 * MIN, buckets = 288, projects = {}, uncountedBy = {}, counting = false, chats = 1, uncounted = 0, parts = {} }: BodyOpts = {}) {
  const lists = (byName: Record<string, Array<[number, number, number]>>, uncountedOf: Record<string, number> = {}) => {
    const out: Record<string, { in: number[]; out: number[]; uncounted: number }> = {}
    for (const [name, events] of Object.entries(byName)) {
      const p = { in: new Array<number>(buckets).fill(0), out: new Array<number>(buckets).fill(0), uncounted: uncountedOf[name] ?? 0 }
      for (const [ms, tokensIn, tokensOut] of events) {
        const k = Math.min(buckets - 1, Math.floor(ms / bucketMs))
        p.in[k]! += tokensIn
        p.out[k]! += tokensOut
      }
      out[name] = p
    }
    return out
  }
  const part = (byName: Record<string, Array<[number, number, number]>> = {}) =>
    ({ projects: lists(byName), total: { in: 0, out: 0 }, chats: Object.keys(byName).length, counting: false, uncounted: 0 })
  const tools = parts === null ? {} : { copilot: part(parts.copilot), opencode: part(parts.opencode) }
  return { timeline: { startMs, bucketMs, projects: lists(projects, uncountedBy), total: { in: 0, out: 0 }, chats, counting, uncounted, ...tools } }
}

const GARDEN_TOKENS = { garden: [[DAY - 20 * MIN, 1_000_000, 30_000], [DAY - 10 * MIN, 100_000, 10_000]] as Array<[number, number, number]> }

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

interface Rig {
  reads: string[]
  answer: { current: (url: string) => Response | Promise<Response> }
}

async function boot(opts: { body?: (url: string) => unknown; answer?: (url: string) => Response | Promise<Response>; before?: () => void; viewer?: ViewerOpts; seeded?: (d: Database.Database) => void } = {}): Promise<Rig> {
  db = freshDb()
  ;(opts.seeded ?? seed)(db)
  opts.before?.()
  const rig: Rig = { reads: [], answer: { current: opts.answer ?? ((url) => json(opts.body ? opts.body(url) : timelineBody({ projects: GARDEN_TOKENS }))) } }
  await bootApp(db, {
    ...(opts.viewer ? { viewer: opts.viewer } : {}),
    interceptFetch: async (input, _init, next) => {
      const url = String(input)
      if (!url.startsWith('/api/usage')) return await next()
      rig.reads.push(url)
      return await rig.answer.current(url)
    },
  })
  // release 5 (A4, A9): Today and its usage read are on Agents
  await showAgents()
  return rig
}

const lanes = () => [...document.querySelectorAll<HTMLElement>('.dash-ribbon-lane')]
const lane = (project: string) => document.querySelector<HTMLElement>(`.dash-ribbon-lane[data-ribbon-project="${project}"]`)!
const tail = (project: string) => lane(project).querySelector('.dash-ribbon-tail')!.textContent
// release 5 (A5, F7): Today's total and sum are the Agent time and Tokens tiles, read as "<time> · <tokens or words>"
const tile = (figure: string) => document.querySelector<HTMLElement>(`#agentsStats .stat[data-figure="${figure}"]`)
const figureOf = (el: HTMLElement) => el.querySelector('.stat-figure .visually-hidden')?.textContent ?? el.querySelector('.stat-word')?.textContent
const total = () => [tile('time'), tile('tokens')].filter((el): el is HTMLElement => el !== null).map(figureOf).join(' · ')
// and the tools line is the by-tool legend: each tool's name, time and the rest of its line
const tools = () => [...document.querySelectorAll('#agentsUsage .at-legend li')]
  .map((el) => [el.querySelector('.at-name')!.textContent, el.querySelector('.at-time')?.textContent].filter(Boolean).join(' ') + el.querySelector('.at-rest')!.textContent)
const turnOn = () => document.querySelector<HTMLButtonElement>('#agentsStats .stat[data-figure="tokens"] .stat-sub button.stat-action')
// release 5 (A6): the range is Agents' Period radios
const choose = (range: '24h' | '7d' | '30d') => document.querySelector(`#agentsRange [data-range="${range}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

describe("agent time and tokens on Home's card (#693)", () => {
  it('says what the total is and lists each tool with time, in order', async () => {
    await boot()
    expect(total()).toBe('2h 20m · 1.1M')
    expect([...tile('time')!.querySelectorAll('.stat-figure .fig-unit')].map((el) => el.textContent)).toEqual(['h', 'm'])
    expect(tile('time')!.querySelectorAll('.stat-figure svg.dot-fig')).toHaveLength(2)
    expect(tools()).toEqual([
      'Claude Code 1h · 1.1M tokens',
      'Copilot 40m · counted when chats end',
      'OpenCode 20m · no tokens counted',
      'Other 20m',
    ])
    expect([...document.querySelectorAll('#agentsUsage .at-legend .at-name')].map((el) => el.textContent)).toEqual(['Claude Code', 'Copilot', 'OpenCode', 'Other'])
  })

  it('ends each lane with its time and tokens', async () => {
    await boot()
    expect(lanes().length).toBe(4)
    for (const el of lanes()) expect(el.lastElementChild!.classList.contains('dash-ribbon-tail')).toBe(true)
    expect(tail('garden')).toBe('1h 20m · 1.1M')
    expect(tail('kitchen')).toBe('20m · —')
    expect(tail('greenhouse')).toBe('20m · —')
    expect(tail('studio')).toBe('20m · —')
  })

  it('gives each lane the full sentence as its title and the start of its aria-label', async () => {
    await boot()
    const garden = lane('garden')
    const gardenSentence = "garden: 1h 20m of agent time over 4 chats · 1.1M tokens (1.1M in · 40k out); Copilot's 20m counted when its chats end"
    expect(garden.getAttribute('title')).toBe(gardenSentence)
    expect(garden.getAttribute('aria-label')).toBe(gardenSentence)
    expect(lane('kitchen').getAttribute('title')).toBe('kitchen: 20m of agent time over 1 chat · Copilot: counted when its chats end')
    expect(lane('kitchen').getAttribute('aria-label')).toBe('kitchen: 20m of agent time over 1 chat · Copilot: counted when its chats end')
    expect(lane('greenhouse').getAttribute('title')).toBe('greenhouse: 20m of agent time over 1 chat · no tokens counted')
    expect(lane('studio').getAttribute('title')).toBe('studio: 20m of agent time over 1 chat')
  })

  it('follows the sentence in the aria-label with working now and the asks, as before', async () => {
    db = freshDb()
    seed(db)
    vi.setSystemTime(T0 - 5 * MIN)
    upsertActivity(db, { project: 'garden', stream: 'main', agent: 'claude-code', session: 'garden-live', doing: 'Working', idle: false })
    vi.setSystemTime(T0)
    await bootApp(db, { interceptFetch: async (input, _init, next) => (String(input).startsWith('/api/usage') ? json(timelineBody({ projects: GARDEN_TOKENS })) : await next()) })
    await showAgents()
    const label = lane('garden').getAttribute('aria-label')!
    expect(label.startsWith(lane('garden').getAttribute('title')!)).toBe(true)
    expect(label.slice(lane('garden').getAttribute('title')!.length)).toBe(', working now')
  })

  it('says calculating… until the reply comes, then until the counter has finished', async () => {
    let release: (r: Response) => void = () => {}
    const held = new Promise<Response>((resolve) => { release = resolve })
    const rig = await boot({ answer: () => held })
    expect(total()).toMatch(/^2h 20m · calculating…$/)
    expect(tools()[0]).toBe('Claude Code 1h · calculating…')
    expect(tail('garden')).toBe('1h 20m · calculating…')
    release(json(timelineBody({ projects: GARDEN_TOKENS, counting: true })))
    await settle()
    expect(total()).toBe('2h 20m · calculating…')
    expect(tail('garden')).toBe('1h 20m · calculating…')
    rig.answer.current = () => json(timelineBody({ projects: GARDEN_TOKENS, counting: false }))
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()
    expect(tail('garden')).toBe('1h 20m · 1.1M')
    expect(total()).toBe('2h 20m · 1.1M')
  })

  it('says how many chats were not counted on Claude Code', async () => {
    const rig = await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, uncountedBy: { garden: 2 }, uncounted: 2 }) })
    expect(tools()[0]).toBe('Claude Code 1h · 1.1M tokens · 2 chats not counted')
    rig.answer.current = () => json(timelineBody({ projects: GARDEN_TOKENS, uncountedBy: { garden: 1 }, uncounted: 1 }))
    choose('7d')
    await settle()
    expect(tools()[0]).toBe('Claude Code 1h · 1.1M tokens · 1 chat not counted')
  })

  it('says not counted instead of 0 when no chat could be counted', async () => {
    const rig = await boot({ body: () => timelineBody({ projects: { garden: [] }, chats: 0, uncounted: 1, uncountedBy: { garden: 1 } }) })
    expect(rig.reads.length).toBeGreaterThan(0)
    expect(total()).toBe('2h 20m · not counted')
    expect(tools()[0]).toBe('Claude Code 1h · not counted')
    expect(tail('garden')).toBe('1h 20m · not counted')
  })

  it('says not counted on a lane whose chats could not be counted while other projects counted', async () => {
    const orchard = () => span(db!, 'orchard-1', 'orchard', 'claude-code', T0 - 3 * HOUR, T0 - 3 * HOUR + 20 * MIN)
    await boot({
      before: () => { orchard(); vi.setSystemTime(T0) },
      body: () => timelineBody({ projects: { ...GARDEN_TOKENS, orchard: [] }, uncountedBy: { orchard: 1 }, uncounted: 1 }),
    })
    expect(tail('garden')).toBe('1h 20m · 1.1M')
    expect(tail('orchard')).toBe('20m · not counted')
    expect(lane('orchard').getAttribute('title')).toBe('orchard: 20m of agent time over 1 chat · not counted')
    expect(lane('orchard').getAttribute('title')).not.toContain('no tokens counted')
    expect(tools()[0]).toBe('Claude Code 1h 20m · 1.1M tokens · 1 chat not counted')
  })

  it('with counting off, reads nothing and offers Settings at the switch', async () => {
    const rig = await boot({ before: () => localStorage.setItem(COUNT_KEY, 'false') })
    await pollTick()
    expect(rig.reads).toEqual([])
    expect(total()).toBe('2h 20m · Off')
    for (const el of lanes()) expect(el.querySelector('.dash-ribbon-tail')!.textContent).not.toContain('·')
    expect(tools().slice(0, 4)).toEqual(['Claude Code 1h', 'Copilot 40m', 'OpenCode 20m', 'Other 20m'])
    expect(tools()).toHaveLength(4)
    expect([tile('tokens')!.querySelector('.stat-word')!.textContent, turnOn()!.textContent]).toEqual(['Off', 'Turn on in Settings'])
    const button = turnOn()!
    click(button)
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(document.activeElement).toBe(document.querySelector('.count-tokens-toggle'))
  })

  it('brings the switch\'s whole row into view below the sticky header, and focuses the switch with its ring', async () => {
    await boot({ before: () => localStorage.setItem(COUNT_KEY, 'false') })
    const scrolled: Element[] = []
    const focusCalls: Array<[Element, unknown]> = []
    const scrollInto = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this) })
    const realFocus = HTMLElement.prototype.focus
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      focusCalls.push([this, options])
      return realFocus.call(this, options)
    })
    try {
      click(turnOn())
      await settle()
      const input = document.querySelector<HTMLInputElement>('#setup .count-tokens-toggle')!
      const row = input.closest<HTMLElement>('.count-tokens-settings')!
      // Settings opens on General: its section to the top, then the row into view
      expect(scrolled).toEqual([document.getElementById('settings-section-general'), row])
      expect(focusCalls.filter(([el]) => el === input).map(([, options]) => options)).toEqual([{ preventScroll: true, focusVisible: true }])
      expect(document.activeElement).toBe(input)
    } finally {
      scrollInto.mockRestore()
      focus.mockRestore()
    }
    // the row clears the top bar: the window's scroll padding holds the bar, and the groups' and rows' scroll
    // margin keeps a gap under it; at the foot it clears the bottom slot by a step
    const css = readFileSync(join(import.meta.dirname, '../../public/style.css'), 'utf8')
    const rule = /\.count-tokens-settings\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(css).toMatch(/\.settings-group, \.settings-row\s*\{\s*scroll-margin-top:\s*var\(--sp-5\);?\s*\}/)
    expect(/scroll-margin-bottom:\s*var\(--sp-[1-6]\)/.test(rule)).toBe(true)
    expect(css).not.toMatch(/--settings-scroll-room/)
  })

  it('reads at once when counting is turned on in Settings, and stops when it is turned off', async () => {
    const rig = await boot({ before: () => localStorage.setItem(COUNT_KEY, 'false') })
    expect(rig.reads).toEqual([])
    click(document.getElementById('gear'))
    await settle()
    const toggle = document.querySelector<HTMLInputElement>('#setup .count-tokens-toggle')!
    click(toggle)
    expect(localStorage.getItem(COUNT_KEY)).toBe('true')
    await settle()
    expect(rig.reads).toEqual([])
    click(document.querySelector('.tab[data-tab="agents"]'))
    await settle()
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    expect(total()).toBe('2h 20m · 1.1M')

    click(document.getElementById('gear'))
    await settle()
    click(document.querySelector('#setup .count-tokens-toggle'))
    expect(localStorage.getItem(COUNT_KEY)).toBe('false')
    click(document.querySelector('.tab[data-tab="agents"]'))
    await settle()
    const before = rig.reads.length
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(50_000)
      await pollTick()
    }
    expect(rig.reads.length).toBe(before)
    expect(total()).toBe('2h 20m · Off')
  })

  it('reads the tokens when the range has no agent history, so the Tokens tile never stays calculating', async () => {
    const rig = await boot({ seeded: () => vi.setSystemTime(T0) })
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    expect(tile('tokens')!.querySelector('.stat-word')?.textContent).not.toBe('calculating…')
  })

  it('follows the range menu', async () => {
    const rig = await boot({
      body: (url) => url.endsWith('7d')
        ? timelineBody({ startMs: T0 - 7 * DAY, bucketMs: 30 * MIN, buckets: 336, projects: { garden: [[7 * DAY - HOUR, 2_000_000, 500_000]] } })
        : timelineBody({ projects: GARDEN_TOKENS }),
    })
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    choose('7d')
    await settle()
    expect(rig.reads).toEqual(['/api/usage?range=24h', '/api/usage?range=7d'])
    expect(tail('garden')).toBe('1h 20m · 2.5M')
    choose('24h')
    await settle()
    expect(rig.reads.length).toBe(2)
    expect(tail('garden')).toBe('1h 20m · 1.1M')
  })

  it('follows the project and agent filters', async () => {
    const rig = await boot({
      before: () => {
        span(db!, 'orchard-1', 'orchard', 'claude-code', T0 - 2 * HOUR, T0 - 2 * HOUR + 20 * MIN)
        vi.setSystemTime(T0)
        // the agent menu and the project rail list what the open items name
        insertItem(db!, { project: 'kitchen', stream: 'main', agent: 'copilot', kind: 'question', title: 'Which bed first?' })
        insertItem(db!, { project: 'orchard', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Which tree first?' })
      },
      body: () => timelineBody({ projects: { ...GARDEN_TOKENS, orchard: [[DAY - 90 * MIN, 400_000, 0]] } }),
    })
    expect(total()).toBe('2h 40m · 1.5M')
    const agents = document.getElementById('agentSelect') as HTMLSelectElement
    agents.value = 'copilot'
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(tile('tokens')!.querySelector('.stat-word')!.textContent).toBe('no tokens counted')
    expect(tools()).toEqual(['Copilot 40m · counted when chats end'])
    agents.value = ''
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    click(document.querySelector('#rail button.rail-tab[data-project="orchard"]'))
    await settle()
    expect(total()).toBe('20m · 400k')
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    click(document.querySelector('#rail button.rail-tab[data-project="kitchen"]'))
    await settle()
    expect(total()).toBe('20m · no tokens counted')
    expect(tools()).toEqual(['Copilot 20m · counted when chats end'])
  })

  it("a guest's page never reads /api/usage and shows hours only", async () => {
    db = freshDb()
    seed(db)
    const home = scratchDir('hours-tokens-guest-')
    const projects = ['garden', 'kitchen']
    const viewer = createViewer(db, { agentHome: home, scope: projects, guestOf: () => ({ login: 'friend@example.com', name: null, projects, agents: [] }) })
    const urls: string[] = []
    await bootApp(db, {
      interceptFetch: async (input, init) => {
        urls.push(String(input))
        return await viewer.request(String(input), init)
      },
    })
    await pollTick()
    await settle()
    await showAgents()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    expect(urls.filter((url) => url.startsWith('/api/usage'))).toEqual([])
    expect(lanes().map((el) => el.dataset.ribbonProject)).toEqual(['garden', 'kitchen'])
    expect(tile('tokens')).toBeNull()
    expect(tools().every((text) => !text!.includes('tokens') && !text!.includes('token counts'))).toBe(true)
    expect(tail('garden')).toBe('1h 20m')
    expect(tail('kitchen')).toBe('20m')
    expect(total()).toBe('1h 40m')
  })

  it('counts through the real route on a scratch home', async () => {
    const home = scratchDir('hours-tokens-home-')
    const cwd = join(home, 'garden')
    mkdirSync(cwd)
    const at = (ms: number) => new Date(ms).toISOString()
    const asst = (id: string, ms: number, usage: [number, number]) => JSON.stringify({
      type: 'assistant', timestamp: at(ms), isSidechain: false,
      message: { id, role: 'assistant', model: 'model-x', content: [{ type: 'text', text: 'reply' }], usage: { input_tokens: usage[0], cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: usage[1] } },
    }) + '\n'
    const file = join(home, '.claude', 'projects', '-garden', '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.jsonl')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file,
      JSON.stringify({ type: 'user', cwd, entrypoint: 'cli', timestamp: at(T0 - 30 * MIN), message: { role: 'user', content: 'hello' } }) + '\n'
      + asst('msg_1', T0 - 20 * MIN, [1000, 500]) + asst('msg_2', T0 - 10 * MIN, [2000, 250]))
    db = freshDb()
    span(db, 'garden-1', 'garden', 'claude-code', T0 - HOUR, T0 - HOUR + 20 * MIN)
    vi.setSystemTime(T0)
    await bootApp(db, { viewer: { agentHome: home, chatUsage: createChatUsage({ home }) } })
    await showAgents()
    for (let i = 0; i < 4 && !tail('garden').includes(formatTokens(3750)); i++) await vi.advanceTimersByTimeAsync(5_000)
    expect(tail('garden')).toBe(`20m · ${formatTokens(3750)}`)
  })
})

describe('the block tooltip', () => {
  const at = T0 - 5 * HOUR
  // Inside garden's first block (20m of Claude Code), and nowhere else, so the block's sum differs from the lane's.
  const BLOCK_TOKENS = { garden: [[DAY - 5 * HOUR + 5 * MIN, 200_000, 20_000], [DAY - 10 * MIN, 1_000_000, 30_000]] as Array<[number, number, number]> }
  const clock = (ms: number) => new Date(ms).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit' })
  const bars = (project: string) => [...lane(project).querySelectorAll<HTMLElement>('.dash-ribbon-bar')]
  const tip = () => document.querySelector<HTMLElement>('.dash-ribbon-tip')!
  const enter = (bar: Element, pointerType = 'mouse') => bar.dispatchEvent(new PointerEvent('pointerenter', { clientX: 120, clientY: 60, pointerType }))
  const leave = (bar: Element, pointerType = 'mouse') => bar.dispatchEvent(new PointerEvent('pointerleave', { pointerType }))
  const press = (target: Element, type: string, pointerType: string) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }))
  const running = () => {
    vi.setSystemTime(T0 - 10 * MIN)
    upsertActivity(db!, { project: 'orchard', stream: 'main', agent: 'claude-code', session: 'orchard-1', doing: 'Work for orchard-1' })
    vi.setSystemTime(T0)
  }

  it("shows a block's own times, length and tokens on the first pointerenter, with no delay", async () => {
    await boot({ body: () => timelineBody({ projects: BLOCK_TOKENS }) })
    expect(tip().hidden).toBe(true)
    expect(tip().getAttribute('role')).toBe('tooltip')
    const bar = bars('garden')[0]!
    enter(bar)
    expect(tip().hidden).toBe(false)
    const expected = blockTip({
      from: clock(at),
      to: clock(at + 20 * MIN),
      ms: 20 * MIN,
      figure: { kind: 'tokens', in: 200_000, out: 20_000 },
      tools: new Map([['claude-code', 20 * MIN]]),
    })
    expect(bar.dataset.from).toBe(new Date(at).toISOString())
    expect(bar.dataset.to).toBe(new Date(at + 20 * MIN).toISOString())
    expect(tip().textContent).toBe(expected)
    expect(tip().textContent).toContain(`${formatTokens(220_000)} tokens`)
    expect(tail('garden')).not.toContain(formatTokens(220_000))
  })

  it('says now for a running block', async () => {
    await boot({ before: running })
    const bar = lane('orchard').querySelector<HTMLElement>('.dash-ribbon-bar.live')!
    expect(bar.dataset.live).toBe('1')
    expect(bars('garden').some((other) => other.hasAttribute('data-live'))).toBe(false)
    enter(bar)
    expect(tip().textContent).toContain('–now ·')
  })

  it('hides on pointerleave and on Escape', async () => {
    await boot()
    const bar = bars('garden')[0]!
    enter(bar)
    expect(tip().hidden).toBe(false)
    leave(bar)
    expect(tip().hidden).toBe(true)
    enter(bar)
    expect(tip().hidden).toBe(false)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(tip().hidden).toBe(true)
  })

  it('on touch, a tap shows it and a tap elsewhere hides it', async () => {
    await boot()
    const bar = bars('garden')[0]!
    enter(bar, 'touch')
    press(bar, 'pointerdown', 'touch')
    press(bar, 'pointerup', 'touch')
    leave(bar, 'touch')
    expect(tip().hidden).toBe(false)
    press(document.body, 'pointerdown', 'touch')
    expect(tip().hidden).toBe(true)
  })

  // release 2: a Copilot block never holds tokens, and says they are counted per chat (release 1: "Copilot: tokens n/a")
  it('says a Copilot block\'s tokens are counted per chat', async () => {
    await boot()
    enter(bars('kitchen')[0]!)
    expect(tip().textContent!.endsWith('20m · Copilot tokens are counted per chat')).toBe(true)
  })

  it("describes the tool whose block it is, in a lane that mixes tools", async () => {
    await boot({
      body: () => timelineBody({ projects: BLOCK_TOKENS }),
      before: () => {
        span(db!, 'garden-opencode', 'garden', 'opencode', at + 2 * HOUR, at + 2 * HOUR + 20 * MIN)
        span(db!, 'garden-other', 'garden', 'gemini', at + 4 * HOUR, at + 4 * HOUR + 20 * MIN)
      },
    })
    const [claude, copilot, opencode, other] = bars('garden')
    expect(bars('garden').map((bar) => bar.dataset.tools)).toEqual(['claude-code', 'copilot', 'opencode', 'other'])
    enter(claude!)
    expect(tip().textContent).toContain(`${formatTokens(220_000)} tokens`)
    expect(tip().textContent).not.toContain('not counted')
    enter(copilot!)
    expect(tip().textContent).toMatch(/ · 20m · Copilot tokens are counted per chat$/)
    expect(tip().textContent).not.toContain('no tokens counted')
    enter(opencode!)
    expect(tip().textContent).toMatch(/ · 20m · no tokens counted$/)
    expect(tip().textContent).not.toContain('Copilot')
    enter(other!)
    expect(tip().textContent).toMatch(/^[^·]+ · 20m$/)
  })

  it('a block of touching Claude Code and Copilot spans keeps the token figure', async () => {
    await boot({
      body: () => timelineBody({ projects: BLOCK_TOKENS }),
      before: () => span(db!, 'garden-next', 'garden', 'copilot', at + 20 * MIN, at + 30 * MIN),
    })
    expect(bars('garden')[0]!.dataset.tools).toBe('claude-code copilot')
    enter(bars('garden')[0]!)
    expect(tip().textContent).toContain('tokens (')
  })

  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

  it('measures the tip with no left set, so one near the right edge is not squeezed narrow', async () => {
    await boot()
    const bar = bars('garden')[0]!
    enter(bar)
    const measured: string[] = []
    const realRect = tip().getBoundingClientRect.bind(tip())
    tip().getBoundingClientRect = () => { measured.push(tip().style.left); return realRect() }
    tip().style.left = '640px'
    bar.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 700 }))
    expect(measured).toEqual(['0px'])
  })

  it("keeps the tip off its own lane's name and tail when they sit over the track, below the track instead and inside the card", async () => {
    await boot({ body: () => timelineBody({ projects: BLOCK_TOKENS }) })
    const bar = bars('garden')[0]!
    const card = document.querySelector<HTMLElement>('.dashboard-activity')!
    const nameRow = lane('garden').querySelector('.dash-ribbon-name')!
    const tailRow = lane('garden').querySelector('.dash-ribbon-tail')!
    const rects = new Map<Element, DOMRect>([
      [card, rect(0, 0, 360, 400)], [nameRow, rect(10, 120, 200, 16)], [tailRow, rect(240, 120, 110, 16)], [bar, rect(20, 140, 120, 14)], [tip(), rect(0, 0, 150, 26)],
    ])
    const stub = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return rects.get(this) ?? rect(0, 0, 0, 0) })
    try {
      enter(bar)
      // above the track would be 108 to 134, over the name and tail row at 120 to 136
      expect(tip().style.top).toBe('160px')
      expect(Number.parseInt(tip().style.left, 10)).toBeGreaterThanOrEqual(8)
      expect(Number.parseInt(tip().style.left, 10) + 150).toBeLessThanOrEqual(360)
      // a lane whose name and tail are beside the track keeps the tip above
      rects.set(nameRow, rect(10, 140, 100, 14))
      rects.set(tailRow, rect(250, 140, 100, 14))
      rects.set(bar, rect(120, 140, 120, 14))
      enter(bar)
      expect(tip().style.top).toBe('108px')
    } finally {
      stub.mockRestore()
    }
  })

  it("keeps blocks out of the tab order and drops the browser's own tooltip", async () => {
    await boot()
    const all = [...document.querySelectorAll('.dash-ribbon-bar')]
    expect(all.length).toBeGreaterThan(0)
    // the title a browser would show: the nearest ancestor's that has one, an empty one meaning none
    const shownTitle = (el: Element) => el.closest('[title]')?.getAttribute('title') ?? ''
    for (const bar of all) {
      expect(bar.hasAttribute('tabindex')).toBe(false)
      expect(bar.hasAttribute('title')).toBe(false)
      expect(shownTitle(bar)).toBe('')
    }
    // the lane's sentence is still the tooltip of its name and tail
    const garden = lane('garden')
    expect(garden.getAttribute('title')).toContain('garden: ')
    expect(shownTitle(garden.querySelector('.dash-ribbon-name')!)).toBe(garden.getAttribute('title'))
    expect(shownTitle(garden.querySelector('.dash-ribbon-tail')!)).toBe(garden.getAttribute('title'))
  })

  it('hides when a poll rebuilds the lane under it, and stays put when nothing changed', async () => {
    await boot({ body: () => timelineBody({ projects: BLOCK_TOKENS }) })
    const bar = bars('garden')[0]!
    enter(bar)
    const text = tip().textContent
    await pollTick()
    await settle()
    expect(bar.isConnected).toBe(true)
    expect(tip().hidden).toBe(false)
    expect(tip().textContent).toBe(text)
    span(db!, 'garden-later', 'garden', 'claude-code', T0 - 2 * HOUR, T0 - 2 * HOUR + 10 * MIN)
    vi.setSystemTime(T0)
    await pollTick()
    await settle()
    expect(bar.isConnected).toBe(false)
    expect(bars('garden').length).toBe(3)
    expect(tip().hidden).toBe(true)
  })
})

// The card's reads repaint the card alone. While every other read stalls (offline, a slow link), a usage read that stalls
// or fails must not rebuild the asks: the open ask's answer box, and the draft in it, stay the very node they were. The
// wall clock at boot is varied, since the reads' timers fall on different seconds then.
describe('a usage read that stalls or fails changes only the card', () => {
  it.each([
    ['stalls', 0], ['stalls', 29_750], ['stalls', 59_500],
    ['fails', 0], ['fails', 29_750], ['fails', 59_500],
  ] as const)('keeps a typed draft in an open ask when the read %s (boot at +%i ms)', async (how, offsetMs) => {
    // the other reads, stalled, end after 30 s and fail their round (public/stall.js), logged
    expectConsoleError(/TimeoutError/)
    db = freshDb()
    seed(db)
    vi.setSystemTime(T0 + offsetMs)
    const id = insertItem(db, { project: 'garden', agent: 'claude-code', stream: 'main', kind: 'question', title: 'Pick a bed', action_owner: 'decision' })
    let offline = false
    const usageReads: string[] = []
    await bootApp(db, {
      interceptFetch: async (input, _init, next) => {
        const url = String(input)
        if (url.startsWith('/api/usage')) {
          usageReads.push(url)
          if (how === 'stalls') return await new Promise<Response>(() => {})
          return new Response('no', { status: 500 })
        }
        return offline ? await new Promise<Response>(() => {}) : await next()
      },
    })
    await showInbox()
    click(row(id))
    await settle()
    type(answerInput(id)!, 'Plant the beans by the fence')
    // release 5 (A9): Today and its usage read are on Agents, so the draft waits in Home's list while Agents reads;
    // choosing the tab is the person's own action and paints, so the box is the one drawn after it
    await showAgents()
    const input = answerInput(id)!
    expect(input.value).toBe('Plant the beans by the fence')
    offline = true
    // past the draft's two idle minutes, so only a hold that never asks for the poll's frame keeps the box
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(usageReads.length).toBeGreaterThan(2)
    expect(total()).toBe('2h 20m · not counted')
    expect(answerInput(id)).toBe(input)
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('Plant the beans by the fence')
    // back on Home (the person's own choice paints), the draft is still there
    await showInbox()
    expect(answerInput(id)!.value).toBe('Plant the beans by the fence')
  })
})

describe("Copilot's and OpenCode's tokens on Home's card (#693 release 2)", () => {
  // kitchen's Copilot chat ended at DAY − 2h 40m and its total sits just after; garden's Copilot chat likewise at
  // DAY − 3h 40m. greenhouse's OpenCode chat worked from DAY − 2h, its messages inside its block.
  const PARTS = {
    copilot: { kitchen: [[DAY - 2 * HOUR - 39 * MIN, 300_000, 10_000]], garden: [[DAY - 3 * HOUR - 39 * MIN, 50_000, 2_000]] } as Record<string, Array<[number, number, number]>>,
    opencode: { greenhouse: [[DAY - 2 * HOUR + 5 * MIN, 40_000, 8_000]] } as Record<string, Array<[number, number, number]>>,
  }
  const bars = (project: string) => [...lane(project).querySelectorAll<HTMLElement>('.dash-ribbon-bar')]
  const tip = () => document.querySelector<HTMLElement>('.dash-ribbon-tip')!
  const enter = (bar: Element) => bar.dispatchEvent(new PointerEvent('pointerenter', { clientX: 120, clientY: 60, pointerType: 'mouse' }))

  it('adds every tool\'s tokens to the total and shows each on its own line', async () => {
    await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, parts: PARTS }) })
    expect(total()).toBe(`2h 20m · ${formatTokens(1_140_000 + 362_000 + 48_000)}`)
    expect(tools()).toEqual(['Claude Code 1h · 1.1M tokens', 'Copilot 40m · 362k tokens', 'OpenCode 20m · 48k tokens', 'Other 20m'])
  })

  it('counts Copilot\'s and OpenCode\'s tokens on their lanes', async () => {
    await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, parts: PARTS }) })
    expect(lane('kitchen').getAttribute('title')).toBe('kitchen: 20m of agent time over 1 chat · 310k tokens (300k in · 10k out)')
    expect(lane('garden').getAttribute('title')).toBe('garden: 1h 20m of agent time over 4 chats · 1.1M tokens (1.1M in · 42k out)')
    expect(tail('greenhouse')).toBe('20m · 48k')
  })

  it('gives an OpenCode block its own tokens, and a Copilot block none', async () => {
    await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, parts: PARTS }) })
    enter(bars('greenhouse')[0]!)
    expect(tip().textContent).toMatch(/ · 20m · 48k tokens \(40k in · 8k out\)$/)
    enter(bars('kitchen')[0]!)
    expect(tip().textContent).toMatch(/ · 20m · Copilot tokens are counted per chat$/)
  })

  it('shows only their time when the reply has no part for them (an older viewer)', async () => {
    await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, parts: null }) })
    expect(tools()).toEqual(['Claude Code 1h · 1.1M tokens', 'Copilot 40m', 'OpenCode 20m', 'Other 20m'])
    expect(lane('kitchen').getAttribute('title')).toBe('kitchen: 20m of agent time over 1 chat')
    expect(lane('garden').getAttribute('title')).toBe('garden: 1h 20m of agent time over 4 chats · 1.1M tokens (1.1M in · 40k out)')
  })

  // the owner's week (#693 follow-up): Copilot's chats are review runs in throwaway folders and OpenCode's one chat is in a
  // folder no agent session names, so neither has agent time; Claude Code has the garden lane and orchard with no lane
  describe('every chat in the range, with agent time or without', () => {
    const WEEK = {
      projects: { ...GARDEN_TOKENS, orchard: [[DAY - 90 * MIN, 400_000, 0]] } as Record<string, Array<[number, number, number]>>,
      parts: {
        copilot: { 'ai-code-review-1-1': [[DAY - 5 * HOUR, 90_000, 1_000]], 'ai-code-review-2-1': [[DAY - 4 * HOUR, 97_047, 2_000]] } as Record<string, Array<[number, number, number]>>,
        opencode: { shed: [[DAY - 6 * HOUR, 11_800_000, 40_000]] } as Record<string, Array<[number, number, number]>>,
      },
    }
    const gardenOnly = (d: Database.Database) => {
      const at = T0 - 5 * HOUR
      for (const n of [1, 2, 3]) span(d, `garden-${n}`, 'garden', 'claude-code', at, at + 20 * MIN)
      vi.setSystemTime(T0)
    }

    it('adds them to the total, and lists a tool with tokens and no time with its tokens only', async () => {
      await boot({ seeded: gardenOnly, body: () => timelineBody(WEEK) })
      expect(total()).toBe(`1h · ${formatTokens(1_540_000 + 190_047 + 11_840_000)}`)
      expect(total()).toBe('1h · 13M')
      // release 5 (F-D): a tool with tokens and no time keeps an empty time, then the rest after its separator
      expect(tools()).toEqual(['Claude Code 1h · 1.5M tokens', 'Copilot · 190k tokens', 'OpenCode · 11M tokens'])
    })

    it('makes no lane for them, and leaves the lanes as they were', async () => {
      await boot({ seeded: gardenOnly, body: () => timelineBody(WEEK) })
      expect(lanes().map((el) => el.dataset.ribbonProject)).toEqual(['garden'])
      expect(tail('garden')).toBe('1h · 1.1M')
    })

    it('counts each project once beside the tools with time in it: the total is the sum of the tools\' figures', async () => {
      await boot({ body: () => timelineBody(WEEK) })
      // Copilot has time in garden and kitchen with nothing there yet, OpenCode in greenhouse: their figures are the review
      // runs' and shed's alone, and the total adds the three tools' figures
      expect(tools()).toEqual(['Claude Code 1h · 1.5M tokens', 'Copilot 40m · 190k tokens', 'OpenCode 20m · 11M tokens', 'Other 20m'])
      expect(total()).toBe(`2h 20m · ${formatTokens(1_540_000 + 190_047 + 11_840_000)}`)
      expect(lanes().map((el) => el.dataset.ribbonProject).sort()).toEqual(['garden', 'greenhouse', 'kitchen', 'studio'])
    })

    it('keeps to the project in view under a project filter', async () => {
      await boot({
        // the project rail lists what the open items name
        before: () => { insertItem(db!, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Which bed first?' }) },
        body: () => timelineBody(WEEK),
      })
      click(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
      await settle()
      expect(total()).toBe('1h 20m · 1.1M')
    })
  })

  it('says calculating… for a tool still counting while the others show tokens', async () => {
    await boot({
      body: () => {
        const body = timelineBody({ projects: GARDEN_TOKENS, parts: PARTS })
        return { timeline: { ...body.timeline, opencode: { ...body.timeline.opencode!, counting: true } } }
      },
    })
    expect(tools()[2]).toBe('OpenCode 20m · calculating…')
    expect(lane('greenhouse').getAttribute('title')).toBe('greenhouse: 20m of agent time over 1 chat · calculating…')
  })
})
