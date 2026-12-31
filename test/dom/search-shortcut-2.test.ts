// @vitest-environment jsdom
// Release 4 (L2 to L5, L7, L8, L10): Escape closes the launcher alone, and the page's keys work again. Moved from
// search-shortcut.test.ts in release 6 (W47): J reaches initKeys, so its test is its file's first and only one.
// Synthetic values: garden.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { advanceClock, bootApp, freshDb, frontId, row, rows, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.remove()
  await vi.advanceTimersByTimeAsync(300)
  db?.close()
  db = null
})

function open(): Database.Database {
  db = freshDb()
  return db
}

const A = { stream: '', agent: 'claude-code' }

function key(target: EventTarget | null, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  ;(target ?? document.body).dispatchEvent(event)
  return event
}
const here = () => document.activeElement ?? document.body
const commandK = (init: KeyboardEventInit = { metaKey: true }) => key(here(), { key: 'k', ...init })
const launcher = () => document.getElementById('launcher')
const field = () => document.getElementById('launcherInput') as HTMLInputElement | null

describe('the launcher\'s keys', () => {
  it('after Escape the launcher is gone and J moves the queue', async () => {
    const d = open()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    advanceClock()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which hose?' })
    await bootApp(d)
    const [, second] = rows()
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    // no layer is left open (the page's dialogs carry aria-modal while hidden)
    expect([...document.querySelectorAll('[aria-modal="true"]')].filter((el) => !el.closest('[hidden]'))).toEqual([])
    key(here(), { key: 'j' })
    key(here(), { key: 'j' })
    // release 6 (L9): J brings the next ask forward, focus on its title inside its line
    expect(frontId()).toBe(second!.dataset.cardId)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
    expect(row(second!.dataset.cardId!)!.contains(document.activeElement)).toBe(true)
  })
})
