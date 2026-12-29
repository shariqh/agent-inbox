// @vitest-environment jsdom
// Release 4, pull request 1: the launcher on the page (C1 to C10, T1, L8, L9, V1). What each row and tile lands
// on, the leave question over a launch dialog, the Archived group, the recent places, the views and a guest's
// rows, a target gone between polls, and ⌘K before any data. Synthetic values: studio, laptop, garden, kitchen,
// orchard, pear.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  archiveBoard, closeProject, getBoard, insertItem, listBoards, replyItem, upsertActivity, upsertBoard,
} from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import type { ChatEntry, ChatIndex } from '../../src/chat-index.js'
import { GUEST_HIDDEN } from '../../public/guest-view.js'
import { RECENT_KEY } from '../../public/launcher.js'
import { HUB, ask as allAsk, freshDb as freshAllDb } from '../all-fixtures.js'
import {
  advanceClock, bootApp, click, freshDb, pollTick, row, settle, T0, type, useDomTest,
} from './harness.js'
import type { BootOptions } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'
import { agent, fakeMesh } from './agent-cards-fake.js'
import { scratchDir } from '../scratch.js'

useDomTest()
useAllBridges()

let db: Database.Database | null = null
afterEach(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.remove()
  await vi.advanceTimersByTimeAsync(300)
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxLaunch')
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const A = { stream: '', agent: 'claude-code' }
const DAY = 86_400_000

function key(target: EventTarget | null, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  ;(target ?? document.body).dispatchEvent(event)
  return event
}
const here = () => document.activeElement ?? document.body
const launcher = () => document.getElementById('launcher')
const field = () => document.getElementById('launcherInput') as HTMLInputElement
const options = () => [...document.querySelectorAll<HTMLElement>('#searchResults [role="option"]')]
const groups = () => [...document.querySelectorAll<HTMLElement>('#searchResults .search-result-group')]
const group = (kind: string) => document.querySelector<HTMLElement>(`#searchResults .search-result-group[data-launcher-kind="${kind}"]`)
const labelOf = (g: Element | null) => g?.querySelector('.search-result-group-label')?.textContent ?? null
const titles = (g: Element | null) => [...(g?.querySelectorAll('.search-result-main') ?? [])].map((n) => n.textContent)
const chosen = () => document.querySelector<HTMLElement>('#searchResults [aria-selected="true"]')
const activeTab = () => document.querySelector('#tabs .tab[aria-selected="true"]')?.getAttribute('data-tab')
const enter = (init: KeyboardEventInit = {}) => key(field(), { key: 'Enter', ...init })

async function openLauncher(): Promise<void> {
  if (!launcher()) key(here(), { key: 'k', metaKey: true })
  expect(launcher()).not.toBeNull()
  await settle()
}
async function search(query: string): Promise<void> {
  await openLauncher()
  type(field(), query)
  await vi.advanceTimersByTimeAsync(200)
}
/** Chooses the option whose title is `title` by the pointer, then runs it with Enter. */
async function choose(title: string, init: KeyboardEventInit = {}): Promise<void> {
  const option = options().find((o) => o.querySelector('.search-result-main')?.textContent === title)
  expect(option, `an option titled ${title}`).toBeTruthy()
  option!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  enter(init)
  await settle()
}

// a stand-in for main's launch bridge, enough for New session to open and start
function launchBridge() {
  let finish: (() => void) | null = null
  const api = {
    available: vi.fn(async () => ({ owned: true, enabled: true, available: true, canEnable: true })),
    setEnabled: vi.fn(async () => ({ ok: true, enabled: true })),
    start: vi.fn(() => new Promise((resolve) => { finish = () => resolve({ ok: true, launch: '11111111-2222-4333-8444-555555555555' }) })),
    onStartProgress: vi.fn(() => true),
    chooseFolder: vi.fn(async () => ({ ok: true, folder: '/work/garden', project: 'garden', repository: true })),
  }
  Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: api })
  return { api, finish: () => finish?.() }
}
const launchDialog = () => document.querySelector<HTMLDialogElement>('dialog.launch-dialog')
const prompt = () => launchDialog()?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]') ?? null
async function openNewSession(): Promise<void> {
  click(document.querySelector('#dashboard .working-lane > .ah-lane-head .ah-new'))
  await settle()
  expect(launchDialog()).not.toBeNull()
}

