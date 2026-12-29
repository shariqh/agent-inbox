// @vitest-environment jsdom
// Release 6, pull request 2: Space toggles Details, M opens More and J, K and the arrows move inside it, and Esc
// closes Priority, More and Details in turn, never the ask in front. One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, settle, setViewport, showInbox, useDomTest } from './harness.js'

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

describe('Space, M, J in More and the Esc order (K5, K7)', () => {
  it('toggles Details, moves in More, and closes Priority, More and Details in turn but never the ask', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?')
    const bridge = await home(db)
    const front = frontId()
    const details = () => document.getElementById('askDetails') as HTMLDetailsElement
    const more = () => card()!.querySelector<HTMLDetailsElement>('details.ask-more')!
    title()!.focus()
    key(title()!, ' '); await settle()
    expect(details().open).toBe(true)
    key(title()!, 'Escape'); await settle()
    expect(details().open).toBe(false); expect(frontId()).toBe(front)
    key(title()!, 'm'); await settle()
    expect(more().open).toBe(true)
    const items = [...more().querySelectorAll<HTMLElement>(':scope > .disposition-actions > button, :scope > .disposition-actions > details > summary')]
    expect(document.activeElement).toBe(items[0])
    key(items[0]!, 'j'); await settle()
    expect(document.activeElement).toBe(items[1]); expect(frontId()).toBe(front)
    key(items[1]!, 'ArrowUp'); await settle()
    expect(document.activeElement).toBe(items[0])
    key(items[0]!, 'k'); await settle()
    expect(document.activeElement).toBe(items[0]) // no wrap (W49)
    key(items[0]!, 'Escape'); await settle()
    expect(more().open).toBe(false)
    expect(document.activeElement).toBe(more().querySelector(':scope > summary'))
    click(document.getElementById('priorityMenu')); await settle()
    const radio = document.querySelector<HTMLInputElement>('#priorityPanel input[name="queueOrder"]:checked')!
    radio.focus()
    key(radio, 'Escape'); await settle()
    expect(document.getElementById('priorityPanel')!.hidden).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('priorityMenu'))
    key(document.getElementById('priorityMenu')!, 'Escape'); await settle()
    expect(frontId()).toBe(front)
    expect(document.body.classList.contains('ask-front')).toBe(true)
    // the selection stays too: the front line keeps the queue's one tab stop (L19)
    expect(document.querySelector<HTMLElement>(`#needsYouList .queue-list > .nrow[data-card-id="${front}"]`)!.tabIndex).toBe(0)
    expect(bridge.posts).toEqual([])
  })
})
