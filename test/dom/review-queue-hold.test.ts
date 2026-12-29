// @vitest-environment jsdom
// Issue #407: an unsent response held the Review queue back without a word,
// whatever it was for. Now the queue is held only for a response whose target
// the deck shows, the Inbox header says why, and its control takes the human
// to the response. A response for a closed, gone or since-changed target stays
// listed and the queue opens.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { advanceBoardRow, getBoard, insertItem, resolveItem, updateBoardRow, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, changedPollTick, click, freshDb, pollTick, settle, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const KEY = 'agent-inbox-drafts-v1'
const ACTION_CHANGED = 'Not sent because this action changed.'
const QUESTION_CHANGED = 'Not sent because this question changed.'
const QUESTION_CLOSED = 'Not sent because this question is closed or no longer available.'

function seed(entries: Record<string, Record<string, unknown>>): void {
  const now = Date.now()
  localStorage.setItem(KEY, JSON.stringify({
    v: 1,
    entries: Object.fromEntries(Object.entries(entries).map(([key, draft]) => [key, { savedAt: now - 1000, draft }])),
  }))
}

function plan(d: Database.Database) {
  upsertBoard(d, {
    ...AGENT,
    title: 'Launch plan',
    rows: [{
      label: 'Approve launch', status: 'blocked', note: 'Choose now.', next_step: 'Approve it.',
      action_owner: 'approval', impact: 'Ships.', options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }],
    }],
  })
  return getBoard(d, 'alpha', 'Launch plan')!
}

// The row's agent moved it on to a new ask: the old answer is for an action
// the deck no longer shows.
function moveAction(d: Database.Database): void {
  const board = getBoard(d, 'alpha', 'Launch plan')!
  expect(advanceBoardRow(d, {
    project: 'alpha', title: 'Launch plan', label: 'Approve launch',
    expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision,
    note: 'Replacement action', next_step: 'Choose the replacement.', action_owner: 'approval', impact: 'Continues.',
    options: [{ label: 'Go', recommended: true }, { label: 'Wait' }],
  }).ok).toBe(true)
}

function rowRecovery(rowId: string, revision: number, actionVersion: number, text: string) {
  return {
    [`row-recovery:${rowId}:${revision}`]: {
      type: 'row-recovery', rowId, revision, actionVersion, text, kind: 'answer',
      boardTitle: 'Launch plan', label: 'Approve launch', context: '', setAside: false, reason: ACTION_CHANGED,
    },
  }
}

function itemRecovery(itemId: string, text: string, reason: string) {
  return {
    [`item-recovery:page:${itemId}`]: {
      type: 'item-recovery', itemId, title: 'Release day?', text, context: '', kind: 'answer', intent: null, reason,
    },
  }
}

// jsdom keeps every boot's document listeners in one file, so an earlier
// page would answer `t` too: only a file's first test presses it.
const lightbox = () => document.getElementById('lightbox')!
const fold = () => document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer .stale-drafts-fold')
const holdText = () => document.querySelector('.triage-hold-text')?.textContent ?? null

function pressT(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }))
}

async function closeDeck(): Promise<void> {
  click(lightbox().querySelector('.lb-close'))
  await settle()
}

describe('Review queue and unsent responses (#407)', () => {

  it('explains Retry, Copy and Discard in the unsent responses', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'Release day?' })
    seed({
      ...itemRecovery(id, 'Friday.', QUESTION_CHANGED),
      ...rowRecovery('gone-row', 1, 1, 'For a removed row.'),
    })
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(fold()?.querySelector('.stale-drafts-help')?.textContent)
      .toBe('Retry sends a response again; Copy copies a step’s text; Discard removes an entry for good.')

    click(buttonLabelled('Discard', fold()!.querySelector<HTMLElement>(`.stale-draft-line[data-recovery-line*="${id}"]`)!))
    await settle()
    // a row response has no Retry; its row is gone, so it has no Use this text either (#636)
    expect(fold()?.querySelector('.stale-drafts-help')?.textContent)
      .toBe('Copy copies a step’s text; Discard removes an entry for good.')
  })
})
