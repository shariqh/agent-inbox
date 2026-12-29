// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertActivity } from '../../src/store.js'
import {
  bootApp, buttonLabelled, click, freshDb, pollTick, row, setViewport, settle, showInbox, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

// Release 6 (L5): no width makes the ask in front a modal scope, so Tab is the page's own; the half of this test
// that moved Tab inside the phone card's scope is gone with that scope.
it('leaves passive restoration alone: a poll keeps the focused control and its scrolling owner', async () => {
  db = freshDb()
  // a live session: Show on Agents is offered only where a session card can open the ask (lanes design §6)
  upsertActivity(db, { project: 'alpha', stream: 'main', agent: 'copilot', session: 'live', doing: 'Releasing', idle: false })
  const id = insertItem(db, {
    project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question', session: 'live',
    title: 'Choose a release',
    options: [
      { label: 'Approve', detail: 'Continue with the verified build.', recommended: true },
      { label: 'Hold', detail: 'Leave the release unchanged.' },
    ],
  })
  setViewport(375)
  await bootApp(db)
  await showInbox()
  click(row(id))
  await settle()
  const card = row(id)!.querySelector<HTMLElement>('.nrow-card')!
  card.style.overflow = 'hidden'
  const footer = card.querySelector<HTMLElement>('.nrow-card-compose')!
  footer.style.overflowY = 'auto'
  const send = buttonLabelled('Send', card)!
  send.focus({ preventScroll: true })
  footer.scrollTop = 100
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  await pollTick()
  const refreshed = row(id)!.querySelector<HTMLElement>('.nrow-card')!
  expect(card.isConnected).toBe(false)
  expect(document.activeElement).toBe(buttonLabelled('Send', refreshed))
  expect(refreshed.querySelector('.nrow-card-compose')!.scrollTop).toBe(100)
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })

  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  focus.mockClear()
  await pollTick()
  expect(focus).not.toHaveBeenCalled()
})
