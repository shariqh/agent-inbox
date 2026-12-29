// @vitest-environment jsdom
// Issue #279: unsent drafts survive a reload, a window close and an app restart.
// They are kept in this profile's localStorage and nowhere else. A draft whose
// target is unchanged comes back in its editor; one whose target changed goes
// to the unsent responses with an honest reason. Nothing is ever sent for the
// human. A boot in this file is a fresh page against the same localStorage,
// which is what a reload, a closed and reopened window and an app restart are.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  advanceBoardRow, annotateBoardRow, annotateItem, answerItem, archiveBoard, closeProject, getBoard, getItem, insertItem,
  markReplySeen, pinItem, replyItem, resolveItem, updateBoardRow, upsertBoard,
} from '../../src/store.js'
import type { BootOptions, ViewerBridge } from './harness.js'
import {
  advanceClock, answerInput, badgeCount, bootApp, buttonLabelled, click, expectConsoleError, freshDb, holdPast, pollTick,
  repaint, row, rowTitles, sendButton, settle, showInbox, tabCount, type, useDomTest, reach, writeItemNote,
  findRowFor, openOnFind, frontId } from './harness.js'

useDomTest()

// A page that goes away takes its listeners with it. jsdom keeps every boot's on
// one window, and an earlier page's leaving save would then write its drafts
// into a later test's storage, so this file removes a closed page's listeners.
const PAGE_EVENTS = new Set(['pagehide', 'beforeunload', 'visibilitychange'])
const pageListeners: Array<[EventTarget, string, EventListenerOrEventListenerObject]> = []
beforeEach(() => {
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target)
    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      if (PAGE_EVENTS.has(type) && listener) pageListeners.push([target, type, listener])
      add(type, listener, options)
    })
  }
})

function closePage(): void {
  for (const [target, type, listener] of pageListeners.splice(0)) target.removeEventListener(type, listener)
}

let db: Database.Database | null = null
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(300)
  closePage()
  db?.close()
  db = null
})

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const KEY = 'agent-inbox-drafts-v1'
const DAY = 24 * 60 * 60 * 1000
const PAUSED = 'paused — updating when you\'re done'
const QUESTION_CHANGED = 'The question changed before your text was sent.'
const QUESTION_CLOSED = 'This question was closed or removed before your text was sent.'
const ACTION_CHANGED = 'The ask changed before your text was sent.'
const STEP_GONE = 'This step was closed or removed before your text was sent.'
const UNCONFIRMED = 'Note save was not confirmed'
const PROJECT_CLOSED = 'Kept because this project is closed.'
const SEND_UNCONFIRMED_QUESTION = 'Your send was not confirmed, and this question has changed since.'
const SEND_UNCONFIRMED_ACTION = 'Your send was not confirmed, and the ask has changed since.'

interface Stored { savedAt: number; draft: Record<string, unknown> }
// A stored question draft's pin for a question nobody has answered yet.
const UNANSWERED = { at: null, source: null, kind: null, text: null }

function stored(): Record<string, Stored> {
  const raw = localStorage.getItem(KEY)
  return raw ? (JSON.parse(raw) as { entries: Record<string, Stored> }).entries : {}
}

function storedTexts(): string[] {
  return Object.values(stored()).map((entry) => String(entry.draft['text']))
}

function seed(entries: Record<string, Stored>): void {
  localStorage.setItem(KEY, JSON.stringify({ v: 1, entries }))
}

// The debounced write lands within 300 ms of a change.
async function saved(): Promise<void> {
  await vi.advanceTimersByTimeAsync(300)
}

// A page that goes away: its unload handlers run, then none of it runs again.
// (vi.clearAllTimers() also rewinds the fake clock, so the time is kept.)
async function reopen(d: Database.Database, opts?: BootOptions): Promise<ViewerBridge> {
  window.dispatchEvent(new Event('pagehide'))
  closePage()
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  vi.resetModules()
  return bootApp(d, opts)
}

const recovery = () => document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer .stale-drafts-fold')
const contextInput = (id: string) => row(id)?.querySelector<HTMLTextAreaElement>('.nrow-card .reply-context-input') ?? null
const panelInput = (rowId: string) => document.querySelector<HTMLTextAreaElement>(
  `#boards [data-row-id="${rowId}"] + .row-panel-row .reply-input`,
)

// A plan row's recovery shows in the unsent responses until the row's card paints again, then inside that card. Home's token
// read (#693) answers between boot and the first poll and repaints, so these two tests, which look for the fold, read none.
const noTokenRead = () => localStorage.setItem('agent-inbox-count-tokens', 'false')

function question(d: Database.Database, title = 'Release day?'): string {
  advanceClock()
  return insertItem(d, { ...AGENT, kind: 'question', title, options: [{ label: 'Tuesday' }, { label: 'Thursday' }] })
}

function plan(d: Database.Database, title = 'Launch plan') {
  upsertBoard(d, {
    ...AGENT,
    title,
    rows: [
      { label: 'Approve launch', status: 'blocked', note: 'Choose now.', next_step: 'Approve it.', action_owner: 'approval', impact: 'Ships.' },
      { label: 'Write notes', status: 'partial', note: 'Drafting.' },
    ],
  })
  return getBoard(d, 'alpha', title)!
}

function moveAction(d: Database.Database, title = 'Launch plan'): void {
  const board = getBoard(d, 'alpha', title)!
  expect(advanceBoardRow(d, {
    project: 'alpha',
    title,
    label: 'Approve launch',
    expectedBoardVersion: board.revision,
    expectedRevision: board.rows[0]!.revision,
    note: 'Replacement action',
    next_step: 'Choose the replacement.',
    action_owner: 'approval',
    impact: 'Continues.',
  }).ok).toBe(true)
}

// The first reply POST for this question commits, but its answer never arrives.
function loseFirstReply(id: string): BootOptions {
  let lose = true
  return {
    interceptFetch: async (input, init, next) => {
      const response = await next()
      if (lose && init?.method === 'POST' && String(input).includes(`/items/${id}/reply`)) {
        lose = false
        throw new Error('lost reply response')
      }
      return response
    },
  }
}

// The agent picks the inbox answer up, then records another from chat.
function agentAnswers(d: Database.Database, id: string, text: string): void {
  const item = getItem(d, id)!
  expect(markReplySeen(d, id, item.replied_at, item.response_revision)).toBe(true)
  expect(answerItem(d, id, text).ok).toBe(true)
}

const body = (post: { init?: RequestInit } | undefined) => JSON.parse(String(post?.init?.body)) as Record<string, unknown>

async function pickOption(id: string, label: string): Promise<void> {
  await showInbox()
  if (!row(id)?.querySelector('.nrow-card')) click(row(id))
  await settle()
  click(buttonLabelled(label, row(id)!))
  await settle()
  await holdPast()
}

async function draftAnswer(id: string, text: string, context = ''): Promise<void> {
  await showInbox()
  if (!row(id)?.querySelector('.nrow-card')) click(row(id))
  await settle()
  // the person works in the card (UX slice 2: on a wide window the ask may have come to the front by itself, unfocused)
  const card = row(id)?.querySelector<HTMLElement>('.nrow-card')
  if (card && !card.contains(document.activeElement)) card.focus()
  type(answerInput(id), text)
  if (context) type(contextInput(id), context)
}

