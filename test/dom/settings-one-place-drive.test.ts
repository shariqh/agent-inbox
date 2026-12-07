// @vitest-environment jsdom
// test/dom/settings-one-place-drive.test.ts — Settings slice 2, decisions 6 to 8: This Mac's Google Drive group.
// With no hub in use it is slice 1's single block. With a hub in use it has two, the hub's (asked of This Mac's
// main through agentInboxConnect.hubShared) and This Mac's own, in that order, and it is drawn again when the
// connection changes to another hub or none. The hub page's own Settings, as slice 1 left them, stay for an
// older paired app. The page boots against the real viewer; the hub's bridge is a stand-in.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  for (const name of ['agentInboxDesk', 'agentInboxConnect', 'agentInboxShared']) Reflect.deleteProperty(window, name)
})

const GATE = 'c0ffee'.repeat(10) + 'abcd'
const STATUS = (over: Record<string, unknown> = {}) => ({
  available: true, kind: 'google-drive', label: 'Google Drive', state: 'disconnected', built_in: true, account: null, folder: null, sign_in: null,
  problem: null, projects: { all: false, names: [], open: ['hub-project'] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: 300, bytes_limit: 524288000 }, paused: null, ...over,
})
const HUB = { id: '0123abcd', label: 'studio', origin: 'https://hub.example.ts.net', machine: 'studio', state: 'online', reason: null, deskCommand: null }
const view = (hub: typeof HUB | null) => ({ available: true, keychain: true, hub, problem: null, showing: null })

/** This Mac's own routes as the page asks them (the real viewer answers 403 without the gate secret), and the connect bridge. */
function world(initial: { hub: typeof HUB | null; own?: Record<string, unknown>; hubStatus?: unknown }) {
  const state = { hub: initial.hub, own: initial.own ?? STATUS(), hubStatus: initial.hubStatus ?? STATUS({ state: 'connected', account: { email: 'owner@example.com' } }) as unknown }
  const listeners: Array<() => void> = []
  const notify = () => { for (const fn of listeners) fn() }
  const hubShared = vi.fn(async (_id: string, action: string) => (action === 'status' ? state.hubStatus : { ok: true }))
  const connect = {
    view: vi.fn(async () => view(state.hub)),
    onChange: vi.fn((fn: () => void) => { listeners.push(fn); return () => {} }),
    hubShared,
  }
  Object.defineProperty(window, 'agentInboxConnect', { configurable: true, value: connect })
  Object.defineProperty(window, 'agentInboxShared', { configurable: true, value: { gate: async () => GATE } })
  return {
    state, connect, hubShared,
    change: async (hub: typeof HUB | null) => { state.hub = hub; notify(); await settle() },
    interceptFetch: async (input: RequestInfo | URL, init: RequestInit | undefined, next: () => Promise<Response>) => {
      const url = new URL(String(input), 'http://127.0.0.1')
      if (url.pathname === '/api/shared-location' && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify(state.own), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return next()
    },
  }
}

function seed(items = 1) {
  db = freshDb()
  for (let i = 0; i < items; i += 1) insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: `Water it ${i}?`, detail: 'One ask.' })
  return db
}
async function boot(w: ReturnType<typeof world>, items = 1) {
  await bootApp(seed(items), { interceptFetch: w.interceptFetch })
  await settle()
  // Settings opening reads every block again, by then with the page's own cards loaded
  click(document.getElementById('gear'))
  await settle()
}

const drive = () => document.getElementById('settings-group-drive')!
const blocks = () => [...drive().querySelectorAll<HTMLElement>('section.shared-settings')]
const headings = () => blocks().map((b) => b.querySelector('h3')?.textContent ?? null)
const ownLine = () => [...drive().querySelectorAll('#shared-settings-mine .shared-body p')].map((p) => p.textContent)

describe('This Mac’s own page, with a hub that shares some projects with it (#701)', () => {
  it('draws only This Mac’s block, and never asks the hub for its shared location, which the hub refuses a guest', async () => {
    const w = world({ hub: { ...HUB, scope: ['garden'] } as typeof HUB })
    await boot(w)
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings'])
    expect(headings()).toEqual([null])
    expect(w.hubShared).not.toHaveBeenCalled()
  })
})

