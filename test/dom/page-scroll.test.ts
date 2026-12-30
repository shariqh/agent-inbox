// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, pinItem } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, row, settle, T0, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

// An idle tick paints nothing (#298), so a test of what holds a frame back
// gives the tick something to paint.
// It leaves the fake clock alone: the tests below count to the next tick from it.
function freshNote(d: Database.Database): void {
  insertItem(d, { project: 'alpha', stream: 'viewer', agent: 'copilot', kind: 'note', title: 'Fresh data for the tick' })
}

it('does not rebuild the expanded queue while page scroll momentum is active', async () => {
  db = freshDb()
  const id = insertItem(db, {
    project: 'alpha',
    stream: 'viewer',
    agent: 'copilot',
    session: 'session-page-scroll',
    kind: 'question',
    title: 'Keep the page stable while scrolling',
  })

  await bootApp(db)
  click(row(id))
  await settle()
  const before = row(id)

  // The tick has fresh data to paint, so only the scroll guard can hold it (#298).
  freshNote(db)
  const untilNextPoll = 3000 - ((Date.now() - T0) % 3000)
  await vi.advanceTimersByTimeAsync(untilNextPoll - 50)
  window.dispatchEvent(new Event('scroll'))
  await vi.advanceTimersByTimeAsync(50)
  await settle()

  expect(row(id)).toBe(before)

  await vi.advanceTimersByTimeAsync(100)
  window.dispatchEvent(new Event('scroll'))
  await vi.advanceTimersByTimeAsync(150)
  expect(row(id)).toBe(before)

  await vi.advanceTimersByTimeAsync(50)
  await settle()
  expect(row(id)).not.toBe(before)
})

it('keeps polling normally during page scrolling when no row is expanded', async () => {
  db = freshDb()
  const id = insertItem(db, {
    project: 'alpha',
    stream: 'viewer',
    agent: 'copilot',
    session: 'session-page-scroll',
    kind: 'question',
    title: 'Keep the closed queue current',
  })

  // release 6 (L9): one ask is always in front while any waits, at every width, so the only ask is set aside:
  // it is a line in the closed Later fold, and nothing is in front
  pinItem(db, id, true)
  await bootApp(db)
  expect(row(id)).not.toBeNull()
  expect(row(id)?.dataset['open']).toBeUndefined()
  expect(frontId()).toBeNull()
  const before = row(id)

  // The tick has fresh data to paint, so only the scroll guard can hold it (#298).
  freshNote(db)
  const untilNextPoll = 3000 - ((Date.now() - T0) % 3000)
  await vi.advanceTimersByTimeAsync(untilNextPoll - 50)
  window.dispatchEvent(new Event('scroll'))
  await vi.advanceTimersByTimeAsync(50)
  await settle()

  expect(row(id)).not.toBe(before)
})
