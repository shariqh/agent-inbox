// @vitest-environment jsdom
// Release 6, pull request 2: Home, one ask at a time. The queue as lines, the ask in front, the folds as
// footer lines, Priority, More, Enter in Home's reply field, row 1's height.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, listBoards, pinItem, replyItem, resolveItem, upsertActivity, upsertBoard } from '../../src/store.js'
import {
  advanceClock, attachStylesheet, bootApp, buttonLabelled, click, freshDb, frontId, holdPast, navigateToHash, pollTick, queueLines, row, settle,
  setViewport, showInbox, type, useDomTest, openPlan,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
function ask(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  return insertItem(d, { ...AGENT, kind: 'question', title, ...extra })
}
async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}
const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('the queue holds waiting asks only, one line each (L6, L19)', () => {
  it('draws a line as disc, title and age, with nothing else on it', async () => {
    db = freshDb()
    for (const title of ['Pick the orchard path', 'Name the kitchen release', 'Choose the garden bed']) ask(db, title)
    await home(db)
    const lines = queueLines()
    expect(lines).toHaveLength(3)
    for (const line of lines) {
      const l1 = line.querySelector(':scope > .nrow-l1')!
      expect(l1.querySelector('.nrow-primary .nrow-title')).not.toBeNull()
      expect(l1.querySelector('.nrow-meta .nrow-asked')).not.toBeNull()
      expect(l1.querySelector('.nrow-asked')!.hasAttribute('tabindex')).toBe(false)
      for (const gone of ['.nrow-glyph', '.nrow-owner', '.nrow-change', '.nrow-session', '.nrow-src', '.nrow-star', '.star-btn', '.nrow-dismiss', '.nrow-caret', '.nrow-wake', '.chip']) {
        expect(l1.querySelector(gone), gone).toBeNull()
      }
      expect(line.querySelector(':scope > .nrow-l2')).toBeNull()
      expect(line.hasAttribute('aria-label')).toBe(false)
      expect(line.hasAttribute('aria-expanded')).toBe(false)
    }
  })

  it('puts role="list" on .queue-list, whose lines are one roving tab stop at the front line', async () => {
    db = freshDb()
    for (const title of ['Pick the orchard path', 'Name the kitchen release', 'Choose the garden bed']) ask(db, title)
    await home(db)
    const list = document.querySelector('#needsYouList .queue-list')!
    expect(list.getAttribute('role')).toBe('list')
    expect(list.getAttribute('aria-label')).toBe('Items needing attention')
    expect(queueLines().every((line) => line.getAttribute('role') === 'listitem')).toBe(true)
    const front = frontId()
    expect(front).toBe(queueLines()[0]!.dataset.cardId)
    expect(queueLines().map((line) => line.tabIndex)).toEqual([0, -1, -1])
  })

  it('shows every waiting ask, with no "Show more" past ten', async () => {
    db = freshDb()
    for (let i = 1; i <= 12; i++) ask(db, `Orchard ask ${i}`)
    await home(db)
    expect(queueLines()).toHaveLength(12)
    expect(document.querySelector('#needsYouList .show-more')).toBeNull()
  })

  it('moves an answered ask out of the queue, under With the agent', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const answered = ask(db, 'Name the kitchen release')
    replyItem(db, answered, 'Call it Kitchen')
    await home(db)
    expect(queueLines().map((line) => line.dataset.cardId)).not.toContain(answered)
    const fold = document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer > details[data-deferred-fold="with-agent"]')!
    expect(fold.classList.contains('with-agent-fold')).toBe(true)
    expect(fold.querySelector(':scope > summary')!.textContent).toBe('With the agent · 1')
    expect(fold.querySelector(`.nrow[data-card-id="${answered}"]`)).not.toBeNull()
  })
})

