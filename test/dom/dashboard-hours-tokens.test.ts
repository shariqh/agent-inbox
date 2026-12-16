// @vitest-environment jsdom
// #693: agent time and tokens on Home's activity card. The total, the tools line, each lane's tail and sentence, the read
// of /api/usage?range= (only when the card shows, counting is on and the reader is the owner) and Settings' switch.
// The route is answered by a made-up body, except the last test, which runs the real route over a scratch home. Synthetic only.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { createChatUsage } from '../../src/chat-usage.js'
import { endActivity, insertItem, upsertActivity } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import type { ViewerOpts } from '../../src/viewer.js'
import { formatTokens } from '../../public/usage.js'
import { scratchDir } from '../scratch.js'
import { T0, bootApp, click, freshDb, pollTick, settle, useDomTest } from './harness.js'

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
}

/** The route's reply for a range: each project's tokens in buckets, from [msFromStart, in, out] events. */
function timelineBody({ startMs = T0 - DAY, bucketMs = 5 * MIN, buckets = 288, projects = {}, uncountedBy = {}, counting = false, chats = 1, uncounted = 0 }: BodyOpts = {}) {
  const out: Record<string, { in: number[]; out: number[]; uncounted: number }> = {}
  for (const [name, events] of Object.entries(projects)) {
    const p = { in: new Array<number>(buckets).fill(0), out: new Array<number>(buckets).fill(0), uncounted: uncountedBy[name] ?? 0 }
    for (const [ms, tokensIn, tokensOut] of events) {
      const k = Math.min(buckets - 1, Math.floor(ms / bucketMs))
      p.in[k]! += tokensIn
      p.out[k]! += tokensOut
    }
    out[name] = p
  }
  return { timeline: { startMs, bucketMs, projects: out, total: { in: 0, out: 0 }, chats, counting, uncounted } }
}

const GARDEN_TOKENS = { garden: [[DAY - 20 * MIN, 1_000_000, 30_000], [DAY - 10 * MIN, 100_000, 10_000]] as Array<[number, number, number]> }

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

interface Rig {
  reads: string[]
  answer: { current: (url: string) => Response | Promise<Response> }
}

async function boot(opts: { body?: (url: string) => unknown; answer?: (url: string) => Response | Promise<Response>; before?: () => void; viewer?: ViewerOpts } = {}): Promise<Rig> {
  db = freshDb()
  seed(db)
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
  return rig
}

const lanes = () => [...document.querySelectorAll<HTMLElement>('.dash-ribbon-lane')]
const lane = (project: string) => document.querySelector<HTMLElement>(`.dash-ribbon-lane[data-ribbon-project="${project}"]`)!
const tail = (project: string) => lane(project).querySelector('.dash-ribbon-tail')!.textContent
const total = () => document.querySelector('.dashboard-activity-total strong')!.textContent! + document.querySelector('.dash-ribbon-sum')!.textContent
const tools = () => [...document.querySelectorAll('.dash-ribbon-tool')].map((el) => el.textContent)
const range = () => document.querySelector<HTMLSelectElement>('.dashboard-range')!

