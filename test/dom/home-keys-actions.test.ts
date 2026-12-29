// @vitest-environment jsdom
// Release 6, pull request 2: N, P, S and 1 act on the ask in front, a plan step's too, and Enter on the card does
// nothing. One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertBoard } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, holdPast, pollTick, queueLines, settle, setViewport, showInbox, useDomTest } from './harness.js'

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

describe('N, P, S, 1 and Enter on the ask in front (K1, K5, K6)', () => {
  it('adds a note, pins, snoozes, answers by number, and Enter on the card changes nothing', async () => {
    db = freshDb()
    ask(db, 'Pick the orchard path'); ask(db, 'Water the garden today?'); ask(db, 'Mend the kitchen shelf?')
    upsertBoard(db, { ...AGENT, title: 'Spring plan', rows: [
      { label: 'Order seeds', status: 'blocked', options: [{ label: 'Order now' }, { label: 'Wait' }] },
      { label: 'Book the tiller', status: 'blocked' },
    ] } as never)
    const bridge = await home(db)
    // the default Order puts plan steps first, so the first item's line brings it forward
    const firstLine = queueLines().find((el) => el.classList.contains('nrow-item'))!
    click(firstLine.querySelector('.nrow-title')); await settle()
    const first = frontId()!
    expect(first).toBe(firstLine.dataset.cardId)
    title()!.focus()
    key(title()!, 'Enter'); await settle()
    expect(frontId()).toBe(first); expect(bridge.posts).toEqual([])
    const note = card()!.querySelector<HTMLElement>('[data-note-item]')!
    const noted = vi.fn(); note.addEventListener('click', noted)
    key(title()!, 'n'); await settle()
    expect(noted).toHaveBeenCalledTimes(1)
    title()!.focus()
    // pin is offered: the Later section is on by default and the ask is neither answered nor pinned (pinOffered)
    expect(card()!.querySelector('[data-press-control="pin"]')).not.toBeNull()
    key(title()!, 'p'); await settle()
    await holdPast()
    const pins = bridge.posts.filter((p) => p.url === `/api/items/${first}/later`)
    expect(pins).toHaveLength(1)
    expect(JSON.parse(String(pins[0]!.init?.body))).toMatchObject({ pinned: true })
    await pollTick(); await settle()
    const second = frontId()!
    title()!.focus()
    key(title()!, 's'); await settle()
    await holdPast()
    expect(bridge.posts.filter((p) => p.url === `/api/items/${second}/snooze`)).toHaveLength(1)
    await pollTick(); await settle()
    const line = (label: string) => queueLines().find((el) => el.querySelector('.nrow-title')!.textContent === label)!
    const tiller = line('Book the tiller')
    click(tiller.querySelector('.nrow-title')); await settle()
    expect(frontId()).toBe(tiller.dataset.cardId)
    key(title()!, 's'); await settle()
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.includes('/rows/') && p.url.endsWith('/snooze'))).toHaveLength(1) // S acts on a plan row (K6)
    await pollTick(); await settle()
    const seeds = line('Order seeds')
    click(seeds.querySelector('.nrow-title')); await settle()
    expect(frontId()).toBe(seeds.dataset.cardId)
    // W50: inert, so not prevented either
    for (const k of ['e', 'x']) expect(key(title()!, k).defaultPrevented, k).toBe(false)
    await settle()
    expect(bridge.posts.filter((p) => /\/(resolve|dismiss)$/.test(p.url))).toEqual([]) // E and X do nothing on a plan row (K6)
    key(title()!, '1'); await settle()
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.includes('/rows/') && p.url.endsWith('/annotate'))).toHaveLength(1) // 1 answers the row's first tile, once (K6)
  })
})
