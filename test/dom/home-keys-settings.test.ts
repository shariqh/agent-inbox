// @vitest-environment jsdom
// Release 6, pull request 2: Settings covers Home without changing the tab, so Home's keys sleep there (W77). One
// key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, settle, setViewport, showInbox, useDomTest } from './harness.js'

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
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('Home’s keys while Settings covers Home', () => {
  it('sends nothing on S and leaves Space to the page', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const bridge = await home(db)
    click(document.getElementById('gear')); await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    key(document.body, 's'); await settle()
    const space = key(document.body, ' ')
    await settle()
    expect(bridge.posts).toEqual([])
    expect(space.defaultPrevented).toBe(false)
  })
})
