// @vitest-environment jsdom
// Release 6, pull request 4: a way of handling an ask waits 5 s under the Undo line (U1, U2, U5 to U7).
// Fixtures: project garden, session g1; times from the harness's fixed clock.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, getItem, insertItem, replyItem, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, frontId, holdPast, pollTick, queueLines, reach,
  settle, showInbox, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })
// each DOM file keeps its own fixture agent and store, as the older DOM tests do (the harness exports neither)
const AGENT = { project: 'garden', stream: 'main', agent: 'planter' } as const
function open(): Database.Database {
  db = freshDb()
  return db
}
// the queue's ids in order, read through pull request 2's harness helper queueLines()
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)

const line = () => document.getElementById('undoLine')!
const words = () => line().querySelector('.undo-words')!.textContent
const ask = (d: ReturnType<typeof open>, title: string) =>
  insertItem(d, { ...AGENT, project: 'garden', kind: 'question', title, options: [{ label: 'Loam', recommended: true }, { label: 'Compost mix' }] })
const more = (label: string) => {
  const card = document.querySelector<HTMLElement>('#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card')!
  click(card.querySelector('.ask-more > summary'))
  click(buttonLabelled(label, card))
}
const writes = (bridge: { posts: Array<{ url: string }> }) => bridge.posts.map((p) => p.url)
// an answer given on another surface: the store's own reply, the one the reply route makes
const replyFromElsewhere = (d: Database.Database, id: string, text: string) => replyItem(d, id, text)

async function boot(titles: string[]) {
  const d = open()
  const ids = titles.map((t) => { advanceClock(); return ask(d, t) })
  const bridge = await bootApp(d)
  await showInbox()
  await pollTick()
  // the queue's order at boot, whatever the default Order is
  return { d, bridge, order: queueIds(), title: (id: string) => titles[ids.indexOf(id)]! }
}

