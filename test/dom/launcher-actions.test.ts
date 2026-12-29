// @vitest-environment jsdom
// Release 4, pull request 2: actions in the launcher (C8, C11, C14, C15, V1; the action table in
// public/palette.js). An action is listed only with its target and while its control is on the page, runs on the
// target that was in front when the launcher opened, presses the control (or calls what today's key calls) and
// makes no write of its own. Agent filters run through the select, Mac rows through the strip. Synthetic values:
// studio, laptop, garden, kitchen, owner@example.com.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { advanceBoardRow, closeProject, createLaunch, insertItem, listBoards, parkLaunch, resolveItem, upsertActivity, upsertBoard } from '../../src/store.js'
import type { ChatEntry, ChatIndex } from '../../src/chat-index.js'
import { createViewer } from '../../src/viewer.js'
import { ACTIONS } from '../../public/palette.js'
import { GUEST_HIDDEN, guestWriteAllowed } from '../../public/guest-view.js'
import { RECENT_KEY } from '../../public/launcher.js'
import { HUB, freshDb as freshAllDb } from '../all-fixtures.js'
import { releaseRuntime } from '../release-runtime.js'
import { scratchDir } from '../scratch.js'
import { bootAll, useAllBridges } from './all-page.js'
import type { AllPage } from './all-page.js'
import {
  advanceClock, answerInput, bootApp, changedPollTick, click, freshDb, holdPast, openChatRow, openFindChats, pollTick, row, searchFor, settle, showInbox, T0, type, useDomTest,
} from './harness.js'
import type { BootOptions, ViewerBridge } from './harness.js'
import { agent, fakeMesh } from './agent-cards-fake.js'
import { fakeBridge, server } from './agent-setup-fake.js'
import { REMOTE_ON, connectSettingsBridge, deskBridge, remoteBridge, updatesBridge } from './settings-bridges.js'

useDomTest()
useAllBridges()

const dbs: Database.Database[] = []
afterEach(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.remove()
  await vi.advanceTimersByTimeAsync(300)
  for (const d of dbs.splice(0)) d.close()
  for (const name of [
    'agentInboxUpdates', 'agentInboxSetup', 'agentInboxLaunch', 'agentInboxLinks', 'agentInboxLinkSettings',
    'agentInboxRemoteEntry', 'agentInboxConnect', 'agentInboxDesk', 'agentInboxShared', 'agentInboxMesh',
  ]) Reflect.deleteProperty(window, name)
  document.body.replaceChildren()
})

const SOIL = 'Which soil for the beds?'
const WATER = 'Water the beds tonight?'

/** Two asks in garden from two agents, the first (with options Loam and Compost mix) asked by the idle session k2; a plan with a row waiting on the person. */
function seed(d: Database.Database = freshDb()) {
  if (!dbs.includes(d)) dbs.push(d)
  upsertActivity(d, { session: 'k2', agent: 'claude-code', project: 'garden', stream: 'main', doing: 'Planting the beds', idle: true, claim: false, receives_messages: true })
  advanceClock()
  const soil = insertItem(d, {
    project: 'garden', stream: 'main', agent: 'claude-code', session: 'k2', kind: 'question', title: SOIL,
    options: [{ label: 'Loam' }, { label: 'Compost mix' }],
  } as never)
  advanceClock()
  const water = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: WATER })
  advanceClock()
  upsertBoard(d, {
    project: 'garden', stream: 'main', agent: 'claude-code', title: 'Spring planting',
    rows: [{ label: 'Order seeds', status: 'blocked', note: 'Seeds are needed.', next_step: 'Order the seeds', action_owner: 'task', impact: 'Planting' }],
  } as never)
  return { db: d, soil, water }
}

/** The other Mac's page: the hub view's bridge, as electron/remote-preload.cjs exposes it. */
function otherMac() {
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: {
      available: vi.fn(async () => ({ open: false })),
      connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
      onConnection: vi.fn(() => () => {}),
      retry: vi.fn(async () => ({ ok: false })),
    },
  })
}

async function bootGuest(d: Database.Database): Promise<ViewerBridge> {
  const viewer = createViewer(d, {
    agentHome: scratchDir('launcher-actions-guest-'),
    scope: ['garden'],
    guestOf: () => ({ login: 'owner@example.com', name: null, projects: ['garden'], agents: [] }),
  })
  otherMac()
  return await bootApp(d, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
}

const LAUNCH = '11111111-2222-4333-8444-555555555555'

/** The stand-in launch bridge, as test/dom/driven-sessions.test.ts installs it, with sessions allowed. */
function launchBridge() {
  const api = {
    available: vi.fn(async () => ({ owned: true, enabled: true, available: true, canEnable: true })),
    setEnabled: vi.fn(async (enabled: boolean) => ({ ok: true, enabled })),
    start: vi.fn(async (_request: unknown) => ({ ok: true, launch: LAUNCH })),
    stop: vi.fn(async (_id: string) => ({ ok: true, status: 'stopping' })),
    close: vi.fn(async (_id: string) => ({ ok: true, killed: false })),
    resume: vi.fn(async (_id: string) => ({ ok: true, launch: LAUNCH })),
    resumeWithBudget: vi.fn(async (_request: unknown) => ({ ok: true, launch: LAUNCH }) as Record<string, unknown>),
    approve: vi.fn(async (_value: unknown) => ({ ok: true })),
    chooseWorktreeRoot: vi.fn(async () => ({ ok: false })),
    resetWorktreeRoot: vi.fn(async () => ({ ok: true })),
    onStartProgress: vi.fn(() => true),
    setMaxSessions: vi.fn(async (n: number) => ({ ok: true, maxSessions: n })),
    removeWorktree: vi.fn(async (_id: string) => ({ ok: true }) as Record<string, unknown>),
    openWorktree: vi.fn(async (_id: string) => ({ ok: true }) as Record<string, unknown>),
    takeOver: vi.fn(async (_id: string) => ({ ok: true }) as Record<string, unknown>),
    continueChat: vi.fn(async (_request: unknown): Promise<Record<string, unknown>> => ({ ok: false, cancelled: true, error: 'Not continued.' })),
    chooseFolder: vi.fn(async () => ({ ok: true, folder: '/work/garden', project: 'garden', repository: true }) as Record<string, unknown>),
  }
  Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: api })
  return api
}

