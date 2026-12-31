// @vitest-environment jsdom
// Issue #612: a hand-off's card has Acknowledge, not Dismiss, but the row's ✕ and
// the x key still dismiss it, as for any item (the design lets dismissItem close
// one). Only Acknowledge records the outcome "Acknowledged".
//
// ONE boot on purpose: a second bootApp() in a file leaves another keydown
// listener attached, so a key press would run in several app.js instances at
// once (docs/architecture/testing.md, DOM harness; row-dismiss.test.ts).
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, listItems } from '../../src/store.js'
import { advanceClock, bootApp, freshDb, holdPast, row, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

describe('dismissing a hand-off from its row', () => {
  it('x dismisses the hand-off in front after its 5 s hold, with no outcome (U10)', async () => {
    const d = freshDb()
    db = d
    advanceClock()
    const id = insertItem(d, { project: 'alpha', stream: 'main', agent: 'copilot', kind: 'done', title: 'Draft is ready', next_step: 'Review the draft.' })
    await bootApp(d)
    await showInbox()
    expect(row(id)!.classList.contains('selected')).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    await settle()
    // release 6: no staged row; the dismiss waits 5 s under the Undo line (U3), the ask already gone
    expect(document.querySelector('.staged')).toBeNull()
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    expect(row(id)).toBeNull()
    expect(listItems(d).find((item) => item.id === id)).toMatchObject({ status: 'open' })
    await holdPast()
    expect(listItems(d).find((item) => item.id === id)).toMatchObject({ status: 'dismissed', outcome: '' })
    expect(row(id)).toBeNull()
  })
})
