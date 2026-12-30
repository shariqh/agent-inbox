// @vitest-environment jsdom
// #787 All view, Task 5.3: the page's writes in All go through `/api/all/*`, which sends each to the Mac
// that holds its record. A write the viewer refuses because studio cannot be reached, or may not have
// received it, is said in `#status`, never logged, and leaves the draft where it was. Presses are real
// input events. Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { claimDriverSlot, closedProjects, createLaunch, getBoard, getItem, holdDriverLeases, insertItem, markDriverTurn, recordActivityCall, upsertActivity, upsertBoard } from '../../src/store.js'
import { HUB, ask, freshDb } from '../all-fixtures.js'
import { advanceClock, answerInput, badgeCount, buttonLabelled, changedPollTick, holdPast, pollTick, row, sendButton, settle, type, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()
afterEach(() => {
  Reflect.deleteProperty(window, 'agentInboxLaunch')
})

const LAUNCH = '11111111-2222-4333-8444-555555555555'

// main's launch bridge with the sessions switch on (test/dom/driven-sessions.test.ts has the whole one)
function launchBridge(): void {
  const state = { owned: true, enabled: true, available: true, canEnable: true }
  const api = {
    available: vi.fn(async () => ({ ...state })),
    onStartProgress: vi.fn(() => true),
    start: vi.fn(async () => ({ ok: false })),
    stop: vi.fn(async () => ({ ok: false })),
    approve: vi.fn(async () => ({ ok: false })),
  }
  Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: api })
}

const status = () => document.getElementById('status')?.textContent ?? ''
const posts = (page: { bridge: { posts: Array<{ url: string }> } }) => page.bridge.posts.map((p) => p.url)
const railAction = (project: string, cls: 'rail-close'): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#rail button.rail-tab[data-project="${project}"]`)?.parentElement?.querySelector<HTMLElement>(`.${cls}`) ?? null

async function answer(id: string, text: string): Promise<void> {
  press(row(id))
  await settle()
  type(answerInput(id), text)
  press(sendButton(id))
  await settle()
  await holdPast()
}

function present(db: Database.Database, session: string, project: string): void {
  upsertActivity(db, { session, project, stream: 'main', agent: 'planter', doing: `Digging in ${project}`, idle: false, claim: true, receives_messages: true })
  recordActivityCall(db, session)
}

