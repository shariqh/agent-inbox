// @vitest-environment jsdom
// Dashboard 2.0 phase 5 (#307): command-center polish. The Working and Quiet
// lanes that replaced the session cards' filters (#454, dashboard lanes design
// §3.3, §3.4), the Dashboard keys in the keyboard help, the session focus panel
// (read-only, updated in place, never pulling focus in a background window)
// and the ⌘K actions, which route through focusItem and the deep-link path.
// None of it reaches attention: PR and CI chips in the panel included.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { endActivity, insertItem, recordActivityCall, resolveItem, setActivityPlace, upsertActivity, upsertBoard, upsertSourceLink } from '../../src/store.js'
import {
  advanceClock, badgeCount, bootApp, click, freshDb, pollTick, row, searchFor, settle, tabCount,
  useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const REPO = 'shariqh/agent-inbox'
const A = { project: 'alpha', stream: '307-polish', agent: 'copilot' } as const
const route = (input: RequestInfo | URL): string => String(input).split('?')[0]!

function open(): Database.Database {
  db = freshDb()
  return db
}

function work(d: Database.Database, session: string, what: string, extra: Record<string, unknown> = {}): void {
  upsertActivity(d, { ...A, session, doing: what, idle: false, ...extra })
  recordActivityCall(d, session)
  upsertActivity(d, { ...A, session, doing: what, idle: false, ...extra })
}

const card = (session: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-session-card="session:${session}"]`)
const cardIds = (lane: 'working' | 'quiet'): string[] =>
  [...document.querySelectorAll<HTMLElement>(lane === 'working' ? '.working-lane .ah-groups [data-session-card]' : '.quiet-lane .qt-rows [data-session-card]')]
    .map((el) => el.dataset.sessionCard!.slice('session:'.length))
// a card opens its panel from anywhere that is not a control
// jsdom dispatches only untrusted events, and the old outside click closed the panel only on
// trusted input: stub that one seam so the test below would have seen the old close
vi.mock('../../public/ribbon.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../public/ribbon.js')>(),
  trustedInput: () => true,
}))

const openCard = (session: string): void => click(card(session)?.querySelector('.sc-doing'))
const panel = () => document.querySelector<HTMLElement>('#dashFocus')
// the page head's lane chips (dashboard lanes design §3.1)
// The lane chips are gone (UX slice 2): a lane's size is its cards, and Needs you
// is the asks in Home's list that still wait on the person.
const chip = (key: 'needs' | 'working' | 'quiet'): string => String(key === 'needs'
  ? Number(document.querySelector('#needsYouList .queue-count')?.textContent || 0)
  : document.querySelectorAll(key === 'working' ? '.working-lane .ah-cards [data-session-card]' : '.quiet-lane .qt-rows [data-session-card]').length)

function keydown(target: Element, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

/** Everything attention is counted from, read off the page and the dock's own route. */
async function attentionSurfaces() {
  const dock = await fetch('/api/items?scope=attention')
  const plans = await fetch('/api/boards?scope=attention')
  return {
    title: document.title,
    badge: badgeCount(),
    tabs: ['dashboard', 'find', 'boards'].map(tabCount),
    waiting: chip('needs'),
    dock: [await dock.text(), await plans.text()],
  }
}

describe('the Working and Quiet lanes split the cards (#307, #454, dashboard lanes design §3.3, §3.4)', () => {
  it('a session that stops moves to Quiet, never moving the list of asks, the rail or attention', async () => {
    const d = open()
    work(d, 'a', 'Alpha work')
    work(d, 'b', 'Beta work', { project: 'beta', agent: 'claude-code' })
    work(d, 'c', 'More alpha', { agent: 'claude-code' })
    insertItem(d, { ...A, kind: 'question', title: 'Alpha ask', session: 'a' })
    insertItem(d, { ...A, project: 'beta', kind: 'question', title: 'Beta ask', session: 'b' })
    await bootApp(d)
    const before = await attentionSurfaces()
    expect([cardIds('working').sort(), cardIds('quiet')]).toEqual([['a', 'b', 'c'], []])
    expect([chip('working'), chip('quiet')]).toEqual(['3', '0'])

    upsertActivity(d, { ...A, project: 'beta', agent: 'claude-code', session: 'b', doing: 'open', idle: true })
    await pollTick()
    expect([cardIds('working').sort(), cardIds('quiet')]).toEqual([['a', 'c'], ['b']])
    expect([chip('working'), chip('quiet')]).toEqual(['2', '1'])
    // its ask still shows once, in Needs you; the row only counts it
    expect(document.querySelectorAll('#needsYouList .queue-list > .nrow:not(.answered)')).toHaveLength(2)
    expect(card('b')?.querySelector('.sc-asking')?.textContent).toBe('Asking you · 1')
    expect(await attentionSurfaces()).toEqual(before)
  })
})

describe('keyboard help (#307)', () => {
  it('lists the keys of Home’s lanes', async () => {
    const d = open()
    await bootApp(d)
    click(document.getElementById('keyboardHelp'))
    const section = [...document.querySelectorAll('#keyboardbox .keyboard-groups section')]
      .find((el) => el.querySelector('h3')?.textContent === 'Sessions')
    expect(section).toBeTruthy()
    const keys = [...section!.querySelectorAll('kbd')].map((kbd) => kbd.textContent)
    expect(keys).toEqual(['J / K', 'Enter', '1-4', 'S', 'P', 'R', 'Esc'])
    expect(section!.textContent).toContain('session page')
  })
})

describe('the session focus panel (#307)', () => {
  function seed(d: Database.Database): { ask: string; board: string } {
    const board = upsertBoard(d, {
      ...A, repo: REPO, title: 'Polish plan', session: 'mine',
      rows: [{ label: 'Filters', status: 'done', outcome: 'Shipped the filters' }, { label: 'Panel', status: 'partial' }],
    }).boardId
    work(d, 'mine', 'Painting the panel', { detail: 'jsdom first' })
    work(d, 'theirs', 'Elsewhere', { project: 'beta' })
    const ask = insertItem(d, {
      ...A, repo: REPO, kind: 'question', title: 'Which panel width?', session: 'mine',
      detail: 'Spec at https://example.com/panel-spec and see #301.',
    })
    const done = insertItem(d, { ...A, kind: 'note', title: 'Earlier step', session: 'mine' })
    advanceClock()
    resolveItem(d, done, 'Recorded the lane model')
    return { ask, board }
  }

  it("opens with the session's asks, plan, outcomes and links, and Escape goes back to Home", async () => {
    const d = open()
    const { ask } = seed(d)
    upsertSourceLink(d, {
      repo: REPO, branch: '307-polish', pr_number: 400, pr_state: 'OPEN', pr_title: 'Polish', checks: 'failing',
      pr_url: 'https://github.com/shariqh/agent-inbox/pull/400',
    })
    await bootApp(d)
    expect(panel()?.hidden).toBe(true)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    // a press on the card's Open focuses it, as in the app
    const opener = card('mine')!.querySelector<HTMLElement>('[data-ah-action="open"]')!
    opener.focus()
    click(opener)
    const aside = panel()!
    expect(aside.hidden).toBe(false)
    expect(aside.dataset.card).toBe('session:mine')
    // K3: a card holding an ask opens on its first ask
    expect(document.activeElement?.closest('[data-panel-ask]')).not.toBeNull()
    expect(aside.querySelector('#dashFocusTitle')?.textContent).toBe('Painting the panel')
    expect([...aside.querySelectorAll('.sp-ask-title')].map((el) => el.textContent)).toEqual(['Which panel width?'])
    // it answers its asks in place with the Inbox's own editor (#454 A.2), beside the session's composer (#411)
    const block = aside.querySelector(`[data-panel-ask="${ask}"]`)!
    expect(block.querySelector('.reply-input:not(.reply-context-input)')?.getAttribute('data-draft-focus-key')).toBe(`${ask}:answer`)
    expect([...aside.querySelectorAll('.dash-focus-message textarea')]).toHaveLength(1)
    expect([...block.querySelectorAll('[data-ask-action]')].map((el) => el.textContent)).toEqual(['Snooze 4h', 'Pin', 'Open ask'])
    expect(aside.querySelector('.dash-focus-plan-title')?.textContent).toBe('Polish plan')
    expect([...aside.querySelectorAll('.dash-focus-outcome strong')].map((el) => el.textContent))
      .toEqual(['Earlier step', 'Filters'])
    expect(aside.querySelector('.dash-focus-source .src-chip.tone-bad')?.textContent).toContain('checks failing')
    expect([...aside.querySelectorAll('.card-links [data-link-kind]')].map((el) => el.getAttribute('href')))
      .toContain('https://example.com/panel-spec')

    keydown(aside.querySelector('#dashFocusTitle')!, 'Escape')
    expect(aside.hidden).toBe(true)
    expect(document.querySelector('[data-session-card].sel')).toBeNull()
    // back to Home (S2). Its ask waits, so Home hides the lanes that hold the Open it came from (W73), and focus lands
    // on the ask in front's title; on calm Home it goes back to the opener (home-landing.test.ts)
    expect(document.body.classList.contains('home-waits')).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
  })

  it('lists every ask of the session and opens one in its Inbox card', async () => {
    const d = open()
    work(d, 'mine', 'Asking a lot')
    const ids: string[] = []
    for (let index = 0; index < 4; index += 1) {
      ids.push(insertItem(d, { ...A, kind: 'question', title: `Decision ${index}`, session: 'mine' }))
      advanceClock()
    }
    await bootApp(d)
    const past = ids[3]!
    openCard('mine')
    expect([...panel()!.querySelectorAll<HTMLElement>('[data-panel-ask]')].map((el) => el.dataset.panelAsk).sort()).toEqual([...ids].sort())
    expect(panel()!.querySelector('.sp-asks-count')?.textContent).toBe('4')
    click(panel()!.querySelector(`[data-panel-ask="${past}"] [data-ask-action="open"]`))
    await settle()
    expect(document.getElementById('needsYou')?.hidden).toBe(false)
    expect(location.hash).toBe(`#item/${past}`)
    expect(row(past)).not.toBeNull()
  })

  it('shows each subagent’s reported state, as text, in the panel and on the card (#460 review)', async () => {
    const d = open()
    work(d, 'mine', 'Coordinating', { children: [{ name: 'tester', doing: 'Running tests', state: '<b>blocked</b>' }, { name: 'docs', doing: 'Writing' }] })
    await bootApp(d)
    expect(card('mine')!.querySelector<HTMLElement>('.sc-kids')?.title).toBe('tester: Running tests (<b>blocked</b>)\ndocs: Writing')
    openCard('mine')
    const states = [...panel()!.querySelectorAll('.sp-children .sp-child-state')]
    expect(states.map((el) => el.textContent)).toEqual(['<b>blocked</b>'])
    expect(panel()!.querySelector('.sp-children b')).toBeNull()
  })

  it('opens the plan through the deep link', async () => {
    const d = open()
    const { board } = seed(d)
    await bootApp(d)
    openCard('mine')
    click(panel()!.querySelector('.dash-focus-plan-open'))
    await settle()
    expect(location.hash).toBe(`#item/${board}`)
    expect(document.getElementById('boards')?.hidden).toBe(false)
  })

  it("a card's Asking you chip opens its ask in front on Home, Enter opens its panel, and the card answers nothing", async () => {
    const d = open()
    const { ask } = seed(d)
    await bootApp(d)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    expect(card('mine')!.querySelector('.sc-asking')?.textContent).toBe('Asking you · 1')
    expect(card('mine')!.querySelector('[data-ah-action="review"]')).toBeNull()
    click(card('mine')!.querySelector('.sc-asking'))
    await settle()
    expect(panel()!.hidden).toBe(true)
    expect(row(ask)?.dataset.open).toBe('1')
    expect(row(ask)?.contains(document.activeElement)).toBe(true)
    card('mine')!.focus()
    keydown(card('mine')!, 'Enter')
    expect(panel()!.hidden).toBe(false)
    expect(panel()!.dataset.session).toBe('mine')
    // K3: Enter on a card holding an ask lands on its first ask
    expect(document.activeElement?.closest('[data-panel-ask]')).not.toBeNull()
    expect(panel()!.querySelector(`[data-panel-ask="${ask}"]`)).not.toBeNull()
    expect(card('mine')!.querySelector('.opt-pill, textarea')).toBeNull()
  })

  it('closing leaves no card selected, after a poll too (#462 review)', async () => {
    const d = open()
    seed(d)
    await bootApp(d)
    openCard('mine')
    work(d, 'mine', 'Still painting')
    await pollTick()
    expect(panel()!.dataset.card).toBe('session:mine')
    click(panel()!.querySelector('.dash-focus-close'))
    expect(panel()!.hidden).toBe(true)
    expect(document.querySelector('[data-session-card].sel')).toBeNull()
  })




  // release 5 (S9): a session is a page in Agents; the split, its placement and the panel-ask swap are gone
  it('stays open on a trusted press or click outside it, moving no focus (release 5, S9)', async () => {
    const d = open()
    seed(d)
    await bootApp(d)
    openCard('mine')
    const outside = document.getElementById('agents')!
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(panel()!.hidden).toBe(false)
    const focused = document.activeElement
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(panel()!.hidden).toBe(false)
    expect(panel()!.dataset.session).toBe('mine')
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(focused)
  })

  it('is the Agents tab’s own, after the Agents page, so no card or fold can hide it (release 5, S1)', async () => {
    const d = open()
    seed(d)
    await bootApp(d)
    expect(panel()!.parentElement).toBe(document.getElementById('agents'))
    expect(panel()!.previousElementSibling).toBe(document.querySelector('#agents .agents-page'))
    expect(panel()!.closest('.agents-home')).toBeNull()
    openCard('mine')
    expect(panel()?.hidden).toBe(false)
    expect(panel()?.closest('[hidden]')).toBeNull()
    expect(panel()!.dataset.card).toBe('session:mine')
  })

  it('opens and closes without pulling focus in a background window', async () => {
    const d = open()
    seed(d)
    await bootApp(d)
    const button = card('mine')!.querySelector<HTMLButtonElement>('[data-ah-action]')!
    button.focus()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    button.dispatchEvent(new FocusEvent('blur'))
    button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    openCard('mine')
    expect(panel()!.hidden).toBe(false)
    work(d, 'mine', 'Still painting')
    await pollTick()
    expect(panel()!.querySelector('#dashFocusTitle')?.textContent).toBe('Still painting')
    click(panel()!.querySelector('.dash-focus-close'))
    expect(panel()!.hidden).toBe(true)
    expect(focus).not.toHaveBeenCalled()
  })

  it('updates in place across polls and writes nothing when nothing changed', async () => {
    const d = open()
    seed(d)
    await bootApp(d)
    openCard('mine')
    const aside = panel()!
    const asks = aside.querySelector('.dash-focus-asks')!
    const askNode = asks.firstElementChild
    // the ask's editor settles once after the open (its size, the keyboard hints), then holds still
    await pollTick()
    insertItem(d, { project: 'gamma', stream: 'main', agent: 'claude', kind: 'note', title: 'Settling' })
    await pollTick()
    const mutations: MutationRecord[] = []
    const observer = new MutationObserver((records) => mutations.push(...records))
    observer.observe(aside, { subtree: true, childList: true, characterData: true, attributes: true })
    await pollTick()
    insertItem(d, { project: 'gamma', stream: 'main', agent: 'claude', kind: 'note', title: 'Unrelated' })
    await pollTick()
    observer.disconnect()
    expect(mutations).toEqual([])

    advanceClock()
    work(d, 'mine', 'Polishing the panel')
    await pollTick()
    expect(panel()).toBe(aside)
    expect(aside.querySelector('.dash-focus-asks')).toBe(asks)
    expect(asks.firstElementChild).toBe(askNode)
    expect(aside.querySelector('#dashFocusTitle')?.textContent).toBe('Polishing the panel')

    // the session stops working: the panel stays on it (#454: every session has a card), its ask still open
    upsertActivity(d, { ...A, session: 'mine', doing: 'open', idle: true })
    await pollTick()
    expect(aside.hidden).toBe(false)
    expect(aside.querySelector('.sp-state')?.textContent).toBe('Quiet')
    expect(aside.querySelector('[data-panel-ask]')).not.toBeNull()
    expect(aside.querySelector('#dashFocusTitle')?.textContent).toBe('Last reported: Polishing the panel · just now')
    expect(aside.querySelector<HTMLElement>('.dash-focus-gone')?.hidden).toBe(true)
  })
})

