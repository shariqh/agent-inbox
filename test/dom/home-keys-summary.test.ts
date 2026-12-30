// @vitest-environment jsdom
// Release 6, pull request 4: Esc closes More and leaves focus on its summary. A closed summary keeps only its own keys,
// Enter and Space, so Home's keys (J, K, T, N and the numbers) work there at once; while More is open its summary keeps
// every key but Esc. One key-pressing test (W47): each test's app keeps its key listener on the file's document.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
function ask(d: Database.Database, title: string): string {
  return insertItem(d, { ...AGENT, kind: 'question', title, options: [{ label: 'Yes', recommended: true }, { label: 'No' }] })
}
const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const title = () => document.getElementById('askTitle')
const more = () => card()!.querySelector<HTMLDetailsElement>('details.ask-more')!
const summary = () => more().querySelector<HTMLElement>(':scope > summary')!
const key = (target: Element, k: string) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

describe('More\'s summary after Esc (K5, K7)', () => {
  it('leaves Home its keys on the closed summary, and the open menu its own', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?'); ask(db, 'Mend the gate?')
    setViewport('wide')
    const bridge = await bootApp(db)
    await showInbox()
    const first = frontId()
    title()!.focus()
    key(title()!, 'm'); await settle()
    const items = [...more().querySelectorAll<HTMLElement>(':scope > .disposition-actions > button')]
    key(items[0]!, 'Escape'); await settle()
    expect(more().open).toBe(false)
    expect(document.activeElement).toBe(summary())
    // J and K move through the queue, and T brings its first ask forward
    key(summary(), 'j'); await settle()
    const second = frontId()
    expect(second).not.toBe(first)
    summary().focus()
    key(summary(), 'k'); await settle()
    expect(frontId()).toBe(first)
    key(title()!, 'j'); await settle()
    expect(frontId()).toBe(second)
    summary().focus()
    key(summary(), 't'); await settle()
    expect(frontId()).toBe(first)
    // N opens the note's editor on the question in front, and its Cancel closes it
    summary().focus()
    key(summary(), 'n'); await settle()
    expect(card()!.querySelector('.note-editor textarea')).not.toBeNull()
    click(card()!.querySelector('.note-editor .note-editor-actions > button:last-child')); await settle()
    expect(card()!.querySelector('.note-editor textarea')).toBeNull()
    // a number answers by that answer, under the Undo line
    const answered = title()!.textContent
    summary().focus()
    key(summary(), '1'); await settle()
    expect(document.getElementById('undoLine')!.hidden).toBe(false)
    expect(document.querySelector('#undoLine .undo-words')!.textContent).toBe(`Answered “Yes” · ${answered}`)
    expect(frontId()).not.toBe(first)
    // Enter and Space stay the summary's own: the page takes neither
    expect(key(summary(), 'Enter').defaultPrevented).toBe(false)
    expect(key(summary(), ' ').defaultPrevented).toBe(false)
    // while More is open its summary keeps every key but Esc, as before: T and N do nothing
    const front = frontId()
    click(summary()); await settle()
    expect(more().open).toBe(true)
    summary().focus()
    key(summary(), 't'); await settle()
    key(summary(), 'n'); await settle()
    expect(frontId()).toBe(front)
    expect(more().open).toBe(true)
    expect(card()!.querySelector('.note-editor textarea')).toBeNull()
    // a closed menu inside the open More (I'll take a while) keeps every key but Esc, as before: X and N do nothing
    const inner = more().querySelector<HTMLElement>('details:not(.ask-more) > summary')
    expect(inner).not.toBeNull()
    const words = document.querySelector('#undoLine .undo-words')!.textContent
    inner!.focus()
    key(inner!, 'x'); await settle()
    key(inner!, 'n'); await settle()
    expect(frontId()).toBe(front)
    expect(more().open).toBe(true)
    expect(card()!.querySelector('.note-editor textarea')).toBeNull()
    expect(document.querySelector('#undoLine .undo-words')!.textContent).toBe(words)
    // the answer still waits: nothing was sent
    expect(bridge.posts).toEqual([])
  })
})