describe('a draft comes back where it was', () => {
  it('puts a question answer and its context back in its editor after a reload, sending nothing', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Ship on Tuesday.', 'Only if CI is green.')

    const bridge = await reopen(db)
    await pollTick()
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(getItem(db, id)?.reply).toBeNull()
    await showInbox()
    expect(frontId(), 'the restored draft reopens its card').toBe(id)
    expect(answerInput(id)?.value).toBe('Ship on Tuesday.')
    expect(contextInput(id)?.value).toBe('Only if CI is green.')
    expect(recovery()).toBeNull()
  })

  it('puts plan-row text back: a blocked row in its card, a row note in its Plans panel', async () => {
    db = freshDb()
    const board = plan(db)
    const [blocked, partial] = [board.rows[0]!, board.rows[1]!]
    await bootApp(db)
    await draftAnswer(blocked.id, 'Approved for Thursday.')
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector(`#boards tr.board-row[data-row-id="${partial.id}"] .row-expand`)))
    await settle()
    type(panelInput(partial.id), 'Mention the migration.')

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    await showInbox()
    expect(answerInput(blocked.id)?.value).toBe('Approved for Thursday.')
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    expect(panelInput(partial.id)?.value).toBe('Mention the migration.')
    expect(recovery()).toBeNull()
  })

  // Issue #299: only a row no active plan holds waits for the archived plans;
  // one in an active plan comes back with the first data, as always.
  it('puts an active row’s draft back with the first data though other plans are archived, reading none of them', async () => {
    db = freshDb()
    const blocked = plan(db).rows[0]!
    const old = plan(db, 'Old plan')
    expect(archiveBoard(db, old.id, old.revision)).toBe(true)
    await bootApp(db)
    await draftAnswer(blocked.id, 'Approved for Thursday.')

    const reads: string[] = []
    await reopen(db, {
      interceptFetch: async (input, _init, next) => {
        if (String(input) === '/api/boards/archived') reads.push(String(input))
        return next()
      },
    })
    expect(frontId(), 'the restored draft reopens its card').toBe(blocked.id)
    expect(reads).toEqual([])
    await pollTick()
    await showInbox()
    expect(answerInput(blocked.id)?.value).toBe('Approved for Thursday.')
    expect(reads).toEqual([])
  })

  it('reopens the Plans panel of a finished row whose note was unsent, with finished rows hidden', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Shipped plan',
      rows: [{ label: 'Ship', status: 'done', note: 'Shipped.' }, { label: 'Next', status: 'partial', note: 'Going.' }],
    })
    const rowId = getBoard(db, 'alpha', 'Shipped plan')!.rows[0]!.id
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .hidden-hint')))
    await settle()
    click(document.querySelector(`#boards tr.board-row[data-row-id="${rowId}"] .row-expand`))
    await settle()
    type(panelInput(rowId), 'A note on a finished step.')

    await reopen(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    expect(panelInput(rowId)?.value).toBe('A note on a finished step.')
  })

  it('brings back a refused or unconfirmed Note attempt for review, never resending it', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'note', title: 'Agent update' })
    const first = await bootApp(db)
    await openOnFind(id)
    first.failPostsWith(500)
    expectConsoleError(/annotate failed: HTTP 500/)
    await writeItemNote(() => findRowFor(id), 'Keep the rollback.')
    expect(recovery()?.textContent).toContain(UNCONFIRMED)

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()?.textContent).toContain(UNCONFIRMED)
    expect(recovery()?.textContent).toContain('Keep the rollback.')
    expect(buttonLabelled('Retry', recovery()!)?.disabled).toBe(false)
    expect(getItem(db, id)?.annotation).toBeNull()
  })

  it('brings back the text of an open Note editor in its editor, and drops one the server already holds', async () => {
    db = freshDb()
    const kept = insertItem(db, { ...AGENT, kind: 'note', title: 'Kept update' })
    advanceClock()
    const same = insertItem(db, { ...AGENT, kind: 'note', title: 'Same update' })
    await bootApp(db)
    for (const [id, text] of [[kept, 'Half a note.'], [same, 'Already said.']] as const) {
      await openOnFind(id)
      click(buttonLabelled('Note', findRowFor(id)!))
      await settle()
      type(findRowFor(id)!.querySelector<HTMLTextAreaElement>('.note-editor textarea'), text)
    }
    await saved()
    expect(storedTexts().sort()).toEqual(['Already said.', 'Half a note.'])
    annotateItem(db, same, 'Already said.')

    const bridge = await reopen(db)
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    // a row whose editor holds text is open on Find (UX pass, slice 4)
    expect(findRowFor(kept)?.querySelector<HTMLTextAreaElement>('.note-editor textarea')?.value).toBe('Half a note.')
    expect(findRowFor(same)?.querySelector('.note-editor')).toBeNull()
    expect(recovery()).toBeNull()
    expect(bridge.posts).toHaveLength(0)
  })

  it('leaves a Find row open with its Note button in view when Cancel or Save ends an editor restored with text', async () => {
    db = freshDb()
    const cancelled = insertItem(db, { ...AGENT, kind: 'note', title: 'Cancelled update' })
    advanceClock()
    const sent = insertItem(db, { ...AGENT, kind: 'note', title: 'Sent update' })
    await bootApp(db)
    for (const [id, text] of [[cancelled, 'Half a note.'], [sent, 'Another half.']] as const) {
      await openOnFind(id)
      click(buttonLabelled('Note', findRowFor(id)!))
      await settle()
      type(findRowFor(id)!.querySelector<HTMLTextAreaElement>('.note-editor textarea'), text)
    }
    await saved()
    await reopen(db)
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    // both rows are open only because their editor holds text: no choice of the person's opened them
    expect(findRowFor(cancelled)?.querySelector<HTMLTextAreaElement>('.note-editor textarea')?.value).toBe('Half a note.')
    click(buttonLabelled('Cancel', findRowFor(cancelled)!.querySelector('.note-editor')!))
    await settle()
    expect(findRowFor(cancelled)?.querySelector('.note-editor')).toBeNull()
    expect(findRowFor(cancelled)?.querySelector(':scope > .find-row-body'), 'the row stays open').not.toBeNull()
    expect(document.activeElement).toBe(buttonLabelled('Note', findRowFor(cancelled)!))

    click(buttonLabelled('Save', findRowFor(sent)!.querySelector('.note-editor')!))
    await settle()
    expect(getItem(db, sent)?.annotation).toBe('Another half.')
    expect(findRowFor(sent)?.querySelector(':scope > .find-row-body'), 'the row stays open after Save').not.toBeNull()
  })

  it('keeps a Note still saving at unload as unconfirmed, and drops one the server already holds', async () => {
    db = freshDb()
    const held = insertItem(db, { ...AGENT, kind: 'note', title: 'Held update' })
    advanceClock()
    const landed = insertItem(db, { ...AGENT, kind: 'note', title: 'Landed update' })
    await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method === 'POST' && String(input).includes(`/items/${held}/annotate`)) return new Promise(() => {})
        if (init?.method === 'POST' && String(input).includes(`/items/${landed}/annotate`)) {
          await next()
          return new Promise(() => {})
        }
        return next()
      },
    })
    for (const [id, text] of [[held, 'Held feedback.'], [landed, 'Landed feedback.']] as const) {
      await openOnFind(id)
      await writeItemNote(() => findRowFor(id), text)
    }
    expect(getItem(db, landed)?.annotation).toBe('Landed feedback.')

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()?.textContent).toContain(UNCONFIRMED)
    expect(recovery()?.textContent).toContain('Held feedback.')
    expect(recovery()?.textContent).not.toContain('Landed feedback.')
    await saved()
    expect(storedTexts()).toEqual(['Held feedback.'])
  })

  it('keeps the unsent responses list, and its Retry replays the exact intent from the closed window', async () => {
    db = freshDb()
    const id = question(db)
    const first = await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    first.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    click(buttonLabelled('Tuesday', row(id)!))
    await settle()
    await holdPast()
    const lost = JSON.parse(String(first.posts.at(-1)?.init?.body)) as Record<string, unknown>
    expect(recovery()?.textContent).toContain('answer: Tuesday')

    sessionStorage.clear() // a new window gets a new reply identity
    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(bridge.posts).toHaveLength(1)
    const retried = JSON.parse(String(bridge.posts[0]!.init?.body)) as Record<string, unknown>
    expect(retried).toMatchObject({
      text: 'Tuesday',
      intent_client_id: lost['intent_client_id'],
      intent_sequence: lost['intent_sequence'],
      intent_action_id: lost['intent_action_id'],
    })
    expect(getItem(db, id)?.reply).toBe('Tuesday')
    expect(recovery()).toBeNull()
    await saved()
    expect(stored()).toEqual({})
  })

  it('keeps a restored unsent response whose Retry is refused', async () => {
    db = freshDb()
    const id = question(db)
    const first = await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    first.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    click(buttonLabelled('Tuesday', row(id)!))
    await settle()
    await holdPast()
    resolveItem(db, id)

    const bridge = await reopen(db)
    await pollTick()
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(bridge.posts).toHaveLength(1)
    expect(getItem(db, id)?.reply).toBeNull()
    expect(recovery()?.textContent).toContain('answer: Tuesday')
    await saved()
    expect(storedTexts()).toEqual(['Tuesday'])
  })

  it('keeps a question draft in its editor after the human adds a Note to that question', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Still my answer.')
    window.dispatchEvent(new Event('pagehide'))
    expect(annotateItem(db, id, 'My own note on it.')).toBe(true)

    await reopen(db)
    await showInbox()
    expect(answerInput(id)?.value).toBe('Still my answer.')
    expect(recovery()).toBeNull()
  })

  it('reuses an ambiguous send\'s intent when the restored draft is sent again', async () => {
    db = freshDb()
    const id = question(db)
    const first = await bootApp(db)
    await draftAnswer(id, 'Exact reply.')
    first.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    click(sendButton(id))
    await settle()
    await holdPast()
    const lost = JSON.parse(String(first.posts.at(-1)?.init?.body)) as Record<string, unknown>
    expect(answerInput(id)?.value).toBe('Exact reply.')

    sessionStorage.clear()
    const bridge = await reopen(db)
    await showInbox()
    expect(answerInput(id)?.value).toBe('Exact reply.')
    click(sendButton(id))
    await settle()
    await holdPast()
    const sent = JSON.parse(String(bridge.posts[0]!.init?.body)) as Record<string, unknown>
    expect(sent['intent_client_id']).toBe(lost['intent_client_id'])
    expect(sent['intent_action_id']).toBe(lost['intent_action_id'])
    expect(getItem(db, id)?.reply).toBe('Exact reply.')
  })
})

