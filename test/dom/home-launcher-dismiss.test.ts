// @vitest-environment jsdom
// Release 6 (U10, U3): the launcher's Dismiss (act-02) is held 5 s under the Undo line, as X is. ⌘K reaches initKeys,
// so this is its file's only key test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, holdPast, searchFor, settle, setViewport, showInbox, useDomTest } from './harness.js'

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

describe('the launcher’s Dismiss sends after its 5 s hold (U10, U3, RE-CHECK 1)', () => {
  it('posts one dismiss for the ask in front and stages nothing', async () => {
    db = freshDb()
    const id = ask(db, 'Pick the orchard path')
    const bridge = await home(db)
    await searchFor('Dismiss')
    click(document.querySelector('#searchResults [data-entry="action:act-02"]'))
    await settle()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toEqual([])
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${id}/dismiss`)).toHaveLength(1)
    expect(document.querySelector('.staged')).toBeNull()
  })
})