/** A parked launch with a session to resume, whose card offers "Take over in Terminal" (as driven-sessions.test.ts seeds one). */
function parkedLaunch(d: Database.Database) {
  createLaunch(d, {
    id: LAUNCH, host: 'copilot', project: 'garden', stream: 'main', cwd: '/work/garden', mode: 'ask', model: 'claude-haiku-4.5',
    budgetActiveMs: 7_200_000, budgetToolCalls: 500, prompt: 'Fix it.', specVersion: 1, driverPid: 4242,
  } as never)
  parkLaunch(d, LAUNCH, { acpSession: 'acp-1', activeMs: 10, toolCalls: 3 })
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function chat(n: number, over: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: uuid(n), tool: 'copilot', title: `Chat ${n}`, titleAuto: false, project: 'garden',
    cwd: '/work/garden', branch: 'main', createdAt: new Date(T0 - 600 * 60_000).toISOString(),
    lastActiveAt: new Date(T0 - n * 60_000).toISOString(), live: false, pr: null, hidden: [], ...over,
  }
}
function chatViewer(chats: ChatEntry[]): BootOptions['viewer'] {
  const chatIndex: ChatIndex = {
    read: () => ({ chats, truncated: false, work: { filesRead: 0, bytesRead: 0 } }),
    readCopilot: () => null,
    claudeDays: () => 30,
  }
  return { chatIndex }
}

// ── the page ────────────────────────────────────────────────────────────────
const launcher = () => document.getElementById('launcher')
const field = () => document.getElementById('launcherInput') as HTMLInputElement
const option = (id: string) => document.querySelector<HTMLElement>(`#searchResults [role="option"][data-entry="${CSS.escape(id)}"]`)
const optionIds = (kind?: string) =>
  [...document.querySelectorAll<HTMLElement>(`#searchResults ${kind ? `[data-launcher-kind="${kind}"] ` : ''}[role="option"]`)].map((o) => o.dataset.entry ?? '')
const titleOf = (id: string) => option(id)?.querySelector('.search-result-main')?.textContent ?? null
const subOf = (id: string) => option(id)?.querySelector('.search-result-context')?.textContent ?? null
const keysOf = (id: string) => option(id)?.querySelector('.search-result-keys')?.textContent ?? ''
const titled = (title: string) => [...document.querySelectorAll<HTMLElement>('#searchResults [role="option"]')]
  .find((o) => o.querySelector('.search-result-main')?.textContent === title) ?? null
const panel = () => document.querySelector<HTMLElement>('#dashFocus')!
const card = (key: string) => [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === key) ?? null
const posts = (bridge: ViewerBridge) => bridge.posts.map((p) => p.url)

