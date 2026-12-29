// @vitest-environment jsdom
// Release 5: a session opens as a page in Agents, and goes back to where it was opened (S1 to S10, K2, K3).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, setActivityPlace, upsertActivity, upsertBoard } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, settle, showAgents, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks(); Reflect.deleteProperty(window, 'agentInboxDesk') })
const work = (d: Database.Database, session: string, project: string, doing: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing })
  recordActivityCall(d, session)
  advanceClock()
}
const esc = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
const page = () => document.getElementById('dashFocus') as HTMLElement
const openOf = (session: string) => document.querySelector<HTMLElement>(`[data-session-card="session:${session}"] [data-ah-action="open"]`)!
const stripItem = (session: string) => document.querySelector<HTMLElement>(`#agentSlot .ag[data-strip-session="${session}"]`)!
// the hub's page shown from another Mac, where Open desk is offered, so a page's "…" has something to show
function hubDesk() {
  const state = { mode: 'hub', label: 'studio', state: 'online', version: '2.13.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: {
      available: vi.fn(async () => ({ open: true })),
      open: vi.fn(async () => ({ ok: true })),
      connection: vi.fn(async () => state),
      onConnection: vi.fn(() => () => {}),
    },
  })
}

describe('the session page (release 5)', () => {
  it('opens from a card on Home in Agents, and Esc goes back with the scroll and the focus', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    const scrolls: number[] = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((x: number, y: number) => { scrolls.push(y) }) as never)
    Object.defineProperty(window, 'scrollY', { value: 120, configurable: true })
    openOf('g1').focus()
    click(openOf('g1'))
    await settle()
    expect(document.querySelector('.tab[data-tab="agents"]')!.getAttribute('aria-selected')).toBe('true')
    expect(page().hidden).toBe(false)
    expect(page().closest('#agents')).not.toBeNull()
    expect(document.querySelector<HTMLElement>('#agents .agents-page')!.hidden).toBe(true)
    expect(document.getElementById('dashFocusTitle')!.textContent).toBe('Weeding the beds')
    // project · branch: the fixture's stream is its branch
    expect(page().querySelector('.sp-where-text')!.textContent).toBe('garden · main')
    expect(page().querySelector('.sp-back')!.textContent).toBe('Home')
    expect(page().querySelector('.sp-back')!.getAttribute('aria-label')).toBe('Back to Home')
    expect(page().querySelector('.dash-focus-doing')).toBeNull()
    expect(document.activeElement?.id).toBe('dashFocusTitle')
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    esc()
    await settle()
    expect(document.getElementById('dashboard')!.hidden).toBe(false)
    expect(page().hidden).toBe(true)
    expect(scrolls.at(-1)).toBe(120)
    expect(document.activeElement).toBe(openOf('g1'))
  })

  it('carries the Esc key hint on its back button once it opens (C62 PA-5)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(openOf('g1'))
    await settle()
    await settle()
    const back = page().querySelector<HTMLElement>('.sp-back')!
    expect(page().hidden).toBe(false)
    expect(back.getAttribute('data-shortcut')).toBe('Esc')
    expect(back.getAttribute('aria-keyshortcuts')).toBe('Escape')
  })

  it('opened on Agents, it names Agents, and the back button goes there', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    await showAgents()
    click(openOf('g1'))
    await settle()
    expect(page().querySelector('.sp-back-text')!.textContent).toBe('Agents')
    click(page().querySelector('.sp-back'))
    await settle()
    expect(document.querySelector<HTMLElement>('#agents .agents-page')!.hidden).toBe(false)
    expect(page().hidden).toBe(true)
  })

  it('closes quietly on any other tab; choosing Agents shows the Agents page', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(openOf('g1'))
    await settle()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    expect(page().hidden).toBe(true)
    click(document.querySelector('.tab[data-tab="agents"]'))
    await settle()
    expect(document.querySelector<HTMLElement>('#agents .agents-page')!.hidden).toBe(false)
    expect(page().hidden).toBe(true)
    // one aside, mounted once after the Agents page, however often the tabs change
    expect(document.querySelectorAll('#dashFocus')).toHaveLength(1)
    expect(document.querySelector('#agents .agents-page')!.nextElementSibling).toBe(page())
  })

  it('opened from a card’s Open or by Enter on the card, lands on its first ask (K3)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Which soil for the raised beds?', session: 'g1' })
    advanceClock()
    await bootApp(db)
    // the landing moves focus only in a window that has it
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    openOf('g1').focus()
    click(openOf('g1'))
    await settle()
    expect(page().hidden).toBe(false)
    expect(document.activeElement?.closest('[data-panel-ask]')).not.toBeNull()
    click(page().querySelector('.sp-back'))
    await settle()
    const card = document.querySelector<HTMLElement>('[data-session-card="session:g1"]')!
    card.focus()
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(page().hidden).toBe(false)
    expect(document.activeElement?.closest('[data-panel-ask]')).not.toBeNull()
  })

  it('lands on its first ask, and an ask row’s Show on Agents keeps the lens (K3, S4)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Which soil for the raised beds?', session: 'g1' })
    advanceClock()
    await bootApp(db)
    click(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
    await settle()
    click(document.querySelector('.nrow-show-agents'))
    await settle()
    expect(page().hidden).toBe(false)
    expect(document.activeElement?.closest('[data-panel-ask]')).not.toBeNull()
    expect(document.getElementById('projectChip')!.textContent).toContain('garden')
    expect(page().textContent).not.toContain('outside the current filters')
  })

  it('shows the facts as rows, and the plan as a figure', async () => {
    db = freshDb()
    upsertBoard(db, {
      project: 'garden', stream: 'main', agent: 'claude-code', title: 'Spring plan', session: 'g1',
      rows: [{ label: 'Dig the beds', status: 'done', outcome: 'Beds dug' }, { label: 'Sow the seeds', status: 'partial' }],
    })
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(openOf('g1'))
    await settle()
    const facts = [...page().querySelectorAll('.sp-facts .sp-fact')].map((row) => row.querySelector('dt')!.textContent)
    expect(facts[0]).toBe('Agent')
    expect(facts).toContain('Last seen')
    expect(page().querySelector('.sp-columns > .sp-main')).not.toBeNull()
    expect(page().querySelector('.sp-columns > .sp-side .sp-facts')).not.toBeNull()
    expect(page().querySelector<HTMLElement>('.sp-more')!.hidden).toBe(true)
    // S7: the plan's figure, "n" and "of m done", in place of "n/m done"
    expect(page().querySelector('.sp-plan-n')!.textContent).toBe('1')
    expect(page().querySelector('.sp-plan-u')!.textContent).toBe('of 2 done')
    expect(page().querySelector('.dash-focus-plan-count')).toBeNull()
  })

  it('draws the message box with the same rule as Resume and send: every selector of that rule finds its part', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(openOf('g1'))
    await settle()
    const message = page().querySelector<HTMLElement>('.dash-focus-message')!
    expect(message.hidden).toBe(false)
    // jsdom draws no stylesheet, so the rule is read from the source and each of its selectors matched against the page
    const css = readFileSync(resolve(import.meta.dirname, '..', '..', 'public', 'style.css'), 'utf8')
    const band = [...css.matchAll(/(?:^|\n)([^{}\n]*\.sp-resume)\s*\{([^}]*)\}/g)].find((m) => m[1]!.includes('.sp-main > .dash-focus-message'))
    expect(band).toBeDefined()
    const selectors = band![1]!.split(',').map((part) => part.trim())
    expect(selectors).toHaveLength(2)
    const parts = selectors.map((selector) => [...document.querySelectorAll(selector)].filter((el) => page().contains(el)))
    expect(parts[0]).toEqual([message])
    expect(parts[1]).toEqual([page().querySelector('.sp-resume')])
  })

  it("the session page's message and resume parts sit on the page, not on a band", () => {
    // jsdom draws no stylesheet, so the rule is read from the source
    const css = readFileSync(resolve(import.meta.dirname, '..', '..', 'public', 'style.css'), 'utf8')
    const rule = [...css.matchAll(/(?:^|\n)([^{}\n]*\.sp-resume)\s*\{([^}]*)\}/g)].find((m) => m[1]!.includes('.sp-main > .dash-focus-message'))
    expect(rule).toBeDefined()
    const declarations = rule![2]!
    expect(declarations).not.toMatch(/background/)
    const padding = declarations.match(/(?:^|[;\s])padding:\s*([^;]+);/)![1]!.trim().split(/\s+/)
    // padding: top right bottom: the sides are 0, so the parts sit flush with the column
    expect(padding).toEqual(['var(--sp-2)', '0', 'var(--sp-3)'])
  })

  it('stays open through Settings opened and closed over it, still going back where it came from (C2)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(openOf('g1'))
    await settle()
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(true)
    expect(page().hidden).toBe(false)
    expect(page().closest('[hidden]')).toBeNull()
    expect(document.querySelector<HTMLElement>('#agents .agents-page')!.hidden).toBe(true)
    expect(page().querySelector('.sp-back-text')!.textContent).toBe('Home')
  })

  it('opened again while open, keeps the first origin and closes "…" (S2, S8)', async () => {
    db = freshDb()
    for (const [session, project, doing] of [['g1', 'garden', 'Weeding the beds'], ['k1', 'kitchen', 'Sorting the spice rack']]) {
      upsertActivity(db, { session: session!, project: project!, stream: 'main', agent: 'claude-code', doing: doing!, machine: 'hub', pane: '%3' })
      recordActivityCall(db, session!)
      setActivityPlace(db, session!, { desk: 'api', remote_session: 'session_abc123' })
      advanceClock()
    }
    hubDesk()
    await bootApp(db)
    openOf('g1').focus()
    click(openOf('g1'))
    await settle()
    const more = page().querySelector<HTMLElement>('.sp-more')!
    expect(more.hidden).toBe(false)
    click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    stripItem('k1').focus()
    click(stripItem('k1'))
    await settle()
    expect(page().dataset.session).toBe('k1')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById('dashFocusMore')!.hidden).toBe(true)
    expect(page().querySelector('.sp-back-text')!.textContent).toBe('Home')
    page().querySelector<HTMLElement>('.sp-back')!.focus()
    esc()
    await settle()
    expect(document.getElementById('dashboard')!.hidden).toBe(false)
    expect(document.activeElement).toBe(openOf('g1'))
  })

  it('shows Show on Agents for an ask whose session runs outside the lens, and opens its page with the lens kept (S4)', async () => {
    db = freshDb()
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    // filed in garden by a session that runs in kitchen
    insertItem(db, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: 'Which soil for the raised beds?', session: 'k1' })
    advanceClock()
    await bootApp(db)
    click(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
    await settle()
    expect(document.querySelector('[data-session-card="session:k1"]')).toBeNull()
    click(document.querySelector('.nrow-show-agents'))
    await settle()
    expect(page().hidden).toBe(false)
    expect(page().dataset.session).toBe('k1')
    expect(document.getElementById('projectChip')!.textContent).toContain('garden')
  })
})
