// @vitest-environment jsdom
// Needs-you selection, moved from toggle-row.test.ts in release 6 (W47): J and E reach initKeys, so the test is its
// file's first and only one. Under L9 J moves the ask in front, and a press on a line brings that line's ask back.
import { describe, it, expect, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, listItems } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, frontId, holdPast, row, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const

describe('Needs-you row selection is idempotent and single-open', () => {
  it('brings a line\'s ask back after J moved the ask in front away, and E acts on it', async () => {
    db = freshDb()
    const first = insertItem(db, { ...AGENT, kind: 'question', title: 'first' })
    advanceClock()
    const second = insertItem(db, { ...AGENT, kind: 'question', title: 'second' })
    await bootApp(db)
    await showInbox()

    click(row(first)!.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(first)
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }))
    await settle()
    expect(frontId()).toBe(second)
    expect(row(first)?.classList.contains('selected')).toBe(false)

    click(row(first)!.querySelector('.nrow-title'))
    await settle()
    expect(frontId()).toBe(first)
    expect(row(first)?.classList.contains('selected')).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))

    document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }))
    await settle()
    await holdPast()
    expect(listItems(db).find((item) => item.id === first)?.status).toBe('resolved')
    expect(listItems(db).find((item) => item.id === second)?.status).toBe('open')
  })
})
