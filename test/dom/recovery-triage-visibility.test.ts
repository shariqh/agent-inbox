// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, insertItem, snoozeBoardRow, updateBoardRow, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, freshDb, holdPast, repaint, row,
  sendButton, settle, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

// release 6 (L11): the queue's order is the Priority menu's Order radios
function sortBy(value: 'newest' | 'oldest'): void {
  const radio = document.querySelector<HTMLInputElement>(`#priorityPanel input[name="queueOrder"][value="${value}"]`)!
  radio.checked = true
  radio.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('draft recovery visibility from Review queue', () => {

  it('sends again by itself after an unrelated board-version race (#636)', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Removed earlier',
      rows: [{ label: 'Old removed action', status: 'blocked', note: 'This will disappear.' }],
    })
    upsertBoard(db, {
      ...AGENT,
      title: 'Shared launch',
      rows: [
        { label: 'Approve launch', status: 'blocked', note: 'Choose now.' },
        { label: 'Agent progress', status: 'tracked', note: 'Original progress.' },
      ],
    })
    const original = getBoard(db, 'alpha', 'Shared launch')!
    const target = original.rows[0]!
    const unrelated = original.rows[1]!
    const questionIds: string[] = []
    for (let i = 0; i < 11; i++) {
      advanceClock()
      questionIds.push(insertItem(db, {
        ...AGENT,
        kind: 'question',
        title: `Newer question ${i}`,
        detail: 'Push the target beyond the first page.',
      }))
    }
    insertItem(db, {
      project: 'beta',
      stream: 'main',
      agent: 'claude',
      kind: 'question',
      title: 'Beta lens',
    })
    await bootApp(db)

    const removed = getBoard(db, 'alpha', 'Removed earlier')!
    sortBy('oldest')
    await settle()
    click(row(removed.rows[0]!.id))
    await settle()
    type(answerInput(removed.rows[0]!.id), 'Unrelated removed recovery')
    upsertBoard(db, {
      ...AGENT,
      title: 'Removed earlier',
      expectedVersion: removed.revision,
      rows: [],
    })
    click(sendButton(removed.rows[0]!.id))
    await settle()
    await holdPast()
    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('Unrelated removed recovery')

    click(row(questionIds[0]!))
    await settle()
    sortBy('newest')
    await settle()
    // release 6: every ask is a line, so no pager stands between
    expect(row(target.id)).not.toBeNull()
    click(row(target.id))
    await settle()
    type(answerInput(target.id), 'Retry this exact action')
    updateBoardRow(db, {
      ...AGENT,
      title: 'Shared launch',
      label: unrelated.label,
      expectedBoardVersion: original.revision,
      expectedRevision: unrelated.revision,
      note: 'New progress only.',
    })
    expect(getBoard(db, 'alpha', 'Shared launch')!.revision).toBe(original.revision + 1)
    const staleSend = sendButton(target.id)!
    click(row(target.id))
    await repaint()
    staleSend.click()
    await settle()
    await holdPast()

    // the ask did not change, so the page sent it at the current revision
    expect(getBoard(db, 'alpha', 'Shared launch')!.rows[0]!.annotation).toBe('Retry this exact action')
    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('Unrelated removed recovery')
    expect(document.querySelector('.stale-drafts-fold')?.textContent).not.toContain('Retry this exact action')
  })

  it('sends from a deferred row whose fold closed, after an unrelated board-version race (#636)', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Deferred launch',
      rows: [
        { label: 'Approve later', status: 'blocked', note: 'Choose after the pause.' },
        { label: 'Agent progress', status: 'tracked', note: 'Original progress.' },
      ],
    })
    const initial = getBoard(db, 'alpha', 'Deferred launch')!
    const until = new Date(Date.now() + 86_400_000).toISOString()
    expect(snoozeBoardRow(
      db,
      initial.rows[0]!.id,
      until,
      initial.rows[0]!.revision,
      initial.revision,
    )).toBe(true)
    const snoozed = getBoard(db, 'alpha', 'Deferred launch')!
    const target = snoozed.rows[0]!
    const unrelated = snoozed.rows[1]!
    await bootApp(db)

    let fold = document.querySelector<HTMLDetailsElement>('.later-section')!
    fold.open = true
    fold.dispatchEvent(new Event('toggle'))
    click(row(target.id))
    await settle()
    type(answerInput(target.id), 'Retry from the deferred row')
    const staleSend = sendButton(target.id)!
    updateBoardRow(db, {
      ...AGENT,
      title: 'Deferred launch',
      label: unrelated.label,
      expectedBoardVersion: snoozed.revision,
      expectedRevision: unrelated.revision,
      note: 'New progress only.',
    })
    fold = document.querySelector<HTMLDetailsElement>('.later-section')!
    fold.open = false
    fold.dispatchEvent(new Event('toggle'))
    staleSend.click()
    await settle()
    await holdPast()

    expect(getBoard(db, 'alpha', 'Deferred launch')!.rows[0]!.annotation).toBe('Retry from the deferred row')
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
  })
})