describe('the queue head: the figure and Priority (L11, L12)', () => {
  const figure = () => document.getElementById('needsYouTitle')!
  const priority = () => document.getElementById('priorityMenu') as HTMLButtonElement
  const radio = (name: string, value: string) => document.querySelector<HTMLInputElement>(`#priorityPanel input[name="${name}"][value="${value}"]`)!

  it('counts the waiting asks in a fixed slot: 1 and 9', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db)
    expect(figure().classList.contains('queue-figure')).toBe(true)
    expect(figure().tabIndex).toBe(-1)
    expect(figure().textContent).toBe('1 waiting on you')
    for (let i = 2; i <= 9; i++) ask(db, `Orchard ask ${i}`)
    await pollTick()
    expect(figure().querySelector('.queue-count')!.textContent).toBe('9')
    expect(figure().querySelector('.queue-words')!.textContent).toBe('waiting on you')
  })

  it('shows 0 under a Show choice that empties the view', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { action_owner: 'task' })
    await home(db)
    click(priority())
    await settle()
    click(radio('queueShow', 'decision'))
    await settle()
    expect(figure().querySelector('.queue-count')!.textContent).toBe('0')
    expect(document.querySelector<HTMLElement>('#needsYouList .queue-head')!.hidden).toBe(false)
    expect(frontId()).toBeNull()
    // the rail's badge does not follow Show (L12: "the rail badge stays filter-blind")
    expect(document.querySelector('#rail .rail-tab[data-project="garden"] .rail-badge')?.textContent).toBe('1')
    expect(document.body.classList.contains('home-waits')).toBe(true)
    expect(document.body.classList.contains('ask-front')).toBe(false)
  })

  it('hides the head in calm, where nothing waits (W39)', async () => {
    db = freshDb()
    await home(db)
    expect(document.querySelector<HTMLElement>('#needsYouList .queue-head')!.hidden).toBe(true)
    expect(document.querySelector('#needsYouList .calm-panel')).not.toBeNull()
    expect(document.body.classList.contains('home-waits')).toBe(false)
  })

  it('opens one Priority panel of radios: Order and Show, one choice each, applied at once', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db)
    expect(priority().getAttribute('aria-haspopup')).toBe('dialog')
    expect(priority().getAttribute('aria-controls')).toBe('priorityPanel')
    expect(priority().getAttribute('aria-expanded')).toBe('false')
    expect(priority().textContent).toBe('Priority')
    click(priority())
    await settle()
    const panel = document.getElementById('priorityPanel')!
    expect(panel.hidden).toBe(false)
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-labelledby')).toBe('priorityMenu')
    expect(priority().getAttribute('aria-expanded')).toBe('true')
    expect([...panel.querySelectorAll('legend')].map((l) => l.textContent)).toEqual(['Order', 'Show'])
    expect([...panel.querySelectorAll<HTMLInputElement>('input[name="queueOrder"]')].map((r) => r.value)).toEqual(['priority', 'newest', 'oldest'])
    expect([...panel.querySelectorAll<HTMLInputElement>('input[name="queueShow"]')].map((r) => r.value)).toEqual(['all', 'decision', 'task', 'updates'])
    expect([...panel.querySelectorAll('label')].map((l) => l.textContent!.trim())).toEqual(['Priority', 'Newest', 'Oldest', 'All', 'Decisions', 'To do', 'Updates'])
    click(radio('queueShow', 'decision'))
    await settle()
    expect(priority().textContent).toBe('Priority · Decisions')
    expect(priority().classList.contains('on')).toBe(true)
    click(radio('queueShow', 'updates'))
    await settle()
    expect(radio('queueShow', 'decision').checked).toBe(false)
    expect(priority().textContent).toBe('Priority · Updates')
    click(radio('queueOrder', 'newest'))
    await settle()
    expect(priority().textContent).toBe('Newest · Updates')
    expect(document.getElementById('priorityPanel')!.hidden).toBe(false)
    expect(localStorage.getItem('agent-inbox-default-sort')).toBeNull()
  })

  it('keeps J, K and Esc inside the open panel; Escape closes it (focus back on the button), and so do a press outside and Tab out (K5, W70)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    advanceClock(1000)
    ask(db, 'Water the garden bed')
    await home(db)
    const front = frontId()
    click(priority()); await settle()
    radio('queueOrder', 'priority').focus()
    for (const k of ['j', 'k']) {
      const event = key(radio('queueOrder', 'priority'), k)
      await settle()
      expect(event.defaultPrevented, k).toBe(true)
      expect(document.getElementById('priorityPanel')!.hidden, k).toBe(false)
      expect(frontId(), k).toBe(front)
      expect(document.activeElement, k).toBe(radio('queueOrder', 'priority'))
    }
    key(radio('queueOrder', 'priority'), 'Escape')
    await settle()
    expect(document.getElementById('priorityPanel')!.hidden).toBe(true)
    expect(document.activeElement).toBe(priority())
    click(priority()); await settle()
    document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
    await settle()
    expect(document.getElementById('priorityPanel')!.hidden).toBe(true)
    click(priority()); await settle()
    // a press on a choice's words moves focus to no element in a browser (relatedTarget null): the panel stays for the click
    radio('queueOrder', 'priority').dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await settle()
    expect(document.getElementById('priorityPanel')!.hidden).toBe(false)
    radio('queueOrder', 'priority').dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: figure() }))
    await settle()
    expect(document.getElementById('priorityPanel')!.hidden).toBe(true)
    expect(priority().getAttribute('aria-expanded')).toBe('false')
  })

  it('has no Filter, Sort, Review queue or Handoffs control any more', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db)
    expect(document.getElementById('queueTools')).toBeNull()
    for (const gone of ['.queue-tools-toggle', '.queue-sort', '.queue-filter-group', '.triage-btn', '.relay-btn', '.triage-hold', '.tab-header', '.queue-title']) {
      expect(document.querySelector(`#needsYouList ${gone}`), gone).toBeNull()
    }
  })
})

