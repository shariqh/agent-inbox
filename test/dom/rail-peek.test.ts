// @vitest-environment jsdom
// test/dom/rail-peek.test.ts: the closed rail pops out with its names while a mouse or pen rests on it (release 7). It
// opens about 300 ms after the pointer comes onto the rail, drawn over the page, which keeps its room; it goes about
// 300 ms after the pointer leaves, and a pointer back in time keeps it. Escape and a press in it close it. Touch and
// focus never open it, nor does the rail while its names are pinned open or while Settings dims it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertBoard } from '../../src/store.js'
import { attachStylesheet, bootApp, buttonLabelled, click, freshDb, settle, setViewport, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  document.head.querySelectorAll('style').forEach((style) => style.remove())
})

const KEY = 'agent-inbox-rail-open'
const DELAY = 300
const root = () => document.documentElement
const shell = () => document.getElementById('sideRail')!
const button = () => document.getElementById('railNames') as HTMLButtonElement
const home = () => document.querySelector<HTMLElement>('#tabs .tab[data-tab="dashboard"]')!
const marks = () => [...document.querySelectorAll<HTMLButtonElement>('#rail .rail-tab')]
const tip = () => document.getElementById('railTip')!
const rail = () => root().dataset.rail

function seed(...projects: string[]): Database.Database {
  db = freshDb()
  for (const project of projects) {
    insertItem(db, { project, stream: 'main', agent: 'copilot', kind: 'question', title: `Which path for the ${project}?`, options: [{ label: 'Gravel', recommended: true }, { label: 'Stone' }] })
  }
  return db
}

/** A pointer moving over `el` (a mouse unless told), at `y` in the window. */
function move(el: Element, pointerType = 'mouse', y = 200) {
  el.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, pointerType, clientY: y }))
}

/** The pointer going over `el`, as the rail tip reads it. */
function over(el: Element) {
  el.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', clientY: 200 }))
}

function leave(pointerType = 'mouse') {
  shell().dispatchEvent(new window.PointerEvent('pointerleave', { bubbles: false, pointerType }))
}