// release 5 (S9): a session is a page in Agents; the split, its placement and the panel-ask swap are gone
describe('PR and CI chips stay ambient (#307)', () => {
  it('leave the badge, tabs, rail and dock exactly as they are', async () => {
    const d = open()
    work(d, 'mine', 'Fixing CI')
    insertItem(d, { ...A, repo: REPO, kind: 'question', title: 'Retry the flaky job?', session: 'mine' })
    upsertSourceLink(d, {
      repo: REPO, branch: '307-polish', pr_number: 401, pr_state: 'OPEN', checks: 'failing', review_decision: 'CHANGES_REQUESTED',
      pr_url: 'https://github.com/shariqh/agent-inbox/pull/401',
    })
    let links = false
    await bootApp(d, {
      interceptFetch: async (input, _init, next) =>
        (!links && route(input) === '/api/links' ? new Response('<!doctype html>', { status: 404 }) : next()),
    })
    openCard('mine')
    expect(panel()!.querySelector('.dash-focus-source .src-chip')).toBeNull()
    const without = await attentionSurfaces()

    links = true
    await pollTick()
    await settle()
    expect(panel()!.querySelector('.dash-focus-source .src-chip.tone-bad')).not.toBeNull()
    expect(await attentionSurfaces()).toEqual(without)
  })
})