describe('the ask in front (L13, L18)', () => {
  it('draws meta with "n of N", the title as its heading, and no × or old head', async () => {
    db = freshDb()
    for (const title of ['Pick the orchard path', 'Name the kitchen release', 'Choose the garden bed']) ask(db, title)
    await home(db)
    const c = card()!
    expect(c.getAttribute('role')).toBe('region')
    expect(c.getAttribute('aria-labelledby')).toBe('askTitle')
    const title = c.querySelector<HTMLElement>(':scope > h2.ask-title#askTitle')!
    expect(title.tabIndex).toBe(-1)
    expect(title.textContent!.trim()).toBe(row(frontId()!)!.querySelector('.nrow-title')!.textContent)
    expect(c.querySelector(':scope > .ask-meta .ask-pos')!.textContent).toBe('1 of 3')
    expect(c.querySelector(':scope > .ask-meta .ask-pos b')!.textContent).toBe('1')
    expect(c.querySelector('.nrow-card-close, .nrow-card-head')).toBeNull()
    expect([...c.children].map((el) => el.className.split(' ')[0])).toEqual(['ask-meta', 'ask-title', 'nrow-card-scroll', 'nrow-card-compose', 'ask-foot'])
  })

  it('names the agent in its top line as the strip and Agents do, "Claude Code" for claude-code (sketches 01, 22)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { agent: 'claude-code' })
    await home(db)
    const meta = card()!.querySelector(':scope > .ask-meta')!.textContent!
    expect(meta).toContain('Claude Code · Asked')
    expect(meta).not.toContain('claude-code')
  })

  it('gives the tiles in a row one height whatever detail each answer has, its detail in a row of its own', async () => {
    db = freshDb()
    ask(db, 'Which soil for the raised beds?', {
      options: [
        { label: 'Loam', recommended: true, detail: 'Drains well and holds nutrients. It costs more per bag than the compost mix does.' },
        { label: 'Wait for the compost mix from the farm at the far end of the lane' },
      ],
    })
    await home(db)
    attachStylesheet()
    // the sheet would stay for the tests after this one, whose layout reads assume none
    const sheet = document.head.lastElementChild
    onTestFinished(() => sheet?.remove())
    const options = [...card()!.querySelectorAll<HTMLElement>('.nrow-card-compose > .options > .option')]
    expect(options.map((o) => Boolean(o.querySelector(':scope > .opt-detail')))).toEqual([true, false])
    // each answer spans two of the grid's rows and takes them as its own: the tiles share the first row's height
    // and every detail sits in the second, so no tile is stretched to cover its neighbour's detail
    for (const option of options) {
      const style = getComputedStyle(option)
      expect(style.display, option.textContent!).toBe('grid')
      expect(style.getPropertyValue('grid-template-rows'), option.textContent!).toBe('subgrid')
      expect(style.getPropertyValue('grid-row'), option.textContent!).toBe('span 2')
    }
    // the long one-line name keeps clear of the ↵ a focused tile shows at its foot: the gap before the cap holds it
    const tile = options[1]!.querySelector<HTMLElement>(':scope > .opt-pill')!
    expect(tile.textContent!.length).toBeGreaterThan(60)
    expect(getComputedStyle(tile).getPropertyValue('column-gap')).toBe('calc(var(--sp-2) + var(--sp-4) + var(--sp-1))')
  })

  it('keeps the same ask in front through three polls that each bring a newer ask, under Newest (L9)', async () => {
    localStorage.setItem('agent-inbox-default-sort', 'newest')
    db = freshDb()
    ask(db, 'Pick the orchard path')
    advanceClock(1000)
    ask(db, 'Name the kitchen release')
    await home(db)
    const front = frontId()!
    expect(front).not.toBeNull()
    const focused = document.activeElement
    for (let i = 1; i <= 3; i++) {
      advanceClock(1000)
      ask(db, `Water the garden bed ${i}`)
      await pollTick()
      await settle()
      expect(frontId(), `poll ${i}`).toBe(front)
      expect(document.activeElement, `poll ${i}`).toBe(focused)
    }
    expect(queueLines()).toHaveLength(5)
    expect(row(front)!.tabIndex).toBe(0)
    expect(row(front)!.getAttribute('aria-current')).toBe('true')
  })

  it('marks a title past 90 characters long', async () => {
    db = freshDb()
    ask(db, 'Decide whether the orchard irrigation schedule moves to the early morning slot before the kitchen garden expands')
    await home(db)
    expect(card()!.querySelector('.ask-title')!.classList.contains('long')).toBe(true)
  })

  it('shows each tile’s first sentence, keeps the rest for Details and the description, and draws an empty ↵ cap', async () => {
    db = freshDb()
    ask(db, 'Choose the rollout', { options: [
      { label: 'Canary', detail: 'Check a small group first. Then widen to everyone.', recommended: true },
      { label: 'Full rollout', detail: 'Update every customer at once.' },
    ] })
    await home(db)
    const pills = [...card()!.querySelectorAll<HTMLButtonElement>('.opt-pill')]
    const details = [...card()!.querySelectorAll<HTMLElement>('.opt-detail')]
    expect(details[0]!.querySelector('.opt-first')!.textContent).toBe('Check a small group first.')
    expect(details[0]!.querySelector('.opt-rest')!.textContent).toBe('Then widen to everyone.')
    expect(details[0]!.querySelector('.opt-first > p')).not.toBeNull()
    expect(details[0]!.parentElement!.matches('.option')).toBe(true)
    expect(details[0]!.previousElementSibling!.matches('.opt-pill')).toBe(true)
    // keyboard-ui adds the tile's key after the description it finds (the ask in front's 1 to 4)
    expect(pills[0]!.getAttribute('aria-description')).toBe('Check a small group first. Then widen to everyone. Keyboard shortcut: 1.')
    expect(details[1]!.querySelector('.opt-rest')).toBeNull()
    expect(pills[1]!.getAttribute('aria-description')).toBe('Keyboard shortcut: 2.')
    expect(pills[0]!.querySelector('kbd.opt-enter[aria-hidden="true"]')!.textContent).toBe('')
    expect(buttonLabelled('Full rollout', card()!)).not.toBeNull()
  })

  it('opens Details from the foot, and has no Escape or × close on the line or card', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { detail: 'The north path floods.' })
    await home(db)
    const before = frontId()
    const details = card()!.querySelector<HTMLDetailsElement>('details.card-context#askDetails')!
    const button = card()!.querySelector<HTMLButtonElement>('.ask-foot > button.ask-details')!
    expect(button.textContent).toBe('Details')
    expect(button.dataset.shortcutId).toBe('details')
    expect(button.getAttribute('aria-controls')).toBe('askDetails')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    click(button); await settle()
    expect(card()!.querySelector<HTMLDetailsElement>('#askDetails')!.open).toBe(true)
    expect(card()!.querySelector('.ask-details')!.getAttribute('aria-expanded')).toBe('true')
    key(row(before!)!, 'Escape'); await settle()
    expect(frontId()).toBe(before)
    expect(details.isConnected || card() !== null).toBe(true)
  })

  it('ignores a pointer press on a new front ask’s tile within 400 ms, and takes one after (L18)', async () => {
    db = freshDb()
    // neither is recommended, so each pill's text is its label alone (a recommended pill adds "recommended")
    const id = ask(db, 'Choose the rollout', { options: [{ label: 'Canary' }, { label: 'Full rollout' }] })
    const bridge = await home(db)
    const pill = () => buttonLabelled('Canary', card()!)!
    pill().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    await settle()
    // ignored: no hold started under the Undo line (release 6, U3), and nothing sent
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    expect(bridge.posts.filter((p) => p.url.includes(`/api/items/${id}/reply`))).toHaveLength(0)
    advanceClock(400)
    pill().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    await settle()
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.includes(`/api/items/${id}/reply`))).toHaveLength(1)
  })

  it('a double-click on "I’ve done my part" marks only the first of two task steps (L18)', async () => {
    db = freshDb()
    upsertBoard(db, { ...AGENT, title: 'Spring plan', rows: [
      { label: 'Order seeds', status: 'blocked', next_step: 'Order the seeds.', action_owner: 'task' },
      { label: 'Water the beds', status: 'blocked', next_step: 'Water them at dawn.', action_owner: 'task' },
    ] })
    await home(db)
    const first = frontId()!
    const done = () => card()!.querySelector<HTMLElement>('[data-press-control="handled"]')!
    advanceClock(400)
    done().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    await settle()
    expect(frontId(), 'the next step came forward').not.toBe(first)
    const marked = document.querySelector('#undoLine .undo-words')!.textContent
    expect(marked).toMatch(/^Marked done · /)
    // the second click of the double-click lands on the next step's own button, inside the guard
    done().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
    await settle()
    expect(document.querySelector('#undoLine .undo-words')!.textContent, 'the line still names the first step').toBe(marked)
    expect(queueLines()).toHaveLength(1)
    await holdPast()
    expect(listBoards(db)[0]!.rows.filter((r) => r.handled_at !== null)).toHaveLength(1)
  })

  it('keeps the control that takes keyboard focus in view inside the answer area when the context editor comes in (L2, L3)', async () => {
    db = freshDb()
    ask(db, 'Which soil for the raised beds?', { options: [{ label: 'Loam' }, { label: 'Compost mix' }] })
    await home(db)
    const compose = () => card()!.querySelector<HTMLElement>('.nrow-card-compose')!
    const last = buttonLabelled('Compost mix', card()!)!
    expect(compose().contains(last)).toBe(true)
    // the card's height is fixed: once the editor is in, the answer area is 100 px high and this answer ends 40 px below it
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = this.matches('.nrow-card-compose') ? [400, 500] : this === last ? [492, 540] : [0, 0]
      return { x: 0, y: top, top, left: 0, right: 0, bottom, width: 0, height: bottom - top, toJSON: () => ({}) } as DOMRect
    })
    last.focus()
    expect(card()!.querySelector('.reply-context-row')!.classList.contains('shown')).toBe(true)
    expect(compose().scrollTop).toBe(40)
    // a control already in view moves nothing
    compose().scrollTop = 0
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = this.matches('.nrow-card-compose') ? [400, 500] : this === last ? [420, 468] : [0, 0]
      return { x: 0, y: top, top, left: 0, right: 0, bottom, width: 0, height: bottom - top, toJSON: () => ({}) } as DOMRect
    })
    last.blur()
    last.focus()
    expect(compose().scrollTop).toBe(0)
    // a control above the area, scrolled past: the area scrolls back up by the 20 px it starts above
    compose().scrollTop = 60
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = this.matches('.nrow-card-compose') ? [400, 500] : this === last ? [380, 428] : [0, 0]
      return { x: 0, y: top, top, left: 0, right: 0, bottom, width: 0, height: bottom - top, toJSON: () => ({}) } as DOMRect
    })
    last.blur()
    last.focus()
    expect(compose().scrollTop).toBe(40)
  })
})

