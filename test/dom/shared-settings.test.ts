// @vitest-environment jsdom
// test/dom/shared-settings.test.ts — Settings → Shared location (public/shared-settings.js).
//
// Every status the page reads is the real route's answer: the real service (src/shared-location.ts)
// behind the real viewer, signed in against the loopback stand-in for Google (test/fake-google.ts)
// with the test vault, in scratch folders. The sitting Mac's app is a stand-in bridge (`mainSide`):
// it hands out the port of a loopback listener this file owns, fetches the address the page gives it
// from the stand-in for Google, lets the stand-in play the browser, and answers what main would. The
// page's own 3 s poll runs on the harness's fake clock. Presses are real input events.
import { writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordSharedCards, setSharedConnection, setSharedFolders, takeSharedDayToken, updateSharedCopy, upsertBoard } from '../../src/store.js'
import { createSharedLocation, hubDay, type SharedLocation } from '../../src/shared-location.js'
import { googleDrive, testEndpoints } from '../../src/shared-google.js'
import { readSealedFile, SEALED_FILE, testVault, type Vault } from '../../src/shared-vault.js'
import { FAKE_BUILT_IN, startCatcher, startFakeGoogle, type FakeGoogle } from '../fake-google.js'
import { scratchDir } from '../scratch.js'
import { bootApp, buttonLabelled, click, freshDb, settle, useDomTest } from './harness.js'
import { SHARED_REASONS } from '../../public/shared-settings.js'

useDomTest()

const realFetch = globalThis.fetch
const GATE = 'c0ffee'.repeat(10) + 'abcd'
const FIVE = new Set(['GET /api/shared-location', 'POST /api/shared-location/connect', 'POST /api/shared-location/finish', 'POST /api/shared-location/disconnect', 'POST /api/shared-location/projects'])
// a build with no built-in client: one sentence, and no control
const CANT = 'This build can’t connect to Google Drive. The released Mac app can.'
const RECONNECT = 'Google needs you to connect again. Copies wait until you do.'
const FINISH = 'Finish in your browser: choose your Google account, then Allow.'
let fake: FakeGoogle
let catcher: Awaited<ReturnType<typeof startCatcher>>
beforeAll(async () => {
  fake = await startFakeGoogle()
  catcher = await startCatcher()
})
afterAll(async () => {
  await fake.close()
  await catcher.close()
})
beforeEach(async () => {
  // the stand-in plays the browser with the global fetch: before a boot its request lands here, as on the
  // sitting Mac's listener (after a boot, the viewer bridge's interceptFetch answers it)
  globalThis.fetch = async () => new Response(null, { status: 204 })
  await plain('POST', `${fake.url}/_reset`)
})

/**
 * One request to the stand-in on a connection of its own, answering its status. Under the page's fake
 * clock a pooled fetch that reuses a kept-alive socket waits for the server to drop it (5 s).
 */
function plain(method: 'GET' | 'POST', url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, agent: false }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end()
  })
}

