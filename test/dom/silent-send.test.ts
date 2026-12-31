// @vitest-environment jsdom
// test/dom/silent-send.test.ts
//
// Issue #38 · D1 — "I clicked Send and nothing happened."
//
// Reproduced first in real Chrome over CDP, then here against the real viewer and
// a real temp SQLite DB. The write ALWAYS landed (POST 200, row in the DB); what
// never happened was the frame that says so.
//
// The cause is one confusion. `load()` repaints through `renderIfIdle()` — the §10
// poll gate — and that editable-surface gate is global: `suspendState()` reports
// every draft anywhere in the app. So a handler that ends in a bare `load()` after
// a successful POST is asking the gate for permission to show the human the result
// of their own click — and one half-typed draft on a different board is enough to
// refuse it. Ambient signals now repaint ahead of that gate (#39), but the observed
// list still sat on the old state across repeated poll ticks until a collapse
// revealed the truth. The input held the text, so a second Send re-sent it.
//
// §10 is right and stays: the 3s rebuild must never land under the cursor. What it
// must never do is swallow the confirmation a click asked for. `load()` is the
// poll's; `reloadAndPaint()` is the human's.
//
// The owner reported two surfaces. There are at least SEVEN, all the same defect.
// Every one is covered below, because fixing only what was reported leaves the bug
// shipped.
//
// The last test in this file is the anti-regression: it is GREEN today and must
// stay green. Without it, "fixing" #38 by wiring forceRender() into load() — i.e.
// deleting the gate — passes everything above it.
import { describe, it, expect, afterEach, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, listBoards, upsertActivity, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, badgeCount, bootApp, buttonLabelled, click, freshDb, holdPast, openPlan, pollTick,
  row, rowTitles, searchFor, sendButton, settle, tabCount, type, useDomTest, reach, writeItemNote,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const

function open(): Database.Database {
  db = freshDb()
  return db
}

/** A board with one blocked row waiting on the human. Returns that row's id. */
function blockedRow(d: Database.Database, title = 'PR #429', label = 'Merge'): string {
  upsertBoard(d, { ...AGENT, title, rows: [{ label, status: 'blocked', note: 'ready when you are' }] })
  return listBoards(d).find((b) => b.title === title)!.rows.find((r) => r.label === label)!.id
}

/**
 * Release 6 (U3, U6, L8): an answer leaves the front on the click and waits 5 s under the Undo line; once its write
 * lands the ask waits in With the agent, and its line there opens it in front again.
 */
async function openFromFold(id: string): Promise<void> {
  const fold = document.querySelector<HTMLDetailsElement>('details[data-deferred-fold="with-agent"]')!
  if (!fold.open) {
    click(fold.querySelector(':scope > summary'))
    await settle()
  }
  click(row(id)!.querySelector('.nrow-title'))
  await settle()
}

/** Show the Boards tab, the way the human does. */
async function showBoards(): Promise<void> {
  click(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
}

/** The board card whose title is `title`, in the Boards matrix. */
function boardCard(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('#boards .board')]
    .find((el) => el.querySelector('.board-title')?.textContent?.includes(title)) ?? null
}

/**
 * Board titles by WHERE they are, not merely whether they are in the document —
 * an archived board is still on screen, folded away under "show archived", so a
 * bare `.board-title` sweep would call every one of these assertions green.
 */
function boardTitles(where: 'active' | 'archived'): string[] {
  const sel = where === 'active' ? '#boards .boards > .board .board-title' : '#boards .archived-fold .board-title'
  return [...document.querySelectorAll(sel)].map((el) => el.textContent ?? '')
}

/** The open matrix row-panel's answer input / Send button (boards tab, not the accordion). */
function panelInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('#boards .row-panel .reply-input')
}
function panelSend(): HTMLButtonElement | null {
  return buttonLabelled('Send', document.querySelector('#boards .row-panel') ?? document.createElement('div'))
}

/** Open the plan's page, which draws its first waiting step open, and type into the panel. */
async function answerInMatrix(text: string): Promise<void> {
  await openPlan()
  type(panelInput(), text)
  await settle()
}