describe('the footer lines (L7, L8)', () => {
  it('draws the folds under the queue as footer lines with counts, and the offline line under the list', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const pinned = ask(db, 'Name the kitchen release')
    pinItem(db, pinned, true)
    await home(db)
    const footer = document.querySelector('#needsYouList .queue > .queue-footer')!
    const later = footer.querySelector<HTMLDetailsElement>(':scope > details[data-deferred-fold]')!
    expect(later.querySelector(':scope > summary')!.textContent).toMatch(/^(Later · 1|pinned \(1\))$/)
    expect(later.querySelector(`.nrow[data-card-id="${pinned}"]`)!.getAttribute('role')).toBe('button')
    expect([...document.querySelector('#needsYouList .queue')!.children].map((el) => el.className.split(' ')[0]))
      .toEqual(['queue-head', 'queue-list', 'queue-footer'])
  })

  it('opens a fold line’s ask in front with no write, saying where it waits', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const pinned = ask(db, 'Name the kitchen release')
    pinItem(db, pinned, true)
    const bridge = await home(db)
    const fold = document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer > details[data-deferred-fold]')!
    fold.open = true
    fold.dispatchEvent(new window.Event('toggle'))
    await settle()
    const before = bridge.posts.length
    click(row(pinned)); await settle()
    expect(bridge.posts.length).toBe(before)
    expect(frontId()).toBe(pinned)
    expect(row(pinned)!.closest('.queue-footer')).not.toBeNull()
    const c = row(pinned)!.querySelector('.nrow-card')!
    expect(c.querySelector('.ask-pos')!.textContent).toBe('In Later · pinned')
    expect(buttonLabelled('Back to inbox', c)).not.toBeNull()
  })

  it('ends a With the agent line in the pickup words, and opens its card there with Change answer (L6, L8)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const answered = ask(db, 'Name the kitchen release')
    replyItem(db, answered, 'Call it Kitchen')
    await home(db)
    const fold = document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer > details[data-deferred-fold="with-agent"]')!
    fold.open = true
    fold.dispatchEvent(new window.Event('toggle'))
    await settle()
    expect(row(answered)!.querySelector('.nrow-l1 .nrow-asked')!.textContent).toBe('Answered')
    click(row(answered)); await settle()
    expect(frontId()).toBe(answered)
    const c = row(answered)!.querySelector('.nrow-card')!
    expect(c.querySelector('.ask-pos')!.textContent).toBe('With the agent')
    expect(buttonLabelled('Change answer', c)).not.toBeNull()
  })
})

