// @vitest-environment jsdom
// Release 6, pull request 2: J, K and T move the ask in front, at 1000 px too. One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, frontId, queueLines, settle, setViewport, showInbox, useDomTest } from './harness.js'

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

describe('J, K and T move the ask in front at 1000 px (L9, K4)', () => {
  it('moves through the queue, stops at its ends, and T goes to the first, focus on the title each time', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?'); ask(db, 'Mend the kitchen shelf?')
    await home(db, 1000)
    expect(document.body.classList.contains('home-one-line')).toBe(true)
    const ids = queueLines().map((line) => line.dataset.cardId!)
    expect(frontId()).toBe(ids[0])
    const press = async (k: string) => { key(document.activeElement ?? document.body, k); await settle() }
    await press('j')
    expect(frontId()).toBe(ids[1]); expect(document.activeElement).toBe(title())
    expect(card()!.classList.contains('enter')).toBe(true) // a person's change fades in (L17)
    card()!.dispatchEvent(new window.Event('animationend'))
    expect(card()!.classList.contains('enter')).toBe(false)
    expect(queueLines().map((line) => line.tabIndex)).toEqual([-1, 0, -1]) // the front line is the one tab stop (L19)
    await press('j'); await press('j')
    expect(frontId()).toBe(ids[2]) // stops at the end (W44)
    await press('k')
    expect(frontId()).toBe(ids[1]); expect(document.activeElement).toBe(title())
    await press('ArrowDown')
    expect(frontId()).toBe(ids[2])
    await press('t')
    expect(frontId()).toBe(ids[0]); expect(document.activeElement).toBe(title())
    await press('k')
    expect(frontId()).toBe(ids[0]) // stops at the start
    expect(document.getElementById('lightbox')?.hidden ?? true).toBe(true) // T never opens the deck (K4)
    expect(document.body.classList.contains('ask-front')).toBe(true)
  })
})