function key(target: EventTarget | null, init: KeyboardEventInit) {
  ;(target ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}
/** Points at `node` (an option) and presses Enter in the field, then settles. */
async function chooseNode(node: HTMLElement | null, label: string) {
  expect(node, label).not.toBeNull()
  node!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  key(field(), { key: 'Enter' })
  await settle()
}
const choose = (id: string) => chooseNode(option(id), `an option ${id}`)
const chooseTitled = (title: string) => chooseNode(titled(title), `an option titled ${title}`)
async function escape() {
  if (launcher()) key(field(), { key: 'Escape' })
  await settle()
}
/** Focuses Settings' gear, so the launcher opens from it (its way back, launcherWayBack). */
function fromGear(): HTMLElement {
  const gear = document.getElementById('gear')!
  gear.focus()
  expect(document.activeElement).toBe(gear)
  return gear
}
/** Opens `id`'s ask on Home, as a click on its Needs-you row does. */
async function openAsk(id: string) {
  click(row(id))
  await settle()
}
/**
 * A New session dialog with words typed in it: a draft in use, so a poll's data comes in (lastData, the rail) while
 * the page holds its lists and the open launcher's list as they were painted (renderIfIdle).
 */
async function draftInNewSession() {
  click(document.querySelector('#dashboard .working-lane > .ah-lane-head .ah-new'))
  await settle()
  const prompt = document.querySelector<HTMLTextAreaElement>('dialog.launch-dialog textarea[name="prompt"]')
  type(prompt, 'plant the beans')
  prompt!.focus()
}
const leaveAsked = () => document.querySelector('#launcher .launcher-leave') !== null

/** Opens session `key`'s panel from its card. */
async function openSession(cardKey: string) {
  click(card(cardKey)?.querySelector('.sc-doing'))
  await settle()
}

// what a request is, with the ask's id put back as `:id`, so two boots' requests compare
// (the intent ids are made fresh for every request, so they are only checked to be there)
function shape(post: { url: string; init?: RequestInit }, id: string) {
  const body = post.init?.body ? JSON.parse(String(post.init.body)) as Record<string, unknown> : null
  for (const name of ['intent_client_id', 'intent_action_id']) if (body && typeof body[name] === 'string') body[name] = 'fresh'
  return { url: post.url.replace(id, ':id'), body }
}
const apiPosts = (bridge: ViewerBridge) => bridge.posts.filter((p) => p.url.startsWith('/api/'))

describe('an action and its target (C11)', () => {
  it('an action shows only with its target', async () => {
    const { db, soil } = seed()
    await bootApp(db)
    // on Plans no ask is in front
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await searchFor('Decline')
    expect(optionIds()).not.toContain('action:act-11')
    await escape()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openAsk(soil)
    await searchFor('Decline')
    expect(optionIds('Action')).toContain('action:act-11')
    expect(subOf('action:act-11')).toBe(`Action · ${SOIL}`)
  })

  // the request the launcher's row sends, and the one E (or 1) sends in a boot of its own
  const sent: Record<string, ReturnType<typeof shape>[]> = {}
  it('Resolve takes today\'s path', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    await searchFor('Resolve')
    await choose('action:act-01')
    await settle()
    expect(apiPosts(bridge)).toEqual([])
    await holdPast()
    sent['resolve'] = apiPosts(bridge).map((p) => shape(p, soil))
    expect(sent['resolve'].map((p) => p.url)).toEqual(['/api/items/:id/resolve'])
  })
  it('E sends the same request on the same ask', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    await settle()
    await holdPast()
    expect(apiPosts(bridge).map((p) => shape(p, soil))).toEqual(sent['resolve'])
  })

  it('an option answers as its digit does', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    await searchFor('Loam')
    expect(titleOf('action:act-15:0')).toBe('Answer with an option: Loam')
    expect(keysOf('action:act-15:0')).toBe('1')
    await choose('action:act-15:0')
    await settle()
    expect(apiPosts(bridge)).toEqual([])
    await holdPast()
    sent['option'] = apiPosts(bridge).map((p) => shape(p, soil))
    expect(sent['option'].map((p) => p.url)).toEqual(['/api/items/:id/reply'])
  })
  it('1 sends the same request on the same ask', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    row(soil)!.focus()
    key(row(soil), { key: '1' })
    await settle()
    await holdPast()
    expect(apiPosts(bridge).map((p) => shape(p, soil))).toEqual(sent['option'])
  })

  it('a press action presses the control on the page', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    expect(row(soil)?.querySelector('[data-press-control="snooze:Not now · 4h"]')).not.toBeNull()
    await searchFor('Not now')
    await choose('action:act-05')
    await settle()
    await holdPast()
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([`/api/items/${soil}/snooze`])
  })

  it('an action runs on the ask that was in front when the launcher opened', async () => {
    const { db, soil, water } = seed()
    const bridge = await bootApp(db)
    await pollTick()
    // the second ask becomes the list's selected ask
    await openAsk(water)
    // the session's panel, with focus in the first ask's block there
    await openSession('session:k2')
    const block = panel().querySelector<HTMLElement>(`[data-panel-ask="${soil}"]`)!
    expect(block).not.toBeNull()
    const inside = block.querySelector<HTMLElement>('button, textarea, input, [tabindex]') ?? block
    if (inside === block) block.tabIndex = -1
    inside.focus()
    expect(block.contains(document.activeElement)).toBe(true)
    await searchFor('Resolve')
    expect(subOf('action:act-01')).toBe(`Action · ${SOIL}`)
    await choose('action:act-01')
    await settle()
    await holdPast()
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([`/api/items/${soil}/resolve`])
  })

  it('an action whose target left runs nothing and the launcher stays open', async () => {
    const { db, soil } = seed()
    const bridge = await bootApp(db)
    await openAsk(soil)
    await searchFor('Decline')
    expect(option('action:act-11')).not.toBeNull()
    for (const el of document.querySelectorAll('[data-press-control="decline"]')) el.remove()
    option('action:act-11')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([])
    expect(launcher()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(option('action:act-11')).toBeNull()
  })

  it('a disabled or hidden control is not listed', async () => {
    const { db, soil } = seed()
    await bootApp(db)
    await openAsk(soil)
    await searchFor('Decline')
    expect(option('action:act-11')).not.toBeNull()
    await escape()
    for (const el of document.querySelectorAll<HTMLButtonElement>('[data-press-control="decline"]')) el.disabled = true
    await searchFor('Decline')
    expect(optionIds()).not.toContain('action:act-11')
    await escape()
    for (const el of document.querySelectorAll<HTMLButtonElement>('[data-press-control="decline"]')) {
      el.disabled = false
      el.hidden = true
    }
    await searchFor('Decline')
    expect(optionIds()).not.toContain('action:act-11')
  })

  it('a session\'s actions leave with Home: its panel is still drawn, under a hidden page', async () => {
    const { db } = seed()
    await bootApp(db)
    await pollTick()
    await openSession('session:k2')
    await searchFor('Message')
    expect(optionIds('Action')).toContain('action:act-33')
    await escape()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    expect(document.getElementById('dashFocus')?.closest('[hidden]')).not.toBeNull()
    await searchFor('Message')
    expect(optionIds()).not.toContain('action:act-33')
  })

  it('an ask answered elsewhere while the list is held runs nothing at Enter, and the launcher stays open', async () => {
    launchBridge()
    const { db, water } = seed()
    const bridge = await bootApp(db)
    await pollTick()
    await openAsk(water)
    await draftInNewSession()
    await searchFor('Decline')
    expect(option('action:act-11')).not.toBeNull()
    resolveItem(db, water)
    await changedPollTick(db)
    // the poll's data is in; the list and the open card are held as painted
    expect(option('action:act-11')).not.toBeNull()
    expect(row(water)?.querySelector('[data-press-control="decline"]')).not.toBeNull()
    option('action:act-11')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    // the check failed before any leave question: nothing asked, nothing sent, the list painted again
    expect(leaveAsked()).toBe(false)
    expect(launcher()).not.toBeNull()
    expect(option('action:act-11')).toBeNull()
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([])
  })

  it('an ask answered while the leave question waits runs nothing after Leave', async () => {
    launchBridge()
    const { db, water } = seed()
    const bridge = await bootApp(db)
    await pollTick()
    await openAsk(water)
    await draftInNewSession()
    await searchFor('Decline')
    option('action:act-11')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    expect(leaveAsked()).toBe(true)
    resolveItem(db, water)
    await changedPollTick(db)
    expect(row(water)?.querySelector('[data-press-control="decline"]')).not.toBeNull()
    click(document.querySelector('#launcher button[data-leave="go"]'))
    await settle()
    expect(launcher()).toBeNull()
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([])
  })

  it('a project archived while the leave question waits runs no Archive after Leave', async () => {
    launchBridge()
    const { db } = seed()
    const bridge = await bootApp(db)
    await pollTick()
    await draftInNewSession()
    await searchFor('Archive garden')
    option('action:act-61:garden')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    expect(leaveAsked()).toBe(true)
    closeProject(db, 'garden')
    await changedPollTick(db)
    expect(document.querySelector('#rail .rail-tab[data-project="garden"]')).toBeNull()
    click(document.querySelector('#launcher button[data-leave="go"]'))
    await settle()
    expect(bridge.posts.filter((p) => p.url === '/api/projects/close')).toEqual([])
    expect(document.activeElement).not.toBe(document.body)
  })

  it('an agent gone from the picker while the leave question waits filters nothing after Leave', async () => {
    launchBridge()
    const { db } = seed()
    await bootApp(db)
    await pollTick()
    const select = document.getElementById('agentSelect') as HTMLSelectElement
    await draftInNewSession()
    await searchFor('Filter by agent')
    titled('Filter by agent: copilot')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    expect(leaveAsked()).toBe(true)
    for (const o of [...select.options]) if (o.value === 'copilot') o.remove()
    click(document.querySelector('#launcher button[data-leave="go"]'))
    await settle()
    // the picker keeps the choice it had, never a blank one
    expect(select.value).toBe('')
    expect(select.selectedIndex).toBe(0)
  })

  it('a project archived elsewhere while the list is held runs no Archive at Enter', async () => {
    launchBridge()
    const { db } = seed()
    const bridge = await bootApp(db)
    await pollTick()
    await draftInNewSession()
    await searchFor('Archive garden')
    expect(option('action:act-61:garden')).not.toBeNull()
    closeProject(db, 'garden')
    await changedPollTick(db)
    // the rail took the poll's data in; the launcher's list is held as painted
    expect(document.querySelector('#rail .rail-tab[data-project="garden"]')).toBeNull()
    expect(option('action:act-61:garden')).not.toBeNull()
    option('action:act-61:garden')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    expect(leaveAsked()).toBe(false)
    expect(launcher()).not.toBeNull()
    expect(bridge.posts.filter((p) => p.url === '/api/projects/close')).toEqual([])
  })

  it('an ask answered elsewhere leaves the open launcher at the next poll, before any Enter (L6)', async () => {
    const { db, water } = seed()
    await bootApp(db)
    await openAsk(water)
    await searchFor('Decline')
    expect(option('action:act-11')).not.toBeNull()
    resolveItem(db, water)
    await changedPollTick(db)
    await vi.advanceTimersByTimeAsync(200)
    expect(launcher()).not.toBeNull()
    expect(option('action:act-11')).toBeNull()
  })

  it('a plan\'s Archive presses its two-step button and leaves focus on it, armed', async () => {
    const { db } = seed()
    const bridge = await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards details.board[data-card-id] > summary'))
    await settle()
    document.querySelector<HTMLElement>('#boards details.board[data-card-id] > summary')!.focus()
    await searchFor('Archive')
    await choose('action:act-28')
    const archive = document.querySelector<HTMLElement>('#boards [id^="plan-archive-"]')!
    expect(archive.textContent).toBe('Really archive?')
    expect(document.activeElement).toBe(archive)
    expect(posts(bridge).filter((url) => url.startsWith('/api/'))).toEqual([])
  })

  it('an unsent response\'s actions only while it is beside its row', async () => {
    const d = freshDb()
    dbs.push(d)
    const plan = { project: 'garden', stream: 'main', agent: 'claude', title: 'Spring planting' } as const
    upsertBoard(d, {
      ...plan,
      rows: [{ label: 'Bed layout', status: 'blocked', note: 'Two layouts are drawn.', next_step: 'Choose a layout', action_owner: 'decision', impact: 'Planting' }],
    } as never)
    const rowId = listBoards(d)[0]!.rows[0]!.id
    await bootApp(d)
    await showInbox()
    click(row(rowId))
    await settle()
    await searchFor('Discard')
    expect(optionIds()).not.toContain('action:act-21')
    await escape()
    // text typed for the row, then the row moved on to its next step while the person was away (#563, #636)
    type(answerInput(rowId), 'The north layout')
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    advanceClock(10 * 60_000)
    const board = listBoards(d)[0]!
    const step = board.rows[0]!
    expect(advanceBoardRow(d, {
      ...plan, label: step.label, expectedBoardVersion: board.revision, expectedRevision: step.revision,
      note: 'The north layout is in.', next_step: 'Order the seeds', action_owner: 'decision', impact: 'Planting',
    } as never).ok).toBe(true)
    await pollTick()
    await showInbox()
    click(row(rowId))
    await settle()
    expect(row(rowId)?.querySelector('.row-recovery[data-recovery-line]')).not.toBeNull()
    await searchFor('Discard')
    expect(optionIds('Action')).toContain('action:act-21')
    expect(subOf('action:act-21')).toBe('Action · unsent response')
  })

  it('a page\'s actions only on that page: Hide completed rows on Plans, never on Home', async () => {
    // completed rows shown, so the button offers to hide them
    localStorage.setItem('agent-inbox-hide-completed', 'false')
    const { db } = seed()
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    // the button is under the Plans header's View, out of sight until it is used
    click(document.getElementById('plans-view-toggle'))
    await settle()
    expect(document.getElementById('plans-hide-done')?.closest('[hidden]')).toBeNull()
    await searchFor('Hide completed rows')
    expect(optionIds('Action')).toContain('action:act-30')
    expect(subOf('action:act-30')).toBe('Action')
    await escape()
    // Home is in front: the Plans panel and its button are still drawn, under a hidden page
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(document.getElementById('plans-hide-done')).not.toBeNull()
    await searchFor('Hide completed rows')
    expect(optionIds()).not.toContain('action:act-30')
  })

  it('a plan\'s actions only with the plan open', async () => {
    const { db } = seed()
    await bootApp(db)
    await searchFor('Plan flow')
    expect(optionIds()).not.toContain('action:act-27')
    await escape()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards details.board[data-card-id] > summary'))
    await settle()
    expect(document.querySelector('#boards .plan-flow-open')).not.toBeNull()
    document.querySelector<HTMLElement>('#boards details.board[data-card-id] > summary')!.focus()
    await searchFor('Plan flow')
    expect(optionIds('Action')).toContain('action:act-27')
    expect(subOf('action:act-27')).toBe('Action · Spring planting')
  })

  it('a session\'s actions only with its card or panel; a control gone since runs nothing', async () => {
    const { db } = seed()
    await bootApp(db)
    await pollTick()
    // on Plans no session panel is open
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await searchFor('Message')
    expect(optionIds()).not.toContain('action:act-33')
    await escape()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openSession('session:k2')
    await searchFor('Message')
    expect(optionIds('Action')).toContain('action:act-33')
    expect(subOf('action:act-33')).toBe('Action · Planting the beds')
    const composers = panel().querySelectorAll('.msg-composer').length
    const focused = document.activeElement
    for (const el of document.querySelectorAll('.sc-action[data-ah-action="message"]')) el.remove()
    option('action:act-33')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    key(field(), { key: 'Enter' })
    await settle()
    // nothing ran: the launcher is open, focus in its field, no composer opened
    expect(launcher()).not.toBeNull()
    expect(document.activeElement).toBe(focused)
    expect(panel().querySelectorAll('.msg-composer')).toHaveLength(composers)
  })

  it('a chat\'s actions only with its row open in Find', async () => {
    const d = freshDb()
    dbs.push(d)
    await bootApp(d, { viewer: chatViewer([chat(1, { title: 'Fix the parser' })]) })
    await pollTick()
    await searchFor('Copy resume')
    expect(optionIds()).not.toContain('action:act-45')
    await escape()
    await openFindChats()
    await openChatRow(`copilot:${uuid(1)}`)
    await searchFor('Copy resume')
    expect(optionIds('Action')).toContain('action:act-45')
    expect(subOf('action:act-45')).toBe('Action · Fix the parser')
  })

  it('an agent card\'s actions only with the card open, each control in #cards', async () => {
    const d = freshDb()
    dbs.push(d)
    fakeBridge({ servers: [server('local', { agents: ['unslop-code'] })] })
    const mesh = fakeMesh([agent('unslop-code')])
    mesh.s.body = { on: true, agents: [agent('unslop-code')], others: 0, available: [] }
    await bootApp(d, { viewer: { mesh: mesh.mesh } })
    await pollTick()
    const cardRows = ['action:act-85', 'action:act-86', 'action:act-87', 'action:act-88']
    const names = ['Check', 'Turn on', 'Turn off', 'Change server']
    for (const name of names) {
      await searchFor(name)
      expect(optionIds().filter((id) => cardRows.includes(id)), name).toEqual([])
    }
    await escape()
    // the card opened as agent-setup-screens.test.ts opens one: the Cards tab, then the card
    click(document.querySelector('.tab[data-tab="cards"]'))
    await settle()
    await pollTick()
    click([...document.querySelectorAll<HTMLElement>('#cards .ma-grid .ma-card')].find((el) => el.querySelector('.ma-name')?.textContent === 'unslop-code'))
    await settle()
    expect(document.getElementById('agentPage')!.hidden).toBe(false)
    await settle()
    const listed: string[] = []
    for (const name of names) {
      await searchFor(name)
      listed.push(...optionIds().filter((id) => cardRows.includes(id)))
    }
    expect(listed.length).toBeGreaterThan(0)
    for (const id of listed) {
      const table = ACTIONS.find((r) => r.id === id.slice('action:'.length))!
      const run = table.run as { selector: string; text?: string }
      const controls = [...document.querySelectorAll<HTMLElement>(run.selector)].filter((el) => run.text === undefined || el.textContent?.trim() === run.text)
      expect(controls.length, id).toBeGreaterThan(0)
      expect(controls.every((el) => document.getElementById('cards')!.contains(el)), id).toBe(true)
    }
  })
})

