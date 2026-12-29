// @vitest-environment jsdom
// test/dom/press-reason-state.test.ts — a press's reason ends with the state of its ask (#669, review F1).
//
// "Not sent. Try again." and "No answer after 30 seconds. Try again." are about the ask as it was
// when the control was pressed. Once that ask is answered or handled (the "failed" write landed,
// or another window answered it), the reason is dropped: it is never drawn beside an answered
// question's Resolve and Dismiss, or beside a handled step's "Not done after all".
//
// Release 6, pull request 4: the option and "I've done my part" wait 5 s under the Undo line (U3), so
// each case starts from a held write. Once answered, the ask is in its fold and is reached through its
// fold line (L8).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, getItem, insertItem, markRowHandled, replyItem, upsertBoard } from '../../src/store.js'
import {
  bootApp, buttonLabelled, click, expectConsoleError, freshDb, holdPast, pollTick, queueLines, row, settle, showInbox, useDomTest,
} from './harness.js'
import { slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const
const PRESS_FAILED = 'Not sent. Try again.'
const PRESS_TIMED_OUT = 'No answer after 30 seconds. Try again.'

const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (id: string, label: string) =>
  card(id).querySelector<HTMLElement>(`.opt-pill[data-press-control="option:${label}"]`)
// every failure slot of the ask on the page, as shown
const slots = (id: string) => [...document.querySelectorAll<HTMLElement>(`.write-error[data-error-for="${id}"]`)]
  .map((el) => (el.hidden ? '' : el.textContent ?? ''))

function question(d: Database.Database): string {
  return insertItem(d, {
    ...AGENT, kind: 'question', title: 'Ship 1.4?',
    options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }],
  })
}

async function open(d: Database.Database, id: string) {
  const link = slowLink()
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { bridge, link }
}

// the queue's ids: an answered ask is not among them
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)
// opens an answered ask through its fold line, as a person does (L8)
async function openFromFold(id: string) {
  expect(queueIds()).not.toContain(id)
  click(row(id))
  await settle()
}

describe('a press reason is dropped once its ask moves (#669, F1)', () => {
  it('(A) a held option whose write landed but never answered: no reason beside the answered question', async () => {
    expectConsoleError(/\/reply failed/)
    db = freshDb()
    const id = question(db)
    await open(db, id)

    click(pill(id, 'Hold'))
    await settle()
    await holdPast()
    // the write reaches the server, its answer never comes back; its hold is let go 30 s after it went
    expect(replyItem(db, id, 'Hold').ok).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    await pollTick()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    await openFromFold(id)
    expect(buttonLabelled('Resolve', card(id))).not.toBeNull()
    expect(slots(id).filter(Boolean)).toEqual([])
    expect(card(id).textContent).not.toContain(PRESS_TIMED_OUT)
  })

  it('(B) a held option dropped, then the question answered from another window: no reason left', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await open(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Hold'))
    await settle()
    await holdPast()
    link.post('/reply').drop()
    await settle()
    click(row(id))
    await settle()
    expect.soft(slots(id), 'U6: today’s reason beside the ask').toContain(PRESS_FAILED)
    expect(replyItem(db, id, 'Ship it').ok).toBe(true)
    await pollTick()
    await settle()
    await pollTick()
    await settle()
    await openFromFold(id)
    expect(buttonLabelled('Resolve', card(id))).not.toBeNull()
    expect(slots(id).filter(Boolean)).toEqual([])
    expect(card(id).textContent).not.toContain(PRESS_FAILED)
  })

  it('(C) a held “I’ve done my part” whose mark landed but never answered: no reason beside “Not done after all”', async () => {
    expectConsoleError(/\/handled failed/)
    db = freshDb()
    upsertBoard(db, {
      ...AGENT, title: 'Release 1.4', rows: [{
        label: 'Install test', status: 'blocked', note: 'n', next_step: 'Do it.', action_owner: 'task', impact: 'i',
      }],
    })
    const rowId = getBoard(db, 'alpha', 'Release 1.4')!.rows[0]!.id
    await open(db, rowId)

    click(buttonLabelled('I’ve done my part', card(rowId)))
    await settle()
    await holdPast()
    expect(markRowHandled(db, rowId)).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    await pollTick()
    await settle()
    await openFromFold(rowId)
    expect(buttonLabelled('Not done after all', card(rowId))).not.toBeNull()
    expect(slots(rowId).filter(Boolean)).toEqual([])
    expect(card(rowId).textContent).not.toContain(PRESS_TIMED_OUT)
  })
})
