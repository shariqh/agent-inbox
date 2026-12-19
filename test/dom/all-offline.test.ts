// @vitest-environment jsdom
// #787 All view, Task 6.2: a dropped studio greys, then leaves (pictures 03a and 03b of the review
// gallery). For ten minutes after it goes offline its records stay, at half strength, "last read 9:42" in
// place of their age and every action off with the reason; an open studio ask keeps its draft and says
// why answers wait. Then they leave, one quiet line above Needs you says so, and a typed draft becomes an
// unsent response. While studio is checked again its records grey with no line and never leave on a
// timer. In All, the closed banner shows only when every record of the project is closed on its own Mac.
// Presses are real input events. Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject } from '../../src/store.js'
import { HUB, ask, freshDb, session } from '../all-fixtures.js'
import { advanceClock, answerInput, pollTick, row, sendButton, settle, type, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const TEN_MINUTES = 10 * 60_000
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const WAIT_LINE = 'studio can\'t be reached, so answers wait. Your draft is kept; send it when studio is back.'
const sessionCard = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === `session:${id}`) ?? null
const goneLine = () => {
  const el = document.querySelector<HTMLElement>('#needsYouList .mac-gone')
  return el && !el.hidden ? el.textContent : null
}
const findStatus = () => {
  const el = document.getElementById('findStatus')
  return el && !el.hidden ? el.textContent : null
}

// three asks on the laptop, two on studio, and a working session on each
function seed(): { laptop: Database.Database; studio: Database.Database; drip: string; pear: string; tomato: string } {
  const laptop = freshDb()
  const studio = freshDb()
  const tomato = ask(laptop, { project: 'garden', title: 'Pick a tomato variety' })
  advanceClock()
  ask(laptop, { project: 'garden', title: 'Water the beds at dawn or dusk?' })
  advanceClock()
  const drip = ask(studio, { project: 'garden', title: 'Order the new drip line now?' })
  advanceClock()
  ask(laptop, { project: 'kitchen', title: 'Print new labels for the spice rack?' })
  advanceClock()
  const pear = ask(studio, { project: 'orchard', title: 'Prune the pear trees now or after the frost?' })
  session(laptop, { session: 'label-1', project: 'kitchen', started: '2026-07-20T09:00:00.000Z' })
  session(studio, { session: 'frost-1', project: 'orchard', started: '2026-07-20T09:01:00.000Z' })
  return { laptop, studio, drip: `${HUB}_${drip}`, pear: `${HUB}_${pear}`, tomato }
}

async function open(id: string): Promise<void> {
  press(row(id))
  await settle()
}

