// @vitest-environment jsdom
// test/dom/shared-settings-two.test.ts — Settings slice 2, decisions 6 and 7: Settings → Google Drive on a Mac that
// shows another Mac's Inbox draws two blocks from public/shared-settings.js, one per instance (the hub's, through
// public/hub-shared-fetch.js and This Mac's main; and This Mac's own), which share the one sign-in wait. The status each
// block reads is a stand-in that answers as the hub's route does (the real route is pinned in test/shared-location.test.ts
// and test/hub-shared.test.ts); presses are real input events.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import hubSharedModule from '../../electron/hub-shared.cjs'
import { hubSharedFetch } from '../../public/hub-shared-fetch.js'
import { settle, useDomTest } from './harness.js'

useDomTest()

const GATE = 'c0ffee'.repeat(10) + 'abcd'
const STATUS = (over: Record<string, unknown> = {}) => ({
  available: true, kind: 'google-drive', label: 'Google Drive', state: 'disconnected', built_in: true, account: null, folder: null, sign_in: null,
  problem: null, projects: { all: false, names: [], open: ['alpha', 'beta'] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: 300, bytes_limit: 524288000 }, paused: null, ...over,
})
const EXPIRES = '2026-12-03T12:10:00.000Z'
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth?state=abc'
const CONNECTED = STATUS({ state: 'connected', account: { email: 'owner@example.com' }, folder: 'https://drive.google.com/drive/folders/abc', projects: { all: false, names: ['alpha'], open: ['alpha', 'beta'] } })
const EMPTY_LINE = 'This Mac’s own Inbox is empty. Connect it only if you use it.'
const NOT_CONNECTED_LINE = 'This Mac’s own Inbox isn’t connected.'

type Mod = typeof import('../../public/shared-settings.js')
type Fetch = (url: string, init: RequestInit) => Promise<Response>
let mod: Mod
let host: HTMLElement
beforeEach(async () => {
  mod = await import('../../public/shared-settings.js')
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  host.remove()
  Reflect.deleteProperty(window, 'agentInboxShared')
})

/** A stand-in for one Mac's shared-location routes: the status it answers, and what it was asked. */
function route(initial: unknown) {
  const state = { status: initial as Record<string, unknown>, asked: [] as Array<{ method: string; path: string; body: unknown; gate: string | null }>, post: {} as Record<string, unknown> }
  const fetchRef: Fetch = async (path, init) => {
    const method = init.method ?? 'GET'
    state.asked.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined, gate: new Headers(init.headers).get('x-agent-inbox-shared') })
    const answer = method === 'GET' ? state.status : (state.post[path.split('/').pop()!] ?? { ok: true }) as Record<string, unknown>
    return { ok: answer.ok !== false, json: async () => answer } as Response
  }
  return { state, fetchRef }
}
const posted = (r: ReturnType<typeof route>) => r.state.asked.filter((q) => q.method === 'POST')

/** This Mac's app on the sign-in: a wait that the test releases. */
function app() {
  const calls: string[] = []
  let release: ((answer: unknown) => void) | null = null
  const api = {
    gate: vi.fn(async () => GATE),
    signInBegin: vi.fn(async () => { calls.push('begin'); return true }),
    signInOpen: vi.fn((url: string) => { calls.push(`open ${url}`); return new Promise((resolve) => { release = resolve }) }),
    signInCancel: vi.fn(async () => { calls.push('cancel'); release?.({ problem: 'cancelled' }); release = null; return null }),
  }
  Object.defineProperty(window, 'agentInboxShared', { configurable: true, value: api })
  return { api, calls, back: (answer: unknown) => { release?.(answer); release = null } }
}

