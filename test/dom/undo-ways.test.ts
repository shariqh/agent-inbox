// @vitest-environment jsdom
// Release 6, pull request 4: every way of handling an ask waits 5 s under the Undo line (U3), and
// the ways U3 leaves out are sent at once. Fixtures: project garden, board Spring plan.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  advanceBoardRow, annotateBoardRow, archiveBoard, closeProject, getBoard, insertItem, listBoards, updateBoardRow, upsertBoard,
} from '../../src/store.js'
import {
  answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, frontId, holdPast, pollTick, queueLines, reach, sendButton,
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

const FRONT = '#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card'
const card = () => document.querySelector<HTMLElement>(FRONT)!
const more = (label: string) => { click(card().querySelector('.ask-more > summary')); click(buttonLabelled(label, card())) }
const words = () => document.querySelector('#undoLine .undo-words')!.textContent
const OPTIONS = [{ label: 'Loam', recommended: true }, { label: 'Compost mix' }]

type Setup = { db: ReturnType<typeof open>; id: string; board?: string }
async function bootWith(make: (db: ReturnType<typeof open>) => Setup) {
  const db = open()
  const setup = make(db)
  const bridge = await bootApp(db)
  await showInbox()
  await pollTick()
  return { ...setup, bridge, posts: () => bridge.posts.map((p) => p.url) }
}
const question = (db: ReturnType<typeof open>) => ({ db, id: insertItem(db, { ...AGENT, project: 'garden', kind: 'question', title: 'Which soil for the raised beds?', options: OPTIONS }) })
// "I'll take a while" is drawn only for an asker that runs the answer watcher (rowview.js's
// runsAnswerWatcher): a Copilot session, as test/dom/later-section.test.ts asks it
const watchedQuestion = (db: ReturnType<typeof open>) => ({ db, id: insertItem(db, { ...AGENT, agent: 'copilot', project: 'garden', kind: 'question', title: 'Which soil for the raised beds?', options: OPTIONS }) })
// a hand-off is a done item with a next step (the store's isHandoffInput), as test/dom/handoff-dismiss.test.ts makes one
const handoff = (db: ReturnType<typeof open>) => ({ db, id: insertItem(db, { ...AGENT, project: 'garden', kind: 'done', title: 'Water the beds', next_step: 'Try it on the kitchen board' }) })
function row(db: ReturnType<typeof open>, task: boolean) {
  upsertBoard(db, { project: 'garden', stream: 'main', agent: 'planter', title: 'Spring plan', rows: [{
    label: 'Order seeds', status: 'blocked', next_step: 'Decide on the seeds.',
    action_owner: task ? 'task' : 'decision', ...(task ? {} : { options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }] }),
  }] })
  const board = getBoard(db, 'garden', 'Spring plan')!
  return { db, id: board.rows[0]!.id, board: board.id }
}
// two task steps of one plan: every row write moves the plan's revision (UA-1)
function twoRows(db: ReturnType<typeof open>) {
  upsertBoard(db, { project: 'garden', stream: 'main', agent: 'planter', title: 'Spring plan', rows: [
    { label: 'Order seeds', status: 'blocked', next_step: 'Order the seeds.', action_owner: 'task' },
    { label: 'Water the beds', status: 'blocked', next_step: 'Water them at dawn.', action_owner: 'task' },
  ] })
  const board = getBoard(db, 'garden', 'Spring plan')!
  return { db, id: board.rows[0]!.id, board: board.id }
}
const rowWrites = (page: { posts: () => string[] }) =>
  page.posts().filter((u) => /\/rows\/[^/]+\/(handled|annotate|snooze)$/.test(u)).map((u) => u.split('/').at(-1))