describe('More (L14)', () => {
  const more = () => card()!.querySelector<HTMLDetailsElement>('.ask-foot > details.disposition-menu.ask-more')!
  const items = () => [...more().querySelectorAll<HTMLElement>('.disposition-actions > button, .disposition-actions > details > summary')]
    .filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.textContent!.trim())

  it('holds the ways to set aside, answer, note, resolve, dismiss and show, in order', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { options: [{ label: 'North' }, { label: 'South' }], session: 'orchard-1' })
    await home(db)
    expect(more().querySelector(':scope > summary')!.textContent).toBe('More')
    expect(more().querySelector<HTMLElement>(':scope > summary')!.dataset.shortcutId).toBe('more')
    click(more().querySelector(':scope > summary')); await settle()
    const shown = items()
    const order = ['Not now · 4h', 'Tomorrow', 'Next week', 'Pin for later', 'Needs clarification', 'Decline', 'Add a note', 'I’ll take a while', 'Resolve', 'Dismiss', 'Show on Agents']
    expect(shown.filter((label) => order.includes(label))).toEqual(order.filter((label) => shown.includes(label)))
    for (const label of ['Not now · 4h', 'Tomorrow', 'Next week', 'Needs clarification', 'Decline', 'Add a note', 'Resolve', 'Dismiss']) expect(shown, label).toContain(label)
    expect(card()!.querySelector('.nrow-card-compose .options > .disposition-menu')).toBeNull()
    expect(card()!.querySelector('.nrow-card-compose > .actions [data-press-control="resolve"]')).toBeNull()
    expect(more().querySelector('[data-note-item]')!.textContent).toBe('Add a note')
  })

  it('draws Add a note, Resolve and Dismiss as the rest of its items, not as the old action bar’s buttons', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { options: [{ label: 'North' }, { label: 'South' }] })
    await home(db)
    click(more().querySelector(':scope > summary')); await settle()
    const buttons = [...more().querySelectorAll<HTMLElement>(':scope > .disposition-actions > button')]
    for (const label of ['Add a note', 'Resolve', 'Dismiss']) expect(buttons.map((b) => b.textContent), label).toContain(label)
    expect(buttons.filter((b) => !b.classList.contains('disposition-btn')).map((b) => b.textContent)).toEqual([])
  })

  it('stays closed when a frame lands between the press that closes it and its toggle event (L10, L14)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?')
    await home(db)
    click(more().querySelector(':scope > summary')); await settle()
    expect(more().open).toBe(true)
    // the pointer over the queue through a poll that brings an ask: the list waits, and draws when the pointer leaves (L10)
    queueLines()[1]!.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    ask(db, 'Sweep the kitchen floor?')
    await pollTick(); await settle()
    expect(more().open).toBe(true)
    // the press that closes More, then, a task later, the pointer leaving the list: its frame lands before the browser's
    // toggle event, which comes a task after the press
    click(more().querySelector(':scope > summary'))
    await Promise.resolve()
    document.getElementById('needsYouList')!.dispatchEvent(new window.PointerEvent('pointerleave'))
    expect(queueLines().map((line) => line.querySelector('.nrow-title')!.textContent)).toContain('Sweep the kitchen floor?')
    expect(card()!.querySelector('details.ask-more[open]')).toBeNull()
    await settle()
    expect(card()!.querySelector('details.ask-more[open]')).toBeNull()
  })

  it('keeps its list’s scroll, its open state and focus through a frame, so the item under the pointer stays', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { options: [{ label: 'North' }, { label: 'South' }] })
    await home(db)
    click(more().querySelector(':scope > summary')); await settle()
    const list = () => more().querySelector<HTMLElement>(':scope > .disposition-actions')!
    // jsdom lays nothing out: More's items stand 44 px apart in a list that shows four, moved by its own scrollTop
    const ITEM = 44
    const at = (y: number): string => {
      const shown = [...list().querySelectorAll<HTMLElement>(':scope > button, :scope > details > summary')]
        .filter((el) => getComputedStyle(el).display !== 'none')
      return shown[Math.floor((y + list().scrollTop) / ITEM)]?.textContent!.trim() ?? ''
    }
    const before = list()
    const dismiss = buttonLabelled('Dismiss', before)!
    const shown = [...before.querySelectorAll<HTMLElement>(':scope > button, :scope > details > summary')]
      .filter((el) => getComputedStyle(el).display !== 'none')
    // scrolled so Dismiss is the last of the four in sight, as scrollIntoView leaves it, and focused there
    before.scrollTop = (shown.indexOf(dismiss) - 3) * ITEM
    dismiss.focus()
    const point = 3 * ITEM + ITEM / 2
    expect(at(point)).toBe('Dismiss')
    ask(db, 'Water the garden today?')
    await pollTick(); await settle()
    expect(list()).not.toBe(before)
    expect(more().open).toBe(true)
    expect(list().scrollTop).toBe(before.scrollTop)
    expect(at(point)).toBe('Dismiss')
    expect(document.activeElement?.textContent).toBe('Dismiss')
    expect(more().contains(document.activeElement)).toBe(true)
  })

  it('makes a hand-off’s primary "I’ve done my part", keeping its press name', async () => {
    db = freshDb()
    // a hand-off is a done item with a next step (src/store.ts isHandoffInput)
    insertItem(db, { ...AGENT, kind: 'done', title: 'Water the kitchen herbs', next_step: 'Water the kitchen herbs' })
    await home(db)
    const primary = card()!.querySelector<HTMLButtonElement>('.nrow-card-compose > .reply-row > button[data-press-control="acknowledge"]')!
    expect(primary.textContent).toBe('I’ve done my part')
    expect(buttonLabelled('Acknowledge', card()!)).toBeNull()
    expect(buttonLabelled('Snooze or pin', card()!)).toBeNull()
  })

  it('sends Dismiss after its 5 s hold under the Undo line (U10, U3)', async () => {
    db = freshDb()
    const id = ask(db, 'Pick the orchard path')
    const bridge = await home(db)
    click(more().querySelector(':scope > summary')); await settle()
    click(buttonLabelled('Dismiss', more())); await settle()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toHaveLength(0)
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toHaveLength(1)
    expect(document.querySelector('.staged, .nrow-star')).toBeNull()
  })
})

