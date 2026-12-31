// @vitest-environment jsdom
// Plans has its own focused answer target and back action, separate from Home.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, upsertBoard } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, holdPast, row, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  vi.restoreAllMocks()
})

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

describe('keys on Plans (CFK-9)', () => {
  it('leaves the arrows, J and K to the page and Escape to Plans, while Home keeps them', async () => {
    db = freshDb()
    advanceClock()
    upsertBoard(db, { ...AGENT, title: 'Waiting', rows: [
      { label: 'Pick one', status: 'blocked', note: 'Choose now.', options: [{ label: 'One' }, { label: 'Two' }] },
      { label: 'Pick another', status: 'blocked', options: [{ label: 'Three' }, { label: 'Four' }] },
    ] })
    upsertBoard(db, { ...AGENT, title: 'Another plan', rows: [{ label: 'Build', status: 'partial' }] })
    const a = getBoard(db, 'alpha', 'Waiting')!
    const bridge = await bootApp(db)
    await showInbox()
    const press = (key: string, target: Element = document.body, init: KeyboardEventInit = {}): KeyboardEvent => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(e)
      return e
    }
    // on Home the keys still act
    expect(press('ArrowDown').defaultPrevented).toBe(true)
    click(row(a.rows[0]!.id))
    await settle()
    expect(row(a.rows[0]!.id)!.querySelector('.nrow-card')).not.toBeNull()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    for (const key of ['ArrowDown', 'ArrowUp', 'j', 'k']) expect(press(key).defaultPrevented, key).toBe(false)
    expect(press('Escape').defaultPrevented).toBe(false)
    expect(press('1').defaultPrevented).toBe(false)
    click(document.querySelector(`#boards [data-card-id="${a.id}"] .plan-line`))
    await settle()
    const page = document.querySelector<HTMLElement>('#boards .plan-page')!
    expect(page.querySelector('h2')?.textContent).toBe('Waiting')
    expect(document.querySelectorAll('#boards .plan-line')).toHaveLength(0)
    const input = page.querySelector('textarea')!
    expect(press('1', input).defaultPrevented).toBe(false)
    expect(press('1', page.querySelector('h2')!, { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(press('1', page.querySelector('h2')!, { repeat: true }).defaultPrevented).toBe(false)
    expect(press('2', page.querySelector('h2')!).defaultPrevented).toBe(true)
    const state = () => document.querySelector(`#boards tr.board-row[data-row-id="${a.rows[0]!.id}"] .row-end`)?.textContent
    expect(state()).toBe('Answer held')
    expect(bridge.posts.filter((post) => post.url.endsWith('/annotate'))).toHaveLength(0)
    await holdPast()
    expect(getBoard(db, 'alpha', 'Waiting')!.rows.map((r) => r.annotation)).toEqual(['Two', null])
    expect(state()).toBe('Answered')
    expect(press('1', document.querySelector('#boards .plan-page h2')!).defaultPrevented).toBe(false)
    const second = `#boards tr.board-row[data-row-id="${a.rows[1]!.id}"] .answer-btn`
    click(document.querySelector(second))
    await settle()
    expect(press('1', document.querySelector(second)!).defaultPrevented).toBe(true)
    expect(press('z').defaultPrevented).toBe(true)
    expect(getBoard(db, 'alpha', 'Waiting')!.rows[1]!.annotation).toBeNull()
    expect(press('Escape').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(document.querySelector(`#boards [data-card-id="${a.id}"] .plan-line`))
    await showInbox()
    expect(row(a.rows[1]!.id)).not.toBeNull()
    expect(press('ArrowDown').defaultPrevented).toBe(true)
  })
})
