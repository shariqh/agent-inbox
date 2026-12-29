// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, resolveItem, upsertActivity, upsertBoard } from '../../src/store.js'
import { projectColor } from '../../public/colors.js'
import { releaseRuntime } from '../release-runtime.js'
import { advanceClock, badgeCount, bootApp, click, freshDb, pollTick, settle, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks(); vi.unstubAllGlobals() })
const work = (d: Database.Database, session: string, project: string, doing: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing })
  recordActivityCall(d, session)
  advanceClock()
}
const rest = (d: Database.Database, session: string, project: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing: 'open', idle: true, claim: false })
  advanceClock()
}
// a working session that stops: its own idle status ends the claim (a registration, claim: false, leaves it)
const stop = (d: Database.Database, session: string, project: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing: 'open', idle: true })
  advanceClock()
}
const ask = (d: Database.Database, session: string, project: string, title: string) => {
  insertItem(d, { project, stream: 'main', agent: 'claude-code', kind: 'question', title, session })
  advanceClock()
}
const text = (sel: string) => document.querySelector(sel)?.textContent ?? null
const keys = () => [...document.querySelectorAll<HTMLElement>('#agentSlot .ag')].map((el) => el.dataset.stripSession)
const shown = () => [...document.querySelectorAll<HTMLElement>('#agentSlot .ag:not([hidden])')].map((el) => el.dataset.stripSession)
const item = (key: string) => document.querySelector<HTMLElement>(`#agentSlot .ag[data-strip-session="${key}"]`)!
/** Fixed widths, since jsdom lays nothing out: items 200, the list 480 (400 beside "+N working"), text 7 px a character. */
function widths(list = 480) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const more = this.parentElement?.querySelector('.strip-more:not([hidden])')
    const width = this.matches('.strip-items') ? (more ? list - 80 : list) : this.matches('.ag') ? 200 : this.matches('.strip-measure') ? (this.textContent ?? '').length * 7 : 0
    return { width, height: 32, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, toJSON: () => ({}) } as DOMRect
  })
}