describe('Enter sends in Home’s reply field (K2)', () => {
  const field = () => card()!.querySelector<HTMLTextAreaElement>('textarea.reply-input:not(.reply-context-input)')!
  const replies = (bridge: { posts: { url: string }[] }, id: string) => bridge.posts.filter((p) => p.url === `/api/items/${id}/reply`).length

  it('sends on Enter, keeps a new line on Shift-Enter, and ignores Enter while composing or with an empty field', async () => {
    db = freshDb()
    const id = ask(db, 'Name the kitchen release')
    const bridge = await home(db)
    expect(field().getAttribute('aria-keyshortcuts')).toBe('Enter')
    const empty = key(field(), 'Enter')
    expect(empty.defaultPrevented).toBe(true)
    await settle()
    expect(replies(bridge, id)).toBe(0)
    type(field(), 'Call it Orchard')
    const shift = key(field(), 'Enter', { shiftKey: true })
    expect(shift.defaultPrevented).toBe(false)
    const composing = key(field(), 'Enter', { isComposing: true })
    expect(composing.defaultPrevented).toBe(false)
    await settle()
    expect(replies(bridge, id)).toBe(0)
    key(field(), 'Enter')
    await settle()
    await holdPast()
    expect(replies(bridge, id)).toBe(1)
  })

  it('marks Home’s Send with the send key, and keeps ⌘Enter working', async () => {
    db = freshDb()
    const id = ask(db, 'Name the kitchen release')
    const bridge = await home(db)
    const send = [...card()!.querySelectorAll<HTMLButtonElement>('.reply-row button')].find((b) => b.textContent === 'Send')!
    expect(send.dataset.shortcutId).toBe('send')
    type(field(), 'Call it Orchard')
    key(field(), 'Enter', { metaKey: true })
    await settle()
    await holdPast()
    expect(replies(bridge, id)).toBe(1)
  })

  it('leaves Enter a new line in the context editor', async () => {
    db = freshDb()
    ask(db, 'Name the kitchen release')
    await home(db)
    const context = card()!.querySelector<HTMLTextAreaElement>('textarea.reply-context-input')
    expect(context).not.toBeNull()
    expect(key(context!, 'Enter').defaultPrevented).toBe(false)
  })
})

describe('Enter outside Home (K2)', () => {
  it('keeps a new line in an ask’s reply field on the session page, and sends there on Ctrl-Enter', async () => {
    db = freshDb()
    upsertActivity(db, { ...AGENT, session: 'orchard-1', doing: 'Pruning the pear trees', idle: false } as never)
    const id = ask(db, 'Name the kitchen release', { session: 'orchard-1' })
    const bridge = await home(db)
    click([...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === 'session:orchard-1')!.querySelector('.sc-doing'))
    await settle()
    const field = () => document.querySelector<HTMLTextAreaElement>(`#dashFocus [data-panel-ask="${id}"] .reply-input:not(.reply-context-input)`)
    expect(field()).not.toBeNull()
    expect(field()!.getAttribute('aria-keyshortcuts')).toBe('Control+Enter Meta+Enter')
    type(field()!, 'Call it Orchard')
    expect(key(field()!, 'Enter').defaultPrevented).toBe(false)
    await settle()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/reply`)).toHaveLength(0)
    key(field()!, 'Enter', { ctrlKey: true })
    await settle()
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/reply`)).toHaveLength(1)
  })

  it('keeps a new line in a plan step’s reply field on the Plans page, and sends there on Ctrl-Enter', async () => {
    db = freshDb()
    upsertBoard(db, { ...AGENT, title: 'Kitchen launch', rows: [{ label: 'Pick the region', status: 'blocked' }] })
    const bridge = await home(db)
    click(document.querySelector('.tab[data-tab="boards"]')); await settle()
    expect(listBoards(db)[0]!.rows).toHaveLength(1)
    // the plan's page opens on the step that waits on the reader
    await openPlan('Kitchen launch')
    const field = document.querySelector<HTMLTextAreaElement>('#boards .row-panel .reply-input')
    expect(field).not.toBeNull()
    expect(key(field!, 'Enter').defaultPrevented).toBe(false)
    type(field!, 'The north region')
    key(field!, 'Enter', { ctrlKey: true })
    await settle()
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.endsWith('/annotate'))).toHaveLength(1)
  })
})