describe('a draft whose target changed goes to the unsent responses', () => {
  it.each([
    ['answered in another window', (d: Database.Database, id: string) => {
      replyItem(d, id, 'Another answer', undefined, 'answer', { clientId: 'other-window', sequence: 1, actionId: 'other' })
    }, QUESTION_CHANGED, 'A newer reply was sent: “Another answer”. Retry replaces it.'],
    ['answered in chat', (d: Database.Database, id: string) => { answerItem(d, id, 'Chat answer') }, QUESTION_CHANGED,
      'A newer reply was sent: “Chat answer”. Retry replaces it.'],
    ['closed', (d: Database.Database, id: string) => { resolveItem(d, id) }, QUESTION_CLOSED, ''],
  ] as const)('a question %s', async (_label, change, reason, retryNotice) => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'My unsent answer.', 'My context.')
    window.dispatchEvent(new Event('pagehide'))
    change(db, id)

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    const fold = recovery()!
    expect(fold.textContent).toContain(reason)
    expect(fold.textContent).toContain('My unsent answer.')
    expect(fold.textContent).toContain('My context.')
    // #321: what Retry replaces, where it would replace anything
    expect(fold.querySelector('.replace-notice')?.textContent).toBe(retryNotice)
    await showInbox()
    expect(answerInput(id)?.value ?? '').not.toContain('My unsent answer.')
    await saved()
    expect(Object.keys(stored()).filter((key) => key.startsWith('reply:'))).toEqual([])
    expect(storedTexts()).toEqual(['My unsent answer.'])
  })

  it.each([
    ['its action moved', ACTION_CHANGED, (d: Database.Database) => moveAction(d)],
    ['its plan was archived', STEP_GONE, (d: Database.Database) => {
      const board = getBoard(d, 'alpha', 'Launch plan')!
      expect(archiveBoard(d, board.id, board.revision)).toBe(true)
    }],
    ['it was removed', STEP_GONE, (d: Database.Database) => {
      const board = getBoard(d, 'alpha', 'Launch plan')!
      upsertBoard(d, { ...AGENT, title: 'Launch plan', expectedVersion: board.revision, rows: [] })
    }],
  ] as const)('a plan row when %s', async (_label, reason, change) => {
    db = freshDb()
    noTokenRead()
    const board = plan(db)
    const rowId = board.rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Approve the original action.')
    window.dispatchEvent(new Event('pagehide'))
    change(db)

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    // #636: a step still on screen shows its kept text beside its card, and the unsent responses leave it out
    const fold = row(rowId)?.querySelector<HTMLElement>('.row-recovery') ?? recovery()!
    expect(fold.textContent).toContain(reason)
    expect(fold.textContent).toContain('Approve the original action.')
    await saved()
    expect(Object.keys(stored())).toEqual([`row-recovery:${rowId}:${board.rows[0]!.revision}`])
  })

  // #636: the same ask is still the draft's, whatever else moved on the row
  it.each([
    ['an issue link', { issue: { repo: 'example/repo', number: 7 } }, null],
    ['its note', { note: 'Choose now, after the hotfix.' }, 'This ask was edited while you were typing. Read it again, then send.'],
  ] as const)('puts a plan row draft back in its editor when an agent changed %s of the same ask', async (_label, edit, notice) => {
    db = freshDb()
    const board = plan(db)
    const rowId = board.rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Approve the original action.')
    window.dispatchEvent(new Event('pagehide'))
    updateBoardRow(db, {
      ...AGENT, title: 'Launch plan', label: 'Approve launch',
      expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision, ...edit,
    })

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()).toBeNull()
    await showInbox()
    expect(answerInput(rowId)?.value).toBe('Approve the original action.')
    expect(row(rowId)?.querySelector('.ask-edited')?.textContent ?? null).toBe(notice)
    click(sendButton(rowId))
    await settle()
    await holdPast()
    expect(getBoard(db, 'alpha', 'Launch plan')!.rows[0]!.annotation).toBe('Approve the original action.')
  })

  // #636 review, point 2: what the row said about its moved ask is stored with the
  // draft, because the draft's revision moves forward when it is seen
  describe('the notice a draft carries (#636 review)', () => {
    const EDITED = 'This ask was edited while you were typing. Read it again, then send.'
    const ANSWERED = 'The response on this step changed before yours was sent. Read it, then send yours.'

    it.each([
      ['edited', EDITED, (d: Database.Database, board: ReturnType<typeof plan>) => {
        updateBoardRow(d, {
          ...AGENT, title: 'Launch plan', label: 'Approve launch',
          expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision, note: 'Choose now, after the hotfix.',
        })
      }],
      ['answered', ANSWERED, (d: Database.Database, board: ReturnType<typeof plan>) => {
        expect(annotateBoardRow(d, board.rows[0]!.id, 'Another window said so', 'answer', board.rows[0]!.revision, board.revision)).toBe(true)
      }],
    ] as const)('says the ask %s again after a reload, until the send lands', async (word, sentence, change) => {
      db = freshDb()
      const board = plan(db)
      const rowId = board.rows[0]!.id
      await bootApp(db)
      await draftAnswer(rowId, 'Approve the original action.')
      change(db, board)
      // a frame sees it: the draft moves forward to the current revision, with its notice
      await pollTick()
      await repaint()
      expect(row(rowId)?.querySelector('.ask-edited')?.textContent).toBe(sentence)
      await saved()
      expect((stored()[`row:${rowId}`]?.draft as { notice?: string }).notice).toBe(word)

      const bridge = await reopen(db)
      await pollTick()
      expect(bridge.posts).toHaveLength(0)
      expect(recovery()).toBeNull()
      await showInbox()
      expect(answerInput(rowId)?.value).toBe('Approve the original action.')
      const notice = row(rowId)?.querySelector('.ask-edited')
      expect(notice?.textContent).toBe(sentence)
      expect(notice?.hasAttribute('role'), 'a standing notice is not a live region').toBe(false)

      click(sendButton(rowId))
      await settle()
      await holdPast()
      expect(getBoard(db, 'alpha', 'Launch plan')!.rows[0]!.annotation).toBe('Approve the original action.')
      expect(row(rowId)?.querySelector('.ask-edited')).toBeNull()
      await saved()
      expect(stored()).toEqual({})
    })

    it('goes with the text when the editor is emptied', async () => {
      db = freshDb()
      const board = plan(db)
      const rowId = board.rows[0]!.id
      await bootApp(db)
      await draftAnswer(rowId, 'Approve the original action.')
      updateBoardRow(db, {
        ...AGENT, title: 'Launch plan', label: 'Approve launch',
        expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision, note: 'Choose now, after the hotfix.',
      })
      await pollTick()
      await repaint()
      type(answerInput(rowId), '')
      await saved()
      expect(stored()).toEqual({})

      type(answerInput(rowId), 'Fresh words')
      await saved()
      expect((stored()[`row:${rowId}`]?.draft as { notice?: string | null }).notice).toBeNull()
      await reopen(db)
      await showInbox()
      expect(row(rowId)?.querySelector('.ask-edited')).toBeNull()
    })
  })

  // #636 review, point 4: a draft the released version stored has no hashes. Once its
  // row moved under the same action, the page never takes it for "the same ask".
  describe('a draft stored by the released version (#636 review)', () => {
    const EDITED = 'This ask was edited while you were typing. Read it again, then send.'
    const ANSWERED = 'The response on this step changed before yours was sent. Read it, then send yours.'

    async function legacyDraft(): Promise<{ board: ReturnType<typeof plan>, rowId: string }> {
      db = freshDb()
      const board = plan(db)
      const rowId = board.rows[0]!.id
      await bootApp(db)
      await draftAnswer(rowId, 'Approve the original action.')
      window.dispatchEvent(new Event('pagehide'))
      const raw = JSON.parse(localStorage.getItem(KEY)!) as { entries: Record<string, Stored> }
      for (const field of ['ask', 'response', 'blocked', 'notice']) delete raw.entries[`row:${rowId}`]!.draft[field]
      localStorage.setItem(KEY, JSON.stringify(raw))
      return { board, rowId }
    }

    it('says the ask was edited when the row moved and holds no response', async () => {
      const { board, rowId } = await legacyDraft()
      updateBoardRow(db!, {
        ...AGENT, title: 'Launch plan', label: 'Approve launch',
        expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision, issue: { repo: 'example/repo', number: 7 },
      })
      const bridge = await reopen(db!)
      await pollTick()
      expect(bridge.posts).toHaveLength(0)
      await showInbox()
      expect(answerInput(rowId)?.value).toBe('Approve the original action.')
      expect(row(rowId)?.querySelector('.ask-edited')?.textContent).toBe(EDITED)
      // nothing stored was dropped by reading it
      await saved()
      expect(stored()[`row:${rowId}`]?.draft['text']).toBe('Approve the original action.')
    })

    it('says the response changed when the row now holds one', async () => {
      const { board, rowId } = await legacyDraft()
      expect(annotateBoardRow(db!, rowId, 'Another window said so', 'answer', board.rows[0]!.revision, board.revision)).toBe(true)
      const bridge = await reopen(db!)
      await pollTick()
      expect(bridge.posts).toHaveLength(0)
      await showInbox()
      expect(answerInput(rowId)?.value).toBe('Approve the original action.')
      expect(row(rowId)?.querySelector('.ask-edited')?.textContent).toBe(ANSWERED)
    })

    // #636 second review, C: whether it was typed for a blocked step is not known
    it('says the step changed, not that it was closed, for a note on a step that was never waiting', async () => {
      db = freshDb()
      const board = plan(db)
      const notes = board.rows[1]!
      await bootApp(db)
      click(document.querySelector('.tab[data-tab="boards"]'))
      await settle()
      click(await reach(() => document.querySelector(`#boards tr.board-row[data-row-id="${notes.id}"] .row-expand`)))
      await settle()
      type(panelInput(notes.id), 'Mention the migration.')
      window.dispatchEvent(new Event('pagehide'))
      const raw = JSON.parse(localStorage.getItem(KEY)!) as { entries: Record<string, Stored> }
      for (const field of ['ask', 'response', 'blocked', 'notice']) delete raw.entries[`row:${notes.id}`]!.draft[field]
      localStorage.setItem(KEY, JSON.stringify(raw))
      updateBoardRow(db, {
        ...AGENT, title: 'Launch plan', label: 'Write notes',
        expectedBoardVersion: board.revision, expectedRevision: notes.revision, issue: { repo: 'example/repo', number: 7 },
      })

      const bridge = await reopen(db)
      await pollTick()
      expect(bridge.posts).toHaveLength(0)
      await showInbox()
      const line = recovery()!.querySelector<HTMLElement>('.stale-draft-line')!
      expect(line.textContent).toContain('This step changed before your text was sent.')
      expect(line.textContent).not.toContain('was closed')
      expect([...line.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Use this text', 'Copy', 'Discard'])
    })

    it('says nothing when the row did not move at all', async () => {
      const { rowId } = await legacyDraft()
      await reopen(db!)
      await showInbox()
      expect(answerInput(rowId)?.value).toBe('Approve the original action.')
      expect(row(rowId)?.querySelector('.ask-edited')).toBeNull()
    })
  })

  // #636 review, point 11: an in-session recovery was stored with no reason
  describe('an unsent response stored with no reason (#636 review)', () => {
    function recoveryEntry(rowId: string, revision: number, setAside: boolean): Record<string, Stored> {
      return {
        [`row-recovery:${rowId}:${revision}`]: {
          savedAt: Date.now(),
          draft: {
            type: 'row-recovery', rowId, revision, actionVersion: null, text: 'A kept note.', kind: 'answer',
            boardTitle: 'Launch plan', label: 'Approve launch', context: '', setAside, reason: '',
          },
        },
      }
    }

    it.each([
      ['set aside', true, 'Kept from before you set this aside.'],
      ['not set aside', false, 'Your text was not sent.'],
    ] as const)('reads a stored text that was %s in the fold', async (_what, setAside, sentence) => {
      db = freshDb()
      seed(recoveryEntry('gone-row', 1, setAside))
      await bootApp(db)
      await showInbox()
      expect(recovery()!.querySelector('.stale-draft-line')!.textContent).toContain(sentence)
    })

    it.each([
      ['set aside', true, 'Kept from before you set this aside.'],
      ['not set aside', false, 'Your text was not sent.'],
    ] as const)('reads a stored text that was %s beside its row', async (_what, setAside, sentence) => {
      db = freshDb()
      const board = plan(db)
      const rowId = board.rows[0]!.id
      seed(recoveryEntry(rowId, 0, setAside))
      await bootApp(db)
      await showInbox()
      click(row(rowId))
      await settle()
      expect(row(rowId)?.querySelector('.row-recovery-why')?.textContent).toBe(sentence)
    })
  })

  // #636 review, point 9: an option click a closed step could not take
  it('keeps an unapplied option click in the unsent responses across a reload, with Discard only', async () => {
    db = freshDb()
    const board = plan(db)
    upsertBoard(db, {
      ...AGENT, title: 'Options plan',
      rows: [{ label: 'Choose', status: 'blocked', note: 'Pick one.', next_step: 'Pick.', action_owner: 'decision', impact: 'Ships.', options: [{ label: 'Tuesday' }, { label: 'Thursday' }] }],
    })
    const optionsBoard = getBoard(db, 'alpha', 'Options plan')!
    const rowId = optionsBoard.rows[0]!.id
    expect(board.rows).toHaveLength(2)
    await bootApp(db)
    await showInbox()
    click(row(rowId))
    await settle()
    updateBoardRow(db, {
      ...AGENT, title: 'Options plan', label: 'Choose',
      expectedBoardVersion: optionsBoard.revision, expectedRevision: optionsBoard.rows[0]!.revision, status: 'done', outcome: 'Settled.',
    })
    click(buttonLabelled('Thursday', row(rowId)!))
    await settle()
    await holdPast()
    expect(recovery()!.querySelectorAll('.stale-draft-line')).toHaveLength(1)
    await saved()
    expect(Object.keys(stored())).toEqual([`row-recovery:${rowId}:${optionsBoard.rows[0]!.revision}:choice`])

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    await showInbox()
    const line = recovery()!.querySelector<HTMLElement>('.stale-draft-line')!
    expect(line.textContent).toContain('Your choice "Thursday" was not applied: this step was closed first.')
    expect([...line.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Discard'])
  })

  // Issue #299: the poll carries archived plans in brief, without the human's
  // notes. A restored row draft whose row no active plan holds waits for the
  // complete archived list, so one an archived plan already holds is still
  // retired, and is placed as before only when that list cannot be read.
  function sentThenArchived(d: Database.Database, rowId: string, text: string): void {
    const board = getBoard(d, 'alpha', 'Launch plan')!
    expect(annotateBoardRow(d, rowId, text, 'answer', board.rows[0]!.revision, board.revision)).toBe(true)
    const sent = getBoard(d, 'alpha', 'Launch plan')!
    expect(archiveBoard(d, sent.id, sent.revision)).toBe(true)
  }

  it('retires a restored row draft its since-archived plan already holds, once the complete list is read', async () => {
    db = freshDb()
    const rowId = plan(db).rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Approve the original action.')
    window.dispatchEvent(new Event('pagehide'))
    // while the app is closed, that very answer lands and the plan is archived
    sentThenArchived(db, rowId, 'Approve the original action.')

    const reads: number[] = []
    let hold: Promise<void> | null = null
    let release!: () => void
    hold = new Promise<void>((resolve) => { release = resolve })
    const bridge = await reopen(db, {
      interceptFetch: async (input, _init, next) => {
        if (String(input) !== '/api/boards/archived') return next()
        if (hold) await hold
        const response = await next()
        reads.push(response.status)
        return response
      },
    })
    // it waits for the complete list, unplaced and still the profile's copy
    expect(recovery()).toBeNull()
    await saved()
    expect(Object.keys(stored())).toEqual([`row:${rowId}`])

    hold = null
    release()
    await settle()
    expect(reads).toEqual([200])
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()).toBeNull()
    await saved()
    expect(stored()).toEqual({})
    // nothing waits on the complete list any more
    await pollTick()
    expect(reads).toEqual([200])
  })

  it('places a restored row draft as before when the complete archived list cannot be read', async () => {
    db = freshDb()
    const rowId = plan(db).rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Approve the original action.')
    window.dispatchEvent(new Event('pagehide'))
    sentThenArchived(db, rowId, 'Approve the original action.')

    await reopen(db, {
      interceptFetch: async (input, _init, next) => (String(input) === '/api/boards/archived'
        ? new Response('down', { status: 500 })
        : next()),
    })
    await pollTick()
    const fold = recovery()!
    expect(fold.textContent).toContain(STEP_GONE)
    expect(fold.textContent).toContain('Approve the original action.')
    expect(document.getElementById('status')?.textContent).toBe('')
  })

  it.each([
    ['a typed answer', 'Ship Tuesday.', async (id: string) => {
      await draftAnswer(id, 'Ship Tuesday.')
      click(sendButton(id))
      await holdPast()
    }],
    ['an option pick', 'Tuesday', async (id: string) => {
      await showInbox()
      click(row(id))
      await settle()
      click(buttonLabelled('Tuesday', row(id)!))
      await holdPast()
    }],
  ] as const)('says %s whose send was not confirmed is not confirmed, and Retry sends it afresh', async (_label, text, send) => {
    db = freshDb()
    const id = question(db)
    const first = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await send(id)
    await settle()
    const lost = body(first.posts.at(-1))
    expect(getItem(db, id)?.reply, 'the send committed; only its answer was lost').toBe(text)
    window.dispatchEvent(new Event('pagehide'))
    // While the app is closed the agent picks the answer up and records another in chat.
    agentAnswers(db, id, 'Chat answer')

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    const fold = recovery()!
    expect(fold.textContent).toContain(SEND_UNCONFIRMED_QUESTION)
    expect(fold.textContent).not.toContain('Not sent')
    // #321: and what its Retry does, so the one click is an informed one
    expect(fold.querySelector('.replace-notice')?.textContent)
      .toBe('A newer reply was sent: “Chat answer”. Retry replaces it.')
    click(buttonLabelled('Retry', fold))
    await settle()
    expect(body(bridge.posts[0])['intent_action_id']).not.toBe(lost['intent_action_id'])
    expect(getItem(db, id)).toMatchObject({ reply: text, reply_source: 'inbox' })
    expect(recovery()).toBeNull()
    await saved()
    expect(stored()).toEqual({})
  })

  it('says a plan-row send still in flight at unload was not confirmed once its action moved', async () => {
    db = freshDb()
    noTokenRead()
    const board = plan(db)
    const rowId = board.rows[0]!.id
    await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method === 'POST' && String(input).includes(`/rows/${rowId}/annotate`)) {
          await next()
          return new Promise(() => {})
        }
        return next()
      },
    })
    await draftAnswer(rowId, 'Approved for Thursday.')
    click(sendButton(rowId))
    await settle()
    await holdPast()
    expect(getBoard(db, 'alpha', 'Launch plan')!.rows[0]!.annotation).toBe('Approved for Thursday.')
    window.dispatchEvent(new Event('pagehide'))
    moveAction(db)

    await reopen(db)
    await pollTick()
    // #636: the step is still on screen, so its kept text shows beside its card
    const fold = row(rowId)?.querySelector<HTMLElement>('.row-recovery') ?? recovery()!
    expect(fold.textContent).toContain(SEND_UNCONFIRMED_ACTION)
    expect(fold.textContent).toContain('Approved for Thursday.')
    expect(fold.textContent).not.toContain(ACTION_CHANGED)
  })

  it('brings a draft on an ask the human set aside back to its editor (#636)', async () => {
    db = freshDb()
    const board = plan(db)
    const rowId = board.rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Half an answer')
    click(buttonLabelled('Not now · 4h', row(rowId)!))
    await settle()
    await holdPast()

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()).toBeNull()
    await showInbox()
    const later = document.querySelector<HTMLDetailsElement>('#needsYouList .later-section')!
    later.open = true
    if (!answerInput(rowId)) click(row(rowId))
    await settle()
    expect(answerInput(rowId)?.value).toBe('Half an answer')
    expect(row(rowId)!.querySelectorAll('.stale-draft')).toHaveLength(0)
  })
})

