// @vitest-environment jsdom
// Release 6, pull request 3 (D3): the launcher's "With the agent" and "Priority" rows reach Home's fold and Priority
// menu from any page, found by the names the gone dialogs and buttons had (Handoffs, Filter, Sort). Synthetic values:
// garden, orchard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, replyItem } from '../../src/store.js'
import { bootApp, click, freshDb, searchFor, setViewport, settle, useDomTest } from './harness.js'

useDomTest()

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
const dbs: Database.Database[] = []
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(300)
  for (const d of dbs.splice(0)) d.close()
  document.body.replaceChildren()
})

const field = () => document.getElementById('launcherInput') as HTMLInputElement
const option = (id: string) => document.querySelector<HTMLElement>(`#searchResults [role="option"][data-entry="${CSS.escape(id)}"]`)
function key(target: EventTarget | null, init: KeyboardEventInit) {
  ;(target ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}
/** Points at the option and presses Enter in the field, then settles (as the release 4 launcher tests do). */
async function choose(id: string) {
  const node = option(id)
  expect(node, `an option ${id}`).not.toBeNull()
  node!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  key(field(), { key: 'Enter' })
  await settle()
}
const fold = () => document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer > details[data-deferred-fold="with-agent"]')
const panel = () => document.getElementById('priorityPanel') as HTMLElement
const homeShown = () => document.getElementById('needsYou')?.hidden === false

/**
 * One ask waiting in garden; with `withAgent`, a second one answered and waiting for the agent to collect it; with
 * `width`, the window is that wide from boot (setViewport must come before bootApp).
 */
async function garden({ asks = true, withAgent = false, width = 0 } = {}) {
  const d = freshDb()
  dbs.push(d)
  if (asks) insertItem(d, { ...AGENT, kind: 'question', title: 'Water the garden today?' })
  if (withAgent) replyItem(d, insertItem(d, { ...AGENT, kind: 'question', title: 'Paint the orchard gate green?' }), 'Yes')
  if (width) setViewport(width)
  await bootApp(d)
}
async function onPlans() {
  click(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
  expect(homeShown()).toBe(false)
}

describe('the launcher reaches Home’s queue controls (D3)', () => {
  it('With the agent opens the fold on Home from another page, found by "handoffs"', async () => {
    await garden({ withAgent: true })
    expect(fold()?.open).toBe(false)
    await onPlans()
    await searchFor('handoffs')
    await choose('action:act-23')
    expect(homeShown()).toBe(true)
    expect(fold()?.open).toBe(true)
    expect(document.activeElement).toBe(fold()?.querySelector(':scope > summary'))
  })

  it('offers no With the agent while nothing is with the agent', async () => {
    await garden()
    await searchFor('handoffs')
    expect(option('action:act-23')).toBeNull()
  })

  it('Priority opens the panel on Home from another page, found by "filter" and by "sort"', async () => {
    await garden()
    await onPlans()
    await searchFor('sort')
    expect(option('action:act-24')).not.toBeNull()
    key(field(), { key: 'Escape' })
    await settle()
    await searchFor('filter')
    await choose('action:act-24')
    expect(homeShown()).toBe(true)
    expect(panel().hidden).toBe(false)
    expect(document.getElementById('priorityMenu')?.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(panel().querySelector('input[name="queueOrder"]:checked'))
  })

  it('Priority reaches the panel in a narrow window, where the head rests hidden (W5, W79)', async () => {
    // the harness reads the width at boot only, so it is set before (useDomTest puts 1400 back before each test)
    await garden({ width: 1000 })
    expect(document.body.classList.contains('home-one-line')).toBe(true)
    await onPlans()
    await searchFor('filter')
    await choose('action:act-24')
    expect(homeShown()).toBe(true)
    expect(panel().hidden).toBe(false)
    expect(panel().closest('.queue-head')?.hasAttribute('hidden')).toBe(false)
    expect(document.activeElement).toBe(panel().querySelector('input[name="queueOrder"]:checked'))
  })

  it('With the agent leaves Settings for Home when Settings covers Home', async () => {
    await garden({ withAgent: true })
    click(document.getElementById('gear'))
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    await searchFor('handoffs')
    await choose('action:act-23')
    expect(document.body.classList.contains('settings-open')).toBe(false)
    expect(homeShown()).toBe(true)
    expect(fold()?.open).toBe(true)
    expect(document.activeElement).toBe(fold()?.querySelector(':scope > summary'))
  })

  it('Priority leaves Settings for Home when Settings covers Home', async () => {
    await garden()
    click(document.getElementById('gear'))
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    await searchFor('filter')
    await choose('action:act-24')
    expect(document.body.classList.contains('settings-open')).toBe(false)
    expect(homeShown()).toBe(true)
    expect(panel().hidden).toBe(false)
    expect(document.activeElement).toBe(panel().querySelector('input[name="queueOrder"]:checked'))
  })

  it('offers no Priority in true calm, where the queue head is hidden (W39)', async () => {
    await garden({ asks: false })
    expect(document.querySelector<HTMLElement>('#needsYouList .queue-head')?.hidden).toBe(true)
    await searchFor('priority')
    expect(option('action:act-24')).toBeNull()
  })
})
