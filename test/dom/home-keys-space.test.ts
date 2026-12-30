// @vitest-environment jsdom
// Release 6, pull request 2: Space on a tile of the ask in front opens Details and answers nothing (K3). One
// key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, settle, setViewport, showInbox, useDomTest } from './harness.js'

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
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('Space on a tile (K3)', () => {
  it('opens Details and answers nothing, on keydown and keyup', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path')
    const bridge = await home(db)
    const tile = card()!.querySelector<HTMLElement>('.opt-pill')!
    tile.focus()
    const down = key(tile, ' ')
    const up = new window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true })
    tile.dispatchEvent(up)
    await settle()
    expect(down.defaultPrevented).toBe(true)
    expect(up.defaultPrevented).toBe(true)
    expect((document.getElementById('askDetails') as HTMLDetailsElement).open).toBe(true)
    expect(bridge.posts).toEqual([])
    expect(key(tile, 'Enter').defaultPrevented).toBe(false) // Enter on a tile stays native: it answers (K1)
  })
})