const working = (d: Database.Database, session: string, project: string, doing: string) =>
  upsertActivity(d, { session, project, stream: '', agent: 'claude-code', doing, host: 'claude-code' } as never)

describe('the launcher on the page', () => {
  it('the tiles land', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    advanceClock()
    insertItem(d, { project: 'kitchen', ...A, kind: 'question', title: 'Bake on Sunday?' })
    working(d, 's1', 'garden', 'Planting')
    working(d, 's2', 'kitchen', 'Baking')
    const made = upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [
      { label: 'Buy seeds', status: 'blocked', note: 'Seeds are needed.', next_step: 'Buy the seeds', action_owner: 'task', impact: 'Planting' },
    ] } as never)
    await bootApp(d)
    await pollTick()
    await openLauncher()
    const tiles = () => [...document.querySelectorAll<HTMLElement>('#searchResults .launcher-tile')]
    expect(tiles().map((t) => t.dataset.tile)).toEqual(['answer', 'agents', 'plan', 'find'])
    expect(tiles().map((t) => t.querySelector('.launcher-tile-sub')?.textContent)).toEqual(['3 waiting', '2 working', '1 needs you', 'Answers, notes, chats'])
    expect(chosen()?.dataset.tile).toBe('answer')
    enter()
    await settle()
    expect(launcher()).toBeNull()
    // the first of Home's queue opens: the plan's blocked step leads it
    expect([...document.querySelectorAll('.nrow-card')].map((c) => c.textContent)).toEqual([expect.stringContaining('Buy the seeds')])

    await openLauncher()
    key(field(), { key: 'ArrowRight' })
    expect(chosen()?.dataset.tile).toBe('agents')
    enter()
    await settle()
    // release 5 (K1): the tile opens Agents, its heading focused
    expect(document.activeElement?.id).toBe('agentsTitle')

    await openLauncher()
    key(field(), { key: 'ArrowRight' })
    key(field(), { key: 'ArrowRight' })
    enter()
    await settle()
    expect(activeTab()).toBe('boards')
    expect(document.querySelector(`#boards [data-card-id="${made.boardId}"]`)).toBeTruthy()

    await openLauncher()
    for (let i = 0; i < 3; i++) key(field(), { key: 'ArrowRight' })
    enter()
    await settle()
    expect(activeTab()).toBe('find')
    expect(document.activeElement?.id).toBe('findQuery')

    // a project chosen in the rail: the first tile still counts every project's asks (the plan's blocked step
    // is one of them, as it is on Home)
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    click(document.querySelector('#rail .rail-tab[data-project="kitchen"]'))
    await settle()
    await openLauncher()
    expect(tiles()[0]?.querySelector('.launcher-tile-sub')?.textContent).toBe('3 waiting')
  })

  it('on a filtered page the Find row counts every project and clears the filters', async () => {
    const d = freshDb()
    db = d
    for (let n = 1; n <= 7; n++) {
      insertItem(d, { project: n <= 4 ? 'garden' : 'kitchen', stream: '', agent: n % 2 ? 'claude-code' : 'copilot', kind: 'question', title: `Pick pear ${n}` })
      advanceClock()
    }
    await bootApp(d)
    click(document.querySelector('#rail .rail-tab[data-project="kitchen"]'))
    await settle()
    const select = document.getElementById('agentSelect') as HTMLSelectElement
    select.value = 'copilot'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    await search('pick pear')
    expect(group('Ask')?.querySelectorAll('[role="option"]')).toHaveLength(6)
    const find = document.querySelector<HTMLElement>('#searchResults .search-result-find')
    expect(find?.textContent).toBe('All 7 results in Find')
    key(field(), { key: 'ArrowUp' })
    expect(chosen()).toBe(find)
    enter()
    await settle()
    expect(document.getElementById('projectChip')?.hidden).toBe(true)
    expect((document.getElementById('agentSelect') as HTMLSelectElement).value).toBe('')
    expect(activeTab()).toBe('find')
    expect(document.querySelector('#find [data-find-chip="all"]')?.getAttribute('aria-pressed')).toBe('true')
    expect((document.getElementById('findQuery') as HTMLInputElement).value).toBe('pick pear')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(document.querySelectorAll('#findList > .find-row')).toHaveLength(7)
  })

  it('an aged note is never under Answered before', async () => {
    const d = freshDb()
    db = d
    vi.setSystemTime(T0 - 9 * DAY)
    insertItem(d, { project: 'garden', ...A, kind: 'note', title: 'Compost turned over' })
    vi.setSystemTime(T0)
    await bootApp(d)
    await search('compost')
    await vi.advanceTimersByTimeAsync(3000)
    await settle()
    expect(titles(group('Note'))).toEqual(['Compost turned over'])
    expect(groups().map(labelOf)).not.toContain('Answered before')
  })

  it('choosing a place over New session with text asks first', async () => {
    const d = freshDb()
    db = d
    const { api } = launchBridge()
    await bootApp(d)
    await pollTick()
    await openNewSession()
    type(prompt(), 'plant the beans')
    prompt()!.focus()
    await search('plans')
    await choose('Plans')
    expect(document.querySelector('#launcher .launcher-leave')).not.toBeNull()
    expect(document.getElementById('launcherLeaveText')?.textContent).toBe('Leave New session? What you typed is kept for next time.')
    click(document.querySelector('#launcher button[data-leave="stay"]'))
    await settle()
    expect(launcher()).toBeNull()
    expect(document.querySelector('dialog.launch-dialog[open]')).not.toBeNull()
    expect(document.activeElement).toBe(prompt())

    await search('plans')
    await choose('Plans')
    click(document.querySelector('#launcher button[data-leave="go"]'))
    await settle()
    expect(launchDialog()).toBeNull()
    expect(activeTab()).toBe('boards')

    // no text: no question
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openNewSession()
    type(prompt(), '')
    await search('plans')
    await choose('Plans')
    expect(document.querySelector('#launcher .launcher-leave')).toBeNull()
    expect(launchDialog()).toBeNull()
    expect(activeTab()).toBe('boards')

    // while a start runs, nothing runs
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openNewSession()
    type(prompt(), 'plant the beans')
    launchDialog()!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    expect(api.start).toHaveBeenCalled()
    await search('plans')
    await choose('Plans')
    expect(document.getElementById('launcherLeaveText')?.textContent).toBe('New session is starting. Stop it in its dialog first.')
    expect(document.querySelector('#launcher button[data-leave="go"]')).toBeNull()
    expect(activeTab()).toBe('dashboard')
  })

  it('choosing over the Keys sheet closes it', async () => {
    db = freshDb()
    await bootApp(db)
    click(document.getElementById('keyboardHelp'))
    await settle()
    expect(document.getElementById('keyboardbox')?.hidden).toBe(false)
    await search('plans')
    await choose('Plans')
    expect(activeTab()).toBe('boards')
    expect(document.getElementById('keyboardbox')?.hidden).toBe(true)
  })

  it('Archived projects: Enter peeks, ⌘Enter reopens, a guest gets no Reopen', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    insertItem(d, { project: 'orchard', ...A, kind: 'question', title: 'Prune the pears?' })
    insertItem(d, { project: 'orchard', ...A, kind: 'question', title: 'Pick the pears?' })
    closeProject(d, 'orchard')
    const bridge = await bootApp(d)
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    expect(launcher()).not.toBeNull()
    expect(groups().map(labelOf)).toEqual(['Archived projects (1)'])
    const only = options()[0]!
    expect(only.querySelector('.search-result-context')?.textContent).toBe('Archived · 2 waiting')
    expect(only.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter')
    expect(only.querySelector('.search-result-reopen')).not.toBeNull()
    enter()
    await settle()
    expect(launcher()).toBeNull()
    expect(document.querySelector('.closed-banner')).not.toBeNull()
    expect(document.querySelector('#projectChip .project-chip-name')?.textContent).toBe('orchard')

    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    enter({ metaKey: true })
    await settle()
    expect(bridge.posts.map((p) => p.url)).toContain('/api/projects/reopen')

    // a guest of the same hub
    const g = freshDb()
    insertItem(g, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    insertItem(g, { project: 'orchard', ...A, kind: 'question', title: 'Prune the pears?' })
    closeProject(g, 'orchard')
    const requests = await bootGuest(g, ['garden', 'orchard'])
    await search('orchard')
    expect(titles(group('Archived project'))).toEqual(['orchard'])
    expect(document.querySelector('#searchResults .search-result-reopen')).toBeNull()
    enter({ metaKey: true })
    await settle()
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
    g.close()
  })

  it('no archived group at 0', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    await bootApp(db)
    expect(document.getElementById('closedProjectsTrigger')).toBeNull()
    await search('garden')
    expect(group('Archived project')).toBeNull()
    expect(group('Project')).not.toBeNull()
  })

  it('quiet sessions are found', async () => {
    const d = freshDb()
    db = d
    upsertActivity(d, { session: 'q1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Mulching the roses', idle: true } as never)
    await bootApp(d)
    await search('mulching')
    const option = group('Session')?.querySelector('[role="option"]')
    expect(option?.querySelector('.search-result-context')?.textContent).toMatch(/quiet$/)
    await choose('Mulching the roses')
    expect(document.querySelector<HTMLElement>('#dashboard .dash-focus')?.hidden).toBe(false)
  })

  it('a plan matched by a step opens at that step, and shows that step', async () => {
    const d = freshDb()
    db = d
    upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [
      { label: 'Buy seeds', status: 'done' }, { label: 'Prune the pear trees', status: 'partial' },
    ] } as never)
    const step = getBoard(d, 'garden', 'Garden release')!.rows.find((r) => r.label === 'Prune the pear trees')!
    await bootApp(d)
    await search('prune')
    const option = group('Plan')?.querySelector('[role="option"]')
    expect(option?.querySelector('.search-result-match-source')?.textContent).toBe('Plan row')
    expect(option?.querySelector('.search-result-match mark')?.textContent?.toLowerCase()).toBe('prune')
    await choose('Garden release')
    await settle()
    expect(activeTab()).toBe('boards')
    expect(document.querySelector('#boards .search-jump-highlight')?.closest<HTMLElement>('[data-row-id]')?.dataset.rowId).toBe(step.id)
  })

  it('an ask found by its project names the project once, in its sub-line, with no evidence line', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Pick pear 1' })
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?', detail: 'The orchard beds or the ones by the gate.' })
    await bootApp(d)
    await search('gard')
    const asks = [...(group('Ask')?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const pear = asks.find((o) => o.querySelector('.search-result-main')?.textContent === 'Pick pear 1')
    expect(pear?.querySelector('.search-result-context')?.textContent).toBe('Ask · garden')
    expect(pear?.querySelector('.search-result-match')).toBeNull()
    await search('orchard')
    const bed = group('Ask')?.querySelector('[role="option"]')
    // a match the sub-line does not show keeps its evidence line
    expect(bed?.querySelector('.search-result-match mark')?.textContent?.toLowerCase()).toBe('orchard')
  })

  it('recents remember places, not tiles', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    await bootApp(db)
    await search('garden')
    await choose('garden')
    await openLauncher()
    const recent = () => group('Recent')
    expect(titles(recent())[0]).toBe('garden')
    expect(recent()?.querySelector('[role="option"] .project-disc')).not.toBeNull()
    const stored = localStorage.getItem(RECENT_KEY)
    for (let i = 0; i < 3; i++) key(field(), { key: 'ArrowRight' })
    expect(chosen()?.dataset.tile).toBe('find')
    enter()
    await settle()
    expect(localStorage.getItem(RECENT_KEY)).toBe(stored)
    await openLauncher()
    expect(titles(group('Recent'))).toEqual(['garden'])
  })

  it('a Project row filters as a mark does, and never archives', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    insertItem(db, { project: 'kitchen', ...A, kind: 'question', title: 'Bake on Sunday?' })
    const bridge = await bootApp(db)
    await search('garden')
    await choose('garden')
    expect(document.getElementById('projectChip')?.hidden).toBe(false)
    expect(document.querySelector('#projectChip .project-chip-name')?.textContent).toBe('garden')
    expect(document.querySelector('#rail .rail-tab[data-project="garden"]')).not.toBeNull()
    expect(bridge.posts.map((p) => p.url)).not.toContain('/api/projects/close')
    const rail = document.getElementById('rail')!.innerHTML
    await search('garden')
    await choose('garden')
    expect(document.querySelector('#projectChip .project-chip-name')?.textContent).toBe('garden')
    expect(document.getElementById('rail')!.innerHTML).toBe(rail)
    expect(bridge.posts).toEqual([])
  })

  it('a Project row lands on its mark and an Archived row on the Archived trigger, never on body (WC-2)', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    insertItem(db, { project: 'kitchen', ...A, kind: 'question', title: 'Bake on Sunday?' })
    insertItem(db, { project: 'orchard', ...A, kind: 'question', title: 'Prune the pears?' })
    closeProject(db, 'orchard')
    await bootApp(db)
    const mark = () => document.querySelector('#rail .rail-tab[data-project="garden"]')
    await search('garden')
    await choose('garden')
    expect(document.activeElement).toBe(mark())
    // the filter already chosen: the row still lands on the mark
    document.getElementById('search')!.focus()
    await search('garden')
    await choose('garden')
    expect(document.activeElement).toBe(mark())
    await search('orchard')
    await choose('orchard')
    expect(document.querySelector('#projectChip .project-chip-name')?.textContent).toBe('orchard')
    expect(document.activeElement).toBe(document.getElementById('closedProjectsTrigger'))
    expect(document.getElementById('railTip')?.hidden ?? true).toBe(true)
  })

  it('a guide page or the Keys sheet opened from the launcher gives focus back where the launcher opened (WC-4)', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    await bootApp(db)
    const gear = document.getElementById('gear')!
    gear.focus()
    await search('get started')
    await choose('Get started with Agent Inbox')
    expect(document.getElementById('guideSheet')?.hidden).toBe(false)
    click(document.querySelector('#guideSheet .guide-close'))
    await settle()
    expect(document.activeElement).toBe(gear)

    gear.focus()
    await search('keyboard shortcuts')
    await choose('Keyboard shortcuts')
    expect(document.getElementById('keyboardbox')?.hidden).toBe(false)
    key(document.activeElement, { key: 'Escape' })
    await settle()
    expect(document.getElementById('keyboardbox')?.hidden).toBe(true)
    expect(document.activeElement).toBe(gear)
  })

  it('a Project row\'s disc holds one letter, as its Ask rows\' does, when two projects share a first letter (WV-2)', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which garden bed first?' })
    insertItem(db, { project: 'greenhouse', ...A, kind: 'question', title: 'Vent the greenhouse?' })
    await bootApp(db)
    await search('garden')
    const discOf = (g: Element | null) => g?.querySelector('.search-result .project-disc')?.textContent
    expect(discOf(group('Project'))).toBe('g')
    expect(discOf(group('Ask'))).toBe('g')
  })

  it('a Chat row opens that chat on Find', async () => {
    db = freshDb()
    const chat = chatEntry(1, { title: 'Weed the garden beds' })
    await bootApp(db, { viewer: { chatIndex: chatIndex([chat]) } })
    await openLauncher()
    await settle()
    await search('weed')
    expect(titles(group('Chat'))).toEqual(['Weed the garden beds'])
    await choose('Weed the garden beds')
    expect(activeTab()).toBe('find')
    expect(document.querySelector('#find [data-find-chip="chats"]')?.getAttribute('aria-pressed')).toBe('true')
    const listed = document.querySelector(`#findList > [data-find-key="chat:claude:${chat.id}"]`)
    expect(listed?.querySelector(':scope > .find-row-body')).not.toBeNull()
    expect(document.activeElement).toBe(listed?.querySelector(':scope > .find-row-main'))
  })

  it('a Chat row lands on its chat when the Chats line names the other tool (WC-5)', async () => {
    db = freshDb()
    const chat = chatEntry(1, { title: 'Weed the garden beds' })
    await bootApp(db, { viewer: { chatIndex: chatIndex([chat]) } })
    await search('weed')
    await choose('Weed the garden beds')
    click(document.querySelector('#find [data-chats-tool="copilot"]'))
    await settle()
    expect(document.querySelector(`#findList > [data-find-key="chat:claude:${chat.id}"]`)).toBeNull()
    await search('weed')
    await choose('Weed the garden beds')
    const listed = document.querySelector(`#findList > [data-find-key="chat:claude:${chat.id}"]`)
    expect(listed).not.toBeNull()
    expect(document.activeElement).toBe(listed?.querySelector(':scope > .find-row-main'))
  })

  it('an ask answered elsewhere between polls: Enter keeps the launcher open and the row is gone', async () => {
    const d = freshDb()
    db = d
    const id = insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    await bootApp(d)
    await search('which bed')
    expect(titles(group('Ask'))).toEqual(['Which bed first?'])
    // The person presses the row as a poll lands: a press under a second old holds the paint (#38), so the row
    // still reads Ask while the data under it says answered. An open launcher repaints with every poll a press
    // does not hold, and a repainted row is an Answer that Enter rightly opens.
    const option = group('Ask')!.querySelector<HTMLElement>('[role="option"]')!
    replyItem(d, id, 'The front bed')
    for (let step = 0; step < 7; step += 1) {
      option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(titles(group('Ask'))).toEqual(['Which bed first?'])
    option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    enter()
    await settle()
    // nothing ran: the launcher is open with focus in its field
    expect(launcher()).not.toBeNull()
    expect(document.activeElement).toBe(field())
    await vi.advanceTimersByTimeAsync(200)
    expect(titles(group('Ask'))).toEqual([])
  })

  it('recents follow a plan into the archive', async () => {
    const d = freshDb()
    db = d
    const made = upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [{ label: 'Buy seeds', status: 'partial' }] } as never)
    await bootApp(d)
    await search('garden release')
    await choose('Garden release')
    await openLauncher()
    const recentRow = () => group('Recent')?.querySelector<HTMLElement>('[role="option"]') ?? null
    expect(recentRow()?.querySelector('.search-result-kind')?.textContent).toBe('Plan')
    key(field(), { key: 'Escape' })
    const board = listBoards(d).find((b) => b.id === made.boardId)!
    archiveBoard(d, board.id, board.revision)
    await pollTick()
    await openLauncher()
    expect(recentRow()?.querySelector('.search-result-kind')?.textContent).toBe('Archived plan')
    key(field(), { key: 'Escape' })
    d.prepare('DELETE FROM boards WHERE id = ?').run(made.boardId)
    await pollTick()
    await openLauncher()
    expect(group('Recent')).toBeNull()
    expect(JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')).toEqual([{ kind: 'Plan', id: `item:${made.boardId}` }])
  })

  it('⌘K before any data throws nothing', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'ship it?' })
    const bridge = await bootApp(d, { holdFetch: true })
    await search('ship')
    expect(document.getElementById('searchResults')?.getAttribute('aria-busy')).toBe('true')
    bridge.releaseFetch()
    await settle()
    await settle()
    expect(titles(group('Ask'))).toEqual(['ship it?'])
  })
})

