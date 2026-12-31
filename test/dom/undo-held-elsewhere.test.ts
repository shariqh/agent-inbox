// @vitest-environment jsdom
// Release 6, pull request 4: where a held ask is still drawn while its write waits 5 s under the Undo
// line and while it is in flight, and what a second press there does. A held record is marked onHold
// (U1), so Home's queue and folds, a session's page, Find and the launcher leave it out; a plan's
// steps are drawn on Plans and in its Plan flow whatever they wait on, so a held step stays there
// with its controls at rest. A second press of the same control is the same decision: it sends
// nothing more (the promise: a held write is never sent twice). A different way flushes the first
// (U5; test/dom/undo-ways.test.ts, "a second way on a held row").
// Fixtures: project garden, session g1, plan Spring plan.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, insertItem, recordActivityCall, upsertActivity, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, freshDb, holdPast, pollTick, reach, searchFor, sendButton, settle, showInbox, type, useDomTest,
} from './harness.js'
import { slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const QUESTION = 'Which soil for the beds?'
function seed(d: Database.Database) {
  upsertActivity(d, { session: 'g1', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'Weeding the beds' })
  recordActivityCall(d, 'g1')
  upsertBoard(d, { project: 'garden', stream: 'main', agent: 'claude-code', title: 'Spring plan', session: 'g1', rows: [{
    label: 'Order seeds', status: 'blocked', next_step: 'Decide on the seeds.', action_owner: 'decision',
    options: [{ label: 'Order now', recommended: true }, { label: 'Wait' }],
  }] })
  advanceClock()
  const q = insertItem(d, { project: 'garden', stream: 'main', agent: 'claude-code', kind: 'question', title: QUESTION, session: 'g1',
    options: [{ label: 'Loam', recommended: true }, { label: 'Compost mix' }] })
  return { q, r: getBoard(d, 'garden', 'Spring plan')!.rows[0]!.id }
}

// every POST waits on the slow link until the test lets it through, so the flight can be looked at
async function boot() {
  db = freshDb()
  const ids = seed(db)
  const link = slowLink()
  const bridge = await bootApp(db, { interceptFetch: link.intercept })
  await showInbox()
  await pollTick()
  return { ...ids, link, bridge, d: db }
}

const line = (id: string) => document.querySelector<HTMLElement>(`#needsYouList .nrow[data-card-id="${id}"]`)
async function pressOnHome(id: string, selector: string) {
  click(line(id))
  await settle()
  click(await reach(() => line(id)?.querySelector(selector)))
  await settle()
}
// anything on the page drawn for the ask: a line, a card, a step's editor or its failure slot
const drawnFor = (id: string) => [
  ...document.querySelectorAll(`[data-card-id="${id}"], [data-press-scope="${id}"], [data-draft-focus-key$=":${id}"], [data-error-for="${id}"]`),
]
const undoWords = () => {
  const el = document.getElementById('undoLine')!
  return el.hidden ? null : el.querySelector('.undo-words')!.textContent
}

async function openStepOnPlans() {
  click(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
  const plan = document.querySelector<HTMLDetailsElement>('#boards details.board')
  if (plan && !plan.open) {
    click(plan.querySelector('summary'))
    await settle()
  }
  // a step that waits on the person is drawn open; a held one waits on no one, so it is opened as a person opens it
  const expand = document.querySelector('#boards .board-row .row-expand')
  if (expand && expand.getAttribute('aria-expanded') !== 'true') {
    click(expand)
    await settle()
  }
}
const planPill = (label: string) => document.querySelector<HTMLElement>(`#boards .opt-pill[data-press-control="option:${label}"]`)

// lets every waiting POST through, then waits out any hold and lets the page read again, twice over
async function drain(link: ReturnType<typeof slowLink>) {
  for (let round = 0; round < 3; round++) {
    while (link.held.length > 0) link.held[0]!.pass()
    await settle()
    await holdPast()
    await pollTick()
  }
}
const writesTo = (bridge: { posts: Array<{ url: string }> }, end: string) => bridge.posts.filter((p) => p.url.endsWith(end)).length

describe('a held question is drawn on no page while it waits or is in flight', () => {
  for (const moment of ['hold', 'flight'] as const) {
    it(`during the ${moment}: not on Home, its session's page or Find, and the launcher's line for it opens nothing`, async () => {
      const { q, link } = await boot()
      await pressOnHome(q, '.opt-pill.rec')
      expect(undoWords()).toBe(`Answered “Loam” · ${QUESTION}`)
      if (moment === 'flight') {
        await holdPast()
        expect(link.held.map((p) => p.url)).toEqual([`/api/items/${q}/reply`])
      }
      expect(drawnFor(q), 'Home').toEqual([])
      // its session's page lists the session's other asks, not this one
      click(document.querySelector('.tab[data-tab="agents"]'))
      await settle()
      click(await reach(() => document.querySelector('[data-session-card="session:g1"] [data-ah-action="open"]')))
      await settle()
      expect(document.querySelector('#agents [data-panel-ask]'), 'the session page shows its other ask').not.toBeNull()
      expect(document.getElementById('agents')!.textContent).not.toContain(QUESTION)
      expect(drawnFor(q), 'the session page').toEqual([])
      // Find, unfiltered, lists no row for it
      click(document.querySelector('.tab[data-tab="find"]'))
      await settle()
      expect(drawnFor(q), 'Find').toEqual([])
      // the launcher still finds it by its words, and choosing it goes to Home, which draws it nowhere
      await showInbox()
      await searchFor('soil')
      const hit = [...document.querySelectorAll('#launcher [role="option"]')].find((o) => o.textContent?.includes(QUESTION))
      click(hit)
      await settle()
      expect(document.querySelector('.tab[data-tab="dashboard"]')!.getAttribute('aria-selected')).toBe('true')
      expect(drawnFor(q), 'after the launcher').toEqual([])
    })
  }
})

describe('a held step stays drawn on Plans, at rest, and a second press of it sends nothing more', () => {
  it('during the hold and the flight its options are drawn with no press state', async () => {
    const { r, link } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    expect(undoWords()).toBe('Answered “Order now” · Decide on the seeds.')
    await openStepOnPlans()
    for (const label of ['Order now', 'Wait']) {
      expect(planPill(label)!.getAttribute('data-press'), label).toBeNull()
      expect(planPill(label)!.getAttribute('aria-disabled'), label).toBeNull()
    }
    await holdPast()
    expect(link.held.map((p) => p.url.split('/').at(-1))).toEqual(['annotate'])
    expect(planPill('Order now')!.getAttribute('data-press')).toBeNull()
    expect(planPill('Wait')!.getAttribute('data-press')).toBeNull()
  })

  it('the same option pressed again on Plans during the hold: one write, and the Undo line still names it', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    await openStepOnPlans()
    click(planPill('Order now'))
    await settle()
    expect(writesTo(bridge, '/annotate'), 'the press is the same decision: the hold keeps waiting').toBe(0)
    expect(undoWords()).toBe('Answered “Order now” · Decide on the seeds.')
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(1)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Order now')
  })

  it('the same option pressed again on Plans while its write is in flight: one write', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    await openStepOnPlans()
    await holdPast()
    expect(link.held.map((p) => p.url.split('/').at(-1))).toEqual(['annotate'])
    click(planPill('Order now'))
    await settle()
    expect(undoWords(), 'no second hold').toBeNull()
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(1)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Order now')
  })

  it('the same typed answer sent again on Plans during the hold: one write', async () => {
    const { r, link, bridge, d } = await boot()
    click(line(r))
    await settle()
    type(answerInput(r), 'Order the heirloom seeds')
    click(sendButton(r))
    await settle()
    expect(undoWords()).toBe('Sent “Order the heirloom seeds” · Decide on the seeds.')
    // the step is still drawn on Plans with its text; the person sends it again
    await openStepOnPlans()
    const field = () => document.querySelector<HTMLTextAreaElement>(`#boards [data-draft-focus-key="row:${r}"]`)!
    expect(field().value).toBe('Order the heirloom seeds')
    click(buttonLabelled('Send', field().closest('.row-answer')!))
    await settle()
    expect(writesTo(bridge, '/annotate')).toBe(0)
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(1)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Order the heirloom seeds')
  })

  it('a different option pressed on Plans during the hold sends the first now and holds the second (U5)', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    await openStepOnPlans()
    click(planPill('Wait'))
    await settle()
    expect(link.held.map((p) => p.url.split('/').at(-1)), 'the first goes at once').toEqual(['annotate'])
    expect(undoWords()).toBe('Answered “Wait” · Decide on the seeds.')
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(2)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Wait')
  })

  it('a different option pressed on Plans while the first’s write is in flight is held in its turn, then goes after it', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    await openStepOnPlans()
    await holdPast()
    expect(link.held.map((p) => p.url.split('/').at(-1))).toEqual(['annotate'])
    // the person's later decision is held as any press of the step is, not dropped behind the write still out
    click(planPill('Wait'))
    await settle()
    expect(undoWords()).toBe('Answered “Wait” · Decide on the seeds.')
    expect(writesTo(bridge, '/annotate'), 'nothing more goes during its hold').toBe(1)
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(2)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Wait')
  })

  it('its Plan flow draws it too: the same option pressed again in the step’s detail during the hold sends nothing more', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    click(document.querySelector('.tab[data-tab="boards"]'))
    click(await reach(() => buttonLabelled('Plan flow', document.querySelector('#boards .board')!)))
    await settle()
    click(document.querySelector('.mission-node'))
    await settle()
    const detail = () => document.querySelector<HTMLElement>('#missionbox .mission-detail')!
    const pill = () => detail().querySelector<HTMLElement>('.opt-pill[data-press-control="option:Order now"]')!
    expect(pill().getAttribute('data-press')).toBeNull()
    click(pill())
    await settle()
    expect(writesTo(bridge, '/annotate')).toBe(0)
    expect(undoWords()).toBe('Answered “Order now” · Decide on the seeds.')
    await drain(link)
    expect(writesTo(bridge, '/annotate')).toBe(1)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Order now')
  })

  it('a typed answer sent on Plans while the option’s write is in flight is held, then goes as the newer answer: no words lost', async () => {
    const { r, link, bridge, d } = await boot()
    await pressOnHome(r, '.opt-pill.rec')
    await openStepOnPlans()
    await holdPast()
    expect(link.held.map((p) => p.url.split('/').at(-1))).toEqual(['annotate'])
    const field = () => document.querySelector<HTMLTextAreaElement>(`#boards [data-draft-focus-key="row:${r}"]`)!
    type(field(), 'Order the heirloom seeds')
    click(buttonLabelled('Send', field().closest('.row-answer')!))
    await settle()
    // a different decision on a held ask is held in its turn (U5): the option is already on its way
    expect(undoWords()).toBe('Sent “Order the heirloom seeds” · Decide on the seeds.')
    expect(writesTo(bridge, '/annotate')).toBe(1)
    await drain(link)
    // the option landed first; the words went after it as a correction (H3), each write once
    expect(writesTo(bridge, '/annotate')).toBe(2)
    expect(getBoard(d, 'garden', 'Spring plan')!.rows[0]!.annotation).toBe('Order the heirloom seeds')
  })
})
