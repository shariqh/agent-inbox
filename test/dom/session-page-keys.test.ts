// @vitest-environment jsdom
// Release 5: Esc pressed while focus is outside the session page (K2), and Home's keys after back (S2, S8).
// Its own file, and one test: jsdom keeps every earlier boot's document listeners in one file, so only a
// file's first test can press keys that reach the document.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, setActivityPlace, upsertActivity } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks(); Reflect.deleteProperty(window, 'agentInboxDesk') })

const A = { project: 'garden', stream: 'main', agent: 'copilot' } as const
const page = () => document.getElementById('dashFocus') as HTMLElement
const more = () => page().querySelector<HTMLElement>('.sp-more')!
const selected = () => document.querySelector<HTMLElement>('#needsYouList .nrow.selected')?.dataset['cardId'] ?? null
const press = (key: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
// the hub's page shown from another Mac, where Open desk is offered, so the page's "…" has something to show
function hubDesk() {
  const listeners = new Set<(value: unknown) => void>()
  const state = { mode: 'hub', label: 'studio', state: 'online', version: '2.13.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: {
      available: vi.fn(async () => ({ open: true })),
      open: vi.fn(async () => ({ ok: true })),
      connection: vi.fn(async () => state),
      onConnection: vi.fn((callback: (value: unknown) => void) => { listeners.add(callback); return () => { listeners.delete(callback) } }),
    },
  })
}

describe('Esc from outside the session page (release 5)', () => {
  it('closes an open "…" first, then goes back; with no opener drawn, focus lands on the heading and Home’s keys still work (K2, S2, S8)', async () => {
    db = freshDb()
    upsertActivity(db, { ...A, session: 'g1', doing: 'Weeding the beds', idle: false, machine: 'hub', pane: '%3' })
    recordActivityCall(db, 'g1')
    setActivityPlace(db, 'g1', { desk: 'api', remote_session: 'session_abc123' })
    advanceClock()
    insertItem(db, { ...A, kind: 'question', title: 'Which soil for the raised beds?', session: 'g1' })
    advanceClock()
    insertItem(db, { ...A, kind: 'question', title: 'How deep to dig?', session: 'g1' })
    advanceClock()
    hubDesk()
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ;(document.activeElement as HTMLElement | null)?.blur()
    // Show on Agents by the pointer: nothing focused, so no opener to go back to
    click(document.querySelector('.nrow-show-agents'))
    await settle()
    expect(page().hidden).toBe(false)
    expect(more().hidden).toBe(false)
    click(more())
    expect(more().getAttribute('aria-expanded')).toBe('true')

    // focus outside the page (a click on its text, a window brought back): Esc reaches the document
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(document.activeElement).toBe(document.body)
    press('Escape')
    await settle()
    expect(page().hidden).toBe(false)
    expect(more().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(more())

    ;(document.activeElement as HTMLElement | null)?.blur()
    press('Escape')
    await settle()
    expect(page().hidden).toBe(true)
    expect(document.getElementById('dashboard')!.hidden).toBe(false)
    // that page's heading, never the panel: a panel holding focus would keep Home's list keys from it
    expect(document.activeElement?.id).toBe('pageTitle')
    expect(document.getElementById('dashboard')!.hasAttribute('tabindex')).toBe(false)
    const before = selected()
    press('j')
    await settle()
    expect(selected()).not.toBeNull()
    expect(selected()).not.toBe(before)
  })
})
