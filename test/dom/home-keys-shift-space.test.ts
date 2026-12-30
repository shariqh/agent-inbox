// @vitest-environment jsdom
// Release 6, pull request 2: Shift+Space is the page's scroll up, so on Home it opens no Details and stays the
// page's. One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, frontId, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
function ask(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  return insertItem(d, { ...AGENT, kind: 'question', title, options: [{ label: 'Yes', recommended: true }, { label: 'No' }], ...extra })
}
async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}
const title = () => document.getElementById('askTitle')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('Shift+Space on Home', () => {
  it('opens no Details and is not prevented', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path', { detail: 'The old path floods in spring.' })
    const bridge = await home(db)
    expect(frontId()).not.toBeNull()
    title()!.focus()
    const up = key(title()!, ' ', { shiftKey: true })
    await settle()
    expect(up.defaultPrevented).toBe(false)
    expect((document.getElementById('askDetails') as HTMLDetailsElement).open).toBe(false)
    expect(bridge.posts).toEqual([])
  })
})