const planRows = (page: { db: ReturnType<typeof open> }) => getBoard(page.db, 'garden', 'Spring plan')!.rows
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}
// the queue's ids in order, read through pull request 2's harness helper queueLines()
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)
// C71: a POST matching `match` waits until the test opens the returned gate, then answers `response`
// or goes to the viewer; test/dom/viewer-restart.test.ts's own helper, copied (the harness exports none)
function holdPost(match: string, response?: Response) {
  const fetchNow = globalThis.fetch
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'POST' && String(input).includes(match)) {
      await gate
      if (response) return response
    }
    return fetchNow(input, init)
  }
  return release
}

const WAYS = [
  { name: 'a tile', make: question, press: () => click(card().querySelector('.opt-pill.rec')), words: 'Answered “Loam” · Which soil for the raised beds?', route: /\/api\/items\/[^/]+\/reply$/ },
  { name: 'a typed answer', make: question, press: () => { type(answerInput(frontId()!)!, 'Use the compost'); click(sendButton(frontId()!)) }, words: 'Sent “Use the compost” · Which soil for the raised beds?', route: /\/reply$/ },
  { name: 'Needs clarification', make: question, press: () => more('Needs clarification'), words: 'Asked the agent to clarify · Which soil for the raised beds?', route: /\/reply$/ },
  { name: 'Decline', make: question, press: () => more('Decline'), words: 'Declined · Which soil for the raised beds?', route: /\/reply$/ },
  { name: 'Not now · 4h', make: question, press: () => more('Not now · 4h'), words: 'Not now, back in 4 hours · Which soil for the raised beds?', route: /\/api\/items\/[^/]+\/snooze$/ },
  { name: 'Tomorrow', make: question, press: () => more('Tomorrow'), words: 'Back tomorrow · Which soil for the raised beds?', route: /\/snooze$/ },
  { name: 'Next week', make: question, press: () => more('Next week'), words: 'Back next week · Which soil for the raised beds?', route: /\/snooze$/ },
  { name: 'Pin for later', make: question, press: () => more('Pin for later'), words: 'Pinned for later · Which soil for the raised beds?', route: /\/api\/items\/[^/]+\/later$/ },
  { name: 'a hand-off’s I’ve done my part', make: handoff, press: () => click(buttonLabelled('I’ve done my part', card())), words: 'Marked done · Try it on the kitchen board', route: /\/api\/items\/[^/]+\/acknowledge$/ },
  { name: 'a row’s tile', make: (db: ReturnType<typeof open>) => row(db, false), press: () => click(card().querySelector('.opt-pill.rec')), words: 'Answered “Order now” · Decide on the seeds.', route: /\/api\/boards\/[^/]+\/rows\/[^/]+\/annotate$/ },
  { name: 'a row’s I’ve done my part', make: (db: ReturnType<typeof open>) => row(db, true), press: () => click(card().querySelector('[data-press-control="handled"]')), words: 'Marked done · Decide on the seeds.', route: /\/rows\/[^/]+\/handled$/ },
  { name: 'a row’s snooze', make: (db: ReturnType<typeof open>) => row(db, false), press: () => more('Not now · 4h'), words: 'Not now, back in 4 hours · Decide on the seeds.', route: /\/rows\/[^/]+\/snooze$/ },
  { name: 'a row’s pin', make: (db: ReturnType<typeof open>) => row(db, false), press: () => more('Pin for later'), words: 'Pinned for later · Decide on the seeds.', route: /\/rows\/[^/]+\/later$/ },
] as const