// Release 4: the typed prefixes "answer ", "open plan " and "jump to session " are gone; the launcher finds asks,
// plans and sessions by a plain search over every project, and each lands as the command did.
describe('⌘K: asks, plans and sessions found by name (#307, release 4)', () => {
  async function choose(query: string, title: string): Promise<void> {
    await searchFor(query)
    const option = [...document.querySelectorAll<HTMLElement>('#searchResults [role="option"]')]
      .find((el) => el.querySelector('.search-result-main')?.textContent === title)
    expect(option, `${query} → ${title}`).toBeTruthy()
    click(option)
    await settle()
  }

  const firstOption = () => document.querySelector<HTMLElement>('#searchResults [role="option"]')

  it('keeps a search that starts with an old command word a plain search, and Enter opens the best ask', async () => {
    const d = open()
    const q = insertItem(d, { ...A, kind: 'question', title: 'Plan flow rollout' })
    upsertBoard(d, { ...A, title: 'Flow board', rows: [{ label: 'Flow', status: 'missing' }] })
    work(d, 'flowing', 'Flow work')
    await bootApp(d)
    for (const query of ['plan flow', 'session flow', 'jump flow']) {
      await searchFor(query)
      expect([...document.querySelectorAll('#searchResults .search-result-kind')].map((el) => el.textContent), query)
        .not.toContain('Open plan')
      expect([...document.querySelectorAll('#searchResults .search-result-kind')].map((el) => el.textContent), query)
        .not.toContain('Jump to session')
    }
    await searchFor('plan flow')
    expect(firstOption()?.dataset.searchTarget).toBe(q)
    document.getElementById('launcherInput')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(location.hash).toBe(`#item/${q}`)
    expect(document.getElementById('needsYou')?.hidden).toBe(false)
  })

  it('lists no command suggestion, and the chosen row is the first one drawn', async () => {
    const d = open()
    const q = insertItem(d, { ...A, kind: 'question', title: 'Plan the release' })
    await bootApp(d)
    await searchFor('pl')
    const titles = [...document.querySelectorAll('#searchResults .search-result-main')].map((el) => el.textContent)
    expect(titles).not.toContain('Open plan…')
    expect(document.querySelector(`#searchResults [data-search-target="${q}"]`)).not.toBeNull()
    expect(document.getElementById('launcherInput')!.getAttribute('aria-activedescendant')).toBe(firstOption()?.id)
  })

  it('an ask lands on its Inbox card, open, from any tab (dashboard lanes design §6)', async () => {
    const d = open()
    work(d, 'mine', 'Asking')
    const ids: string[] = []
    for (let index = 0; index < 4; index += 1) {
      ids.push(insertItem(d, { ...A, kind: 'question', title: `Decision ${index}` }))
      advanceClock()
    }
    const own = insertItem(d, { ...A, kind: 'question', title: 'Ship it?', session: 'mine' })
    await bootApp(d)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await choose('decision 3', 'Decision 3')
    expect(document.getElementById('needsYou')?.hidden).toBe(false)
    expect(row(ids[3]!)?.dataset.open).toBe('1')
    expect(row(ids[3]!)?.querySelector('.nrow-card')).not.toBeNull()

    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await choose('ship it', 'Ship it?')
    expect(document.getElementById('needsYou')?.hidden).toBe(false)
    expect(row(own)?.dataset.open).toBe('1')
    expect(panel()?.hidden).toBe(true)
  })

  it('an @sessions approval opens its Inbox card, from a lens that hides it (#462 review)', async () => {
    const d = open()
    work(d, 'mcp-1', 'Running the tests')
    const id = insertItem(d, {
      project: '@sessions', stream: 'alpha · 307-polish', agent: 'copilot', kind: 'question', session: 'mcp-1', title: 'Allow shell: npm test',
      action_owner: 'approval', options: [{ label: 'Allow once' }, { label: 'Deny' }],
    })
    await bootApp(d)
    click(document.querySelector('#rail button.rail-tab[data-project="alpha"]'))
    await settle()
    await choose('allow shell', 'Allow shell: npm test')
    expect(document.getElementById('needsYou')?.hidden).toBe(false)
    expect(row(id)?.dataset.open).toBe('1')
    // its live session's card holds it, so the Inbox card offers the way to its panel
    expect(row(id)?.querySelector('.nrow-show-agents')).not.toBeNull()
  })

  it('a plan lands through the deep link', async () => {
    const d = open()
    const board = upsertBoard(d, { ...A, title: 'Release plan', rows: [{ label: 'Tag', status: 'missing' }] }).boardId
    await bootApp(d)
    await choose('release plan', 'Release plan')
    expect(location.hash).toBe(`#item/${board}`)
    expect(document.getElementById('boards')?.hidden).toBe(false)
  })

  it('a session opens as its page in Agents', async () => {
    const d = open()
    work(d, 'mine', 'Painting the panel')
    work(d, 'theirs', 'Reviewing', { project: 'beta' })
    await bootApp(d)
    // jsdom reports no window focus once the launcher's focused field is removed; a browser keeps it
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await choose('reviewing', 'Reviewing')
    expect(document.getElementById('agents')?.hidden).toBe(false)
    expect(panel()?.hidden).toBe(false)
    // shown, not merely unhidden: no ancestor hides it (release 5, S1: the page is in Agents)
    expect(panel()?.closest('[hidden]')).toBeNull()
    expect(panel()?.dataset.session).toBe('theirs')
    expect(document.activeElement).toBe(panel()?.querySelector('#dashFocusTitle'))
  })
})

