// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getItem, insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, holdPast, row, setViewport, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

function press(key: string) {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true,
  }))
}

// Release 6 (L5, L9): at a phone's width the ask in front is no modal scope any more; E and X act on it, as on a wide
// window, and never on another line. The half that focused a background line inside the old phone sheet's scope is
// gone with that scope.
it('keeps E/X at a phone width on the ask in front without reaching other lines', async () => {
  db = freshDb()
  const scope = { project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question' as const }
  const resolveId = insertItem(db, { ...scope, title: 'Resolve this item' })
  const dismissId = insertItem(db, { ...scope, title: 'Dismiss this item' })
  const backgroundId = insertItem(db, { ...scope, title: 'Leave this background item alone' })
  setViewport(460)
  await bootApp(db)
  await showInbox()

  // One boot: retained document listeners from earlier boots consume legacy keys.
  for (const [key, id, status] of [
    ['e', resolveId, 'resolved'], ['x', dismissId, 'dismissed'],
  ] as const) {
    click(row(id)!.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(id)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
    press(key)
    await settle()
    // release 6 (U3): E and X each wait 5 s under the Undo line, then send
    expect(getItem(db, id)?.status).toBe('open')
    await holdPast()
    expect(getItem(db, id)?.status).toBe(status)
    expect(getItem(db, backgroundId)?.status).toBe('open')
  }
})
