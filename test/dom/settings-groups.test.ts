// @vitest-environment jsdom
// test/dom/settings-groups.test.ts: Settings as one page (release 3). Every group is drawn at once:
// the index on the left, then per group its head (heading and Guide link), its rows card and its
// fold. The index is one Tab stop, its keys and presses scroll a group to the top, and it follows
// the window's scroll (P8). Tested on a bare host; the booted page is in settings-views.test.ts,
// the groups' own rows and words in settings-group-words.test.ts.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTINGS_GROUPS, groupsForView, renderSettingsGroups, type SettingsGroups } from '../../public/settings-groups.js'
import { click, settle, useDomTest } from './harness.js'

useDomTest()

const IDS = ['general', 'inbox', 'projects', 'drive', 'files', 'macs', 'agents', 'updates']
const SEVEN = ['General', 'Inbox', 'Projects', 'Google Drive', 'Opening files', 'Macs', 'Agents', 'Updates']

let host: HTMLElement
let g: SettingsGroups
const defined: Array<[object, string, PropertyDescriptor | undefined]> = []

/** Defines a value on `target`, put back after the test. */
function define(target: object, name: string, value: unknown) {
  defined.push([target, name, Object.getOwnPropertyDescriptor(target, name)])
  Object.defineProperty(target, name, { value, configurable: true, writable: true })
}

function draw(groups = groupsForView({ local: true, guest: false }), parent: HTMLElement = document.body) {
  host = parent.appendChild(document.createElement('div'))
  g = renderSettingsGroups(host, { groups, documentRef: document })
  return g
}

const entry = (id: string) => host.querySelector<HTMLElement>(`.settings-nav [data-group="${id}"]`)!
const entries = () => [...host.querySelectorAll<HTMLElement>('.settings-nav .settings-tab')]
const currentIds = () => entries().filter((e) => e.getAttribute('aria-current') === 'true').map((e) => e.dataset.group)
const tabIndexes = () => entries().map((e) => e.tabIndex)
const key = (el: Element, name: string, opts: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...opts })
  el.dispatchEvent(event)
  return event
}

beforeEach(() => {
  // jsdom has no scrollIntoView; bootApp's stubs add one, a bare host needs its own
  Element.prototype.scrollIntoView = function scrollIntoView() { /* layout is out of scope */ }
})

afterEach(() => {
  document.body.replaceChildren()
  for (const [target, name, was] of defined.splice(0).reverse()) {
    if (was) Object.defineProperty(target, name, was)
    else Reflect.deleteProperty(target, name)
  }
  document.documentElement.style.scrollPaddingTop = ''
})