describe('the stored copy follows the draft', () => {
  it('is deleted when the send succeeds', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Ship it.')
    await saved()
    expect(Object.keys(stored())).toEqual([`reply:${id}`])
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Ship it.')
    await saved()
    expect(stored()).toEqual({})
  })

  it('is dropped at the next load when a send still in flight at unload had landed', async () => {
    db = freshDb()
    const id = question(db)
    const other = question(db, 'Still unsent')
    await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method === 'POST' && String(input).includes(`/items/${id}/reply`)) {
          await next()
          return new Promise(() => {})
        }
        return next()
      },
    })
    await draftAnswer(other, 'Not sent yet.')
    await draftAnswer(id, 'Landed answer.')
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Landed answer.')

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()).toBeNull()
    await showInbox()
    expect(answerInput(other)?.value).toBe('Not sent yet.')
    await saved()
    expect(Object.keys(stored())).toEqual([`reply:${other}`])
  })

  it('is kept, as an unsent response, when the send is refused', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Too late?')
    resolveItem(db, id)
    click(sendButton(id))
    await settle()
    await holdPast()
    await saved()
    expect(Object.keys(stored())).toEqual([expect.stringMatching(/^item-recovery:/)])
    expect(storedTexts()).toEqual(['Too late?'])

    await reopen(db)
    await pollTick()
    expect(recovery()?.textContent).toContain('Too late?')
  })

  it('is kept when a plan-row send is refused because its action moved', async () => {
    db = freshDb()
    const board = plan(db)
    const rowId = board.rows[0]!.id
    await bootApp(db)
    await draftAnswer(rowId, 'Approve it.')
    moveAction(db)
    click(sendButton(rowId))
    await settle()
    await holdPast()
    await saved()
    expect(Object.keys(stored())).toEqual([`row-recovery:${rowId}:${board.rows[0]!.revision}`])
  })

  it('is deleted when the human empties the editor or clears the unsent response', async () => {
    db = freshDb()
    const id = question(db)
    const other = question(db, 'Second question')
    await bootApp(db)
    await draftAnswer(id, 'Never mind.')
    await saved()
    expect(Object.keys(stored())).toEqual([`reply:${id}`])
    type(answerInput(id), '')
    await saved()
    expect(stored()).toEqual({})

    await draftAnswer(other, 'Too late again.')
    resolveItem(db, other)
    click(sendButton(other))
    await settle()
    await holdPast()
    await saved()
    expect(storedTexts()).toEqual(['Too late again.'])
    click(buttonLabelled('Discard', recovery()!))
    await settle()
    await saved()
    expect(stored()).toEqual({})
  })
})

