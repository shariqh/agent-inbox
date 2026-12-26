// @vitest-environment jsdom
// #787 All view, Task 6.1: each record says its Mac where it needs telling apart (pictures 02, 02b and
// 04 of the review gallery). A studio record always carries a "studio" chip; a This Mac record carries
// "This Mac" only beside a studio record of the same project (Needs you, Working, Find) or title (Plans).
// Find searches the label while All is on, and only then. Presses are real input events. Synthetic
// values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HUB, ask, freshDb, plan, session } from '../all-fixtures.js'
import { advanceClock, pollTick, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const rowEl = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-card-id]')].find((el) => el.querySelector('.nrow-title')?.textContent === title) ?? null
const chipOf = (el: Element | null | undefined) => el?.querySelector('.mac-chip:not([hidden])')?.textContent ?? null
const sessionCard = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === `session:${id}`) ?? null

// picture 02: two garden asks on This Mac, one on studio; kitchen on This Mac only; orchard on studio only
function seed(): { laptop: Database.Database; studio: Database.Database; drip: string } {
  const laptop = freshDb()
  const studio = freshDb()
  ask(laptop, { project: 'garden', title: 'Pick a tomato variety' })
  advanceClock()
  ask(laptop, { project: 'garden', title: 'Water the beds at dawn or dusk?' })
  advanceClock()
  const drip = ask(studio, { project: 'garden', title: 'Order the new drip line now?' })
  advanceClock()
  ask(laptop, { project: 'kitchen', title: 'Print new labels for the spice rack?' })
  advanceClock()
  ask(studio, { project: 'orchard', title: 'Prune the pear trees now or after the frost?' })
  return { laptop, studio, drip }
}

async function typeInFind(text: string): Promise<void> {
  press(document.querySelector('.tab[data-tab="find"]'))
  await settle()
  const field = document.getElementById('findQuery') as HTMLInputElement
  field.value = text
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(200)
}

const findRowFor = (id: string) => document.querySelector<HTMLElement>(`#find .find-row[data-card-id="${id}"]`)

