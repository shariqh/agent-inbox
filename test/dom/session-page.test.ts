// @vitest-environment jsdom
// Release 5: a session opens as a page in Agents, and goes back to where it was opened (S1 to S10, K2, K3).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, upsertActivity } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, settle, showAgents, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })
const work = (d: Database.Database, session: string, project: string, doing: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing })
  recordActivityCall(d, session)
  advanceClock()
}
const esc = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
const page = () => document.getElementById('dashFocus') as HTMLElement
const openOf = (session: string) => document.querySelector<HTMLElement>(`[data-session-card="session:${session}"] [data-ah-action="open"]`)!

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
  })
})