describe('row 1’s height (L2, L3) and the fold class (L4)', () => {
  const height = () => document.getElementById('needsYouList')!.style.getPropertyValue('--home-ask-h')
  function sizes(tall: Record<string, number>) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const title = this.closest('#askMeasure') && this.matches('.nrow-card') ? this.querySelector('.ask-title')?.textContent?.trim() ?? '' : ''
      const h = tall[title] ?? 0
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h, toJSON: () => ({}) } as DOMRect
    })
  }

  it('is the tallest waiting ask’s card, capped by the room, and a poll never changes it', async () => {
    db = freshDb()
    ask(db, 'Short'); ask(db, 'Tall'); ask(db, 'Middle')
    sizes({ Short: 120, Tall: 300, Middle: 200 })
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
    await home(db)
    expect(height()).toBe('300px')
    expect(document.getElementById('askMeasure')!.children).toHaveLength(0)
    sizes({ Short: 120, Tall: 500, Middle: 200 })
    await pollTick()
    expect(height()).toBe('300px')
    window.dispatchEvent(new window.Event('resize'))
    await settle()
    expect(height()).toBe('500px')
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true })
    window.dispatchEvent(new window.Event('resize'))
    await settle()
    expect(height()).toBe('400px')
    // useDomTest resets the width only; put jsdom's default height back for the tests after this one
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
  })

  it('is measured when calm Home gains an ask and on coming back to Home, never on a poll alone', async () => {
    db = freshDb()
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
    const first = ask(db, 'Water the garden today?')
    sizes({ 'Water the garden today?': 200 })
    await home(db)
    expect(height()).toBe('200px')
    // Home goes calm, then gains an ask: a poll measures then, and only then
    resolveItem(db, first)
    await pollTick(); await settle()
    expect(frontId()).toBeNull()
    sizes({ 'Pick the orchard path': 250 })
    ask(db, 'Pick the orchard path')
    await pollTick(); await settle()
    expect(height()).toBe('250px')
    sizes({ 'Pick the orchard path': 350 })
    await pollTick(); await settle()
    expect(height()).toBe('250px')
    click(document.querySelector('.tab[data-tab="boards"]')); await settle()
    await showInbox()
    expect(height()).toBe('350px')
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
  })

  it('sets body.home-one-line at 1180 and below, and not at 1181', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db, 1180)
    expect(document.body.classList.contains('home-one-line')).toBe(true)
    expect([...document.querySelectorAll('#needsYouList > .queue-compact > span')].map((s) => s.textContent)).toEqual(['1 in the queue', 'J next', 'K back'])
    setViewport(1181)
    window.dispatchEvent(new window.Event('resize'))
    await settle()
    expect(document.body.classList.contains('home-one-line')).toBe(false)
  })

  it('writes the waiting count into the narrow line when the line is built, before any later paint', async () => {
    db = freshDb()
    for (const title of ['Pick the orchard path', 'Name the kitchen release', 'Choose the garden bed']) ask(db, title)
    setViewport(1000)
    await bootApp(db)
    expect(document.querySelector('#needsYouList > .queue-compact > span')?.textContent).toBe('3 in the queue')
  })
})

describe('the guide sheet beside Home (W4)', () => {
  it('folds Home while the side sheet leaves it 1180 px or less, and unfolds when it closes', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db, 1500)
    expect(document.body.classList.contains('home-one-line')).toBe(false)
    // jsdom lays nothing out: main's padding is what the stylesheet gives it while the side sheet is open
    const real = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo)
      const open = el.matches('main') && document.getElementById('guideSheet')?.hidden === false
      return open ? ({ ...style, paddingLeft: '24px', paddingRight: '444px' } as CSSStyleDeclaration) : style
    })
    document.getElementById('guideSheet')!.hidden = false
    await settle()
    expect(document.body.classList.contains('home-one-line')).toBe(true)
    document.getElementById('guideSheet')!.hidden = true
    await settle()
    expect(document.body.classList.contains('home-one-line')).toBe(false)
    // wide enough beside the sheet: no fold
    setViewport(1700)
    window.dispatchEvent(new window.Event('resize'))
    document.getElementById('guideSheet')!.hidden = false
    await settle()
    expect(document.body.classList.contains('home-one-line')).toBe(false)
  })
})

describe('the inspector’s width is retired (L15)', () => {
  it('removes the stored width at boot and draws no resize handle', async () => {
    localStorage.setItem('agent-inbox-inspector-width', '700')
    db = freshDb()
    ask(db, 'Pick the orchard path')
    await home(db)
    expect(localStorage.getItem('agent-inbox-inspector-width')).toBeNull()
    expect(document.documentElement.style.getPropertyValue('--inspector-width')).toBe('')
  })
})

