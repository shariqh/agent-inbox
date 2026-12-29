// @vitest-environment jsdom
// #787 All view, Task 5.2: each record closes by its own Mac's closed set, and every count the page draws
// counts a Mac's records only while the Dock counts that Mac: online or checking. The title badge then
// equals the Dock badge (the laptop's asks plus an online hub's) in every state but `needs_update`.
// Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject, upsertActivity } from '../../src/store.js'
import { HUB, ask, freshDb, session } from '../all-fixtures.js'
import { DRAFTS_KEY } from '../../public/drafts.js'
import { advanceClock, badgeCount, pollTick, rowTitles, settle, showAgents, tabCount, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const queueCount = () => Number(document.querySelector('#needsYouList .queue-count')?.textContent || 0)
const railBadge = (project: string) => document.querySelector(`#rail button.rail-tab[data-project="${project}"] .rail-badge`)?.textContent ?? ''
// the marks' counts summed: what the All row showed, which equals the suppressed badge
const railAll = () => String([...document.querySelectorAll('#rail .rail-badge')].reduce((n, badge) => n + Number(badge.textContent || 0), 0))
const archivedTrigger = () => document.getElementById('closedProjectsTrigger')
// the waiting count on a row of the launcher's Archived projects group, which this opens first as a person would
// (release 4: the row says it in words, "Archived · N waiting")
const foldBadge = (project: string) => {
  const trigger = archivedTrigger()
  if (trigger && !document.getElementById('launcher')) press(trigger)
  const words = document.querySelector(`#launcher [data-entry="archived:${project}"] .search-result-context`)?.textContent ?? ''
  return /· (\d+) waiting/.exec(words)?.[1] ?? ''
}
const foldMuted = () => archivedTrigger()?.getAttribute('aria-label') ?? ''
// release 5: Today is on Agents
// release 5 (A5): the Agent time tile's figure, which counts claim time (L3)
const hours = () => document.querySelector('#agentsStats .stat[data-figure="time"] .stat-figure .visually-hidden')?.textContent

// three asks on the laptop, two on studio
function seed(): { laptop: Database.Database; studio: Database.Database; studioGarden: string } {
  const laptop = freshDb()
  const studio = freshDb()
  ask(laptop, { project: 'garden', title: 'Water the beds?' })
  advanceClock()
  ask(laptop, { project: 'garden', title: 'Mulch the roses?' })
  advanceClock()
  ask(laptop, { project: 'kitchen', title: 'Bake on Sunday?' })
  advanceClock()
  const studioGarden = ask(studio, { project: 'garden', title: 'Plant the tulips?' })
  advanceClock()
  ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
  return { laptop, studio, studioGarden }
}

describe('counts in All equal the Dock badge', () => {
  it('the title badge equals laptop asks plus online studio asks', async () => {
    const { laptop, studio } = seed()
    await bootAll(laptop, studio)
    expect(rowTitles()).toHaveLength(5)
    expect(badgeCount()).toBe(5)
    expect(tabCount('dashboard')).toBe('5')
    expect(queueCount()).toBe(5)
    expect(railAll()).toBe('5')
  })

  it('an offline studio stops counting at once', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    expect(badgeCount()).toBe(5)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    // greyed, still drawn, not counted
    expect(rowTitles()).toHaveLength(5)
    expect(badgeCount()).toBe(3)
    expect(tabCount('dashboard')).toBe('3')
    expect(queueCount()).toBe(3)
    expect(railAll()).toBe('3')
    expect(railBadge('garden')).toBe('2')
    expect(railBadge('orchard')).toBe('')
  })

  it('a checking studio is greyed and still counted', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'checking' })
    await pollTick()
    expect(rowTitles()).toHaveLength(5)
    expect(badgeCount()).toBe(5)
    expect(tabCount('dashboard')).toBe('5')
  })

  it('a needs-update studio shows and counts the laptop only', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'needs_update', version: '2.25.1' })
    await pollTick()
    await pollTick()
    expect(rowTitles()).toHaveLength(3)
    expect(rowTitles()).not.toContain('Plant the tulips?')
    expect(badgeCount()).toBe(3)
    expect(tabCount('dashboard')).toBe('3')
  })

  it('a project closed on studio only still counts the laptop\'s asks', async () => {
    const { laptop, studio } = seed()
    closeProject(studio, 'garden')
    await bootAll(laptop, studio)
    // the laptop's two garden asks and its kitchen ask; studio's orchard ask
    expect(badgeCount()).toBe(4)
    expect(rowTitles()).toEqual(expect.arrayContaining(['Water the beds?', 'Mulch the roses?', 'Prune the pear trees?']))
    expect(rowTitles()).not.toContain('Plant the tulips?')
    // the rail agrees with the badge: studio's tulips ask is muted in the Archived popover, not on garden's open mark
    expect(railAll()).toBe('4')
    expect(railBadge('garden')).toBe('2')
    expect(foldBadge('garden')).toBe('1')
    expect(foldMuted()).toBe('Archived (1), 1 item muted')
  })

  it('a project closed on the laptop only leaves studio\'s ask answerable and findable', async () => {
    const { laptop, studio, studioGarden } = seed()
    closeProject(laptop, 'garden')
    const id = `${HUB}_${studioGarden}`
    // an answer typed before the page was last closed: back in its box only while its project is open on its Mac
    localStorage.setItem(DRAFTS_KEY, JSON.stringify({ v: 1, entries: {
      [`reply:${id}`]: {
        savedAt: Date.now() - 1000,
        draft: { type: 'reply', itemId: id, title: 'Plant the tulips?', text: 'In October.', context: '', answer: { at: null, source: null, kind: null, text: null }, intent: null },
      },
    } }))
    await bootAll(laptop, studio)
    // the laptop's kitchen ask and studio's two
    expect(badgeCount()).toBe(3)
    expect(document.querySelector('#needsYouList .stale-drafts-fold'), 'no unsent response: the draft went back to its box').toBeNull()
    // listed in Needs you without a peek: garden is open on studio
    expect(rowTitles()).toEqual(expect.arrayContaining(['Bake on Sunday?', 'Plant the tulips?', 'Prune the pear trees?']))
    expect(rowTitles()).not.toContain('Water the beds?')
    // the rail agrees with the badge: studio's garden ask counts on garden's open row, the laptop's two are muted
    expect(railAll()).toBe('3')
    expect(railBadge('garden')).toBe('1')
    expect(foldBadge('garden')).toBe('2')
    expect(foldMuted()).toBe('Archived (1), 2 items muted')
    press(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    const field = document.getElementById('findQuery') as HTMLInputElement
    field.value = 'tulips'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(200)
    expect(document.querySelector(`#find .find-row[data-card-id="${id}"]`)).not.toBeNull()
  })
})