describe('bounds', () => {
  it('drops a draft thirty days after it was last written', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Old thought.')
    window.dispatchEvent(new Event('pagehide'))

    advanceClock(30 * DAY)
    await reopen(db)
    await showInbox()
    expect(answerInput(id)?.value).toBe('Old thought.')

    advanceClock(1)
    window.dispatchEvent(new Event('pagehide'))
    advanceClock(DAY)
    await reopen(db)
    await showInbox()
    expect(answerInput(id)).toBeNull()
    expect(recovery()).toBeNull()
    const other = question(db, 'Fresh question')
    await pollTick()
    await draftAnswer(other, 'Fresh thought.')
    await saved()
    expect(Object.keys(stored())).toEqual([`reply:${other}`])
  })

  it('lets drafts stamped in the future by a clock set back be edited, kept and deleted', async () => {
    db = freshDb()
    const id = question(db)
    const other = question(db, 'Second question')
    await bootApp(db)
    await draftAnswer(other, 'Other, before the clock moved.')
    await draftAnswer(id, 'Before the clock moved.')
    await saved()
    vi.setSystemTime(Date.now() - 60 * 60_000)

    await reopen(db)
    await draftAnswer(id, 'After the clock moved back.')
    await saved()
    expect(storedTexts().sort()).toEqual(['After the clock moved back.', 'Other, before the clock moved.'])
    for (const entry of Object.values(stored())) expect(entry.savedAt).toBeLessThanOrEqual(Date.now())
    // The other draft was never edited here; the write above re-stamped it, and
    // this window's delete of it still lands.
    await draftAnswer(other, 'Other, before the clock moved.')
    click(sendButton(other))
    await settle()
    await holdPast()
    expect(getItem(db, other)?.reply).toBe('Other, before the clock moved.')
    await saved()
    expect(storedTexts()).toEqual(['After the clock moved back.'])

    await reopen(db)
    await showInbox()
    expect(answerInput(id)?.value).toBe('After the clock moved back.')
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('After the clock moved back.')
    await saved()
    expect(stored()).toEqual({})
  })

  it('keeps at most 100 entries, evicting the oldest', async () => {
    db = freshDb()
    const entries: Record<string, Stored> = {}
    for (let index = 0; index < 100; index += 1) {
      entries[`row-recovery:gone-${index}:1`] = {
        savedAt: Date.now() - 1000 + index,
        draft: {
          type: 'row-recovery', rowId: `gone-${index}`, revision: 1, actionVersion: 1, text: `Old ${index}`,
          kind: 'answer', boardTitle: 'Gone', label: 'Gone', context: '', setAside: false, reason: '',
        },
      }
    }
    seed(entries)
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Newest thought.')
    await saved()
    const keys = Object.keys(stored())
    expect(keys).toHaveLength(100)
    expect(keys).toContain(`reply:${id}`)
    expect(keys).not.toContain('row-recovery:gone-0:1')
    expect(keys).toContain('row-recovery:gone-1:1')
  })

  it('keeps working in memory when the browser refuses the write', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    const setItem = Storage.prototype.setItem
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === KEY) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      setItem.call(this, key, value)
    })
    await draftAnswer(id, 'Still here.')
    await saved()
    window.dispatchEvent(new Event('pagehide'))
    expect(refuse).toHaveBeenCalled()
    expect(answerInput(id)?.value).toBe('Still here.')
    expect(document.getElementById('status')?.textContent).toBe('')
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Still here.')
  })
})

// One rule decides every reuse of a saved reply intent: an unsent response's
// Retry, an editor's Send after a lost answer, and every intent a restart
// brings back. Delivered when the server holds exactly that answer; a fresh
// send once the answer moved since the intent's send; the exact replay otherwise.
describe('a saved reply intent is reused by one rule', () => {
  it('sends an unsent response afresh in the same window once the agent answered in chat', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await pickOption(id, 'Tuesday')
    const lost = body(bridge.posts.at(-1))
    agentAnswers(db, id, 'Thursday')
    await pollTick()

    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(bridge.posts.at(-1))['intent_action_id']).not.toBe(lost['intent_action_id'])
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
  })

  it('sends a draft afresh from its editor once the agent answered in chat after a lost answer', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Ship Tuesday.')
    click(sendButton(id))
    await settle()
    await holdPast()
    const lost = body(bridge.posts.at(-1))
    agentAnswers(db, id, 'Chat answer')
    await pollTick()
    expect(answerInput(id)?.value, 'the paused editor still holds the draft').toBe('Ship Tuesday.')

    // #321: the paused editor never showed the chat answer, so Send names it first
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(body(bridge.posts.at(-1))['intent_action_id']).toBe(lost['intent_action_id'])
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(body(bridge.posts.at(-1))['intent_action_id']).not.toBe(lost['intent_action_id'])
    expect(getItem(db, id)).toMatchObject({ reply: 'Ship Tuesday.', reply_source: 'inbox' })
  })

  it('keeps a failed Retry on its own fresh intent, so a restart still sends the answer', async () => {
    db = freshDb()
    const id = question(db)
    const first = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await pickOption(id, 'Tuesday')
    const lost = body(first.posts.at(-1))
    agentAnswers(db, id, 'Thursday')
    await pollTick()
    first.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(first.posts.at(-1))['intent_action_id'], 'the answer moved, so even this Retry is fresh')
      .not.toBe(lost['intent_action_id'])
    expect(recovery()?.textContent).toContain('answer: Tuesday')

    const bridge = await reopen(db)
    await pollTick()
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(bridge.posts[0])['intent_action_id']).not.toBe(lost['intent_action_id'])
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
    await saved()
    expect(stored()).toEqual({})
  })

  it.each(['an unsent response\'s Retry', 'an editor\'s Send'] as const)(
    'retires %s without sending when the server already holds exactly that answer',
    async (path) => {
      db = freshDb()
      const id = question(db)
      const bridge = await bootApp(db, loseFirstReply(id))
      expectConsoleError(/lost reply response/)
      const text = path === 'an editor\'s Send' ? 'Ship Tuesday.' : 'Tuesday'
      if (path === 'an editor\'s Send') {
        await draftAnswer(id, text)
        click(sendButton(id))
        await settle()
        await holdPast()
      } else {
        await pickOption(id, text)
      }
      expect(getItem(db, id)?.reply, 'the lost send committed').toBe(text)
      await pollTick()
      const posts = bridge.posts.length

      click(path === 'an editor\'s Send' ? sendButton(id) : buttonLabelled('Retry', recovery()!))
      await settle()
      await holdPast()
      expect(bridge.posts, 'nothing is sent again').toHaveLength(posts)
      expect(recovery()).toBeNull()
      expect(answerInput(id)).toBeNull()
      await saved()
      expect(stored()).toEqual({})
    },
  )

  it('keeps an intent\'s pin when its replay is lost while the answer moves', async () => {
    db = freshDb()
    const id = question(db)
    let replies = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        // the pick never reaches the server; its Retry lands, but that answer is lost
        if (replies === 1) throw new Error('lost reply request')
        const response = await next()
        if (replies === 2) {
          await held
          throw new Error('lost reply response')
        }
        return response
      },
    })
    expectConsoleError(/lost reply (request|response)/)
    await pickOption(id, 'Tuesday')
    click(buttonLabelled('Retry', recovery()!))
    await vi.advanceTimersByTimeAsync(0)
    expect(getItem(db, id)?.reply, 'the exact replay landed').toBe('Tuesday')
    agentAnswers(db, id, 'Thursday')
    await pollTick()
    release()
    await settle()
    expect(recovery()?.textContent).toContain('answer: Tuesday')

    await reopen(db)
    await pollTick()
    expect(recovery()?.textContent, 'the pin is still the answer the intent was claimed against')
      .toContain(SEND_UNCONFIRMED_QUESTION)
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
  })

  it('tells two answers written in the same millisecond apart by their text', async () => {
    db = freshDb()
    const id = question(db)
    expect(answerItem(db, id, 'Earlier').ok).toBe(true)
    const pinnedAt = getItem(db, id)!.replied_at!
    const bridge = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Mine.')
    click(sendButton(id))
    await settle()
    await holdPast()
    const lost = body(bridge.posts.at(-1))
    // The agent's next chat answer lands in the millisecond of the one this send was made against.
    vi.setSystemTime(new Date(pinnedAt))
    agentAnswers(db, id, 'Later')
    expect(getItem(db, id)?.replied_at).toBe(pinnedAt)
    await pollTick()

    // #321: Send names the chat answer the paused editor never showed, then sends
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(bridge.posts).toHaveLength(1)
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(body(bridge.posts.at(-1))['intent_action_id']).not.toBe(lost['intent_action_id'])
    expect(getItem(db, id)).toMatchObject({ reply: 'Mine.', reply_source: 'inbox' })
  })

  it('keeps an entry whose fresh Retry was clicked twice and then refused', async () => {
    db = freshDb()
    const id = question(db)
    let replies = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const bridge = await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        if (replies === 2) await held
        const response = await next()
        if (replies === 1) throw new Error('lost reply response')
        return response
      },
    })
    expectConsoleError(/lost reply response/)
    await pickOption(id, 'Tuesday')
    agentAnswers(db, id, 'Thursday')
    await pollTick()

    const retry = buttonLabelled('Retry', recovery()!)
    click(retry)
    click(retry)
    await vi.advanceTimersByTimeAsync(0)
    resolveItem(db, id)
    release()
    await settle()
    expect(bridge.posts, 'the second click sent nothing').toHaveLength(2)
    expect(recovery()?.textContent, 'the refused send keeps its text').toContain('answer: Tuesday')
    await saved()
    expect(storedTexts()).toEqual(['Tuesday'])
  })

  it('replays the exact intent while the answer is unchanged', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    bridge.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    await pickOption(id, 'Tuesday')
    const failed = body(bridge.posts.at(-1))
    bridge.failPostsWith(null)

    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(bridge.posts.at(-1))).toMatchObject({
      intent_client_id: failed['intent_client_id'],
      intent_action_id: failed['intent_action_id'],
    })
    expect(getItem(db, id)?.reply).toBe('Tuesday')
    expect(recovery()).toBeNull()
  })
})