function tap(el: Element | null | undefined): void {
  if (!el || !document.contains(el)) throw new Error('tap(): no control, or a stale one')
  if ((el as HTMLButtonElement).disabled) throw new Error('tap(): the control is disabled')
  const at = { bubbles: true, cancelable: true, composed: true, button: 0, detail: 1 }
  el.dispatchEvent(new window.PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true }))
  el.dispatchEvent(new window.MouseEvent('mousedown', at))
  el.dispatchEvent(new window.PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }))
  el.dispatchEvent(new window.MouseEvent('mouseup', at))
  el.dispatchEvent(new window.MouseEvent('click', at))
}
const labelled = (within: Element, text: string) => [...within.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined
const lines = (el: Element) => [...el.querySelectorAll('.shared-body p')].filter((p) => !p.closest('details:not([open])')).map((p) => p.textContent)
const draw = async (options: Parameters<Mod['renderSharedSettings']>[1]) => {
  const section = mod.renderSharedSettings(host, { schedule: () => 0, ...options })
  await settle()
  return section
}
const shared = () => (window as unknown as { agentInboxShared: never }).agentInboxShared
const MINE = { id: 'shared-settings-mine', heading: 'This Mac’s Inbox' } as const

describe('two instances on one page', () => {
  it('each keeps its own id, its own checkbox ids, its own gate secret and its own reads', async () => {
    const hub = route(CONNECTED)
    const mine = route(CONNECTED)
    app()
    const a = await draw({ fetchRef: hub.fetchRef, hubName: 'studio', bridge: () => shared(), projects: () => [] })
    const b = await draw({ fetchRef: mine.fetchRef, ...MINE, projects: () => ['gamma'] })
    expect([a.id, b.id]).toEqual(['shared-settings', 'shared-settings-mine'])
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id)
    expect(new Set(ids).size).toBe(ids.length)
    // the hub's block never sends the gate secret; this Mac's own does, on its own page's routes only
    expect(hub.state.asked.map((q) => q.gate)).toEqual([null])
    expect(mine.state.asked.map((q) => q.gate)).toEqual([GATE])
    // the projects each block offers: the hub's open ones and its chosen, and this Mac's own page's
    const names = (el: Element) => [...el.querySelectorAll('.shared-project-list input')].map((i) => i.closest('.shared-check')?.textContent).filter((n) => n && n !== 'All')
    expect(names(a)).toEqual(['alpha', 'beta'])
    expect(names(b)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('refreshSharedSettings reads every block that is still on the page, and forgets one that was removed', async () => {
    const one = route(CONNECTED)
    const two = route(CONNECTED)
    app()
    const a = await draw({ fetchRef: one.fetchRef, hubName: 'studio', bridge: () => ({}) })
    await draw({ fetchRef: two.fetchRef, ...MINE })
    one.state.asked.length = 0
    two.state.asked.length = 0
    await mod.refreshSharedSettings()
    expect([one.state.asked.length, two.state.asked.length]).toEqual([1, 1])
    a.remove()
    await mod.refreshSharedSettings()
    expect([one.state.asked.length, two.state.asked.length]).toEqual([1, 2])
  })

  it('headings: the hub’s block names the hub and says it works from every Mac; This Mac’s names itself and says nothing more', async () => {
    app()
    const a = await draw({ fetchRef: route(CONNECTED).fetchRef, hubName: 'studio', bridge: () => ({}) })
    const b = await draw({ fetchRef: route(CONNECTED).fetchRef, ...MINE })
    expect([...a.children].slice(0, 2).map((el) => el.textContent)).toEqual(['studio’s Inbox', 'It works from every Mac that opens this Inbox.'])
    expect(b.querySelector('h3')!.textContent).toBe('This Mac’s Inbox')
    expect(b.textContent).not.toContain('It works from every Mac')
  })
})

describe('what the hub’s block says when main cannot reach the hub', () => {
  it.each([
    ['old_hub', 'studio needs a newer Agent Inbox before Google Drive can be set up from here.'],
    ['not_paired', 'studio doesn’t accept this Mac now. Check Settings → Macs.'],
    ['unreachable', 'studio can’t be reached right now.'],
    ['too_many', 'Too many requests in a row. Try again in a moment.'],
    ['not_found', 'Agent Inbox lost the connection to studio. Try again.'],
    ['failed', 'Google Drive on studio can’t be read right now.'],
  ])('a status read refused with %s has its own sentence, and Set this up in the Agent Inbox app is not it', async (reason, sentence) => {
    const r = route({ ok: false, reason })
    app()
    const section = await draw({ fetchRef: r.fetchRef, hubName: 'studio', bridge: () => shared() })
    expect(lines(section)).toEqual([sentence])
    expect(section.querySelectorAll('button')).toHaveLength(0)
  })

  it('a refusal of a press says its word as a sentence, and Connect can be pressed again', async () => {
    const r = route(STATUS())
    const main = app()
    r.state.post.connect = { ok: false, reason: 'old_hub' }
    const section = await draw({ fetchRef: r.fetchRef, hubName: 'studio', bridge: () => shared() })
    tap(labelled(section, 'Connect Google Drive'))
    await settle()
    await vi.waitFor(() => expect(section.querySelector('.shared-problem')?.textContent).toBe('That Mac needs a newer Agent Inbox before Google Drive can be set up from here.'))
    expect(labelled(section, 'Connect Google Drive')!.disabled).toBe(false)
    expect(main.calls).toEqual(['begin', 'cancel'])
  })
})

// The whole way a hub whose Drive is unavailable travels: its real status answer, through this Mac's real main module
// (electron/hub-shared.cjs), the real preload's rebuild (electron/setup-preload.cjs) and the page's real fetch stand-in
// (public/hub-shared-fetch.js), into the block that is drawn. Only the hub's HTTP and the IPC hop are stand-ins.
describe('a hub whose Google Drive is unavailable', () => {
  const HUB_ID = '0a1b2c3d'
  const MARK = { 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'content-type': 'application/json' }
  const preloadSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'electron', 'setup-preload.cjs'), 'utf8')

  async function wire(hubAnswer: unknown) {
    const connect = {
      connection: () => ({ mode: 'hub', id: HUB_ID, label: 'studio', state: 'online', reason: null, version: '3.4.0' }),
      hubBase: (id: string) => (id === HUB_ID ? 'https://hub.example.ts.net/' : null),
      hubFetch: () => async () => new Response(JSON.stringify(hubAnswer), { status: 200, headers: MARK }),
    }
    const main = hubSharedModule.createHubShared({ connect: () => connect, now: () => 1_000_000, delay: async () => {}, log: () => {} })
    const exposed: Record<string, unknown> = {}
    const electron = {
      contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api } },
      ipcRenderer: {
        invoke: async (channel: string, id: string, action: string, ...args: unknown[]) => (channel === 'agent-inbox:connect-hub-shared' ? main.call(id, action, args) : null),
        on: () => {}, removeListener: () => {},
      },
    }
    const factory = vm.runInThisContext(`(function (require, process) {\n${preloadSource}\n})`, { filename: 'setup-preload.cjs' }) as (require: (id: string) => unknown, process: { argv: string[] }) => void
    factory((id) => { if (id !== 'electron') throw new Error(`unexpected require ${id}`); return electron }, { argv: [] })
    return hubSharedFetch(HUB_ID, { connect: () => exposed.agentInboxConnect as never })
  }

  it('says so in a sentence of its own, not that the connection was lost', async () => {
    app()
    const fetchRef = await wire(STATUS({ available: false, state: 'unavailable', built_in: false }))
    const section = await draw({ fetchRef: (path, init) => fetchRef(path, init as never) as never, hubName: 'studio', bridge: () => shared() })
    expect(lines(section)).toEqual(['Google Drive isn’t available on studio right now.'])
    expect(section.querySelectorAll('button')).toHaveLength(0)
  })

  it('a status with available false and no state is still main saying it is not there', async () => {
    app()
    const fetchRef = await wire({ available: false })
    const section = await draw({ fetchRef: (path, init) => fetchRef(path, init as never) as never, hubName: 'studio', bridge: () => shared() })
    expect(lines(section)).toEqual(['Google Drive on studio can’t be read right now.'])
  })

  it('This Mac’s own block keeps its sentence', async () => {
    app()
    const section = await draw({ fetchRef: route(STATUS({ available: false, state: 'unavailable' })).fetchRef, ...MINE })
    expect(lines(section)).toEqual(['Set this up in the Agent Inbox app on the Mac that holds this Inbox.'])
  })
})

