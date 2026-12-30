// @vitest-environment jsdom
// Release 6 (U3, K8): a guest's ways of handling an ask wait 5 s under the Undo line too, but only the
// writes the hub lets a guest make (GUEST_WRITES): an answer, a reply from More, and "I’ve done my part".
// Resolve, Dismiss, the snoozes and the pin are never drawn for a guest, so nothing of theirs is held.
// The real scoped viewer serves the page, as the remote entry builds one per guest. Values are
// synthetic: garden, someone's made-up beds.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, insertItem, upsertBoard } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { bootApp, click, freshDb, frontId, holdPast, pollTick, row, settle, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const A = { stream: '', agent: 'claude-code' }

/** Hidden by the page's styles: the element or an ancestor computes to display: none. */
function styledAway(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return true
  }
  return false
}

/** The first match outside a panel the page has hidden. */
function shownIn(selector: string): Element | undefined {
  return [...document.querySelectorAll(selector)].find((el) => !el.closest('[hidden]'))
}

/** A guest's view of the hub's page on `d`, recording every request. */
async function boot(d: Database.Database, scope: string[], agents: string[] = []) {
  // the hub view's bridge, as electron/remote-preload.cjs exposes it
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('undo-guest-home-'), scope, guestOf: () => ({ login: 'friend@example.com', name: null, projects: scope, agents }) })
  const requests: Array<{ method: string; url: string }> = []
  await bootApp(d, {
    interceptFetch: async (input, init) => {
      requests.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input) })
      return await viewer.request(String(input), init)
    },
  })
  await pollTick()
  await settle()
  return requests
}

const posted = (requests: Array<{ method: string; url: string }>, route: RegExp) =>
  requests.filter((r) => r.method === 'POST' && route.test(r.url)).map((r) => r.url)
const undoLine = () => document.getElementById('undoLine') as HTMLElement
const undoWords = () => undoLine().querySelector('.undo-words')?.textContent ?? ''

/** Brings `id` to the front, as a person does by pressing its line, and returns its card. */
async function inFront(id: string): Promise<HTMLElement> {
  if (frontId() !== id) {
    click(row(id))
    await settle()
  }
  expect(frontId()).toBe(id)
  return row(id)!.querySelector('.nrow-card') as HTMLElement
}