// #617 PR 1: where a session runs, in the session panel. The head's meta line says it; two controls
// act on it: "Open in claude.ai", an ordinary link built from a pattern-checked id only, and
// "Copy attach command". A row an older server wrote has none of the fields and the panel is as it was.
describe('where a session runs, in the session panel (#617)', () => {
  const placed = (d: Database.Database, session = 'mine') => {
    work(d, session, 'Painting the panel', { machine: 'hub', pane: '%3' })
    setActivityPlace(d, session, { desk: 'api', remote_session: 'session_abc123' })
  }
  const place = () => panel()!.querySelector<HTMLElement>('.sp-place')!
  // release 5 (S8): the facts are rows; joined, they read as the one line did
  const meta = () => [...document.querySelectorAll('#dashFocus .sp-fact dd')].map((el) => el.textContent).join(' · ')
  const writeText = () => {
    const fn = vi.fn(async (_text: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: fn } })
    return fn
  }
  afterEach(() => { Reflect.deleteProperty(navigator, 'clipboard') })

  it('says "machine · desk" in the head’s meta line, and shows the two controls', async () => {
    const d = open()
    placed(d)
    await bootApp(d)
    openCard('mine')
    expect(meta()).toContain('Copilot · terminal · hub · api')
    expect(place().hidden).toBe(false)
    const link = place().querySelector<HTMLAnchorElement>('a')!
    expect(link.textContent).toBe('Open in claude.ai')
    expect(link.getAttribute('href')).toBe('https://claude.ai/code/session_abc123')
    // an ordinary link: it leaves through the window's one link path, never a script or a bridge of its own
    expect([link.target, link.rel, link.dataset.linkKind]).toEqual(['_blank', 'noopener noreferrer', 'web'])
    expect([...place().querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Copy attach command'])
  })

  it('Copy attach command copies exactly tmux attach -t \'=<desk>\' through the page’s one clipboard path', async () => {
    const d = open()
    placed(d)
    const copy = writeText()
    await bootApp(d)
    openCard('mine')
    click(place().querySelector('button'))
    await settle()
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy).toHaveBeenCalledWith("tmux attach -t '=api'")
    expect(place().querySelector('button')?.textContent).toBe('Copied ✓')
    // the label goes back by itself
    await vi.advanceTimersByTimeAsync(2000)
    expect(place().querySelector('button')?.textContent).toBe('Copy attach command')
  })

  it('says "Copy failed" when the clipboard refuses and the fallback copy fails too, then goes back', async () => {
    const d = open()
    placed(d)
    const refused = vi.fn(async (_text: string) => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: refused } })
    // jsdom has no document.execCommand, so the selection-based fallback fails as it would on a page that forbids it
    expect((document as unknown as { execCommand?: unknown }).execCommand).toBeUndefined()
    await bootApp(d)
    openCard('mine')
    click(place().querySelector('button'))
    await settle()
    expect(refused).toHaveBeenCalledWith("tmux attach -t '=api'")
    expect(place().querySelector('button')?.textContent).toBe('Copy failed')
    await vi.advanceTimersByTimeAsync(2000)
    expect(place().querySelector('button')?.textContent).toBe('Copy attach command')
  })

  it('a row with none of the fields is the panel it was: the same meta line, no controls, nothing drawn', async () => {
    const d = open()
    work(d, 'mine', 'Painting the panel')
    work(d, 'twin', 'Painting the panel', { machine: 'hub' })
    setActivityPlace(d, 'twin', { desk: 'api', remote_session: 'session_abc123' })
    await bootApp(d)
    openCard('twin')
    const withPlace = meta()
    expect(withPlace).toContain('hub · api')
    openCard('mine')
    expect(panel()!.dataset.session).toBe('mine')
    expect(meta()).toBe(withPlace.replace(' · hub · api', ''))
    expect(place().hidden).toBe(true)
    expect(place().querySelector('a, button')).toBeNull()
    expect(place().textContent).toBe('')
  })

  it('shows only the machine, and no control, for a session with no tmux and no Remote Control', async () => {
    const d = open()
    work(d, 'mine', 'Painting the panel', { machine: 'hub' })
    await bootApp(d)
    openCard('mine')
    expect(meta()).toMatch(/^Copilot · terminal · hub · last call /)
    expect(place().hidden).toBe(true)
  })

  it('draws a control only for a value that passes its pattern, and never builds a link or command from text', async () => {
    const d = open()
    placed(d)
    const raw = d.prepare(`UPDATE activity SET desk = ?, remote_session = ? WHERE session = ?`)
    raw.run("api'; touch /tmp/x; '", 'javascript:alert(1)', 'mine')
    const copy = writeText()
    await bootApp(d)
    openCard('mine')
    expect(meta()).not.toContain('touch')
    expect(place().hidden).toBe(true)
    expect(place().querySelector('a, button')).toBeNull()
    expect(panel()!.querySelector('a[href^="javascript"]')).toBeNull()
    raw.run('api', 'https://evil.example/session_abc', 'mine')
    await pollTick()
    await settle()
    expect(place().querySelector('a')).toBeNull()
    expect([...place().querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Copy attach command'])
    click(place().querySelector('button'))
    await settle()
    expect(copy).toHaveBeenCalledWith("tmux attach -t '=api'")
  })

  it('follows the session: a desk that goes away takes its control with it at the next poll', async () => {
    const d = open()
    placed(d)
    await bootApp(d)
    openCard('mine')
    expect(place().querySelector('button')).not.toBeNull()
    setActivityPlace(d, 'mine', { desk: null, remote_session: 'session_abc123' })
    await pollTick()
    await settle()
    expect(place().querySelector('button')).toBeNull()
    expect(place().querySelector('a')?.getAttribute('href')).toBe('https://claude.ai/code/session_abc123')
    expect(meta()).not.toContain('hub · api')
  })

  it('clears the head’s link, Copy and the desk when the session leaves while its page is open (C3)', async () => {
    const d = open()
    placed(d)
    await bootApp(d)
    openCard('mine')
    expect(place().hidden).toBe(false)
    endActivity(d, 'mine')
    await pollTick()
    await settle()
    expect(panel()!.hidden).toBe(false)
    expect(panel()!.querySelector<HTMLElement>('.dash-focus-gone')!.hidden).toBe(false)
    expect(place().hidden).toBe(true)
    expect(panel()!.querySelector('.dash-focus-place')!.innerHTML).toBe('')
    expect(panel()!.querySelector<HTMLElement>('.sp-desk')!.hidden).toBe(true)
    expect(panel()!.querySelector<HTMLElement>('.sp-more')!.hidden).toBe(true)
  })
})