describe('Home reads each record by its own Mac\'s closed set', () => {
  // a minute of work in kitchen on the laptop and in garden on studio
  function working(): { laptop: Database.Database; studio: Database.Database } {
    const laptop = freshDb()
    const studio = freshDb()
    upsertActivity(laptop, { session: 'bake-1', project: 'kitchen', stream: 'main', agent: 'baker', doing: 'Baking', idle: false })
    upsertActivity(studio, { session: 'dig-1', project: 'garden', stream: 'main', agent: 'planter', doing: 'Digging', idle: false })
    advanceClock(60_000)
    return { laptop, studio }
  }

  it('keeps studio\'s hours in a project closed on the laptop only', async () => {
    const { laptop, studio } = working()
    closeProject(laptop, 'garden')
    await bootAll(laptop, studio)
    await showAgents()
    expect(hours()).toBe('2m')
  })

  it('drops studio\'s hours in a project closed on studio only', async () => {
    const { laptop, studio } = working()
    closeProject(studio, 'garden')
    await bootAll(laptop, studio)
    await showAgents()
    expect(hours()).toBe('1m')
  })

  it('peeking a project closed on both Macs shows studio\'s session and ask in Home\'s lanes', async () => {
    const { laptop, studio } = working()
    ask(studio, { project: 'garden', title: 'Plant the tulips?', session: 'dig-1' })
    closeProject(laptop, 'garden')
    closeProject(studio, 'garden')
    await bootAll(laptop, studio)
    const lane = () => [...document.querySelectorAll<HTMLElement>('.working-lane .ah-cards [data-session-card]')].map((el) => el.dataset.sessionCard)
    expect(lane()).not.toContain(`session:${HUB}_dig-1`)
    press(archivedTrigger())
    press(document.querySelector('#launcher [role="option"][data-entry="archived:garden"]'))
    await settle()
    expect(lane()).toEqual([`session:${HUB}_dig-1`])
    expect(queueCount()).toBe(1)
  })
})

describe('the Agents lead in All (release 5)', () => {
  it('says "on both Macs" in the Agents lead in All (release 5, A7)', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    session(laptop, { session: 'dig-1', project: 'garden', started: '2026-07-20T09:00:00.000Z' })
    await bootAll(laptop, studio)
    press(document.querySelector('.tab[data-tab="agents"]'))
    await settle()
    expect(document.getElementById('agentsLead')!.textContent).toMatch(/^\d+ working, \d+ quiet on both Macs$/)
  })
})