describe('the hold under the Undo line', () => {
  it('holds Resolve for exactly 5 s, out of the queue, then sends it once', async () => {
    const { order: [a, b], title, bridge } = await boot(['Which soil for the raised beds?', 'How tall should the fence be?'])
    expect(frontId()).toBe(a)
    const pressedAt = Date.now()
    more('Resolve')
    await settle()
    expect(line().hidden).toBe(false)
    expect(words()).toBe(`Resolved · ${title(a!)}`)
    expect(queueIds()).toEqual([b])
    expect(frontId()).toBe(b)
    await pollTick()
    expect(queueIds(), 'a poll keeps a held ask out').toEqual([b])
    // 1 ms short of the hold, read from the clock: settle() is about 20 ms, a few more on a busy machine
    await vi.advanceTimersByTimeAsync(pressedAt + 5_000 - 1 - Date.now())
    expect(writes(bridge)).toEqual([])
    await holdPast()
    expect(writes(bridge)).toEqual([`/api/items/${a}/resolve`])
    expect(bridge.posts[0]!.init?.keepalive).toBe(true)
    expect(line().hidden).toBe(true)
  })

  it('Undo sends nothing and the ask comes back', async () => {
    const { order: [a, b], title, bridge } = await boot(['Which soil for the raised beds?', 'How tall should the fence be?'])
    more('Dismiss')
    await settle()
    expect(words()).toBe(`Dismissed · ${title(a!)}`)
    click(line().querySelector('.undo-line-btn'))
    await settle()
    expect(line().hidden).toBe(true)
    expect(queueIds()).toEqual([a, b])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(writes(bridge).filter((u) => /\/(dismiss|resolve)$/.test(u))).toEqual([])
  })

  it('stacks holds, names the newest, and Undo takes the newest', async () => {
    const { order: [a, b], title, bridge } = await boot(['Which soil for the raised beds?', 'How tall should the fence be?'])
    more('Resolve')
    await settle()
    more('Dismiss')
    await settle()
    expect(words()).toBe(`Dismissed · ${title(b!)}`)
    click(line().querySelector('.undo-line-btn'))
    await settle()
    expect(words()).toBe(`Resolved · ${title(a!)}`)
    expect(queueIds()).toEqual([b])
    await holdPast()
    expect(writes(bridge)).toEqual([`/api/items/${a}/resolve`])
  })

  it('hiding the window sends every held write once, oldest first', async () => {
    const { order: [a, b], bridge } = await boot(['Which soil for the raised beds?', 'How tall should the fence be?'])
    more('Resolve')
    await settle()
    more('Dismiss')
    await settle()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(writes(bridge)).toEqual([`/api/items/${a}/resolve`, `/api/items/${b}/dismiss`])
    Reflect.deleteProperty(document, 'visibilityState')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(writes(bridge).filter((u) => /\/(resolve|dismiss)$/.test(u))).toHaveLength(2)
  })

  it('closing the page sends every held write once', async () => {
    const { order: [a], bridge } = await boot(['Which soil for the raised beds?'])
    more('Resolve')
    await settle()
    window.dispatchEvent(new Event('beforeunload'))
    expect(writes(bridge)).toEqual([`/api/items/${a}/resolve`])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(writes(bridge).filter((u) => u.endsWith('/resolve'))).toHaveLength(1)
  })

  it('leaving Home keeps the hold and its line, and the write goes at 5 s', async () => {
    const { order: [a], bridge } = await boot(['Which soil for the raised beds?'])
    more('Resolve')
    await settle()
    click(document.querySelector('#tabs [data-tab="boards"]'))
    await settle()
    expect(line().hidden).toBe(false)
    await holdPast()
    expect(writes(bridge)).toEqual([`/api/items/${a}/resolve`])
    expect(line().hidden).toBe(true)
  })

  it('an answer from elsewhere sends the hold at once, so the server decides', async () => {
    const { d, order: [a], bridge } = await boot(['Which soil for the raised beds?'])
    more('Dismiss')
    await settle()
    replyFromElsewhere(d, a!, 'Loam')
    await pollTick()
    await settle()
    expect(writes(bridge)).toEqual([`/api/items/${a}/dismiss`])
  })

  it('a held answer that fails after another window answered switches no page and takes no focus (U6)', async () => {
    const { d, bridge, order } = await boot(['Which soil?'])
    const id = order[0]!
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const card = document.querySelector<HTMLElement>('#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card')!
    const editor = card.querySelector<HTMLTextAreaElement>('.reply-input:not(.reply-context-input)')!
    editor.value = 'Loam please'
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    click(buttonLabelled('Send', card))
    await settle()
    expect(words()).toBe('Sent “Loam please” · Which soil?')
    // the person goes to Plans; meanwhile another window answers, and the held write fails
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const focused = document.activeElement
    expect(replyFromElsewhere(d, id, 'Compost').ok).toBe(true)
    bridge.failPostsWith(503)
    expectConsoleError(/reply failed/)
    await holdPast()
    await pollTick()
    expect(document.getElementById('boards')!.hidden, 'the person stays on Plans').toBe(false)
    expect(document.activeElement, 'and keeps the keyboard').toBe(focused)
    // the text waits in the unsent responses on Home
    await showInbox()
    expect(document.querySelector('#needsYouList .stale-drafts-fold')?.textContent).toContain('Loam please')
  })

  it('a write that is not held, on a held step from Plans, sends the held write first (U5)', async () => {
    // "I'll take a while" with the Later section off goes at once (U3); it is drawn only for an asker that runs the
    // answer watcher (rowview.js's runsAnswerWatcher), so the plan is a Copilot session's
    localStorage.setItem('agent-inbox-later-section', 'false')
    const d = open()
    upsertBoard(d, { project: 'garden', stream: 'main', agent: 'copilot', title: 'Spring plan', rows: [{
      label: 'Order seeds', status: 'blocked', next_step: 'Decide on the seeds.', action_owner: 'decision',
      options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }],
    }] })
    const board = getBoard(d, 'garden', 'Spring plan')!
    const r = board.rows[0]!.id
    const bridge = await bootApp(d)
    await showInbox()
    await pollTick()
    click(document.querySelector('#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card .opt-pill.rec'))
    await settle()
    expect(words()).toBe('Answered “Order now” · Decide on the seeds.')
    // Plans still draws the held step, as a person opens it (test/dom/row-handled.test.ts)
    click(document.querySelector('#tabs [data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row .row-expand')))
    await settle()
    const plans = document.getElementById('boards')!
    click(plans.querySelector('details.wait-menu > summary'))
    click(buttonLabelled('Back in ~1 h', plans))
    await settle()
    expect(writes(bridge)).toEqual([
      `/api/boards/${board.id}/rows/${r}/annotate`,
      `/api/boards/${board.id}/rows/${r}/stop-waiting`,
    ])
    expect(line().hidden).toBe(true)
    await holdPast()
    expect(writes(bridge).filter((u) => u.endsWith('/annotate'))).toHaveLength(1)
  })

  it('a held write that lands while a poll left a draft navigation waiting switches no page and takes no focus (U6)', async () => {
    const d = open()
    upsertBoard(d, { ...AGENT, title: 'Spring plan', rows: [{
      label: 'Order seeds', status: 'blocked', next_step: 'Decide.', action_owner: 'decision',
      options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }],
    }] })
    advanceClock()
    const pan = insertItem(d, { project: 'kitchen', stream: 'main', agent: 'cook', kind: 'question', title: 'Which pan?' })
    const step = getBoard(d, 'garden', 'Spring plan')!.rows[0]!.id
    const bridge = await bootApp(d)
    await showInbox()
    await pollTick()
    // a draft on another question, typed on Home
    if (frontId() !== pan) { click(document.querySelector(`#needsYouList [data-card-id="${pan}"]`)); await settle() }
    type(answerInput(pan), 'The iron one')
    await settle()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector(`#needsYouList [data-card-id="${step}"]`))
    await settle()
    click(await reach(() => document.querySelector(`#needsYouList [data-card-id="${step}"] .opt-pill.rec`)))
    await settle()
    expect(line().hidden).toBe(false)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const focused = document.activeElement
    // another window answers the question: a poll sets the draft aside and leaves its navigation for the next human frame
    expect(replyFromElsewhere(d, pan, 'Copper').ok).toBe(true)
    await pollTick()
    expect(document.getElementById('boards')!.hidden).toBe(false)
    // the held write lands 5 s after the press, in frames nobody asked for
    await holdPast()
    await pollTick()
    expect(writes(bridge).some((u) => u.endsWith('/annotate'))).toBe(true)
    expect(document.getElementById('boards')!.hidden, 'the person stays on Plans').toBe(false)
    // a redraw may swap the element for its twin, as it does with no press: the same title of the same ask
    expect(document.activeElement?.id, 'and keeps the keyboard').toBe(focused?.id)
    expect(document.activeElement?.closest('[data-card-id]')?.getAttribute('data-card-id')).toBe(focused?.closest('[data-card-id]')?.getAttribute('data-card-id'))
  })

  it('an option held while another window answers keeps the other answer and keeps the choice with its notice', async () => {
    const { d, order: [id], bridge } = await boot(['Which soil?'])
    const card = document.querySelector<HTMLElement>('#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card')!
    click(card.querySelector('.opt-pill.rec'))
    await settle()
    expect(words()).toBe('Answered “Loam” · Which soil?')
    expect(replyFromElsewhere(d, id!, 'Compost mix').ok).toBe(true)
    // the poll shows the other answer and sends the hold at once: the server refuses the choice
    await pollTick()
    await settle()
    await holdPast()
    await pollTick()
    expect(getItem(d, id!)?.reply, 'the other window answer stands').toBe('Compost mix')
    const fold = document.querySelector('#needsYouList .stale-drafts-fold')?.textContent ?? ''
    expect(fold, 'the choice waits in the unsent responses').toContain('Loam')
    expect(fold).toMatch(/newer reply/i)
    expect(writes(bridge).filter((u) => u.endsWith('/reply'))).toHaveLength(1)
  })
})