// C65: an Action row listed only because the typed words match its target's title (its sub-line) is listed at most
// twice a target, the first two of the table this viewer may run; one its own name matches is always listed
describe('a target\'s title lists two of its actions (C65)', () => {
  const askTitles = () => [...document.querySelectorAll<HTMLElement>('#searchResults [data-launcher-kind="Ask"] [role="option"]')]
    .map((o) => o.querySelector('.search-result-main')?.textContent ?? '')

  it('an ask\'s title lists the ask and the first two of its actions', async () => {
    const { db, soil } = seed()
    await bootApp(db)
    await openAsk(soil)
    await searchFor('Which soil')
    expect(askTitles()).toEqual([SOIL])
    expect(optionIds('Action')).toEqual(['action:act-01', 'action:act-02'])
    for (const id of optionIds('Action')) expect(subOf(id), id).toBe(`Action · ${SOIL}`)
  })

  it('an action\'s own name still lists it on the ask', async () => {
    const { db, soil } = seed()
    await bootApp(db)
    await openAsk(soil)
    await searchFor('tomorrow')
    expect(optionIds('Action')).toEqual(['action:act-06'])
    expect(subOf('action:act-06')).toBe(`Action · ${SOIL}`)
  })

  it('a word in both an action\'s name and the ask\'s title keeps the name\'s match', async () => {
    const d = freshDb()
    dbs.push(d)
    const ask = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Tomorrow or next week for the beans?' })
    await bootApp(d)
    await openAsk(ask)
    await searchFor('tomorrow')
    // Tomorrow by its own name, then the first two through the title; Next week, matched only through it, is not listed
    expect(optionIds('Action')).toEqual(['action:act-06', 'action:act-01', 'action:act-02'])
  })

  it('a guest gets the first two a guest may run', async () => {
    const { db, soil } = seed()
    await bootGuest(db)
    await openAsk(soil)
    await searchFor('Which soil')
    expect(askTitles()).toEqual([SOIL])
    const listed = optionIds('Action')
    expect(listed).toEqual(['action:act-03', 'action:act-14'])
    for (const id of listed) expect(ACTIONS.find((r) => r.id === id.split(':')[1])!.guest, id).toBe(true)
  })

  it('the other Mac\'s view gets the first two it may run', async () => {
    otherMac()
    const { db, soil } = seed()
    await bootApp(db)
    await openAsk(soil)
    await searchFor('Which soil')
    expect(askTitles()).toEqual([SOIL])
    expect(optionIds('Action')).toEqual(['action:act-01', 'action:act-02'])
  })

  it('a plan\'s title lists the first two of its actions', async () => {
    const { db } = seed()
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards details.board[data-card-id] > summary'))
    await settle()
    document.querySelector<HTMLElement>('#boards details.board[data-card-id] > summary')!.focus()
    await searchFor('Spring planting')
    expect(optionIds('Action')).toEqual(['action:act-25', 'action:act-27'])
    for (const id of optionIds('Action')) expect(subOf(id), id).toBe('Action · Spring planting')
  })

})

