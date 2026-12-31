// @vitest-environment jsdom
// Release 6, pull request 2: a guest's keys on Home (K8). E, X, S and P are inert; Space, J, T, N, M and 1 work,
// and More shows only the replies, Add a note and Show on Agents. One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertActivity } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { bootApp, freshDb, frontId, holdPast, pollTick, settle, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const title = () => document.getElementById('askTitle')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

/** A guest's (or with `scope` undefined, the owner's paired Mac's) view of the hub's page on `d`, recording every request. */
async function boot(d: Database.Database, scope: string[] | undefined, agents: string[] = []) {
  // the hub view's bridge, as electron/remote-preload.cjs exposes it
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('home-keys-guest-home-'), ...(scope ? { scope, guestOf: () => ({ login: 'friend@example.com', name: null, projects: scope, agents }) } : {}) })
  const requests: Array<{ method: string; url: string }> = []
  await bootApp(d, {
    interceptFetch: async (input, init) => {
      requests.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input) })
      return await viewer.request(String(input), init)
    },
  })
  await pollTick()
  await settle()
  return requests
}

describe('a guest’s keys on Home (K8)', () => {
  it('makes E, X, S and P inert, and lets Space, J, T, N, M and 1 work', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', stream: '', agent: 'claude-code', session: 's1', kind: 'question', title: 'Which bed first?', detail: 'The front bed gets the morning sun.', options: [{ label: 'Front bed', recommended: true }, { label: 'Back bed' }] })
    insertItem(db, { project: 'garden', stream: '', agent: 'claude-code', session: 's1', kind: 'question', title: 'Which hose?', detail: 'The green hose reaches the orchard.', options: [{ label: 'Green', recommended: true }, { label: 'Red' }] })
    // a live session, so More offers Show on Agents (its condition, as the card's old head drew it)
    upsertActivity(db, { session: 's1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Planting', host: 'claude-code' } as never)
    const requests = await boot(db, ['garden'])
    const front = frontId()!
    const posts = () => requests.filter((r) => r.method === 'POST')
    title()!.focus()
    // W50: an inert key does nothing at all, its native behaviour included
    for (const k of ['e', 'x', 's', 'p']) expect(key(title()!, k).defaultPrevented, k).toBe(false)
    await settle()
    expect(posts()).toEqual([])
    expect(frontId()).toBe(front)
    key(title()!, ' '); await settle()
    expect((document.getElementById('askDetails') as HTMLDetailsElement).open).toBe(true) // Space works for a guest (K8)
    key(title()!, 'Escape'); await settle()
    key(title()!, 'j'); await settle()
    expect(frontId()).not.toBe(front)
    key(title()!, 't'); await settle()
    expect(frontId()).toBe(front) // T works for a guest (K8)
    const noted = vi.fn()
    card()!.querySelector('[data-note-item]')!.addEventListener('click', noted)
    key(title()!, 'n'); await settle()
    expect(noted).toHaveBeenCalledTimes(1) // N works for a guest (K8)
    title()!.focus()
    key(title()!, 'm'); await settle()
    const more = card()!.querySelector<HTMLDetailsElement>('details.ask-more')!
    expect(more.open).toBe(true)
    expect([...more.querySelectorAll<HTMLElement>('.disposition-actions > button')].filter((b) => !b.closest('[hidden]') && getComputedStyle(b).display !== 'none').map((b) => b.textContent!.trim()))
      .toEqual(['Needs clarification', 'Decline', 'Add a note', 'Show on Agents'])
    // K5: M puts focus on More's first item a guest sees, and J then moves in More, not the ask in front
    expect(document.activeElement!.textContent!.trim()).toBe('Needs clarification')
    key(document.activeElement!, 'j'); await settle()
    expect(document.activeElement!.textContent!.trim()).toBe('Decline')
    expect(frontId()).toBe(front)
    key(document.activeElement!, 'Escape'); await settle()
    expect(more.open).toBe(false)
    title()!.focus()
    key(title()!, '1'); await settle()
    expect(posts()).toEqual([]) // a guest's reply waits 5 s under the Undo line too (U3)
    await holdPast()
    expect(posts().map((r) => r.url)).toEqual([`/api/items/${front}/reply`])
  })
})
