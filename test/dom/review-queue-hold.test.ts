// @vitest-environment jsdom
// Issue #407: an unsent response is listed in the unsent responses fold, which explains what Retry, Copy and
// Discard do. (The line that held a Review queue back for one is gone with the queue's dialog.)
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, buttonLabelled, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const KEY = 'agent-inbox-drafts-v1'
const ACTION_CHANGED = 'Not sent because this action changed.'
const QUESTION_CHANGED = 'Not sent because this question changed.'

function seed(entries: Record<string, Record<string, unknown>>): void {
  const now = Date.now()
  localStorage.setItem(KEY, JSON.stringify({
    v: 1,
    entries: Object.fromEntries(Object.entries(entries).map(([key, draft]) => [key, { savedAt: now - 1000, draft }])),
  }))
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

const fold = () => document.querySelector<HTMLDetailsElement>('#needsYouList .queue-footer .stale-drafts-fold')

describe('unsent responses (#407)', () => {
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