/** Archive a plan from its own page by the two-step button, then go Back to the list. */
async function archivePlan(title: string): Promise<void> {
  await openPlan(title)
  click(await reach(() => buttonLabelled('Archive', document.querySelector('#boards .plan-page') ?? undefined)))
  await settle()
  click(buttonLabelled('Really archive?', document.querySelector('#boards .plan-page')!))
  await settle()
  if (document.querySelector('#boards .plan-back')) {
    click(document.querySelector('#boards .plan-back'))
    await settle()
  }
}

/** An open question used to park a draft before testing a write on another tab. */
async function unrelatedQuestion(d: Database.Database): Promise<string> {
  const id = insertItem(d, { ...AGENT, kind: 'question', title: 'bump the timeout?' })
  advanceClock()
  return id
}

const pauseHint = (): string => document.getElementById('pauseHint')?.textContent ?? ''

// ── the reported surfaces ────────────────────────────────────────────────────

describe('#38 · a board-row answer shows itself, with no collapse and no poll tick', () => {
  it('answering from the Needs-you accordion paints the annotation immediately', async () => {
    const d = open()
    const rowId = blockedRow(d)
    await bootApp(d)

    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'merge it')
    click(sendButton(rowId))
    await settle()
    // no collapse and no poll tick: the hold's own 5 s, then the step's line in With the agent
    await holdPast()
    await openFromFold(rowId)

    expect(row(rowId)?.querySelector('.nrow-card .annotation')?.textContent,
      'the saved answer must appear without the human having to collapse the card').toContain('merge it')
    expect(answerInput(rowId)?.value, 'a box that still holds the text re-sends it on the next click').toBe('')
    expect(row(rowId)?.dataset['open'], 'the card the human opened must stay open').toBe('1')
  })

  // THE OWNER'S BUG, stated as an assertion. Two completely unrelated surfaces:
  // a draft in Needs-you silences a Send in the Boards matrix.
  it('…even while an unrelated draft is open on the other tab', async () => {
    const d = open()
    const rowId = blockedRow(d)
    const questionId = await unrelatedQuestion(d)
    await bootApp(d)

    click(row(questionId))
    await settle()
    type(answerInput(questionId), 'unfinished elsewhere')
    await settle()
    expect(row(questionId)?.dataset['open']).toBe('1')

    await showBoards()
    await answerInMatrix('go ahead and merge')
    click(panelSend())
    await settle()
    await holdPast()

    const panel = document.querySelector('#boards .row-panel')
    expect(panel?.querySelector('.annotation')?.textContent,
      'an expanded card on ANOTHER tab must not silence this write').toContain('go ahead and merge')
    expect(panel?.textContent).toContain('Saved · waiting for delivery')
    expect(panelInput()?.value).toBe('')
    // and the row's own state moved: it is answered, so it leaves the attention set
    expect(badgeCount(), 'the badge must agree with what the human just did').toBe(1) // the question only
    expect(rowId).toBeTruthy()
  })

  // THE OTHER SURFACE THE ISSUE NAMES. `sendReply()` is a different function from
  // the board row's `save()` above — different endpoint (/api/items/:id/reply),
  // different state (draftReplies/draftReplyContexts, not rowDrafts) — and it is
  // the one the human hits most, since it is also where the option pills, Enter,
  // the ★'s staged send all land. It ended in a bare `load()`
  // too. At the time, the input's expanded card also participated in suspension,
  // so the gate was guaranteed to refuse. Reverting this one call site alone left
  // the rest of the suite green, which is why it gets its own test rather than
  // riding on a board row's.
  it('answering a QUESTION shows the answer, with no collapse and no poll tick', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'bump the timeout?' })
    await bootApp(d)
    expect(badgeCount()).toBe(1)

    click(row(id))
    await settle()
    type(answerInput(id), 'yes — 30s')
    click(sendButton(id))
    await settle()
    // out of the count at once, while the answer waits 5 s under the Undo line
    expect(badgeCount()).toBe(0)
    await holdPast()
    await openFromFold(id)

    const card = row(id)?.querySelector('.nrow-card')
    expect(card, 'the card must still be on screen, or this proves nothing').not.toBeNull()
    expect(card!.querySelector('.reply-block')?.textContent ?? '(no reply block — the card still shows the question)',
      "the human's own answer must be on screen before anything else happens").toContain('yes — 30s')
    expect(card!.textContent, 'and it must say the response has not been delivered yet').toContain('Saved · waiting for delivery')
    expect(answerInput(id), 'an answered question has no answer box left to re-send from').toBeNull()
    expect(row(id)?.className, 'the row must wear its answered state').toContain('answered')
    expect(badgeCount(), 'an answered question has stopped needing the human').toBe(0)
    expect(row(id)?.dataset['open'], 'the card the human opened must stay open').toBe('1')
  })

  it('a second Send cannot re-send the same string, because the box was cleared', async () => {
    const d = open()
    const rowId = blockedRow(d)
    const bridge = await bootApp(d)

    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'merge it')
    click(sendButton(rowId))
    await settle()
    // release 6 (U3): the step leaves the front on the click, so no Send is left to press during the hold
    expect(sendButton(rowId)).toBeNull()
    await holdPast()
    // the human opens the answered step and clicks Send again — the #38 double-write
    await openFromFold(rowId)
    click(sendButton(rowId))
    await settle()
    await holdPast()

    const annotates = bridge.posts.filter((p) => p.url.includes('/annotate'))
    expect(annotates.length, 'the empty box is what makes the second click a no-op').toBe(1)
  })
})