describe('the page of groups', () => {
  it('draws every group at once: the index, then per group a head, the card and a hidden fold', () => {
    draw()
    expect(host.querySelector('nav.settings-nav')!.getAttribute('aria-label')).toBe('Settings groups')
    expect(host.querySelector('.settings-nav > p.settings-index-title')!.textContent).toBe('Settings')
    expect([...host.querySelectorAll<HTMLElement>('.settings-tab')].map((e) => [e.dataset.group, e.textContent])).toEqual(IDS.map((id, i) => [id, SEVEN[i]]))
    for (const e of entries()) expect([e.tagName, (e as HTMLButtonElement).type]).toEqual(['BUTTON', 'button'])
    expect(host.querySelectorAll('[role="tablist"], [role="tab"], [role="tabpanel"], [aria-selected], .settings-group[hidden], .guide-button')).toHaveLength(0)
    for (const { id, label, guide } of SETTINGS_GROUPS) {
      const section = g.section(id)!
      expect(section.matches('section.settings-group')).toBe(true)
      expect([section.id, section.dataset.group, section.getAttribute('aria-labelledby')]).toEqual([`settings-section-${id}`, id, `settings-heading-${id}`])
      const [head, card, fold] = [...section.children]
      expect(head!.matches('div.settings-head')).toBe(true)
      const h2 = head!.querySelector<HTMLElement>('h2.settings-heading')!
      expect([h2.id, h2.textContent, h2.tabIndex]).toEqual([`settings-heading-${id}`, label, -1])
      const link = head!.querySelector<HTMLButtonElement>('button.guide-link')!
      expect([link.textContent, link.dataset.guide, link.getAttribute('aria-label')]).toEqual(['Guide', guide, `Guide: ${label}`])
      expect(card).toBe(g.pane(id))
      expect(card!.matches(`div.settings-list#settings-group-${id}`)).toBe(true)
      expect(fold).toBe(g.fold(id))
      expect([fold!.matches('details.settings-fold'), (fold as HTMLDetailsElement).open, (fold as HTMLElement).hidden]).toEqual([true, false, true])
    }
    expect(g.side.matches('.settings-side')).toBe(true)
    expect(g.side.contains(host.querySelector('nav.settings-nav'))).toBe(true)
  })

  it('starts on General as the one Tab stop, and scrolls nothing', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    draw()
    expect(currentIds()).toEqual(['general'])
    expect(tabIndexes()).toEqual([0, -1, -1, -1, -1, -1, -1, -1])
    expect(entries().filter((e) => e.hasAttribute('aria-current')).length).toBe(1)
    expect(scroll).not.toHaveBeenCalled()
    expect(g.current()).toBe('general')
  })

  it('a press marks its group current, scrolls it to the top and focuses its heading', () => {
    draw()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    click(entry('drive'))
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll.mock.contexts[0]).toBe(g.section('drive'))
    expect(scroll).toHaveBeenCalledWith({ block: 'start' })
    expect(currentIds()).toEqual(['drive'])
    expect(entry('drive').tabIndex).toBe(0)
    expect(tabIndexes().filter((i) => i === 0)).toHaveLength(1)
    expect(document.activeElement).toBe(document.getElementById('settings-heading-drive'))
    expect(g.current()).toBe('drive')
  })

  it('Enter and Space do what a press does, and are prevented', () => {
    draw()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    entry('macs').focus()
    expect(key(entry('macs'), 'Enter').defaultPrevented).toBe(true)
    expect([currentIds(), scroll.mock.contexts.at(-1), document.activeElement]).toEqual([['macs'], g.section('macs'), document.getElementById('settings-heading-macs')])
    entry('files').focus()
    expect(key(entry('files'), ' ').defaultPrevented).toBe(true)
    expect([currentIds(), scroll.mock.contexts.at(-1), document.activeElement]).toEqual([['files'], g.section('files'), document.getElementById('settings-heading-files')])
    expect(scroll).toHaveBeenCalledTimes(2)
  })

  it('arrows, J, K, Home and End focus an entry, scroll its group and wrap', () => {
    draw()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    const focus = new Map(IDS.map((id) => [id, vi.spyOn(entry(id), 'focus')]))
    entry('general').focus()
    const walk: Array<[string, string]> = [
      ['ArrowDown', 'inbox'], ['j', 'projects'], ['k', 'inbox'], ['ArrowRight', 'projects'], ['ArrowLeft', 'inbox'],
      ['End', 'updates'], ['ArrowDown', 'general'], ['Home', 'general'],
    ]
    for (const [name, to] of walk) {
      const calls = focus.get(to)!.mock.calls.length
      const event = key(document.activeElement!, name)
      expect({ name, prevented: event.defaultPrevented }).toEqual({ name, prevented: true })
      expect({ name, active: document.activeElement }).toEqual({ name, active: entry(to) })
      expect({ name, current: currentIds() }).toEqual({ name, current: [to] })
      expect({ name, scrolled: scroll.mock.contexts.at(-1) }).toEqual({ name, scrolled: g.section(to) })
      expect({ name, tabIndex: entry(to).tabIndex }).toEqual({ name, tabIndex: 0 })
      // a narrow window's static row must not pull the page back to the index
      expect(focus.get(to)!.mock.calls.slice(calls)).toEqual([[{ preventScroll: true }]])
    }
    expect(scroll).toHaveBeenCalledTimes(walk.length)
  })

  it('ArrowDown then Tab focuses that group\'s heading', () => {
    draw()
    entry('general').focus()
    key(entry('general'), 'ArrowDown')
    const tab = key(document.activeElement!, 'Tab')
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('settings-heading-inbox'))
  })

  it('Shift Tab and keys with Command, Control or Option pass through', () => {
    draw()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    entry('general').focus()
    const passed = [
      key(entry('general'), 'Tab', { shiftKey: true }),
      key(entry('general'), 'ArrowDown', { metaKey: true }),
      key(entry('general'), 'j', { ctrlKey: true }),
      key(entry('general'), 'End', { altKey: true }),
      key(entry('general'), 'Enter', { metaKey: true }),
    ]
    expect(passed.map((e) => e.defaultPrevented)).toEqual([false, false, false, false, false])
    expect([currentIds(), document.activeElement, scroll.mock.calls.length]).toEqual([['general'], entry('general'), 0])
  })

  it('select is false for a group this view lacks, and changes nothing', () => {
    draw(groupsForView({ local: false, guest: true }))
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    expect(g.select('drive')).toBe(false)
    expect(g.select('agents', { focus: true })).toBe(false)
    expect([g.current(), currentIds(), scroll.mock.calls.length]).toEqual(['general', ['general'], 0])
    expect([g.section('drive'), g.pane('drive'), g.fold('drive'), host.querySelector('#settings-section-drive, [data-group="drive"]')]).toEqual([null, null, null, null])
    expect(g.select('inbox')).toBe(true)
  })

  it('stores nothing and changes no hash', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const hash = location.hash
    draw()
    click(entry('agents'))
    entry('agents').focus()
    key(entry('agents'), 'ArrowDown')
    key(document.activeElement!, 'Enter')
    key(document.activeElement!, 'Tab')
    g.select('macs', { focus: true })
    g.reset()
    expect(setItem).not.toHaveBeenCalled()
    expect(location.hash).toBe(hash)
  })

  it('groupsForView gives eight, three or two groups: Projects on this Mac only', () => {
    expect(groupsForView({ local: true, guest: false }).map((x) => x.id)).toEqual(IDS)
    expect(groupsForView({ local: false, guest: false }).map((x) => x.id)).toEqual(['general', 'inbox', 'drive'])
    expect(groupsForView({ local: false, guest: true }).map((x) => x.id)).toEqual(['general', 'inbox'])
    expect(SETTINGS_GROUPS.map(({ id, label, guide }) => [id, label, guide])).toEqual([
      ['general', 'General', 'general'], ['inbox', 'Inbox', 'inbox'], ['projects', 'Projects', 'projects'], ['drive', 'Google Drive', 'google-drive'],
      ['files', 'Opening files', 'opening-files'], ['macs', 'Macs', 'macs'], ['agents', 'Agents', 'agents'], ['updates', 'Updates', 'updates'],
    ])
  })
})

