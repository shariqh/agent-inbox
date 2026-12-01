// @vitest-environment jsdom
// test/dom/shared-settings.test.ts — Settings → Shared location (public/shared-settings.js).
//
// Every status the page reads is the real route's answer: the real service (src/shared-location.ts)
// behind the real viewer, signed in against the loopback stand-in for Google (test/fake-google.ts)
// with the test vault, in scratch folders. The service's sign-in poll is injected, so it runs only
// when a test fires it; the page's own 3 s poll runs on the harness's fake clock.
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordSharedCards, setSharedConnection, setSharedFolders, takeSharedDayToken, updateSharedCopy, upsertBoard } from '../../src/store.js'
import { createSharedLocation, hubDay, type SharedLocation } from '../../src/shared-location.js'
import { googleDrive, testEndpoints } from '../../src/shared-google.js'
import { testVault, type Vault } from '../../src/shared-vault.js'
import { FAKE_CLIENT, startFakeGoogle, type FakeGoogle } from '../fake-google.js'
import { scratchDir } from '../scratch.js'
import { bootApp, buttonLabelled, click, freshDb, settle, type, useDomTest } from './harness.js'
import { SHARED_REASONS } from '../../public/shared-settings.js'

useDomTest()

const realFetch = globalThis.fetch
const GATE = 'c0ffee'.repeat(10) + 'abcd'
const FOUR = new Set(['GET /api/shared-location', 'POST /api/shared-location/connect', 'POST /api/shared-location/disconnect', 'POST /api/shared-location/projects'])
let fake: FakeGoogle
beforeAll(async () => { fake = await startFakeGoogle() })
afterAll(async () => { await fake.close() })
beforeEach(async () => { await realFetch(`${fake.url}/_reset`, { method: 'POST' }) })