describe('a guest\'s holds (part 4, K8)', () => {
  it('holds a guest\'s answer and Undo sends nothing; at 5 s the hub takes it', async () => {
    db = freshDb()
    const question = insertItem(db, {
      project: 'garden', ...A, session: 's1', kind: 'question', title: 'Which bed first?',
      options: [{ label: 'Front bed', recommended: true }, { label: 'Back bed' }],
    })
    const requests = await boot(db, ['garden'])
    const reply = new RegExp(`^/api/items/${question}/reply$`)
    click((await inFront(question)).querySelector('.opt-pill.rec'))
    await settle()
    expect(undoLine().hidden).toBe(false)
    expect(undoWords()).toBe('Answered “Front bed” · Which bed first?')
    expect(posted(requests, reply)).toEqual([])
    click(undoLine().querySelector('.undo-line-btn'))
    await settle()
    expect(undoLine().hidden).toBe(true)
    await holdPast()
    expect(posted(requests, reply)).toEqual([])
    // the ask is back in front; one poll later the tile is past its 400 ms guard
    expect(frontId()).toBe(question)
    await pollTick()
    click((await inFront(question)).querySelector('.opt-pill.rec'))
    await settle()
    expect(undoWords()).toBe('Answered “Front bed” · Which bed first?')
    expect(posted(requests, reply)).toEqual([])
    await holdPast()
    expect(posted(requests, reply)).toHaveLength(1)
  })

  it('holds a guest\'s "I’ve done my part" on a task row; after it sends there is no "Not done after all"', async () => {
    db = freshDb()
    upsertBoard(db, { project: 'garden', ...A, title: 'Garden release', rows: [
      { label: 'Buy seeds', status: 'blocked', note: 'Seeds are needed.', next_step: 'Buy the seeds', action_owner: 'task', impact: 'Unblocks planting' },
    ] } as never)
    const step = getBoard(db, 'garden', 'Garden release')!.rows[0]!
    const requests = await boot(db, ['garden'])
    const handled = new RegExp(`/rows/${step.id}/handled$`)
    click((await inFront(step.id)).querySelector('[data-press-control="handled"]'))
    await settle()
    expect(undoWords()).toBe('Marked done · Buy the seeds')
    expect(posted(requests, handled)).toEqual([])
    await holdPast()
    expect(posted(requests, handled)).toHaveLength(1)
    expect(getBoard(db, 'garden', 'Garden release')!.rows[0]!.handled_at).not.toBeNull()
    // on Plans the step's way back is drawn but hidden for a guest (GUEST_HIDDEN)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards .plan-bar'))
    await settle()
    const expand = document.querySelector('#boards .board-row .row-expand')
    if (expand && !shownIn('.handled-btn.undo-btn')) {
      click(expand)
      await settle()
    }
    const undo = shownIn('.handled-btn.undo-btn')
    expect(undo, '"Not done after all" is drawn').toBeTruthy()
    expect(styledAway(undo as Element), '"Not done after all" is hidden').toBe(true)
  })

  it('a guest\'s held step stays drawn on Plans; the same option pressed again there sends nothing more', async () => {
    db = freshDb()
    upsertBoard(db, { project: 'garden', ...A, title: 'Garden release', rows: [
      { label: 'Pick a bed', status: 'blocked', next_step: 'Pick the bed to sow first', action_owner: 'decision',
        options: [{ label: 'Front bed', recommended: true }, { label: 'Back bed' }] },
    ] } as never)
    const step = getBoard(db, 'garden', 'Garden release')!.rows[0]!
    const requests = await boot(db, ['garden'])
    const annotate = new RegExp(`/rows/${step.id}/annotate$`)
    click((await inFront(step.id)).querySelector('.opt-pill.rec'))
    await settle()
    expect(undoWords()).toBe('Answered “Front bed” · Pick the bed to sow first')
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards .plan-bar'))
    await settle()
    const pill = () => shownIn('#boards .opt-pill[data-press-control="option:Front bed"]') as HTMLElement | undefined
    const expand = document.querySelector('#boards .board-row .row-expand')
    if (expand && !pill()) {
      click(expand)
      await settle()
    }
    expect(pill()!.getAttribute('data-press')).toBeNull()
    click(pill())
    await settle()
    expect(posted(requests, annotate)).toEqual([])
    expect(undoWords()).toBe('Answered “Front bed” · Pick the bed to sow first')
    await holdPast()
    await pollTick()
    await holdPast()
    expect(posted(requests, annotate)).toHaveLength(1)
    expect(getBoard(db, 'garden', 'Garden release')!.rows[0]!.annotation).toBe('Front bed')
  })

  it('never holds what a guest may not send: More shows no Resolve, Dismiss, snooze or pin', async () => {
    db = freshDb()
    const question = insertItem(db, {
      project: 'garden', ...A, session: 's1', kind: 'question', title: 'Which bed first?',
      options: [{ label: 'Front bed', recommended: true }, { label: 'Back bed' }],
    })
    const requests = await boot(db, ['garden'])
    const reply = new RegExp(`^/api/items/${question}/reply$`)
    const card = await inFront(question)
    click(card.querySelector('.ask-more > summary'))
    await settle()
    const more = row(question)!.querySelector('.nrow-card .ask-more') as HTMLElement
    for (const selector of ['[data-press-control="resolve"]', '[data-press-control="dismiss"]', '[data-press-control="pin"]', '[data-press-control^="snooze:"]']) {
      for (const el of more.querySelectorAll(selector)) expect(styledAway(el), `${selector} is hidden`).toBe(true)
    }
    const clarify = more.querySelector('[data-press-control="clarify"]')
    expect(clarify, 'Needs clarification is drawn').toBeTruthy()
    expect(styledAway(clarify as Element)).toBe(false)
    click(clarify)
    await settle()
    expect(undoWords()).toBe('Asked the agent to clarify · Which bed first?')
    expect(posted(requests, reply)).toEqual([])
    await holdPast()
    expect(posted(requests, reply)).toHaveLength(1)
    // no other write went out
    expect(requests.filter((r) => r.method === 'POST' && !reply.test(r.url))).toEqual([])
  })
})