describe('the index follows the scroll (P8)', () => {
  type Box = { top: number; bottom: number }
  const FAR: Box = { top: 5000, bottom: 5300 }
  let boxes: Map<string, Box>
  let reads: Map<string, ReturnType<typeof vi.spyOn>>

  /** Stubs each section's box from `boxes` (far below the window unless set). */
  function stubBoxes() {
    boxes = new Map()
    reads = new Map()
    for (const id of IDS) {
      const section = g.section(id)
      if (!section) continue
      reads.set(id, vi.spyOn(section, 'getBoundingClientRect').mockImplementation(() => {
        const { top, bottom } = boxes.get(id) ?? FAR
        return { top, bottom, left: 0, right: 720, width: 720, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect
      }))
    }
  }
  function page({ scrollY, scrollHeight = 3000, innerHeight = 800 }: { scrollY: number; scrollHeight?: number; innerHeight?: number }) {
    define(window, 'scrollY', scrollY)
    define(window, 'innerHeight', innerHeight)
    define(document.documentElement, 'scrollHeight', scrollHeight)
  }
  async function scrolled() {
    window.dispatchEvent(new Event('scroll'))
    await settle()
  }

  beforeEach(() => {
    document.documentElement.style.scrollPaddingTop = '60px'
  })

  it('marks the first section in the band from the scroll padding to 30% of the height', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    for (let i = 0; i < IDS.length; i++) {
      boxes.clear()
      // the group before ends above the band's top; this one starts below it
      if (i > 0) boxes.set(IDS[i - 1]!, { top: -248, bottom: 52 })
      boxes.set(IDS[i]!, { top: 84, bottom: 384 })
      if (i + 1 < IDS.length) boxes.set(IDS[i + 1]!, { top: 416, bottom: 716 })
      await scrolled()
      expect({ at: IDS[i], current: currentIds() }).toEqual({ at: IDS[i], current: [IDS[i]] })
      expect({ at: IDS[i], tabIndexes: tabIndexes() }).toEqual({ at: IDS[i], tabIndexes: IDS.map((_, j) => (j === i ? 0 : -1)) })
      expect(g.current()).toBe(IDS[i])
    }
  })

  it("reads the band's top from html's scroll padding on each pass", async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    // Inbox's foot ends at 90: inside the band under a 60 px padding, above it under 104 (under 900)
    boxes.set('inbox', { top: -200, bottom: 90 })
    boxes.set('drive', { top: 120, bottom: 400 })
    await scrolled()
    expect(currentIds()).toEqual(['inbox'])
    document.documentElement.style.scrollPaddingTop = '104px'
    await scrolled()
    expect(currentIds()).toEqual(['drive'])
  })

  it('counts a scroll padding it cannot read as 0', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    // jsdom with the stylesheet attached can hand back the unresolved calc(...) text
    const real = window.getComputedStyle.bind(window)
    define(window, 'getComputedStyle', (el: Element, pseudo?: string | null) => (
      el === document.documentElement ? { scrollPaddingTop: 'calc(var(--top-h) + 4px)' } as CSSStyleDeclaration : real(el, pseudo)
    ))
    // Inbox crosses a band from 0 only; Drive would win a band from any top over 30
    boxes.set('inbox', { top: -40, bottom: 30 })
    boxes.set('drive', { top: 62, bottom: 300 })
    await scrolled()
    expect(currentIds()).toEqual(['inbox'])
  })

  it('keeps the current group when no section crosses the band', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    boxes.set('drive', { top: 84, bottom: 384 })
    await scrolled()
    expect(currentIds()).toEqual(['drive'])
    // drive ends above the band, files starts below 30% of the height (240)
    boxes.set('drive', { top: -300, bottom: 40 })
    boxes.set('files', { top: 300, bottom: 600 })
    await scrolled()
    expect([currentIds(), g.current()]).toEqual([['drive'], 'drive'])
  })

  it('at the end of the page marks the group last chosen if in view, else the last group', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 2200, scrollHeight: 3000 })
    boxes.set('agents', { top: 300, bottom: 600 })
    boxes.set('updates', { top: 620, bottom: 760 })
    await scrolled()
    expect(currentIds()).toEqual(['updates'])
    g.select('agents')
    await scrolled()
    expect(currentIds()).toEqual(['agents'])
    boxes.set('agents', { top: -400, bottom: 40 })
    await scrolled()
    expect(currentIds()).toEqual(['updates'])
  })

  it('at the top of the page marks the first group, though its section starts below the band', async () => {
    // under 900 px: a 104 px padding, a 700 px window whose band ends at 210, and General below the index row
    document.documentElement.style.scrollPaddingTop = '104px'
    draw()
    stubBoxes()
    page({ scrollY: 1400, scrollHeight: 3000, innerHeight: 700 })
    g.select('agents')
    boxes.set('agents', { top: 128, bottom: 400 })
    await scrolled()
    expect(currentIds()).toEqual(['agents'])
    // a jump back to the top (G S, Home, a drag of the scrollbar): no section crosses the band
    page({ scrollY: 0, scrollHeight: 3000, innerHeight: 700 })
    boxes.clear()
    boxes.set('general', { top: 232, bottom: 500 })
    await scrolled()
    expect([currentIds(), tabIndexes()]).toEqual([['general'], [0, -1, -1, -1, -1, -1, -1, -1]])
    // and the choice is forgotten, as reset() does: at the end with Agents in view, the last group is current
    page({ scrollY: 2300, scrollHeight: 3000, innerHeight: 700 })
    boxes.clear()
    boxes.set('agents', { top: 128, bottom: 400 })
    boxes.set('updates', { top: 420, bottom: 600 })
    await scrolled()
    expect(currentIds()).toEqual(['updates'])
  })

  it('has no end rule on a page that does not scroll', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 0, scrollHeight: 800, innerHeight: 800 })
    boxes.set('inbox', { top: 84, bottom: 384 })
    boxes.set('updates', { top: 620, bottom: 760 })
    await scrolled()
    expect(currentIds()).toEqual(['inbox'])
  })

  it('reads the boxes once per frame however many scrolls arrive', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    boxes.set('macs', { top: 84, bottom: 384 })
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('scroll'))
    for (const [id, spy] of reads) expect({ id, before: spy.mock.calls.length }).toEqual({ id, before: 0 })
    await settle()
    for (const [id, spy] of reads) expect({ id, reads: spy.mock.calls.length }).toEqual({ id, reads: 1 })
    expect(currentIds()).toEqual(['macs'])
  })

  it('reads nothing while Settings is hidden', async () => {
    const hidden = document.body.appendChild(document.createElement('div'))
    hidden.hidden = true
    draw(undefined, hidden)
    stubBoxes()
    page({ scrollY: 500 })
    boxes.set('macs', { top: 84, bottom: 384 })
    await scrolled()
    for (const [id, spy] of reads) expect({ id, reads: spy.mock.calls.length }).toEqual({ id, reads: 0 })
    expect(currentIds()).toEqual(['general'])
  })

  it('stops listening once its page is drawn again', async () => {
    draw()
    stubBoxes()
    page({ scrollY: 500 })
    const removed = vi.spyOn(window, 'removeEventListener')
    host.replaceChildren()
    await scrolled()
    expect(removed.mock.calls.filter(([type]) => type === 'scroll').length).toBeGreaterThan(0)
    for (const [id, spy] of reads) expect({ id, reads: spy.mock.calls.length }).toEqual({ id, reads: 0 })
    // gone: a later scroll asks for no frame
    const frames = vi.spyOn(window, 'requestAnimationFrame')
    window.dispatchEvent(new Event('scroll'))
    expect(frames).not.toHaveBeenCalled()
  })

  it('reset() makes General current, forgets the choice and closes the folds', async () => {
    draw()
    stubBoxes()
    g.select('agents', { focus: true })
    for (const id of IDS) g.fold(id)!.open = true
    g.reset()
    expect([g.current(), currentIds(), tabIndexes()]).toEqual(['general', ['general'], [0, -1, -1, -1, -1, -1, -1, -1]])
    expect(IDS.map((id) => g.fold(id)!.open)).toEqual(IDS.map(() => false))
    // the choice is forgotten: at the end of the page with agents in view, the last group is current
    page({ scrollY: 2200, scrollHeight: 3000 })
    boxes.set('agents', { top: 300, bottom: 600 })
    await scrolled()
    expect(currentIds()).toEqual(['updates'])
  })
})

