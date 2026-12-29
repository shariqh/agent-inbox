// @vitest-environment jsdom
// UX pass, slice 2: one Home. The Inbox page folded into the Dashboard: the list
// of asks and the opened ask live on Home, the ask in front; the Needs you lane,
// the lane chips and the Inbox tab are gone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getItem, insertItem, listBoards, recordActivityCall, replyItem, resolveItem, snoozeItem, upsertActivity, upsertBoard, upsertPerson } from '../../src/store.js'
import { installAgentsHome } from '../../public/agents-home.js'
import {
  advanceClock, answerInput, badgeCount, bootApp, buttonLabelled, changedPollTick, click, collapseRow, freshDb, navigateToHash, openOnFind, pollTick, row, rows,
  searchFor, sendButton, settle, setViewport, showInbox, T0, tabCount, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
beforeEach(() => {
  vi.stubGlobal('location', { hash: '', reload: vi.fn() })
})
afterEach(() => {
  db?.close()
  db = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AGENT = { project: 'atlas', stream: 'main', agent: 'copilot' } as const

function question(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  advanceClock()
  return insertItem(d, { ...AGENT, kind: 'question', title, ...extra })
}

function blockedRow(d: Database.Database, label: string, extra: Record<string, unknown> = {}, board: Record<string, unknown> = {}): string {
  advanceClock()
  upsertBoard(d, {
    ...AGENT, title: `Plan for ${label}`, ...board,
    rows: [{ label, status: 'blocked', note: `${label} is ready.`, next_step: `Do ${label}.`, action_owner: 'task', impact: 'Unblocks it.', ...extra }],
  })
  return listBoards(d).find((b) => b.title === `Plan for ${label}`)!.rows[0]!.id
}

const live = (d: Database.Database, session: string, extra: Record<string, unknown> = {}) =>
  upsertActivity(d, { ...AGENT, session, doing: 'Working on it', idle: false, ...extra })
const idle = (d: Database.Database, session: string, extra: Record<string, unknown> = {}) =>
  upsertActivity(d, { ...AGENT, session, doing: 'open', idle: true, ...extra })

const sessionCard = (key: string) => [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === key) ?? null
const panel = () => document.querySelector<HTMLElement>('#dashboard .dash-focus')!
const shown = (id: string) => !document.getElementById(id)?.hidden
const openIds = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-open="1"]')].map((el) => el.dataset.cardId)
const key = (target: Element, name: string) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

describe('the ask and the session panel (moved from the Needs you lane tests)', () => {
  it('an answered ask keeps its row and its open card, and closing it stays on Home', async () => {
    db = freshDb()
    const id = question(db, 'Answer me')
    question(db, 'Keep the list open')
    await bootApp(db)
    click(row(id))
    await settle()
    type(answerInput(id), 'Done')
    click(sendButton(id))
    await settle()
    expect(getItem(db, id)?.reply).toBe('Done')
    expect(row(id)?.dataset.open).toBe('1')
    expect(row(id)?.querySelector('.nrow-card')).not.toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
    expect(shown('needsYou')).toBe(true)
    expect(shown('dashboard')).toBe(true)
  })

  it('offers Show on Agents › only where a session card holds the ask or its session is live', async () => {
    db = freshDb()
    live(db, 'here')
    idle(db, 'quiet', { project: 'harbor', stream: 'dev', agent: 'claude-code' })
    const own = question(db, 'Live one', { session: 'here' })
    const gone = question(db, 'Ended one', { session: 'gone' })
    const joined = blockedRow(db, 'Joined to the idle one', {}, { project: 'harbor', stream: 'dev', agent: 'claude-code' })
    await bootApp(db)
    await showInbox()
    const show = async (id: string) => {
      click(row(id))
      await settle()
      return row(id)?.querySelector('.nrow-show-agents') ?? null
    }
    expect(await show(gone)).toBeNull()
    expect(row(gone)?.querySelector('.nrow-session')?.textContent).toBe('session ended')
    expect(await show(joined)).not.toBeNull()
    expect(await show(own)).not.toBeNull()
    expect(row(own)?.querySelector('.nrow-show-agents')?.getAttribute('title')).toBe('Open this ask in its session’s panel')
    click(row(own)!.querySelector('.nrow-show-agents'))
    await settle()
    expect(shown('dashboard')).toBe(true)
    expect(panel().dataset.session).toBe('here')
    expect(panel().querySelector(`[data-panel-ask="${own}"]`)).not.toBeNull()
  })

  it('a session that starts asking gains its chip, and its ask appears in the list on the next paint', async () => {
    db = freshDb()
    live(db, 'here')
    await bootApp(db)
    const card = () => sessionCard('session:here')!
    expect(card().querySelector<HTMLElement>('.sc-asking')?.hidden).toBe(true)
    const id = question(db, 'New ask', { session: 'here' })
    await pollTick()
    expect(card().querySelector<HTMLElement>('.sc-asking')?.hidden).toBe(false)
    expect(card().querySelector('.sc-asking')?.textContent).toBe('Asking you · 1')
    expect(row(id)).not.toBeNull()
    expect(card().querySelector('.sc-state')?.textContent).toBe('Working')
    expect(card().classList.contains('tone-working')).toBe(true)
    expect(card().textContent).not.toContain('New ask')
  })

  it('the "Asking you" chip opens that session’s first waiting ask in front, and opens no panel', async () => {
    db = freshDb()
    live(db, 'here')
    const other = question(db, 'Someone else’s')
    const first = question(db, 'Mine, first', { session: 'here' })
    question(db, 'Mine, second', { session: 'here' })
    await bootApp(db)
    click(row(other))
    await settle()
    click(sessionCard('session:here')!.querySelector('.sc-asking'))
    await settle()
    expect(openIds()).toEqual([first])
    expect(row(first)?.querySelector('.nrow-card')).not.toBeNull()
    expect(panel().hidden).toBe(true)
  })

  it('the chip opens an ask already in the list where it is: no project lens, no filter change', async () => {
    db = freshDb()
    live(db, 'here')
    const elsewhere = question(db, 'Another project’s ask', { project: 'harbor' })
    const mine = question(db, 'Mine', { session: 'here' })
    await bootApp(db)
    expect(rows().map((el) => el.dataset.cardId).sort()).toEqual([elsewhere, mine].sort())
    click(sessionCard('session:here')!.querySelector('.sc-asking'))
    await settle()
    expect(openIds()).toEqual([mine])
    expect(row(elsewhere), 'the other project’s ask is still listed').not.toBeNull()
    expect(document.querySelector('#rail [aria-selected="true"]')).toBeNull()
    expect(document.getElementById('projectChip')!.hidden).toBe(true)
  })

  it('a launch card’s chip never runs a launch action', () => {
    const host = document.createElement('div')
    host.className = 'dashboard'
    const grid = document.createElement('div')
    grid.className = 'dashboard-grid'
    host.append(grid)
    document.body.append(host)
    const showAsk = vi.fn()
    const launchAction = vi.fn()
    const home = installAgentsHome({
      openSession: vi.fn(), showAsk, launchAction,
      launches: () => ({ granted: () => true, newSession: () => null, openNewSession: () => {} }),
    })
    grid.append(home.element())
    const at = new Date().toISOString()
    home.paint(host, {
      activity: [],
      launches: [{ id: '11111111-2222-4333-8444-000000000001', project: 'atlas', stream: 'main', status: 'parked', mode: 'ask', sessions: ['s1'], created_at: at, updated_at: at, parked_at: at }],
      attention: [{ kind: 'item', item: { id: 'ask-1', project: 'atlas', session: 's1', kind: 'question', title: 'Go on?', created_at: at }, liveness: 'parked' }] as never,
      nowMs: Date.now(),
    })
    const chipEl = host.querySelector<HTMLButtonElement>('.sc-asking')!
    expect(chipEl.textContent).toBe('Asking you · 1')
    chipEl.click()
    expect(showAsk).toHaveBeenCalledWith('ask-1')
    expect(launchAction).not.toHaveBeenCalled()
    host.remove()
  })

  it('a key move in a session lane reveals the card it lands on', async () => {
    db = freshDb()
    live(db, 'w1')
    live(db, 'w2')
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const cards = [...document.querySelectorAll<HTMLElement>('#dashboard .working-lane [data-session-card]')]
    expect(cards).toHaveLength(2)
    cards[0]!.focus()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    key(cards[0]!, 'j')
    expect(document.activeElement).toBe(cards[1])
    expect(scroll.mock.contexts).toEqual([cards[1]])
    expect(scroll.mock.calls[0]![0]).toMatchObject({ block: 'nearest' })
    // at the lane's end nothing moves and nothing scrolls
    key(cards[1]!, 'j')
    expect(document.activeElement).toBe(cards[1])
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})

describe('no lane, no chips (step 2)', () => {
  it('draws no Needs you lane and no lane chips; New session… is at the end of the Working lane’s head, its note after it', async () => {
    db = freshDb()
    await bootApp(db)
    expect(document.querySelector('.needs-you-lane')).toBeNull()
    expect(document.querySelector('.dash-chips')).toBeNull()
    expect(document.querySelector('.inspector-empty')).toBeNull()
    const head = document.querySelector('#dashboard .working-lane > .ah-lane-head')!
    const start = head.querySelector('.ah-new')
    expect(start).not.toBeNull()
    expect(head.lastElementChild).toBe(start)
    expect(head.nextElementSibling?.classList.contains('ah-note')).toBe(true)
    expect(document.querySelector('#dashboard .dashboard')?.firstElementChild?.classList.contains('dash-since')).toBe(true)
  })
})

describe('the list’s header is quiet (step 3)', () => {
  const header = () => document.querySelector<HTMLElement>('#needsYouList .tab-header')!
  const tools = () => header().querySelector<HTMLElement>('.queue-tools')!
  const toggle = () => header().querySelector<HTMLButtonElement>('.queue-tools-toggle')!
  const count = () => header().querySelector<HTMLElement>('.queue-count')!
  const visible = (el: Element | null) => Boolean(el) && !el!.closest('[hidden]')

  it('rests on its heading, its count and Filter; the toggle shows and hides the tools', async () => {
    db = freshDb()
    question(db, 'One')
    await bootApp(db)
    const head = header().querySelector('.queue-head')!
    expect([...head.children].map((el) => el.tagName + (el.id ? `#${el.id}` : `.${el.className}`)))
      .toEqual(['H2#needsYouTitle', 'B.queue-count', 'BUTTON.queue-tools-toggle'])
    expect(document.getElementById('needsYouTitle')?.textContent).toBe('Needs you')
    expect(document.getElementById('needsYou')?.getAttribute('aria-labelledby')).toBe('needsYouTitle')
    expect([toggle().textContent, toggle().getAttribute('aria-controls'), toggle().getAttribute('aria-expanded')])
      .toEqual(['Filter', 'queueTools', 'false'])
    expect(tools().id).toBe('queueTools')
    expect(tools().hidden).toBe(true)
    // the hold line stays outside the wrapper, always in the document
    expect(header().querySelector(':scope > .triage-hold')).not.toBeNull()
    expect(tools().querySelector('.triage-hold')).toBeNull()
    click(toggle())
    expect(tools().hidden).toBe(false)
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    await pollTick()
    expect(tools().hidden, 'a poll keeps the open tools open').toBe(false)
    click(toggle())
    expect(tools().hidden).toBe(true)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
  })

  it('shows the tools whatever the toggle says while a filter or a non-default sort is in force', async () => {
    db = freshDb()
    question(db, 'One')
    await bootApp(db)
    click(toggle())
    click(header().querySelector('[data-action-filter="decision"]'))
    await settle()
    click(toggle())
    expect(tools().hidden, 'an active filter is never out of sight').toBe(false)
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    click(header().querySelector('[data-action-filter="all"]'))
    await settle()
    // back to rest by the toggle, never under the hand on a filter
    expect(tools().hidden).toBe(false)
    click(toggle())
    expect(tools().hidden).toBe(true)
    const sort = header().querySelector<HTMLSelectElement>('.queue-sort select')!
    sort.value = 'newest'
    sort.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    click(toggle())
    expect(tools().hidden, 'a non-default sort is never out of sight').toBe(false)
    sort.value = 'priority'
    sort.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    click(toggle())
    expect(tools().hidden).toBe(true)
  })

  it('counts the asks that still wait under the lens and the filters, hidden at zero', async () => {
    db = freshDb()
    question(db, 'Alpha decision')
    blockedRow(db, 'Alpha task')
    question(db, 'Harbor decision', { project: 'harbor' })
    const answered = question(db, 'Answered already')
    await bootApp(db)
    click(row(answered))
    await settle()
    type(answerInput(answered), 'Yes')
    click(sendButton(answered))
    await settle()
    expect([count().hidden, count().textContent]).toEqual([false, '3'])
    click(document.querySelector('#rail button.rail-tab[data-project="atlas"]'))
    await settle()
    expect(count().textContent).toBe('2')
    click(header().querySelector('[data-action-filter="task"]'))
    await settle()
    expect(count().textContent).toBe('1')
    click(document.querySelector('#rail button.rail-tab[data-project="harbor"]'))
    await settle()
    expect([count().hidden, count().textContent]).toEqual([true, ''])
  })

  // jsdom keeps every earlier boot's document listeners in one file, so these press no `t`
  it('shows the tools before the Review queue’s way back focuses its button', async () => {
    db = freshDb()
    question(db, 'One')
    await bootApp(db)
    click(toggle())
    const button = header().querySelector<HTMLButtonElement>('.triage-btn')!
    button.focus()
    click(button)
    await settle()
    const lightbox = document.getElementById('lightbox')!
    expect(lightbox.hidden).toBe(false)
    // the tools go out of sight while the deck is open; its close still lands on a shown button
    click(toggle())
    expect(tools().hidden).toBe(true)
    click(lightbox.querySelector('.lb-close'))
    await settle()
    expect(document.activeElement).toBe(button)
    expect(visible(document.activeElement), 'a hidden control is never a focus target').toBe(true)
  })

  it('the hold line focuses a control that is not hidden', async () => {
    db = freshDb()
    const id = question(db, 'Release day?')
    localStorage.setItem('agent-inbox-drafts-v1', JSON.stringify({ v: 1, entries: {
      [`item-recovery:page:${id}`]: { savedAt: Date.now() - 1000, draft: {
        type: 'item-recovery', itemId: id, title: 'Release day?', text: 'Friday.', context: '', kind: 'answer', intent: null,
        reason: 'Not sent because this question changed.',
      } },
    } }))
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    expect(tools().hidden).toBe(true)
    click(header().querySelector('.triage-btn'))
    await settle()
    expect(document.getElementById('lightbox')!.hidden).toBe(true)
    expect(document.activeElement).toBe(buttonLabelled('Show it'))
    expect(visible(document.activeElement)).toBe(true)
    expect(tools().hidden, 'the Review queue the person asked for is in view').toBe(false)
  })

  it('says "Nothing needs you" when nothing waits', async () => {
    db = freshDb()
    await bootApp(db)
    expect(document.querySelector('#needsYouList .calm-head')?.textContent).toBe('Nothing needs you')
    expect(count().hidden).toBe(true)
  })
})

describe('one Home (step 1)', () => {
  it('names the tabs Home, Plans, Agents, Find; Home carries the count; the page is Home with no kicker', async () => {
    db = freshDb()
    question(db, 'One')
    question(db, 'Two', { project: 'harbor' })
    await bootApp(db)
    expect([...document.querySelectorAll('#tabs .tab:not([hidden]) .tab-name')].map((el) => el.textContent))
      .toEqual(['Home', 'Plans', 'Agents', 'Find'])
    expect(document.querySelector('[data-tab="needsYou"]')).toBeNull()
    expect(tabCount('dashboard')).toBe('2')
    // filter-blind: a lens narrows the list, never Home's count
    click(document.querySelector('#rail button.rail-tab[data-project="harbor"]'))
    await settle()
    expect(rows()).toHaveLength(1)
    expect(tabCount('dashboard')).toBe('2')
    expect(document.getElementById('pageTitle')?.textContent).toBe('Home')
    expect(document.getElementById('pageKicker')?.hidden).toBe(true)
    expect(document.getElementById('pageKicker')?.textContent).toBe('')
  })

  it('shows the list and the lanes together on Home, the list first; hides both on Plans and under Settings', async () => {
    db = freshDb()
    await bootApp(db)
    const list = document.getElementById('needsYou')!
    const lanes = document.getElementById('dashboard')!
    expect([list.hidden, lanes.hidden]).toEqual([false, false])
    expect(list.compareDocumentPosition(lanes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(list.getAttribute('role')).toBe('region')
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    expect([list.hidden, lanes.hidden]).toEqual([true, true])
    expect(document.getElementById('pageTitle')?.textContent).toBe('Plans')
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect([list.hidden, lanes.hidden]).toEqual([false, false])
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('setup')?.hidden).toBe(false)
    expect([list.hidden, lanes.hidden]).toEqual([true, true])
  })

  it('lands a deep link, a search result and G I on Home with the ask open (G I: the first row focused), from Plans too', async () => {
    db = freshDb()
    question(db, 'First ask')
    const second = question(db, 'Second ask about the harbor')
    const third = question(db, 'Third ask')
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    navigateToHash(`#item/${second}`)
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    expect(openIds()).toEqual([second])
    expect(row(second)?.querySelector('.nrow-card')).not.toBeNull()

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await searchFor('Third ask')
    click(document.querySelector(`#searchResults [role="option"][data-search-target="${third}"]`))
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    expect(openIds()).toEqual([third])

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    ;(document.activeElement as HTMLElement | null)?.blur()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }))
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(rows()[0])
  })
})

describe('the ask in front (step 4)', () => {
  const front = () => document.body.classList.contains('ask-front')

  it('opens the first waiting ask at the first paint with data on a wide window, moving no focus and scrolling nothing', async () => {
    db = freshDb()
    const first = question(db, 'First ask')
    question(db, 'Second ask')
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    const scrollTo = vi.spyOn(window, 'scrollTo')
    const bridge = await bootApp(db)
    expect(openIds()).toEqual([first])
    expect(rows()[0]?.dataset.cardId).toBe(first)
    expect(row(first)?.querySelector('.nrow-card')).not.toBeNull()
    expect(front()).toBe(true)
    expect(document.activeElement).toBe(document.body)
    expect(scroll).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
    expect(bridge.posts.filter((post) => !post.url.includes('/api/mesh'))).toEqual([])
    // the keyboard's row is the ask in front
    expect(row(first)?.classList.contains('selected')).toBe(true)
  })

  it('opens nothing when only answered asks or asks in a closed fold are listed', async () => {
    db = freshDb()
    const answered = question(db, 'Answered')
    replyItem(db, answered, 'Yes')
    const snoozed = question(db, 'Snoozed')
    snoozeItem(db, snoozed, new Date(T0 + 24 * 60 * 60_000).toISOString())
    await bootApp(db)
    expect(row(answered)).not.toBeNull()
    expect(row(snoozed)?.closest('details:not([open])')).not.toBeNull()
    expect(openIds()).toEqual([])
    expect(front()).toBe(false)
    await changedPollTick(db)
    expect(openIds()).toEqual([])
  })

  it('opens nothing by itself on a narrow window, and never sets the class', async () => {
    setViewport('narrow')
    db = freshDb()
    const id = question(db, 'Narrow ask')
    await bootApp(db)
    expect(openIds()).toEqual([])
    expect(front()).toBe(false)
    await changedPollTick(db)
    expect(openIds()).toEqual([])
    click(row(id))
    await settle()
    expect(openIds()).toEqual([id])
    expect(front(), 'the inline card is not the ask in front').toBe(false)
    setViewport('wide')
  })

  it('stays closed after ✕ or Esc across later polls; a click on a row opens it again; Plans and back brings it forward', async () => {
    db = freshDb()
    const first = question(db, 'First ask')
    const second = question(db, 'Second ask')
    await bootApp(db)
    expect(openIds()).toEqual([first])
    click(row(first)!.querySelector('.nrow-card-close'))
    await settle()
    expect(openIds()).toEqual([])
    expect(front()).toBe(false)
    await changedPollTick(db)
    await changedPollTick(db)
    expect(openIds(), 'the person closed the front').toEqual([])
    click(row(second))
    await settle()
    expect(openIds()).toEqual([second])
    await collapseRow(second)
    expect(openIds()).toEqual([])
    await changedPollTick(db)
    expect(openIds()).toEqual([])
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(openIds()).toEqual([first])
    expect(front()).toBe(true)
  })

  it('brings a new ask to the front when nothing was waiting', async () => {
    db = freshDb()
    await bootApp(db)
    expect(openIds()).toEqual([])
    const id = question(db, 'Arrives later')
    await pollTick()
    expect(openIds()).toEqual([id])
    expect(front()).toBe(true)
  })

  // the resolve-by-key case lives in ux-home-keys.test.ts: jsdom keeps every earlier boot's
  // document listeners in one file, so only a file's first test can press E
  it('opens nothing by itself while a frame is held by a press', async () => {
    db = freshDb()
    await bootApp(db)
    question(db, 'Arrived under a press')
    await vi.advanceTimersByTimeAsync(3000 - ((Date.now() - T0) % 3000) - 100)
    document.getElementById('needsYouTitle')!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(200)
    expect(openIds()).toEqual([])
    window.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true }))
    await pollTick()
    expect(openIds()).toHaveLength(1)
  })

  it('opens nothing by itself while a session composer holds the frame', async () => {
    db = freshDb()
    upsertActivity(db, { ...AGENT, session: 'mcp-a', doing: 'Working', idle: false, receives_messages: true })
    recordActivityCall(db, 'mcp-a')
    await bootApp(db)
    const card = sessionCard('session:mcp-a')!
    click(card.querySelector('[data-ah-action="message"]'))
    await settle()
    const box = panel().querySelector<HTMLTextAreaElement>('.msg-composer textarea')!
    box.focus()
    type(box, 'Half a thought')
    question(db, 'Arrives while typing')
    await pollTick()
    expect(openIds()).toEqual([])
    expect(document.activeElement).toBe(box)
  })

  it('keeps the list current while focus rests in the lanes, and brings the ask forward once that focus has left', async () => {
    db = freshDb()
    live(db, 'here')
    await bootApp(db)
    const control = sessionCard('session:here')!.querySelector<HTMLElement>('[data-ah-action]')!
    control.focus()
    const id = question(db, 'Arrives while focus is in the lanes')
    await pollTick()
    expect(row(id), 'focus in the lanes holds no repaint of the list').not.toBeNull()
    expect(openIds(), 'nothing narrows the lanes under the person').toEqual([])
    expect(front()).toBe(false)
    expect(document.activeElement).toBe(control)
    expect(document.getElementById('pauseHint')?.textContent).toBe('')
    // a tick that reads nothing new still paints once the focus has left
    control.blur()
    await pollTick()
    expect(openIds()).toEqual([id])
    expect(front()).toBe(true)
  })

  it('lets the next ask take the place of one that left, even while focus rests in the lanes: nothing beside it moves', async () => {
    db = freshDb()
    live(db, 'here')
    const first = question(db, 'First ask')
    const second = question(db, 'Second ask')
    await bootApp(db)
    expect(openIds()).toEqual([first])
    const control = sessionCard('session:here')!.querySelector<HTMLElement>('[data-ah-action]')!
    control.focus()
    resolveItem(db, first)
    await pollTick()
    expect(openIds()).toEqual([second])
    expect(front()).toBe(true)
    expect(document.activeElement).toBe(control)
  })

  it('brings the ask back to the front as soon as the session panel is closed, focus on that session’s card', async () => {
    db = freshDb()
    live(db, 'here')
    const id = question(db, 'Ask in front')
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(sessionCard('session:here')!.querySelector('[data-ah-action]'))
    await settle()
    expect(panel().hidden).toBe(false)
    expect(openIds()).toEqual([])
    click(panel().querySelector('.dash-focus-close'))
    expect(panel().hidden).toBe(true)
    expect(openIds(), 'no poll was needed').toEqual([id])
    expect(front()).toBe(true)
    expect(document.activeElement?.closest('[data-session-card]')).toBe(sessionCard('session:here'))
  })

  it('closes an ask that came forward by itself when the window turns narrow, and keeps one the person opened', async () => {
    db = freshDb()
    const first = question(db, 'First ask')
    const second = question(db, 'Second ask')
    await bootApp(db)
    expect(openIds()).toEqual([first])
    setViewport('narrow')
    await settle()
    expect(openIds(), 'nobody asked for an inline card or a phone sheet').toEqual([])
    setViewport('wide')
    await settle()
    click(row(second))
    await settle()
    expect(openIds()).toEqual([second])
    setViewport('narrow')
    await settle()
    expect(openIds(), 'the person opened this one').toEqual([second])
    setViewport('wide')
  })

  it('keeps the front closed through a lens that shows nothing waiting, until nothing waits anywhere', async () => {
    db = freshDb()
    const first = question(db, 'Atlas ask')
    live(db, 'elsewhere', { project: 'harbor' })
    await bootApp(db)
    expect(openIds()).toEqual([first])
    click(row(first)!.querySelector('.nrow-card-close'))
    await settle()
    expect(openIds()).toEqual([])
    // a project with nothing waiting, then back to all of them
    click(document.querySelector('#rail .rail-tab[data-project="harbor"]'))
    await settle()
    expect(row(first)).toBeNull()
    click(document.querySelector('#rail .rail-tab'))
    await settle()
    await changedPollTick(db)
    expect(row(first)).not.toBeNull()
    expect(openIds(), 'the ask the person closed did not come back by itself').toEqual([])
    // once nothing waits anywhere, the next ask to arrive comes forward again
    resolveItem(db, first)
    await pollTick()
    const next = question(db, 'Arrives later')
    await pollTick()
    expect(openIds()).toEqual([next])
  })

  it('brings no ask forward behind an open native dialog', async () => {
    db = freshDb()
    await bootApp(db)
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.appendChild(dialog)
    const id = question(db, 'Arrives behind the dialog')
    await pollTick()
    expect(row(id)).not.toBeNull()
    expect(openIds()).toEqual([])
    dialog.remove()
    await changedPollTick(db)
    expect(openIds()).toEqual([id])
  })

  it('keeps one thing in front on a wide window: a session panel closes the ask, an ask closes the panel', async () => {
    db = freshDb()
    live(db, 'here')
    const id = question(db, 'Ask in front')
    await bootApp(db)
    expect(openIds()).toEqual([id])
    click(sessionCard('session:here')!.querySelector('.sc-doing'))
    await settle()
    expect(panel().hidden).toBe(false)
    expect(openIds()).toEqual([])
    expect(front()).toBe(false)
    await changedPollTick(db)
    expect(openIds(), 'nothing comes to the front while the panel is open').toEqual([])
    click(row(id))
    await settle()
    expect(openIds()).toEqual([id])
    expect(panel().hidden).toBe(true)
    expect(front()).toBe(true)
  })

  it('keeps both inline on a narrow window', async () => {
    setViewport('narrow')
    db = freshDb()
    live(db, 'here')
    const id = question(db, 'Inline ask')
    await bootApp(db)
    click(row(id))
    await settle()
    click(sessionCard('session:here')!.querySelector('.sc-doing'))
    await settle()
    expect(panel().hidden).toBe(false)
    expect(openIds()).toEqual([id])
    setViewport('wide')
  })

  it('resolving an ask in front from elsewhere leaves it out, and the next comes forward', async () => {
    db = freshDb()
    const first = question(db, 'First ask')
    const second = question(db, 'Second ask')
    await bootApp(db)
    expect(openIds()).toEqual([first])
    resolveItem(db, first)
    await pollTick()
    expect(openIds()).toEqual([second])
    expect(document.activeElement, 'no focus was in the list, so none moves').toBe(document.body)
  })
})