describe('every way waits 5 s under the Undo line (U3)', () => {
  it.each(WAYS)('$name: nothing before 5 s, the line names it, and one write at 5 s', async (way) => {
    const page = await bootWith(way.make)
    way.press()
    await settle()
    expect(words()).toBe(way.words)
    expect(frontId()).not.toBe(page.id)
    expect(page.posts().filter((u) => way.route.test(u))).toEqual([])
    await holdPast()
    expect(page.posts().filter((u) => way.route.test(u))).toHaveLength(1)
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
  })

  it('a plan step’s Undo line names the ask as its card and queue line head it, by its next step', async () => {
    await bootWith((db) => row(db, false))
    const heading = card().querySelector('.ask-title')!.textContent!.trim()
    expect(heading).toBe('Decide on the seeds.')
    click(card().querySelector('.opt-pill.rec'))
    await settle()
    expect(words()).toBe(`Answered “Order now” · ${heading}`)
  })

  it('"I’ll take a while" with Later on waits, and its write defers the ask', async () => {
    const page = await bootWith(watchedQuestion)
    click(card().querySelector('details.wait-menu > summary'))
    click(buttonLabelled('Back in ~1 h', card()))
    await settle()
    expect(words()).toBe('I’ll take a while: the agent was told · Which soil for the raised beds?')
    expect(page.posts().filter((u) => u.endsWith('/stop-waiting'))).toEqual([])
    await holdPast()
    expect(page.posts().filter((u) => u.endsWith('/stop-waiting'))).toHaveLength(1)
  })

  it('a typed answer undone keeps its text, and nothing was claimed or sent (U6, U12)', async () => {
    const page = await bootWith(question)
    type(answerInput(page.id)!, 'Use the compost')
    click(sendButton(page.id))
    await settle()
    click(document.querySelector('#undoLine .undo-line-btn'))
    await settle()
    expect(frontId()).toBe(page.id)
    expect(answerInput(page.id)!.value).toBe('Use the compost')
    await holdPast()
    expect(page.posts().filter((u) => u.endsWith('/reply'))).toEqual([])
  })

  it('a second way on a held row sends the first at once; once it lands the second is a correction and goes too (U5, H3)', async () => {
    const page = await bootWith((db) => row(db, true))
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    click(document.querySelector('#tabs [data-tab="boards"]'))
    await settle()
    // the plan and its row opened as a person opens them (test/dom/row-handled.test.ts)
    click(await reach(() => document.querySelector('#boards .board-row .row-expand')))
    await settle()
    // the row on Plans still offers its reply field: an answer there is a second hold on the same ask
    const field = document.querySelector<HTMLTextAreaElement>(`#boards [data-draft-focus-key="row:${page.id}"]`)!
    type(field, 'Watered at dawn')
    click(buttonLabelled('Send', field.closest('.row-answer')!))
    await settle()
    // the handled write went at once (U5); its reload found the step no longer waiting, so the answer went
    // next (H3), with the revisions that reload read (UA-1), because the step's response is the one the
    // handled write left (C71 item 1): one POST each, both landed, no Undo line
    expect(rowWrites(page)).toEqual(['handled', 'annotate'])
    expect(planRows(page).map((r) => [Boolean(r.handled_at), r.annotation ?? null])).toEqual([[true, 'Watered at dawn']])
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    await holdPast()
    expect(rowWrites(page)).toEqual(['handled', 'annotate'])
  })

  it('two steps of one plan held together both land, each at its own 5 s (UA-1)', async () => {
    const page = await bootWith(twoRows)
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    // the other step is in front now
    more('Not now · 4h')
    await settle()
    expect(rowWrites(page)).toEqual([])
    await holdPast()
    expect(rowWrites(page)).toEqual(['handled', 'snooze'])
    const rows = planRows(page)
    expect(rows.filter((r) => r.handled_at).length).toBe(1)
    expect(rows.filter((r) => r.snoozed_until).length).toBe(1)
    expect(rows.filter((r) => r.handled_at || r.snoozed_until).length).toBe(2)
    expect(document.getElementById('status')!.textContent).toBe('')
  })

  it('the same two held steps both land when hiding the window sends them at once (UA-1, U7)', async () => {
    const page = await bootWith(twoRows)
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    more('Not now · 4h')
    await settle()
    hide()
    await settle()
    Reflect.deleteProperty(document, 'visibilityState')
    expect(rowWrites(page)).toEqual(['handled', 'snooze'])
    const rows = planRows(page)
    expect(rows.filter((r) => r.handled_at || r.snoozed_until).length).toBe(2)
    await holdPast()
    expect(rowWrites(page)).toEqual(['handled', 'snooze'])
  })

  it('an answer given elsewhere during the hold is kept, and the held answer is refused (C71 item 1)', async () => {
    const page = await bootWith((db) => row(db, false))
    click(card().querySelector('.opt-pill.rec'))
    await settle()
    expect(words()).toBe('Answered “Order now” · Decide on the seeds.')
    expect(rowWrites(page)).toEqual([])
    // another window answers the same step while this one's answer is held
    expect(annotateBoardRow(page.db, page.id, 'Wait', 'answer')).toBe(true)
    // the poll finds the step answered, so the hold is sent at once (H3); its response is not the one
    // at the press, so it goes with the press's revisions and the server refuses it
    await pollTick()
    await settle()
    expect(rowWrites(page)).toEqual(['annotate'])
    expect(planRows(page).map((r) => [r.annotation ?? null, r.annotation_kind ?? null])).toEqual([['Wait', 'answer']])
    await holdPast()
    expect(rowWrites(page)).toEqual(['annotate'])
    expect(planRows(page).map((r) => r.annotation ?? null)).toEqual(['Wait'])
  })

  it('a held step waiting behind a write that never answers goes once that write is given up at 30 s, and neither is sent twice (C71 item 2, U2)', async () => {
    const page = await bootWith(twoRows)
    const second = planRows(page).find((r) => r.label === 'Water the beds')!.id
    const release = holdPost('/handled')
    expectConsoleError(/\/handled failed/)
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    more('Not now · 4h')
    await settle()
    try {
      await holdPast()
      // the handled write waits at the gate; the snooze waits behind it in rowHold
      expect(rowWrites(page)).toEqual([])
      expect(queueIds()).not.toContain(second)
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      // the handled write is given up at its 30 s limit, and the snooze behind it goes while its own hold is still out
      expect(rowWrites(page)).toEqual(['snooze'])
    } finally {
      release()
      await settle()
    }
    await settle()
    // the given-up write reaches the server once its gate opens, with the revisions of its press: the snooze moved
    // the plan meanwhile, so the server refuses it. Each is sent once, and none lands on something that changed
    expect(rowWrites(page).sort()).toEqual(['handled', 'snooze'])
    const rows = planRows(page)
    expect(rows.filter((r) => r.handled_at).length).toBe(0)
    expect(rows.filter((r) => r.snoozed_until).length).toBe(1)
  })

  it('when the first of two held steps fails, the second still lands (C71 item 4)', async () => {
    const page = await bootWith(twoRows)
    // the first step's write answers 500 as soon as it is made: the gate is open from the start, and
    // the answer never reaches the viewer, so the bridge records only the snooze
    holdPost('/handled', new Response('boom', { status: 500 }))()
    expectConsoleError(/POST \/api\/boards\/[^ ]+\/handled failed: HTTP 500/)
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    more('Not now · 4h')
    await settle()
    // hiding sends both at once, so the snooze waits in rowHold for the failed write
    hide()
    await settle()
    Reflect.deleteProperty(document, 'visibilityState')
    expect(rowWrites(page)).toEqual(['snooze'])
    const rows = planRows(page)
    expect(rows.filter((r) => r.handled_at).length).toBe(0)
    expect(rows.filter((r) => r.snoozed_until).length).toBe(1)
  })

  it('a held step whose ask moves under the hold is refused, with today’s words (C71 items 3 and 4)', async () => {
    const page = await bootWith((db) => row(db, false))
    more('Not now · 4h')
    await settle()
    // the agent asks again on the same step: a new action_version
    const plan = getBoard(page.db, 'garden', 'Spring plan')!
    expect(advanceBoardRow(page.db, {
      project: 'garden', title: 'Spring plan', label: 'Order seeds', agent: 'planter',
      expectedBoardVersion: plan.revision, expectedRevision: plan.rows[0]!.revision,
      note: '', next_step: 'Decide on the early seeds.', action_owner: 'decision', impact: '',
      options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }],
    }).ok).toBe(true)
    await pollTick()
    expect(rowWrites(page)).toEqual([])
    await holdPast()
    // the press's revisions went, the server refused, and the step says so beside it
    expect(rowWrites(page)).toEqual(['snooze'])
    expect(planRows(page).map((r) => r.snoozed_until ?? null)).toEqual([null])
    expect([...document.querySelectorAll(`.write-error[data-error-for="${page.id}"]`)].map((el) => el.textContent))
      .toContain('This step changed before your click, so nothing was applied. Check it and try again.')
  })
})