let db: Database.Database | null = null
// what a test makes the page read instead of the status route's own body, which it is applied to
let rewrite: ((answer: Record<string, unknown>) => Record<string, unknown>) | null = null
// the order of the sitting Mac's calls and the page's sign-in POSTs
let order: string[] = []
// the hub's answers to connect, as the page received them
let connectAnswers: Array<Record<string, unknown>> = []
afterEach(() => {
  db?.close()
  db = null
  rewrite = null
  order = []
  connectAnswers = []
  Reflect.deleteProperty(window, 'agentInboxShared')
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

/** Waits on real I/O (the stand-in answers over loopback) while the page's clock stays fake. */
async function until(read: () => unknown, label: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (read()) return
    await delay(5)
    await vi.advanceTimersByTimeAsync(0)
  }
  throw new Error(`timed out waiting for ${label}`)
}

interface Rig { shared: SharedLocation; dir: string; expire(): void }
/** A real service; `dir` given, a second one on the same database and sealed file. */
function rig(vault: Vault = testVault(), dir?: string, builtIn: { id: string; secret: string } | null = FAKE_BUILT_IN): Rig {
  if (dir === undefined) db = freshDb()
  const timers: Array<{ fn: () => void; live: boolean }> = []
  const at = dir ?? scratchDir('bsi-page-')
  const shared = createSharedLocation({
    db: db!, dir: at, vault, provider: googleDrive(testEndpoints(fake.url), realFetch), endpoints: 'test', builtIn,
    schedule: (fn) => {
      const timer = { fn, live: true }
      timers.push(timer)
      return { cancel: () => { timer.live = false } }
    },
  })
  return {
    shared,
    dir: at,
    // the hub's 10 minutes for a sign-in run out
    expire() {
      for (const timer of timers.filter((t) => t.live)) {
        timer.live = false
        timer.fn()
      }
    },
  }
}
const builtInRig = () => rig()
/** A build with no built-in client; `dir` given, on the same database and sealed file. */
const noClientRig = (dir?: string) => rig(testVault(), dir, null)

/** Waits for work that runs on real I/O, turning the fake clock meanwhile (the service's fetch needs it). */
async function driven<T>(work: Promise<T>): Promise<T> {
  let done = false
  const settled = work.finally(() => { done = true })
  await until(() => done, 'the service')
  return settled
}

/** A whole sign-in on the service alone, playing the browser, with the built-in client. */
async function connected(r: Rig): Promise<void> {
  const started = await r.shared.connect({ redirect_port: catcher.port }) as { auth_url: string }
  await plain('GET', started.auth_url)
  const back = await fake.approve(new URL(started.auth_url).searchParams.get('state')!)
  await driven(r.shared.finish(Object.fromEntries(new URL(back!).searchParams)))
  expect(r.shared.state()).toBe('connected')
}

type Answer = Record<string, unknown> | null
/**
 * The sitting Mac's app, as its bridge answers: `listen` gives the catcher's port; `open` fetches the
 * address from the stand-in for Google and has it play the browser (`approve`, `deny`), answers a fixed
 * value, or holds until the test calls `release` or the page calls `signInCancel`.
 */
function mainSide(opts: { listen?: () => unknown; open?: 'approve' | 'deny' | 'hold' | Answer } = {}) {
  const how = opts.open === undefined ? 'approve' : opts.open
  const opened: string[] = []
  let waiting: ((answer: Answer) => void) | null = null
  let address: string | null = null
  const play = async (url: string, as: 'approve' | 'deny'): Promise<Answer> => {
    if (await plain('GET', url) !== 200) return { problem: 'bad_url' }
    const back = await fake[as](new URL(url).searchParams.get('state')!)
    const query = new URL(back!).searchParams
    return query.has('code') ? { code: query.get('code'), state: query.get('state') } : { error: query.get('error') === 'access_denied' ? 'access_denied' : 'other' }
  }
  return {
    opened,
    signInListen: vi.fn(async (...args: unknown[]) => {
      order.push('listen')
      if (args.length > 0) return null
      return opts.listen ? opts.listen() : { port: catcher.port }
    }),
    signInOpen: vi.fn((url: string) => {
      order.push('open')
      opened.push(url)
      address = url
      return new Promise<Answer>((resolve) => {
        waiting = resolve
        if (how === 'approve' || how === 'deny') void play(url, how).then(resolve)
        else if (how !== 'hold') resolve(how)
      })
    }),
    signInCancel: vi.fn(async () => {
      order.push('cancel')
      waiting?.({ problem: 'cancelled' })
      waiting = null
      return null
    }),
    /** the held sign-in: the browser comes back (approve or deny), or `open` answers this */
    async release(as: 'approve' | 'deny' | Answer) {
      const resolve = waiting!
      waiting = null
      resolve(as === 'approve' || as === 'deny' ? await play(address!, as) : as)
    },
  }
}
type Main = ReturnType<typeof mainSide>

interface Seen { method: string; path: string; gate: string | null; body: string | null }
async function boot(r: Rig, { gate = true, paired = false, main = mainSide() }: { gate?: boolean; paired?: boolean; main?: Main | null } = {}) {
  const seen: Seen[] = []
  const signIn = main === null ? {} : { signInListen: main.signInListen, signInOpen: main.signInOpen, signInCancel: main.signInCancel }
  if (gate) Object.defineProperty(window, 'agentInboxShared', { configurable: true, value: { gate: vi.fn(async () => GATE), ...(paired ? {} : signIn) } })
  if (paired) {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { connection: async () => ({ mode: 'hub', label: 'MBP', state: 'online', version: null }), onConnection: () => () => {}, ...signIn },
    })
  }
  await bootApp(db!, {
    viewer: paired ? { shared: r.shared, sharedPaired: true } : { shared: r.shared, sharedGate: GATE },
    interceptFetch: async (input, init, next) => {
      const url = new URL(String(input), 'http://127.0.0.1')
      // the stand-in's browser lands on the sitting Mac's listener, not on the page's server
      if (url.port === String(catcher.port)) return new Response(null, { status: 204 })
      const method = init?.method ?? 'GET'
      seen.push({ method, path: url.pathname, gate: new Headers(init?.headers).get('x-agent-inbox-shared'), body: typeof init?.body === 'string' ? init.body : null })
      if (method === 'POST' && (url.pathname.endsWith('/connect') || url.pathname.endsWith('/finish'))) order.push(url.pathname.split('/').pop()!)
      if (method === 'POST' && url.pathname === '/api/shared-location/connect') {
        const answered = await next()
        connectAnswers.push(await answered.clone().json() as Record<string, unknown>)
        return answered
      }
      if (rewrite === null || method !== 'GET' || url.pathname !== '/api/shared-location') return next()
      const answered = await next()
      return new Response(JSON.stringify(rewrite(await answered.json() as Record<string, unknown>)), { status: answered.status, headers: { 'content-type': 'application/json' } })
    },
  })
  click(document.getElementById('gear'))
  await settle()
  await until(() => section()?.querySelector('.shared-body')?.textContent, 'the section')
  return seen
}

const section = () => document.getElementById('shared-settings')
const body = () => section()!.querySelector('.shared-body')!
// the lines a person sees: none inside a closed disclosure
const lines = () => [...body().querySelectorAll('p')].filter((p) => !p.closest('details:not([open])')).map((p) => p.textContent)
const buttons = () => [...body().querySelectorAll('button')].map((b) => b.textContent)
/** Nothing left of a client a person could type: no field, no disclosure in the body, no word of it. */
function noClientControls(): void {
  expect(section()!.querySelectorAll('input:not([type="checkbox"]), textarea, .shared-body details')).toHaveLength(0)
  expect(section()!.textContent).not.toMatch(/own Google client|Client ID|Client secret|Replace the client|Desktop app/)
}
/** A person's press: pointer and mouse down and up, then the click, on a control they can reach. */
function tap(el: Element | null | undefined): void {
  if (!el || !document.contains(el)) throw new Error('tap(): no control, or a stale one')
  const closed = el.parentElement?.closest('details:not([open])')
  if (closed && el.closest('summary')?.parentElement !== closed) throw new Error('tap(): the control is inside a closed disclosure')
  if ((el as HTMLButtonElement).disabled) throw new Error('tap(): the control is disabled')
  const at = { bubbles: true, cancelable: true, composed: true, button: 0, detail: 1 }
  el.dispatchEvent(new window.PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true }))
  el.dispatchEvent(new window.MouseEvent('mousedown', at))
  el.dispatchEvent(new window.PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }))
  el.dispatchEvent(new window.MouseEvent('mouseup', at))
  el.dispatchEvent(new window.MouseEvent('click', at))
}
const press = async (label: string) => {
  tap(buttonLabelled(label, section()!))
  await until(() => !section()!.querySelector('button:disabled'), `the answer to ${label}`)
  await settle()
}
const posts = (seen: Seen[], action: string) => seen.filter((s) => s.method === 'POST' && s.path === `/api/shared-location/${action}`).map((s) => JSON.parse(s.body!))
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const statusReads = (seen: Seen[]) => seen.filter((s) => s.method === 'GET' && s.path === '/api/shared-location').length
/** Closes and opens Settings, which reads the status again, and waits for that read to be drawn. */
async function reread(seen: Seen[]): Promise<void> {
  const before = statusReads(seen)
  click(document.getElementById('gear'))
  await settle()
  click(document.getElementById('gear'))
  await until(() => statusReads(seen) > before, 'the status read')
  await settle()
}

