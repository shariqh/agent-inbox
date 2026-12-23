// @vitest-environment jsdom
// #787 All view, release 2, PR 6: the usage panel with one block per Mac (picture C). The laptop is the harness's own viewer and studio a second real viewer
// behind the fake channel; each counts from a stand-in counter that reads no transcript. Presses are real input events.
// Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { ClaudeUsageSummary } from '../../src/chat-usage.js'
import { macClock } from '../../public/mac.js'
import { HUB, freshDb } from '../all-fixtures.js'
import type { FakeFigures } from '../all-fixtures.js'
import { T0, advanceClock, openFindChats, pollTick, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'
import type { AllPage } from './all-page.js'

useDomTest()
useAllBridges()

const MIN = 60_000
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
  })
})