describe('Settings and the app (C13, C14)', () => {
  it('connect and add actions only open Settings', async () => {
    updatesBridge('current')
    deskBridge()
    remoteBridge(REMOTE_ON)
    const remote = (window as unknown as { agentInboxRemoteEntry: Record<string, unknown> }).agentInboxRemoteEntry
    const addDevice = vi.fn(async () => ({ ok: false }))
    remote['addDevice'] = addDevice
    connectSettingsBridge(null)
    const { db } = seed()
    await bootApp(db)
    const form = () => document.getElementById('connect-form')
    expect(form()?.closest('[hidden]')).not.toBeNull()
    await searchFor('Connect to another Mac')
    await choose('setting:macs.connect')
    expect(document.getElementById('setup')!.hidden).toBe(false)
    const open = document.getElementById('connect-open')!
    expect(document.activeElement).toBe(open)
    expect(open.closest('.settings-row')).toBeNull()
    expect(open.classList.contains('settings-flash')).toBe(true)
    expect(open.matches('#setup .settings-flash')).toBe(true)
    // the fields a press shows stay hidden: no click reached it
    expect(form()?.closest('[hidden]')).not.toBeNull()

    await searchFor('Add a Mac')
    await choose('setting:macs.add-mac')
    expect(document.activeElement?.id).toBe('remote-add')
    expect(addDevice).not.toHaveBeenCalled()
  })

  it('Install and restart only opens Settings', async () => {
    const updates = updatesBridge('verified', { version: '3.4.0', downloadable: true, installable: true, installPermitted: true })
    const { db } = seed()
    await bootApp(db)
    await searchFor('Install and restart')
    await choose('setting:updates.install')
    expect(document.activeElement).toBe(document.querySelector('#setup .updates-install'))
    expect(updates.install).not.toHaveBeenCalled()
  })

  it('Download update only opens Settings', async () => {
    const offered = updatesBridge('available', { version: '3.4.0', downloadable: true, installable: true, installPermitted: true })
    const { db } = seed()
    await bootApp(db)
    await searchFor('Download update')
    await choose('setting:updates.download')
    expect(document.activeElement).toBe(document.querySelector('#setup .updates-download'))
    expect(offered.download).not.toHaveBeenCalled()
  })

  /** The agents block of a desktop app whose Setup can install, with Claude Code and Copilot on `version`'s runtime. */
  async function bootAgents(version: string) {
    const release = releaseRuntime('2.0.0')
    for (const host of ['claude', 'copilot'] as const) release.register(host, version === '2.0.0' ? release.install() : release.installVersion(version))
    const install = vi.fn(async (target: unknown) => ({ ok: true, exitCode: 0, target: String(target), timedOut: false, output: '' }))
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: async () => true, install } })
    const { db } = seed()
    await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never } })
    await settle()
    return install
  }

  it('Update agents only opens Settings at its button, drawn while Settings is closed', async () => {
    const install = await bootAgents('1.2.8')
    expect(document.getElementById('setup')!.hidden).toBe(true)
    expect(document.querySelector('#setup .agents-update-btn')).not.toBeNull()
    await searchFor('Update agents')
    await choose('action:act-81')
    expect(document.getElementById('setup')!.hidden).toBe(false)
    const button = document.querySelector<HTMLElement>('#setup .agents-update-btn')!
    expect(document.activeElement).toBe(button)
    expect((button.closest('.settings-row') ?? button).classList.contains('settings-flash')).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(document.querySelectorAll('.settings-flash')).toHaveLength(0)
    expect(install).not.toHaveBeenCalled()
  })

  it('Update agents whose agents were updated elsewhere lands on the button drawn in its place', async () => {
    const release = releaseRuntime('2.0.0')
    for (const host of ['claude', 'copilot'] as const) release.register(host, release.installVersion('1.2.8'))
    const install = vi.fn(async (target: unknown) => ({ ok: true, exitCode: 0, target: String(target), timedOut: false, output: '' }))
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: async () => true, install } })
    const { db } = seed()
    await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never } })
    await settle()
    expect(document.querySelector('#setup .agents-update-btn')).not.toBeNull()
    // updated in a terminal since the block was drawn: Settings' opening read draws Set up again instead
    for (const host of ['claude', 'copilot'] as const) release.register(host, release.install())
    await searchFor('Update agents')
    await choose('action:act-81')
    await settle()
    await vi.advanceTimersByTimeAsync(300)
    expect(document.querySelector('#setup .agents-update-btn')).toBeNull()
    const again = document.querySelector<HTMLElement>('#setup .agents-setup-btn')!
    expect(again).not.toBeNull()
    expect(document.activeElement).toBe(again)
    expect([...document.querySelectorAll('.settings-flash')]).toEqual([again.closest('.settings-row') ?? again])
    await vi.advanceTimersByTimeAsync(2000)
    expect(document.querySelectorAll('.settings-flash')).toHaveLength(0)
    expect(install).not.toHaveBeenCalled()
  })

  it('no Update agents while the agents block offers Set up agents', async () => {
    await bootAgents('2.0.0')
    expect(document.querySelector('#setup .agents-setup-btn')).not.toBeNull()
    expect(document.querySelector('#setup .agents-update-btn')).toBeNull()
    await searchFor('Update agents')
    expect(optionIds()).not.toContain('action:act-81')
  })

  it('appearance runs through its radio', async () => {
    localStorage.setItem('agent-inbox-theme', 'light')
    const { db } = seed()
    await bootApp(db)
    const gear = fromGear()
    await searchFor('Switch to dark')
    await choose('action:act-72')
    expect(document.querySelector<HTMLInputElement>('#setup .theme-picker input[value="dark"]')!.checked).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    // the radio is in closed Settings: focus goes back where the launcher opened, never to the page
    expect(document.activeElement).toBe(gear)
    await searchFor('Switch')
    expect(optionIds('Action')).toContain('action:act-73')
    expect(optionIds('Action')).not.toContain('action:act-72')
  })

  it('no New session without the launch bridge', async () => {
    const { db } = seed()
    await bootApp(db)
    await searchFor('New session')
    expect(optionIds()).not.toContain('action:act-34')
  })

  it('New session when sessions can start', async () => {
    launchBridge()
    const { db } = seed()
    await bootApp(db)
    await pollTick()
    await searchFor('New session')
    expect(optionIds('Action')).toContain('action:act-34')
    await choose('action:act-34')
    await settle()
    expect(document.querySelector('dialog.launch-dialog')).not.toBeNull()
  })

  it('New session switched off before Enter runs nothing and the launcher stays open', async () => {
    const api = launchBridge()
    const { db } = seed()
    await bootApp(db)
    await pollTick()
    await searchFor('New session')
    const row = option('action:act-34')
    expect(row).not.toBeNull()
    // the switch in Settings turned off, as a person turns it off there
    api.available.mockImplementation(async () => ({ owned: true, enabled: false, available: false, canEnable: true }))
    click(document.getElementById('launch-switch'))
    await settle()
    expect(api.setEnabled).toHaveBeenCalledWith(false)
    await chooseNode(row, 'action:act-34')
    expect(launcher()).not.toBeNull()
    expect(document.querySelector('dialog.launch-dialog')).toBeNull()
  })

  it('Show keys shows the key caps', async () => {
    const { db } = seed()
    await bootApp(db)
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
    const gear = fromGear()
    await searchFor('Show keys')
    await choose('action:act-66')
    expect(document.documentElement.classList.contains('keys-shown')).toBe(true)
    expect(document.activeElement).toBe(gear)
    // again: still shown, never toggled off
    await searchFor('Show keys')
    await choose('action:act-66')
    expect(document.documentElement.classList.contains('keys-shown')).toBe(true)
  })

  it('the Guide gives focus back where the launcher opened', async () => {
    const { db } = seed()
    await bootApp(db)
    const gear = fromGear()
    await searchFor('Agent Inbox Guide')
    await choose('action:act-69')
    const sheet = document.activeElement
    expect(sheet).not.toBe(gear)
    expect(sheet).not.toBe(document.body)
    key(sheet, { key: 'Escape' })
    await settle()
    expect(document.activeElement).toBe(gear)
  })

  it('Archive garden archives through the rail\'s path', async () => {
    const { db } = seed()
    const bridge = await bootApp(db)
    await searchFor('Archive garden')
    await choose('action:act-61:garden')
    await settle()
    const closed = bridge.posts.filter((p) => p.url === '/api/projects/close')
    expect(closed).toHaveLength(1)
    expect(JSON.parse(String(closed[0]!.init?.body))).toEqual({ project: 'garden' })
    expect(document.activeElement?.id).toBe('closedProjectsTrigger')
  })
})