describe('This Mac’s own Drive beside a hub (decision 6)', () => {
  const own = async (status: unknown, empty: boolean) => {
    const r = route(status)
    app()
    const section = await draw({ fetchRef: r.fetchRef, ...MINE, compact: { empty: () => empty } })
    return { r, section }
  }
  const sentence = (section: Element) => lines(section).filter((l) => l?.startsWith('This Mac’s own'))

  it.each([['disconnected'], ['unreadable']])('not connected (%s) and nothing on this Mac’s page: one line and a small Connect', async (state) => {
    const { section } = await own(STATUS({ state }), true)
    expect(sentence(section)).toEqual([EMPTY_LINE])
    expect([...section.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Connect'])
    // not the full block: no intro, no What is copied, no projects
    expect((section.querySelector('.shared-intro') as HTMLElement).hidden).toBe(true)
    expect((section.querySelector('.shared-what') as HTMLElement).hidden).toBe(true)
    expect(section.querySelector('.shared-projects')).toBeNull()
  })

  it('not connected but with cards on this Mac’s page: the other sentence', async () => {
    const { section } = await own(STATUS(), false)
    expect(sentence(section)).toEqual([NOT_CONNECTED_LINE])
    expect([...section.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Connect'])
  })

  it('a build that cannot sign in has the line and no Connect; no status at all has the line too', async () => {
    const a = await own(STATUS({ built_in: false }), true)
    expect([...a.section.querySelectorAll('button')]).toEqual([])
    expect(sentence(a.section)).toEqual([EMPTY_LINE])
    host.replaceChildren()
    const b = await own({ ok: false, reason: 'forbidden' }, false)
    expect(sentence(b.section)).toEqual([NOT_CONNECTED_LINE])
    expect([...b.section.querySelectorAll('button')]).toEqual([])
  })

  it.each([
    ['connected', CONNECTED, ['Connected as owner@example.com'], ['Open the folder', 'Disconnect']],
    ['needs_reconnect', STATUS({ state: 'needs_reconnect' }), ['Google needs you to connect again. Copies wait until you do.'], ['Connect again', 'Disconnect']],
  ])('%s: the full block, since it is in use', async (_state, status, sentences, controls) => {
    const { section } = await own(status, true)
    expect(lines(section)).toEqual(expect.arrayContaining(sentences))
    expect([...section.querySelectorAll('button, a.shared-link')].map((b) => b.textContent)).toEqual(expect.arrayContaining(controls))
    expect(section.querySelector('.shared-projects')).not.toBeNull()
    expect(section.textContent).not.toContain('Connect it only if you use it')
  })

  it('a sign-in waiting: the full block with Cancel', async () => {
    const { section } = await own(STATUS({ state: 'waiting', sign_in: { expires_at: EXPIRES } }), true)
    expect([...section.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel'])
    expect(lines(section)[0]).toBe('Finish in your browser: choose your Google account, press Allow, then let the browser open Agent Inbox.')
  })

  it('Connect starts the same sign-in: begin, connect, open, then finish with what the browser brought back', async () => {
    const r = route(STATUS())
    const main = app()
    r.state.post.connect = { ok: true, auth_url: AUTH, expires_at: EXPIRES }
    r.state.post.finish = CONNECTED
    const section = await draw({ fetchRef: r.fetchRef, ...MINE, compact: { empty: () => true } })
    tap(labelled(section, 'Connect'))
    await settle()
    await vi.waitFor(() => expect(main.calls).toEqual(['begin', `open ${AUTH}`]))
    expect(posted(r).map((q) => [q.path, q.body])).toEqual([['/api/shared-location/connect', {}]])
    r.state.status = CONNECTED
    main.back({ code: '4/0Abc', state: 'abc' })
    await settle()
    await vi.waitFor(() => expect(posted(r).map((q) => q.path.split('/').pop())).toEqual(['connect', 'finish']))
    expect(posted(r)[1]!.body).toEqual({ state: 'abc', code: '4/0Abc' })
    await settle()
    // now in use: the full block
    expect(lines(section)).toContain('Connected as owner@example.com')
  })
})

describe('the group drawn again while a sign-in waits (the hub changed or was forgotten)', () => {
  /** The hub's block signing in, its browser wait open; then the group is drawn again, as app.js does when the hub changes. */
  async function redrawnDuringSignIn(held: { cancelEndsWait: boolean }) {
    const hub = route(STATUS())
    const main = app()
    if (!held.cancelEndsWait) main.api.signInCancel.mockImplementation(async () => { main.calls.push('cancel'); return null })
    hub.state.post.connect = { ok: true, auth_url: AUTH, expires_at: EXPIRES }
    const old = await draw({ fetchRef: hub.fetchRef, hubName: 'studio', bridge: () => shared() })
    tap(labelled(old, 'Connect Google Drive'))
    await settle()
    await vi.waitFor(() => expect(main.api.signInOpen).toHaveBeenCalledTimes(1))
    host.replaceChildren()
    const mine = route(STATUS())
    const fresh = await draw({ fetchRef: mine.fetchRef, ...MINE })
    return { hub, mine, main, old, fresh }
  }

  it('the new block can Connect at once, and the old attempt is cancelled', async () => {
    const { main, fresh } = await redrawnDuringSignIn({ cancelEndsWait: true })
    expect(labelled(fresh, 'Connect Google Drive')!.disabled).toBe(false)
    expect(main.api.signInCancel).toHaveBeenCalledTimes(1)
    // and it really can: a second sign-in starts
    tap(labelled(fresh, 'Connect Google Drive'))
    await settle()
    await vi.waitFor(() => expect(main.api.signInBegin).toHaveBeenCalledTimes(2))
  })

  it('a late answer of the old attempt (a code from the browser) is not sent on and changes nothing on the page', async () => {
    const { hub, mine, main, fresh } = await redrawnDuringSignIn({ cancelEndsWait: false })
    expect(labelled(fresh, 'Connect Google Drive')!.disabled).toBe(false)
    const before = fresh.innerHTML
    const asked = [hub.state.asked.length, mine.state.asked.length]
    main.back({ code: 'late-code', state: 'abc' })
    await settle()
    expect([hub.state.asked.length, mine.state.asked.length]).toEqual(asked)
    expect(posted(hub).map((q) => q.path.split('/').pop())).toEqual(['connect'])
    expect(fresh.innerHTML).toBe(before)
    expect(labelled(fresh, 'Connect Google Drive')!.disabled).toBe(false)
  })
})

describe('the one sign-in wait, shared by both blocks', () => {
  it('while one block signs in the other cannot start one, and it can again after; Cancel in the other leaves the wait alone', async () => {
    const hub = route(STATUS())
    const mine = route(STATUS())
    const main = app()
    hub.state.post.connect = { ok: true, auth_url: AUTH, expires_at: EXPIRES }
    const a = await draw({ fetchRef: hub.fetchRef, hubName: 'studio', bridge: () => shared() })
    const b = await draw({ fetchRef: mine.fetchRef, ...MINE, compact: { empty: () => true } })
    tap(labelled(a, 'Connect Google Drive'))
    await settle()
    await vi.waitFor(() => expect(main.api.signInOpen).toHaveBeenCalledTimes(1))
    expect(labelled(b, 'Connect')!.disabled).toBe(true)
    // pressing it anyway starts nothing
    labelled(b, 'Connect')!.click()
    await settle()
    expect(main.api.signInBegin).toHaveBeenCalledTimes(1)
    // the wait ends: now the other block can sign in
    main.back({ problem: 'timeout' })
    await settle()
    await vi.waitFor(() => expect(labelled(b, 'Connect')!.disabled).toBe(false))
  })

  it('a Cancel on a sign-in another Mac started does not end this Mac’s own wait', async () => {
    const hub = route(STATUS({ state: 'waiting', sign_in: { expires_at: EXPIRES } }))
    const mine = route(STATUS())
    const main = app()
    mine.state.post.connect = { ok: true, auth_url: AUTH, expires_at: EXPIRES }
    const a = await draw({ fetchRef: hub.fetchRef, hubName: 'studio', bridge: () => shared() })
    const b = await draw({ fetchRef: mine.fetchRef, ...MINE, compact: { empty: () => true } })
    tap(labelled(b, 'Connect'))
    await settle()
    await vi.waitFor(() => expect(main.api.signInOpen).toHaveBeenCalledTimes(1))
    // the hub's block shows another Mac's sign-in, with Cancel: it cancels the hub's, not the wait this Mac holds
    tap(labelled(a, 'Cancel'))
    await settle()
    expect(posted(hub).map((q) => q.path.split('/').pop())).toEqual(['disconnect'])
    expect(main.api.signInCancel).not.toHaveBeenCalled()
  })
})