// ── the surfaces nobody reported ─────────────────────────────────────────────
// Resolve/Dismiss/Note live INSIDE the expanded card. Before expansion stopped
// suspending polls, every one was a self-silencing write, and Resolve could strand
// `openRowId` on a row `render()` would have reconciled away. These tests preserve
// the stronger rule that human writes repaint immediately even when a draft gates
// ordinary polling.

describe('#38 · the card actions repaint the card they live in', () => {
  it('Resolve removes the row, drops the badge, and leaves the viewer LIVE', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)
    expect(badgeCount()).toBe(1)

    click(row(id))
    await settle()
    click(buttonLabelled('Resolve', row(id)!))
    await settle()

    expect(rowTitles()).not.toContain('ship it?')
    expect(badgeCount(), 'a badge that outlives the thing it counts is a badge nobody trusts').toBe(0)

    // …and the proof that `openRowId` was RECONCILED rather than stranded on a row
    // that no longer exists: the viewer must still be able to show new work.
    advanceClock()
    insertItem(d, { ...AGENT, kind: 'question', title: 'and this one?' })
    await pollTick()
    expect(rowTitles(), 'the poll froze — openRowId was left pointing at a deleted row').toContain('and this one?')
    expect(badgeCount()).toBe(1)
  })

  it('Note shows the note it just saved', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)
    click(row(id))
    await settle()
    await writeItemNote(() => row(id), 'deploy after the freeze')

    expect(row(id)?.querySelector('.nrow-card .annotation')?.textContent).toContain('deploy after the freeze')
  })
})

