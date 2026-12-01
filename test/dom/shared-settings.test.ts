// @vitest-environment jsdom
// test/dom/shared-settings.test.ts — Settings → Shared location (public/shared-settings.js).
//
// Every status the page reads is the real route's answer: the real service (src/shared-location.ts)
// behind the real viewer, signed in against the loopback stand-in for Google (test/fake-google.ts)
// with the test vault, in scratch folders. The sitting Mac's app is a stand-in bridge (`mainSide`):
// it hands out the port of a loopback listener this file owns, fetches the address the page gives it
// from the stand-in for Google, lets the stand-in play the browser, and answers what main would. The
// page's own 3 s poll runs on the harness's fake clock. Presses are real input events.
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordSharedCards, setSharedConnection, setSharedFolders, takeSharedDayToken, updateSharedCopy, upsertBoard } from '../../src/store.js'
import { createSharedLocation, hubDay, type SharedLocation } from '../../src/shared-location.js'
import { googleDrive, testEndpoints } from '../../src/shared-google.js'
import { testVault, type Vault } from '../../src/shared-vault.js'
import { FAKE_BUILT_IN, FAKE_CLIENT, startCatcher, startFakeGoogle, type FakeGoogle } from '../fake-google.js'
import { scratchDir } from '../scratch.js'
import { bootApp, buttonLabelled, click, freshDb, settle, type, useDomTest } from './harness.js'
import { SHARED_REASONS } from '../../public/shared-settings.js'

useDomTest()

