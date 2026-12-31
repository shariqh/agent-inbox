// @vitest-environment jsdom
// Release 6 (U10, U3): X dismisses the ask in front after its 5 s hold under the Undo line; there is no staged
// dismiss and no star. A key test that reaches initKeys is its file's only one (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, holdPast, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
function ask(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  return insertItem(d, { ...AGENT, kind: 'question', title, ...extra })
}
async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('no star and no staged dismiss (U10)', () => {
  it('sends X on the ask in front after its 5 s hold', async () => {
    db = freshDb()
    const id = ask(db, 'Pick the orchard path')
    const bridge = await home(db)
    key(document.body, 'x')
    await settle()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toEqual([])
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toHaveLength(1)
    expect(document.querySelector('.staged')).toBeNull()
  })
})