describe('the layout rules', () => {
  const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')
  const narrowAt = css.lastIndexOf('@media (max-width: 1279px)')

  it('changes nothing about size or place on hover or focus in Settings', () => {
    const rules = [...css.matchAll(/([^{}]*\.settings-[^{}]*):(?:hover|focus|focus-visible|focus-within)[^{}]*\{([^}]*)\}/g)]
    expect(rules.length).toBeGreaterThan(0)
    for (const [, , body] of rules) {
      expect(body, body).not.toMatch(/(?:^|;|\s)(?:width|height|padding|margin|border-width|font-size|font-weight|display|position|top|left|right|bottom|gap|grid|flex|transform|order)\s*:/)
    }
    // and no Settings rule reorders anything
    for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (/\.settings-|#setup|-settings\b/.test(selector!)) expect(body, selector).not.toMatch(/(?:^|[;\s])order\s*:/)
    }
  })

  it('draws no rule for a hidden group: every group shows', () => {
    expect(css).not.toMatch(/\.settings-group\[hidden\]/)
  })

  it('lays the page out as a centred column beside a sticky index under the bar', () => {
    expect(css).toMatch(/\.settings-layout\s*\{[^}]*grid-template-columns:\s*200px minmax\(0, 720px\);[^}]*justify-content:\s*center;[^}]*gap:\s*var\(--sp-6\)/)
    expect(css).toMatch(/\.settings-side\s*\{[^}]*position:\s*sticky;[^}]*top:\s*calc\(var\(--top-h\) \+ var\(--hub-strip-h, 0px\) \+ var\(--sp-5\)\);[^}]*align-self:\s*start/)
    expect(/\.settings-side\s*\{([^}]*)\}/.exec(css)![1]).not.toMatch(/border-right/)
    expect(css).toMatch(/\.settings-panes::after\s*\{[^}]*height:\s*50vh/)
  })

  it("starts the groups and the index level, a step under the bar: the page's top padding is the index's sticky step", () => {
    // the first rule is the wide one; the 1279 block and the 899 band set no padding of their own, so the
    // same step sits above the index row under 900
    const layouts = [...css.matchAll(/\.settings-layout\s*\{([^}]*)\}/g)].map((m) => m[1]!)
    expect(layouts[0]).toMatch(/padding-top:\s*var\(--sp-5\);?/)
    expect(layouts.slice(1).filter((body) => /padding/.test(body))).toEqual([])
    expect(css).toMatch(/\.settings-side\s*\{[^}]*top:\s*calc\(var\(--top-h\) \+ var\(--hub-strip-h, 0px\) \+ var\(--sp-5\)\)/)
  })

  it("lands a chosen group below the bar with the previous group's foot above the band", () => {
    expect(css).toMatch(/\.settings-group, \.settings-row\s*\{\s*scroll-margin-top:\s*var\(--sp-5\);?\s*\}/)
    expect(css).toMatch(/\.settings-group \+ \.settings-group\s*\{\s*margin-top:\s*var\(--sp-6\);?\s*\}/) // 32 > 24
    expect(css).not.toMatch(/--settings-scroll-room/)
  })

  it("marks the current entry with the rail's lift, and the heading takes no ring", () => {
    expect(css).toMatch(/\.settings-tab\s*\{[^}]*height:\s*34px;[^}]*border-radius:\s*var\(--radius-control\);[^}]*background:\s*transparent;[^}]*color:\s*var\(--app-muted\)/)
    expect(css).toMatch(/\.settings-tab:hover\s*\{\s*background:\s*var\(--app-surface\);\s*color:\s*var\(--app-text\);?\s*\}/)
    expect(css).toMatch(/\.settings-tab\[aria-current="true"\]\s*\{\s*background:\s*var\(--app-rail-current\);\s*box-shadow:\s*var\(--app-rail-current-shadow\);\s*color:\s*var\(--app-text\);\s*font-weight:\s*500;?\s*\}/)
    expect(css).not.toMatch(/\.settings-tab\[aria-selected/)
    expect(css).toMatch(/\.settings-heading:focus\s*\{\s*outline:\s*none;?\s*\}/)
    expect(css).toMatch(/\.settings-index-title\s*\{[^}]*font-size:\s*var\(--fs-page\);[^}]*font-weight:\s*600/)
  })

  it('draws each group as a heading with a quiet Guide link over a card of rows (P12 to P14, G2)', () => {
    expect(css).toMatch(/\.settings-heading\s*\{[^}]*font-size:\s*var\(--fs-title\);[^}]*font-weight:\s*500/)
    expect(css).toMatch(/\.settings-head \.guide-link\s*\{[^}]*color:\s*var\(--app-muted\);[^}]*font-size:\s*var\(--fs-meta\);[^}]*text-decoration-color:\s*var\(--app-edge\);[^}]*text-underline-offset:\s*3px/)
    expect(css).toMatch(/\.settings-list\s*\{\s*padding:\s*0 var\(--sp-18px\);?\s*\}/)
    expect(css).toMatch(/\.settings-row\s*\{[^}]*padding:\s*var\(--sp-14px\) 0;/)
    expect(css).toMatch(/\.settings-list > \.settings-row:last-child, \.settings-list > :last-child > \.settings-row:last-child\s*\{\s*border-bottom:\s*0;?\s*\}/)
    expect(css).toMatch(/\.settings-row-label\s*\{[^}]*font-weight:\s*400/)
    expect(css).toMatch(/\.settings-row-hint\s*\{[^}]*color:\s*var\(--app-muted\);[^}]*max-width:\s*52ch/)
    // #setup is no longer a card: each group's rows are
    expect(css).not.toMatch(/(?:^|\n)#setup\s*\{/)
  })

  it("lines the index's title up with its entries' words and insets each group's head a step, as the mockup (WV-4)", () => {
    // the entries' words sit inside their 12 px padding; the mockup's title takes the same inset, its group heads 4 px
    expect(/(?:^|\n)\.settings-tab\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/padding:\s*0 var\(--sp-3\);/)
    expect(/(?:^|\n)\.settings-index-title\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/padding-left:\s*var\(--sp-3\);?/)
    expect(/(?:^|\n)\.settings-head\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/margin:\s*0 0 var\(--sp-3\) var\(--sp-1\);?/)
  })

  it("gives the heading's Guide link room inside its keyboard ring, and leaves other guide links' ring alone (WV-5)", () => {
    const ring = /\.settings-head \.guide-link:focus-visible\s*\{([^}]*)\}/.exec(css)
    expect(ring?.[1]).toMatch(/outline-offset:\s*4px;[^}]*border-radius:\s*var\(--radius-control\);?/)
    expect(css).toMatch(/\.guide-button:focus-visible, \.guide-link:focus-visible\s*\{\s*outline:\s*2px solid var\(--app-focus\);\s*outline-offset:\s*2px;?\s*\}/)
  })

  it("draws the heading's Guide link at normal weight, as the mockup, not the bold of other guide links (B-3)", () => {
    expect(/\.settings-head \.guide-link\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/font-weight:\s*400;?/)
    // the general rule stays bold for the guide's own links
    expect(/(?:^|\n)\.guide-link\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/font-weight:\s*600/)
  })

  it("gives a card a row's room above a first block and below a last block that are not rows (B-2)", () => {
    const top = /(\.settings-list > :first-child:not\([^{]*\))\s*\{\s*margin-top:\s*var\(--sp-14px\);?\s*\}/.exec(css)
    const foot = /(\.settings-list > :last-child:not\([^{]*\))\s*\{\s*margin-bottom:\s*var\(--sp-14px\);?\s*\}/.exec(css)
    expect([top !== null, foot !== null]).toEqual([true, true])
    // the shapes the modules draw into a card: [name, its children, room at the top, room at the foot]
    const shapes: [string, string, boolean, boolean][] = [
      ['a line alone, as Google Drive unavailable', '<section class="shared-settings"><p class="shared-intro" hidden></p><div class="shared-body"><p>Set this up</p></div><details class="shared-what" hidden></details></section>', true, true],
      ["a heading first, as the other Mac's Drive", '<section class="shared-settings"><h3>studio’s Inbox</h3><p class="setup-hint">Paired</p><div class="shared-body"><p>Off</p></div></section>', true, true],
      ['hints only, as Updates in a browser', '<p class="setup-hint">Check</p><p class="setup-hint">Build</p>', true, true],
      ['a block of lines, then a hint, as Opening files', '<section class="link-settings"><p class="setup-hint">Choose</p><div class="link-rules"></div></section><p class="setup-hint">Never</p>', true, true],
      // the host list's 40 px items centre their words, so the list takes a step, not a row's room (WV-3)
      ['a list, then an empty block, as Agents', '<div><section class="agents-status"><ul class="agents-hosts"><li>Claude Code</li></ul><div class="agents-actions"><p class="setup-hint">Set up</p></div></section></div><div></div>', false, true],
      ['rows only', '<div class="settings-row"></div><label class="settings-row"></label>', false, false],
      ['a block that starts and ends with a row, as Updates in the app', '<section class="updates-settings"><div class="settings-row"></div><div class="settings-row"></div></section>', false, false],
      ['a connected Drive: its account row first, its counts last', '<section class="shared-settings"><p class="shared-intro" hidden></p><div class="shared-body"><div class="settings-row shared-account-row"></div><div class="shared-counts"><p>3 copied</p></div></div><details class="shared-what" hidden></details></section>', false, true],
      ["the other Mac's connected Drive: its heading and paired line come before the hidden intro", '<section class="shared-settings"><h3>studio’s Inbox</h3><p class="setup-hint">Paired</p><p class="shared-intro" hidden></p><div class="shared-body"><div class="settings-row shared-account-row"></div><div class="shared-counts"><p>3 copied</p></div></div><details class="shared-what" hidden></details></section>', true, true],
    ]
    for (const [name, html, atTop, atFoot] of shapes) {
      const card = document.body.appendChild(document.createElement('div'))
      card.className = 'settings-list'
      card.innerHTML = html
      const seen = { name, atTop: card.firstElementChild!.matches(top![1]!), atFoot: card.lastElementChild!.matches(foot![1]!) }
      expect(seen).toEqual({ name, atTop, atFoot })
    }
    const step = /(\.settings-list > :first-child:has\([^{]*\))\s*\{\s*margin-top:\s*var\(--sp-1\);?\s*\}/.exec(css)
    expect(step).not.toBeNull()
    const card = document.body.appendChild(document.createElement('div'))
    card.className = 'settings-list'
    card.innerHTML = shapes[4]![1]
    expect([card.firstElementChild!.matches(step![1]!), card.lastElementChild!.matches(step![1]!)]).toEqual([true, false])
  })

  it("turns the fold's chevron 90 degrees, and not under Calm", () => {
    expect(css).toMatch(/\.settings-fold\[hidden\]\s*\{\s*display:\s*none;?\s*\}/)
    expect(css).toMatch(/\.settings-fold > summary\s*\{[^}]*list-style:\s*none/)
    expect(css).toMatch(/\.settings-fold > summary::-webkit-details-marker\s*\{\s*display:\s*none;?\s*\}/)
    expect(css).toMatch(/\.settings-fold-mark\s*\{[^}]*transform:\s*rotate\(-45deg\);[^}]*transition:\s*transform var\(--motion-fast\) var\(--motion-ease\)/)
    expect(css).toMatch(/\.settings-fold\[open\] > summary \.settings-fold-mark\s*\{\s*transform:\s*rotate\(45deg\);?\s*\}/)
    // Calm drops the turn by its property: every transition value names a motion token (motion-css.test.ts)
    expect(css).toMatch(/:root\[data-motion="calm"\] \.settings-fold-mark\s*\{\s*transition-property:\s*none;?\s*\}/)
    expect(css).toMatch(/\.settings-fold-when\s*\{[^}]*color:\s*var\(--app-muted\)/)
  })

  it('sizes a block heading inside a group as a title, not as a page heading', () => {
    expect(css).toMatch(/\.settings-group h3\s*\{[^}]*font-size:\s*var\(--fs-title\)/)
  })

  it('leaves room between the paired Macs and Connect to another Mac', () => {
    expect(css).toMatch(/#remote-settings \+ #connect-settings\s*\{[^}]*margin-top:\s*var\(--sp-4\)/)
  })

  it('has one width rule, last in the sheet: a narrower index column, and a row above the groups under 900', () => {
    expect(css.match(/@media \(max-width: 1279px\)/g)).toHaveLength(1)
    const narrow = css.slice(narrowAt)
    expect(narrow).toMatch(/\.settings-layout\s*\{[^}]*grid-template-columns:\s*170px minmax\(0, 1fr\);[^}]*gap:\s*var\(--sp-5\)/)
    const band = narrow.slice(narrow.indexOf('@container compact-masthead (max-width: 899px)'))
    // the index row ends a group gap above the first group, so a chosen General leaves none of the row under the bar
    expect(band).toMatch(/\.settings-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);\s*row-gap:\s*var\(--sp-6\);?\s*\}/)
    expect(band).toMatch(/\.settings-side\s*\{\s*position:\s*static;?\s*\}/)
    expect(band).toMatch(/\.settings-nav\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap/)
    expect(band).toMatch(/\.settings-index-title\s*\{\s*flex:\s*0 0 100%;?\s*\}/)
  })
})