/** The page's own module on its own, as the app draws it, over a status the test hands it. */
async function drawn(status: () => unknown, opts: { hubName?: string | null; bridge?: unknown } = {}) {
  const reqs: Array<{ method: string; gate: string | null }> = []
  const fetchRef = async (_url: string, init: RequestInit) => {
    reqs.push({ method: init.method ?? 'GET', gate: new Headers(init.headers).get('x-agent-inbox-shared') })
    return { ok: true, json: async () => status() } as Response
  }
  vi.resetModules()
  const mod = await import('../../public/shared-settings.js')
  const host = document.createElement('div')
  document.body.append(host)
  const render = (over: { hubName?: string | null; bridge?: unknown } = {}) => {
    const hubName = 'hubName' in over ? over.hubName : opts.hubName
    const bridge = 'bridge' in over ? over.bridge : opts.bridge
    host.replaceChildren()
    mod.renderSharedSettings(host, { fetchRef, schedule: () => 0, hubName: hubName ?? null, bridge: () => bridge as never })
    return vi.advanceTimersByTimeAsync(0)
  }
  await render()
  const text = () => [...host.querySelectorAll('.shared-body p')].map((p) => p.textContent)
  return { host, reqs, render, text }
}

describe('Settings → Shared location', () => {
  it('in a browser (no bridge): the status route answers 403, the section says where the setup is, and offers no button', async () => {
    const r = rig()
    const seen = await boot(r, { gate: false })
    expect(new Set(seen.filter((s) => s.path === '/api/shared-location').map((s) => s.gate))).toEqual(new Set([null]))
    expect(section()!.querySelector('h3')!.textContent).toBe('Shared location')
    expect(lines()).toEqual(['The shared location is set up in the Agent Inbox app, on the Mac that holds this Inbox.'])
    expect(section()!.querySelectorAll('button, input, a')).toHaveLength(0)
  })

  it('the heading, one line, and a closed What is copied whose opening moves nothing above it', async () => {
    const r = builtInRig()
    await boot(r, { main: mainSide({ open: { problem: 'browser' } }) })
    const s = section()!
    const above = [...s.children].slice(0, 2)
    expect(above.map((el) => el.textContent)).toEqual(['Shared location', 'Copies the documents and pictures your cards name to your own Google Drive, so they open on any device.'])
    const what = s.querySelector('details')!
    expect(s.children[2]).toBe(what)
    expect(what.open).toBe(false)
    expect(what.querySelector('summary')!.textContent).toBe('What is copied')
    expect(what.querySelector('p')!.textContent).toBe('Only files that an open card of a ticked project names, in that project’s folder, in Downloads, Desktop or Documents, or in a temp folder. Documents and pictures up to 25 MB. They go to a folder named Agent Inbox in your Drive, one folder per project. Agent Inbox can only see the folders and files it makes.')
    expect(s.textContent).not.toContain('Kind: Google Drive')
    tap(what.querySelector('summary'))
    what.open = true
    await press('Connect Google Drive')
    expect([...s.children].slice(0, 3)).toEqual([...above, what])
    expect(above.map((el) => el.isConnected)).toEqual([true, true])
    expect(what.open).toBe(true)
  })

  it('sends the gate secret on the five routes only, and never puts it in the page, storage or a log', async () => {
    const logs = ['log', 'info', 'warn', 'debug'].map((name) => vi.spyOn(console, name as 'log'))
    const r = rig()
    insertItem(db!, { project: 'alpha', agent: 'claude', stream: 'main', kind: 'question', title: 'Ship it?' })
    const seen = await boot(r)
    await press('Connect Google Drive')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    await settle()
    tap(document.getElementById('shared-all'))
    await until(() => posts(seen, 'projects').length === 1, 'the projects POST')
    await settle()
    await press('Disconnect')
    await press('Disconnect')
    const routes = seen.map((s) => `${s.method} ${s.path}`)
    expect(new Set(routes.filter((route) => FIVE.has(route))).size).toBe(5)
    for (const s of seen) expect(s.gate, `${s.method} ${s.path}`).toBe(FIVE.has(`${s.method} ${s.path}`) ? GATE : null)
    // the copies' links are read by the poll, with no secret
    expect(seen.some((s) => s.path === '/api/shared-location/files')).toBe(true)
    const everywhere = [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), location.href,
      JSON.stringify(logs.flatMap((spy) => spy.mock.calls)), JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)].join('\n')
    expect(everywhere).not.toContain(GATE)
  })

  it('with a built-in client: Connect Google Drive and nothing else; Connect makes the four calls in order, sends only the port, and connects', async () => {
    const r = builtInRig()
    const main = mainSide()
    const seen = await boot(r, { main })
    expect(lines()).toEqual([])
    expect(buttons()).toEqual(['Connect Google Drive'])
    expect(body().children).toHaveLength(1)
    noClientControls()
    await press('Connect Google Drive')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(order).toEqual(['listen', 'connect', 'open', 'finish'])
    expect(main.signInListen.mock.calls).toEqual([[]])
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
    expect(main.opened).toHaveLength(1)
    // the hub's address, handed to signInOpen exactly as it came
    expect(connectAnswers).toHaveLength(1)
    expect(main.signInOpen.mock.calls).toEqual([[connectAnswers[0]!.auth_url]])
    expect(new URL(main.opened[0]!).searchParams.get('client_id')).toBe(FAKE_BUILT_IN.id)
    const [finished] = posts(seen, 'finish')
    expect(Object.keys(finished).sort()).toEqual(['code', 'state'])
    expect(finished.state).toBe(new URL(main.opened[0]!).searchParams.get('state'))
    expect(main.signInCancel).not.toHaveBeenCalled()
  })

  it.each([false, true])('a build with no built-in client (paired: %s): the intro, What is copied, then one sentence and no control', async (paired) => {
    const r = noClientRig()
    // a Connect the hub refused, from an older page: the sentence is said once
    expect(await r.shared.connect({ redirect_port: catcher.port })).toEqual({ ok: false, reason: 'no_client' })
    await boot(r, { paired })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', built_in: false, problem: 'no_client' })
    expect(section()!.querySelector('details.shared-what > summary')!.textContent).toBe('What is copied')
    expect(lines()).toEqual([CANT])
    expect(buttons()).toEqual([])
    expect(body().children).toHaveLength(1)
    noClientControls()
  })

  it.each([false, true])('a sign-in to renew in a build with no built-in client (paired: %s): the sentence in place of Connect again, and Disconnect', async (paired) => {
    const first = builtInRig()
    await connected(first)
    setSharedConnection(db!, { state: 'needs_reconnect' })
    // the same database and sealed file, read by a build with no built-in client
    const r = noClientRig(first.dir)
    expect(r.shared.status()).toMatchObject({ state: 'needs_reconnect', built_in: false })
    const seen = await boot(r, { paired })
    expect(lines()[0]).toBe(CANT)
    expect(lines()).not.toContain(RECONNECT)
    expect(buttons()[0]).toBe('Disconnect')
    expect(buttons()).not.toContain('Connect again')
    expect(section()!.querySelector('#shared-all')).not.toBeNull()
    noClientControls()
    await press('Disconnect')
    await press('Disconnect')
    expect(lines()).toEqual([CANT])
    expect(r.shared.state()).toBe('disconnected')
    expect(posts(seen, 'connect')).toEqual([])
  })

  it.each([
    ['3.2.0’s schema 1 file', (f: Record<string, unknown>) => ({ schema: 1, vault: f.vault, endpoints: f.endpoints, client_id: '123-made-up.apps.googleusercontent.com', client_secret: 'test:c2VjcmV0', refresh_token: f.refresh_token, saved_at: f.saved_at })],
    ['a schema 2 file of kind own', (f: Record<string, unknown>) => ({ ...f, client: { kind: 'own', id: '123-made-up.apps.googleusercontent.com', secret: 'test:c2VjcmV0' } })],
  ])('a sign-in a person’s own client made (%s): Google needs you to connect again; Connect again signs in with the built-in client', async (_name, make) => {
    const first = builtInRig()
    await connected(first)
    const f = readSealedFile(join(first.dir, SEALED_FILE))
    if (!f.ok) throw new Error('no sealed file')
    writeFileSync(join(first.dir, SEALED_FILE), JSON.stringify(make(f.value as unknown as Record<string, unknown>)), { mode: 0o600 })
    const r = rig(testVault(), first.dir)
    const main = mainSide()
    const seen = await boot(r, { main })
    expect(lines()[0]).toBe(RECONNECT)
    expect(buttons().slice(0, 2)).toEqual(['Connect again', 'Disconnect'])
    noClientControls()
    await press('Connect again')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
    expect(new URL(main.opened[0]!).searchParams.get('client_id')).toBe(FAKE_BUILT_IN.id)
    expect(readSealedFile(join(first.dir, SEALED_FILE))).toMatchObject({ ok: true, value: { schema: 2, client: { kind: 'built_in' } } })
  })

  it('signing in: its two lines and Cancel while the browser is open, and the status every 3 s only while Settings is open, until it comes back', async () => {
    const r = builtInRig()
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
    const signIn = r.shared.status().sign_in!
    expect(lines()).toEqual([FINISH, `Waiting until ${clock(signIn.expires_at)}.`])
    expect(buttons()).toEqual(['Cancel'])
    expect(section()!.querySelector('input')).toBeNull()
    expect(section()!.querySelectorAll('a')).toHaveLength(0)

    // the status every 3 s while a sign-in waits and Settings is open, and not while it is closed
    let before = statusReads(seen)
    await vi.advanceTimersByTimeAsync(3000)
    expect(statusReads(seen)).toBe(before + 1)
    click(document.getElementById('gear'))
    await settle()
    before = statusReads(seen)
    await vi.advanceTimersByTimeAsync(9000)
    expect(statusReads(seen)).toBe(before)
    await main.release('approve')
    await until(() => r.shared.state() === 'connected', 'the finish')
    click(document.getElementById('gear'))
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    before = statusReads(seen)
    await vi.advanceTimersByTimeAsync(9000)
    expect(statusReads(seen)).toBe(before)
    expect(order).toEqual(['listen', 'connect', 'open', 'finish'])
  })

  it('connected: the projects post at once, All disables the others; Disconnect asks in place, then the not-connected screen', async () => {
    const r = rig()
    await connected(r)
    insertItem(db!, { project: 'beta', agent: 'claude', stream: 'main', kind: 'question', title: 'Ship it?' })
    insertItem(db!, { project: '@sessions', agent: 'driver', stream: 'main', kind: 'note', title: 'An approval' })
    upsertBoard(db!, { project: 'alpha', stream: 'main', agent: 'copilot', title: 'release', rows: [{ label: 'ship', status: 'tracked' }] })
    const seen = await boot(r)
    await until(() => section()!.querySelectorAll('.shared-check').length === 3, 'the projects')
    expect(lines().slice(0, 2)).toEqual(['Connected as owner@example.com', 'Copy files from:'])
    expect([...section()!.querySelectorAll('.shared-check label')].map((l) => l.textContent)).toEqual(['All projects', 'alpha', 'beta'])
    expect(lines()).toContain('No projects yet: nothing is copied.')
    expect(lines()).toContain('0 shared · 0 waiting · 0 not copied')
    tap(section()!.querySelector('#shared-project-1'))
    await until(() => posts(seen, 'projects').length === 1, 'the first projects POST')
    await settle()
    tap(document.getElementById('shared-all'))
    await until(() => posts(seen, 'projects').length === 2, 'the second projects POST')
    await settle()
    expect(posts(seen, 'projects')).toEqual([{ all: false, names: ['beta'] }, { all: true, names: ['beta'] }])
    expect([...section()!.querySelectorAll<HTMLInputElement>('.shared-check input')].map((i) => [i.checked, i.disabled])).toEqual([[true, false], [false, true], [true, true]])
    expect(lines()).not.toContain('No projects yet: nothing is copied.')

    await press('Disconnect')
    expect(lines()).toContain('Disconnect stops new copies and removes their links from cards. Copies already in your Drive stay.')
    await press('Keep connected')
    expect(r.shared.state()).toBe('connected')
    await press('Disconnect')
    await press('Disconnect')
    expect(posts(seen, 'disconnect')).toEqual([{}])
    expect(lines()).toEqual([])
    expect(buttons()).toEqual(['Connect Google Drive'])
    noClientControls()
  })

  it('needs_reconnect: a refused sign-in and a failed revoke, in their own words', async () => {
    const r = rig()
    await connected(r)
    setSharedConnection(db!, { state: 'needs_reconnect' })
    const seen = await boot(r, { main: mainSide({ open: 'deny' }) })
    expect(lines()[0]).toBe(RECONNECT)
    expect(section()!.querySelector('#shared-all')).not.toBeNull()
    await press('Connect again')
    await until(() => lines()[0] === 'Sign-in was refused on Google’s page.', 'the refusal')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
    expect(Object.keys(posts(seen, 'finish')[0]).sort()).toEqual(['error', 'state'])
    expect(posts(seen, 'finish')[0].error).toBe('access_denied')
    fake.fail({ route: 'revoke', count: 1, status: 503 })
    await press('Disconnect')
    await press('Disconnect')
    expect(lines()[0]).toBe('Disconnected here, but Google couldn’t be told. Remove Agent Inbox at myaccount.google.com → Security → Third-party access.')
  })

  it('needs_reconnect: one sentence, Connect again and Disconnect; Connect again sends only the port', async () => {
    const r = builtInRig()
    await connected(r)
    setSharedConnection(db!, { state: 'needs_reconnect' })
    const seen = await boot(r)
    expect(lines()[0]).toBe(RECONNECT)
    expect(buttons().slice(0, 2)).toEqual(['Connect again', 'Disconnect'])
    noClientControls()
    await press('Connect again')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
  })

  it.each([true, false])('unreadable: its sentence, then the not-connected screen this build has (built-in client: %s)', async (builtIn) => {
    const first = rig()
    await connected(first)
    // the same sealed file, read where the Keychain can't open it
    const r = rig({ ...testVault(), open: () => { throw new Error('locked') } }, first.dir, builtIn ? FAKE_BUILT_IN : null)
    expect(r.shared.state()).toBe('unreadable')
    await boot(r)
    const unreadable = 'Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.'
    expect(lines()).toEqual(builtIn ? [unreadable] : [unreadable, CANT])
    expect(buttons()).toEqual(builtIn ? ['Connect Google Drive'] : [])
    noClientControls()
  })

  it('the counts, each failure in its words, a pause, and a day used up', async () => {
    const r = rig()
    await connected(r)
    recordSharedCards(db!, ['a', 'b', 'c', 'd'].map((n) => ({ kind: 'item' as const, id: `i-${n}`, project: 'alpha', links: [{ path: `/tmp/${n}.md`, real_path: `/private/tmp/${n}.md` }] })), new Date().toISOString())
    updateSharedCopy(db!, '/private/tmp/a.md', 'waiting', { state: 'shared', link: 'https://drive.google.com/file/d/a/view' })
    updateSharedCopy(db!, '/private/tmp/b.md', 'waiting', { state: 'failed', reason: 'gave_up' })
    updateSharedCopy(db!, '/private/tmp/c.md', 'waiting', { state: 'failed', reason: 'link' })
    const until10 = Date.now() + 10 * 60_000
    r.shared.setPause({ reason: 'storage_full', until: until10 })
    for (let i = 0; i < 300; i++) takeSharedDayToken(db!, hubDay(Date.now()), 1)
    await boot(r)
    expect(lines()).toEqual(expect.arrayContaining([
      `Copies are paused: your Google Drive is full. Trying again at ${clock(new Date(until10).toISOString())}.`,
      '1 shared · 1 waiting · 2 not copied',
      '1 not copied: it could not be copied after 8 tries; Agent Inbox tries again once a day.',
      '1 not copied: the copy is in your Drive, but Google gave no link for it; trying again in 6 hours.',
      'Today’s copies are used up (300 files or 500 MB); the rest wait for tomorrow.',
    ]))
    const paused = lines().findIndex((line) => line?.startsWith('Copies are paused'))
    expect(paused).toBeLessThan(lines().indexOf('1 shared · 1 waiting · 2 not copied'))
  })

  it('every failure word has its sentence', () => {
    expect(SHARED_REASONS).toEqual({
      offline: 'Google Drive couldn’t be reached; trying again.',
      drive_busy: 'Google Drive asked to wait; trying again.',
      storage_full: 'your Google Drive is full; trying again in 6 hours.',
      refused: 'Google Drive refused the file; trying again in 6 hours.',
      upload_host: 'Google Drive answered from an unexpected address; Agent Inbox needs an update.',
      changed: 'the file changed while it was read; trying again.',
      mismatch: 'the copy didn’t match the file; trying again.',
      not_found: 'the file isn’t there any more.',
      too_large: 'the file is larger than 25 MB.',
      unreadable: 'the file can’t be read.',
      not_a_document: 'only documents and pictures are copied.',
      gave_up: 'it could not be copied after 8 tries; Agent Inbox tries again once a day.',
      link: 'the copy is in your Drive, but Google gave no link for it; trying again in 6 hours.',
    })
  })

  it('on a paired Mac: its heading and second line, no gate asked or sent, and the sign-in runs through the desk bridge and the pairing', async () => {
    const r = builtInRig()
    const main = mainSide()
    const seen = await boot(r, { paired: true, main })
    expect([...section()!.children].slice(0, 3).map((el) => el.textContent)).toEqual([
      'Shared location for MBP',
      'Copies the documents and pictures your cards name to your own Google Drive, so they open on any device.',
      'Set up once for this Inbox. It works from every Mac that opens it.',
    ])
    const shared = (window as unknown as { agentInboxShared: Record<string, unknown> }).agentInboxShared
    expect(shared.gate).not.toHaveBeenCalled()
    expect(shared.signInListen).toBeUndefined()
    // signInListen is called inside the press's own dispatch, where the paired view's gesture still holds
    const during: number[] = []
    const watch = () => { during.push(main.signInListen.mock.calls.length) }
    window.addEventListener('click', watch)
    await press('Connect Google Drive')
    window.removeEventListener('click', watch)
    expect(during).toEqual([1])
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(order).toEqual(['listen', 'connect', 'open', 'finish'])
    expect(main.signInListen).toHaveBeenCalledTimes(1)
    expect(seen.filter((s) => s.gate !== null)).toEqual([])
    expect(document.getElementById('hub-settings-note')!.textContent).toBe('Other settings for this Inbox are changed on MBP itself.')
  })

  it('a second Mac sees a sign-in another started, and its Cancel ends it', async () => {
    const r = builtInRig()
    const started = await r.shared.connect({ redirect_port: catcher.port }) as { expires_at: string }
    const main = mainSide()
    const seen = await boot(r, { paired: true, main })
    expect(lines()).toEqual([FINISH, `Waiting until ${clock(started.expires_at)}.`])
    expect(buttons()).toEqual(['Cancel'])
    await press('Cancel')
    expect(posts(seen, 'disconnect')).toEqual([{}])
    expect(r.shared.state()).toBe('disconnected')
    expect(buttons()).toEqual(['Connect Google Drive'])
    expect(main.signInListen).not.toHaveBeenCalled()
  })
})

