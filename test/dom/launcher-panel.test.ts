// @vitest-environment jsdom
// test/dom/launcher-panel.test.ts: the launcher's dialog on its own (release 4, task A4): built on open and
// appended last to body, opened modal, focus back where it was on close, the 120 ms debounce with its inert
// stale list, the arrows over tiles and options, Enter and ⌘Enter, the pointer, the IME guard, Escape closing
// only the launcher, and the leave question in the foot. The page's wiring is task B1's.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KIND_ORDER } from '../../public/launcher.js'
import { createLauncherPanel } from '../../public/launcher-panel.js'
import type { LauncherModel, LauncherPanel } from '../../public/launcher-panel.js'
import type { Entry, Group, Tile } from '../../public/launcher.js'

const entry = (id: string, over: Partial<Entry> = {}): Entry => ({
  id, kind: 'Ask', title: id, sub: 'Ask · garden', keywords: [], project: 'garden', weak: false, keys: '', guest: true,
  action: { type: 'ask', id }, ...over,
})
const tile = (id: Tile['id'], title: string): Tile => ({ id, title, sub: 'sub', keys: '', action: { type: 'go', id: 'dashboard' } })
const TILES = [tile('answer', 'Answer the next ask'), tile('agents', 'See what agents do'), tile('plan', 'Open a plan'), tile('find', 'Find something old')]
  .map((t) => ({ tile: t, picture: '' }))

// the page's markup, for the rail tabs' icons
const rail = new DOMParser().parseFromString(readFileSync(resolve(import.meta.dirname, '..', '..', 'public', 'index.html'), 'utf8'), 'text/html')
const tab = (name: string): string => rail.querySelector(`.tab[data-tab="${name}"] .tab-icon`)!.innerHTML

const empty = (recent: Entry[] = []): LauncherModel => ({ groups: [], findCount: 0, busy: false, status: '', tiles: TILES, recent })
const listed = (items: Entry[], over: Partial<LauncherModel> = {}): LauncherModel => ({
  groups: [{ kind: 'Ask', label: 'Ask', items }], findCount: 0, busy: false, status: `${items.length} results`, tiles: [], recent: [], ...over,
})
// for any text, three asks named after the query, the first with a second action
const threeFor = (q: string): LauncherModel => listed([
  entry(`${q}:1`, { alt: { type: 'reopen', name: q } }), entry(`${q}:2`), entry(`${q}:3`),
])

type ModelFn = (query: string, group: 'archived' | null | undefined) => LauncherModel
let listener: ((e: KeyboardEvent) => void) | null = null
let savedShowModal: PropertyDescriptor | undefined

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div class="floating-search"><button id="search" type="button">Go to or do anything</button></div>'
  savedShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
})

afterEach(() => {
  if (listener) document.removeEventListener('keydown', listener, true)
  listener = null
  if (savedShowModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', savedShowModal)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function make(start: ModelFn = (q) => (q.trim() ? threeFor(q.trim()) : empty())) {
  const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', '') })
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: showModal, configurable: true, writable: true })
  const state = { model: start }
  const model = vi.fn((q: string, g: 'archived' | null | undefined) => state.model(q, g))
  const choose = vi.fn()
  const requestHistory = vi.fn()
  const panel: LauncherPanel = createLauncherPanel({ documentRef: document, model, choose, requestHistory })
  // the capture listener B1 registers on the page
  listener = (e: KeyboardEvent) => {
    const d = document.getElementById('launcher')
    if (d?.contains(e.target as Node)) {
      panel.onKey(e)
      e.stopImmediatePropagation()
    }
  }
  document.addEventListener('keydown', listener, true)
  return { panel, model, choose, requestHistory, showModal, state }
}

const dialog = () => document.getElementById('launcher') as HTMLDialogElement | null
const field = () => document.getElementById('launcherInput') as HTMLInputElement
const list = () => document.getElementById('searchResults') as HTMLElement
const options = () => [...list().querySelectorAll<HTMLElement>('[role="option"]')]
const chosen = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true')
const tiles = () => [...list().querySelectorAll<HTMLElement>('.launcher-tile')]
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}
const type = (text: string) => {
  field().value = text
  field().dispatchEvent(new Event('input', { bubbles: true }))
}
const pointer = (target: Element, name: string, x = 0, y = 0) => {
  const event = new PointerEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y })
  target.dispatchEvent(event)
  return event
}
const press = (target: Element, x = 0, y = 0) => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })
  target.dispatchEvent(event)
  return event
}