describe('the launcher in each view (V1)', () => {
  it('this Mac lists chats, agent cards and Reopen', async () => {
    db = freshDb()
    insertItem(db, { project: 'orchard', ...A, kind: 'question', title: 'Prune the pears?' })
    closeProject(db, 'orchard')
    const fake = fakeMesh([agent('unslop', { state: 'not-running', reason: 'starts on its first call' })])
    await bootApp(db, { viewer: { mesh: fake.mesh, chatIndex: chatIndex([chatEntry(1, { title: 'Weed the orchard' })]) } })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector('.tab[data-tab="cards"]'))
    await settle()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openLauncher()
    await settle()
    await search('orchard')
    expect(titles(group('Chat'))).toEqual(['Weed the orchard'])
    expect(document.querySelector('#searchResults .search-result-reopen')).not.toBeNull()
    key(field(), { key: 'Escape' })
    await search('unslop')
    expect(titles(group('Agent card'))).toEqual(['unslop'])
    key(field(), { key: 'Escape' })
    await search('logs')
    expect(titles(group('Guide'))).toContain('Logs')
  })

  it('All names studio in a studio ask\'s sub-line and lists studio\'s archived project', async () => {
    const laptop = freshAllDb()
    const studio = freshAllDb()
    allAsk(laptop, { project: 'garden', title: 'Water the beds?' })
    allAsk(studio, { project: 'kitchen', title: 'Bake the pears?' })
    allAsk(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    closeProject(studio, 'orchard')
    await bootAll(laptop, studio)
    await search('bake')
    const option = group('Ask')?.querySelector('[role="option"]')
    expect(option?.querySelector('.search-result-context')?.textContent).toMatch(/studio/)
    key(field(), { key: 'Escape' })
    await search('orchard')
    expect(titles(group('Archived project'))).toEqual(['orchard'])
    key(field(), { key: 'Escape' })
    // the group's N is the trigger's count (a name open on the laptop and archived on studio counts too)
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    const n = /\((\d+)\)/.exec(labelOf(group('Archived project')) ?? '')?.[1]
    expect(n).toBe(/\((\d+)\)/.exec(document.getElementById('closedProjectsTrigger')?.getAttribute('aria-label') ?? '')?.[1])
    laptop.close()
    studio.close()
    void HUB
  })

  it('the other Mac\'s page lists Reopen and no chat from this Mac; a guest lists no chat, card, Reopen or help pages', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    insertItem(d, { project: 'orchard', ...A, kind: 'question', title: 'Prune the pears?' })
    closeProject(d, 'orchard')
    const owner = await bootGuest(d, undefined)
    await search('orchard')
    expect(document.querySelector('#searchResults .search-result-reopen')).not.toBeNull()
    expect(group('Chat')).toBeNull()
    expect(owner.some((r) => r.url.startsWith('/api/chats'))).toBe(false)
    key(field(), { key: 'Escape' })

    const guest = await bootGuest(d, ['garden', 'orchard'])
    await search('orchard')
    expect(document.querySelector('#searchResults .search-result-reopen')).toBeNull()
    for (const kind of ['Chat', 'Agent card']) expect(group(kind)).toBeNull()
    key(field(), { key: 'Escape' })
    await search('logs')
    expect(titles(group('Guide'))).not.toContain('Logs')
    key(field(), { key: 'Escape' })
    await search('what agents are told')
    expect(titles(group('Guide'))).not.toContain('What agents are told')
    expect(guest.some((r) => r.url.startsWith('/api/chats'))).toBe(false)
  })

  it('a guest\'s launcher reads no chats', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    const requests = await bootGuest(db, ['garden'])
    await openLauncher()
    await settle()
    expect(requests.filter((r) => r.url.startsWith('/api/chats'))).toEqual([])
  })

  it('a guest\'s rows reach no GUEST_HIDDEN control and send no write', async () => {
    const d = freshDb()
    db = d
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    upsertActivity(d, { session: 's1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Garden digging', host: 'claude-code' } as never)
    upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [{ label: 'Buy seeds', status: 'partial' }] } as never)
    const requests = await bootGuest(d, ['garden'])
    const hidden = GUEST_HIDDEN.join(',')
    const kinds = new Set<string>()
    for (let round = 0; round < 8; round++) {
      await search('garden')
      const pick = groups().find((g) => !kinds.has(g.dataset.launcherKind ?? ''))
      if (!pick) break
      kinds.add(pick.dataset.launcherKind ?? '')
      pick.querySelector('[role="option"]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
      enter()
      await settle()
      if (launcher()) key(field(), { key: 'Escape' })
      expect(document.activeElement?.matches(hidden) ?? false, pick.dataset.launcherKind).toBe(false)
    }
    expect([...kinds]).toEqual(expect.arrayContaining(['Project', 'Ask', 'Plan', 'Session']))
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
  })
})