describe('the strip (release 5)', () => {
  it('counts working and quiet, and keeps 0 in its place (T3, T7)', async () => {
    db = freshDb()
    await bootApp(db)
    expect(text('#sessionsIndicator .si-k')).toBe('0')
    expect(text('#sessionsIndicator .si-v')).toBe('working')
    expect(text('#agentSlot .strip-quiet')).toBe('0 quiet')
    // shown at 0, not only written: the count keeps its slot (T7)
    expect(document.querySelector<HTMLElement>('#agentSlot .strip-quiet')!.hidden).toBe(false)
    expect(document.getElementById('sessionsIndicator')!.getAttribute('aria-label')).toBe('0 working, show Agents')
    expect(document.getElementById('sessionsIndicator')!.hasAttribute('title')).toBe(false)
    expect(keys()).toEqual([])
    expect(document.getElementById('agentSlot')!.getAttribute('aria-label')).toBe('Agents at work')
  })

  it('draws a working session as an item, quiet without pink (T4)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    rest(db, 'k1', 'kitchen')
    await bootApp(db)
    expect(text('#sessionsIndicator .si-k')).toBe('1')
    expect(text('#agentSlot .strip-quiet')).toBe('1 quiet')
    expect(keys()).toEqual(['g1'])
    expect(item('g1').querySelector('.ag-doing')!.textContent).toBe('Weeding the beds')
    expect(item('g1').querySelector('.ag-meta')!.textContent).toBe('garden · now')
    expect(item('g1').dataset.asking).toBe('false')
    expect(item('g1').querySelector<HTMLElement>('.ask-mark')!.hidden).toBe(true)
    expect(item('g1').getAttribute('aria-label')).toBe('Weeding the beds, garden, now')
    expect(item('g1').dataset.keyHintOwner).toBe('strip:g1')
    expect(item('g1').dataset.keyHintVersion).toBe('Weeding the beds')
    // T4, T9: the dot carries its project's colour, the slot the lanes and the rail use
    const slot = item('g1').querySelector<HTMLElement>('.ag-dot')!.dataset.slot
    expect(slot).toBe(projectColor('garden', localStorage).slot)
    expect(slot).not.toBe('stone')
  })

  it('shows a quiet session that is asking, in pink, and moves no count (T3, T11)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    rest(db, 'k1', 'kitchen')
    ask(db, 'k1', 'kitchen', 'Which shelf for the jars?')
    await bootApp(db)
    expect(keys()).toEqual(['g1', 'k1'])
    expect(item('k1').dataset.asking).toBe('true')
    expect(item('k1').dataset.working).toBe('false')
    expect(item('k1').querySelector<HTMLElement>('.ask-mark')!.hidden).toBe(false)
    expect(item('k1').querySelector('.ask-mark')!.textContent).toBe('asking you')
    expect(item('k1').getAttribute('aria-label')).toMatch(/, asking you$/)
    expect(text('#sessionsIndicator .si-k')).toBe('1')
    expect(text('#agentSlot .strip-quiet')).toBe('0 quiet')
    expect(badgeCount()).toBe(1)
  })

  it('leaves a closed project out whatever the lens, a peek into it included (A8, T2)', async () => {
    db = freshDb()
    work(db, 'a1', 'alpha', 'Weeding the beds')
    work(db, 'b1', 'beta', 'Sorting the spice rack')
    await bootApp(db)
    expect(text('#sessionsIndicator .si-k')).toBe('2')
    click(document.querySelector('#rail button.rail-tab[data-project="beta"]')?.parentElement?.querySelector('.rail-close'))
    await settle()
    expect(text('#sessionsIndicator .si-k')).toBe('1')
    expect(keys()).toEqual(['a1'])
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    click(document.querySelector('#launcher [role="option"][data-entry="archived:beta"]'))
    await settle()
    expect(document.querySelector('.closed-banner')?.textContent).toContain('beta is closed')
    expect(text('#sessionsIndicator .si-k')).toBe('1')
    expect(keys()).toEqual(['a1'])
  })

  it('leaves a closed project out of the dot’s tone and "N on an older build", a peek into it included (C87, PC-14)', async () => {
    db = freshDb()
    rest(db, 'a1', 'alpha')
    upsertActivity(db, { session: 'b1', project: 'beta', stream: 'main', agent: 'claude-code', doing: 'open', idle: true, claim: false, server_version: '1.2.6', server_source: 'runtime' })
    work(db, 'b1', 'beta', 'Sorting the spice rack')
    const release = releaseRuntime('2.0.0')
    const current = release.install()
    release.register('claude', current)
    release.register('copilot', current)
    await bootApp(db, { viewer: release.viewer })
    await pollTick()
    const indicator = () => document.getElementById('sessionsIndicator')!
    const older = () => document.querySelector<HTMLElement>('#agentSlot .si-older')!
    expect(text('#sessionsIndicator .si-k')).toBe('1')
    expect([older().hidden, older().textContent]).toEqual([false, '1 on an older build'])
    expect(indicator().dataset.tone).not.toBe('connected')
    click(document.querySelector('#rail button.rail-tab[data-project="beta"]')?.parentElement?.querySelector('.rail-close'))
    await settle()
    expect(text('#sessionsIndicator .si-k')).toBe('0')
    expect(older().hidden).toBe(true)
    expect(indicator().dataset.tone).toBe('connected')
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    click(document.querySelector('#launcher [role="option"][data-entry="archived:beta"]'))
    await settle()
    expect(document.querySelector('.closed-banner')?.textContent).toContain('beta is closed')
    expect(text('#sessionsIndicator .si-k')).toBe('0')
    expect(older().hidden).toBe(true)
    expect(indicator().dataset.tone).toBe('connected')
  })

  it('keeps its order, appends a new item, and holds a stopped one while focus is on the strip (T5)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    const first = keys()
    recordActivityCall(db, first[0]!)
    advanceClock()
    await pollTick()
    expect(keys()).toEqual(first)
    work(db, 'o1', 'orchard', 'Pruning the trees')
    await pollTick()
    expect(keys()).toEqual([...first, 'o1'])
    item('k1').focus()
    stop(db, 'k1', 'kitchen')
    await pollTick()
    expect(keys()).toContain('k1')
    item('k1').blur()
    await settle()
    expect(keys()).not.toContain('k1')
  })

  it('holds a stopped item while the pointer is on the strip, and lets it go on pointerleave (T5)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    const slot = document.getElementById('agentSlot')!
    const matches = Element.prototype.matches
    // jsdom has no pointer: the slot answers ':hover' as Chrome would with the pointer on it
    const hover = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return this === slot && selector === ':hover' ? true : matches.call(this, selector)
    })
    stop(db, 'k1', 'kitchen')
    await pollTick()
    expect(keys()).toContain('k1')
    hover.mockRestore()
    slot.dispatchEvent(new Event('pointerleave'))
    await settle()
    expect(keys()).not.toContain('k1')
  })

  it('keeps each item, its code owner and version through an unchanged poll (T10)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    const before = new Map(keys().map((key) => [key, item(key!)]))
    const codes = () => keys().map((key) => [item(key!).dataset.keyHintOwner, item(key!).dataset.keyHintVersion])
    const was = codes()
    await pollTick()
    for (const [key, el] of before) expect(item(key!)).toBe(el)
    expect(codes()).toEqual(was)
  })

  it('gives way last first, asking ones last, and counts them in "+N working" (T6)', async () => {
    widths()
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    ask(db, 'k1', 'kitchen', 'Which shelf for the jars?')
    work(db, 'o1', 'orchard', 'Pruning the trees')
    work(db, 'c1', 'cellar', 'Stacking the jars')
    await bootApp(db)
    const order = keys()
    // the two items without an ask that come last give way; the asking one and the first other stay
    expect(shown()).toEqual(order.filter((key) => key === 'k1' || key === order.filter((k) => k !== 'k1')[0]))
    expect(shown()).toContain('k1')
    expect(shown()).toHaveLength(2)
    expect(text('#agentSlot .strip-more')).toBe('+2 working')
    expect(document.querySelector<HTMLElement>('#agentSlot .strip-more')!.hidden).toBe(false)
    click(document.querySelector('#agentSlot .strip-more'))
    await settle()
    expect(document.getElementById('agents')!.hidden).toBe(false)
  })

  it('counts only the hidden working sessions in "+N working" (T6)', async () => {
    widths(300)
    db = freshDb()
    for (const [s, p] of [['g1', 'garden'], ['o1', 'orchard'], ['c1', 'cellar']]) work(db, s!, p!, `Working in ${p}`)
    for (const [s, p] of [['k1', 'kitchen'], ['k2', 'pantry']]) {
      rest(db, s!, p!)
      ask(db, s!, p!, 'Which shelf?')
    }
    await bootApp(db)
    // 300 wide, 220 beside the control: one item stays; the three working ones and one quiet asking one are hidden
    expect(shown()).toHaveLength(1)
    const more = document.querySelector<HTMLElement>('#agentSlot .strip-more')!
    expect(more.textContent).toBe('+3 working')
    expect(more.hidden).toBe(false)
    expect(more.getAttribute('aria-label') ?? more.textContent).toContain('3')
    expect(more.getAttribute('title') ?? more.textContent).toContain('3')
  })

  it('shows no "+N working" when only quiet items are hidden (T6)', async () => {
    widths()
    db = freshDb()
    for (const [s, p] of [['k1', 'kitchen'], ['k2', 'pantry'], ['k3', 'cellar']]) {
      rest(db, s!, p!)
      ask(db, s!, p!, 'Which shelf?')
    }
    await bootApp(db)
    expect(shown()).toHaveLength(2)
    expect(document.querySelector<HTMLElement>('#agentSlot .strip-more')!.hidden).toBe(true)
    expect(text('#agentSlot .strip-quiet')).toBe('0 quiet')
  })

  it('labels a quiet item "Last reported: " and its task, the age left to its meta (T4)', async () => {
    widths()
    db = freshDb()
    work(db, 'k1', 'kitchen', 'Boxing the books')
    stop(db, 'k1', 'kitchen')
    ask(db, 'k1', 'kitchen', 'Which shelf?')
    await bootApp(db)
    expect(item('k1').dataset.working).toBe('false')
    expect(item('k1').querySelector('.ag-doing')!.textContent).toBe('Last reported: Boxing the books')
    expect(item('k1').querySelector('.ag-meta')!.textContent).toBe('kitchen · now')
    expect(item('k1').getAttribute('aria-label')).toBe('Last reported: Boxing the books, kitchen, now, asking you')
  })

  it('never leaves a separator before the ellipsis when a label is cut (T4)', async () => {
    widths()
    db = freshDb()
    // 7 px a character, 220 px: "Last reported: Boxing books ·…" fits, the next word does not
    work(db, 'k1', 'kitchen', 'Boxing books · the attic shelves')
    stop(db, 'k1', 'kitchen')
    ask(db, 'k1', 'kitchen', 'Which shelf?')
    await bootApp(db)
    const label = item('k1').querySelector('.ag-doing')!.textContent!
    expect(label.endsWith('…')).toBe(true)
    expect(label).not.toMatch(/[\s·,:\-–]…$/)
  })

  it('fits again when the slot is resized, never on a timer (T6)', async () => {
    let resized: (() => void) | null = null
    const observed: Element[] = []
    // the strip's own observer: Agents' timeline keeps one too (release 5), so the callback is the one watching the slot
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(el: Element) { observed.push(el); if (el.id === 'agentSlot') resized = this.cb }
      disconnect() {}
      unobserve() {}
    })
    widths()
    db = freshDb()
    for (const [s, p] of [['g1', 'garden'], ['k1', 'kitchen'], ['o1', 'orchard'], ['c1', 'cellar']]) work(db, s!, p!, `Working in ${p}`)
    await bootApp(db)
    expect(observed.map((el) => el.id)).toContain('agentSlot')
    expect(shown()).toHaveLength(2)
    vi.restoreAllMocks()
    widths(900)
    resized!()
    expect(shown()).toHaveLength(4)
    expect(document.querySelector<HTMLElement>('#agentSlot .strip-more')!.hidden).toBe(true)
  })

  it('fits again when the count or the rest of the line takes more room, with no item changed (T6)', async () => {
    widths()
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    expect(shown()).toHaveLength(2)
    const before = keys().map((key) => item(key!))
    // a wider quiet count leaves the items less room: jsdom lays nothing out, so the list's width says so
    vi.restoreAllMocks()
    widths(300)
    rest(db, 'o1', 'orchard')
    await pollTick()
    expect(text('#agentSlot .strip-quiet')).toBe('1 quiet')
    expect(keys().map((key) => item(key!))).toEqual(before)
    expect(shown()).toHaveLength(1)
    expect(text('#agentSlot .strip-more')).toBe('+1 working')
  })

  it('cuts a long task at a whole word to 220 px (T4)', async () => {
    widths()
    db = freshDb()
    work(db, 'g1', 'garden', 'Sorting the spice rack by colour and name')
    await bootApp(db)
    // 7 px a character: "Sorting the spice rack by…" is 182 px; "…by colour…" would be 231
    expect(item('g1').querySelector('.ag-doing')!.textContent).toBe('Sorting the spice rack by…')
    expect(item('g1').querySelector<HTMLElement>('.ag-doing')!.title).toBe('Sorting the spice rack by colour and name')
  })

  it('opens the session page from an item, and back names where it was', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(item('g1'))
    await settle()
    expect(document.getElementById('dashFocus')!.hidden).toBe(false)
    expect(document.querySelector('#dashFocus .sp-back-text')!.textContent).toBe('Home')
    document.querySelector<HTMLElement>('#dashFocus .sp-back')!.click()
    await settle()
    expect(document.activeElement).toBe(item('g1'))
  })

  // Three of the session page's cases live here, since only the strip opens a page from Plans,
  // under another project's filter or over Settings before release 4's launcher (S2, S4, S5)
  const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

  it('opened on Plans, the page names Plans, and Esc goes back there with focus on the item (S2, S5)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    item('g1').focus()
    click(item('g1'))
    await settle()
    expect(document.querySelector('.tab[data-tab="agents"]')!.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#dashFocus .sp-back-text')!.textContent).toBe('Plans')
    expect(document.querySelector('#dashFocus .sp-back')!.getAttribute('aria-label')).toBe('Back to Plans')
    escape()
    await settle()
    expect(document.getElementById('boards')!.hidden).toBe(false)
    expect(document.getElementById('dashFocus')!.hidden).toBe(true)
    expect(document.activeElement).toBe(item('g1'))
  })

  it('opened under another project’s filter, the page keeps its plan and outcomes, and the lens stays (S4)', async () => {
    db = freshDb()
    upsertBoard(db, {
      project: 'garden', stream: 'main', agent: 'claude-code', title: 'Spring plan', session: 'g1',
      rows: [{ label: 'Dig the beds', status: 'done', outcome: 'Beds dug' }, { label: 'Sow the seeds', status: 'partial' }],
    })
    work(db, 'g1', 'garden', 'Weeding the beds')
    const note = insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'note', title: 'Raked the paths', session: 'g1' })
    advanceClock()
    resolveItem(db, note, 'Paths raked')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    click(document.querySelector('#rail button.rail-tab[data-project="kitchen"]'))
    await settle()
    item('g1').focus()
    click(item('g1'))
    await settle()
    const page = document.getElementById('dashFocus')!
    expect(page.hidden).toBe(false)
    expect(page.querySelector('.dash-focus-plan-title')!.textContent).toBe('Spring plan')
    expect([...page.querySelectorAll('.dash-focus-outcome strong')].map((el) => el.textContent))
      .toEqual(expect.arrayContaining(['Raked the paths', 'Dig the beds']))
    expect(page.textContent).not.toContain('outside the current filters')
    expect(document.getElementById('projectChip')!.textContent).toContain('kitchen')
  })

  it('opened over Settings, closes Settings and goes back to the page beneath at its own scroll (S2)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    const scrolls: number[] = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((x: number, y: number) => { scrolls.push(y) }) as never)
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true })
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    // Settings' own scroll, which the page beneath must not take
    Object.defineProperty(window, 'scrollY', { value: 60, configurable: true })
    item('g1').focus()
    click(item('g1'))
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(true)
    expect(document.querySelector('#dashFocus .sp-back-text')!.textContent).toBe('Home')
    escape()
    await settle()
    expect(document.getElementById('dashboard')!.hidden).toBe(false)
    expect(scrolls.at(-1)).toBe(240)
  })
})