function press(key: string, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** The rail popped out by a resting mouse. */
async function peek() {
  move(home())
  await wait(DELAY)
  expect(rail()).toBe('peek')
}

describe('a mouse resting on the closed rail', () => {
  it('pops it out after about 300 ms, the choice kept: the button still reads Show names', async () => {
    await bootApp(seed('garden'))
    expect(rail()).toBe('closed')
    move(home())
    await wait(DELAY - 1)
    expect(rail()).toBe('closed')
    // moving on along the rail does not start the wait again
    move(marks()[0]!)
    await wait(1)
    expect(rail()).toBe('peek')
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(button().querySelector('.rail-name')?.textContent).toBe('Show names')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('opens for a pen too, never for touch or focus alone', async () => {
    await bootApp(seed('garden'))
    move(home(), 'touch')
    await wait(1000)
    expect(rail()).toBe('closed')
    home().focus()
    home().dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await wait(1000)
    expect(rail()).toBe('closed')
    move(home(), 'pen')
    await wait(DELAY)
    expect(rail()).toBe('peek')
  })

  it('goes about 300 ms after the pointer leaves, and stays when the pointer comes back in time', async () => {
    await bootApp(seed('garden'))
    await peek()
    leave()
    await wait(DELAY - 100)
    expect(rail()).toBe('peek')
    move(marks()[0]!)
    await wait(1000)
    expect(rail()).toBe('peek')
    leave()
    await wait(DELAY - 1)
    expect(rail()).toBe('peek')
    await wait(1)
    expect(rail()).toBe('closed')
  })

  it('does not open when the pointer leaves before the wait ends', async () => {
    await bootApp(seed('garden'))
    move(home())
    await wait(DELAY - 100)
    leave()
    await wait(1000)
    expect(rail()).toBe('closed')
  })

  it('does not open under a press or a wheel until the pointer leaves and comes back', async () => {
    await bootApp(seed('garden'))
    for (const act of ['pointerdown', 'wheel']) {
      move(marks()[0]!)
      const event = act === 'wheel' ? new window.WheelEvent('wheel', { bubbles: true, deltaY: 100 }) : new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })
      marks()[0]!.dispatchEvent(event)
      move(marks()[0]!)
      await wait(1000)
      expect(rail(), act).toBe('closed')
      leave()
    }
    await peek()
  })

  it('does not open from the logo\'s corner above the places, and the corner counts as leaving', async () => {
    await bootApp(seed('garden'))
    const tabs = document.getElementById('tabs')!
    tabs.getBoundingClientRect = () => ({ top: 56, bottom: 220, left: 0, right: 64, width: 64, height: 164, x: 0, y: 56, toJSON: () => ({}) })
    move(shell(), 'mouse', 2)
    await wait(1000)
    expect(rail()).toBe('closed')
    await peek()
    move(shell(), 'mouse', 2)
    await wait(DELAY)
    expect(rail()).toBe('closed')
  })
})

describe('a click that does not come from the pointer on the rail', () => {
  it('Enter on a focused place (a keyboard click) with the pointer on the page: the next mouse visit pops it out', async () => {
    await bootApp(seed('garden'))
    const plans = document.querySelector<HTMLElement>('#tabs .tab[data-tab="boards"]')!
    plans.focus()
    // what Enter or Space on a focused button sends: a click, with no pointer on the rail
    plans.click()
    await settle()
    expect(plans.getAttribute('aria-selected')).toBe('true')
    await peek()
  })

  it('a touch tap on the rail: the next mouse visit pops it out', async () => {
    await bootApp(seed('garden'))
    const plans = document.querySelector<HTMLElement>('#tabs .tab[data-tab="boards"]')!
    plans.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    plans.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
    plans.click()
    leave('touch')
    await settle()
    await peek()
  })

  it('a click while the mouse rests on the rail still waits for the pointer to leave', async () => {
    await bootApp(seed('garden'))
    move(home())
    click(document.querySelector('#tabs .tab[data-tab="boards"]'))
    await settle()
    move(home())
    await wait(1000)
    expect(rail()).toBe('closed')
    leave()
    await peek()
  })
})

describe('closing the popped-out rail', () => {
  it('closes on Escape, which goes no further, and the rail waits for the pointer to leave before opening again', async () => {
    await bootApp(seed('garden'))
    await peek()
    const event = press('Escape')
    expect(rail()).toBe('closed')
    expect(event.defaultPrevented).toBe(true)
    move(home())
    await wait(1000)
    expect(rail()).toBe('closed')
    leave()
    await peek()
  })

  it('Escape closes only the rail: a plan\'s flow open on the page stays open until the next Escape', async () => {
    const d = seed('garden')
    upsertBoard(d, { project: 'garden', stream: 'main', agent: 'copilot', title: 'Paths', rows: [{ label: 'Lay gravel', status: 'tracked' }] })
    await bootApp(d)
    click(document.querySelector('#tabs .tab[data-tab="boards"]'))
    await settle()
    const card = () => document.querySelector<HTMLDetailsElement>('#boards [data-card-id]')!
    click(card().querySelector(':scope > summary'))
    await settle()
    click(buttonLabelled('Plan flow', card()))
    await settle()
    const flow = document.getElementById('missionbox')!
    expect(flow.hidden).toBe(false)
    await peek()
    press('Escape', document.activeElement ?? document.body)
    await settle()
    expect(rail()).toBe('closed')
    expect(flow.hidden).toBe(false)
    press('Escape', document.activeElement ?? document.body)
    await settle()
    expect(flow.hidden).toBe(true)
  })

  it('a press on a project chooses it and closes the rail, which stays closed under the pointer', async () => {
    await bootApp(seed('garden', 'kitchen'))
    await peek()
    const kitchen = marks().find((m) => m.dataset.project === 'kitchen')!
    click(kitchen)
    await settle()
    expect(rail()).toBe('closed')
    expect(document.querySelector('#rail .rail-tab[aria-selected="true"]')?.getAttribute('data-project')).toBe('kitchen')
    move(kitchen)
    await wait(1000)
    expect(rail()).toBe('closed')
  })

  it('a press on a place goes there and closes the rail', async () => {
    await bootApp(seed('garden'))
    await peek()
    click(document.querySelector('#tabs .tab[data-tab="boards"]'))
    await settle()
    expect(rail()).toBe('closed')
    expect(document.querySelector('#tabs .tab[data-tab="boards"]')?.getAttribute('aria-selected')).toBe('true')
  })
})

describe('the pinned choice', () => {
  it('names pinned open: hover does nothing and the pointer leaving does not close them', async () => {
    localStorage.setItem(KEY, 'true')
    await bootApp(seed('garden'))
    expect(rail()).toBe('open')
    move(home())
    await wait(1000)
    leave()
    await wait(1000)
    expect(rail()).toBe('open')
  })

  it('Show names in the popped-out rail pins it open, and [ still toggles the choice', async () => {
    await bootApp(seed('garden'))
    await peek()
    click(button())
    await settle()
    expect(rail()).toBe('open')
    expect(localStorage.getItem(KEY)).toBe('true')
    expect(button().querySelector('.rail-name')?.textContent).toBe('Hide names')
    leave()
    await wait(1000)
    expect(rail()).toBe('open')
    press('[')
    await settle()
    expect(rail()).toBe('closed')
    expect(localStorage.getItem(KEY)).toBe('false')
  })

  it('[ in the popped-out rail pins it open', async () => {
    await bootApp(seed('garden'))
    await peek()
    press('[')
    await settle()
    expect(rail()).toBe('open')
    expect(localStorage.getItem(KEY)).toBe('true')
  })
})

describe('Settings', () => {
  it('does not pop the rail out while Settings is open, and opening Settings closes it', async () => {
    await bootApp(seed('garden'))
    await peek()
    click(document.getElementById('gear'))
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    expect(rail()).toBe('closed')
    leave()
    move(home())
    await wait(1000)
    expect(rail()).toBe('closed')
  })
})

describe('Settings by its keys', () => {
  it('G S while the rail is out opens Settings and closes the rail', async () => {
    await bootApp(seed('garden'))
    await peek()
    press('g')
    press('s')
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    expect(rail()).toBe('closed')
  })
})

describe('a resize', () => {
  it('keeps the popped-out rail out while the choice keeps the names hidden', async () => {
    await bootApp(seed('garden'))
    await peek()
    setViewport(1000)
    window.dispatchEvent(new Event('resize'))
    await settle()
    expect(rail()).toBe('peek')
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('a narrow window', () => {
  it('pops the rail out under 540 px too, over the page: the page keeps its 64 px edge', async () => {
    attachStylesheet()
    setViewport(539)
    await bootApp(seed('garden'))
    expect(rail()).toBe('closed')
    await peek()
    // the page's edge reads --rail-w from the root, which stays the closed rail's; the rail alone takes 220 px
    expect(getComputedStyle(root()).getPropertyValue('--rail-w').trim()).toBe('64px')
    expect(getComputedStyle(shell()).getPropertyValue('--rail-w').trim()).toBe('220px')
    expect(getComputedStyle(shell()).position).toBe('fixed')
    // it draws the open rail's rows: the names shown, each row a flex row
    expect(getComputedStyle(home()).display).toBe('flex')
    expect(getComputedStyle(home().querySelector('.tab-name')!).position).toBe('static')
    expect(getComputedStyle(marks()[0]!.querySelector('.rail-name')!).position).toBe('static')
  })
})

describe('the rail tip', () => {
  it('goes when the rail pops out, and shows there only for a name cut short', async () => {
    await bootApp(seed('garden'))
    over(home())
    expect(tip().hidden).toBe(false)
    await peek()
    expect(tip().hidden).toBe(true)
    // a place's keys alone are not worth a tip while the names show
    over(document.querySelector('#tabs .tab[data-tab="boards"]')!)
    expect(tip().hidden).toBe(true)
    const name = marks()[0]!.querySelector<HTMLElement>('.rail-name')!
    Object.defineProperty(name, 'scrollWidth', { value: 200, configurable: true })
    Object.defineProperty(name, 'clientWidth', { value: 120, configurable: true })
    over(marks()[0]!)
    expect(tip().hidden).toBe(false)
  })
})
