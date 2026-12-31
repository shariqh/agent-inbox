// @vitest-environment jsdom
// test/dom/rail-open.test.ts: the rail opens to show names (release 7). Show names at the rail's foot, [ and General's
// switch make one choice, kept in this page's own storage (agent-inbox-rail-open) until it is changed: open at every
// size, on every page and after a reload. A window too narrow for the page beside the open rail draws it closed and
// keeps the choice. Home folds by the width the open rail leaves it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject, insertItem } from '../../src/store.js'
import { attachStylesheet, bootApp, click, freshDb, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  document.head.querySelectorAll('style').forEach((style) => style.remove())
})

const KEY = 'agent-inbox-rail-open'
const root = () => document.documentElement
const button = () => document.getElementById('railNames') as HTMLButtonElement
const label = () => button().querySelector('.rail-name')?.textContent
const marks = () => [...document.querySelectorAll<HTMLButtonElement>('#rail .rail-tab')]
const toggle = () => document.querySelector<HTMLInputElement>('#setup .rail-open-toggle')

function seed(...projects: string[]): Database.Database {
  db = freshDb()
  for (const project of projects) {
    insertItem(db, { project, stream: 'main', agent: 'copilot', kind: 'question', title: `Which path for the ${project}?`, options: [{ label: 'Gravel', recommended: true }, { label: 'Stone' }] })
  }
  return db
}