describe("agent time and tokens on Home's card (#693)", () => {
  it('says what the total is and lists each tool with time, in order', async () => {
    await boot()
    expect(total()).toBe('2h 20m of agent time · 1.1M tokens')
    expect(tools()).toEqual([
      'Claude Code 1h · 1.1M tokens',
      'Copilot 40m · tokens not counted yet',
      'OpenCode 20m · no token counts',
      'Other 20m',
    ])
    expect([...document.querySelectorAll('.dash-ribbon-tool-name')].map((el) => el.textContent)).toEqual(['Claude Code', 'Copilot', 'OpenCode', 'Other'])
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
    const gardenSentence = "garden: 1h 20m of agent time over 4 chats · 1.1M tokens (1.1M in · 40k out, may be low); Copilot's 20m not counted"
    expect(garden.getAttribute('title')).toBe(gardenSentence)
    expect(garden.getAttribute('aria-label')).toBe(gardenSentence)
    expect(lane('kitchen').getAttribute('title')).toBe('kitchen: 20m of agent time over 1 chat · Copilot: tokens not counted yet')
    expect(lane('kitchen').getAttribute('aria-label')).toBe('kitchen: 20m of agent time over 1 chat · Copilot: tokens not counted yet')
    expect(lane('greenhouse').getAttribute('title')).toBe('greenhouse: 20m of agent time over 1 chat · OpenCode: no token counts')
    expect(lane('studio').getAttribute('title')).toBe('studio: 20m of agent time over 1 chat')
  })

  it('follows the sentence in the aria-label with working now and the asks, as before', async () => {
    db = freshDb()
    seed(db)
    vi.setSystemTime(T0 - 5 * MIN)
    upsertActivity(db, { project: 'garden', stream: 'main', agent: 'claude-code', session: 'garden-live', doing: 'Working', idle: false })
    vi.setSystemTime(T0)
    await bootApp(db, { interceptFetch: async (input, _init, next) => (String(input).startsWith('/api/usage') ? json(timelineBody({ projects: GARDEN_TOKENS })) : await next()) })
    const label = lane('garden').getAttribute('aria-label')!
    expect(label.startsWith(lane('garden').getAttribute('title')!)).toBe(true)
    expect(label.slice(lane('garden').getAttribute('title')!.length)).toBe(', working now')
  })

  it('says counting… until the reply comes, then until the counter has finished', async () => {
    let release: (r: Response) => void = () => {}
    const held = new Promise<Response>((resolve) => { release = resolve })
    const rig = await boot({ answer: () => held })
    expect(total()).toMatch(/^2h 20m of agent time · counting…$/)
    expect(tools()[0]).toBe('Claude Code 1h · counting…')
    expect(tail('garden')).toBe('1h 20m · counting…')
    release(json(timelineBody({ projects: GARDEN_TOKENS, counting: true })))
    await settle()
    expect(total()).toBe('2h 20m of agent time · counting…')
    expect(tail('garden')).toBe('1h 20m · counting…')
    rig.answer.current = () => json(timelineBody({ projects: GARDEN_TOKENS, counting: false }))
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()
    expect(tail('garden')).toBe('1h 20m · 1.1M')
    expect(total()).toBe('2h 20m of agent time · 1.1M tokens')
  })

  it('says how many chats were not counted on Claude Code', async () => {
    const rig = await boot({ body: () => timelineBody({ projects: GARDEN_TOKENS, uncountedBy: { garden: 2 }, uncounted: 2 }) })
    expect(tools()[0]).toBe('Claude Code 1h · 1.1M tokens · 2 chats not counted')
    rig.answer.current = () => json(timelineBody({ projects: GARDEN_TOKENS, uncountedBy: { garden: 1 }, uncounted: 1 }))
    range().value = String(7 * DAY)
    range().dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(tools()[0]).toBe('Claude Code 1h · 1.1M tokens · 1 chat not counted')
  })

  it('says not counted instead of 0 when no chat could be counted', async () => {
    const rig = await boot({ body: () => timelineBody({ projects: { garden: [] }, chats: 0, uncounted: 1, uncountedBy: { garden: 1 } }) })
    expect(rig.reads.length).toBeGreaterThan(0)
    expect(total()).toBe('2h 20m of agent time · not counted')
    expect(tools()[0]).toBe('Claude Code 1h · not counted')
    expect(tail('garden')).toBe('1h 20m · not counted')
  })

  it('with counting off, reads nothing and offers Settings at the switch', async () => {
    const rig = await boot({ before: () => localStorage.setItem(COUNT_KEY, 'false') })
    await pollTick()
    expect(rig.reads).toEqual([])
    expect(total()).toBe('2h 20m of agent time')
    for (const el of lanes()) expect(el.querySelector('.dash-ribbon-tail')!.textContent).not.toContain('·')
    expect(tools().slice(0, 4)).toEqual(['Claude Code 1h', 'Copilot 40m', 'OpenCode 20m', 'Other 20m'])
    expect(tools()[4]).toBe('Tokens off · Turn on in Settings')
    const button = document.querySelector<HTMLButtonElement>('.dash-ribbon-tokens-off button.dash-ribbon-settings.chats-usage-settings')!
    click(button)
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(document.activeElement).toBe(document.querySelector('.count-tokens-toggle'))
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
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    expect(total()).toBe('2h 20m of agent time · 1.1M tokens')

    click(document.getElementById('gear'))
    await settle()
    click(document.querySelector('#setup .count-tokens-toggle'))
    expect(localStorage.getItem(COUNT_KEY)).toBe('false')
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    const before = rig.reads.length
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(50_000)
      await pollTick()
    }
    expect(rig.reads.length).toBe(before)
    expect(total()).toBe('2h 20m of agent time')
  })

  it('follows the range menu', async () => {
    const rig = await boot({
      body: (url) => url.endsWith('7d')
        ? timelineBody({ startMs: T0 - 7 * DAY, bucketMs: 30 * MIN, buckets: 336, projects: { garden: [[7 * DAY - HOUR, 2_000_000, 500_000]] } })
        : timelineBody({ projects: GARDEN_TOKENS }),
    })
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    range().value = String(7 * DAY)
    range().dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(rig.reads).toEqual(['/api/usage?range=24h', '/api/usage?range=7d'])
    expect(tail('garden')).toBe('1h 20m · 2.5M')
    range().value = String(DAY)
    range().dispatchEvent(new Event('change', { bubbles: true }))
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
    expect(total()).toBe('2h 40m of agent time · 1.5M tokens')
    const agents = document.getElementById('agentSelect') as HTMLSelectElement
    agents.value = 'copilot'
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(document.querySelector('.dash-ribbon-sum')!.textContent).toBe(' of agent time')
    expect(tools()).toEqual(['Copilot 40m · tokens not counted yet'])
    agents.value = ''
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    click(document.querySelector('#rail button.rail-tab[data-project="orchard"]'))
    await settle()
    expect(total()).toBe('20m of agent time · 400k tokens')
    expect(rig.reads).toEqual(['/api/usage?range=24h'])
    click(document.querySelector('#rail button.rail-tab[data-project="kitchen"]'))
    await settle()
    expect(total()).toBe('20m of agent time')
    expect(tools()).toEqual(['Copilot 20m · tokens not counted yet'])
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
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    expect(urls.filter((url) => url.startsWith('/api/usage'))).toEqual([])
    expect(lanes().map((el) => el.dataset.ribbonProject)).toEqual(['garden', 'kitchen'])
    expect(document.querySelector('.dash-ribbon-tokens-off')).toBeNull()
    expect(tools().every((text) => !text!.includes('tokens') && !text!.includes('token counts'))).toBe(true)
    expect(tail('garden')).toBe('1h 20m')
    expect(tail('kitchen')).toBe('20m')
    expect(total()).toBe('1h 40m of agent time')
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
    for (let i = 0; i < 4 && !tail('garden').includes(formatTokens(3750)); i++) await vi.advanceTimersByTimeAsync(5_000)
    expect(tail('garden')).toBe(`20m · ${formatTokens(3750)}`)
  })
})