// H20: a held step's write is the person's decision about what they saw at the press. It goes with fresh
// revisions only while the step asks the same thing; when its project closed, its plan was archived, it no
// longer waits on the person or it was removed, the press's revisions go and the server refuses it, or,
// where the server would take them, the page refuses it itself. It never lands.
describe('a held step whose world changed under the hold never lands (H20)', () => {
  const pressTile = async () => {
    click(card().querySelector('.opt-pill.rec'))
    await settle()
    expect(words()).toBe('Answered “Order now” · Decide on the seeds.')
  }
  const kept = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .stale-drafts-fold .stale-draft-line')].map((l) => l.textContent)

  it('its project closed, with nothing else moved: the page refuses the answer itself and says so', async () => {
    const page = await bootWith((db) => row(db, false))
    await pressTile()
    expect(closeProject(page.db, 'garden')).toBe(true)
    await pollTick()
    await holdPast()
    expect(rowWrites(page)).toEqual([])
    expect(planRows(page).map((r) => r.annotation ?? null)).toEqual([null])
    expect(kept()).toHaveLength(1)
    expect(kept()[0]).toContain('Your choice "Order now" was not applied: this project was closed first.')
  })

  it('its project closed and the plan moved on another step: the choice is refused, kept, and never lands on the closed project', async () => {
    const page = await bootWith((db) => {
      upsertBoard(db, { ...AGENT, title: 'Spring plan', rows: [
        { label: 'Order seeds', status: 'blocked', next_step: 'Decide on the seeds.', action_owner: 'decision', options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }] },
        { label: 'Dig the beds', status: 'partial', note: 'Half dug.' },
      ] })
      return { db, id: getBoard(db, 'garden', 'Spring plan')!.rows[0]!.id }
    })
    await pressTile()
    // an agent updates the other step, which moves the plan's revision, and then the project is closed
    const plan = getBoard(page.db, 'garden', 'Spring plan')!
    updateBoardRow(page.db, {
      ...AGENT, title: 'Spring plan', label: 'Dig the beds', expectedBoardVersion: plan.revision,
      expectedRevision: plan.rows[1]!.revision, status: 'partial', note: 'Half dug, the second bed too.',
    })
    expect(closeProject(page.db, 'garden')).toBe(true)
    await pollTick()
    await holdPast()
    await pollTick()
    expect(planRows(page).map((r) => r.annotation ?? null)).toEqual([null, null])
    expect(rowWrites(page).filter((w) => w === 'annotate').length, 'the write is not resent against the current revisions').toBeLessThanOrEqual(1)
    expect(kept()).toHaveLength(1)
    expect(kept()[0]).toContain('Your choice "Order now" was not applied: this project was closed first.')
  })

  it('its project closed: "I’ve done my part" is refused by the page and marks nothing', async () => {
    const page = await bootWith((db) => row(db, true))
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    expect(words()).toBe('Marked done · Decide on the seeds.')
    expect(closeProject(page.db, 'garden')).toBe(true)
    await pollTick()
    await holdPast()
    expect(rowWrites(page)).toEqual([])
    expect(planRows(page).map((r) => r.handled_at ?? null)).toEqual([null])
  })

  it('a step of a project closed before the press, peeked into, is not held: it is marked at once, as before the hold', async () => {
    const page = await bootWith((db) => {
      const made = row(db, true)
      expect(closeProject(db, 'garden')).toBe(true)
      return made
    })
    click(document.getElementById('closedProjectsTrigger'))
    click(document.querySelector('#launcher [role="option"][data-entry="archived:garden"]'))
    await settle()
    expect(frontId()).toBe(page.id)
    click(card().querySelector('[data-press-control="handled"]'))
    await settle()
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    expect(rowWrites(page)).toEqual(['handled'])
    expect(planRows(page).map((r) => r.handled_at !== null)).toEqual([true])
  })

  it('its plan archived: the answer goes with the press’s revisions and is refused', async () => {
    const page = await bootWith((db) => row(db, false))
    await pressTile()
    const plan = getBoard(page.db, 'garden', 'Spring plan')!
    expect(archiveBoard(page.db, plan.id, plan.revision)).toBe(true)
    await pollTick()
    await holdPast()
    expect(rowWrites(page)).toEqual(['annotate'])
    expect(listBoards(page.db, { status: 'archived' })[0]!.rows.map((r) => r.annotation ?? null)).toEqual([null])
  })

  it('the step no longer waits on the person: the answer is sent at once with the press’s revisions and refused', async () => {
    // a second step keeps the plan active once the first is done
    const page = await bootWith((db) => {
      upsertBoard(db, { ...AGENT, title: 'Spring plan', rows: [
        { label: 'Order seeds', status: 'blocked', next_step: 'Decide on the seeds.', action_owner: 'decision', options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }] },
        { label: 'Dig the beds', status: 'partial', note: 'Half dug.' },
      ] })
      return { db, id: getBoard(db, 'garden', 'Spring plan')!.rows[0]!.id }
    })
    await pressTile()
    const plan = getBoard(page.db, 'garden', 'Spring plan')!
    updateBoardRow(page.db, {
      ...AGENT, title: 'Spring plan', label: 'Order seeds', expectedBoardVersion: plan.revision,
      expectedRevision: plan.rows[0]!.revision, status: 'done', outcome: 'Ordered by the agent.',
    })
    await pollTick()
    await settle()
    // H3: the poll finds the step no longer waiting and sends the hold at once
    expect(rowWrites(page)).toEqual(['annotate'])
    await holdPast()
    expect(rowWrites(page)).toEqual(['annotate'])
    expect(planRows(page).map((r) => [r.label, r.status, r.annotation ?? null])).toEqual([['Order seeds', 'done', null], ['Dig the beds', 'partial', null]])
  })

  it('the step removed: the answer goes with the press’s revisions and lands nowhere', async () => {
    const page = await bootWith((db) => row(db, false))
    await pressTile()
    const plan = getBoard(page.db, 'garden', 'Spring plan')!
    upsertBoard(page.db, { ...AGENT, title: 'Spring plan', expectedVersion: plan.revision, rows: [] })
    await pollTick()
    await holdPast()
    expect(rowWrites(page)).toEqual(['annotate'])
    expect(planRows(page)).toEqual([])
  })
})

describe('the ways U3 leaves out are sent at once', () => {
  it('"I’ll take a while" with Later off', async () => {
    localStorage.setItem('agent-inbox-later-section', 'false')
    const page = await bootWith(watchedQuestion)
    click(card().querySelector('details.wait-menu > summary'))
    click(buttonLabelled('Back in ~1 h', card()))
    await settle()
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
    expect(page.posts().filter((u) => u.endsWith('/stop-waiting'))).toHaveLength(1)
  })

  it('"Not done after all" on a handled row', async () => {
    const page = await bootWith((db) => row(db, true))
    click(card().querySelector('[data-press-control="handled"]'))
    await holdPast()
    click(document.querySelector('#tabs [data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row .row-expand')))
    await settle()
    click(buttonLabelled('Not done after all', document.querySelector('#boards')!))
    await settle()
    expect(page.posts().filter((u) => u.endsWith('/handled'))).toHaveLength(2)
    expect(document.getElementById('undoLine')!.hidden).toBe(true)
  })
})