describe('the ask in front stays (L9, L10)', () => {
  it('keeps the ask on a click on its card’s text at 1000 px', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { detail: 'The old path floods in spring.' })
    ask(db, 'Water the garden today?')
    await home(db, 1000)
    const front = frontId()
    click(card()!.querySelector('.ask-title'))
    click(card()!.querySelector('.nrow-card-scroll'))
    await settle()
    expect(frontId()).toBe(front)
    expect(document.body.classList.contains('ask-front')).toBe(true)
  })

  it('brings a line’s ask forward on a click, with the fade and focus on its title', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?')
    await home(db)
    const second = queueLines()[1]!
    click(second.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(second.dataset.cardId)
    expect(card()!.classList.contains('enter')).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
  })

  it('brings the first ask forward when a fold whose ask is in front closes, moving no focus', async () => {
    db = freshDb()
    const answered = ask(db, 'Paint the gate green?')
    replyItem(db, answered, 'Yes')
    ask(db, 'Pick the orchard path')
    await home(db)
    // a render replaces the fold element, so it is found afresh each time
    const fold = () => document.querySelector<HTMLDetailsElement>('#needsYouList details[data-deferred-fold="with-agent"]')!
    click(fold().querySelector('summary')); await settle()
    click(fold().querySelector(`.nrow[data-card-id="${answered}"] .nrow-title`)); await settle()
    expect(frontId()).toBe(answered)
    // a press on a summary focuses it, as a browser does
    fold().querySelector<HTMLElement>('summary')!.focus()
    const before = document.activeElement
    click(fold().querySelector('summary')); await settle()
    expect(frontId()).toBe(queueLines()[0]!.dataset.cardId)
    expect(document.activeElement).toBe(before)
  })

  it('leaves the queue alone under the pointer through a poll, and draws it on leave (L10)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?'); ask(db, 'Sweep the kitchen floor?')
    await home(db)
    const [first, second, third] = queueLines().map((line) => line.dataset.cardId!)
    queueLines()[1]!.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    ask(db, 'Mend the kitchen shelf?')
    resolveItem(db, third!)
    await pollTick(); await settle()
    // an arrival and a departure made elsewhere both wait while the pointer is over the queue
    expect(queueLines().map((line) => line.dataset.cardId)).toEqual([first, second, third])
    document.getElementById('needsYouList')!.dispatchEvent(new window.PointerEvent('pointerleave'))
    await settle()
    expect(queueLines().map((line) => line.dataset.cardId)).not.toContain(third)
    expect(queueLines().map((line) => line.querySelector('.nrow-title')!.textContent)).toContain('Mend the kitchen shelf?')
  })

  it('applies the person’s own handling at once while the pointer is over the queue (L10)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?'); ask(db, 'Sweep the kitchen floor?')
    await home(db)
    const [first, second] = queueLines().map((line) => line.dataset.cardId!)
    queueLines()[1]!.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    click(card()!.querySelector('.ask-more > summary')); await settle()
    click(buttonLabelled('Dismiss', card()!.querySelector('.ask-more')!)); await settle()
    expect(frontId()).toBe(second)
    expect(queueLines().map((line) => line.dataset.cardId)).not.toContain(first)
  })

  it('keeps the queue’s own scroll through a click on a line, a poll and a poll under the pointer (L7, L10)', async () => {
    db = freshDb()
    for (let i = 1; i <= 20; i++) ask(db, `Orchard ask ${i}`)
    await home(db)
    const list = () => document.querySelector<HTMLElement>('#needsYouList .queue-list')!
    list().scrollTop = 300
    click(queueLines()[15]!.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(queueLines()[15]!.dataset.cardId)
    expect(list().scrollTop).toBe(300)
    ask(db, 'Mend the kitchen shelf?')
    await pollTick(); await settle()
    expect(queueLines()).toHaveLength(21)
    expect(list().scrollTop).toBe(300)
    // under the pointer the list stays in the page: taking a box out and back drops its offset in a browser
    const kept = list()
    const removed: Node[] = []
    const watch = new MutationObserver((records) => { for (const r of records) removed.push(...r.removedNodes) })
    watch.observe(document.querySelector('#needsYouList .queue')!, { childList: true })
    queueLines()[16]!.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    ask(db, 'Sweep the kitchen floor?')
    await pollTick(); await settle()
    watch.disconnect()
    expect(list()).toBe(kept)
    expect(removed).not.toContain(kept)
    expect(list().scrollTop).toBe(300)
  })

  it('scrolls a line brought forward into the queue’s own box when it sits below the shown lines', async () => {
    db = freshDb()
    for (let i = 1; i <= 20; i++) ask(db, `Orchard ask ${i}`)
    await home(db)
    const target = queueLines()[15]!.dataset.cardId!
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = this.matches('.queue-list') ? [0, 100] : this.dataset.cardId === target && this.matches('.queue-list > .nrow') ? [150, 186] : [0, 0]
      return { x: 0, y: top, top, left: 0, right: 0, bottom, width: 0, height: bottom - top, toJSON: () => ({}) } as DOMRect
    })
    const list = () => document.querySelector<HTMLElement>('#needsYouList .queue-list')!
    list().scrollTop = 40
    click(row(target)!.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(target)
    expect(list().scrollTop).toBe(126)
  })

  it('brings an ask forward from a link to it, focus on its title (focusItem, L9)', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?')
    await home(db)
    const second = queueLines()[1]!.dataset.cardId!
    navigateToHash(`#item/${second}`)
    await settle()
    expect(frontId()).toBe(second)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
  })

  it('takes a new ask in front on calm Home only once the lanes are not in use (L10)', async () => {
    db = freshDb()
    upsertActivity(db, { session: 's1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Weeding the beds', host: 'claude-code' } as never)
    await home(db)
    expect(frontId()).toBeNull()
    document.querySelector<HTMLElement>('#dashboard [data-session-card]')!.focus()
    ask(db, 'Pick the orchard path')
    await pollTick(); await settle()
    expect(frontId()).toBeNull()
    ;(document.activeElement as HTMLElement).blur()
    await pollTick(); await settle()
    expect(frontId()).toBe(queueLines()[0]!.dataset.cardId)
    expect(document.body.classList.contains('ask-front')).toBe(true)
  })
})
