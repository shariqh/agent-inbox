// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { advanceBoardRow, getBoard, upsertBoard } from '../../src/store.js'
import {
  bootApp, buttonLabelled, click, freshDb, holdPast, settle, type, useDomTest, reach,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

describe('draft recovery visibility from Plan flow', () => {
  it('keeps the mission overlay and the keyboard when a held Send is refused, and keeps the text beside the step', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Launch',
      rows: [{
        label: 'Approve launch',
        status: 'blocked',
        note: 'Original action',
        next_step: 'Choose.',
        action_owner: 'approval',
        impact: 'Unblocks launch.',
        context: 'Original mission context',
      }],
    })
    const original = getBoard(db, 'alpha', 'Launch')!
    await bootApp(db)

    click(document.querySelector('.tab[data-tab="boards"]'))
    click(await reach(() => buttonLabelled('Plan flow', document.querySelector('#boards .board')!)))
    await settle()
    click(document.querySelector('.mission-node'))
    await settle()
    const mission = document.getElementById('missionbox')!
    const detail = mission.querySelector<HTMLElement>('.mission-detail')!
    type(detail.querySelector<HTMLInputElement>('.reply-input'), 'Preserve mission response')
    expect(advanceBoardRow(db, {
      project: 'alpha',
      title: 'Launch',
      label: 'Approve launch',
      expectedBoardVersion: original.revision,
      expectedRevision: original.rows[0]!.revision,
      note: 'Replacement action',
      next_step: 'Choose again.',
      action_owner: 'approval',
      impact: 'Still blocks launch.',
      context: 'Replacement mission context',
    }).ok).toBe(true)

    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(buttonLabelled('Send', detail))
    await settle()
    const focused = document.activeElement
    await holdPast()

    // U6: the refusal comes 5 s after the press, when the person may be elsewhere: it closes nothing,
    // switches no page and takes no focus
    expect(mission.hidden).toBe(false)
    expect(document.getElementById('needsYou')?.hidden).toBe(true)
    expect(document.activeElement).toBe(focused)

    // #636: the row asks again, so the text is kept beside it in the Inbox
    click(mission.querySelector('.mission-close'))
    await settle()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    const kept = document.querySelector<HTMLElement>('#needsYouList .row-recovery')!
    expect(kept?.textContent).toContain('Preserve mission response')
    expect(kept?.textContent).toContain('The ask changed before your text was sent.')
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
    click(buttonLabelled('Discard', kept))
    await settle()
    expect(document.querySelector('#needsYouList .row-recovery')).toBeNull()
  })
})