describe('#38 · archiving a board takes the board off the screen', () => {
  it('…even with a half-typed draft parked on a different board', async () => {
    const d = open()
    blockedRow(d, 'BOARD A', 'ship')
    advanceClock()
    blockedRow(d, 'BOARD B', 'deploy')
    await bootApp(d)
    await showBoards()
    expect(boardTitles('active').join(' ')).toContain('BOARD A')

    // park a draft on B — a draft anywhere suspends every editable surface
    await openPlan('BOARD B')
    type(document.querySelector<HTMLInputElement>('#boards .row-panel .reply-input'), 'half a thought')
    await settle()
    expect(pauseHint(), 'a draft really is a pause — that part is not the bug').toBe('')

    // now archive A: two-click inline confirm, no tick in between
    await archivePlan('BOARD A')

    expect(listBoards(d, { status: 'active' }).map((b) => b.title), 'the server took it').toEqual(['BOARD B'])
    expect(boardTitles('active').filter((t) => t.includes('BOARD A')),
      'the human archived it and it stayed in the live list — the write is invisible').toEqual([])
    // #299: the closed fold counts it from the archived brief; opening the fold
    // is the human's own entry point, so it draws the plan past B's draft too
    const fold = document.querySelector<HTMLDetailsElement>('#boards .archived-fold')
    expect(fold?.querySelector('summary')?.textContent).toBe('Archived plans (1)')
    fold!.open = true
    fold!.dispatchEvent(new window.Event('toggle'))
    await settle()
    expect(boardTitles('archived').join(' '), 'and it must be reachable in the fold, not gone').toContain('BOARD A')
    await openPlan('BOARD B')
    expect(document.querySelector<HTMLInputElement>('#boards .row-panel .reply-input')?.value).toBe('half a thought')
  })

  it('un-archiving brings it back', async () => {
    const d = open()
    blockedRow(d, 'BOARD A', 'ship')
    advanceClock()
    const rowId = blockedRow(d, 'BOARD B', 'deploy')
    await bootApp(d)
    await showBoards()

    await archivePlan('BOARD A')

    // open the archived fold, then keep a non-empty draft while un-archiving
    const fold = document.querySelector<HTMLDetailsElement>('#boards .archived-fold')
    expect(fold, 'no archived fold rendered').not.toBeNull()
    fold!.open = true
    fold!.dispatchEvent(new window.Event('toggle'))
    await settle()

    await openPlan('BOARD B')
    type(answerInput(rowId), 'unfinished elsewhere')
    await settle()

    await openPlan('BOARD A')
    click(buttonLabelled('Un-archive', document.querySelector('#boards .plan-page')!))
    await settle()
    if (document.querySelector('#boards .plan-back')) {
      click(document.querySelector('#boards .plan-back'))
      await settle()
    }

    expect(listBoards(d, { status: 'active' }).map((b) => b.title).sort()).toEqual(['BOARD A', 'BOARD B'])
    expect(boardTitles('active').join(' '), 'un-archived on the server, still filed away on screen').toContain('BOARD A')
    expect(boardTitles('archived').join(' ')).not.toContain('BOARD A')
  })
})

// ── the cost of nine new callers: a click can beat the first payload ─────────

describe('#38 · forceRender() before there is anything to render', () => {
  // `if (!lastData) return` is the guard #38 added to forceRender(), and it is not
  // theoretical bookkeeping: app.js calls `load()` at module top level WITHOUT
  // awaiting it, so every listener wired the line before — initSearch, initTabs,
  // initKeys, the rail — is live while the first payload is still in the air. Nine
  // human-write call sites now paint unconditionally, and the earliest of them can
  // fire in that window.
  //
  // Removing the guard passed the entire suite. What it actually costs, measured in
  // real Chrome:
  //   TypeError: Cannot read properties of null (reading 'activity')
  //     at applyBadge (app.js:361) → render (505) → forceRender (183) → Timeout
  // and it lands inside a setTimeout, so it is OUTSIDE load()'s try/catch: no
  // console.error, no 'disconnected' status line, nothing on screen. A blank page
  // with no signal is the exact failure mode load()'s catch was hardened for.
  it('⌘K and typing before any data has arrived defer, and throw nothing', async () => {
    const d = open()
    insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    const bridge = await bootApp(d, { holdFetch: true })

    // (`document.title` is NOT a usable signal here: jsdom's document outlives the
    // test and no beforeEach resets it, so it still carries the previous test's badge.
    // The rendered list is rebuilt by mountShell on every boot, so it is.)
    expect(rowTitles(), 'nothing can have rendered yet, or the payload is not actually held').toEqual([])

    // The launcher's 120ms debounce asks for its model with lastData still null (release 4).
    // THE DISCRIMINATOR IS THIS LINE, not the assertions after it: without the
    // guard, the debounce callback throws and `advanceTimersByTimeAsync` rethrows
    // it, so the test dies here with the stack quoted above. In the browser the
    // same throw is silent, which is precisely why it needs a test.
    await searchFor('ship')

    // …and skipping a frame is not an error, so nothing may be painted about it.
    expect(document.getElementById('status')?.textContent, 'a deferred frame is not a failed fetch').toBe('')

    // …and the frame is DEFERRED, not lost: the payload lands and the query applies.
    bridge.releaseFetch()
    await settle()
    expect(rowTitles(), 'the guard must skip the frame, not poison the app').toEqual(['ship it?'])
  })
})