describe('agents and Macs (C15)', () => {
  it('agent rows filter through the select', async () => {
    const { db } = seed()
    await bootApp(db)
    const gear = fromGear()
    await searchFor('Filter by agent')
    expect(optionIds('Action').filter((id) => id.startsWith('action:act-60:')).sort()).toEqual(['action:act-60:claude-code', 'action:act-60:copilot'])
    await chooseTitled('Filter by agent: copilot')
    await settle()
    expect((document.getElementById('agentSelect') as HTMLSelectElement).value).toBe('copilot')
    expect(document.activeElement).toBe(gear)
    const titles = [...document.querySelectorAll('#needsYouList .nrow-item .nrow-title')].map((el) => el.textContent)
    expect(titles).toEqual([WATER])
    await searchFor('agent')
    expect(titled('Show every agent')).not.toBeNull()
    expect(option('action:act-60:copilot')).toBeNull()
  })

  it('an agent gone from the picker before Enter runs nothing and the launcher stays open', async () => {
    const { db } = seed()
    await bootApp(db)
    const select = document.getElementById('agentSelect') as HTMLSelectElement
    await searchFor('Filter by agent')
    const row = titled('Filter by agent: copilot')
    expect(row).not.toBeNull()
    for (const o of [...select.options]) if (o.value === 'copilot') o.remove()
    await chooseNode(row, 'Filter by agent: copilot')
    expect(launcher()).not.toBeNull()
    expect(select.selectedIndex).toBe(0)
  })

  it('no Mac rows without the strip', async () => {
    const { db } = seed()
    await bootApp(db)
    await searchFor('Show')
    expect(optionIds('Mac')).toEqual([])
  })

  async function bootStrip(hub: Record<string, unknown> = {}) {
    const laptop = freshAllDb()
    const studio = freshAllDb()
    dbs.push(laptop, studio)
    const page = await bootAll(laptop, studio, { mode: 'this', hub })
    await settle()
    return page
  }

  it('Mac rows as the strip offers them, run through its button\'s path', async () => {
    const page = await bootStrip()
    const gear = fromGear()
    await searchFor('Show')
    expect(titleOf('action:act-64')).toBe('Show studio')
    expect(option('action:act-65')).not.toBeNull()
    expect(option('action:act-63')).toBeNull()
    page.connect.show.mockClear()
    await choose('action:act-64')
    await settle()
    expect(page.connect.show).toHaveBeenCalledTimes(1)
    expect(page.connect.show).toHaveBeenCalledWith(HUB)
    expect(document.activeElement).toBe(gear)
  })

  it('a Mac row the strip disables before Enter runs nothing and the launcher stays open', async () => {
    const page = await bootStrip()
    await searchFor('Show all Inboxes')
    const row = option('action:act-65')
    expect(row).not.toBeNull()
    document.querySelector<HTMLButtonElement>('#hubStrip .hub-strip-all')!.disabled = true
    page.connect.show.mockClear()
    await chooseNode(row, 'action:act-65')
    expect(launcher()).not.toBeNull()
    expect(page.connect.show).not.toHaveBeenCalled()
  })

  /** The strip's page, with main's answers about studio's update (settings-connect.test.ts READY): studio can update. */
  async function bootStudioUpdate() {
    const page = await bootStrip()
    const connect = page.connect as unknown as Record<string, unknown>
    const updateHub = vi.fn(async () => ({ ok: true }))
    connect['hubUpdate'] = vi.fn(async () => ({ ok: true, phase: 'idle', version: '3.3.1', status: 'available', newer: '3.4.0', canStart: true, reason: null }))
    connect['updateHub'] = updateHub
    page.connect.setHub({})
    await settle()
    expect(document.getElementById('connect-update')?.hidden).toBe(false)
    return updateHub
  }

  it('Update studio only opens Settings at its line', async () => {
    const updateHub = await bootStudioUpdate()
    expect(document.getElementById('setup')!.hidden).toBe(true)
    await searchFor('Update studio')
    expect(titleOf('action:act-84')).toBe('Update studio')
    await choose('action:act-84')
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(document.getElementById('connect-update')!.contains(document.activeElement)).toBe(true)
    expect(updateHub).not.toHaveBeenCalled()
  })

  it('a Macs setting that names no Mac in its label names the other Mac in its sub-line', async () => {
    await bootStudioUpdate()
    expect(document.getElementById('connect-hub-name')?.textContent).toBe('studio')
    await searchFor('Update')
    expect(subOf('setting:macs.update')).toBe('Setting · Macs · studio')
    await escape()
    await searchFor('Show its Inbox')
    expect(subOf('setting:macs.show-inbox')).toBe('Setting · Macs · studio')
    await escape()
    // a label that says what it changes keeps the plain sub-line
    await searchFor('Show all Inboxes')
    expect(subOf('setting:macs.show-all')).toBe('Setting · Macs')
  })

  it('after Disconnect the Macs settings name no Mac, and name it again once it is connected again', async () => {
    await bootStudioUpdate()
    // main's bridge as bootAll installs it: its view says studio is set up until `gone`
    const connect = (window as unknown as { agentInboxConnect: AllPage['connect'] }).agentInboxConnect
    const connected = connect.view.getMockImplementation()!
    let gone = false
    connect.view.mockImplementation(async () => (gone ? { ...(await connected()), hub: null } as never : await connected()))
    const NAMED: Array<[string, string]> = [
      ['Show its Inbox', 'setting:macs.show-inbox'], ['Disconnect', 'setting:macs.disconnect'],
      ['Open desk command', 'setting:macs.desk'], ['Update', 'setting:macs.update'],
      ['Your project that joins it', 'setting:macs.join'],
    ]
    const subs = async () => {
      const found: string[] = []
      for (const [query, id] of NAMED) {
        await searchFor(query)
        found.push(subOf(id) ?? `${id} not listed`)
        await escape()
      }
      return found
    }
    expect(await subs()).toEqual(NAMED.map(() => 'Setting · Macs · studio'))
    gone = true
    connect.setHub({})
    await settle()
    expect(document.getElementById('connect-hub')?.hidden).toBe(true)
    expect(await subs()).toEqual(NAMED.map(() => 'Setting · Macs'))
    gone = false
    connect.setHub({})
    await settle()
    expect(document.getElementById('connect-hub')?.hidden).toBe(false)
    expect(await subs()).toEqual(NAMED.map(() => 'Setting · Macs · studio'))
  })

  it('with no other Mac set up, a Macs setting keeps the plain sub-line', async () => {
    updatesBridge('current')
    const { db } = seed()
    await bootApp(db)
    await searchFor('Show its Inbox')
    expect(subOf('setting:macs.show-inbox')).toBe('Setting · Macs')
  })

  it('no Update studio while its block is switched off', async () => {
    await bootStudioUpdate()
    // the block's `off` (settings-index.js): the hint that says Connect is not offered here
    const hint = document.getElementById('connect-hint')!
    hint.textContent = 'Connect works between Macs.'
    hint.hidden = false
    await searchFor('Update studio')
    expect(optionIds()).not.toContain('action:act-84')
  })

  it('no Show all Inboxes while the strip disables All', async () => {
    await bootStrip({ guest: true })
    await searchFor('Show')
    expect(option('action:act-65')).toBeNull()
  })

  it('no Mac rows on the other Mac\'s page', async () => {
    otherMac()
    const { db } = seed()
    await bootApp(db)
    await searchFor('Show')
    expect(optionIds('Mac')).toEqual([])
  })

  it('this pull request\'s rows write no recents (C8)', async () => {
    updatesBridge('current')
    const { db } = seed()
    await bootApp(db)
    const first = localStorage.getItem(RECENT_KEY)
    const rows: Array<[string, string]> = [
      ['Later section for pinned and snoozed asks', 'setting:inbox.later'],
      ['Updates', 'group:updates'],
      ['Show keys', 'action:act-66'],
      ['Agent Inbox Guide', 'action:act-69'],
    ]
    for (const [query, id] of rows) {
      await searchFor(query)
      await choose(id)
      expect(localStorage.getItem(RECENT_KEY), id).toBe(first)
      await escape()
    }
    await searchFor('Filter by agent')
    await chooseTitled('Filter by agent: copilot')
    expect(localStorage.getItem(RECENT_KEY)).toBe(first)
  })

  it('a Mac row writes no recents (C8)', async () => {
    await bootStrip()
    const before = localStorage.getItem(RECENT_KEY)
    await searchFor('Show studio')
    await choose('action:act-64')
    expect(localStorage.getItem(RECENT_KEY)).toBe(before)
  })
})