describe('the stylesheet (step 4)', () => {
  const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')
  it('keeps the ask-front rules before the one responsive @media block', () => {
    const media = css.indexOf('@media (max-width: 1279px)')
    expect(media).toBeGreaterThan(-1)
    for (const rule of [
      'body.ask-front #needsYouList, body.ask-front #dashboard { padding-right: calc(var(--inspector-width) + var(--sp-6)); }',
      'body.ask-front .inspector-resizer { display: block; }',
    ]) {
      const at = css.indexOf(rule)
      expect(at, rule).toBeGreaterThan(-1)
      expect(at, rule).toBeLessThan(media)
    }
    expect(css.slice(media)).not.toContain('ask-front')
    // every lane stays in the column beside the ask in front: none is left out
    expect(css).not.toMatch(/ask-front[^{]*\{[^}]*display:\s*none/)
  })

  it('gives Home one gap between sections through the lane-gap variable, and lets a project’s cards fill its share', () => {
    const media = css.indexOf('@media (max-width: 1279px)')
    const slice = css.slice(css.indexOf('/* UX pass, slice 2: one Home.'))
    expect(css.indexOf('/* UX pass, slice 2: one Home.')).toBeGreaterThan(media)
    // set on the variable: the narrow window's session panel is placed against the same gap
    expect(slice).toContain('.dashboard-grid { --lane-gap: var(--sp-6); }')
    expect(slice).not.toMatch(/\.dashboard-grid \{[^}]*row-gap/)
    // projects share a row; the cards fill a project's share at every width (after the block that
    // gives a narrow window two fixed card columns, so this wins there too)
    expect(slice).toContain('.ah-groups { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--sp-4); }')
    expect(slice).toContain('.ah-group { min-width: 0; flex: 1 1 340px; }')
    expect(slice).toContain('.ah-cards { grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr)); }')
    expect(css).toMatch(/\n\.inspector-resizer \{ display: none; \}/)
    expect(css).not.toMatch(/#needsYou(List)?\s*\{[^}]*min-height/)
    // an empty kicker draws nothing: its own display would beat the UA's [hidden]
    expect(css).toContain('.page-kicker[hidden] { display: none; }')
  })
})

// Shared project (#701), task 4.1: a card names whose it is, and the owner's Mac does not know
// the friend's sessions, so a friend's card says nothing about one.
describe('whose card (task 4.1)', () => {
  it('names "Friend · Claude Code" on the friend\'s card with no session state, and "You" on the owner\'s beside it', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const theirs = question(db, 'Which seeds?', { project: 'garden', agent: 'claude-code', stream: `${friend}/main`, session: `${friend}/s1`, person: friend })
    const mine = question(db, 'Which pots?', { project: 'garden', agent: 'claude-code', session: 'gone' })
    await bootApp(db)
    await showInbox()
    const who = (id: string) => row(id)?.querySelector<HTMLElement>('.nrow-who')
    expect(who(theirs)?.textContent).toBe('Friend · Claude Code')
    expect(who(theirs)?.querySelector('b')?.textContent).toBe('Friend')
    expect(who(mine)?.textContent).toBe('You · Claude Code')
    expect(row(theirs)?.querySelector('.nrow-session')).toBeNull()
    expect(row(mine)?.querySelector('.nrow-session')?.textContent).toBe('session ended')
    click(row(theirs))
    await settle()
    expect(row(theirs)?.querySelector('.nrow-card-session')).toBeNull()
    expect(row(theirs)?.querySelector('.card-meta')?.textContent).toBe('garden · Friend · Claude Code · main')
  })

  it('puts the person first on Find\'s origin line, and leaves an owner-only card\'s line as it was', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    // a note opens in place on Find; an open question opens on Home
    const theirs = question(db, 'Sowed the seeds', { kind: 'note', project: 'garden', agent: 'claude-code', stream: `${friend}/main`, person: friend })
    const own = question(db, 'Coiled the hose', { kind: 'note' })
    await bootApp(db)
    const origin = async (id: string, query: string) => (await openOnFind(id, query)).querySelector<HTMLElement>('.find-row-origin')!
    const line = await origin(theirs, 'seeds')
    expect(line.textContent).toBe('Friend · Claude Code · main')
    expect(line.querySelector('b')?.textContent).toBe('Friend')
    expect((await origin(own, 'hose')).innerHTML).toBe('copilot · main')
  })

  it('reads the names again when a friend it has no name for arrives after the page loaded', async () => {
    db = freshDb()
    question(db, 'Which pots?', { project: 'garden', agent: 'claude-code' })
    await bootApp(db)
    await showInbox()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const theirs = question(db, 'Which seeds?', { project: 'garden', agent: 'claude-code', stream: `${friend}/main`, person: friend })
    await pollTick()
    await settle()
    await pollTick()
    await settle()
    expect(row(theirs)?.querySelector('.nrow-who')?.textContent).toBe('Friend · Claude Code')
  })

  it('draws an owner-only project as it did: no person, and its session state', async () => {
    db = freshDb()
    const own = question(db, 'Ended one', { session: 'gone' })
    await bootApp(db)
    await showInbox()
    expect(row(own)?.querySelector('.nrow-who')).toBeNull()
    expect(row(own)?.querySelector('.nrow-session')?.textContent).toBe('session ended')
    click(row(own))
    await settle()
    expect(row(own)?.querySelector('.card-meta')?.textContent).toBe('atlas · copilot · main')
  })
})