describe('Mac chips in All', () => {
  it('chips studio\'s records and This Mac\'s only beside them', async () => {
    const { laptop, studio, drip } = seed()
    // picture 02b: kitchen on This Mac, orchard on studio, garden on both
    session(laptop, { session: 'label-1', project: 'kitchen', started: '2026-07-20T09:00:00.000Z' })
    session(studio, { session: 'frost-1', project: 'orchard', started: '2026-07-20T09:01:00.000Z' })
    session(laptop, { session: 'water-1', project: 'garden', started: '2026-07-20T09:02:00.000Z' })
    session(studio, { session: 'drip-1', project: 'garden', started: '2026-07-20T09:03:00.000Z' })
    await bootAll(laptop, studio)
    expect(chipOf(rowEl('Pick a tomato variety'))).toBe('This Mac')
    expect(chipOf(rowEl('Water the beds at dawn or dusk?'))).toBe('This Mac')
    expect(chipOf(rowEl('Order the new drip line now?'))).toBe('studio')
    expect(chipOf(rowEl('Print new labels for the spice rack?'))).toBeNull()
    expect(chipOf(rowEl('Prune the pear trees now or after the frost?'))).toBe('studio')
    // the chip sits on the right, just before the age
    const meta = rowEl('Order the new drip line now?')!.querySelector('.nrow-meta')!
    expect(meta.querySelector('.mac-chip + .nrow-asked')).not.toBeNull()
    // the open studio ask says its Mac in its head, after the project, once (picture 02)
    press(rowEl('Order the new drip line now?'))
    await settle()
    const card = document.querySelector(`#needsYouList .nrow[data-card-id="${HUB}_${drip}"] .nrow-card`)!
    expect(chipOf(card.querySelector('.nrow-card-head'))).toBe('studio')
    expect(card.querySelectorAll('.mac-chip')).toHaveLength(1)
    // Working: after agent · branch, on both Macs' garden sessions and studio's orchard one, not on kitchen's
    expect(chipOf(sessionCard('label-1')?.querySelector('.sc-chips'))).toBeNull()
    expect(chipOf(sessionCard(`${HUB}_frost-1`)?.querySelector('.sc-chips'))).toBe('studio')
    expect(chipOf(sessionCard('water-1')?.querySelector('.sc-chips'))).toBe('This Mac')
    expect(chipOf(sessionCard(`${HUB}_drip-1`)?.querySelector('.sc-chips'))).toBe('studio')
  })

  it('draws exactly one Mac chip on an open studio card', async () => {
    const { laptop, studio, drip } = seed()
    await bootAll(laptop, studio)
    press(rowEl('Order the new drip line now?'))
    await settle()
    const card = document.querySelector(`#needsYouList .nrow[data-card-id="${HUB}_${drip}"] .nrow-card`)!
    expect([...card.querySelectorAll('.mac-chip')].map((chip) => chip.textContent)).toEqual(['studio'])
    expect(card.querySelector('.card-origin .mac-chip')).toBeNull()
  })

  it('chips both Spring planting plans', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const mine = plan(laptop, { project: 'garden', title: 'Spring planting', rows: ['Choose the tomato seeds', 'Dig the beds'] })
    const pantry = plan(laptop, { project: 'kitchen', title: 'Pantry tidy', rows: ['Sort the jars'] })
    const theirs = plan(studio, { project: 'garden', title: 'Spring planting', rows: ['Lay the drip line', 'Fix the gate latch'] })
    await bootAll(laptop, studio)
    // Home's Plans in progress
    const lane = (id: string) => document.querySelector(`#dashboard [data-pl-plan="${id}"]`)
    expect(chipOf(lane(mine))).toBe('This Mac')
    expect(chipOf(lane(`${HUB}_${theirs}`))).toBe('studio')
    expect(chipOf(lane(pantry))).toBeNull()
    press(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const summary = (id: string) => document.querySelector(`#boards [data-card-id="${id}"] > summary`)
    expect(chipOf(summary(mine))).toBe('This Mac')
    expect(chipOf(summary(`${HUB}_${theirs}`))).toBe('studio')
    expect(chipOf(summary(pantry))).toBeNull()
    // after the title
    expect(summary(`${HUB}_${theirs}`)!.querySelector('.board-title + .mac-chip')).not.toBeNull()
  })

  it('draws a hostile label as text', async () => {
    const { laptop, studio } = seed()
    const hostile = '<img src=x onerror="globalThis.hacked=1">'
    const { channel } = await bootAll(laptop, studio)
    channel.set({ label: hostile })
    await pollTick()
    expect(chipOf(rowEl('Order the new drip line now?'))).toBe(hostile)
    expect(document.querySelectorAll('img[src="x"]')).toHaveLength(0)
    expect((globalThis as Record<string, unknown>)['hacked']).toBeUndefined()
  })

  it('finds studio\'s cards by typing studio', async () => {
    const { laptop, studio, drip } = seed()
    await bootAll(laptop, studio)
    await typeInFind('studio')
    expect(findRowFor(`${HUB}_${drip}`)).not.toBeNull()
    expect(chipOf(findRowFor(`${HUB}_${drip}`))).toBe('studio')
    // This Mac's garden asks match neither the word nor the label
    expect(document.querySelectorAll('#find .find-row[data-card-id]')).toHaveLength(2)
  })

  it('This Mac\'s Find does not match mac or this', async () => {
    const { laptop, studio } = seed()
    await bootAll(laptop, studio, { mode: 'this' })
    for (const word of ['mac', 'this']) {
      await typeInFind(word)
      expect(document.querySelectorAll('#find .find-row[data-card-id]'), word).toHaveLength(0)
    }
    expect(document.querySelector('.mac-chip')).toBeNull()
  })
})

describe('the chip\'s look', () => {
  it('.mac-chip uses only the pill, tag and text tokens', () => {
    const css = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'style.css'), 'utf8')
    const rule = css.match(/(?:^|\n)\.mac-chip(?:, \.project-label-chip)? \{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/border-radius: var\(--radius-pill\)/)
    expect(rule).toMatch(/font-size: var\(--fs-meta\)/)
    expect(rule).toMatch(/font-weight: 500/)
    expect(rule).toMatch(/(?:^|;)\s*color: var\(--app-text-soft\)/)
    expect(rule).toMatch(/border: 1px solid color-mix\(in srgb, var\(--app-text\) 16%, transparent\)/)
    expect(rule).toMatch(/background: color-mix\(in srgb, var\(--app-text\) 4%, transparent\)/)
    expect(rule).toMatch(/height: 18px/)
    expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})