describe('the views (decisions part 4, V1)', () => {
  const DESKTOP_ONLY: Array<[string, string]> = [
    ['act-34', 'New session'], ['act-35', 'Take over in Terminal'], ['act-36', 'Resume in Terminal'], ['act-37', 'Open in Terminal'],
    ['act-42', 'Remove worktree'], ['act-43', 'Forget'], ['act-46', 'Continue here'], ['act-77', 'Check for updates'],
    ['act-81', 'Update agents'], ['act-84', 'Update studio'],
  ]
  async function listedOf(names: Array<[string, string]>) {
    const found: string[] = []
    for (const [id, name] of names) {
      await searchFor(name)
      if (option(`action:${id}`)) found.push(id)
    }
    await escape()
    return found
  }

  it('This Mac lists one row per desktop gate (the control for the views below)', async () => {
    launchBridge()
    updatesBridge('current')
    const d = freshDb()
    parkedLaunch(d)
    seed(d)
    await bootApp(d, { viewer: chatViewer([chat(1, { title: 'Fix the parser' })]) })
    await changedPollTick(d)
    await openSession(`launch:${LAUNCH}`)
    expect(await listedOf([['act-34', 'New session'], ['act-35', 'Take over in Terminal'], ['act-77', 'Check for updates']]))
      .toEqual(['act-34', 'act-35', 'act-77'])
    await openFindChats()
    await openChatRow(`copilot:${uuid(1)}`)
    expect(await listedOf([['act-46', 'Continue here']])).toEqual(['act-46'])
  })

  it('the other Mac\'s view lists no desktop-only action', async () => {
    otherMac()
    const d = freshDb()
    parkedLaunch(d)
    const { soil } = seed(d)
    await bootApp(d)
    await changedPollTick(d)
    // that page reads no launches: the session's own card is the one open
    await openSession('session:k2')
    expect(panel().hidden).toBe(false)
    expect(await listedOf(DESKTOP_ONLY)).toEqual([])
    // release 5 (S1): the page is in Agents; the ask's row is on Home
    await showInbox()
    await openAsk(soil)
    await searchFor('Dismiss')
    expect(option('action:act-02')).not.toBeNull()
  })

  it('a guest\'s view lists no desktop-only action', async () => {
    const d = freshDb()
    parkedLaunch(d)
    const { soil } = seed(d)
    await bootGuest(d)
    await changedPollTick(d)
    await openAsk(soil)
    expect(await listedOf(DESKTOP_ONLY)).toEqual([])
  })

  it('a guest\'s rows reach no GUEST_HIDDEN control and send only a guest\'s writes', async () => {
    const { db, soil } = seed()
    const bridge = await bootGuest(db)
    await openAsk(soil)
    const hidden = GUEST_HIDDEN.join(',')
    const tried: string[] = []
    for (const query of ['Note', 'Decline', 'Resolve', 'Loam', 'Show keys', 'Switch to dark']) {
      await searchFor(query)
      const ids = optionIds()
      expect(ids, query).not.toContain('action:act-01')
      expect(ids, query).not.toContain('action:act-02')
      expect(ids, query).not.toContain('action:act-11')
      for (const id of ids.filter((entry) => entry.startsWith('action:'))) {
        const table = ACTIONS.find((r) => r.id === id.split(':')[1])!
        expect(table.guest, id).toBe(true)
        if (table.run.type === 'press' || table.run.type === 'focus') {
          for (const el of document.querySelectorAll(table.run.selector)) expect(el.matches(hidden), `${id}: ${el.outerHTML.slice(0, 80)}`).toBe(false)
        }
      }
      const fresh = ids.filter((entry) => entry.startsWith('action:') && !tried.includes(entry))
      if (fresh.length) {
        tried.push(fresh[0]!)
        await choose(fresh[0]!)
        await settle()
        // a held way's write goes 5 s later (release 6, U3); it is among the posts checked below
        await holdPast()
      }
      await escape()
      if (!row(soil)?.querySelector('.nrow-card')) await openAsk(soil)
    }
    expect(tried.length).toBeGreaterThan(0)
    for (const post of bridge.posts) expect(guestWriteAllowed(post.url), post.url).toBe(true)
  })
})
