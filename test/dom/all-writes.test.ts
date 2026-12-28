// @vitest-environment jsdom
// #787 All view, Task 5.3: the page's writes in All go through `/api/all/*`, which sends each to the Mac
// that holds its record. A write the viewer refuses because studio cannot be reached, or may not have
// received it, is said in `#status`, never logged, and leaves the draft where it was. Presses are real
// input events. Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { claimDriverSlot, closedProjects, createLaunch, getBoard, getItem, holdDriverLeases, markDriverTurn, recordActivityCall, upsertActivity, upsertBoard } from '../../src/store.js'
import { HUB, ask, freshDb } from '../all-fixtures.js'
import { advanceClock, answerInput, badgeCount, buttonLabelled, changedPollTick, pollTick, row, sendButton, settle, type, useDomTest } from './harness.js'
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

  it('shows a studio card answered right after the write, with no poll tick', async () => {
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
    // the page polls every 3 s: under that, no poll tick ran
    const started = Date.now()

    await answer(`${HUB}_${question}`, 'In March.')
    expect(row(`${HUB}_${question}`)?.className).toContain('answered')
    expect(answerInput(`${HUB}_${question}`)?.value ?? '').toBe('')

    press(row(decision))
    await settle()
    press(row(decision)?.querySelector('.opt-pill[data-press-control="option:Hold"]'))
    await settle()
    expect(step('Pick the pears').annotation).toBe('Hold')
    expect(row(decision)?.className).toContain('answered')

    press(row(task))
    await settle()
    press(buttonLabelled('I’ve done my part', row(task)!))
    await settle()
    expect(step('Wash the crates').handled_at).not.toBeNull()
    expect(row(task)?.className).toContain('answered')
    expect(Date.now() - started).toBeLessThan(3_000)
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
    const card = [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === `session:${session}`)
    press(card?.querySelector('[data-ah-action="message"]'))
    await settle()
    const composer = [...document.querySelectorAll<HTMLElement>('#dashboard .dash-focus .msg-composer')].find((el) => el.dataset.msgSession === session)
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
    const line = [...document.querySelectorAll<HTMLElement>('#dashboard .msg-composer .msg-item')].map((el) => el.querySelector('.msg-text')?.textContent)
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
    const composer = [...document.querySelectorAll<HTMLElement>('#dashboard .dash-focus .msg-composer')].find((el) => el.dataset.msgSession === 'mcp-1')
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