let db: Database.Database | null = null
// what a test makes the page read instead of the status route's own body, which it is applied to
let rewrite: ((answer: Record<string, unknown>) => Record<string, unknown>) | null = null
afterEach(() => {
  db?.close()
  db = null
  rewrite = null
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

interface Rig { shared: SharedLocation; dir: string; poll(): Promise<void> }
/** A real service; `dir` given, a second one on the same database and sealed file. */
function rig(vault: Vault = testVault(), dir?: string): Rig {
  if (dir === undefined) db = freshDb()
  const timers: Array<{ fn: () => void; live: boolean }> = []
  const at = dir ?? scratchDir('shared-ui-dom-')
  const shared = createSharedLocation({
    db: db!, dir: at, vault, provider: googleDrive(testEndpoints(fake.url), realFetch), endpoints: 'test',
    schedule: (fn) => {
      const timer = { fn, live: true }
      timers.push(timer)
      return { cancel: () => { timer.live = false } }
    },
  })
  return {
    shared,
    dir: at,
    async poll() {
      const timer = timers.find((t) => t.live)!
      timer.live = false
      const was = shared.state()
      timer.fn()
      await until(() => shared.state() !== was || shared.status().problem !== null || timers.some((t) => t.live), 'the sign-in poll')
    },
  }
}

async function connected(r: Rig): Promise<void> {
  await r.shared.connect({ client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret })
  fake.approve(r.shared.status().code!.user_code)
  await r.poll()
  expect(r.shared.state()).toBe('connected')
}

interface Seen { method: string; path: string; gate: string | null; body: string | null }
async function boot(r: Rig, { gate = true, paired = false }: { gate?: boolean; paired?: boolean } = {}) {
  const seen: Seen[] = []
  if (gate) Object.defineProperty(window, 'agentInboxShared', { configurable: true, value: { gate: vi.fn(async () => GATE) } })
  if (paired) {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true, value: { connection: async () => ({ mode: 'hub', label: 'MBP', state: 'online', version: null }), onConnection: () => () => {} },
    })
  }
  await bootApp(db!, {
    viewer: paired ? { shared: r.shared, sharedPaired: true } : { shared: r.shared, sharedGate: GATE },
    interceptFetch: async (input, init, next) => {
      const url = new URL(String(input), 'http://127.0.0.1')
      seen.push({ method: init?.method ?? 'GET', path: url.pathname, gate: new Headers(init?.headers).get('x-agent-inbox-shared'), body: typeof init?.body === 'string' ? init.body : null })
      if (rewrite === null || (init?.method ?? 'GET') !== 'GET' || url.pathname !== '/api/shared-location') return next()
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
const lines = () => [...body().querySelectorAll('p')].map((p) => p.textContent)
const press = async (label: string) => {
  click(buttonLabelled(label, section()!))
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
    const r = rig()
    await boot(r)
    const s = section()!
    const above = [...s.children].slice(0, 2)
    expect(above.map((el) => el.textContent)).toEqual(['Shared location', 'Copies the documents and pictures your cards name to your own Google Drive, so they open on any device.'])
    const what = s.querySelector('details')!
    expect(s.children[2]).toBe(what)
    expect(what.open).toBe(false)
    expect(what.querySelector('summary')!.textContent).toBe('What is copied')
    expect(what.querySelector('p')!.textContent).toBe('Only files that an open card of a ticked project names, in that project’s folder, in Downloads, Desktop or Documents, or in a temp folder. Documents and pictures up to 25 MB. They go to a folder named Agent Inbox in your Drive, one folder per project. Agent Inbox can only see the folders and files it makes.')
    expect(s.textContent).not.toContain('Kind: Google Drive')
    click(what.querySelector('summary'))
    what.open = true
    await press('Connect Google Drive')
    expect([...s.children].slice(0, 3)).toEqual([...above, what])
    expect(above.map((el) => el.isConnected)).toEqual([true, true])
    expect(what.open).toBe(true)
  })

  it('sends the gate secret on the four routes only, and never puts it in the page, storage or a log', async () => {
    const logs = ['log', 'info', 'warn', 'debug'].map((name) => vi.spyOn(console, name as 'log'))
    const r = rig()
    insertItem(db!, { project: 'alpha', agent: 'claude', stream: 'main', kind: 'question', title: 'Ship it?' })
    const seen = await boot(r)
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    fake.approve(r.shared.status().code!.user_code)
    await r.poll()
    await vi.advanceTimersByTimeAsync(3000)
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    click(document.getElementById('shared-all'))
    await until(() => posts(seen, 'projects').length === 1, 'the projects POST')
    await settle()
    await press('Disconnect')
    await press('Disconnect')
    const routes = seen.map((s) => `${s.method} ${s.path}`)
    expect(new Set(routes.filter((route) => FOUR.has(route))).size).toBe(4)
    for (const s of seen) expect(s.gate, `${s.method} ${s.path}`).toBe(FOUR.has(`${s.method} ${s.path}`) ? GATE : null)
    // the copies' links are read by the poll, with no secret
    expect(seen.some((s) => s.path === '/api/shared-location/files')).toBe(true)
    const everywhere = [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), location.href,
      JSON.stringify(logs.flatMap((spy) => spy.mock.calls)), JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)].join('\n')
    expect(everywhere).not.toContain(GATE)
  })

  it('no client: the two fields and the help; Connect sends them once, the secret field never fills again; then the code, until approved', async () => {
    const r = rig()
    const seen = await boot(r)
    expect(lines()).toEqual(['Make a Google client of the type “TVs and Limited Input devices” and paste its two values here. The steps are in Agent Inbox’s guide, “Shared location”.'])
    expect([...body().querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Client ID', 'Client secret'])
    expect((document.getElementById('shared-client-id') as HTMLInputElement).type).toBe('text')
    expect((document.getElementById('shared-client-secret') as HTMLInputElement).type).toBe('password')
    type(document.getElementById('shared-client-id') as HTMLInputElement, 'not a client')
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('That client ID doesn’t look right: it ends in .apps.googleusercontent.com.')
    expect((document.getElementById('shared-client-id') as HTMLInputElement).value).toBe('not a client')
    expect((document.getElementById('shared-client-secret') as HTMLInputElement).value).toBe('')
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(posts(seen, 'connect')).toEqual([{ client_id: 'not a client', client_secret: FAKE_CLIENT.secret }, { client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret }])
    const code = r.shared.status().code!
    expect(lines()).toEqual(['On any device, open this address and enter the code:', code.address, code.user_code, `The code works until ${clock(code.expires_at)}.`])
    const open = [...section()!.querySelectorAll('a')]
    expect(open.map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel, a.dataset.linkKind])).toEqual([['Open the address', code.address, '_blank', 'noopener noreferrer', 'web']])
    expect(buttonLabelled('Cancel', section()!)).not.toBeNull()
    expect(section()!.querySelector('input')).toBeNull()

    // the status every 3 s while a code waits and Settings is open, and not while it is closed
    const reads = () => seen.filter((s) => s.method === 'GET' && s.path === '/api/shared-location').length
    let before = reads()
    await vi.advanceTimersByTimeAsync(3000)
    expect(reads()).toBe(before + 1)
    click(document.getElementById('gear'))
    await settle()
    before = reads()
    await vi.advanceTimersByTimeAsync(9000)
    expect(reads()).toBe(before)
    fake.approve(code.user_code)
    await r.poll()
    click(document.getElementById('gear'))
    await until(() => lines().includes('Connected as owner@example.com'), 'connected')
    before = reads()
    await vi.advanceTimersByTimeAsync(9000)
    expect(reads()).toBe(before)
  })

  it('connected: the projects post at once, All disables the others; Disconnect asks in place, then keeps the client', async () => {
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
    click(section()!.querySelector('#shared-project-1'))
    await until(() => posts(seen, 'projects').length === 1, 'the first projects POST')
    await settle()
    click(document.getElementById('shared-all'))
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
    await press('Replace the client')
    expect(lines()[0]).toBe('Not connected.')
    expect([...body().querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Client ID', 'Client secret'])
    expect((document.getElementById('shared-client-secret') as HTMLInputElement).value).toBe('')
    // a refused replacement keeps its fields, the ID as typed and the secret empty
    type(document.getElementById('shared-client-id') as HTMLInputElement, 'not a client')
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines().slice(0, 2)).toEqual(['That client ID doesn’t look right: it ends in .apps.googleusercontent.com.', 'Not connected.'])
    expect([(document.getElementById('shared-client-id') as HTMLInputElement).value, (document.getElementById('shared-client-secret') as HTMLInputElement).value]).toEqual(['not a client', ''])
  })

  it('needs_reconnect, unreadable, a refused sign-in and a failed revoke, in their own words', async () => {
    const r = rig()
    await connected(r)
    setSharedConnection(db!, { state: 'needs_reconnect' })
    const seen = await boot(r)
    expect(lines()[0]).toBe('Google needs you to connect again. Copies wait until you do. If this happens every week, your Google setup is still in Testing: see the guide.')
    expect(section()!.querySelector('#shared-all')).not.toBeNull()
    await press('Connect again')
    expect(posts(seen, 'connect')).toEqual([{}])
    fake.deny(r.shared.status().code!.user_code)
    await r.poll()
    await vi.advanceTimersByTimeAsync(3000)
    await until(() => lines()[0] === 'Sign-in was refused on Google’s page.', 'the refusal')
    fake.fail({ route: 'revoke', count: 1, status: 503 })
    await press('Disconnect')
    await press('Disconnect')
    expect(lines()[0]).toBe('Disconnected here, but Google couldn’t be told. Remove Agent Inbox at myaccount.google.com → Security → Third-party access.')
  })

  it('unreadable: its sentence, the two fields and Connect', async () => {
    const first = rig()
    await connected(first)
    // the same sealed file, read where the Keychain can't open it
    const r = rig({ ...testVault(), open: () => { throw new Error('locked') } }, first.dir)
    expect(r.shared.state()).toBe('unreadable')
    await boot(r)
    expect(lines()).toEqual([
      'Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.',
      'Make a Google client of the type “TVs and Limited Input devices” and paste its two values here. The steps are in Agent Inbox’s guide, “Shared location”.',
    ])
    expect([...body().querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Client ID', 'Client secret'])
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

  it('on a paired Mac: its heading and second line, no gate asked or sent, and the setup runs through the pairing', async () => {
    const r = rig()
    const seen = await boot(r, { paired: true })
    expect([...section()!.children].slice(0, 3).map((el) => el.textContent)).toEqual([
      'Shared location for MBP',
      'Copies the documents and pictures your cards name to your own Google Drive, so they open on any device.',
      'Set up once for this Inbox. It works from every Mac that opens it.',
    ])
    expect((window as unknown as { agentInboxShared: { gate: ReturnType<typeof vi.fn> } }).agentInboxShared.gate).not.toHaveBeenCalled()
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('On any device, open this address and enter the code:')
    expect(seen.filter((s) => s.gate !== null)).toEqual([])
    expect(document.getElementById('hub-settings-note')!.textContent).toBe('Other settings for this Inbox are changed on MBP itself.')
  })
})

describe('Settings → Shared location: what each control and word says', () => {
  const MINUTES = (n: number) => Date.now() + n * 60_000

  it('Cancel on the waiting screen stops the sign-in: it posts disconnect, sends no second connect, and shows the two fields again', async () => {
    const r = rig()
    const seen = await boot(r)
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(lines()[0]).toBe('On any device, open this address and enter the code:')
    expect(r.shared.state()).toBe('waiting')
    await press('Cancel')
    expect(posts(seen, 'disconnect')).toEqual([{}])
    expect(posts(seen, 'connect')).toHaveLength(1)
    expect(r.shared.state()).toBe('disconnected')
    expect(lines()).toEqual(['Make a Google client of the type “TVs and Limited Input devices” and paste its two values here. The steps are in Agent Inbox’s guide, “Shared location”.'])
    expect([...body().querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Client ID', 'Client secret'])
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
      ['bad_client', 'Google didn’t accept the client. Check that its type is “TVs and Limited Input devices” and that the ID and secret are copied whole.'],
      ['denied', 'Sign-in was refused on Google’s page.'],
      ['expired', 'The code ran out before it was used. Connect again for a new one.'],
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
    await boot(r)
    const secretField = () => document.getElementById('shared-client-secret') as HTMLInputElement
    const everywhere = () => [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }),
      JSON.stringify(logs.flatMap((spy) => spy.mock.calls)), JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)].join('\n')
    const allValues = () => [...section()!.querySelectorAll<HTMLInputElement>('input')].map((input) => input.value)
    // a refusal: the fields come back, the secret empty
    const first = secretField()
    type(document.getElementById('shared-client-id') as HTMLInputElement, 'not a client')
    type(first, FAKE_CLIENT.secret)
    expect(first.value).toBe(FAKE_CLIENT.secret)
    click(buttonLabelled('Connect Google Drive', section()!))
    expect(first.value).toBe('')
    await until(() => !section()!.querySelector('button:disabled'), 'the refusal')
    await settle()
    expect(lines()[0]).toBe('That client ID doesn’t look right: it ends in .apps.googleusercontent.com.')
    expect(secretField().value).toBe('')
    expect(allValues()).not.toContain(FAKE_CLIENT.secret)
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
    // the sign-in starts: the old field was emptied before the answer, and no field holds it after
    const second = secretField()
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(second, FAKE_CLIENT.secret)
    click(buttonLabelled('Connect Google Drive', section()!))
    expect(second.value).toBe('')
    await until(() => !section()!.querySelector('button:disabled'), 'the code')
    await settle()
    expect(lines()[0]).toBe('On any device, open this address and enter the code:')
    expect(second.value).toBe('')
    expect(allValues()).toEqual([])
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
    await vi.advanceTimersByTimeAsync(3000)
    expect(everywhere()).not.toContain(FAKE_CLIENT.secret)
  })

  it('takes a sentence about what was typed away when either field is edited, with focus, fields and values untouched; other sentences stay', async () => {
    const r = rig()
    const seen = await boot(r)
    const idField = () => document.getElementById('shared-client-id') as HTMLInputElement
    const secretField = () => document.getElementById('shared-client-secret') as HTMLInputElement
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

  it('shows a code with markup as text', async () => {
    rewrite = (answer) => (answer.code === null ? answer : { ...answer, code: { ...(answer.code as object), user_code: '<b>ABCD</b>' } })
    const r = rig()
    await boot(r)
    type(document.getElementById('shared-client-id') as HTMLInputElement, FAKE_CLIENT.id)
    type(document.getElementById('shared-client-secret') as HTMLInputElement, FAKE_CLIENT.secret)
    await press('Connect Google Drive')
    expect(section()!.querySelector('.shared-code')!.textContent).toBe('<b>ABCD</b>')
    expect(section()!.querySelectorAll('b')).toHaveLength(0)
  })

  // the status route gives neither of the next two answers; the page must not look broken if one ever came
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

  it('draws a waiting status with no code as not connected', async () => {
    const r = rig()
    await connected(r)
    const waiting = await drawn(() => ({ ...r.shared.status(), state: 'waiting', code: null }))
    expect(waiting.text()).toEqual(['Not connected.'])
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
