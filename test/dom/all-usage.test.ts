// @vitest-environment jsdom
// #787 All view, release 2, PR 6: the usage panel with one block per Mac (picture C), and Home's card that adds both Macs'
// tokens or says why it cannot (pictures D and E). The laptop is the harness's own viewer and studio a second real viewer
// behind the fake channel; each counts from a stand-in counter that reads no transcript. Presses are real input events.
// Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { ClaudeUsageSummary } from '../../src/chat-usage.js'
import { endActivity, insertItem, upsertActivity } from '../../src/store.js'
import { COUNT_TOKENS_KEY } from '../../public/usage.js'
import { macClock } from '../../public/mac.js'
import { HUB, ask, freshDb } from '../all-fixtures.js'
import type { FakeFigures } from '../all-fixtures.js'
import { T0, advanceClock, click, openFindChats, pollTick, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'
import type { AllPage } from './all-page.js'

useDomTest()
useAllBridges()

const MIN = 60_000
const HOUR = 60 * MIN
const iso = (ms: number) => new Date(ms).toISOString()

function windows(over: Partial<ClaudeUsageSummary> = {}): ClaudeUsageSummary {
  return { today: { in: 1_400_000, out: 20_000 }, week: { in: 1_400_000, out: 20_000 }, chats: 2, counting: false, uncounted: 0, readAt: iso(T0), ...over }
}

// the panel's figures (picture C): This Mac, then studio
const LAPTOP_PANEL: FakeFigures = {
  summary: windows(),
  tools: { copilot: windows({ today: { in: 410_000, out: 12_000 }, week: { in: 410_000, out: 12_000 }, chats: 1 }), opencode: windows({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0 }) },
}
const STUDIO_PANEL: FakeFigures = {
  summary: windows({ today: { in: 1_300_000, out: 19_000 }, week: { in: 8_400_000, out: 96_000 }, chats: 3, readAt: iso(T0 - 3 * MIN) }),
  tools: { copilot: windows({ today: { in: 566_000, out: 11_000 }, week: { in: 2_100_000, out: 41_000 }, chats: 1 }), opencode: windows({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0 }) },
}

// Home's card (picture D): This Mac 1.925M, studio 1.9834M, Claude Code 1.5M and 1.4M, orchard only on studio
const LAPTOP_CARD: FakeFigures = {
  ...LAPTOP_PANEL,
  projects: { garden: { in: [900_000], out: [100_000] }, kitchen: { in: [450_000], out: [50_000] } },
  copilot: { projects: { kitchen: { in: [400_000], out: [25_000] } }, chats: 1 },
}
const STUDIO_CARD: FakeFigures = {
  ...STUDIO_PANEL,
  projects: { garden: { in: [750_000], out: [72_500] }, orchard: { in: [500_000], out: [77_500] } },
  copilot: { projects: { garden: { in: [550_000], out: [33_400] } }, chats: 1 },
}

const ADDS_STUDIO = '3.15.0'

const panel = () => document.querySelector<HTMLElement>('#findChats .chats-usage')!
const blocks = () => [...panel().querySelectorAll<HTMLElement>(':scope > .chats-usage-block')]
const block = (label: string | null) => blocks().find((el) => el.getAttribute('aria-label') === (label === null ? 'Usage on this Mac' : `Usage on ${label}`))!
const parts = (el: Element, sel: string) => [...el.querySelectorAll<HTMLElement>(`${sel} .chats-usage-part`)].map((part) => part.textContent)
const shown = (el: Element | null | undefined) => Boolean(el) && !(el as HTMLElement).hidden && !(el as HTMLElement).closest('[hidden]')
const panelReads = (page: AllPage) => page.fetched.filter((read) => read.url === '/api/all/usage')
const panelPaths = (page: AllPage) => page.channel.paths.filter((path) => path === '/api/usage')

async function boot(opts: Parameters<typeof bootAll>[2] = {}) {
  const page = await bootAll(freshDb(), freshDb(), { laptopUsage: LAPTOP_PANEL, studioUsage: STUDIO_PANEL, ...opts })
  await openFindChats()
  return page
}

describe('the usage panel, one block per Mac (picture C)', () => {
  it('draws Usage on this Mac, then Usage on studio', async () => {
    await boot()
    expect(blocks().map((el) => el.querySelector('.chats-usage-title')!.textContent)).toEqual(['Usage on this Mac', 'Usage on studio'])
    expect(blocks().map((el) => el.getAttribute('aria-label'))).toEqual(['Usage on this Mac', 'Usage on studio'])
    expect(blocks().map((el) => el.getAttribute('role'))).toEqual(['group', 'group'])
    // the panel is a named region in All too
    expect(panel().tagName).toBe('SECTION')
    expect(panel().getAttribute('aria-label')).toBe('Usage on these Macs')
    expect(parts(block(null), '.chats-usage-claude')).toEqual(['today 1.4M in · 20k out', '7 days 1.4M in · 20k out', '2 chats'])
    expect(parts(block('studio'), '.chats-usage-claude')).toEqual(['today 1.3M in · 19k out', '7 days 8.4M in · 96k out', '3 chats'])
    expect(parts(block('studio'), '.chats-usage-copilot')).toEqual(['today 566k in · 11k out', '7 days 2.1M in · 41k out', '1 chat that ended'])
    expect(block('studio').querySelector('.chats-usage-plan')!.textContent).toBe('Plan limits: see /usage in Claude Code')
  })

  it('gives each block its own read time', async () => {
    // studio's clock is two minutes behind this one, and its figures were read a minute before its own now
    const studioNow = T0 - 2 * MIN
    await boot({
      clockOffsetMs: -2 * MIN,
      laptopUsage: { ...LAPTOP_PANEL, summary: windows({ readAt: iso(T0) }) },
      studioUsage: { ...STUDIO_PANEL, summary: windows({ readAt: iso(studioNow - MIN) }) },
    })
    expect(block(null).querySelector('.chats-usage-ago')!.textContent).toBe('read just now')
    expect(block('studio').querySelector('.chats-usage-ago')!.textContent).toBe('read 1 min ago')
  })

  it('has one Refresh that reads both', async () => {
    const page = await boot()
    expect(blocks().map((el) => el.querySelectorAll('button.chats-usage-refresh').length)).toEqual([1, 0])
    // the other block keeps the Refresh's room, unseen and unreachable, so its read time lines up
    const spacer = block('studio').querySelector<HTMLElement>('.chats-usage-head .chats-usage-spacer')!
    expect(spacer.textContent).toBe('Refresh')
    expect(spacer.getAttribute('aria-hidden')).toBe('true')
    expect(spacer.hidden).toBe(false)
    expect(spacer.querySelector('button')).toBeNull()
    expect(block(null).querySelector('.chats-usage-spacer')).toBeNull()
    const reads = panelReads(page).length
    const studioReads = panelPaths(page).length
    advanceClock(15_000)
    press(block(null).querySelector('.chats-usage-refresh'))
    await settle()
    expect(panelReads(page)).toHaveLength(reads + 1)
    expect(panelPaths(page)).toHaveLength(studioReads + 1)
  })

  it('never adds the blocks', async () => {
    await boot()
    const text = panel().textContent!
    expect(parts(block('studio'), '.chats-usage-claude')[0]).toBe('today 1.3M in · 19k out')
    expect(parts(block(null), '.chats-usage-claude').join(' ')).not.toContain('1.3M')
    expect(text.match(/today 1\.3M in · 19k out/g)).toHaveLength(1)
    expect(text).not.toContain('2.7M')
    expect(text).not.toContain('2.8M')
  })

  it('says studio: update to add its figures below 3.9.0', async () => {
    await boot({ studioVersion: '3.8.0' })
    const studio = block('studio')
    expect(studio.querySelector('.chats-usage-title')!.textContent).toBe('Usage on studio')
    expect(studio.querySelector('.chats-usage-note')!.textContent).toBe('studio: update to add its figures')
    expect(shown(studio.querySelector('.chats-usage-note'))).toBe(true)
    expect(shown(studio.querySelector('.chats-usage-claude'))).toBe(false)
    expect(shown(studio.querySelector('.chats-usage-plan'))).toBe(false)
    expect(studio.querySelector('.chats-usage-ago')!.textContent).toBe('')
    // This Mac's block is as it was
    expect(shown(block(null).querySelector('.chats-usage-claude'))).toBe(true)
    expect(shown(block(null).querySelector('.chats-usage-note'))).toBe(false)
  })

  it('has no Copilot row for a 3.10 studio', async () => {
    // a studio before 3.11.0 answers a body with no Copilot or OpenCode part, as the page already reads one
    await boot({ studioVersion: '3.10.0', studioUsage: { summary: STUDIO_PANEL.summary } })
    expect(shown(block('studio').querySelector('.chats-usage-claude'))).toBe(true)
    expect(shown(block('studio').querySelector('.chats-usage-copilot'))).toBe(false)
    expect(shown(block('studio').querySelector('.chats-usage-opencode'))).toBe(false)
    expect(shown(block('studio').querySelector('.chats-usage-note'))).toBe(false)
    expect(shown(block(null).querySelector('.chats-usage-copilot'))).toBe(true)
  })

  it('greys studio\'s block with last read while offline', async () => {
    const page = await boot()
    expect(block('studio').classList.contains('mac-stale')).toBe(false)
    const since = iso(T0 - 5 * MIN)
    page.channel.set({ state: 'offline', since })
    await pollTick()
    advanceClock(15_000)
    press(block(null).querySelector('.chats-usage-refresh'))
    await settle()
    const studio = block('studio')
    expect(studio.classList.contains('mac-stale')).toBe(true)
    expect(block(null).classList.contains('mac-stale')).toBe(false)
    expect(studio.querySelector('.chats-usage-ago')!.textContent).toBe(`last read ${macClock(since)}`)
    // its last figures stay, and the one Refresh stays in the first block
    expect(parts(studio, '.chats-usage-claude')[0]).toBe('today 1.3M in · 19k out')
    expect(studio.querySelector('button.chats-usage-refresh')).toBeNull()
  })

  it('follows studio\'s state with one read of the usage each, and never on a timer', async () => {
    const page = await boot()
    const reads = () => panelReads(page).length
    const start = reads()
    // nothing changed: the poll runs and the panel is not read
    await pollTick()
    await pollTick()
    expect(reads()).toBe(start)
    // studio goes offline: the rows grey and the panel is read once, with no press
    const since = iso(T0 - 5 * MIN)
    page.channel.set({ state: 'offline', since })
    await pollTick()
    await settle()
    expect(reads()).toBe(start + 1)
    expect(block('studio').classList.contains('mac-stale')).toBe(true)
    expect(block('studio').querySelector('.chats-usage-ago')!.textContent).toBe(`last read ${macClock(since)}`)
    expect(block(null).classList.contains('mac-stale')).toBe(false)
    // later polls with the same state read nothing, and no timer reads
    await pollTick()
    await pollTick()
    await vi.advanceTimersByTimeAsync(4 * MIN)
    await settle()
    expect(reads()).toBe(start + 1)
    // studio is back: one more read, and the block is live again
    page.channel.set({ state: 'online', since: null })
    await pollTick()
    await settle()
    expect(reads()).toBe(start + 2)
    expect(block('studio').classList.contains('mac-stale')).toBe(false)
    expect(block('studio').querySelector('.chats-usage-ago')!.textContent).toMatch(/^read /)
  })

  it('tries a failed read of the usage again, on the next poll, and stops after three tries for one change', async () => {
    let fails = 0
    const page = await boot({ boot: { interceptFetch: (input, _init, next) => (String(input) === '/api/all/usage' && fails > 0 ? (fails--, Promise.resolve(new Response('{}', { status: 500 }))) : next()) } })
    const start = panelReads(page).length
    // studio goes offline and the one read of the panel fails: the block keeps its live look for now
    fails = 1
    page.channel.set({ state: 'offline', since: iso(T0 - 5 * MIN) })
    await pollTick()
    await settle()
    expect(panelReads(page)).toHaveLength(start + 1)
    expect(block('studio').classList.contains('mac-stale')).toBe(false)
    // the next poll reads it again, with no press, and the block greys
    await pollTick()
    await settle()
    expect(panelReads(page)).toHaveLength(start + 2)
    expect(block('studio').classList.contains('mac-stale')).toBe(true)
    // read, so later polls read nothing more
    await pollTick()
    await pollTick()
    expect(panelReads(page)).toHaveLength(start + 2)
  })

  it('stops trying a failing read of the usage after three tries for one change', async () => {
    let failing = false
    const page = await boot({ boot: { interceptFetch: (input, _init, next) => (failing && String(input) === '/api/all/usage' ? Promise.resolve(new Response('{}', { status: 500 })) : next()) } })
    const start = panelReads(page).length
    failing = true
    page.channel.set({ state: 'offline', since: iso(T0 - 5 * MIN) })
    for (let round = 0; round < 6; round++) {
      await pollTick()
      await settle()
    }
    expect(panelReads(page)).toHaveLength(start + 3)
    // a new change of state starts the count again
    page.channel.set({ state: 'online', since: null })
    await pollTick()
    await settle()
    expect(panelReads(page)).toHaveLength(start + 4)
  })

  it('takes studio\'s block away, with one read, when its records leave', async () => {
    const page = await boot()
    page.channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    await settle()
    const before = panelReads(page).length
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await settle()
    expect(blocks().map((el) => el.getAttribute('aria-label'))).toEqual(['Usage on this Mac'])
    expect(panelReads(page)).toHaveLength(before + 1)
  })

  it('reads the usage after a change of state seen while Find was away, once Find is shown again', async () => {
    const page = await boot()
    const start = panelReads(page).length
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    page.channel.set({ state: 'offline', since: iso(T0 - 5 * MIN) })
    await pollTick()
    await settle()
    expect(panelReads(page)).toHaveLength(start)
    await openFindChats()
    await settle()
    expect(block('studio').classList.contains('mac-stale')).toBe(true)
  })

  it('reads the usage on no state change outside All', async () => {
    const page = await boot({ mode: 'this' })
    const start = page.fetched.filter((read) => /\/api\/(all\/)?usage$/.test(read.url)).length
    page.channel.set({ state: 'offline', since: iso(T0 - 5 * MIN) })
    await pollTick()
    await settle()
    expect(page.fetched.filter((read) => /\/api\/(all\/)?usage$/.test(read.url))).toHaveLength(start)
  })

  it('says not counted when studio\'s body could not be read', async () => {
    const page = await bootAll(freshDb(), freshDb(), { laptopUsage: LAPTOP_PANEL, studioUsage: STUDIO_PANEL })
    // studio now answers its usage with something that is no body
    page.channel.set({ hub: new Hono().get('/api/usage', (c) => c.json({ nope: true })) })
    await openFindChats()
    const studio = block('studio')
    expect(studio.querySelector('.chats-usage-title')!.textContent).toBe('Usage on studio')
    expect(studio.querySelector('.chats-usage-note')!.textContent).toBe('not counted')
    expect(shown(studio.querySelector('.chats-usage-note'))).toBe(true)
    expect(shown(studio.querySelector('.chats-usage-claude'))).toBe(false)
  })

  it('draws This Mac\'s block alone outside All', async () => {
    await boot({ mode: 'this' })
    expect(blocks().map((el) => el.getAttribute('aria-label'))).toEqual(['Usage on this Mac'])
    // the region keeps the name it always had
    expect(panel().tagName).toBe('SECTION')
    expect(panel().getAttribute('aria-label')).toBe('Usage on this Mac')
  })
})

// agent time for the card: a session's span, on its own Mac
function span(db: Database.Database, session: string, project: string, agent: string, fromMs: number, toMs: number): void {
  vi.setSystemTime(fromMs)
  upsertActivity(db, { project, stream: 'main', agent, session, doing: `Work for ${session}` })
  vi.setSystemTime(toMs)
  endActivity(db, session)
}

function seedMacs(): { laptop: Database.Database; studio: Database.Database } {
  const laptop = freshDb()
  const studio = freshDb()
  span(laptop, 'weed-1', 'garden', 'claude-code', T0 - 6 * HOUR, T0 - 2 * HOUR)
  span(laptop, 'cook-1', 'kitchen', 'claude-code', T0 - 5 * HOUR, T0 - 3 * HOUR)
  span(laptop, 'cook-2', 'kitchen', 'copilot', T0 - 4 * HOUR, T0 - 3 * HOUR)
  span(studio, 'prune-1', 'orchard', 'claude-code', T0 - 5 * HOUR, T0 - 2 * HOUR)
  span(studio, 'water-1', 'garden', 'copilot', T0 - 4 * HOUR, T0 - 2 * HOUR)
  vi.setSystemTime(T0)
  return { laptop, studio }
}

async function bootCard(opts: Parameters<typeof bootAll>[2] = {}) {
  const { laptop, studio } = seedMacs()
  return bootAll(laptop, studio, { laptopUsage: LAPTOP_CARD, studioUsage: STUDIO_CARD, ...opts })
}

const sum = () => document.querySelector<HTMLElement>('.dash-ribbon-sum')!
const tools = () => [...document.querySelectorAll<HTMLElement>('.dash-ribbon-tool')]
const toolText = (name: string) => tools().find((el) => el.querySelector('.dash-ribbon-tool-name')?.textContent === name)?.textContent
const tail = (project: string) => document.querySelector(`.dash-ribbon-lane[data-ribbon-project="${project}"] .dash-ribbon-tail`)!.textContent!
const cardReads = (page: AllPage) => page.fetched.filter((read) => /^\/api\/(all\/)?usage\?range=/.test(read.url))

describe("Home's card adds both Macs, or says why not (pictures D and E)", () => {
  it("adds both Macs on Home's card", async () => {
    const page = await bootCard({ studioVersion: ADDS_STUDIO })
    expect(cardReads(page).map((read) => read.url)).toEqual(['/api/all/usage?range=24h'])
    expect(sum().textContent).toBe(' of agent time · 3.9M tokens')
    expect(sum().getAttribute('title')).toBe('This Mac 1.92M · studio 1.98M')
    expect(toolText('Claude Code')).toMatch(/2\.9M tokens$/)
    expect(tail('orchard')).toMatch(/ · 577k$/)
    expect(toolText('studio')).toBeUndefined()
  })

  it('gives the split only when the sum shows both Macs\' tokens: not under an agent lens', async () => {
    const { laptop, studio } = seedMacs()
    insertItem(laptop, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Pick a tomato variety' })
    await bootAll(laptop, studio, { laptopUsage: LAPTOP_CARD, studioUsage: STUDIO_CARD, studioVersion: ADDS_STUDIO })
    expect(sum().getAttribute('title')).toBe('This Mac 1.92M · studio 1.98M')
    const agents = document.getElementById('agentSelect') as HTMLSelectElement
    expect([...agents.options].map((option) => option.value)).toContain('claude-code')
    agents.value = 'claude-code'
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    await pollTick()
    // the sum still reads the agent's tokens, and a split of every tool's tokens cannot match it
    expect(sum().textContent).toMatch(/ of agent time · [\d.]+[kM] tokens$/)
    expect(sum().hasAttribute('title')).toBe(false)
    agents.value = ''
    agents.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    await pollTick()
    expect(sum().getAttribute('title')).toBe('This Mac 1.92M · studio 1.98M')
  })

  it("splits the sum under a project lens over that project's tokens", async () => {
    const { laptop, studio } = seedMacs()
    ask(laptop, { project: 'garden', title: 'Pick a tomato variety' })
    await bootAll(laptop, studio, { laptopUsage: LAPTOP_CARD, studioUsage: STUDIO_CARD, studioVersion: ADDS_STUDIO })
    press(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
    await settle()
    await pollTick()
    // garden: This Mac 1.0M Claude Code; studio 822.5k Claude Code + 583.4k Copilot
    expect(sum().textContent).toBe(' of agent time · 2.4M tokens')
    expect(sum().getAttribute('title')).toBe('This Mac 1M · studio 1.4M')
  })

  it('gives no split while the sum is still calculating', async () => {
    // studio's count has not finished: its tokens are in the reply, the merged sum says calculating
    await bootCard({ studioVersion: ADDS_STUDIO, studioUsage: { ...STUDIO_CARD, counting: true } })
    expect(sum().textContent).toBe(' of agent time · calculating…')
    expect(sum().hasAttribute('title')).toBe(false)
  })

  it("keeps This Mac's tokens and says studio: update to add its figures", async () => {
    // studio below the floor of end_ms: picture E
    await bootCard({ studioVersion: '3.11.1' })
    expect(sum().textContent).toBe(' of agent time · This Mac: 1.9M tokens')
    expect(sum().hasAttribute('title')).toBe(false)
    const studio = tools().filter((el) => el.querySelector('.dash-ribbon-tool-name')?.textContent === 'studio')
    expect(studio).toHaveLength(1)
    expect(studio[0]!.textContent).toBe('studio: update to add its figures')
    expect(tail('orchard')).toMatch(/ · —$/)
    expect(toolText('Claude Code')).toMatch(/1\.5M tokens$/)
  })

  it('says studio: not counted when its figures could not be used', async () => {
    // a studio whose count gave up has nothing to add
    await bootCard({ studioVersion: ADDS_STUDIO, studioUsage: { chats: 0, uncounted: 1, projects: {} } })
    expect(sum().textContent).toBe(' of agent time · This Mac: 1.9M tokens')
    expect(sum().hasAttribute('title')).toBe(false)
    expect(toolText('studio')).toBe('studio: not counted')
  })

  it("shows This Mac's tokens with no studio line while studio is offline", async () => {
    await bootCard({ studioVersion: ADDS_STUDIO, mac: { state: 'offline', since: iso(T0 - 2 * MIN) } })
    expect(sum().textContent).toBe(' of agent time · This Mac: 1.9M tokens')
    expect(sum().hasAttribute('title')).toBe(false)
    expect(toolText('studio')).toBeUndefined()
  })

  it("shows This Mac's tokens with no studio line while studio is checked again", async () => {
    await bootCard({ studioVersion: ADDS_STUDIO, mac: { state: 'checking' } })
    expect(sum().textContent).toBe(' of agent time · This Mac: 1.9M tokens')
    expect(toolText('studio')).toBeUndefined()
  })

  it('drops its figures when All is chosen or left, and when studio\'s state or version changes', async () => {
    let hold: Promise<void> | null = null
    const page = await bootCard({
      studioVersion: ADDS_STUDIO,
      boot: { interceptFetch: async (input, _init, next) => (/usage\?range=/.test(String(input)) && hold ? hold.then(next) : next()) },
    })
    expect(sum().textContent).toBe(' of agent time · 3.9M tokens')
    let reads = cardReads(page).length
    const dropped = async (change: () => void | Promise<void>, then: string) => {
      let release = () => {}
      hold = new Promise<void>((resolve) => { release = resolve })
      await change()
      await pollTick()
      // read again at the next paint, and calculating until it lands
      expect(cardReads(page)).toHaveLength(reads + 1)
      expect(sum().textContent).toMatch(/ · (This Mac: )?calculating…$/)
      hold = null
      release()
      await settle()
      await pollTick()
      expect(sum().textContent).toBe(then)
      reads += 1
    }
    // studio's version falls below end_ms's floor
    await dropped(() => page.channel.set({ version: '3.11.1' }), ' of agent time · This Mac: 1.9M tokens')
    expect(toolText('studio')).toBe('studio: update to add its figures')
    await dropped(() => page.channel.set({ version: ADDS_STUDIO }), ' of agent time · 3.9M tokens')
    await dropped(() => page.channel.set({ state: 'checking' }), ' of agent time · This Mac: 1.9M tokens')
    expect(toolText('studio')).toBeUndefined()
    await dropped(() => page.channel.set({ state: 'online' }), ' of agent time · 3.9M tokens')
    await dropped(() => page.connect.set('this'), ' of agent time · 1.9M tokens')
    expect(cardReads(page).at(-1)!.url).toBe('/api/usage?range=24h')
    await dropped(() => page.connect.set('all'), ' of agent time · 3.9M tokens')
    expect(cardReads(page).at(-1)!.url).toBe('/api/all/usage?range=24h')
  })

  it('does not drop its figures when nothing about studio changed', async () => {
    const page = await bootCard({ studioVersion: ADDS_STUDIO })
    const reads = cardReads(page).length
    await pollTick()
    await pollTick()
    expect(cardReads(page)).toHaveLength(reads)
    expect(sum().textContent).toBe(' of agent time · 3.9M tokens')
  })

  it('asks nothing while counting is off', async () => {
    localStorage.setItem(COUNT_TOKENS_KEY, 'false')
    const page = await bootCard({ studioVersion: ADDS_STUDIO })
    await pollTick()
    expect(page.fetched.filter((read) => /\/api\/(all\/)?usage/.test(read.url))).toEqual([])
    expect(sum().textContent).toBe(' of agent time')
    expect(page.channel.paths.filter((path) => path.startsWith('/api/usage'))).toEqual([])
  })
})