// ── the gate: protect work, never hide arrivals ──────────────────────────────

describe('#38 · §10 protects typed work without hiding new inbox items', () => {
  it('a merely expanded card stays open while a new inbox item appears', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)

    click(row(id))
    await settle()
    document.getElementById('needsYouList')!.dispatchEvent(new window.MouseEvent('mouseenter'))

    advanceClock()
    insertItem(d, { ...AGENT, kind: 'question', title: 'brand new' })
    await pollTick()
    await pollTick()

    expect(rowTitles(), 'an open card must not hide newly arrived work').toEqual(['ship it?', 'brand new'])
    expect(row(id)?.dataset['open'], 'the existing card must survive the live refresh').toBe('1')
    expect(pauseHint(), 'nothing is being held back when the human is only reading').toBe('')
  })

  it('a non-empty draft still suspends rebuilding until the draft is cleared', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)

    click(row(id))
    await settle()
    type(answerInput(id), 'half a thought')
    await settle()

    advanceClock()
    insertItem(d, { ...AGENT, kind: 'question', title: 'brand new' })
    upsertActivity(d, { ...AGENT, session: 'release-audit', doing: 'clearing launch blockers' })
    await pollTick()

    expect(rowTitles(), 'the poll must not rebuild over a typed draft').not.toContain('brand new')
    expect(answerInput(id)?.value).toBe('half a thought')
    expect(pauseHint()).toBe("paused — updating when you're done")
    expect(badgeCount(), 'the global attention badge must stay live while the list is paused').toBe(2)
    expect(tabCount('dashboard'), 'the Needs-you count must stay live while the list is paused').toBe('2')
    expect(document.querySelector('.rail-tab[data-project="alpha"] .rail-badge')?.textContent,
      'the project rail count must stay live while the list is paused').toBe('2')
    expect(document.querySelector('#sessionsIndicator .si-k')?.textContent,
      'the global strip must stay live while the list is paused').toBe('1')

    type(answerInput(id), '')
    await settle()
    expect(rowTitles()).toContain('brand new')
    expect(pauseHint()).toBe('')
  })

  it('a cleared optional context cannot shadow a non-empty answer draft (#33)', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)

    click(row(id))
    await settle()
    type(answerInput(id), 'yes, after the audit')
    const contextInput = () => row(id)?.querySelector<HTMLInputElement>('.reply-context-input') ?? null
    type(contextInput(), 'temporary context')
    type(contextInput(), '')
    await settle()

    advanceClock()
    insertItem(d, { ...AGENT, kind: 'question', title: 'brand new' })
    await pollTick()

    expect(rowTitles(), 'the empty context must not mask the answer draft').not.toContain('brand new')
    expect(answerInput(id)?.value).toBe('yes, after the audit')
    expect(pauseHint()).toBe("paused — updating when you're done")

    type(answerInput(id), '')
    await settle()
    expect(rowTitles()).toContain('brand new')
    expect(pauseHint()).toBe('')
  })
})

// ── the cost of the extra frames, paid down ──────────────────────────────────