describe('the launcher panel', () => {
  it('opens last in body, modal, focused, empty', () => {
    const { panel, showModal, requestHistory } = make()
    document.body.append(document.createElement('main'))
    panel.open()
    expect(document.body.lastElementChild!.id).toBe('launcher')
    expect(dialog()!.getAttribute('aria-modal')).toBe('true')
    expect(dialog()!.getAttribute('aria-label')).toBe('Go to or do anything')
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(document.activeElement!.id).toBe('launcherInput')
    expect(tiles()).toHaveLength(4)
    expect(tiles()[0]!.getAttribute('aria-selected')).toBe('true')
    expect(tiles().map((t) => t.dataset.tile)).toEqual(['answer', 'agents', 'plan', 'find'])
    expect(requestHistory).toHaveBeenCalledTimes(1)
    expect(field().placeholder).toBe('Type a project, an ask, a setting, an action…')
    expect(field().getAttribute('role')).toBe('combobox')
    expect(field().getAttribute('aria-controls')).toBe('searchResults')
    expect(document.getElementById('launcherFoot')!.textContent).toBe('↑↓ choose↵ open or doesc close')
    expect(panel.isOpen()).toBe(true)
    panel.open()
    expect(document.querySelectorAll('#launcher')).toHaveLength(1)
    expect(showModal).toHaveBeenCalledTimes(1)
  })

  it('opens with the open attribute where showModal is missing', () => {
    const { panel } = make()
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    panel.open()
    expect(dialog()!.hasAttribute('open')).toBe(true)
  })

  it('focus goes back where it was, or to #search', () => {
    const { panel } = make()
    const button = document.createElement('button')
    button.textContent = 'garden'
    document.body.prepend(button)
    button.focus()
    panel.open()
    panel.close()
    expect(document.activeElement).toBe(button)
    expect(dialog()).toBeNull()
    expect(panel.isOpen()).toBe(false)

    panel.open()
    button.remove()
    panel.close()
    expect(document.activeElement!.id).toBe('search')

    const section = document.createElement('section')
    const inner = document.createElement('button')
    section.append(inner)
    document.body.prepend(section)
    inner.focus()
    panel.open()
    section.setAttribute('inert', '')
    panel.close()
    expect(document.activeElement!.id).toBe('search')

    inner.focus()
    section.removeAttribute('inert')
    panel.open()
    panel.close({ restoreFocus: false })
    expect(document.activeElement).not.toBe(inner)
  })

  it('a way back that cannot take focus falls back to #search', () => {
    const { panel } = make()
    const section = document.createElement('section')
    const inner = document.createElement('button')
    section.append(inner)
    document.body.prepend(section)
    inner.focus()
    panel.open()
    // a browser refuses focus to an element that is not drawn (a [hidden] section, display none); jsdom draws nothing
    section.hidden = true
    inner.focus = () => {}
    panel.close()
    expect(document.activeElement!.id).toBe('search')
  })

  it('a backdrop press closes it; a press inside does not', () => {
    const { panel } = make()
    const open = () => {
      panel.open()
      dialog()!.getBoundingClientRect = () => ({ left: 100, top: 100, right: 780, bottom: 500, width: 680, height: 400, x: 100, y: 100, toJSON: () => ({}) })
    }
    open()
    pointer(dialog()!, 'pointerdown', 200, 200)
    press(dialog()!, 200, 200)
    expect(dialog()).not.toBeNull()
    pointer(field(), 'pointerdown', 200, 130)
    press(dialog()!, 10, 10)
    expect(dialog()).not.toBeNull()
    pointer(field(), 'pointerdown', 200, 130)
    press(field(), 200, 130)
    expect(dialog()).not.toBeNull()
    pointer(dialog()!, 'pointerdown', 10, 10)
    press(dialog()!, 10, 10)
    expect(dialog()).toBeNull()
    expect(panel.isOpen()).toBe(false)
  })

  it('a press on no control keeps focus in the field', async () => {
    const { panel } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    const prevented = (target: Element) => pointer(target, 'pointerdown').defaultPrevented
    expect(prevented(list().querySelector('.search-result-group-label')!)).toBe(true)
    expect(prevented(document.querySelector('#launcherFoot span')!)).toBe(true)
    expect(prevented(document.querySelector('.launcher-field svg')!)).toBe(true)
    expect(prevented(document.querySelector('.launcher-field kbd')!)).toBe(true)
    expect(prevented(document.getElementById('searchStatus')!)).toBe(true)
    expect(prevented(dialog()!)).toBe(true)
    expect(prevented(field())).toBe(false)
    const asked = panel.askLeave({ words: 'Leave New session? What you typed is kept for next time.' })
    expect(prevented(document.querySelector('button[data-leave="go"]')!)).toBe(false)
    expect(prevented(document.getElementById('launcherLeaveText')!)).toBe(true)
    panel.close()
    await expect(asked).resolves.toBe('stay')
  })

  it('the dialog\'s cancel closes the panel', () => {
    const { panel } = make()
    panel.open()
    const cancel = new Event('cancel', { cancelable: true })
    dialog()!.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(dialog()).toBeNull()
  })

  it('closing for a landing removes the dialog without close(), whose focus return would come first', () => {
    const { panel } = make()
    const close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open') })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { value: close, configurable: true, writable: true })
    try {
      panel.open()
      panel.close({ restoreFocus: false })
      expect(close).not.toHaveBeenCalled()
      expect(dialog()).toBeNull()
      panel.open()
      panel.close()
      expect(close).toHaveBeenCalledTimes(1)
      expect(dialog()).toBeNull()
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    }
  })

  it('a dialog closed by the browser closes the panel', () => {
    const { panel } = make()
    const button = document.createElement('button')
    document.body.prepend(button)
    button.focus()
    panel.open()
    dialog()!.removeAttribute('open')
    dialog()!.dispatchEvent(new Event('close'))
    expect(dialog()).toBeNull()
    expect(panel.isOpen()).toBe(false)
    expect(document.activeElement).toBe(button)
  })

  it('typing asks for history at once', () => {
    const { panel, requestHistory } = make()
    panel.open()
    type('g')
    expect(requestHistory).toHaveBeenCalledTimes(2)
    expect(panel.query()).toBe('g')
  })

  it('typing waits 120 ms and marks the old list', () => {
    const { panel, model } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(100)
    expect(list().getAttribute('aria-busy')).toBe('true')
    expect(list().dataset.updating).toBe('true')
    expect(list().hasAttribute('inert')).toBe(true)
    expect(model).toHaveBeenCalledTimes(1)
    expect(model).toHaveBeenLastCalledWith('', undefined)
    vi.advanceTimersByTime(20)
    expect(model).toHaveBeenLastCalledWith('ga', undefined)
    expect(list().hasAttribute('aria-busy')).toBe(false)
    expect(list().dataset.updating).toBeUndefined()
    expect(list().hasAttribute('inert')).toBe(false)
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0]!.id)
    expect(options()[0]!.dataset.entry).toBe('ga:1')
  })

  it('the group asked for is painted, then forgotten after the first input', () => {
    const { panel, model } = make((q, g) => (g === 'archived' ? listed([entry('archived:orchard', { kind: 'Archived project' })]) : q ? threeFor(q) : empty()))
    panel.open({ group: 'archived' })
    expect(model).toHaveBeenLastCalledWith('', 'archived')
    expect(options()[0]!.dataset.entry).toBe('archived:orchard')
    expect(chosen()).toBe(0)
    type('o')
    vi.advanceTimersByTime(120)
    expect(model).toHaveBeenLastCalledWith('o', undefined)
  })

  it('a stale list runs nothing: Enter before the paint does nothing', () => {
    const { panel, choose, state } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    expect(chosen()).toBe(0)
    type('gar')
    expect(key(field(), 'Enter').defaultPrevented).toBe(true)
    expect(key(field(), 'Enter', { metaKey: true }).defaultPrevented).toBe(true)
    expect(key(field(), 'ArrowDown').defaultPrevented).toBe(true)
    pointer(options()[1]!, 'pointermove')
    press(options()[1]!)
    expect(choose).not.toHaveBeenCalled()
    expect(chosen()).toBe(0)
    vi.advanceTimersByTime(120)
    key(field(), 'Enter')
    expect(choose).toHaveBeenCalledTimes(1)
    expect(choose.mock.calls[0]![0].id).toBe('gar:1')
    expect(choose.mock.calls[0]![1]).toBe('enter')

    choose.mockClear()
    let busy = true
    state.model = (q) => (q ? { ...threeFor(q), busy, status: busy ? 'Reading older history…' : '3 results' } : empty())
    type('garden')
    vi.advanceTimersByTime(120)
    key(field(), 'Enter')
    key(field(), 'Enter', { metaKey: true })
    expect(choose).not.toHaveBeenCalled()
    busy = false
    panel.refresh()
    key(field(), 'Enter')
    expect(choose).toHaveBeenCalledTimes(1)
    expect(choose.mock.calls[0]![0].id).toBe('garden:1')
  })

  it('a busy model keeps the list stale', () => {
    const { panel, state } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    const before = options()[0]
    state.model = (q) => (q ? { ...threeFor(q), busy: true, status: 'Reading older history…' } : empty())
    type('gar')
    vi.advanceTimersByTime(120)
    expect(list().hasAttribute('inert')).toBe(true)
    expect(list().getAttribute('aria-busy')).toBe('true')
    expect(document.getElementById('searchStatus')!.textContent).toBe('Reading older history…')
    expect(options()[0]).toBe(before)
    expect(options()[0]!.dataset.entry).toBe('ga:1')
    state.model = (q) => (q ? threeFor(q) : empty())
    panel.refresh()
    expect(list().hasAttribute('inert')).toBe(false)
    expect(list().hasAttribute('aria-busy')).toBe(false)
    expect(options()[0]!.dataset.entry).toBe('gar:1')
    expect(chosen()).toBe(0)
    expect(document.getElementById('searchStatus')!.textContent).toBe('3 results')
  })

  it('a refresh during the debounce waits for it', () => {
    const { panel, model } = make()
    panel.open()
    type('ga')
    panel.refresh()
    expect(model).toHaveBeenCalledTimes(1)
    expect(list().hasAttribute('inert')).toBe(true)
  })

  it('a refresh that drops the chosen option chooses its neighbour', () => {
    const { panel, state } = make()
    const a = entry('a'); const b = entry('b'); const c = entry('c')
    state.model = (q) => (q ? listed([a, b, c]) : empty())
    panel.open()
    type('x')
    vi.advanceTimersByTime(120)
    key(field(), 'ArrowDown')
    expect(chosen()).toBe(1)
    state.model = (q) => (q ? listed([a, c]) : empty())
    panel.refresh()
    expect(options().map((o) => o.dataset.entry)).toEqual(['a', 'c'])
    expect(chosen()).toBe(1)
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[1]!.id)
    state.model = (q) => (q ? listed([a]) : empty())
    panel.refresh()
    expect(chosen()).toBe(0)
    state.model = (q) => (q ? listed([b, a]) : empty())
    panel.refresh()
    expect(options()[chosen()]!.dataset.entry).toBe('a')
    state.model = (q) => (q ? listed([]) : empty())
    panel.refresh()
    expect(chosen()).toBe(-1)
    expect(field().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('a poll repaint keeps the nodes and the choice', () => {
    const { panel } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    key(field(), 'ArrowDown')
    const node = options()[1]
    panel.refresh()
    expect(options()[1]).toBe(node)
    expect(chosen()).toBe(1)
  })

  it('a record draws its marks, kind, evidence and Later', () => {
    const { panel, state } = make()
    const record = entry('item:b1', {
      kind: 'Plan', title: 'Water the orchard', sub: 'Plan · garden', titleRanges: [0, 5],
      match: { label: 'Step', text: 'mulch the beds', ranges: [0, 5] }, later: true, targetId: 'b1', action: { type: 'item', id: 'b1' },
    })
    const plain = entry('item:b2', { kind: 'Plan', title: 'Water the pear', sub: 'Plan · garden', titleRanges: [0, 5], targetId: 'b2', action: { type: 'item', id: 'b2' } })
    const garden = entry('project:garden', { kind: 'Project', title: 'garden', sub: 'Project', disc: { slot: '3', letter: 'G' }, action: { type: 'project', name: 'garden' } })
    state.model = (q) => (q === 'water' ? { ...listed([]), groups: [{ kind: 'Plan', label: 'Plan', items: [record, plain] }] } as LauncherModel
      : q === 'gar' ? { ...listed([]), groups: [{ kind: 'Project', label: 'Project', items: [garden] }] } as LauncherModel : empty())
    panel.open()
    type('water')
    vi.advanceTimersByTime(120)
    const [first, second] = options()
    expect(first!.dataset.searchTarget).toBe('b1')
    expect(first!.dataset.entry).toBe('item:b1')
    expect(first!.querySelector('.search-result-main mark')!.textContent).toBe('Water')
    expect(first!.querySelector('.search-result-main')!.textContent).toBe('Water the orchard')
    expect(first!.querySelector('.search-result-kind')!.textContent).toBe('Plan')
    expect(first!.querySelector('.search-result-context')!.textContent).toBe('Plan · garden')
    expect(first!.querySelector('.search-result-match-source')!.textContent).toBe('Step')
    expect(first!.querySelector('.search-result-match mark')!.textContent).toBe('mulch')
    expect(first!.querySelector('.search-result-match')!.textContent).toBe('Step · mulch the beds')
    expect(first!.querySelector('.search-result-later')!.textContent).toBe('Later')
    expect(first!.querySelector('.search-result-icon svg')).not.toBeNull()
    expect(second!.querySelector('.search-result-later')).toBeNull()
    expect(second!.querySelector('.search-result-match')).toBeNull()
    const group = list().querySelector<HTMLElement>('.search-result-group')!
    expect(group.dataset.launcherKind).toBe('Plan')
    expect(group.getAttribute('role')).toBe('group')
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent).toBe('Plan')
    type('gar')
    vi.advanceTimersByTime(120)
    const project = options()[0]!
    expect(project.querySelector('.search-result-main')!.innerHTML).toBe('<mark>gar</mark>den')
    const disc = project.querySelector<HTMLElement>('.search-result-icon .project-disc')!
    expect(disc.dataset.slot).toBe('3')
    expect(disc.textContent).toBe('G')
    expect(disc.getAttribute('aria-hidden')).toBe('true')
    expect(project.hasAttribute('data-search-target')).toBe(false)
  })

  it('draws one hidden line icon on each tile, the icon of the place it opens', () => {
    // the rail's tabs draw a place's icon; a tile draws the same path, so one place has one icon (C53)
    const { panel } = make(() => empty([entry('session:s1', { kind: 'Session' })]))
    panel.open()
    for (const t of tiles()) {
      const icons = t.querySelectorAll('svg')
      expect(icons, t.dataset.tile).toHaveLength(1)
      expect(icons[0]!.classList.contains('launcher-tile-icon'), t.dataset.tile).toBe(true)
      expect(icons[0]!.getAttribute('aria-hidden'), t.dataset.tile).toBe('true')
    }
    const icon = (id: string) => tiles().find((t) => t.dataset.tile === id)!.querySelector('svg')!.innerHTML
    expect(icon('answer')).toBe(tab('dashboard'))
    expect(icon('plan')).toBe(tab('boards'))
    expect(icon('find')).toBe(tab('find'))
    // the rail has no Agents tab: the tile takes the pulse a Session row draws
    expect(icon('agents')).toBe(options()[4]!.querySelector('.search-result-icon svg')!.innerHTML)
    expect(new Set(tiles().map((t) => t.querySelector('svg')!.innerHTML)).size).toBe(4)
  })

  it('draws a Guide row an open book of its own, and a Plan row the Plans tab', () => {
    const { panel } = make(() => empty([entry('item:b1', { kind: 'Plan' }), entry('guide:keys', { kind: 'Guide' })]))
    panel.open()
    const [plan, guide] = options().slice(4).map((o) => o.querySelector('.search-result-icon svg')!.innerHTML)
    expect(plan).toBe(tab('boards'))
    expect(guide).not.toBe(plan)
    // two pages bowed from one spine: two closed paths that meet at the middle line
    expect(guide).toMatch(/^<path d="M[^"]*z ?M[^"]*z"><\/path>$/)
  })

  // every kind a row of the page's can carry: the launcher's order, and each kind an entry is built with in the files
  // that build them, so a kind added later without an icon fails here
  const pageKinds = (): string[] => {
    const kinds = new Set<string>(KIND_ORDER)
    for (const file of ['app.js', 'palette.js', 'launcher.js']) {
      const text = readFileSync(resolve(import.meta.dirname, '..', '..', 'public', file), 'utf8')
      for (const [, kind] of text.matchAll(/\bkind: '([A-Z][^']*)'/g)) kinds.add(kind!)
    }
    return [...kinds]
  }
  // these rows draw their project's disc in the icon's place (empty for an unknown project), never a line icon
  const DISC_KINDS = new Set(['Project', 'Archived project', 'Ask'])
  // an svg's shapes, without the page markup's line breaks
  const shapes = (svg: Element): string => [...svg.children].map((child) => child.outerHTML).join('')
  // each kind's row icon, as drawn, by kind; and the tiles' icons, drawn first on the empty launcher
  const rowIcons = (kinds: string[]): { drawn: Map<string, SVGElement[]>, tileIcons: string[] } => {
    const items = kinds.map((kind, i) => entry(`row:${i}`, { kind, sub: kind, project: null }))
    const { panel, state } = make()
    state.model = (q) => (q ? listed(items) : empty())
    panel.open()
    const tileIcons = tiles().map((t) => shapes(t.querySelector('svg')!))
    type('row')
    vi.advanceTimersByTime(120)
    const drawn = new Map<string, SVGElement[]>()
    for (const option of options()) {
      const index = Number(option.dataset.entry!.slice('row:'.length))
      drawn.set(kinds[index]!, [...option.querySelectorAll<SVGElement>('.search-result-icon svg')])
    }
    return { drawn, tileIcons }
  }

  it('draws a line icon on a row of every kind the page lists that has no project disc', () => {
    const kinds = pageKinds()
    for (const kind of ['Setting', 'Settings group', 'Action', 'Mac']) expect(kinds).toContain(kind)
    const lined = kinds.filter((kind) => !DISC_KINDS.has(kind))
    const { drawn } = rowIcons(lined)
    expect([...drawn.keys()].sort()).toEqual([...lined].sort())
    for (const kind of lined) {
      expect(drawn.get(kind), kind).toHaveLength(1)
      expect(drawn.get(kind)![0]!.children.length, kind).toBeGreaterThan(0)
      expect(drawn.get(kind)![0]!.getAttribute('aria-hidden'), kind).toBe('true')
    }
  })

  it('draws a Setting and a Settings group the Settings control’s icon, and an Action and a Mac shapes of their own (C57)', () => {
    const kinds = pageKinds().filter((kind) => !DISC_KINDS.has(kind))
    const { drawn, tileIcons } = rowIcons(kinds)
    const icon = (kind: string) => shapes(drawn.get(kind)![0]!)
    // the page's Settings control (the rail foot's #gear) is the place both Settings kinds open
    const gear = shapes(rail.querySelector('#gear svg')!)
    expect(icon('Setting')).toBe(gear)
    expect(icon('Settings group')).toBe(gear)
    // the mockup's bolt for an action: one closed outline
    expect(icon('Action')).toMatch(/^<path d="M[^"]*z"><\/path>$/)
    // the mockup's Mac: a screen and its stand, one closed outline and two strokes
    expect(icon('Mac')).toMatch(/^<path d="M[^"]*z(M[^M"]*){2}"><\/path>$/)
    // neither shares a shape with another kind, a tile or a rail tab
    expect(tileIcons).toHaveLength(4)
    const tabIcons = ['dashboard', 'boards', 'find', 'cards'].map((name) => shapes(rail.querySelector(`.tab[data-tab="${name}"] .tab-icon`)!))
    for (const kind of ['Action', 'Mac']) {
      const others = [...kinds.filter((k) => k !== kind).map(icon), ...tileIcons, ...tabIcons, gear]
      expect(others, kind).not.toContain(icon(kind))
    }
  })

  it('a title is text, never markup', () => {
    const { panel, state } = make()
    state.model = (q) => (q ? listed([entry('x', { title: '<img src=x>', sub: 'Ask · <b>pear</b>', disc: null })]) : empty())
    panel.open()
    type('img')
    vi.advanceTimersByTime(120)
    expect(list().querySelector('img')).toBeNull()
    expect(list().querySelector('b')).toBeNull()
    expect(options()[0]!.querySelector('.search-result-main')!.textContent).toBe('<img src=x>')
    const disc = options()[0]!.querySelector<HTMLElement>('.project-disc')!
    expect(disc.hasAttribute('data-slot')).toBe(false)
    expect(disc.textContent).toBe('')
  })

  it('arrows step through tiles then recent; left and right stay among the tiles', () => {
    const { panel } = make(() => empty([entry('project:garden', { kind: 'Project' }), entry('item:b1', { kind: 'Plan' })]))
    panel.open()
    const recent = list().querySelector<HTMLElement>('.search-result-group[data-launcher-kind="Recent"]')!
    expect(document.getElementById(recent.getAttribute('aria-labelledby')!)!.textContent).toBe('Recent')
    expect(recent.querySelectorAll('[role="option"]')).toHaveLength(2)
    for (let i = 0; i < 4; i++) key(field(), 'ArrowRight')
    expect(chosen()).toBe(3)
    for (let i = 0; i < 4; i++) key(field(), 'ArrowLeft')
    expect(chosen()).toBe(0)
    for (let i = 0; i < 4; i++) key(field(), 'ArrowDown')
    expect(chosen()).toBe(4)
    expect(options()[4]!.dataset.entry).toBe('project:garden')
    const right = key(field(), 'ArrowRight')
    expect(chosen()).toBe(4)
    expect(right.defaultPrevented).toBe(false)
    key(field(), 'ArrowDown')
    key(field(), 'ArrowDown')
    expect(chosen()).toBe(0)
    key(field(), 'ArrowUp')
    expect(chosen()).toBe(5)
  })

  it('arrows wrap through options', () => {
    const { panel } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    key(field(), 'ArrowUp')
    expect(chosen()).toBe(2)
    key(field(), 'ArrowDown')
    expect(chosen()).toBe(0)
    expect(key(field(), 'ArrowRight').defaultPrevented).toBe(false)
    expect(chosen()).toBe(0)
  })

  it('Enter runs the chosen option', () => {
    const { panel, choose } = make()
    panel.open()
    key(field(), 'Enter')
    expect(choose).toHaveBeenLastCalledWith(TILES[0]!.tile, 'enter')
    type('ga')
    vi.advanceTimersByTime(120)
    key(field(), 'ArrowDown')
    const event = key(field(), 'Enter')
    expect(event.defaultPrevented).toBe(true)
    expect(choose).toHaveBeenCalledTimes(2)
    expect(choose.mock.calls[1]![0].id).toBe('ga:2')
    expect(choose.mock.calls[1]![1]).toBe('enter')
  })

  it('⌘Enter runs an entry\'s alt and nothing else', () => {
    const { panel, choose } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    key(field(), 'Enter', { metaKey: true })
    expect(choose).toHaveBeenCalledTimes(1)
    expect(choose.mock.calls[0]![0].id).toBe('ga:1')
    expect(choose.mock.calls[0]![1]).toBe('alt')
    expect(options()[0]!.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter')
    expect(options()[1]!.hasAttribute('aria-keyshortcuts')).toBe(false)
    key(field(), 'ArrowDown')
    expect(key(field(), 'Enter', { metaKey: true }).defaultPrevented).toBe(true)
    expect(choose).toHaveBeenCalledTimes(1)
  })

  it('the pointer chooses on move and runs on click', () => {
    const { panel, choose } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    pointer(options()[1]!, 'pointermove')
    expect(options()[1]!.getAttribute('aria-selected')).toBe('true')
    expect(chosen()).toBe(1)
    expect(pointer(options()[1]!, 'pointerdown').defaultPrevented).toBe(true)
    press(options()[1]!.querySelector('.search-result-main')!)
    expect(choose).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'ga:2' }), 'enter')
    const reopen = options()[0]!.querySelector<HTMLButtonElement>('button.search-result-reopen')!
    expect(reopen.textContent).toBe('Reopen')
    expect(reopen.getAttribute('aria-hidden')).toBe('true')
    expect(reopen.tabIndex).toBe(-1)
    expect(options()[1]!.querySelector('.search-result-reopen')).toBeNull()
    press(reopen)
    expect(choose).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'ga:1' }), 'alt')
    type('')
    vi.advanceTimersByTime(120)
    expect(pointer(tiles()[2]!, 'pointerdown').defaultPrevented).toBe(true)
    pointer(tiles()[2]!, 'pointermove')
    expect(chosen()).toBe(2)
    press(tiles()[2]!)
    expect(choose).toHaveBeenLastCalledWith(TILES[2]!.tile, 'enter')
  })

  it('keys during composition do nothing', () => {
    const { panel, choose } = make()
    panel.open()
    type('ga')
    vi.advanceTimersByTime(120)
    for (const k of ['Enter', 'ArrowDown', 'Escape']) {
      expect(key(field(), k, { isComposing: true }).defaultPrevented).toBe(false)
      expect(key(field(), k, { keyCode: 229 } as KeyboardEventInit).defaultPrevented).toBe(false)
    }
    expect(choose).not.toHaveBeenCalled()
    expect(chosen()).toBe(0)
    expect(dialog()).not.toBeNull()
  })

  it('Tab does nothing without the question', () => {
    const { panel } = make()
    panel.open()
    expect(key(field(), 'Tab').defaultPrevented).toBe(true)
    expect(key(field(), 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(field())
  })

  it('Escape closes the panel only', () => {
    const { panel } = make()
    const stand = document.createElement('dialog')
    stand.setAttribute('open', '')
    const text = document.createElement('textarea')
    stand.append(text)
    document.body.append(stand)
    text.focus()
    let reached = false
    document.addEventListener('keydown', () => { reached = true }, { once: true })
    panel.open()
    const event = key(field(), 'Escape')
    expect(dialog()).toBeNull()
    expect(stand.hasAttribute('open')).toBe(true)
    expect(document.activeElement).toBe(text)
    expect(event.defaultPrevented).toBe(true)
    expect(reached).toBe(false)
  })

  it('the leave question: stay, leave, starting', async () => {
    const { panel, choose } = make()
    const stand = document.createElement('dialog')
    stand.setAttribute('open', '')
    const text = document.createElement('textarea')
    stand.append(text)
    document.body.append(stand)
    const words = 'Leave New session? What you typed is kept for next time.'
    const stay = () => document.querySelector<HTMLButtonElement>('button[data-leave="stay"]')!
    const go = () => document.querySelector<HTMLButtonElement>('button[data-leave="go"]')

    text.focus()
    panel.open()
    let answer = panel.askLeave({ words })
    expect(document.getElementById('launcherLeaveText')!.textContent).toBe(words)
    expect(document.querySelector('#launcherFoot .launcher-leave')).not.toBeNull()
    expect(document.activeElement).toBe(stay())
    expect(stay().getAttribute('aria-describedby')).toBe('launcherLeaveText')
    expect(stay().textContent).toBe('Stay')
    expect(go()!.textContent).toBe('Leave')
    expect(key(stay(), 'Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(go())
    key(go()!, 'Tab')
    expect(document.activeElement).toBe(field())
    key(field(), 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(go())
    key(go()!, 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(stay())
    press(stay())
    await expect(answer).resolves.toBe('stay')
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(text)

    panel.open()
    answer = panel.askLeave({ words })
    press(go()!)
    await expect(answer).resolves.toBe('go')
    expect(dialog()).not.toBeNull()
    expect(document.querySelector('.launcher-leave')).toBeNull()
    panel.close()

    text.focus()
    panel.open()
    answer = panel.askLeave({ words })
    key(stay(), 'Escape')
    await expect(answer).resolves.toBe('stay')
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(text)

    panel.open()
    answer = panel.askLeave({ words, starting: true })
    expect(document.getElementById('launcherLeaveText')!.textContent).toBe('New session is starting. Stop it in its dialog first.')
    expect(go()).toBeNull()
    expect(document.activeElement).toBe(stay())
    key(stay(), 'Tab')
    expect(document.activeElement).toBe(field())
    key(field(), 'Tab')
    expect(document.activeElement).toBe(stay())
    press(stay())
    await expect(answer).resolves.toBe('stay')

    panel.open()
    answer = panel.askLeave({ words })
    field().focus()
    type('p')
    await expect(answer).resolves.toBe('stay')
    expect(dialog()).not.toBeNull()
    expect(document.querySelector('.launcher-leave')).toBeNull()
    expect(document.getElementById('launcherFoot')!.textContent).toBe('↑↓ choose↵ open or doesc close')
    expect(choose).not.toHaveBeenCalled()
    panel.close()
    await expect(panel.askLeave({ words })).resolves.toBe('stay')
  })

  it('nothing found says so', () => {
    const { panel, state } = make()
    state.model = (q) => (q ? { ...listed([]), groups: [] as Group[], status: 'No results for zzz' } : empty())
    panel.open()
    type('zzz')
    vi.advanceTimersByTime(120)
    expect(list().querySelector('.launcher-empty')!.textContent).toBe('Nothing is called “zzz”. Try part of a name, or a word from a setting.')
    expect(options()).toHaveLength(0)
    expect(document.getElementById('searchStatus')!.textContent).toBe('No results for zzz')
  })

  it('the Find row closes the list', () => {
    const { panel, state, choose } = make()
    let count = 7
    state.model = (q) => (q ? { ...threeFor(q), findCount: count } : empty())
    panel.open()
    type('pick')
    vi.advanceTimersByTime(120)
    const find = list().lastElementChild as HTMLElement
    expect(find.classList.contains('search-result-find')).toBe(true)
    expect(find.getAttribute('role')).toBe('option')
    expect(find.textContent).toBe('All 7 results in Find')
    key(field(), 'ArrowUp')
    expect(options()[chosen()]).toBe(find)
    key(field(), 'Enter')
    expect(choose).toHaveBeenLastCalledWith({ id: 'find', kind: 'Find', action: { type: 'find', query: 'pick' } }, 'enter')
    count = 1
    panel.refresh()
    expect(list().querySelector('.search-result-find')!.textContent).toBe('All 1 result in Find')
    count = 0
    panel.refresh()
    expect(list().querySelector('.search-result-find')).toBeNull()
  })
})