const realFetch = globalThis.fetch
const GATE = 'c0ffee'.repeat(10) + 'abcd'
const FIVE = new Set(['GET /api/shared-location', 'POST /api/shared-location/connect', 'POST /api/shared-location/finish', 'POST /api/shared-location/disconnect', 'POST /api/shared-location/projects'])
// names the guide by its heading in docs/shared-location.md, and the section the steps are in
const HELP = 'Make a Google client of the type “Desktop app” and paste its two values here. The steps are in Agent Inbox’s guide “A shared location for a card’s files”, under “Your own Google client”.'
const NO_CLIENT = 'This build has no Google client of its own.'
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
function rig(vault: Vault = testVault(), dir?: string, builtIn: { id: string; secret: string } | null = null): Rig {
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
const builtInRig = () => rig(testVault(), undefined, FAKE_BUILT_IN)

/** Waits for work that runs on real I/O, turning the fake clock meanwhile (the service's fetch needs it). */
async function driven<T>(work: Promise<T>): Promise<T> {
  let done = false
  const settled = work.finally(() => { done = true })
  await until(() => done, 'the service')
  return settled
}

/** A whole sign-in on the service alone, playing the browser: the person's own client unless `body` says otherwise. */
async function connected(r: Rig, body: Record<string, unknown> = { client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret }): Promise<void> {
  const started = await r.shared.connect({ redirect_port: catcher.port, ...body }) as { auth_url: string }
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
const labels = () => [...body().querySelectorAll('label')].map((l) => l.textContent)
const buttons = () => [...body().querySelectorAll('button')].map((b) => b.textContent)
const idField = () => document.getElementById('shared-client-id') as HTMLInputElement
const secretField = () => document.getElementById('shared-client-secret') as HTMLInputElement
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
/** Opens "Use my own Google client" by pressing its summary. */
async function openOwn(): Promise<HTMLDetailsElement> {
  const own = body().querySelector<HTMLDetailsElement>('details.shared-own')!
  if (!own.open) tap(own.querySelector('summary'))
  await settle()
  return own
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
    type(idField(), FAKE_CLIENT.id)
    type(secretField(), FAKE_CLIENT.secret)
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

  it('with a built-in client: Connect Google Drive and a closed Use my own Google client; Connect makes the four calls in order and connects', async () => {
    const r = builtInRig()
    const main = mainSide()
    const seen = await boot(r, { main })
    expect(lines()).toEqual([])
    expect(buttons()).toEqual(['Connect Google Drive'])
    const own = body().querySelector<HTMLDetailsElement>('details.shared-own')!
    expect(own.open).toBe(false)
    expect(own.querySelector('summary')!.textContent).toBe('Use my own Google client')
    // the button comes first, the disclosure under it
    expect(body().lastElementChild).toBe(own)
    await press('Connect Google Drive')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(order).toEqual(['listen', 'connect', 'open', 'finish'])
    expect(main.signInListen.mock.calls).toEqual([[]])
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port, client: 'built_in' }])
    expect(main.opened).toHaveLength(1)
    // the hub's address, handed to signInOpen exactly as it came
    expect(connectAnswers).toHaveLength(1)
    expect(main.signInOpen.mock.calls).toEqual([[connectAnswers[0]!.auth_url]])
    expect(new URL(main.opened[0]!).searchParams.get('client_id')).toBe(FAKE_BUILT_IN.id)
    const [finished] = posts(seen, 'finish')
    expect(Object.keys(finished).sort()).toEqual(['code', 'state'])
    expect(finished.state).toBe(new URL(main.opened[0]!).searchParams.get('state'))
    expect(r.shared.status().client).toEqual({ kind: 'built_in' })
    expect(main.signInCancel).not.toHaveBeenCalled()
  })

  it('Use my own Google client: opening it moves nothing above it; both fields are sent, one alone is refused by its field, none uses the built-in client', async () => {
    const r = builtInRig()
    const seen = await boot(r, { main: mainSide({ open: 'hold' }) })
    const above = [...body().children].slice(0, -1)
    const own = await openOwn()
    expect(own.open).toBe(true)
    expect([...body().children].slice(0, -1)).toEqual(above)
    expect(above.every((el) => el.isConnected)).toBe(true)
    expect([...own.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Client ID', 'Client secret'])
    expect([...own.querySelectorAll('p')].map((p) => p.textContent)).toEqual([HELP])
    expect([idField().type, secretField().type]).toEqual(['text', 'password'])
    // one field alone: today's sentence about that field, and the disclosure stays open with the ID kept
    type(idField(), FAKE_CLIENT.id)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('That client secret doesn’t look right. Copy it again from Google Cloud.')
    expect(body().querySelector<HTMLDetailsElement>('details.shared-own')!.open).toBe(true)
    expect(idField().value).toBe(FAKE_CLIENT.id)
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([
      { redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: '' },
      { redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret },
    ])
    expect(lines()[0]).toBe(FINISH)
    await press('Cancel')
    await until(() => order.includes('cancel'), 'the listener closed')
    await settle()
    // the disclosure stays as the person left it; both fields empty: the built-in client
    const again = await openOwn()
    expect([idField().value, secretField().value]).toEqual([FAKE_CLIENT.id, ''])
    type(idField(), '')
    expect(again.open).toBe(true)
    await press('Connect Google Drive')
    expect(posts(seen, 'connect').at(-1)).toEqual({ redirect_port: catcher.port, client: 'built_in' })
  })

  // Fix round 1, item 2: which client each screen's press asks the hub for.
  it('with a built-in client and an own client saved before: the built-in screen, no Client ID line or Replace; empty fields ask for the built-in client by name', async () => {
    const r = builtInRig()
    await connected(r)
    await driven(r.shared.disconnect())
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', built_in: true, client: { kind: 'own', id: FAKE_CLIENT.id } })
    const seen = await boot(r, { main: mainSide({ open: 'hold' }) })
    expect(lines()).toEqual([])
    expect(buttons()).toEqual(['Connect Google Drive'])
    expect(section()!.textContent).not.toContain('Client ID:')
    expect(body().querySelector('details.shared-own')).not.toBeNull()
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port, client: 'built_in' }])
    expect(lines()[0]).toBe(FINISH)
    await press('Cancel')
    await until(() => order.includes('cancel'), 'the listener closed')
    await settle()
    // both fields: the person's own client from them
    await openOwn()
    type(idField(), FAKE_CLIENT.id)
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(posts(seen, 'connect').at(-1)).toEqual({ redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret })
  })

  it('no built-in client and an own client saved: Connect Google Drive asks for the saved client (no choice), Replace sends the fields', async () => {
    const r = rig()
    await connected(r)
    await driven(r.shared.disconnect())
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    expect(lines()).toEqual(['Not connected.', `Client ID: ${FAKE_CLIENT.id}`])
    expect(buttons()).toEqual(['Connect Google Drive', 'Replace the client'])
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
    expect(new URL(main.opened[0]!).searchParams.get('client_id')).toBe(FAKE_CLIENT.id)
  })

  it('needs_reconnect with the built-in client in a build that has none: the no-client line, the fields and help, Connect Google Drive with the fields, and Disconnect', async () => {
    const first = builtInRig()
    await connected(first, {})
    setSharedConnection(db!, { state: 'needs_reconnect' })
    // the same database and sealed file, read by a build with no built-in client
    const r = rig(testVault(), first.dir)
    expect(r.shared.status()).toMatchObject({ state: 'needs_reconnect', client: { kind: 'built_in' }, built_in: false })
    const seen = await boot(r, { main: mainSide() })
    expect(lines().slice(0, 2)).toEqual([NO_CLIENT, HELP])
    expect(lines()).not.toContain('Google needs you to connect again. Copies wait until you do.')
    expect(labels().slice(0, 2)).toEqual(['Client ID', 'Client secret'])
    expect(buttons().slice(0, 2)).toEqual(['Connect Google Drive', 'Disconnect'])
    expect(buttons()).not.toContain('Connect again')
    // one field alone: the field's problem
    type(idField(), FAKE_CLIENT.id)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('That client secret doesn’t look right. Copy it again from Google Cloud.')
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(posts(seen, 'connect')).toEqual([
      { redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: '' },
      { redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret },
    ])
    expect(r.shared.status().client).toEqual({ kind: 'own', id: FAKE_CLIENT.id })
  })

  it('no built-in client: its line, the two fields and the help; Connect sends them once, the secret field never fills again; then the browser, until it comes back', async () => {
    const r = rig()
    const main = mainSide({ open: 'hold' })
    const seen = await boot(r, { main })
    expect(lines()).toEqual([NO_CLIENT, HELP])
    expect(labels()).toEqual(['Client ID', 'Client secret'])
    expect(body().querySelector('details')).toBeNull()
    expect([idField().type, secretField().type]).toEqual(['text', 'password'])
    expect(body().lastElementChild!.textContent).toBe('Connect Google Drive')
    type(idField(), 'not a client')
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('That client ID doesn’t look right: it ends in .apps.googleusercontent.com.')
    expect(idField().value).toBe('not a client')
    expect(secretField().value).toBe('')
    // the listener of a refused Connect is closed again
    expect(main.signInCancel).toHaveBeenCalledTimes(1)
    type(idField(), FAKE_CLIENT.id)
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([
      { redirect_port: catcher.port, client_id: 'not a client', client_secret: FAKE_CLIENT.secret },
      { redirect_port: catcher.port, client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret },
    ])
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
    expect(order).toEqual(['listen', 'connect', 'cancel', 'listen', 'connect', 'open', 'finish'])
  })

  it('connected: the projects post at once, All disables the others; Disconnect asks in place, then keeps the own client', async () => {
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
    expect(lines()).toEqual(['Not connected.', `Client ID: ${FAKE_CLIENT.id}`])
    expect(buttons()).toEqual(['Connect Google Drive', 'Replace the client'])
    await press('Replace the client')
    expect(lines()[0]).toBe('Not connected.')
    expect(labels()).toEqual(['Client ID', 'Client secret'])
    expect(secretField().value).toBe('')
    // a refused replacement keeps its fields, the ID as typed and the secret empty
    type(idField(), 'not a client')
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines().slice(0, 2)).toEqual(['That client ID doesn’t look right: it ends in .apps.googleusercontent.com.', 'Not connected.'])
    expect([idField().value, secretField().value]).toEqual(['not a client', ''])
  })

  it('needs_reconnect with the person’s own client, a refused sign-in and a failed revoke, in their own words', async () => {
    const r = rig()
    await connected(r)
    setSharedConnection(db!, { state: 'needs_reconnect' })
    const seen = await boot(r, { main: mainSide({ open: 'deny' }) })
    expect(lines()[0]).toBe('Google needs you to connect again. Copies wait until you do. If this happens every week, your Google setup is still in Testing: see the guide.')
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

  it('needs_reconnect with the built-in client: the sentence without Testing, and Connect again sends no client', async () => {
    const r = builtInRig()
    await connected(r, {})
    expect(r.shared.status().client).toEqual({ kind: 'built_in' })
    setSharedConnection(db!, { state: 'needs_reconnect' })
    const seen = await boot(r)
    expect(lines()[0]).toBe('Google needs you to connect again. Copies wait until you do.')
    await press('Connect again')
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    expect(posts(seen, 'connect')).toEqual([{ redirect_port: catcher.port }])
  })

  it('unreadable: its sentence, then the not-connected screen this build has', async () => {
    const first = rig()
    await connected(first)
    // the same sealed file, read where the Keychain can't open it
    const r = rig({ ...testVault(), open: () => { throw new Error('locked') } }, first.dir)
    expect(r.shared.state()).toBe('unreadable')
    await boot(r)
    expect(lines()).toEqual(['Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.', NO_CLIENT, HELP])
    expect(labels()).toEqual(['Client ID', 'Client secret'])
    expect(buttonLabelled('Connect Google Drive', section()!)).not.toBeNull()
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

  it('the help line names the guide and its section by their real headings', () => {
    const guide = readFileSync(`${process.cwd()}/docs/shared-location.md`, 'utf8').split('\n')
    const [title, section] = [...HELP.matchAll(/“([^”]+)”/g)].map((m) => m[1]!.replace(/’/g, "'")).slice(1)
    expect(guide[0]).toBe(`# ${title}`)
    expect(guide).toContain(`### ${section}`)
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

  it('Google refusing the client: its sentence names the Desktop app type', async () => {
    const r = builtInRig()
    fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })
    await boot(r)
    await press('Connect Google Drive')
    await until(() => body().querySelector('.shared-problem'), 'the sentence')
    expect(lines()[0]).toBe('Google didn’t accept the client. Check that its type is “Desktop app” and that the ID and secret are copied whole.')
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
      ['bad_client', 'Google didn’t accept the client. Check that its type is “Desktop app” and that the ID and secret are copied whole.'],
      ['denied', 'Sign-in was refused on Google’s page.'],
      ['expired', 'The sign-in ran out before it was finished. Connect again.'],
      ['blocked', 'Your Google account’s admin doesn’t allow this sign-in.'],
      ['no_lasting_signin', 'Google didn’t give a lasting sign-in. Try again.'],
      ['offline', 'Google couldn’t be reached. Check the internet connection, then try again.'],
      ['busy', 'Google asked to wait a little. Try again in a minute.'],
      ['no_client', 'Paste the client ID and secret first.'],
      ['bad_client_id', 'That client ID doesn’t look right: it ends in .apps.googleusercontent.com.'],
      ['bad_client_secret', 'That client secret doesn’t look right. Copy it again from Google Cloud.'],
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

  it('empties the client secret field as Connect is pressed, before the answer, and never fills it again, in the page, storage or a log', async () => {
    const logs = ['log', 'info', 'warn', 'debug'].map((name) => vi.spyOn(console, name as 'log'))
    const r = rig()
    await boot(r, { main: mainSide({ open: 'hold' }) })
    const everywhere = () => [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }),
      JSON.stringify(logs.flatMap((spy) => spy.mock.calls)), JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)].join('\n')
    const allValues = () => [...section()!.querySelectorAll<HTMLInputElement>('input')].map((input) => input.value)
    // a refusal: the fields come back, the secret empty
    const first = secretField()
    type(idField(), 'not a client')
    type(first, FAKE_CLIENT.secret)
    expect(first.value).toBe(FAKE_CLIENT.secret)
    tap(buttonLabelled('Connect Google Drive', section()!))
    expect(first.value).toBe('')
    await until(() => !section()!.querySelector('button:disabled'), 'the refusal')
    await settle()
    expect(lines()[0]).toBe('That client ID doesn’t look right: it ends in .apps.googleusercontent.com.')
    expect(secretField().value).toBe('')
    expect(allValues()).not.toContain(FAKE_CLIENT.secret)
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
    // the sign-in starts: the old field was emptied before the answer, and no field holds it after
    const second = secretField()
    type(idField(), FAKE_CLIENT.id)
    type(second, FAKE_CLIENT.secret)
    tap(buttonLabelled('Connect Google Drive', section()!))
    expect(second.value).toBe('')
    await until(() => !section()!.querySelector('button:disabled'), 'the browser')
    await settle()
    expect(lines()[0]).toBe(FINISH)
    expect(second.value).toBe('')
    expect(allValues()).toEqual([])
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
    await vi.advanceTimersByTimeAsync(3000)
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
  })

  it('takes a sentence about what was typed away when either field is edited, with focus, fields and values untouched; other sentences stay', async () => {
    const r = rig()
    const seen = await boot(r)
    const refused = 'That client ID doesn’t look right: it ends in .apps.googleusercontent.com.'
    type(idField(), 'not a client')
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe(refused)
    // one more character in the Client ID: the sentence goes, the same field keeps focus and its value
    const id = idField()
    const secret = secretField()
    id.focus()
    type(id, 'not a client!')
    expect(body().querySelector('.shared-problem')).toBeNull()
    expect(lines().some((line) => line === refused)).toBe(false)
    expect([idField() === id, secretField() === secret, document.activeElement === id, id.value]).toEqual([true, true, true, 'not a client!'])
    // a read that comes later does not bring it back
    await reread(seen)
    expect(body().querySelector('.shared-problem')).toBeNull()
    // pressing Connect again with another refusal says it again; the secret field's edit takes it away
    type(secretField(), FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe(refused)
    const again = secretField()
    again.focus()
    type(again, 'x')
    expect(body().querySelector('.shared-problem')).toBeNull()
    expect([secretField() === again, document.activeElement === again, again.value]).toEqual([true, true, 'x'])
    // a sentence about Google stays while the fields are edited
    rewrite = (answer) => ({ ...answer, problem: 'busy' })
    await reread(seen)
    expect(lines()[0]).toBe('Google asked to wait a little. Try again in a minute.')
    type(idField(), 'not a client?')
    expect(lines()[0]).toBe('Google asked to wait a little. Try again in a minute.')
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
