// @vitest-environment jsdom
// Release 6, pull request 2: one ask is always in front. E resolves it and the next comes forward, with focus on
// its title. Its own file, one key-pressing test (W47): jsdom keeps every earlier boot's document listeners in one
// file, and an earlier page's handler would claim the key first.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, frontId, holdPast, pollTick, queueLines, settle, setViewport, showInbox, useDomTest } from './harness.js'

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
const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const title = () => document.getElementById('askTitle')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('E on the ask in front (L9, K1)', () => {
  it('resolves it after its 5 s hold, brings the next ask forward at once and puts focus on its title', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?')
    const bridge = await home(db)
    const [first, second] = queueLines().map((line) => line.dataset.cardId!)
    expect(frontId()).toBe(first)
    expect(document.body.classList.contains('ask-front')).toBe(true)
    title()!.focus()
    key(title()!, 'e')
    await settle()
    // release 6 (U3): the resolve waits 5 s under the Undo line; the next ask is already in front
    expect(bridge.posts.filter((p) => p.url === `/api/items/${first}/resolve`)).toEqual([])
    expect(frontId()).toBe(second)
    expect(document.activeElement).toBe(title())
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${first}/resolve`)).toHaveLength(1)
    await pollTick(); await settle()
    expect(frontId()).toBe(second)
    expect(document.activeElement).toBe(title())
    expect(title()!.closest('.nrow')!.getAttribute('data-card-id')).toBe(second)
    expect(card()!.classList.contains('enter')).toBe(false) // an automatic change has no fade (L17)
    expect(document.body.classList.contains('ask-front')).toBe(true)
  })
})