describe('This Mac’s own page, with a hub in use', () => {
  it('draws the hub’s Inbox first and This Mac’s Inbox second, each its own block', async () => {
    const w = world({ hub: HUB })
    await boot(w)
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings', 'shared-settings-mine'])
    expect(headings()).toEqual(['studio’s Inbox', 'This Mac’s Inbox'])
    // the hub's block is the hub's status, asked through main with the hub's id; no path ever goes with it
    expect(w.hubShared).toHaveBeenCalledWith('0123abcd', 'status')
    expect(blocks()[0]!.textContent).toContain('Connected as owner@example.com')
    expect(blocks()[0]!.querySelector('.shared-problem')).toBeNull()
  })

  it('offers the hub’s open projects, not this Mac’s page’s', async () => {
    const w = world({ hub: HUB, hubStatus: STATUS({ state: 'connected', account: { email: 'o@example.com' }, projects: { all: false, names: ['chosen'], open: ['hub-project', 'other-hub-project'] } }) })
    await boot(w)
    const names = [...blocks()[0]!.querySelectorAll('.shared-project-list .shared-check')].map((n) => n.textContent).filter((n) => n !== 'All')
    expect(names).toEqual(['chosen', 'hub-project', 'other-hub-project'])
    expect(names).not.toContain('garden')
  })

  it('own Drive not connected, nothing on this Mac’s page: the empty line and a small Connect', async () => {
    const w = world({ hub: HUB })
    // no card and no plan on this Mac's page
    await boot(w, 0)
    expect(ownLine()).toEqual(['This Mac’s own Inbox is empty. Connect it only if you use it.'])
    expect([...blocks()[1]!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Connect'])
  })

  it('own Drive not connected, with a card on this Mac’s page: the other line', async () => {
    const w = world({ hub: HUB })
    await boot(w, 1)
    expect(ownLine()).toEqual(['This Mac’s own Inbox isn’t connected.'])
  })

  it('own Drive connected: its full block under the heading', async () => {
    const w = world({ hub: HUB, own: STATUS({ state: 'connected', account: { email: 'mine@example.com' } }) })
    await boot(w, 0)
    expect(ownLine()).toContain('Connected as mine@example.com')
    expect(blocks()[1]!.querySelector('h3')!.textContent).toBe('This Mac’s Inbox')
  })

  it('the hub’s block says why when main cannot reach the hub, and This Mac’s own is still there', async () => {
    const w = world({ hub: HUB, hubStatus: { ok: false, reason: 'old_hub' } })
    await boot(w)
    expect(blocks()[0]!.querySelector('.shared-body')!.textContent).toBe('studio needs a newer Agent Inbox before Google Drive can be set up from here.')
    expect(blocks()).toHaveLength(2)
  })

  it('draws again when the connection changes to another hub, and to none', async () => {
    const w = world({ hub: HUB })
    await boot(w)
    await w.change({ ...HUB, id: 'ffffeeee', label: 'laptop' })
    expect(headings()).toEqual(['laptop’s Inbox', 'This Mac’s Inbox'])
    expect(w.hubShared).toHaveBeenLastCalledWith('ffffeeee', 'status')
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings', 'shared-settings-mine'])
    await w.change(null)
    // slice 1's single block, with no heading, and no more questions to a hub
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings'])
    expect(headings()).toEqual([null])
    const asked = w.hubShared.mock.calls.length
    await w.change(HUB)
    expect(headings()).toEqual(['studio’s Inbox', 'This Mac’s Inbox'])
    expect(w.hubShared.mock.calls.length).toBeGreaterThan(asked)
  })

  it('does not redraw for a change that leaves the same hub, but reads both blocks again', async () => {
    const w = world({ hub: HUB })
    await boot(w)
    const first = blocks()
    const asked = w.hubShared.mock.calls.length
    await w.change({ ...HUB, state: 'retrying' })
    expect(blocks()).toEqual(first)
    expect(w.hubShared.mock.calls.length).toBeGreaterThan(asked)
  })

  it('a change that arrives twice at once draws the group once', async () => {
    const w = world({ hub: HUB })
    await boot(w)
    w.state.hub = { ...HUB, id: 'ffffeeee', label: 'laptop' }
    for (const fn of w.connect.onChange.mock.calls.map((call) => call[0] as () => void)) { fn(); fn() }
    await settle()
    expect(blocks()).toHaveLength(2)
    expect(headings()).toEqual(['laptop’s Inbox', 'This Mac’s Inbox'])
  })
})

describe('without a hub in use', () => {
  it('this Mac’s page draws slice 1’s single Google Drive block, and asks no hub', async () => {
    const w = world({ hub: null, own: STATUS({ state: 'connected', account: { email: 'mine@example.com' } }) })
    await boot(w)
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings'])
    expect(headings()).toEqual([null])
    expect(w.hubShared).not.toHaveBeenCalled()
  })

  it('with no connect bridge at all (a browser, an older app) it is the same single block', async () => {
    db = seed()
    await bootApp(db)
    await settle()
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings'])
  })

  it('the other Mac’s page keeps its own Google Drive group, drawn as slice 1 left it', async () => {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { available: async () => ({ open: false }), connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.4.0' }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
    })
    await bootApp(seed())
    await settle()
    expect(blocks().map((b) => b.id)).toEqual(['shared-settings'])
    expect(headings()).toEqual(['studio’s Inbox'])
  })
})