describe('writes in All go to the Mac that holds the record', () => {
  it('answers a studio question and a laptop question', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const mine = ask(laptop, { project: 'garden', title: 'Water the beds?' })
    advanceClock()
    const theirs = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const page = await bootAll(laptop, studio)
    await answer(`${HUB}_${theirs}`, 'In March.')
    await answer(mine, 'Tonight.')
    expect(posts(page)).toEqual(expect.arrayContaining([`/api/all/items/${HUB}_${theirs}/reply`, `/api/all/items/${mine}/reply`]))
    expect(getItem(studio, theirs)?.reply).toBe('In March.')
    expect(getItem(laptop, mine)?.reply).toBe('Tonight.')
    expect(getItem(laptop, theirs)).toBeNull()
    expect(status()).toBe('')
  })

  it('shows a studio card and step answered as soon as each held write lands', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const question = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const rows = (label: string, task: boolean) => ({
      label, status: 'blocked' as const, next_step: `Decide on ${label}.`,
      action_owner: task ? 'task' as const : 'decision' as const, ...(task ? {} : { options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }] }),
    })
    upsertBoard(studio, { project: 'orchard', stream: 'main', agent: 'planter', title: 'Harvest', rows: [rows('Pick the pears', false), rows('Wash the crates', true)] })
    const step = (label: string) => getBoard(studio, 'orchard', 'Harvest')!.rows.find((entry) => entry.label === label)!
    const decision = `${HUB}_${step('Pick the pears').id}`
    const task = `${HUB}_${step('Wash the crates').id}`
    await bootAll(laptop, studio)

    await answer(`${HUB}_${question}`, 'In March.')
    expect(row(`${HUB}_${question}`)?.className).toContain('answered')
    expect(answerInput(`${HUB}_${question}`)?.value ?? '').toBe('')

    press(row(decision))
    await settle()
    press(row(decision)?.querySelector('.opt-pill[data-press-control="option:Hold"]'))
    await settle()
    await holdPast()
    expect(step('Pick the pears').annotation).toBe('Hold')
    expect(row(decision)?.className).toContain('answered')

    press(row(task))
    await settle()
    press(buttonLabelled('I’ve done my part', row(task)!))
    await settle()
    await holdPast()
    expect(step('Wash the crates').handled_at).not.toBeNull()
    expect(row(task)?.className).toContain('answered')
    expect(status()).toBe('')
  })

  it('keeps the draft and says not sent', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const theirs = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const page = await bootAll(laptop, studio)
    page.channel.failWrites('not_sent')
    const id = `${HUB}_${theirs}`
    await answer(id, 'In March.')
    expect(posts(page)).toContain(`/api/all/items/${id}/reply`)
    expect(status()).toBe('Not sent: studio may not have it. Your draft is kept.')
    expect(answerInput(id)?.value).toBe('In March.')
    expect(getItem(studio, theirs)?.reply ?? null).toBeNull()
  })

  it('closes a project on both Macs from the rail', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    advanceClock()
    ask(studio, { project: 'garden', title: 'Plant the tulips?' })
    advanceClock()
    ask(laptop, { project: 'kitchen', title: 'Bake on Sunday?' })
    const page = await bootAll(laptop, studio)
    expect(badgeCount()).toBe(3)
    press(railAction('garden', 'rail-close'))
    await settle()
    expect(posts(page)).toContain('/api/all/projects/close')
    expect(closedProjects(studio)).toEqual(['garden'])
    expect(closedProjects(laptop)).toEqual(['garden'])
    expect(badgeCount()).toBe(1)
    await pollTick()
    expect(badgeCount()).toBe(1)
    expect(status()).toBe('')
  })

  it('says studio can\'t be reached when closing while offline', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    advanceClock()
    ask(studio, { project: 'garden', title: 'Plant the tulips?' })
    const page = await bootAll(laptop, studio)
    page.channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    press(railAction('garden', 'rail-close'))
    await settle()
    expect(posts(page)).toContain('/api/all/projects/close')
    expect(status()).toBe('studio can\'t be reached; try again')
    expect(closedProjects(studio)).toEqual([])
    expect(closedProjects(laptop)).toEqual([])
    // the project is back where it was
    expect(document.getElementById('closedProjectsTrigger')).toBeNull()
    expect(document.querySelector('#rail button.rail-tab[data-project="garden"]')).not.toBeNull()
    expect(badgeCount()).toBe(1)
  })

  it('matches a message to a studio session with its prefixed id', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    present(studio, 'dig-1', 'orchard')
    const page = await bootAll(laptop, studio)
    const session = `${HUB}_dig-1`
    const card = [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === `session:${session}`)
    press(card?.querySelector('[data-ah-action="message"]'))
    await settle()
    const composer = [...document.querySelectorAll<HTMLElement>('#dashFocus .msg-composer')].find((el) => el.dataset.msgSession === session)
    type(composer?.querySelector('textarea'), 'Leave the old roots.')
    press(composer?.querySelector('.msg-send'))
    await settle()
    const sent = page.bridge.posts.filter((p) => p.url.includes('/messages'))
    expect(sent.map((p) => p.url)).toEqual([`/api/all/sessions/${encodeURIComponent(session)}/messages`])
    const body = JSON.parse(String((sent[0] as { init?: RequestInit }).init?.body)) as { id: string; text: string }
    expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/)
    await pollTick()
    await pollTick()
    expect(page.bridge.posts.filter((p) => p.url.includes('/messages'))).toHaveLength(1)
    expect(document.body.textContent).not.toContain('Not delivered')
    expect(document.body.textContent).not.toContain('not confirmed')
    const line = [...document.querySelectorAll<HTMLElement>('#dashFocus .msg-composer .msg-item')].map((el) => el.querySelector('.msg-text')?.textContent)
    expect(line).toContain('Leave the old roots.')
  })

  it('never rewrites a launch write', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const lease = { launchId: LAUNCH, pid: 4242, nonce: 'n' }
    launchBridge()
    createLaunch(laptop, {
      id: LAUNCH, host: 'copilot', project: 'garden', stream: 'main', cwd: '/work/garden', mode: 'ask', model: 'claude-haiku-4.5',
      budgetActiveMs: 7_200_000, budgetToolCalls: 500, prompt: 'Fix it.', specVersion: 1, driverPid: 4242,
    })
    upsertActivity(laptop, { session: 'mcp-1', project: 'garden', stream: 'main', agent: 'copilot', doing: 'open', idle: true, claim: false, receives_messages: true })
    claimDriverSlot(laptop, lease, 2)
    holdDriverLeases(laptop, lease, ['mcp-1'])
    markDriverTurn(laptop, lease, 'turn', new Date(Date.now() - 12 * 60_000).toISOString())
    const page = await bootAll(laptop, studio)
    await changedPollTick(laptop)
    let card = [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === `launch:${LAUNCH}`)
    if (!card) {
      for (const fold of document.querySelectorAll<HTMLDetailsElement>('.agents-home [data-ah-fold]')) {
        fold.open = true
        fold.dispatchEvent(new Event('toggle'))
      }
      card = [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === `launch:${LAUNCH}`)
    }
    press(card?.querySelector('[data-ah-action="message"]'))
    await settle()
    const composer = [...document.querySelectorAll<HTMLElement>('#dashFocus .msg-composer')].find((el) => el.dataset.msgSession === 'mcp-1')
    type(composer?.querySelector('textarea'), 'Stop and run lint instead.')
    press(composer?.querySelector('.msg-interrupt'))
    await settle()
    await settle()
    const sent = posts(page)
    expect(sent).toContain('/api/all/sessions/mcp-1/messages')
    expect(sent).toContain(`/api/launches/${LAUNCH}/interrupt`)
    expect(sent.some((url) => url.startsWith('/api/all/launches'))).toBe(false)
  })
})