describe('studio offline in All', () => {
  it('greys studio\'s records with last read', async () => {
    const { laptop, studio, drip, pear, tomato } = seed()
    const { channel } = await bootAll(laptop, studio)
    const since = new Date().toISOString()
    channel.set({ state: 'offline', since })
    await pollTick()
    for (const id of [drip, pear]) {
      expect(row(id)?.classList.contains('mac-stale'), id).toBe(true)
      expect(row(id)?.querySelector('.mac-last-read')?.textContent).toBe(`last read ${clock(since)}`)
      expect(row(id)?.querySelector('.nrow-asked')).toBeNull()
    }
    expect(row(tomato)?.classList.contains('mac-stale')).toBe(false)
    expect(row(tomato)?.querySelector('.nrow-asked')).not.toBeNull()
    const card = sessionCard(`${HUB}_frost-1`)!
    expect(card.classList.contains('mac-stale')).toBe(true)
    expect(card.querySelector('.sc-when')?.textContent).toBe(`last read ${clock(since)}`)
    expect(sessionCard('label-1')!.classList.contains('mac-stale')).toBe(false)
    // picture 3a: no line above Needs you yet
    expect(goneLine()).toBeNull()
  })

  it('disables studio\'s buttons with the reason, and keeps This Mac\'s live', async () => {
    const { laptop, studio, drip, tomato } = seed()
    const { bridge, channel } = await bootAll(laptop, studio)
    await open(drip)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    const card = row(drip)!.querySelector<HTMLElement>('.nrow-card')!
    expect(card).not.toBeNull()
    // the open card is not faded, and says why its answers wait
    expect(card.querySelector('.mac-stale-note')?.textContent).toBe(WAIT_LINE)
    const writes = [...row(drip)!.querySelectorAll<HTMLButtonElement>('button')].filter((el) => !el.matches('.nrow-card-close'))
    expect(writes.length).toBeGreaterThan(2)
    for (const el of writes) {
      expect(el.disabled, el.textContent ?? '').toBe(true)
      expect(el.title).toBe('studio can\'t be reached')
    }
    expect(row(drip)!.querySelector<HTMLButtonElement>('.nrow-card-close')!.disabled).toBe(false)
    const before = bridge.posts.length
    press(row(drip)!.querySelector('.nrow-dismiss'))
    await settle()
    expect(bridge.posts.length).toBe(before)
    // This Mac's own row keeps its ✕
    expect(row(tomato)!.querySelector<HTMLButtonElement>('.nrow-dismiss')!.disabled).toBe(false)
    expect(sessionCard(`${HUB}_frost-1`)!.querySelector<HTMLButtonElement>('[data-ah-action="message"]')?.disabled ?? true).toBe(true)
  })

  it('keeps a typed draft on a studio card through offline and its exit', async () => {
    const { laptop, studio, drip } = seed()
    const { channel } = await bootAll(laptop, studio)
    await open(drip)
    type(answerInput(drip), 'Order it, but only the 50 m roll')
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(answerInput(drip)?.value).toBe('Order it, but only the 50 m roll')
    expect(row(drip)?.querySelector('.mac-stale-note')?.textContent).toBe(WAIT_LINE)
    expect(sendButton(drip)?.disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    await settle()
    expect(row(drip)).toBeNull()
    const fold = document.querySelector<HTMLDetailsElement>('#needsYouList .stale-drafts-fold')
    expect(fold?.textContent).toContain('Order it, but only the 50 m roll')
  })

  it('shows the quiet line only after studio\'s records leave', async () => {
    const { laptop, studio, drip, pear } = seed()
    const { channel } = await bootAll(laptop, studio)
    const since = new Date().toISOString()
    channel.set({ state: 'offline', since })
    await pollTick()
    expect(goneLine()).toBeNull()
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    await settle()
    expect(goneLine()).toBe(`studio can't be reached since ${clock(since)}`)
    expect(row(drip)).toBeNull()
    expect(row(pear)).toBeNull()
    expect(sessionCard(`${HUB}_frost-1`)).toBeNull()
    // the line sits above Needs you's heading
    const header = document.querySelector('#needsYouList .tab-header')!
    expect(header.firstElementChild?.classList.contains('mac-gone')).toBe(true)
  })

  it('says only that studio can\'t be reached when it was never online this run', async () => {
    const { laptop, studio, drip } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'offline', since: null })
    await pollTick()
    await pollTick()
    expect(goneLine()).toBe('studio can\'t be reached')
    expect(row(drip)).toBeNull()
  })

  it('says not searched on studio', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    press(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    expect(findStatus()).not.toBe('not searched on studio')
    const field = document.getElementById('findQuery') as HTMLInputElement
    field.value = 'beds'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(200)
    expect(findStatus()).toBe('not searched on studio')
    channel.set({ state: 'online', since: null })
    await pollTick()
    await pollTick()
    expect(findStatus()).toBeNull()
  })

  it('greys without a line while checking', async () => {
    const { laptop, studio, drip } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'checking', since: null })
    await pollTick()
    expect(row(drip)?.classList.contains('mac-stale')).toBe(true)
    // no time to say when it was last read: the age stays
    expect(row(drip)?.querySelector('.nrow-asked')).not.toBeNull()
    expect(goneLine()).toBeNull()
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 60_000)
    await settle()
    expect(row(drip)?.classList.contains('mac-stale')).toBe(true)
    expect(goneLine()).toBeNull()
  })
})

describe('the closed banner in All', () => {
  const banner = () => document.querySelector('.content > .closed-banner')

  async function select(project: string): Promise<void> {
    press(document.querySelector(`#rail button.rail-tab[data-project="${project}"]`))
    await settle()
  }

  it('does not show for a project closed on This Mac only', async () => {
    const { laptop, studio } = seed()
    closeProject(laptop, 'garden')
    await bootAll(laptop, studio)
    await select('garden')
    expect(banner()).toBeNull()
  })

  it('does not show for a project closed on studio only', async () => {
    const { laptop, studio } = seed()
    closeProject(studio, 'garden')
    await bootAll(laptop, studio)
    await select('garden')
    expect(banner()).toBeNull()
  })

  it('shows when the project is closed on both Macs', async () => {
    const { laptop, studio } = seed()
    closeProject(laptop, 'garden')
    closeProject(studio, 'garden')
    await bootAll(laptop, studio)
    await select('garden')
    expect(banner()?.textContent).toContain('garden is closed')
  })
})