function press(key: string, target: EventTarget = document.activeElement ?? document.body, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

async function resize(width: number) {
  setViewport(width)
  window.dispatchEvent(new window.Event('resize'))
  await settle()
}

/** A fresh page against the same storage: a reload, View → Reload or a relaunch. */
async function reopen(d: Database.Database) {
  vi.resetModules()
  await bootApp(d)
}

function expectOpen(open: boolean) {
  expect(root().dataset.rail).toBe(open ? 'open' : 'closed')
  expect(button().getAttribute('aria-expanded')).toBe(String(open))
  expect(label()).toBe(open ? 'Hide names' : 'Show names')
}

describe('Show names at the rail\'s foot', () => {
  it('starts closed, names the rail it opens, and reads Show names with [ in its tip', async () => {
    await bootApp(seed('garden'))
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(button().getAttribute('aria-controls')).toBe('sideRail')
    expect(document.getElementById('sideRail')?.classList.contains('sidebar-shell')).toBe(true)
    expect(button().hasAttribute('aria-disabled')).toBe(false)
    expect(button().dataset.tip).toBe('Show names')
    expect(button().dataset.keys).toBe('[')
    // a Tab stop, above Keys
    expect(button().tabIndex).toBe(0)
    expect(button().compareDocumentPosition(document.getElementById('keyboardHelp')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens the rail, saves the choice and reads Hide names; a second press closes it and saves that', async () => {
    await bootApp(seed('garden'))
    button().focus()
    click(button())
    await settle()
    expectOpen(true)
    expect(localStorage.getItem(KEY)).toBe('true')
    expect(document.activeElement).toBe(button())
    click(button())
    await settle()
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBe('false')
    expect(document.activeElement).toBe(button())
  })

  it('stays open after a reload, and closed once Hide names is pressed and the page loads again', async () => {
    localStorage.setItem(KEY, 'true')
    const d = seed('garden')
    await bootApp(d)
    expectOpen(true)
    await reopen(d)
    expectOpen(true)
    click(button())
    await settle()
    await reopen(d)
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBe('false')
  })

  it('stays open on every page', async () => {
    localStorage.setItem(KEY, 'true')
    await bootApp(seed('garden'))
    for (const tab of ['boards', 'agents', 'find', 'dashboard']) {
      click(document.querySelector(`#tabs [data-tab="${tab}"]`))
      await settle()
      expectOpen(true)
    }
    click(document.getElementById('gear'))
    await settle()
    expectOpen(true)
  })
})

describe('[ shows or hides the names', () => {
  it('opens and closes from the page and from a focused mark, where focus stays, Option allowed', async () => {
    await bootApp(seed('garden', 'kitchen'))
    await showInbox()
    document.body.focus()
    const first = press('[', document.body)
    await settle()
    expect(first.defaultPrevented).toBe(true)
    expectOpen(true)
    marks()[0]!.focus()
    press('[')
    await settle()
    expectOpen(false)
    expect(document.activeElement).toBe(marks()[0])
    // a layout that types [ with Option
    press('[', marks()[0], { altKey: true })
    await settle()
    expectOpen(true)
    expect(localStorage.getItem(KEY)).toBe('true')
  })

  it('does nothing while a text box has focus, or with Command or Control', async () => {
    await bootApp(seed('garden'))
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    const typed = press('[', field)
    await settle()
    expect(typed.defaultPrevented).toBe(false)
    expectOpen(false)
    field.remove()
    press('[', document.body, { metaKey: true })
    press('[', document.body, { ctrlKey: true })
    await settle()
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('is listed in the Keys sheet', async () => {
    await bootApp(seed('garden'))
    const rows = [...document.querySelectorAll('#keyboardbox .keyboard-groups dl > div')].map((row) => `${row.querySelector('kbd')?.textContent} ${row.querySelector('dd')?.textContent}`)
    expect(rows).toContain('[ Show or hide names in the rail')
  })
})

describe('a window too narrow for the open rail', () => {
  it('draws the rail closed below 540 px and keeps the choice; the button is unavailable and says why, and [ does nothing', async () => {
    localStorage.setItem(KEY, 'true')
    await bootApp(seed('garden'))
    expectOpen(true)
    await resize(539)
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBe('true')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(button().dataset.tip).toBe('Widen the window to show names')
    expect(button().hasAttribute('data-keys')).toBe(false)
    press('[', document.body)
    click(button())
    await settle()
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBe('true')
    await resize(540)
    expectOpen(true)
    expect(button().hasAttribute('aria-disabled')).toBe(false)
    expect(button().dataset.tip).toBe('Hide names')
    expect(button().dataset.keys).toBe('[')
  })

  it('cannot be opened there either', async () => {
    setViewport(539)
    await bootApp(seed('garden'))
    expectOpen(false)
    press('[', document.body)
    click(button())
    await settle()
    expectOpen(false)
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})

describe('General\'s switch, Show names in the rail', () => {
  it('is the same choice as the button, both ways', async () => {
    await bootApp(seed('garden'))
    click(document.getElementById('gear'))
    await settle()
    const input = toggle()!
    expect(input.closest('.rail-open-settings')?.textContent).toContain('Show names in the rail')
    expect(input.closest('#settings-group-general')).not.toBeNull()
    expect(input.checked).toBe(false)
    input.checked = true
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expectOpen(true)
    expect(localStorage.getItem(KEY)).toBe('true')
    click(button())
    await settle()
    expectOpen(false)
    expect(toggle()!.checked).toBe(false)
    press('[', document.body)
    await settle()
    expect(toggle()!.checked).toBe(true)
  })

  it('stays on while a narrow window draws the rail closed', async () => {
    localStorage.setItem(KEY, 'true')
    setViewport(520)
    await bootApp(seed('garden'))
    click(document.getElementById('gear'))
    await settle()
    expectOpen(false)
    expect(toggle()!.checked).toBe(true)
  })
})

describe('the open rail keeps the rail\'s keys', () => {
  it('moves between marks by the arrows, G O lands on a mark, and F shows the keys with [ on the button', async () => {
    localStorage.setItem(KEY, 'true')
    await bootApp(seed('garden', 'kitchen', 'orchard'))
    await showInbox()
    expectOpen(true)
    marks()[0]!.focus()
    press('ArrowDown')
    await settle()
    expect(document.activeElement).toBe(marks()[1])
    document.body.focus()
    press('g', document.body)
    press('o', document.body)
    await settle()
    expect(document.activeElement?.matches('#rail .rail-tab')).toBe(true)
    press('f', document.body)
    await settle()
    expect(root().classList.contains('keys-shown')).toBe(true)
    expect(button().getAttribute('data-shortcut')).toBe('[')
    press('Escape', document.body)
    await settle()
    expect(root().classList.contains('keys-shown')).toBe(false)
    expectOpen(true)
  })
})

describe('Home folds by the width the open rail leaves it', () => {
  const folded = () => document.body.classList.contains('home-one-line')

  it('folds at 1280 with the rail open (1124 px of page) and not at 1337 (1181 px); closed, 1280 stays wide', async () => {
    attachStylesheet()
    localStorage.setItem(KEY, 'true')
    setViewport(1280)
    await bootApp(seed('garden'))
    await showInbox()
    expect(folded()).toBe(true)
    await resize(1336)
    expect(folded()).toBe(true)
    await resize(1337)
    expect(folded()).toBe(false)
    await resize(1280)
    expect(folded()).toBe(true)
    click(button())
    await settle()
    expect(folded()).toBe(false)
  })

  it('takes the open rail and the side sheet off together', async () => {
    attachStylesheet()
    localStorage.setItem(KEY, 'true')
    setViewport(1700)
    await bootApp(seed('garden'))
    await showInbox()
    expect(folded()).toBe(false)
    // jsdom lays nothing out: main's padding is what the stylesheet gives it while the side sheet is open
    const real = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo)
      const open = el.matches('main') && document.getElementById('guideSheet')?.hidden === false
      return open ? ({ ...style, paddingLeft: '24px', paddingRight: '444px' } as CSSStyleDeclaration) : style
    })
    // 1700 less 156 for the rail and 420 for the sheet leaves 1124
    document.getElementById('guideSheet')!.hidden = false
    await settle()
    expect(folded()).toBe(true)
    // closed, the sheet alone leaves 1280
    click(button())
    await settle()
    expect(folded()).toBe(false)
    document.getElementById('guideSheet')!.hidden = true
    await settle()
    expect(folded()).toBe(false)
  })
})

describe('a hidden item stays hidden in the open rail', () => {
  it('draws no Agent cards tab while the cards are not shown, and hides any listed item given hidden', async () => {
    attachStylesheet()
    localStorage.setItem(KEY, 'true')
    const d = seed('garden', 'cellar')
    closeProject(d, 'cellar')
    await bootApp(d)
    expectOpen(true)
    const cards = document.querySelector<HTMLElement>('#tabs .tab[data-tab="cards"]')!
    expect(cards.hidden).toBe(true)
    expect(getComputedStyle(cards).display).toBe('none')
    // every item the open rail draws as a row: hidden wins over its display: flex
    for (const el of [marks()[0], document.querySelector<HTMLElement>('.closed-projects-trigger'), document.getElementById('keyboardHelp'), document.querySelector<HTMLElement>('.gear'), button()]) {
      expect(el, 'an item the open rail lists').toBeTruthy()
      expect(getComputedStyle(el!).display).toBe('flex')
      el!.hidden = true
      expect(getComputedStyle(el!).display).toBe('none')
    }
  })
})

/** A length in px. jsdom returns var() unresolved, so the sheet's own root values stand in; a calc() here only adds and
 * takes away px. */
function px(value: string): number {
  const css = document.head.querySelector('style')!.textContent!
  const resolved = value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => css.match(new RegExp(`${name}:\\s*([^;]+);`))![1]!.trim())
  const terms = resolved.replace(/^calc\((.*)\)$/, '$1').match(/[+-]?\s*[\d.]+px/g)
  expect(terms, `a length in px: ${value}`).toBeTruthy()
  return terms!.reduce((sum, term) => sum + Number(term.replace(/\s|px/g, '')), 0)
}

/** Where a row's name starts inside its button: its padding, then its icon or its mark's disc, then the gap. */
function nameStart(el: HTMLElement, paddingLeft = getComputedStyle(el).paddingLeft): number {
  const s = getComputedStyle(el)
  expect(s.display).toBe('flex')
  return px(paddingLeft) + px(getComputedStyle(el.firstElementChild!).width) + px(s.gap)
}

describe('the open rail lines its names up', () => {
  it('starts a project\'s name where a place\'s name starts: the .rail-tab rule\'s gap and padding apply', async () => {
    attachStylesheet()
    localStorage.setItem(KEY, 'true')
    await bootApp(seed('garden'))
    expectOpen(true)
    const place = document.querySelector<HTMLElement>('#tabs .tab[data-tab="dashboard"]')!
    const mark = marks()[0]!
    expect(mark.firstElementChild!.classList.contains('project-disc')).toBe(true)
    // jsdom drops a padding shorthand that holds var(), so a place's padding is read from the open rule's text
    const sheet = document.head.querySelector('style')!.textContent!
    const placePadding = sheet.match(/html:is\(\[data-rail="open"\], \[data-rail="peek"\]\) :is\(\.tab,[^{]*\{[^}]*display: flex;[^}]*padding: 0 (var\(--[\w-]+\));/)![1]!
    // 10 + 20 + 12 for a place, and 7 + 26 + 9 for a project
    expect(nameStart(place, placePadding)).toBe(42)
    expect(nameStart(mark)).toBe(42)
    // Keys, its own rule an id's, still draws as a row as wide as the rail
    const keys = document.getElementById('keyboardHelp')!
    expect(getComputedStyle(keys).display).toBe('flex')
    expect(getComputedStyle(keys).width).toBe('auto')
  })
})