describe('#38 · a forced frame must not drag the caret back to an empty box', () => {
  // The focus tokens (rowFocusId / draftFocusKey) are STICKY: set on focus, cleared
  // only by a successful send, and re-applied by every rebuild. That already stole
  // focus on any unsuspended poll tick — a PRE-EXISTING bug — but #38's forced
  // frames make it reachable while the poll is suspended too, so a Send on one card
  // could yank the cursor into a board-row input the human touched minutes earlier.
  // Released on blur, and ONLY when the box is empty: a real draft still gets its
  // cursor back, which is the whole point of the token.
  it('an empty input the human has left alone does not reclaim focus on the next frame', async () => {
    const d = open()
    const rowId = blockedRow(d)
    await bootApp(d)

    click(row(rowId))
    await settle()
    const input = answerInput(rowId)!
    input.focus()
    expect(document.activeElement).toBe(input)

    // the human types nothing, gives up on this box and goes to the search field
    document.getElementById('search')!.focus()
    await settle()

    // …and then does something else entirely, which now forces a frame (#38). The
    // card stays open — that is exactly the case the §10 gate used to make
    // unreachable, and the reason this guard is part of the same change.
    click(document.querySelector('#rail .rail-tab'))
    await settle()

    expect(answerInput(rowId), 'the card must still be open, or this proves nothing').not.toBeNull()
    expect(document.activeElement, 'the rebuild must not chase the caret into an abandoned box')
      .toBe(document.getElementById('search'))
  })

  it('keeps a real draft without overriding the control that owned focus at render time', async () => {
    const d = open()
    const rowId = blockedRow(d)
    await bootApp(d)

    click(row(rowId))
    await settle()
    const input = answerInput(rowId)!
    input.focus()
    type(input, 'half a thought')
    document.getElementById('search')!.focus()
    await settle()

    // a repaint from somewhere else entirely: the human filters the rail
    click(document.querySelector('#rail .rail-tab'))
    await settle()

    expect(answerInput(rowId), 'the card must survive the rebuild').not.toBeNull()
    expect(answerInput(rowId)?.value).toBe('half a thought')
    expect(document.activeElement, 'the draft must not steal focus back from search')
      .toBe(document.getElementById('search'))

    answerInput(rowId)!.focus()
    click(document.querySelector('#rail .rail-tab'))
    await settle()
    expect(document.activeElement, 'an actively focused draft must survive the rebuild')
      .toBe(answerInput(rowId))
  })

  // The focus bookmark spans all three draft inputs: a board-row response and a
  // question's answer/context pair. These two are the item half, and each carries
  // BOTH directions: focus elsewhere must remain elsewhere, while an input that
  // owns focus at the render boundary must reclaim its replacement.
  it('a QUESTION card\'s answer box follows the pre-render focus owner', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)

    click(row(id))
    await settle()
    answerInput(id)!.focus()
    expect(document.activeElement).toBe(answerInput(id))

    // typed nothing, gave up, went to the search field
    document.getElementById('search')!.focus()
    await settle()
    click(document.querySelector('#rail .rail-tab')) // any human-forced frame (#38)
    await settle()

    expect(answerInput(id), 'the card must still be open, or this proves nothing').not.toBeNull()
    expect(document.activeElement, 'the rebuild must not chase the caret into an abandoned answer box')
      .toBe(document.getElementById('search'))

    // A real draft owns the caret only while it is the pre-render focus owner.
    const again = answerInput(id)!
    again.focus()
    type(again, 'yes, but after the freeze')
    click(document.querySelector('#rail .rail-tab'))
    await settle()

    expect(answerInput(id)?.value).toBe('yes, but after the freeze')
    expect(document.activeElement, 'an unfinished answer must get its cursor back')
      .toBe(answerInput(id))
  })

  it('applies the same pre-render focus ownership to the optional CONTEXT box', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'ship it?' })
    await bootApp(d)

    click(row(id))
    await settle()
    const ctx = () => row(id)?.querySelector<HTMLInputElement>('.reply-context-input') ?? null
    expect(ctx(), 'no context input rendered — the rest of this test proves nothing').not.toBeNull()
    ctx()!.focus()
    document.getElementById('search')!.focus()
    await settle()
    click(document.querySelector('#rail .rail-tab'))
    await settle()

    expect(document.activeElement, 'the rebuild must not chase the caret into an abandoned context box')
      .toBe(document.getElementById('search'))

    const again = ctx()!
    again.focus()
    type(again, 'the freeze ends Thursday')
    click(document.querySelector('#rail .rail-tab'))
    await settle()

    expect(ctx()?.value).toBe('the freeze ends Thursday')
    expect(document.activeElement, 'an unfinished context note must get its cursor back').toBe(ctx())
  })
})