describe('holds in All (part 4)', () => {
  it('holds a studio answer here and sends it to studio at 5 s; Undo sends nothing to either Mac', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const theirs = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const page = await bootAll(laptop, studio)
    const id = `${HUB}_${theirs}`
    press(row(id))
    await settle()
    type(answerInput(id), 'In March.')
    press(sendButton(id))
    await settle()
    expect(document.querySelector('#undoLine .undo-words')!.textContent).toBe('Sent “In March.” · Prune the pear trees?')
    press(document.querySelector('#undoLine .undo-line-btn'))
    await settle()
    await holdPast()
    expect(posts(page).filter((u) => u.endsWith('/reply'))).toEqual([])
    press(sendButton(id))
    await settle()
    expect(posts(page).filter((u) => u.endsWith('/reply'))).toEqual([])
    await holdPast()
    expect(posts(page)).toContain(`/api/all/items/${id}/reply`)
    expect(getItem(studio, theirs)?.reply).toBe('In March.')
  })

  it('studio going offline mid-hold: today\'s words, nothing written, the draft kept', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const theirs = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const page = await bootAll(laptop, studio)
    const id = `${HUB}_${theirs}`
    press(row(id))
    await settle()
    type(answerInput(id), 'In March.')
    press(sendButton(id))
    await settle()
    page.channel.set({ state: 'offline', since: new Date().toISOString() })
    await holdPast()
    expect(status()).toBe('studio can\'t be reached; try again')
    expect(getItem(studio, theirs)?.reply ?? null).toBeNull()
    press(row(id))
    await settle()
    expect(answerInput(id)?.value).toBe('In March.')
  })

  it('hiding the window sends a held studio answer once', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    // a question with options, so its card draws a tile to press (the ask fixture has none)
    const theirs = insertItem(studio, {
      project: 'orchard', stream: 'main', agent: 'planter', kind: 'question', title: 'Prune the pear trees?',
      options: [{ label: 'In March', recommended: true }, { label: 'In April' }],
    })
    const page = await bootAll(laptop, studio)
    const id = `${HUB}_${theirs}`
    press(row(id))
    await settle()
    press(row(id)?.querySelector('.opt-pill'))
    await settle()
    expect(document.querySelector('#undoLine .undo-words')!.textContent).toBe('Answered “In March” · Prune the pear trees?')
    expect(posts(page).filter((u) => u.endsWith('/reply'))).toEqual([])
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    Reflect.deleteProperty(document, 'visibilityState')
    // sent on hiding, not at its 5 s
    expect(posts(page).filter((u) => u === `/api/all/items/${id}/reply`)).toHaveLength(1)
    await holdPast()
    expect(posts(page).filter((u) => u === `/api/all/items/${id}/reply`)).toHaveLength(1)
    expect(getItem(studio, theirs)?.reply).toBe('In March')
  })

  it('a held studio step stays drawn on Plans; the same option pressed again there sends nothing more', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    upsertBoard(studio, { project: 'orchard', stream: 'main', agent: 'planter', title: 'Pruning plan', rows: [{
      label: 'Pick a tree', status: 'blocked', next_step: 'Pick the tree to prune first.', action_owner: 'decision',
      options: [{ label: 'The pear', recommended: true }, { label: 'The plum' }],
    }] })
    const step = getBoard(studio, 'orchard', 'Pruning plan')!.rows[0]!
    const page = await bootAll(laptop, studio)
    const id = `${HUB}_${step.id}`
    press(row(id))
    await settle()
    press(row(id)?.querySelector('.opt-pill.rec'))
    await settle()
    expect(document.querySelector('#undoLine .undo-words')!.textContent).toBe('Answered “The pear” · Pick the tree to prune first.')
    press(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const plan = document.querySelector<HTMLDetailsElement>('#boards details.board')
    if (plan && !plan.open) {
      press(plan.querySelector('summary'))
      await settle()
    }
    const pill = () => document.querySelector<HTMLElement>('#boards .opt-pill[data-press-control="option:The pear"]')
    const expand = document.querySelector('#boards .board-row .row-expand')
    if (expand && !pill()) {
      press(expand)
      await settle()
    }
    expect(pill()!.getAttribute('data-press')).toBeNull()
    press(pill())
    await settle()
    const annotates = () => posts(page).filter((u) => u.endsWith('/annotate'))
    expect(annotates()).toEqual([])
    await holdPast()
    await pollTick()
    await holdPast()
    expect(annotates()).toHaveLength(1)
    expect(getBoard(studio, 'orchard', 'Pruning plan')!.rows[0]!.annotation).toBe('The pear')
  })

  it('holds nothing for a greyed Mac: its answer is refused with today\'s words', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const theirs = ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const page = await bootAll(laptop, studio)
    const id = `${HUB}_${theirs}`
    page.channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    press(row(id))
    await settle()
    type(answerInput(id), 'In March.')
    press(sendButton(id))
    await settle()
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    expect(posts(page).filter((u) => u.endsWith('/reply'))).toEqual([])
    // Send is off on a greyed Mac's card, with the refusal as its title; ⌘Enter in the field reaches the
    // answer's own refusal, which says the same words beside the card and starts no hold
    expect(sendButton(id)?.disabled).toBe(true)
    expect(sendButton(id)?.title).toBe('studio can\'t be reached')
    answerInput(id)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    await settle()
    expect(row(id)!.querySelector(`.write-error[data-error-for="${id}"]`)?.textContent).toBe('studio can\'t be reached')
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    await holdPast()
    expect(posts(page).filter((u) => u.endsWith('/reply'))).toEqual([])
    expect(answerInput(id)?.value).toBe('In March.')
  })
})