// ── fixtures ─────────────────────────────────────────────────────────────────

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function chatEntry(n: number, over: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: uuid(n), tool: 'claude', title: `Chat ${n}`, titleAuto: false, project: 'garden',
    cwd: '/work/garden', branch: 'main', createdAt: new Date(T0 - 600 * 60_000).toISOString(),
    lastActiveAt: new Date(T0 - 60_000).toISOString(), live: false, pr: null, hidden: [], ...over,
  }
}
function chatIndex(chats: ChatEntry[]): ChatIndex {
  return { read: () => ({ chats, truncated: false, work: { filesRead: 0, bytesRead: 0 } }), readCopilot: () => null, claudeDays: () => 30 }
}

/** The hub's page on `d` as another Mac shows it: a guest's when `scope` names projects, else the owner's paired Mac's. */
async function bootGuest(d: Database.Database, scope: string[] | undefined): Promise<Array<{ method: string; url: string }>> {
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('launcher-guest-home-'), ...(scope ? { scope, guestOf: () => ({ login: 'friend@example.com', name: null, projects: scope, agents: [] }) } : {}) })
  const requests: Array<{ method: string; url: string }> = []
  // a second page in one test: the first page's timers stop and app.js runs again, as a reload does
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  vi.resetModules()
  const boot: BootOptions = {
    interceptFetch: async (input, init) => {
      requests.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input) })
      return await viewer.request(String(input), init)
    },
  }
  await bootApp(d, boot)
  await pollTick()
  await settle()
  return requests
}