// Issue #322: the rule reads the last poll, so within one poll of another writer
// it can still replay a send the server already applied. The server answers that
// replay from its record without writing, and says so with the answer that
// stands: the human's text is kept whenever that answer is not theirs.
describe('a replay the server answered from its record (#322)', () => {
  const REPLACED = 'Your send went through, but this question\'s answer has changed since.'

  function answerInWindowB(d: Database.Database, id: string): void {
    expect(replyItem(d, id, 'Later Y', undefined, 'answer', { clientId: 'window-b', sequence: 1, actionId: 'b-1' }).ok).toBe(true)
  }

  // The first reply POST fails in this window, and its request reaches the
  // server only afterwards, when the test lands it.
  function lateFirstReply(id: string): { opts: BootOptions; land: () => Promise<void> } {
    let late: (() => Promise<Response>) | null = null
    return {
      opts: {
        interceptFetch: async (input, init, next) => {
          if (late === null && init?.method === 'POST' && String(input).includes(`/items/${id}/reply`)) {
            late = next
            throw new Error('lost reply request')
          }
          return next()
        },
      },
      land: async () => { await late?.() },
    }
  }

  // Only `ok`, as a server from before #322 answers.
  function olderServer(id: string): BootOptions {
    const lose = loseFirstReply(id).interceptFetch!
    return {
      interceptFetch: async (input, init, next) => {
        const response = await lose(input, init, next)
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return response
        const { ok } = await response.json() as { ok: boolean }
        return new Response(JSON.stringify({ ok }), { headers: { 'content-type': 'application/json' } })
      },
    }
  }

  // A typed answer whose send landed though its answer was lost, sent again with
  // no poll since: the rule still sees the answer the send was made against, so
  // it replays the landed send's intent, and the server writes nothing.
  async function replayEditorSend(
    opts: (id: string) => BootOptions,
    change?: (d: Database.Database, id: string) => void,
  ): Promise<{ id: string; bridge: ViewerBridge; focused: Element | null }> {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db, opts(id))
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Ship Tuesday.')
    click(sendButton(id))
    await settle()
    await holdPast()
    const lost = body(bridge.posts.at(-1))
    expect(getItem(db, id)?.reply, 'the send landed; only its answer was lost').toBe('Ship Tuesday.')
    change?.(db, id)
    const before = getItem(db, id)
    click(sendButton(id))
    await settle()
    const focused = document.activeElement
    await holdPast()
    expect(body(bridge.posts.at(-1))['intent_action_id'], 'the exact replay').toBe(lost['intent_action_id'])
    expect(getItem(db, id), 'which wrote nothing').toEqual(before)
    return { id, bridge, focused }
  }

  it.each([
    ['a reply from another window', answerInWindowB],
    ['a chat answer', (d: Database.Database, id: string) => agentAnswers(d, id, 'Thursday, said in chat')],
  ] as const)('keeps an editor\'s text as an unsent response when its replay finds %s', async (_label, change) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const { id, focused } = await replayEditorSend(loseFirstReply, change)
    const fold = recovery()!
    expect(fold.textContent).toContain(REPLACED)
    expect(fold.textContent).toContain('answer: Ship Tuesday.')
    expect(answerInput(id)?.value ?? '').not.toBe('Ship Tuesday.')
    // the replay is a held Send's write, 5 s after the press: the text leaves the editor, and the
    // keyboard stays where the person is
    expect(document.activeElement, 'a held write\'s result takes no focus').toBe(focused)
    await saved()
    expect(storedTexts()).toEqual(['Ship Tuesday.'])

    // the reason comes back with it, and nothing is sent for the human
    const bridge = await reopen(db!)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()?.textContent).toContain(REPLACED)
  })

  it('keeps an unsent response when its Retry replays a send that landed before a newer reply', async () => {
    db = freshDb()
    const id = question(db)
    const late = lateFirstReply(id)
    const bridge = await bootApp(db, late.opts)
    expectConsoleError(/lost reply request/)
    await pickOption(id, 'Tuesday')
    const lost = body(bridge.posts.at(-1))
    expect(recovery()?.textContent).toContain('answer: Tuesday')
    await late.land()
    expect(getItem(db, id)?.reply, 'the request reached the server after all').toBe('Tuesday')
    answerInWindowB(db, id)
    const before = getItem(db, id)

    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(bridge.posts.at(-1))['intent_action_id'], 'the exact replay').toBe(lost['intent_action_id'])
    expect(getItem(db, id), 'which wrote nothing').toEqual(before)
    const fold = recovery()!
    expect(fold.textContent).toContain(REPLACED)
    expect(fold.textContent).toContain('answer: Tuesday')
    await saved()
    expect(storedTexts()).toEqual(['Tuesday'])
  })

  it('keeps the newer text of an editor typed in while the replay was in flight', async () => {
    db = freshDb()
    const id = question(db)
    let replies = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        const response = await (replies === 2 ? held.then(next) : next())
        if (replies === 1) throw new Error('lost reply response')
        return response
      },
    })
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Ship Tuesday.')
    click(sendButton(id))
    await settle()
    await holdPast()
    answerInWindowB(db, id)
    click(sendButton(id))
    await holdPast()
    await vi.advanceTimersByTimeAsync(0)
    type(answerInput(id), 'Ship Thursday instead.')
    release()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Later Y')
    const fold = recovery()!
    expect(fold.textContent, 'the newer text is the human\'s').toContain('Ship Thursday instead.')
    expect(fold.textContent).not.toContain('Ship Tuesday.')
  })

  it('spends the replayed intent: the kept response\'s Retry is a fresh send', async () => {
    const { id, bridge } = await replayEditorSend(loseFirstReply, answerInWindowB)
    const replayed = body(bridge.posts.at(-1))
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(body(bridge.posts.at(-1))['intent_action_id']).not.toBe(replayed['intent_action_id'])
    expect(getItem(db!, id)).toMatchObject({ reply: 'Ship Tuesday.', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
  })

  it.each(['an editor\'s Send', 'an unsent response\'s Retry'] as const)(
    'retires %s whose replay finds its own answer still standing',
    async (path) => {
      if (path === 'an editor\'s Send') {
        const { id } = await replayEditorSend(loseFirstReply)
        expect(getItem(db!, id)?.reply).toBe('Ship Tuesday.')
      } else {
        db = freshDb()
        const id = question(db)
        const late = lateFirstReply(id)
        const bridge = await bootApp(db, late.opts)
        expectConsoleError(/lost reply request/)
        await pickOption(id, 'Tuesday')
        const lost = body(bridge.posts.at(-1))
        await late.land()
        click(buttonLabelled('Retry', recovery()!))
        await settle()
        expect(bridge.posts, 'the Retry replayed the landed send').toHaveLength(2)
        expect(body(bridge.posts.at(-1))['intent_action_id']).toBe(lost['intent_action_id'])
        expect(getItem(db, id)?.reply).toBe('Tuesday')
      }
      expect(recovery()).toBeNull()
      await saved()
      expect(stored()).toEqual({})
    },
  )

  it('retires the text as before when an older server says only ok', async () => {
    await replayEditorSend(olderServer, answerInWindowB)
    expect(recovery()).toBeNull()
    await saved()
    expect(stored()).toEqual({})
  })
})