// #617 PR 4b: Open desk in the session panel, on the hub's page shown from another Mac, where
// agentInboxDesk.available() answers { open: true }. It sits before Copy attach command, which stays.
describe('Open desk in the session panel (#617 PR 4b)', () => {
  const placed = (d: Database.Database, session = 'mine') => {
    work(d, session, 'Painting the panel', { machine: 'hub', pane: '%3' })
    setActivityPlace(d, session, { desk: 'api', remote_session: 'session_abc123' })
  }
  const place = () => panel()!.querySelector<HTMLElement>('.sp-place')!
  const labels = () => [...place().querySelectorAll('button')].map((el) => el.textContent)
  // release 5 (S8): Open desk is behind the page's "…"
  const deskBox = () => panel()!.querySelector<HTMLElement>('.sp-desk')!
  const more = () => {
    const button = panel()!.querySelector<HTMLElement>('.sp-more')!
    if (button.getAttribute('aria-expanded') !== 'true') click(button)
  }
  function hubDesk(open = true) {
    // every subscriber: the page's hub mode and Open desk each listen
    const listeners = new Set<(value: unknown) => void>()
    const desk = {
      answer: { open },
      available: vi.fn(async () => desk.answer),
      open: vi.fn(async (_request: { session: string }): Promise<unknown> => ({ ok: true })),
      // the hub's page: hub mode, as electron/remote-preload.cjs answers there
      connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '2.13.0' })),
      onConnection: vi.fn((callback: (value: unknown) => void) => { listeners.add(callback); return () => { listeners.delete(callback) } }),
      emit: () => { for (const listener of [...listeners]) listener({ mode: 'hub', label: 'studio', state: 'online', version: '2.13.0' }) },
    }
    Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: desk })
    return desk
  }
  afterEach(() => { Reflect.deleteProperty(window, 'agentInboxDesk') })

  it('shows Copy attach command in the head and Open desk behind “…” where the page offers it, for a session with a desk', async () => {
    const d = open()
    placed(d)
    work(d, 'bare', 'No desk here', { machine: 'hub' })
    hubDesk()
    await bootApp(d)
    openCard('mine')
    expect(labels()).toEqual(['Copy attach command'])
    more()
    expect([...deskBox().querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Open desk'])
    click(panel()!.querySelector('.sp-back'))
    openCard('bare')
    expect(place().querySelector('button')).toBeNull()
    expect(deskBox().querySelector('button')).toBeNull()
    expect(panel()!.querySelector<HTMLElement>('.sp-more')!.hidden).toBe(true)
  })

  it('shows no Open desk where available() says no, and adds it when a connection change says yes', async () => {
    const d = open()
    placed(d)
    const desk = hubDesk(false)
    await bootApp(d)
    openCard('mine')
    expect(labels()).toEqual(['Copy attach command'])
    expect(deskBox().querySelector('button')).toBeNull()
    desk.answer = { open: true }
    desk.emit()
    await settle()
    expect(labels()).toEqual(['Copy attach command'])
    more()
    expect([...deskBox().querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Open desk'])
  })

  it('a click sends the row’s session, disables the button while it runs, then says Opened', async () => {
    const d = open()
    placed(d)
    const desk = hubDesk()
    let release!: (value: unknown) => void
    desk.open.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    await bootApp(d)
    openCard('mine')
    more()
    const button = () => deskBox().querySelector<HTMLButtonElement>('.dash-focus-place-desk')!
    click(button())
    await settle()
    expect(desk.open.mock.calls).toEqual([[{ session: 'mine' }]])
    expect(button().disabled).toBe(true)
    release({ ok: true })
    await settle()
    expect([button().disabled, button().textContent]).toEqual([false, 'Opened'])
    // the panel stays open on its session
    expect(panel()!.dataset.session).toBe('mine')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(button().textContent).toBe('Open desk')
  })

  it('says a refusal in one sentence beside the button, for 6 seconds', async () => {
    const d = open()
    placed(d)
    const desk = hubDesk()
    desk.open.mockResolvedValue({ ok: false, reason: 'no_command' })
    await bootApp(d)
    openCard('mine')
    more()
    click(deskBox().querySelector('.dash-focus-place-desk'))
    await settle()
    const note = deskBox().querySelector<HTMLElement>('.dash-focus-place-desk-note')!
    expect([note.hidden, note.textContent]).toEqual([false, 'Set the Open desk command in Settings → Macs on this Mac first.'])
    await vi.advanceTimersByTimeAsync(6_000)
    expect([note.hidden, note.textContent]).toEqual([true, ''])
  })
})