// Shared project (#701), task 4.3: one predicate decides both the counts and Home's list. On the
// owner's page a friend's ask counts nowhere: not the title, the tab, the list's count or the rail.
// It is listed apart at the foot of the list ("for others"), where a question stays answerable and
// an approval only says whom it waits for.
describe('whose asks count (task 4.3)', () => {
  const GARDEN = { project: 'garden', agent: 'claude-code' } as const
  const othersFold = () => document.querySelector<HTMLDetailsElement>('#needsYouList [data-deferred-fold="others"]')
  const queueCount = () => document.querySelector('#needsYouList .queue-count')?.textContent ?? ''
  const railBadge = (project: string) =>
    document.querySelector(`#rail button.rail-tab[data-project="${project}"] .rail-badge`)?.textContent ?? ''

  it('counts only the owner\'s asks, and lists the friend\'s apart, where a question is answered as ever', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const mine = question(db, 'Which pots?', GARDEN)
    const theirs = question(db, 'Which seeds?', { ...GARDEN, stream: `${friend}/main`, person: friend })
    const theirsOk = question(db, 'Approve the prices?', { ...GARDEN, stream: `${friend}/main`, person: friend, action_owner: 'approval',
      options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }] })
    await bootApp(db)
    await showInbox()
    expect(badgeCount()).toBe(1)
    expect(document.title).toBe('(1) Agent Inbox')
    expect(tabCount('dashboard')).toBe('1')
    expect(queueCount()).toBe('1')
    expect(railBadge('garden')).toBe('1')
    // the list holds the owner's ask; the friend's sit in the fold apart, collapsed
    const listed = rows().filter((el) => !el.closest('[data-deferred-fold]')).map((el) => el.dataset.cardId)
    expect(listed).toEqual([mine])
    const fold = othersFold()!
    expect(fold, 'the friend\'s asks are listed apart').not.toBeNull()
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')?.textContent).toBe('for others (2)')
    expect([...fold.querySelectorAll<HTMLElement>('.nrow[data-card-id]')].map((el) => el.dataset.cardId).sort()).toEqual([theirs, theirsOk].sort())
    // the friend's question opens there and is answered as ever
    click(fold.querySelector('summary'))
    click(row(theirs))
    await settle()
    expect(row(theirs)?.closest('[data-deferred-fold="others"]')).not.toBeNull()
    type(answerInput(theirs)!, 'Tomatoes')
    click(sendButton(theirs))
    await settle()
    await settle()
    expect(getItem(db, theirs)?.reply).toBe('Tomatoes')
    // answering it changes no count of the owner's
    expect(badgeCount()).toBe(1)
  })

  it('the friend\'s question can be answered but not set aside: no snooze, pin or "I\'ll take a while" (fix round 1)', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    // a Copilot asker runs the answer watcher, so "I'll take a while" would apply to the owner's own
    const theirs = question(db, 'Which seeds?', { ...GARDEN, agent: 'copilot', stream: `${friend}/main`, person: friend })
    const mine = question(db, 'Which pots?', { ...GARDEN, agent: 'copilot' })
    await bootApp(db)
    await showInbox()
    click(othersFold()!.querySelector('summary'))
    click(row(theirs))
    await settle()
    const card = row(theirs)!
    expect(answerInput(theirs)).not.toBeNull()
    expect(card.querySelector('.wait-stop')).toBeNull()
    for (const label of ['Not now · 4h', 'Tomorrow', 'Next week', 'Pin for later']) expect(buttonLabelled(label, card), label).toBeNull()
    expect(buttonLabelled('Needs clarification', card)).not.toBeNull()
    // the owner's own question keeps them
    click(row(mine))
    await settle()
    expect(buttonLabelled('Not now · 4h', row(mine)!)).not.toBeNull()
    expect(row(mine)!.querySelector('.wait-stop')).not.toBeNull()
  })

  it('counts every ask, as before, until the page has read who it is (fix round 1)', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    question(db, 'Which pots?', GARDEN)
    question(db, 'Which seeds?', { ...GARDEN, stream: `${friend}/main`, person: friend })
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await bootApp(db, {
      interceptFetch: async (input, _init, next) => {
        if (String(input).includes('/api/version')) await held
        return next()
      },
    })
    await showInbox()
    expect(badgeCount()).toBe(2)
    release()
    await settle()
    await pollTick()
    await settle()
    expect(badgeCount()).toBe(1)
  })

  // PR 4 final review, F4: the "answered, waiting for pickup" foot follows the same reader as the counts
  it('keeps the friend\'s answered question out of the owner\'s foot, and the owner\'s own in it', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const mine = question(db, 'Which pots?', GARDEN)
    const theirs = question(db, 'Which seeds?', { ...GARDEN, stream: `${friend}/main`, person: friend })
    replyItem(db, mine, 'Clay')
    replyItem(db, theirs, 'Tomatoes')
    await bootApp(db)
    await showInbox()
    expect(row(mine), 'the owner\'s answered question waits in the foot').not.toBeNull()
    expect(row(mine)!.closest('[data-deferred-fold]')).toBeNull()
    // the friend's is not in the owner's foot; it stays in the fold apart (Minor A)
    expect(row(theirs)!.closest('[data-deferred-fold="others"]'), 'the friend\'s answered question is not the owner\'s to watch').not.toBeNull()
    expect(badgeCount()).toBe(0)
  })

  // PR 4 re-review, Minor A: answered from the fold, the friend's question stays there, dimmed as an
  // answered ask is, until it is resolved; the fold's (N) is every row it holds
  it('keeps the friend\'s question in the fold once the owner answers it, dimmed, counted in the fold only', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    question(db, 'Which pots?', GARDEN)
    const theirs = question(db, 'Which seeds?', { ...GARDEN, stream: `${friend}/main`, person: friend })
    await bootApp(db)
    await showInbox()
    click(othersFold()!.querySelector('summary'))
    click(row(theirs))
    await settle()
    type(answerInput(theirs)!, 'Tomatoes')
    click(sendButton(theirs))
    await settle()
    await settle()
    expect(getItem(db, theirs)?.reply).toBe('Tomatoes')
    await pollTick()
    await settle()
    const fold = othersFold()!
    expect(row(theirs), 'still on Home').not.toBeNull()
    expect(row(theirs)!.closest('[data-deferred-fold="others"]'), 'still in the fold').not.toBeNull()
    expect(row(theirs)?.classList.contains('answered')).toBe(true)
    expect(fold.querySelector('summary')?.textContent).toBe('for others (1)')
    expect(badgeCount()).toBe(1)
    expect(queueCount()).toBe('1')
    // once the friend's agent resolves it, it leaves the fold (resolveItem's default person is the owner,
    // which would leave the friend's card open)
    await collapseRow(theirs)
    expect(resolveItem(db, theirs, undefined, undefined, { person: friend })).toMatchObject({ ok: true })
    await pollTick()
    await settle()
    expect(row(theirs)).toBeNull()
    expect(othersFold()).toBeNull()
  })

  it('draws an owner-only Home as it did: no fold apart, every count as before', async () => {
    db = freshDb()
    question(db, 'Which pots?', GARDEN)
    question(db, 'Approve the photos?', { ...GARDEN, action_owner: 'approval', options: [{ label: 'Approve' }, { label: 'Hold' }] })
    await bootApp(db)
    await showInbox()
    expect(othersFold()).toBeNull()
    expect(badgeCount()).toBe(2)
    expect(tabCount('dashboard')).toBe('2')
    expect(queueCount()).toBe('2')
    expect(railBadge('garden')).toBe('2')
  })
})