// Issue #321: a Send or Retry replaces the question's answer. When that answer is
// one this window has not shown (the list paused for a draft, a poll not yet
// applied, a reply that landed while the send was on its way), the control names
// it first, "A newer reply was sent: “…”. Send replaces it.", and only a further
// click sends. Nothing is sent without that click.
describe('a send over a newer reply this window has not shown (#321)', () => {
  const notice = (answer: string, action = 'Send') => `A newer reply was sent: “${answer}”. ${action} replaces it.`
  const editorNotice = (id: string) => row(id)?.querySelector<HTMLElement>('.nrow-card .write-error') ?? null
  const lineNotice = () => recovery()?.querySelector<HTMLElement>('.replace-notice') ?? null
  const replyPosts = (bridge: ViewerBridge, id: string) => bridge.posts.filter((post) => post.url.includes(`/items/${id}/reply`))

  // Window B answers, and the agent picks that answer up.
  function laterYPickedUp(d: Database.Database, id: string): void {
    expect(replyItem(d, id, 'Later Y', undefined, 'answer', { clientId: 'window-b', sequence: 1, actionId: 'b-1' }).ok).toBe(true)
    expect(markReplySeen(d, id, getItem(d, id)!.replied_at)).toBe(true)
  }

  it('names the newer reply before an editor\'s Send replaces it, and sends only on the next click', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db, loseFirstReply(id))
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Original X')
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply, 'the send landed; only its answer was lost').toBe('Original X')
    laterYPickedUp(db, id)
    await pollTick()
    expect(answerInput(id)?.value, 'the list is paused by the draft').toBe('Original X')
    expect(row(id)?.textContent).not.toContain('Later Y')
    const posts = replyPosts(bridge, id).length
    const before = getItem(db, id)
    const attention = [badgeCount(), tabCount('dashboard')]

    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id), 'the first click sends nothing').toHaveLength(posts)
    expect(editorNotice(id)?.textContent).toBe(notice('Later Y'))
    expect(editorNotice(id)?.hidden).toBe(false)
    expect(editorNotice(id)?.getAttribute('role')).toBe('status')
    expect(answerInput(id)?.value, 'the text stays in its editor').toBe('Original X')
    expect(getItem(db, id), 'Later Y and its pickup are untouched').toEqual(before)
    expect([badgeCount(), tabCount('dashboard')], 'a notice is not attention').toEqual(attention)
    await pollTick()
    await pollTick()
    expect(replyPosts(bridge, id), 'nothing is sent without a click').toHaveLength(posts)

    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id)).toHaveLength(posts + 1)
    expect(getItem(db, id)).toMatchObject({ reply: 'Original X', reply_source: 'inbox', reply_seen_at: null })
  })

  it('names a reply that landed after the last poll, from the server\'s refusal, and sends only on the next click', async () => {
    db = freshDb()
    const d = db
    const id = question(d)
    // window B's answer lands after this window's last read, as the held Send leaves: a poll inside the
    // hold would otherwise show it, and this window would no longer be one that has not shown it
    let before = getItem(d, id)
    let first = true
    const bridge = await bootApp(d, {
      interceptFetch: async (input, init, next) => {
        if (first && init?.method === 'POST' && String(input).includes(`/items/${id}/reply`)) {
          first = false
          laterYPickedUp(d, id)
          before = getItem(d, id)
        }
        return await next()
      },
    })
    await draftAnswer(id, 'Mine.')
    const attention = [badgeCount(), tabCount('dashboard')]

    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id)).toHaveLength(1)
    expect(body(replyPosts(bridge, id)[0])['expect_answer'], 'the send expected the answer its editor showed')
      .toEqual({ replied_at: null, reply_source: null, reply_kind: null, reply: null })
    expect(getItem(db, id), 'and the server refused it').toEqual(before)
    expect(editorNotice(id)?.textContent).toBe(notice('Later Y'))
    expect(answerInput(id)?.value).toBe('Mine.')
    expect([badgeCount(), tabCount('dashboard')]).toEqual(attention)

    click(sendButton(id))
    await settle()
    await holdPast()
    expect(body(replyPosts(bridge, id)[1])['expect_answer']).toMatchObject({ reply: 'Later Y', reply_source: 'inbox' })
    expect(getItem(db, id)).toMatchObject({ reply: 'Mine.', reply_source: 'inbox' })
  })

  it('keeps focus in the editor, so a second Ctrl+Enter sends', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    await draftAnswer(id, 'Mine.')
    laterYPickedUp(db, id)
    await pollTick()
    const input = answerInput(id)!
    input.focus()
    const press = () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    press()
    await settle()
    expect(replyPosts(bridge, id)).toHaveLength(0)
    expect(editorNotice(id)?.textContent).toBe(notice('Later Y'))
    expect(document.activeElement).toBe(input)
    press()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Mine.')
  })

  it('names the newer reply for an editor draft restored after a reload', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'Kept across the reload.')
    const bridge = await reopen(db)
    await showInbox()
    expect(answerInput(id)?.value).toBe('Kept across the reload.')
    laterYPickedUp(db, id)
    await pollTick()
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id)).toHaveLength(0)
    expect(editorNotice(id)?.textContent).toBe(notice('Later Y'))
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Kept across the reload.')
  })

  it('says on an unsent response what its Retry replaces, so one click sends it', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    bridge.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    await pickOption(id, 'Tuesday')
    bridge.failPostsWith(null)
    expect(lineNotice()?.hidden, 'nothing to replace yet').toBe(true)
    buttonLabelled('Retry', recovery()!)!.focus()
    laterYPickedUp(db, id)
    await pollTick()
    expect(lineNotice()?.textContent).toBe(notice('Later Y', 'Retry'))
    expect(lineNotice()?.hidden).toBe(false)
    expect(document.activeElement, 'the rebuilt line keeps a keyboard user on its Retry')
      .toBe(buttonLabelled('Retry', recovery()!))
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
  })

  it('names the reply the server reports on an unsent response, keeping focus on its Retry', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    bridge.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    await pickOption(id, 'Tuesday')
    bridge.failPostsWith(null)
    laterYPickedUp(db, id)
    const before = getItem(db, id)
    buttonLabelled('Retry', recovery()!)!.focus()

    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(getItem(db, id), 'the server refused the Retry').toEqual(before)
    expect(lineNotice()?.textContent).toBe(notice('Later Y', 'Retry'))
    expect(recovery()?.textContent).toContain('answer: Tuesday')
    expect(document.activeElement).toBe(buttonLabelled('Retry', recovery()!))

    // the refused send was answered, so a restart never calls it unconfirmed
    const reopened = await reopen(db)
    await pollTick()
    expect(recovery()?.textContent).not.toContain(SEND_UNCONFIRMED_QUESTION)
    expect(lineNotice()?.textContent).toBe(notice('Later Y', 'Retry'))
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(replyPosts(reopened, id)).toHaveLength(1)
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
    expect(recovery()).toBeNull()
  })

  it('names nothing for a question closed since: the send is refused as before', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    await draftAnswer(id, 'Mine.')
    laterYPickedUp(db, id)
    resolveItem(db, id)
    await pollTick()
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id), 'the click sends, and the server refuses it').toHaveLength(1)
    expect(document.body.textContent).not.toContain('A newer reply was sent')
    expect(recovery()?.textContent).toContain('answer: Mine.')
  })

  it('sends at once over an answer cleared since, which leaves nothing to replace', async () => {
    db = freshDb()
    const id = question(db)
    const bridge = await bootApp(db)
    await draftAnswer(id, 'Mine.')
    expect(replyItem(db, id, 'Later Y', undefined, 'answer', { clientId: 'window-b', sequence: 1, actionId: 'b-1' }).ok).toBe(true)
    expect(replyItem(db, id, '', undefined, 'answer', { clientId: 'window-b', sequence: 2, actionId: 'b-2' }).ok).toBe(true)
    await pollTick()
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id)).toHaveLength(1)
    expect(getItem(db, id)?.reply).toBe('Mine.')
  })

  // A clear moves replied_at, so an expectation of "unanswered" no longer matches
  // the question exactly; there is still nothing to replace.
  it.each(['an editor\'s Send', 'an unsent response\'s Retry'] as const)(
    'writes at once from %s over an answer cleared before the window polled',
    async (path) => {
      db = freshDb()
      const id = question(db)
      const bridge = await bootApp(db)
      if (path === 'an editor\'s Send') {
        await draftAnswer(id, 'Tuesday')
      } else {
        bridge.failPostsWith(500)
        expectConsoleError(/reply failed: HTTP 500/)
        await pickOption(id, 'Tuesday')
        bridge.failPostsWith(null)
      }
      expect(replyItem(db, id, 'Later Y', undefined, 'answer', { clientId: 'window-b', sequence: 1, actionId: 'b-1' }).ok).toBe(true)
      expect(replyItem(db, id, '', undefined, 'answer', { clientId: 'window-b', sequence: 2, actionId: 'b-2' }).ok).toBe(true)
      const posts = replyPosts(bridge, id).length

      click(path === 'an editor\'s Send' ? sendButton(id) : buttonLabelled('Retry', recovery()!))
      await settle()
      await holdPast()
      expect(replyPosts(bridge, id), 'one click, one send').toHaveLength(posts + 1)
      expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
      expect(document.body.textContent).not.toContain('replaces it')
      expect(recovery()).toBeNull()
    },
  )

  // Both clicks expect the unanswered question. Since #669 the second click is held
  // while the first is in flight, so it sends nothing: the answer goes through once.
  it('holds a double Send while the first is in flight: one write, no notice, nothing left over', async () => {
    db = freshDb()
    const id = question(db)
    let replies = 0
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve })
    const bridge = await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        const response = await next()
        // the first send lands at once, but its answer comes back after the second's
        if (replies === 1) await firstHeld
        return response
      },
    })
    await draftAnswer(id, 'Ship Tuesday.')
    click(sendButton(id))
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id), 'the second click sends nothing (#669)').toHaveLength(1)
    releaseFirst()
    await settle()

    expect(getItem(db, id), 'written once').toMatchObject({ reply: 'Ship Tuesday.', reply_source: 'inbox', response_revision: 1 })
    expect(answerInput(id), 'no draft is left in an editor').toBeNull()
    expect(recovery(), 'and no unsent response').toBeNull()
    expect(document.body.textContent).not.toContain('replaces it')
    await saved()
    expect(stored()).toEqual({})
  })

  // #669 (review P4): the double Send above no longer reaches submitItemReply's "delivered meanwhile"
  // branch (a second click is held). An unsent response's Retry is no press, so a Send can still meet
  // one in flight: the Retry of the same text lands first, and the Send, made against the unanswered
  // question, is refused as answer_changed with the answer that stands being exactly its response.
  it('retires a Send that finds a Retry of the same text delivered it: one write, no notice, nothing left over', async () => {
    db = freshDb()
    const id = question(db)
    seed({
      'item-recovery:window-a:item': {
        savedAt: Date.now() - 1000,
        draft: {
          type: 'item-recovery', itemId: id, title: 'Release day?', text: 'Ship Tuesday.', context: '', kind: 'answer',
          intent: null, reason: '',
        },
      },
    })
    let replies = 0
    let releaseRetry!: () => void
    const retryHeld = new Promise<void>((resolve) => { releaseRetry = resolve })
    const bridge = await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        const response = await next()
        // the Retry lands at once, but its answer comes back after the Send's
        if (replies === 1) await retryHeld
        return response
      },
    })
    await pollTick()
    expect(recovery()?.textContent).toContain('Ship Tuesday.')
    click(buttonLabelled('Retry', recovery()!))
    await settle()
    expect(getItem(db, id)?.reply, 'the Retry landed').toBe('Ship Tuesday.')
    await draftAnswer(id, 'Ship Tuesday.')
    click(sendButton(id))
    await settle()
    await holdPast()
    const sent = replyPosts(bridge, id)
    expect(sent).toHaveLength(2)
    expect(JSON.parse(String(sent[1]!.init?.body))).toMatchObject({ text: 'Ship Tuesday.', expect_answer: { reply: null } })
    releaseRetry()
    await settle()

    expect(getItem(db, id), 'written once').toMatchObject({ reply: 'Ship Tuesday.', reply_source: 'inbox', response_revision: 1 })
    expect(answerInput(id), 'no draft is left in an editor').toBeNull()
    expect(recovery(), 'and no unsent response').toBeNull()
    expect(document.body.textContent).not.toContain('replaces it')
    expect(document.body.textContent).not.toContain('was not applied')
    await saved()
    expect(stored()).toEqual({})
  })

  it('replays a send whose answer was lost after its notice, rather than sending it afresh', async () => {
    db = freshDb()
    const id = question(db)
    let replies = 0
    const bridge = await bootApp(db, {
      interceptFetch: async (input, init, next) => {
        if (init?.method !== 'POST' || !String(input).includes(`/items/${id}/reply`)) return next()
        replies += 1
        // window B's answer lands after this window's last read, as the first held Send leaves
        if (replies === 1) laterYPickedUp(db!, id)
        const response = await next()
        // the send made after the notice lands, but its answer is lost
        if (replies === 2) throw new Error('lost reply response')
        return response
      },
    })
    expectConsoleError(/lost reply response/)
    await draftAnswer(id, 'Mine.')
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(editorNotice(id)?.textContent, 'the server named Later Y').toBe(notice('Later Y'))
    // the person sends and switches away at once: hiding the window sends the held write now (U7), so
    // no poll comes between that send and the next one
    click(sendButton(id))
    await settle()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    Reflect.deleteProperty(document, 'visibilityState')
    expect(getItem(db, id)?.reply, 'that send landed').toBe('Mine.')
    const landed = body(replyPosts(bridge, id)[1])
    const revision = getItem(db, id)!.response_revision

    // no poll since: its intent was pinned to Later Y, the answer the window knows
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(replyPosts(bridge, id)).toHaveLength(3)
    expect(body(replyPosts(bridge, id)[2])['intent_action_id'], 'the exact replay').toBe(landed['intent_action_id'])
    expect(getItem(db, id)?.response_revision, 'nothing was written again').toBe(revision)
    expect(answerInput(id)).toBeNull()
    expect(recovery()).toBeNull()
    expect(document.body.textContent).not.toContain('replaces it')
  })

  it('names the newer reply in place when the paused list still shows an unsent response\'s old line', async () => {
    db = freshDb()
    const id = question(db)
    const other = question(db, 'Another question')
    const bridge = await bootApp(db)
    bridge.failPostsWith(500)
    expectConsoleError(/reply failed: HTTP 500/)
    await pickOption(id, 'Tuesday')
    bridge.failPostsWith(null)
    await draftAnswer(other, 'Half typed.')
    laterYPickedUp(db, id)
    await pollTick()
    expect(lineNotice()?.hidden, 'the paused line still names nothing').toBe(true)
    const retry = buttonLabelled('Retry', recovery()!)!
    retry.focus()
    const posts = replyPosts(bridge, id).length
    const before = getItem(db, id)
    const attention = [badgeCount(), tabCount('dashboard'), rowTitles()]

    click(retry)
    await settle()
    expect(replyPosts(bridge, id), 'the first click sends nothing').toHaveLength(posts)
    expect(getItem(db, id)).toEqual(before)
    expect(lineNotice()?.textContent).toBe(notice('Later Y', 'Retry'))
    expect(document.activeElement, 'focus stays on Retry').toBe(retry)
    expect([badgeCount(), tabCount('dashboard'), rowTitles()], 'a notice is not attention').toEqual(attention)
    await pollTick()
    expect(replyPosts(bridge, id), 'nothing is sent without a click').toHaveLength(posts)

    click(retry)
    await settle()
    expect(getItem(db, id)).toMatchObject({ reply: 'Tuesday', reply_source: 'inbox' })
  })
})