describe('Settings → Shared location: what each control and word says', () => {
  const MINUTES = (n: number) => Date.now() + n * 60_000

  it('Cancel on the signing-in screen stops the sign-in: it posts disconnect, closes the listener, sends no second connect, and shows no sentence', async () => {
    const r = builtInRig()
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    await press('Connect Google Drive')
    expect(lines()[0]).toBe(FINISH)
    expect(r.shared.state()).toBe('waiting')
    await press('Cancel')
    await until(() => order.includes('cancel'), 'the listener closed')
    await settle()
    expect(posts(seen, 'disconnect')).toEqual([{}])
    expect(posts(seen, 'connect')).toHaveLength(1)
    expect(posts(seen, 'finish')).toEqual([])
    expect(r.shared.state()).toBe('disconnected')
    expect(lines()).toEqual([])
    expect(buttons()).toEqual(['Connect Google Drive'])
    expect(body().querySelector('.shared-problem')).toBeNull()
  })

  const FAILS: Array<[string, Parameters<typeof mainSide>[0], string]> = [
    ['listen', { listen: () => null }, 'Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.'],
    ['a port out of range', { listen: () => ({ port: 80 }) }, 'Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.'],
    ['browser', { open: { problem: 'browser' } }, 'The browser couldn’t be opened for the sign-in. Try again.'],
    ['bad_url', { open: { problem: 'bad_url' } }, 'The browser couldn’t be opened for the sign-in. Try again.'],
    ['no_listener', { open: { problem: 'no_listener' } }, 'Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.'],
    ['an answer main never gives', { open: { what: 'else' } }, 'The browser couldn’t be opened for the sign-in. Try again.'],
    ['timeout', { open: { problem: 'timeout' } }, 'The sign-in ran out before it was finished. Connect again.'],
    ['interrupted', { open: { problem: 'interrupted' } }, 'The sign-in was interrupted on this Mac. Connect again.'],
    ['stale', { open: { code: 'c-1', state: 'A'.repeat(43) } }, 'That sign-in was replaced by a newer one. Connect again.'],
    ['denied', { open: 'deny' }, 'Sign-in was refused on Google’s page.'],
    ['another error from Google', { open: { error: 'other' } }, 'Google refused the sign-in. Try again.'],
  ]
  it.each(FAILS)('a Connect that fails (%s) ends the attempt, closes the listener, cancels the hub’s sign-in of this attempt, and says one sentence', async (name, opts, sentence) => {
    const r = builtInRig()
    const main = mainSide(opts)
    const seen = await boot(r, { main })
    await press('Connect Google Drive')
    await until(() => body().querySelector('.shared-problem'), `the sentence for ${name}`)
    await settle()
    expect([...body().querySelectorAll('.shared-problem')].map((p) => [p.textContent, p.getAttribute('role')])).toEqual([[sentence, 'status']])
    expect(r.shared.state()).toBe('disconnected')
    expect(r.shared.status().sign_in).toBeNull()
    expect(main.signInCancel).toHaveBeenCalled()
    expect(buttons()).toEqual(['Connect Google Drive'])
    const unready = name === 'listen' || name === 'a port out of range'
    expect(posts(seen, 'connect').length).toBe(unready ? 0 : 1)
    expect(posts(seen, 'finish').length).toBe(unready || !['stale', 'denied', 'another error from Google'].includes(name) ? 0 : 1)
    // a sign-in the hub still held for this attempt is cancelled there; one the hub ended is not asked about
    const held = ['browser', 'bad_url', 'no_listener', 'an answer main never gives', 'timeout', 'interrupted', 'stale'].includes(name)
    expect(posts(seen, 'disconnect')).toEqual(held ? [{}] : [])
  })

  it('leaves a newer sign-in another Mac started alone when this one fails', async () => {
    const r = builtInRig()
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    await press('Connect Google Drive')
    // another Mac's Connect, a second later, replaces this sign-in at the hub
    await vi.advanceTimersByTimeAsync(1000)
    const newer = await r.shared.connect({ redirect_port: catcher.port }) as { auth_url: string; expires_at: string }
    await main.release({ problem: 'browser' })
    await until(() => body().querySelector('.shared-problem'), 'the sentence')
    await settle()
    // this attempt's sentence, over the sign-in the other Mac waits on, which this Mac can still Cancel
    expect(lines()).toEqual(['The browser couldn’t be opened for the sign-in. Try again.', FINISH, `Waiting until ${clock(newer.expires_at)}.`])
    expect(posts(seen, 'disconnect')).toEqual([])
    expect(r.shared.status().sign_in).toEqual({ expires_at: newer.expires_at })
  })

  it.each([false, true])('a page with no sign-in on its bridge (an older app on this Mac; paired: %s) says so and asks the hub nothing', async (paired) => {
    const r = builtInRig()
    const seen = await boot(r, { paired, main: null })
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('Update Agent Inbox on this Mac to connect from here.')
    expect(posts(seen, 'connect')).toEqual([])
  })

  it('the hub’s 10 minutes running out: the sentence about the sign-in running out', async () => {
    const r = builtInRig()
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    await press('Connect Google Drive')
    r.expire()
    await main.release({ problem: 'timeout' })
    await until(() => body().querySelector('.shared-problem'), 'the sentence')
    await settle()
    expect(lines()[0]).toBe('The sign-in ran out before it was finished. Connect again.')
    expect(posts(seen, 'disconnect')).toEqual([])
  })

  it('Google refusing the client: its sentence says to update the app', async () => {
    const r = builtInRig()
    fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })
    await boot(r)
    await press('Connect Google Drive')
    await until(() => body().querySelector('.shared-problem'), 'the sentence')
    expect(lines()[0]).toBe('Google didn’t accept Agent Inbox’s sign-in. Update the app, then try again.')
  })

  it('each reason a copy pauses has its words, and the day is used up within 25 MB of the byte limit', async () => {
    const r = rig()
    await connected(r)
    const seen = await boot(r)
    const paused = [
      ['offline', 'Google Drive couldn’t be reached'],
      ['busy', 'Google Drive asked to wait'],
      ['storage_full', 'your Google Drive is full'],
      ['upload_host', 'Google Drive answered from an unexpected address, and Agent Inbox needs an update'],
    ] as const
    for (const [reason, words] of paused) {
      const until = MINUTES(10)
      r.shared.setPause({ reason, until })
      await reread(seen)
      expect(lines().filter((line) => line?.startsWith('Copies are paused')), reason)
        .toEqual([`Copies are paused: ${words}. Trying again at ${clock(new Date(until).toISOString())}.`])
    }
    r.shared.setPause(null)
    const MB = 1024 * 1024
    const used = 'Today’s copies are used up (300 files or 500 MB); the rest wait for tomorrow.'
    takeSharedDayToken(db!, hubDay(Date.now()), 470 * MB)
    await reread(seen)
    expect(lines()).not.toContain(used)
    takeSharedDayToken(db!, hubDay(Date.now()), 10 * MB)
    await reread(seen)
    expect(r.shared.status().today.bytes).toBe(480 * MB)
    expect(r.shared.status().today.files).toBe(2)
    expect(lines()).toContain(used)
  })

  it('every problem has its own sentence', async () => {
    const r = rig()
    const seen = await boot(r)
    const problems: Array<[string, string]> = [
      ['bad_client', 'Google didn’t accept Agent Inbox’s sign-in. Update the app, then try again.'],
      ['denied', 'Sign-in was refused on Google’s page.'],
      ['expired', 'The sign-in ran out before it was finished. Connect again.'],
      ['blocked', 'Your Google account’s admin doesn’t allow this sign-in.'],
      ['no_lasting_signin', 'Google didn’t give a lasting sign-in. Try again.'],
      ['offline', 'Google couldn’t be reached. Check the internet connection, then try again.'],
      ['busy', 'Google asked to wait a little. Try again in a minute.'],
      ['no_client', CANT],
      // the words of a client a person typed are gone: an older hub's word reads as a refusal
      ['bad_client_id', 'Google refused the sign-in. Try again.'],
      ['bad_client_secret', 'Google refused the sign-in. Try again.'],
      ['no_keychain', 'Agent Inbox can’t use this Mac’s Keychain to keep the sign-in safe. Unlock this Mac, choose Allow if macOS asks, then try again.'],
      ['newer_file', 'A newer Agent Inbox saved this sign-in. Update this app to use it.'],
      ['other_account', 'That’s a different Google account. Disconnect first, then connect the new one.'],
      ['revoke_failed', 'Disconnected here, but Google couldn’t be told. Remove Agent Inbox at myaccount.google.com → Security → Third-party access.'],
      ['refused', 'Google refused the sign-in. Try again.'],
      ['stale', 'That sign-in was replaced by a newer one. Connect again.'],
    ]
    for (const [word, sentence] of problems) {
      rewrite = (answer) => ({ ...answer, problem: word })
      await reread(seen)
      const shown = [...body().querySelectorAll('.shared-problem')]
      expect(shown.map((p) => [p.textContent, p.getAttribute('role')]), word).toEqual([[sentence, 'status']])
    }
    rewrite = null
    await reread(seen)
    expect(body().querySelector('.shared-problem')).toBeNull()
  })

  it('shows text from Google, the store and a card as text: markup in an email, a folder link that is not http, and failure and pause words that exist on every object', async () => {
    const hostile = '<img src=x onerror="window.__pwn=1">@example.com'
    fake.account({ id: 'perm-markup', email: hostile })
    const r = rig()
    await connected(r)
    setSharedFolders(db!, { root_id: 'root-1', root_link: 'javascript:alert(1)', folders: {} })
    recordSharedCards(db!, ['a', 'b'].map((n) => ({ kind: 'item' as const, id: `i-${n}`, project: 'alpha', links: [{ path: `/tmp/${n}.md`, real_path: `/private/tmp/${n}.md` }] })), new Date().toISOString())
    updateSharedCopy(db!, '/private/tmp/a.md', 'waiting', { state: 'failed', reason: 'constructor' })
    updateSharedCopy(db!, '/private/tmp/b.md', 'waiting', { state: 'failed', reason: '__proto__' })
    r.shared.setPause({ reason: 'constructor', until: MINUTES(10) })
    const seen = await boot(r)
    expect(r.shared.status().account).toEqual({ email: hostile })
    expect(section()!.querySelectorAll('img, script')).toHaveLength(0)
    expect((window as unknown as { __pwn?: number }).__pwn).toBeUndefined()
    expect(section()!.querySelector('.shared-account')!.textContent).toBe(`Connected as ${hostile}`)
    expect(section()!.querySelectorAll('a')).toHaveLength(0)
    expect(lines().filter((line) => line?.includes('not copied'))).toEqual([
      '0 shared · 0 waiting · 2 not copied',
      '1 not copied: Google Drive refused the file; trying again in 6 hours.',
      '1 not copied: Google Drive refused the file; trying again in 6 hours.',
    ])
    expect(lines().filter((line) => line?.startsWith('Copies are paused'))).toEqual([])
    expect(section()!.textContent).not.toMatch(/function|\[object|native code/)
    // the same folder, as a link a person may follow
    setSharedFolders(db!, { root_id: 'root-1', root_link: 'https://drive.google.com/drive/folders/root-1', folders: {} })
    await reread(seen)
    expect([...section()!.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel])).toEqual([['Open the folder', 'https://drive.google.com/drive/folders/root-1', '_blank', 'noopener noreferrer']])
  })

  // the status route gives neither of the next answers; the page must not look broken if one ever came
  it('does not draw "Trying again at" for a pause whose time cannot be read', async () => {
    const r = rig()
    await connected(r)
    const status = r.shared.status()
    const paused = await drawn(() => ({ ...status, paused: { reason: 'offline', until: 'not a time' } }))
    expect(paused.text().filter((line) => line?.startsWith('Copies are paused'))).toEqual(['Copies are paused: Google Drive couldn’t be reached.'])
    expect(paused.host.textContent).not.toContain('Invalid')
    const soon = new Date(Date.now() + 60_000).toISOString()
    const readable = await drawn(() => ({ ...status, paused: { reason: 'offline', until: soon } }))
    expect(readable.text().filter((line) => line?.startsWith('Copies are paused'))).toEqual([`Copies are paused: Google Drive couldn’t be reached. Trying again at ${clock(soon)}.`])
  })

  it('names the day a paused copy tries again when it is not today: today, tomorrow and a later day', async () => {
    const r = rig()
    await connected(r)
    const status = r.shared.status()
    // Monday 30 November 2026, 18:00 on the page's clock
    vi.setSystemTime(new Date(2026, 10, 30, 18, 0, 0))
    const said = async (until: Date) => {
      const page = await drawn(() => ({ ...status, paused: { reason: 'offline', until: until.toISOString() } }))
      return page.text().filter((line) => line?.startsWith('Copies are paused'))
    }
    const time = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    const tonight = new Date(2026, 10, 30, 18, 40)
    const tomorrow = new Date(2026, 11, 1, 0, 29)
    const later = new Date(2026, 11, 2, 0, 29)
    expect(await said(tonight)).toEqual([`Copies are paused: Google Drive couldn’t be reached. Trying again at ${time(tonight)}.`])
    expect(await said(tomorrow)).toEqual([`Copies are paused: Google Drive couldn’t be reached. Trying again tomorrow at ${time(tomorrow)}.`])
    const weekday = later.toLocaleDateString([], { weekday: 'long' })
    expect(await said(later)).toEqual([`Copies are paused: Google Drive couldn’t be reached. Trying again on ${weekday} at ${time(later)}.`])
    if (Intl.DateTimeFormat().resolvedOptions().locale.startsWith('en')) expect(weekday).toBe('Wednesday')
  })

  it('draws a waiting status with no sign-in, or one whose time cannot be read, as not connected', async () => {
    const r = rig()
    await connected(r)
    for (const sign_in of [null, { expires_at: 'not a time' }, 'soon']) {
      const waiting = await drawn(() => ({ ...r.shared.status(), state: 'waiting', sign_in }))
      expect(waiting.text(), JSON.stringify(sign_in)).toEqual(['Not connected.'])
    }
  })

  it('never sends the gate secret from a paired Mac’s page, even after this page held it', async () => {
    const r = rig()
    const status = r.shared.status()
    const page = await drawn(() => status, { bridge: { gate: async () => GATE } })
    expect(page.reqs).toEqual([{ method: 'GET', gate: GATE }])
    page.reqs.length = 0
    await page.render({ hubName: 'MBP' })
    expect(page.host.querySelector('h3')!.textContent).toBe('Shared location for MBP')
    expect(page.reqs).toEqual([{ method: 'GET', gate: null }])
  })

  it('uses a gate answer only when it is 64 lowercase hex characters', async () => {
    const r = rig()
    const status = r.shared.status()
    const unfit: unknown[] = ['zz', '', GATE.toUpperCase(), GATE.slice(1), `${GATE}0`, `${GATE.slice(0, 63)}g`, 7, null, undefined]
    for (const answer of unfit) {
      const page = await drawn(() => status, { bridge: { gate: async () => answer } })
      expect(page.reqs, String(answer)).toEqual([{ method: 'GET', gate: null }])
    }
    const page = await drawn(() => status, { bridge: { gate: async () => GATE } })
    expect(page.reqs).toEqual([{ method: 'GET', gate: GATE }])
  })
})
