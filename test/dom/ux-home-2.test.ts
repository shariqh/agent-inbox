// @vitest-environment jsdom
// UX pass, slice 2: one Home. A deep link, a search result and G I land on Home with the ask open. Moved from
// ux-home.test.ts in release 6 (W47): G I reaches initKeys, so its test is its file's first and only one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, frontId, navigateToHash, queueLines, row, searchFor, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
beforeEach(() => {
  vi.stubGlobal('location', { hash: '', reload: vi.fn() })
})
afterEach(() => {
  db?.close()
  db = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AGENT = { project: 'atlas', stream: 'main', agent: 'copilot' } as const

function question(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  advanceClock()
  return insertItem(d, { ...AGENT, kind: 'question', title, ...extra })
}

const openIds = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-open="1"]')].map((el) => el.dataset.cardId)

describe('one Home (step 1)', () => {
  it('lands a deep link, a search result and G I on Home with the ask open (G I: the first ask in front, its title focused), from Plans too', async () => {
    db = freshDb()
    question(db, 'First ask')
    const second = question(db, 'Second ask about the harbor')
    const third = question(db, 'Third ask')
    await bootApp(db)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    navigateToHash(`#item/${second}`)
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    expect(openIds()).toEqual([second])
    expect(row(second)?.querySelector('.nrow-card')).not.toBeNull()

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await searchFor('Third ask')
    click(document.querySelector(`#searchResults [role="option"][data-search-target="${third}"]`))
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    expect(openIds()).toEqual([third])

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    ;(document.activeElement as HTMLElement | null)?.blur()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }))
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')?.getAttribute('aria-selected')).toBe('true')
    // release 6 (W74): G I brings the first queue ask forward, focus on its title
    expect(frontId()).toBe(queueLines()[0]!.dataset.cardId)
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
  })
})