describe('two windows on one profile', () => {
  it('never deletes a copy another window wrote later, or an entry it never loaded', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'This window.')
    await saved()
    const mine = stored()[`reply:${id}`]!
    // Another window on the profile writes the same question later, and a Note.
    seed({
      [`reply:${id}`]: { savedAt: mine.savedAt + 1, draft: { ...mine.draft, text: 'The other window.' } },
      'note:elsewhere': {
        savedAt: mine.savedAt + 1,
        draft: { type: 'note', itemId: 'elsewhere', title: 'Elsewhere', text: 'Theirs.', error: 'Not saved.', pending: false },
      },
    })
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('This window.')
    await saved()
    expect(storedTexts().sort()).toEqual(['The other window.', 'Theirs.'])
  })

  it('writes its on-screen draft back as the page goes away when another window sent that draft', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await draftAnswer(id, 'B: ship Thursday.')
    await saved()
    const mine = stored()[`reply:${id}`]!
    // Window A saves its own answer later, so it wins; then A sends it, which
    // deletes the stored copy, and the question is answered.
    seed({ [`reply:${id}`]: { savedAt: mine.savedAt + 1, draft: { ...mine.draft, text: 'A: ship Tuesday.' } } })
    seed({})
    replyItem(db, id, 'A: ship Tuesday.', undefined, 'answer', { clientId: 'window-a', sequence: 1, actionId: 'a-send' })
    await pollTick()
    expect(answerInput(id)?.value, 'this window still shows its draft').toBe('B: ship Thursday.')
    expect(stored(), 'routine saves leave the other window\'s delete alone').toEqual({})

    window.dispatchEvent(new Event('pagehide'))
    expect(storedTexts()).toEqual(['B: ship Thursday.'])
    await reopen(db)
    await pollTick()
    expect(recovery()?.textContent).toContain(QUESTION_CHANGED)
    expect(recovery()?.textContent).toContain('B: ship Thursday.')
  })

  it('lets the later edit of the same draft win', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    seed({
      [`reply:${id}`]: {
        savedAt: Date.now() - 5000,
        draft: { type: 'reply', itemId: id, title: 'Release day?', text: 'Older, elsewhere.', context: '', answer: UNANSWERED, intent: null },
      },
    })
    await draftAnswer(id, 'Newer, here.')
    await saved()
    expect(storedTexts()).toEqual(['Newer, here.'])
  })

  it('shows one unsent response when two windows each kept the same one', async () => {
    db = freshDb()
    const id = question(db)
    resolveItem(db, id)
    const kept = {
      type: 'item-recovery', itemId: id, title: 'Release day?', text: 'Same words.', context: '', kind: 'answer',
      intent: null, reason: QUESTION_CLOSED,
    }
    seed({
      'item-recovery:window-a:item': { savedAt: Date.now() - 2000, draft: kept },
      'item-recovery:window-b:item': { savedAt: Date.now() - 1000, draft: kept },
    })
    await bootApp(db)
    await pollTick()
    expect(recovery()?.querySelectorAll('.stale-draft-line')).toHaveLength(1)
    expect(storedTexts()).toEqual(['Same words.'])
  })
})

describe('a draft in a project the human closed', () => {
  it.each(['question', 'plan row'] as const)('keeps a %s draft as an unsent response that does not pause the list', async (kind) => {
    db = freshDb()
    const BETA = { ...AGENT, project: 'beta' }
    let id: string
    if (kind === 'question') {
      advanceClock()
      id = insertItem(db, { ...BETA, kind: 'question', title: 'Beta question' })
    } else {
      upsertBoard(db, {
        ...BETA,
        title: 'Beta plan',
        rows: [{ label: 'Approve beta', status: 'blocked', note: 'Choose.', next_step: 'Approve it.', action_owner: 'approval', impact: 'Ships.' }],
      })
      id = getBoard(db, 'beta', 'Beta plan')!.rows[0]!.id
    }
    await bootApp(db)
    await draftAnswer(id, 'Beta draft.')
    window.dispatchEvent(new Event('pagehide'))
    closeProject(db, 'beta')

    const bridge = await reopen(db)
    await pollTick()
    expect(bridge.posts).toHaveLength(0)
    expect(recovery()?.textContent).toContain(PROJECT_CLOSED)
    expect(recovery()?.textContent).toContain('Beta draft.')
    const arrival = question(db, 'Arrived after the relaunch')
    await pollTick()
    expect(row(arrival), 'the queue keeps updating').not.toBeNull()
    expect(document.getElementById('pauseHint')?.textContent).toBe('')
  })
})

describe('a restored draft behaves like a typed one', () => {
  function restoredDrafts(d: Database.Database): { pinned: string; open: string } {
    const pinned = question(d, 'Pinned question')
    expect(pinItem(d, pinned, true)).toBe(true)
    const open = question(d, 'Open question')
    const draft = (itemId: string, text: string) => ({
      type: 'reply', itemId, title: 'Q', text, context: '', answer: UNANSWERED, intent: null,
    })
    seed({
      [`reply:${pinned}`]: { savedAt: Date.now() - 2000, draft: draft(pinned, 'Pinned draft.') },
      [`reply:${open}`]: { savedAt: Date.now() - 1000, draft: draft(open, 'Open draft.') },
    })
    return { pinned, open }
  }

  it('pauses the editable rebuild, keeps ambient counts live and never sits in a closed fold', async () => {
    db = freshDb()
    const { pinned, open } = restoredDrafts(db)
    const bridge = await bootApp(db)
    await showInbox()
    expect(frontId()).toBe(open)
    expect(answerInput(open)?.value).toBe('Open draft.')
    const later = document.querySelector<HTMLDetailsElement>('#needsYouList .later-section')!
    expect(later.open, 'the Later section holding a restored draft is open').toBe(true)
    expect(later.contains(row(pinned))).toBe(true)

    const badge = badgeCount()
    const arrival = question(db, 'Arrived while paused')
    await pollTick()
    expect(row(arrival), 'the editable list is paused').toBeNull()
    expect(document.getElementById('pauseHint')?.textContent).toBe(PAUSED)
    expect(badgeCount()).toBe(badge + 1)
    expect(bridge.posts).toHaveLength(0)
  })

  it.each([true, false])('moves no focus while restoring (window focused: %s)', async (focused) => {
    db = freshDb()
    const id = question(db)
    const gone = question(db, 'Closed meanwhile')
    seed({
      [`reply:${id}`]: {
        savedAt: Date.now(),
        draft: { type: 'reply', itemId: id, title: 'Q', text: 'In place.', context: '', answer: UNANSWERED, intent: null },
      },
      [`reply:${gone}`]: {
        savedAt: Date.now(),
        draft: { type: 'reply', itemId: gone, title: 'Q', text: 'To recovery.', context: '', answer: UNANSWERED, intent: null },
      },
    })
    resolveItem(db, gone)
    vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
    const bridge = await bootApp(db, { holdFetch: true })
    const search = document.getElementById('search') as HTMLInputElement
    search.focus()
    bridge.releaseFetch()
    await settle()
    await pollTick()
    expect(recovery()?.textContent).toContain('To recovery.')
    expect(document.activeElement).toBe(search)
  })
})
