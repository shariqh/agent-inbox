// The hub's page in this app's window (#617, PR 3b; design
// docs/superpowers/specs/2026-11-17-remote-inbox-design.md §3.3): electron/hub-view.cjs shows the
// connected hub's own page in a sealed-off WebContentsView, with its own partition and preload, a
// direct connection, the device header added by main alone, and none of this app's privileges.
//
// Nothing here starts Electron: the window, the view, its webContents and the session are fakes
// that record what was called, in order. The connect controller is a fake for the view's states,
// and the real one (with fake Tailscale, fetch and safeStorage) for the IPC answers. Values are
// synthetic: `hub.example.ts.net`, `owner@example.com`, `laptop`.
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import hubViewModule from '../electron/hub-view.cjs'
import remoteConnect from '../electron/remote-connect.cjs'
import deskOpenModule from '../electron/desk-open.cjs'
import sharedAsksWatchModule from '../electron/shared-asks-watch.cjs'
import { joinedProject, joinProject, openSharedLocal, recordSharedAsk, sharedAsk } from '../src/shared-local.js'
import { openDb } from '../src/store.js'
import { cliExists, fakeTailscale } from './remote-entry-fixtures.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const {
  ALL_DESK_CHANNELS, CONNECT_CHANNELS, DESK_CHANNELS, HUB_STRIP_HEIGHT, allLandHash, allowNavigation, insetFor, zoomMenuItems, allowPermission, createHubView, deskConnection, hubMenuItems, mayOpenExternally,
  openSettings, partitionFor, pressStart, registerHubIpc, sendHeaders, trustedDeskSender, watchOnline, windowTitle,
} = hubViewModule
const { createRemoteConnect } = remoteConnect
const { createDeskOpen } = deskOpenModule

afterEach(() => removeScratchDirs())

const HOST = 'hub.example.ts.net'
const ORIGIN = `https://${HOST}`
const ID = '0123abcd'
const SECRET = 'q7Rk2mVx9LpZt4WcYb8NsDf3HjGu6EaQo1XiKvTn0yM'
const OFFLINE_FILE = join(import.meta.dirname, '..', 'electron', 'remote-offline.html')
const OFFLINE_URL = pathToFileURL(OFFLINE_FILE).href
const PRELOAD = join(import.meta.dirname, '..', 'electron', 'remote-preload.cjs')

/** A deviceHeaderFor with the real decision's shape: the secret only for an https URL on the hub's origin. */
const fakeHeaderFor = (url: unknown) => {
  try {
    const parsed = new URL(String(url))
    return parsed.protocol === 'https:' && parsed.origin === ORIGIN && parsed.username === '' ? SECRET : null
  } catch {
    return null
  }
}

// ── the pure rules ───────────────────────────────────────────────────────────────

describe('partitionFor', () => {
  it('names a persistent partition per hub', () => {
    expect(partitionFor(ID)).toBe('persist:hub-0123abcd')
  })

  it.each(['0123ABCD', '0123abc', '0123abcde', '../hub', 'persist:x', '', 42, null, undefined, {}])('throws for %j', (id) => {
    expect(() => partitionFor(id)).toThrow()
  })
})

describe('sendHeaders: the device header comes only from deviceHeaderFor', () => {
  const PAGE_SET = [['X-Agent-Inbox-Device', 'from-the-page'], ['x-agent-inbox-device', 'lower'], ['X-AGENT-INBOX-DEVICE', 'upper']] as const

  it.each(PAGE_SET)('removes a page-set %s and adds the secret for the hub origin', (name, value) => {
    const headers = sendHeaders({ url: `${ORIGIN}/api/items`, requestHeaders: { Accept: 'application/json', [name]: value } }, fakeHeaderFor)
    expect(headers).toEqual({ Accept: 'application/json', 'X-Agent-Inbox-Device': SECRET })
  })

  it('removes all three spellings at once', () => {
    const requestHeaders = Object.fromEntries(PAGE_SET)
    expect(sendHeaders({ url: `${ORIGIN}/`, requestHeaders }, fakeHeaderFor)).toEqual({ 'X-Agent-Inbox-Device': SECRET })
  })

  it.each([
    ['a sub-resource on the hub', `${ORIGIN}/static/app.js`, SECRET],
    ['a WebSocket to the hub', `wss://${HOST}/live`, null],
    ['a redirect target on another origin', 'https://elsewhere.example.com/landing', null],
    ['a blob: URL', `blob:${ORIGIN}/0f0f-11`, null],
    ['a file: URL', OFFLINE_URL, null],
    ['plain http to the hub', `http://${HOST}/api/items`, null],
  ])('for %s, removes the page-set headers and sends %s', (_label, url, expected) => {
    const headers = sendHeaders({ url, requestHeaders: { 'X-Agent-Inbox-Device': 'page', 'x-agent-inbox-device': 'page2', Cookie: 'c=1' } }, fakeHeaderFor)
    expect(headers).toEqual(expected === null ? { Cookie: 'c=1' } : { Cookie: 'c=1', 'X-Agent-Inbox-Device': expected })
  })

  it('asks deviceHeaderFor with the request URL exactly, and adds nothing it does not answer', () => {
    const asked: unknown[] = []
    const none = (url: unknown) => { asked.push(url); return null }
    expect(sendHeaders({ url: `${ORIGIN}/api/items`, requestHeaders: { 'X-Agent-Inbox-Device': SECRET } }, none)).toEqual({})
    expect(asked).toEqual([`${ORIGIN}/api/items`])
    for (const answer of ['', 42, undefined, { value: SECRET }]) {
      expect(sendHeaders({ url: `${ORIGIN}/`, requestHeaders: {} }, () => answer as never)).toEqual({})
    }
  })

  it('sends no header when deviceHeaderFor throws', () => {
    expect(sendHeaders({ url: `${ORIGIN}/`, requestHeaders: { 'x-agent-inbox-device': 'p' } }, () => { throw new Error('boom') })).toEqual({})
  })

  it('copes with no headers at all', () => {
    expect(sendHeaders({ url: `${ORIGIN}/` }, fakeHeaderFor)).toEqual({ 'X-Agent-Inbox-Device': SECRET })
    expect(sendHeaders(null, fakeHeaderFor)).toEqual({})
  })
})

describe('allowNavigation', () => {
  it.each([`${ORIGIN}/`, `${ORIGIN}`, `${ORIGIN}/?item=x#focus`, `${ORIGIN}:443/api`, 'https://HUB.Example.ts.net/x'])('allows %s', (url) => {
    expect(allowNavigation(url, ORIGIN, OFFLINE_URL)).toBe(true)
  })

  it('allows the offline file at its exact URL', () => {
    expect(allowNavigation(OFFLINE_URL, ORIGIN, OFFLINE_URL)).toBe(true)
  })

  // the forms test/remote-connect.test.ts lists for deviceHeaderFor
  it.each([
    ['http:', `http://${HOST}/api/items`],
    ['another port', `https://${HOST}:8443/api/items`],
    ['port 80', `https://${HOST}:80/`],
    ['a sub-domain', `https://a.${HOST}/`],
    ['the name as a prefix', `https://${HOST}.evil.example/`],
    ['the name as a suffix', `https://evil${HOST}/`],
    ['a look-alike with a dash', 'https://hub-example-ts.ts.net/'],
    ['another peer', 'https://exit-1.example.ts.net/'],
    ['user info', `https://owner@${HOST}/`],
    ['a user and password', `https://owner:pw@${HOST}/`],
    ['an empty user and password', `https://:@${HOST}/`],
    ['user info written with a backslash', `https:\\@${HOST}/`],
    ['a trailing dot', `https://${HOST}./`],
    ['ws:', `wss://${HOST}/`],
    ['a blob URL', `blob:${ORIGIN}/0f0f`],
    ['a data URL', 'data:text/html,hi'],
    ['not a URL', 'hub.example.ts.net/api'],
    ['empty', ''],
    ['javascript:', 'javascript:alert(1)'],
    ['the local viewer', 'http://127.0.0.1:4319/'],
    ['another file', pathToFileURL(join(import.meta.dirname, '..', 'public', 'index.html')).href],
    ['the offline file with a query', `${OFFLINE_URL}?x=1`],
    ['the offline file with a fragment', `${OFFLINE_URL}#x`],
    ['about:blank', 'about:blank'],
  ])('refuses %s', (_label, url) => {
    expect(allowNavigation(url, ORIGIN, OFFLINE_URL)).toBe(false)
  })

  it.each([undefined, null, 42, {}, new URL(`${ORIGIN}/`)])('refuses the non-string %j', (url) => {
    expect(allowNavigation(url, ORIGIN, OFFLINE_URL)).toBe(false)
  })

  it('refuses everything without a hub origin', () => {
    expect(allowNavigation(`${ORIGIN}/`, null, OFFLINE_URL)).toBe(false)
    expect(allowNavigation(OFFLINE_URL, null, OFFLINE_URL)).toBe(true)
    expect(allowNavigation(OFFLINE_URL, ORIGIN, null)).toBe(false)
  })
})

describe('allowPermission', () => {
  it('allows only clipboard-sanitized-write for the hub origin’s top frame', () => {
    expect(allowPermission('clipboard-sanitized-write', `${ORIGIN}/`, ORIGIN, true)).toBe(true)
    expect(allowPermission('clipboard-sanitized-write', ORIGIN, ORIGIN, true)).toBe(true)
  })

  it.each([
    ['a sub-frame', 'clipboard-sanitized-write', `${ORIGIN}/`, true, false],
    ['an unknown frame', 'clipboard-sanitized-write', `${ORIGIN}/`, true, undefined],
    ['another origin', 'clipboard-sanitized-write', 'https://elsewhere.example.com/', true, true],
    ['the offline file', 'clipboard-sanitized-write', OFFLINE_URL, true, true],
    ['no URL', 'clipboard-sanitized-write', undefined, true, true],
    ['clipboard-read', 'clipboard-read', `${ORIGIN}/`, true, true],
    ['notifications', 'notifications', `${ORIGIN}/`, true, true],
    ['media', 'media', `${ORIGIN}/`, true, true],
    ['geolocation', 'geolocation', `${ORIGIN}/`, true, true],
    ['openExternal', 'openExternal', `${ORIGIN}/`, true, true],
    ['fileSystem', 'fileSystem', `${ORIGIN}/`, true, true],
  ])('refuses %s', (_label, permission, url, _hub, mainFrame) => {
    expect(allowPermission(permission, url, ORIGIN, mainFrame)).toBe(false)
  })
})

describe('mayOpenExternally', () => {
  const at = 1_000_000
  it('allows a focused view with input under 5 seconds old', () => {
    expect(mayOpenExternally({ focused: true, lastInputAt: at, now: at })).toBe(true)
    expect(mayOpenExternally({ focused: true, lastInputAt: at, now: at + 4_999 })).toBe(true)
  })

  it.each([
    ['input 5 seconds old', { focused: true, lastInputAt: at, now: at + 5_000 }],
    ['no focus', { focused: false, lastInputAt: at, now: at + 1 }],
    ['focus that is not true', { focused: 1, lastInputAt: at, now: at + 1 }],
    ['no input yet', { focused: true, lastInputAt: null, now: at }],
    ['input from the future', { focused: true, lastInputAt: at + 10, now: at }],
    ['a clock that is not a number', { focused: true, lastInputAt: at, now: Number.NaN }],
  ])('refuses %s', (_label, input) => {
    expect(mayOpenExternally(input)).toBe(false)
  })
})

describe('deskConnection, windowTitle and the menu pair', () => {
  const hub = { mode: 'hub' as const, id: ID, label: 'studio', state: 'online' as const, reason: null, version: '2.12.0' }

  it('gives the hub view the label, state and version only', () => {
    expect(deskConnection(hub)).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' })
    expect(deskConnection({ ...hub, state: 'refused', reason: 'node_changed', version: null })).toEqual({ mode: 'hub', label: 'studio', state: 'refused', version: null })
    expect(deskConnection({ mode: 'local' })).toBeNull()
    expect(deskConnection({ ...hub, state: 'gone' })).toBeNull()
    expect(deskConnection(null)).toBeNull()
  })

  it('names the hub in the window title only while its view is on top', () => {
    expect(windowTitle(hub, ID)).toBe('Agent Inbox — studio')
    expect(windowTitle(hub, null)).toBe('Agent Inbox')
    expect(windowTitle(hub, 'ffffffff')).toBe('Agent Inbox')
    expect(windowTitle({ mode: 'local' }, ID)).toBe('Agent Inbox')
    expect(windowTitle(null, null)).toBe('Agent Inbox')
  })

  it('offers This Mac and the hub as a radio pair only while a hub exists', () => {
    const show = vi.fn()
    expect(hubMenuItems({ connection: { mode: 'local' }, showing: null, show })).toEqual([])
    expect(hubMenuItems({ connection: null, showing: null, show })).toEqual([])
    const items = hubMenuItems({ connection: hub, showing: ID, show })
    expect(items.map(({ label, type, checked }) => ({ label, type, checked }))).toEqual([
      { label: 'This Mac', type: 'radio', checked: false },
      { label: 'studio', type: 'radio', checked: true },
    ])
    items[0]!.click()
    items[1]!.click()
    expect(show.mock.calls).toEqual([[null], [ID]])
    expect(hubMenuItems({ connection: hub, showing: null, show }).map((item) => item.checked)).toEqual([true, false])
  })

  // #787 Task 7.2: main offers All as the View menu's third radio
  it('offers three radios', () => {
    const show = vi.fn()
    const showAll = vi.fn()
    for (const [mode, showing] of [['this', null], ['hub', ID], ['all', null]] as const) {
      for (const allAvailable of [true, false]) {
        const items = hubMenuItems({ connection: hub, showing, mode, allAvailable, show, showAll, offerAll: true })
        expect(items.map(({ label, type, checked, enabled }) => ({ label, type, checked, enabled })), `${mode} ${allAvailable}`).toEqual([
          { label: 'This Mac', type: 'radio', checked: mode === 'this', enabled: undefined },
          { label: 'studio', type: 'radio', checked: mode === 'hub', enabled: undefined },
          { label: 'All', type: 'radio', checked: mode === 'all', enabled: allAvailable },
        ])
      }
    }
    expect(hubMenuItems({ connection: null, showing: null, mode: 'all', allAvailable: true, show, showAll, offerAll: true })).toEqual([])
  })

  it('All’s click is the person’s choice', () => {
    const show = vi.fn()
    const showAll = vi.fn()
    const items = hubMenuItems({ connection: hub, showing: null, mode: 'this', allAvailable: true, show, showAll, offerAll: true })
    items[2]!.click()
    expect(showAll).toHaveBeenCalledTimes(1)
    expect(show).not.toHaveBeenCalled()
    items[0]!.click()
    items[1]!.click()
    expect(show.mock.calls).toEqual([[null], [ID]])
  })
})

describe('watchOnline', () => {
  it('kicks once when the network comes back, read every 10 seconds', () => {
    const ticks: Array<() => void> = []
    let online = true
    const onBack = vi.fn()
    const every = vi.fn((fn: () => void, _ms: number) => { ticks.push(fn); return { unref() {} } })
    watchOnline({ isOnline: () => online, onBack, setInterval: every })
    expect(every.mock.calls[0]![1]).toBe(10_000)
    const tick = () => ticks[0]!()
    tick()
    expect(onBack).not.toHaveBeenCalled()
    online = false
    tick()
    tick()
    expect(onBack).not.toHaveBeenCalled()
    online = true
    tick()
    expect(onBack).toHaveBeenCalledTimes(1)
    tick()
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('treats a read that throws as no change', () => {
    const ticks: Array<() => void> = []
    let state: boolean | 'throw' = false
    const onBack = vi.fn()
    watchOnline({ isOnline: () => { if (state === 'throw') throw new Error('x'); return state }, onBack, setInterval: (fn: () => void) => { ticks.push(fn); return null } })
    state = 'throw'
    ticks[0]!()
    expect(onBack).not.toHaveBeenCalled()
    state = true
    ticks[0]!()
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})

// ── fake Electron ────────────────────────────────────────────────────────────────

type Log = string[]

class FakeContents extends EventEmitter {
  static next = 100
  id = FakeContents.next++
  url = ''
  focused = false
  destroyed = false
  sent: unknown[][] = []
  loads: string[] = []
  reloads = 0
  windowOpen: ((details: { url: string }) => { action: string }) | null = null
  constructor(readonly log: Log) { super() }
  loadURL(url: string) {
    this.log.push(`load ${url}`)
    this.loads.push(url)
    this.url = url
    return Promise.resolve()
  }
  reloadIgnoringCache() { this.reloads += 1; this.log.push('reload') }
  isFocused() { return this.focused }
  focus() { this.log.push(`focus ${this.id}`) }
  devtoolsClosed = 0
  close() { this.destroyed = true; this.log.push('close'); this.emit('destroyed') }
  closeDevTools() { this.devtoolsClosed += 1 }
  isDestroyed() { return this.destroyed }
  send(...args: unknown[]) { this.sent.push(args) }
  getURL() { return this.url }
  setWindowOpenHandler(fn: (details: { url: string }) => { action: string }) { this.windowOpen = fn }
  // the local page's zoom (#617 PR 3c): the view's inset follows it
  zoomLevel = 0
  getZoomLevel() { return this.zoomLevel }
  setZoomLevel(level: number) { this.zoomLevel = level }
  getZoomFactor() { return 1.2 ** this.zoomLevel }
  // #617 PR 4a: a notification click lands inside the hub's page
  scripts: string[] = []
  executeJavaScript(code: string) { this.scripts.push(code); return Promise.resolve() }
}

class FakeSession {
  proxy: unknown = null
  beforeSend: ((details: unknown, callback: (response: unknown) => void) => void) | null = null
  request: ((wc: unknown, permission: string, callback: (ok: boolean) => void, details: unknown) => void) | null = null
  check: ((wc: unknown, permission: string, origin: string, details: unknown) => boolean) | null = null
  device: ((details: unknown) => boolean) | null = null
  downloads: Array<(event: unknown, item: unknown) => void> = []
  cleared = 0
  cacheCleared = 0
  flushed = 0
  constructor(readonly name: string, readonly log: Log) {}
  async setProxy(config: unknown) {
    this.log.push('setProxy')
    // a later turn, as Chromium answers: a load that does not wait for it would go first
    await new Promise((resolve) => setImmediate(resolve))
    this.proxy = config
    this.log.push('setProxy done')
  }
  received: ((details: unknown, callback: (response: unknown) => void) => void) | null = null
  webRequest = {
    onBeforeSendHeaders: (...args: unknown[]) => {
      this.log.push(`onBeforeSendHeaders/${args.length}`)
      this.beforeSend = args[args.length - 1] as never
    },
    onHeadersReceived: (...args: unknown[]) => {
      this.log.push(`onHeadersReceived/${args.length}`)
      this.received = args[args.length - 1] as never
    },
  }
  setPermissionRequestHandler(fn: never) { this.log.push('permission request'); this.request = fn }
  setPermissionCheckHandler(fn: never) { this.log.push('permission check'); this.check = fn }
  setDevicePermissionHandler(fn: never) { this.log.push('device permission'); this.device = fn }
  on(event: string, fn: never) { this.log.push(`session on ${event}`); if (event === 'will-download') this.downloads.push(fn) }
  clearOptions: unknown[] = []
  // how clearData settles: at once by default; a test may hold it
  clearing: () => Promise<void> = async () => {}
  async clearStorageData() { this.log.push(`clearStorageData ${this.name}`) }
  async clearCache() { this.cacheCleared += 1 }
  clearData(...options: unknown[]) {
    this.cleared += 1
    this.clearOptions.push(options)
    this.log.push(`clearData ${this.name}`)
    return this.clearing()
  }
  flushStorageData() { this.flushed += 1; this.log.push(`flush ${this.name}`) }
}

function fakeElectron() {
  const log: Log = []
  const sessions = new Map<string, FakeSession>()
  const session = {
    fromPartition(name: string) {
      let s = sessions.get(name)
      if (!s) { s = new FakeSession(name, log); sessions.set(name, s) }
      return s
    },
  }
  const views: FakeView[] = []
  class FakeView {
    webContents: FakeContents
    bounds: unknown = null
    visible = true
    constructor(readonly options: { webPreferences: Record<string, unknown> }) {
      log.push('view created')
      this.webContents = new FakeContents(log)
      views.push(this)
    }
    setBounds(bounds: unknown) { this.bounds = bounds }
    background: string | null = null
    setBackgroundColor(color: string) { this.background = color; log.push(`background ${color}`) }
    setVisible(visible: boolean) { this.visible = visible; log.push(`visible ${visible}`) }
  }
  const local = new FakeContents(log)
  const window = Object.assign(new EventEmitter(), {
    webContents: local,
    size: [1200, 800] as [number, number],
    children: [] as unknown[],
    contentView: {
      addChildView: (view: unknown) => { window.children.push(view); log.push('add view') },
      removeChildView: (view: unknown) => { window.children = window.children.filter((v) => v !== view); log.push('remove view') },
    },
    getContentSize: () => window.size,
    isDestroyed: () => false,
  })
  return { log, session, sessions, views, WebContentsView: FakeView, window, local }
}

type Conn = { mode: 'local' } | { mode: 'hub'; id: string; label: string; state: 'online' | 'retrying' | 'refused'; reason: string | null; version: string | null }

function fakeConnect(origin = ORIGIN) {
  let current: Conn = { mode: 'local' }
  const listeners = new Set<(c: Conn) => void>()
  const kicks: number[] = []
  // what view() reads from the store: by default the hub the connection names; a test may set another, a problem, or hold the read
  const store: { stored?: string | null; problem: string | null; hold: Promise<void> | null } = { problem: null, hold: null }
  return {
    store,
    connection: () => ({ ...current }),
    onConnection(callback: (c: Conn) => void) { listeners.add(callback); return () => listeners.delete(callback) },
    view: async () => {
      if (store.hold) await store.hold
      const id = store.stored !== undefined ? store.stored : current.mode === 'hub' ? current.id : null
      return {
        available: true, keychain: true, problem: store.problem,
        hub: id === null ? null : { id, label: 'studio', origin, machine: 'studio', state: null, reason: null },
      }
    },
    deviceHeaderFor: vi.fn((url: unknown): string | null => fakeHeaderFor(url)),
    kick: vi.fn(async () => { kicks.push(1); return { ok: true } }),
    set(next: Conn) {
      current = next
      for (const listener of [...listeners]) listener({ ...next })
    },
  }
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

const hubState = (state: 'online' | 'retrying' | 'refused', reason: string | null = null, extra: Partial<Conn> = {}): Conn =>
  ({ mode: 'hub', id: ID, label: 'studio', state, reason, version: '2.12.0', ...extra }) as Conn

interface WorldOptions { owned?: boolean; noGate?: boolean; noBackground?: boolean; now?: () => number; origin?: string; isPackaged?: boolean; partitions?: () => string[]; stored?: string | null; problem?: string; onSettingsKey?: () => void; onChosen?: (id: string, shown: boolean | 'all') => void }

function world(options: WorldOptions = {}) {
  const electron = fakeElectron()
  const connect = fakeConnect(options.origin)
  if (options.stored !== undefined) connect.store.stored = options.stored
  if (options.problem !== undefined) connect.store.problem = options.problem
  const timers: Array<{ fn: () => void; ms: number }> = []
  // #669: the ids handed to clearTimeout (an id is a timer's place in `timers`, counted from 1)
  const clearedTimers: number[] = []
  const gate = { owned: options.owned ?? true }
  const opened: string[] = []
  const changes = vi.fn()
  const clock = { t: 5_000_000 }
  const chosen: Array<[string, boolean | 'all']> = []
  const hub = createHubView({
    window: electron.window,
    session: electron.session,
    WebContentsView: electron.WebContentsView,
    connect: connect as never,
    openWebLink: (url: string) => { opened.push(url) },
    offlineFile: OFFLINE_FILE,
    preload: PRELOAD,
    now: options.now ?? (() => clock.t),
    onChange: changes,
    ...(options.isPackaged === undefined ? {} : { isPackaged: options.isPackaged }),
    readPartitions: options.partitions ?? (() => []),
    setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: (id: number) => { clearedTimers.push(id) },
    // #617 PR 3c: whether this window's page is the one the app owns, so it can draw the strip
    ...(options.noGate ? {} : { mayShow: () => gate.owned }),
    ...(options.noBackground ? {} : { backgroundColor: () => '#101214' }),
    ...(options.onSettingsKey === undefined ? {} : { onSettingsKey: options.onSettingsKey }),
    onChosen: options.onChosen ?? ((id: string, shown: boolean | 'all') => { chosen.push([id, shown]) }),
  })
  const view = () => electron.views.at(-1)!
  const contents = () => view().webContents
  const ses = () => electron.sessions.get(`persist:hub-${ID}`)!
  return { ...electron, connect, hub, opened, changes, clock, view, contents, ses, timers, clearedTimers, gate, chosen }
}

/** An Electron navigation event: the details object with preventDefault. */
const navEvent = (url: string, isMainFrame = true) => {
  const event = { url, isMainFrame, defaultPrevented: false, preventDefault() { event.defaultPrevented = true } }
  return event
}

// The Settings shortcut pressed while the hub's page has the keyboard. The page would handle it
// itself only when focus is not on a button or a link, and the Settings… menu item got it otherwise,
// so one key did two different things. Main takes it before the page and before the menu.
describe('createHubView: the Settings shortcut pressed in the hub view', () => {
  const press = (input: Record<string, unknown> = {}) => {
    const event = { defaultPrevented: false, preventDefault() { event.defaultPrevented = true } }
    return { event, input: { type: 'keyDown', key: ',', meta: true, control: false, alt: false, shift: false, isAutoRepeat: false, ...input } }
  }
  async function shownWith(onSettingsKey: () => void) {
    const w = world({ onSettingsKey })
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    return w
  }

  it('is taken from the page and the menu, and handed to onSettingsKey once', async () => {
    const asked = vi.fn()
    const w = await shownWith(asked)
    for (const input of [{ meta: true }, { meta: false, control: true }]) {
      const { event, input: sent } = press(input)
      w.contents().emit('before-input-event', event, sent)
      expect(event.defaultPrevented, JSON.stringify(input)).toBe(true)
    }
    expect(asked).toHaveBeenCalledTimes(2)
    expect(asked.mock.calls).toEqual([[], []])
  })

  it('a held key is kept from the page but asks only once', async () => {
    const asked = vi.fn()
    const w = await shownWith(asked)
    const first = press()
    w.contents().emit('before-input-event', first.event, first.input)
    const held = press({ isAutoRepeat: true })
    w.contents().emit('before-input-event', held.event, held.input)
    expect(held.event.defaultPrevented).toBe(true)
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a comma alone', { meta: false }],
    ['with Shift', { shift: true }],
    ['with Option', { alt: true }],
    ['another key', { key: '.' }],
    ['the key going up', { type: 'keyUp' }],
    ['a key that is not text', { key: 7 }],
  ])('leaves %s to the page', async (_name, input) => {
    const asked = vi.fn()
    const w = await shownWith(asked)
    const { event, input: sent } = press(input)
    w.contents().emit('before-input-event', event, sent)
    expect(event.defaultPrevented).toBe(false)
    expect(asked).not.toHaveBeenCalled()
  })

  // the page never sees the key, so a press it was kept from is not one it may spend on a link, a desk,
  // a file or Settings of its own
  it('does not arm the page’s press, and a caller that throws or was not given stops nothing', async () => {
    const w = await shownWith(() => { throw new Error('boom') })
    w.contents().focused = true
    const { event, input } = press()
    expect(() => w.contents().emit('before-input-event', event, input)).not.toThrow()
    expect(event.defaultPrevented).toBe(true)
    const nav = navEvent('https://elsewhere.example.com/a')
    w.contents().emit('will-navigate', nav, nav.url)
    expect(w.opened).toEqual([])
    expect(w.hub.takeGesture({ sender: w.contents(), senderFrame: { url: `${ORIGIN}/`, parent: null } })).toBeNull()
    // no onSettingsKey at all: the key is still kept from the page, so it never does the page's own thing
    const bare = world()
    bare.connect.set(hubState('online'))
    await settle()
    const again = press()
    expect(() => bare.contents().emit('before-input-event', again.event, again.input)).not.toThrow()
    expect(again.event.defaultPrevented).toBe(true)
    // an input with nothing in it (as the older tests send) is only counted
    expect(() => bare.contents().emit('before-input-event', {}, { type: 'keyDown' })).not.toThrow()
    expect(() => bare.contents().emit('before-input-event', {}, undefined)).not.toThrow()
  })
})

// #635: quitting with another Mac's Inbox on top and opening the app again showed This Mac. What the
// person chose is reported through onChosen (main stores it with the connection), and restore(id)
// puts that Inbox on top again once its view exists.
describe('createHubView: the Inbox that was on top when the app last quit', () => {
  it('restore(id) before the view exists puts the hub on top as soon as it is built, with no show()', async () => {
    const w = world()
    w.hub.restore(ID)
    expect(w.hub.current()).toBeNull()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.current()).toBe(ID)
    expect(w.view().visible).toBe(true)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`])
    expect(w.changes).toHaveBeenCalled()
    // it was stored already: nothing is written again
    expect(w.chosen).toEqual([])
  })

  it('restore(id) after the view was built puts it on top at once', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.current()).toBeNull()
    const before = w.changes.mock.calls.length
    w.hub.restore(ID)
    expect(w.hub.current()).toBe(ID)
    expect(w.view().visible).toBe(true)
    expect(w.changes.mock.calls.length).toBeGreaterThan(before)
  })

  it('a hub out of reach at start comes back with its offline page', async () => {
    const w = world()
    w.hub.restore(ID)
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(w.hub.current()).toBe(ID)
    expect(w.contents().loads).toEqual([OFFLINE_URL])
  })

  it('waits until this window’s page is the one the app owns', async () => {
    const w = world({ owned: false })
    w.hub.restore(ID)
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.current()).toBeNull()
    w.gate.owned = true
    w.hub.ownerChanged()
    expect(w.hub.current()).toBe(ID)
    expect(w.view().visible).toBe(true)
  })

  it('gives way to anything shown first: Settings… or This Mac before the view is ready', async () => {
    for (const chosen of [false, true]) {
      const w = world()
      w.hub.restore(ID)
      w.hub.show(null, chosen)
      w.connect.set(hubState('online'))
      await settle()
      expect(w.hub.current(), String(chosen)).toBeNull()
      expect(w.view().visible).toBe(false)
      // Settings… leaves what is stored alone; This Mac chosen is stored
      expect(w.chosen).toEqual(chosen ? [[ID, false]] : [])
    }
  })

  it('is given up after a minute, so a hub that is slow to appear never jumps on top later', async () => {
    const w = world({ owned: false })
    w.hub.restore(ID)
    w.connect.set(hubState('online'))
    await settle()
    w.clock.t += 60_001
    w.gate.owned = true
    w.hub.ownerChanged()
    expect(w.hub.current()).toBeNull()
    // and exactly at a minute it still holds
    const on = world({ owned: false })
    on.hub.restore(ID)
    on.connect.set(hubState('online'))
    await settle()
    on.clock.t += 60_000
    on.gate.owned = true
    on.hub.ownerChanged()
    expect(on.hub.current()).toBe(ID)
  })

  it('ignores an id that is not the stored hub’s or not an id, and a restore after something was shown', async () => {
    for (const id of ['ffffffff', 'nope', '', null, 7, undefined]) {
      const w = world()
      w.hub.restore(id as never)
      w.connect.set(hubState('online'))
      await settle()
      expect(w.hub.current(), String(id)).toBeNull()
    }
    const late = world()
    late.connect.set(hubState('online'))
    await settle()
    late.hub.show(ID)
    late.hub.show(null)
    late.hub.restore(ID)
    expect(late.hub.current()).toBeNull()
  })

  it('a wish for another hub than the one whose view exists changes nothing and tells nobody', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const told = w.changes.mock.calls.length
    const log = w.log.length
    w.hub.restore('ffffffff')
    expect(w.hub.current()).toBeNull()
    expect(w.changes.mock.calls.length).toBe(told)
    expect(w.log.length).toBe(log)
    // and the built view's own hub can still be shown the ordinary way
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
  })

  it('a destroyed view restores nothing', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.destroy()
    expect(() => w.hub.restore(ID)).not.toThrow()
    expect(w.hub.current()).toBeNull()
  })
})

describe('createHubView: what the person chose is reported once per change', () => {
  async function built(options: WorldOptions = {}) {
    const w = world(options)
    w.connect.set(hubState('online'))
    await settle()
    return w
  }

  it('the hub on top is reported; This Mac only when it was chosen (the View menu, the strip)', async () => {
    const w = await built()
    w.hub.show(ID)
    w.hub.show(ID)
    expect(w.chosen).toEqual([[ID, true]])
    // Settings…, Check for Updates… and a notification click bring This Mac forward without choosing it
    w.hub.show(null)
    w.hub.show(null, false)
    expect(w.chosen).toEqual([[ID, true]])
    w.hub.show(ID)
    expect(w.chosen).toEqual([[ID, true]])
    w.hub.show(null, true)
    w.hub.show(null, true)
    expect(w.chosen).toEqual([[ID, true], [ID, false]])
    w.hub.show(ID, true)
    expect(w.chosen).toEqual([[ID, true], [ID, false], [ID, true]])
    // only exactly true is a choice
    w.hub.show(null, 'yes' as never)
    w.hub.show(null, 1 as never)
    expect(w.chosen).toHaveLength(3)
  })

  it('a restored hub reports nothing until the choice changes', async () => {
    const w = world()
    w.hub.restore(ID)
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    expect(w.chosen).toEqual([])
    w.hub.show(null, true)
    expect(w.chosen).toEqual([[ID, false]])
  })

  it('a hub that could not be shown is not reported, nor This Mac with no hub at all', async () => {
    const w = world({ owned: false })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'not_owned' })
    expect(w.chosen).toEqual([])
    const none = world()
    none.hub.show(null, true)
    expect(none.chosen).toEqual([])
  })

  it('a listener that throws, or none, stops nothing', async () => {
    const w = await built({ onChosen: () => { throw new Error('boom') } })
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.show(null, true)).toEqual({ ok: true, showing: null })
  })
})

// #787: All, the third choice beside This Mac and the hub: the local page is live and the hub's view
// stays hidden. Nothing offers it yet; these pin what main keeps for when something does.
describe('createHubView: the All view', () => {
  async function built(options: WorldOptions = {}) {
    const w = world(options)
    w.connect.set(hubState('online'))
    await settle()
    return w
  }

  // #787 Task 7.2: main titles the window windowTitle(connection, current()), which names no Mac in All
  it('keeps the window title in All', async () => {
    const w = await built()
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(windowTitle(w.connect.connection() as never, w.hub.current())).toBe('Agent Inbox — studio')
    expect(w.hub.showAll(true)).toEqual({ ok: true })
    expect(windowTitle(w.connect.connection() as never, w.hub.current())).toBe('Agent Inbox')
  })

  it('showAll hides the hub view and reports all once', async () => {
    const w = await built()
    expect(w.hub.mode()).toBe('this')
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.mode()).toBe('hub')
    w.changes.mockClear()
    expect(w.hub.showAll(true)).toEqual({ ok: true })
    expect(w.hub.mode()).toBe('all')
    expect(w.hub.current()).toBeNull()
    expect(w.view().visible).toBe(false)
    expect(w.log.at(-1)).toBe(`focus ${w.local.id}`)
    expect(w.changes).toHaveBeenCalled()
    expect(w.hub.showAll(true)).toEqual({ ok: true })
    expect(w.chosen).toEqual([[ID, true], [ID, 'all']])
    // without chosen it is not the person's choice, so nothing is stored
    const quiet = await built()
    expect(quiet.hub.showAll()).toEqual({ ok: true })
    expect(quiet.hub.mode()).toBe('all')
    expect(quiet.chosen).toEqual([])
  })

  it('refuses with no hub, on a page the app does not own, and once destroyed', async () => {
    const none = world()
    expect(none.hub.showAll(true)).toEqual({ ok: false, reason: 'not_found' })
    expect(none.hub.mode()).toBe('this')
    const stranger = await built({ owned: false })
    expect(stranger.hub.showAll(true)).toEqual({ ok: false, reason: 'not_owned' })
    expect(stranger.hub.mode()).toBe('this')
    const gone = await built()
    gone.hub.destroy()
    expect(gone.hub.showAll(true)).toEqual({ ok: false, reason: 'destroyed' })
    expect(gone.hub.mode()).toBe('this')
    expect([...none.chosen, ...stranger.chosen, ...gone.chosen]).toEqual([])
  })

  it('Settings and a notification keep All', async () => {
    const w = await built()
    w.hub.showAll(true)
    const sent: boolean[] = []
    openSettings(w.hub, (fromHub: boolean) => { sent.push(fromHub) })
    expect(sent).toEqual([false])
    expect(w.hub.mode()).toBe('all')
    // This Mac's notification click, Check for Updates… and Help bring This Mac forward the same way
    w.hub.show(null)
    expect(w.hub.mode()).toBe('all')
    expect(w.chosen).toEqual([[ID, 'all']])
  })

  it('the person\u2019s This Mac ends All', async () => {
    const w = await built()
    w.hub.showAll(true)
    expect(w.hub.show(null, true)).toEqual({ ok: true, showing: null })
    expect(w.hub.mode()).toBe('this')
    expect(w.chosen).toEqual([[ID, 'all'], [ID, false]])
    // and the hub chosen in All ends it too
    w.hub.showAll(true)
    expect(w.hub.show(ID, true)).toEqual({ ok: true, showing: ID })
    expect(w.hub.mode()).toBe('hub')
    expect(w.view().visible).toBe(true)
    expect(w.chosen).toEqual([[ID, 'all'], [ID, false], [ID, 'all'], [ID, true]])
  })

  it('a hub that could not be shown leaves All on', async () => {
    const w = world({ owned: false })
    w.connect.set(hubState('online'))
    await settle()
    w.gate.owned = true
    w.hub.showAll(true)
    w.gate.owned = false
    expect(w.hub.show(ID, true)).toEqual({ ok: false, reason: 'not_owned' })
    expect(w.hub.mode()).toBe('all')
  })

  it('a hub whose view is not built yet, or is held after closing itself, leaves All on', async () => {
    // no stored origin: the view is never built, so show(id) starts one and answers not_ready
    const unbuilt = world({ stored: null })
    unbuilt.connect.set(hubState('online'))
    await settle()
    expect(unbuilt.hub.showAll(true)).toEqual({ ok: true })
    expect(unbuilt.hub.show(ID, true)).toEqual({ ok: false, reason: 'not_ready' })
    expect(unbuilt.hub.mode()).toBe('all')
    expect(unbuilt.chosen).toEqual([[ID, 'all']])
    // a page that closed its own view three times in a minute is held: busy
    const held = await built()
    for (let i = 0; i < 3; i += 1) {
      held.contents().destroyed = true
      held.contents().emit('destroyed')
      held.connect.set(hubState(i % 2 === 0 ? 'retrying' : 'online', i % 2 === 0 ? 'unreachable' : null))
      await settle()
    }
    held.contents().destroyed = true
    held.contents().emit('destroyed')
    held.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(held.hub.showAll(true)).toEqual({ ok: true })
    expect(held.hub.show(ID, true)).toEqual({ ok: false, reason: 'busy' })
    expect(held.hub.mode()).toBe('all')
    expect(held.chosen).toEqual([[ID, 'all']])
  })

  it('a hub paired in place of the one All was chosen with ends All, built or not', async () => {
    const OTHER = 'ffffffff'
    const unbuilt = world({ stored: null })
    unbuilt.connect.set(hubState('online'))
    await settle()
    expect(unbuilt.hub.showAll(true)).toEqual({ ok: true })
    unbuilt.changes.mockClear()
    unbuilt.connect.set(hubState('online', null, { id: OTHER }))
    await settle()
    expect(unbuilt.hub.mode()).toBe('this')
    expect(unbuilt.changes).toHaveBeenCalled()
    const shown = await built()
    shown.hub.showAll(true)
    shown.connect.set(hubState('online', null, { id: OTHER }))
    await settle()
    expect(shown.hub.mode()).toBe('this')
    // the same hub coming back online keeps it
    const same = await built()
    same.hub.showAll(true)
    same.connect.set(hubState('retrying', 'unreachable'))
    same.connect.set(hubState('online'))
    await settle()
    expect(same.hub.mode()).toBe('all')
  })

  it('losing the owned page ends All', async () => {
    const w = await built()
    w.hub.showAll(true)
    w.changes.mockClear()
    w.gate.owned = false
    w.hub.ownerChanged()
    expect(w.hub.mode()).toBe('this')
    expect(w.changes).toHaveBeenCalled()
    w.gate.owned = true
    w.hub.ownerChanged()
    // it does not come back by itself, and what is stored is left alone
    expect(w.hub.mode()).toBe('this')
    expect(w.chosen).toEqual([[ID, 'all']])
  })

  it('a forgotten hub ends All', async () => {
    const w = await built()
    w.hub.showAll(true)
    w.connect.set({ mode: 'local' })
    await settle()
    expect(w.hub.mode()).toBe('this')
    // a hub that is only out of reach keeps it: its records are greyed, not gone
    const out = await built()
    out.hub.showAll(true)
    out.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(out.hub.mode()).toBe('all')
  })

  it('restores All at start', async () => {
    const w = world()
    w.hub.restore(ID, 'all')
    expect(w.hub.mode()).toBe('this')
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.mode()).toBe('all')
    expect(w.hub.current()).toBeNull()
    expect(w.view().visible).toBe(false)
    // it was stored already: nothing is written again until the choice changes
    expect(w.chosen).toEqual([])
    w.hub.showAll(true)
    expect(w.chosen).toEqual([])
    w.hub.show(null, true)
    expect(w.chosen).toEqual([[ID, false]])
    // after the view exists, at once; and it waits for the owned page as the hub's restore does
    const late = await built()
    late.hub.restore(ID, 'all')
    expect(late.hub.mode()).toBe('all')
    const stranger = world({ owned: false })
    stranger.hub.restore(ID, 'all')
    stranger.connect.set(hubState('online'))
    await settle()
    expect(stranger.hub.mode()).toBe('this')
    stranger.gate.owned = true
    stranger.hub.ownerChanged()
    expect(stranger.hub.mode()).toBe('all')
  })

  it('restores nothing for another word, or after something was shown', async () => {
    for (const shown of [false, 'both', 'All', 1, null]) {
      const w = world()
      w.hub.restore(ID, shown as never)
      w.connect.set(hubState('online'))
      await settle()
      expect(w.hub.mode(), String(shown)).toBe('this')
    }
    const moved = world()
    moved.hub.show(null)
    moved.hub.restore(ID, 'all')
    moved.connect.set(hubState('online'))
    await settle()
    expect(moved.hub.mode()).toBe('this')
  })

  it('the menu pair is unchanged until All is offered', () => {
    const hub = { mode: 'hub' as const, id: ID, label: 'studio', state: 'online' as const, reason: null, version: '2.12.0' }
    const show = vi.fn()
    const showAll = vi.fn()
    for (const [mode, showing] of [['this', null], ['hub', ID], ['all', null]] as const) {
      for (const offerAll of [undefined, false]) {
        const items = hubMenuItems({ connection: hub, showing, mode, allAvailable: true, show, showAll, ...(offerAll === undefined ? {} : { offerAll }) })
        expect(items.map(({ label, type, checked }) => ({ label, type, checked })), `${mode} ${offerAll}`).toEqual([
          { label: 'This Mac', type: 'radio', checked: showing !== ID },
          { label: 'studio', type: 'radio', checked: showing === ID },
        ])
        expect(items.every((item) => !('enabled' in item))).toBe(true)
      }
    }
    expect(showAll).not.toHaveBeenCalled()
  })
})

// #787: a hub notification clicked in the All view opens its card in the merged page, where the
// hub's ids carry its 8-hex id in front
describe('allLandHash', () => {
  it('prefixes one item link with the hub id, and refuses anything else', () => {
    for (const [hubId, hash, expected] of [
      ['ab12cd34', '#item/abc', '#item/ab12cd34_abc'],
      ['ab12cd34', '#item/a%20b.c_d~e-f', '#item/ab12cd34_a%20b.c_d~e-f'],
      ['ab12cd34', `#item/${'x'.repeat(200)}`, `#item/ab12cd34_${'x'.repeat(200)}`],
      ['ab12cd34', `#item/${'x'.repeat(201)}`, null],
      ['ab12cd34', '#plans', null],
      ['ab12cd34', '#item/', null],
      ['ab12cd34', '#item/a b', null],
      ['ab12cd34', '#item/a/b', null],
      ['ab12cd34', 'item/abc', null],
      ['ab12cd34', null, null],
      ['AB12CD34', '#item/abc', null],
      ['ab12cd3', '#item/abc', null],
      ['ab12cd345', '#item/abc', null],
      ['this', '#item/abc', null],
      [null, '#item/abc', null],
    ] as const) {
      expect(allLandHash(hubId as never, hash as never), `${hubId} ${String(hash).slice(0, 20)}`).toBe(expected)
    }
  })
})

describe('openSettings: Settings… and the Settings shortcut', () => {
  it('reads whether the hub is on top before This Mac comes forward, then tells the page', () => {
    const log: string[] = []
    const view = {
      on: ID as string | null,
      current() { log.push('current'); return view.on },
      show(id: string | null) { log.push(`show ${id}`); view.on = id; return { ok: true } },
    }
    const sent: boolean[] = []
    openSettings(view as never, (fromHub: boolean) => { log.push('send'); sent.push(fromHub) })
    expect(log).toEqual(['current', 'show null', 'send'])
    expect(sent).toEqual([true])
    // This Mac was already on top: a plain toggle
    openSettings(view as never, (fromHub: boolean) => { sent.push(fromHub) })
    expect(sent).toEqual([true, false])
  })

  it('with no hub view (not macOS) it only tells the page, and a view that throws changes nothing', () => {
    const sent: boolean[] = []
    openSettings(null as never, (fromHub: boolean) => { sent.push(fromHub) })
    openSettings(undefined as never, (fromHub: boolean) => { sent.push(fromHub) })
    openSettings({ current() { throw new Error('gone') }, show() { throw new Error('gone') } } as never, (fromHub: boolean) => { sent.push(fromHub) })
    expect(sent).toEqual([false, false, false])
  })
})

describe('createHubView: the view and its session', () => {
  it('sets the session up before anything loads: direct proxy, header handler, permissions, downloads', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const log = w.log
    const firstLoad = log.findIndex((line) => line.startsWith('load '))
    expect(firstLoad).toBeGreaterThan(-1)
    for (const step of ['setProxy done', 'onBeforeSendHeaders/1', 'permission request', 'permission check', 'device permission', 'session on will-download']) {
      const at = log.indexOf(step)
      expect(at, step).toBeGreaterThan(-1)
      expect(at, step).toBeLessThan(firstLoad)
    }
    expect(log.indexOf('setProxy done')).toBeLessThan(log.indexOf('view created'))
    expect(w.ses().proxy).toEqual({ mode: 'direct' })
    expect(w.contents().loads).toEqual([`${ORIGIN}/`])
  })

  it('creates the view with exactly the sealed-off preferences and its own partition', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.views).toHaveLength(1)
    expect(w.view().options).toEqual({
      webPreferences: {
        preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, disableDialogs: true, partition: 'persist:hub-0123abcd',
      },
    })
  })

  it('adds the device header to every request through the partition’s handler, and only where deviceHeaderFor says', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const send = (url: string, requestHeaders: Record<string, string>) => {
      let answer: unknown
      w.ses().beforeSend!({ url, requestHeaders, resourceType: 'xhr' }, (response) => { answer = response })
      return answer
    }
    expect(send(`${ORIGIN}/api/items`, { 'X-Agent-Inbox-Device': 'page' })).toEqual({ requestHeaders: { 'X-Agent-Inbox-Device': SECRET } })
    expect(send('https://elsewhere.example.com/', { 'x-agent-inbox-device': 'page', A: '1' })).toEqual({ requestHeaders: { A: '1' } })
  })

  it('cancels every download', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const item = { cancel: vi.fn() }
    const event = { preventDefault: vi.fn() }
    expect(w.ses().downloads).toHaveLength(1)
    w.ses().downloads[0]!(event, item)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(item.cancel).toHaveBeenCalled()
  })

  it('answers permissions through allowPermission, the top frame on the hub origin and clipboard writes only', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const ask = (permission: string, details: unknown) => new Promise((resolve) => w.ses().request!(w.contents(), permission, resolve, details))
    expect(await ask('clipboard-sanitized-write', { requestingUrl: `${ORIGIN}/`, isMainFrame: true })).toBe(true)
    expect(await ask('clipboard-sanitized-write', { requestingUrl: `${ORIGIN}/`, isMainFrame: false })).toBe(false)
    expect(await ask('notifications', { requestingUrl: `${ORIGIN}/`, isMainFrame: true })).toBe(false)
    expect(await ask('clipboard-sanitized-write', { requestingUrl: 'https://elsewhere.example.com/', isMainFrame: true })).toBe(false)
    expect(w.ses().check!(w.contents(), 'clipboard-sanitized-write', ORIGIN, { isMainFrame: true })).toBe(true)
    expect(w.ses().check!(w.contents(), 'clipboard-sanitized-write', ORIGIN, { requestingUrl: `${ORIGIN}/x`, isMainFrame: true })).toBe(true)
    expect(w.ses().check!(w.contents(), 'clipboard-sanitized-write', ORIGIN, { isMainFrame: false })).toBe(false)
    expect(w.ses().check!(w.contents(), 'clipboard-read', ORIGIN, { isMainFrame: true })).toBe(false)
    expect(w.ses().device!({ deviceType: 'hid' })).toBe(false)
  })

  // #617 PR 3c: the top inset is left to the local page, which draws whose Inbox is on screen there
  it('fills the window’s content area below the local page’s strip, and follows resizes', async () => {
    expect(HUB_STRIP_HEIGHT).toBe(36)
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.window.children).toEqual([w.view()])
    expect(w.view().bounds).toEqual({ x: 0, y: 36, width: 1200, height: 764 })
    w.window.size = [900, 600]
    w.window.emit('resize')
    expect(w.view().bounds).toEqual({ x: 0, y: 36, width: 900, height: 564 })
    // a window shorter than the strip leaves the view no height, never a negative one
    w.window.size = [900, 20]
    w.window.emit('resize')
    expect(w.view().bounds).toEqual({ x: 0, y: 36, width: 900, height: 0 })
  })

  it('never unloads the local page: it is never navigated, closed or removed', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    w.connect.set({ mode: 'local' })
    await settle()
    expect(w.local.loads).toEqual([])
    expect(w.local.destroyed).toBe(false)
  })
})

describe('createHubView: what the view shows', () => {
  it('online, then retrying, then online keeps the hub page loaded: one load', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`])
  })

  it('started while unreachable shows nothing while connecting, then the offline file, then the hub once it is online', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'connecting'))
    await settle()
    expect(w.contents().loads).toEqual([])
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(w.contents().loads).toEqual([OFFLINE_URL])
    w.connect.set(hubState('retrying', 'not_running'))
    await settle()
    expect(w.contents().loads).toEqual([OFFLINE_URL])
    w.connect.set(hubState('online'))
    await settle()
    expect(w.contents().loads).toEqual([OFFLINE_URL, `${ORIGIN}/`])
  })

  it('refused shows the offline file, even over a loaded hub page, and online loads the hub again', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.connect.set(hubState('refused', 'refused'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    w.connect.set(hubState('refused', 'node_changed'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    w.connect.set(hubState('online'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL, `${ORIGIN}/`])
  })

  it('reload() reloads a loaded hub page and nothing else', async () => {
    const w = world()
    w.hub.reload()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    w.hub.reload()
    expect(w.contents().reloads).toBe(0)
    w.connect.set(hubState('online'))
    await settle()
    w.hub.reload()
    expect(w.contents().reloads).toBe(1)
  })

  it('a hub page that fails to load is replaced by the offline file; an aborted load is not', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.contents().emit('did-fail-load', {}, -3, 'ERR_ABORTED', `${ORIGIN}/`, true)
    w.contents().emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', `${ORIGIN}/x.png`, false)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`])
    w.contents().emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', `${ORIGIN}/`, true)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
  })

  it('an offline file that fails to load is not loaded again, so nothing loops', async () => {
    const w = world()
    w.connect.set(hubState('refused', 'refused'))
    await settle()
    w.contents().emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', OFFLINE_URL, true)
    w.contents().emit('render-process-gone', {}, { reason: 'crashed' })
    expect(w.contents().loads).toEqual([OFFLINE_URL])
  })

  it('a renderer that goes away is replaced by the offline file', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.contents().emit('render-process-gone', {}, { reason: 'crashed' })
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
  })

  // #617 PR 4b
  it('pageChanged() tells the page with the same empty message, and does nothing with no view', async () => {
    const empty = world()
    expect(() => empty.hub.pageChanged()).not.toThrow()
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const before = w.contents().sent.length
    w.hub.pageChanged()
    expect(w.contents().sent.slice(before)).toEqual([[DESK_CHANNELS.changed]])
    w.hub.destroy()
    w.hub.pageChanged()
    expect(w.contents().sent.length).toBe(before + 1)
  })

  // Settings slice 2, decision 3
  it('preferencesChanged() tells the page with its own empty message, and does nothing with no view', async () => {
    const empty = world()
    expect(() => empty.hub.preferencesChanged()).not.toThrow()
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const before = w.contents().sent.length
    w.hub.preferencesChanged()
    expect(w.contents().sent.slice(before)).toEqual([[DESK_CHANNELS.preferencesChanged]])
    expect(DESK_CHANNELS.preferencesChanged).toBe('agent-inbox:desk-preferences-changed')
    w.hub.destroy()
    w.hub.preferencesChanged()
    expect(w.contents().sent.length).toBe(before + 1)
  })

  it('tells the page on every change, with nothing in the message', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(w.contents().sent.length).toBeGreaterThanOrEqual(1)
    for (const message of w.contents().sent) expect(message).toEqual([DESK_CHANNELS.changed])
  })

  it('forget destroys the view, clears its partition and shows This Mac', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    const contents = w.contents()
    w.connect.set({ mode: 'local' })
    await settle()
    expect(w.window.children).toEqual([])
    expect(contents.destroyed).toBe(true)
    // everything in the partition, with clearData (cache, cookies, storage, service workers...), after the view is closed
    expect(w.ses().cleared).toBe(1)
    expect(w.ses().clearOptions).toEqual([[]])
    expect(w.log.indexOf('close')).toBeLessThan(w.log.indexOf(`clearData persist:hub-${ID}`))
    expect(w.hub.current()).toBeNull()
    expect(w.log.at(-1) === `focus ${w.local.id}` || w.log.includes(`focus ${w.local.id}`)).toBe(true)
    expect(w.changes).toHaveBeenCalled()
  })

  it('a new active hub replaces the old one, whose partition is cleared', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const first = w.contents()
    w.connect.set(hubState('online', null, { id: 'ffff0000' }))
    await settle()
    expect(first.destroyed).toBe(true)
    expect(w.ses().cleared).toBe(1)
    expect(w.views).toHaveLength(2)
    expect(w.view().options.webPreferences.partition).toBe('persist:hub-ffff0000')
  })

  it('makes no view for a hub whose stored origin is not a canonical hub origin', async () => {
    const w = world({ origin: 'http://hub.example.ts.net' })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.views).toHaveLength(0)
  })

  it('retry() checks the node and probes now, and loads the hub page when it is online', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(await w.hub.retry()).toEqual({ ok: true })
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
    expect(w.contents().loads).toEqual([OFFLINE_URL])
    // a probe that comes back online while the state already said online publishes nothing new
    w.contents().emit('did-fail-load', {}, -105, 'x', `${ORIGIN}/`, true)
    w.connect.set(hubState('online'))
    await settle()
    w.contents().emit('did-fail-load', {}, -105, 'x', `${ORIGIN}/`, true)
    expect(w.contents().loads.at(-1)).toBe(OFFLINE_URL)
    await w.hub.retry()
    expect(w.contents().loads.at(-1)).toBe(`${ORIGIN}/`)
  })
})

// #669: when the hub page fails to load while the state stays online, nothing used to load it again
// until the person pressed Retry, though the offline file says Agent Inbox keeps trying. Now the
// view runs the Retry button's own code by itself: after 5 s, 15 s, 30 s, then every 60 s.
describe('createHubView: the page behind "Can\u2019t reach" retries by itself (#669)', () => {
  type W = ReturnType<typeof world>
  const STEPS = [5_000, 15_000, 30_000, 60_000]
  /** The retry timers armed and not cleared, oldest first, with their ids. */
  const armed = (w: W) => w.timers.map((t, i) => ({ ...t, id: i + 1 })).filter((t) => STEPS.includes(t.ms) && !w.clearedTimers.includes(t.id) && !fired.has(t.fn))
  const fired = new WeakSet<() => void>()
  /** Fires the one armed retry timer, which must wait `ms`, and lets the retry run. */
  async function fire(w: W, ms: number) {
    const live = armed(w)
    expect(live.map((t) => t.ms)).toEqual([ms])
    fired.add(live[0]!.fn)
    live[0]!.fn()
    await settle()
  }
  const failHub = (w: W, code = -105) => w.contents().emit('did-fail-load', {}, code, 'ERR_NAME_NOT_RESOLVED', `${ORIGIN}/`, true)
  async function onlineWorld() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`])
    return w
  }

  it('after a failed hub load while online, retries at 5 s: one kick, then the hub page loads', async () => {
    const w = await onlineWorld()
    failHub(w)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    // never from inside lost(): nothing is kicked or loaded until the timer fires
    expect(w.connect.kick).not.toHaveBeenCalled()
    await fire(w, 5_000)
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL, `${ORIGIN}/`])
    expect(armed(w)).toEqual([])
  })

  it('a second failed load is retried 15 s later, the third 30 s, then every 60 s', async () => {
    const w = await onlineWorld()
    for (const [n, ms] of [[1, 5_000], [2, 15_000], [3, 30_000], [4, 60_000], [5, 60_000], [6, 60_000]] as const) {
      failHub(w)
      await fire(w, ms)
      expect(w.connect.kick).toHaveBeenCalledTimes(n)
      expect(w.contents().loads.at(-1)).toBe(`${ORIGIN}/`)
    }
  })

  it('a renderer that goes away is retried the same way', async () => {
    const w = await onlineWorld()
    w.contents().emit('render-process-gone', {}, { reason: 'crashed' })
    await fire(w, 5_000)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL, `${ORIGIN}/`])
  })

  it('a hub page that stayed up for 60 s ends the schedule: the next failed load starts again from 5 s', async () => {
    const w = await onlineWorld()
    failHub(w)
    await fire(w, 5_000)
    failHub(w)
    await fire(w, 15_000)
    w.contents().emit('did-finish-load')
    w.clock.t += 60_000
    failHub(w)
    await fire(w, 5_000)
  })

  it('a page that loads and fails at once is not reloaded every 5 s: the waits keep growing', async () => {
    const w = await onlineWorld()
    w.contents().emit('did-finish-load')
    w.clock.t += 1_000
    failHub(w)
    await fire(w, 5_000)
    w.contents().emit('did-finish-load')
    w.clock.t += 1_000
    failHub(w)
    await fire(w, 15_000)
    w.contents().emit('did-finish-load')
    w.clock.t += 59_999
    failHub(w)
    await fire(w, 30_000)
    w.contents().emit('did-finish-load')
    w.clock.t += 1_000
    failHub(w)
    await fire(w, 60_000)
  })

  it('a page that stayed up for 60 s and then fails starts again at 5 s, also after a long climb', async () => {
    const w = await onlineWorld()
    for (const ms of [5_000, 15_000, 30_000]) {
      failHub(w)
      await fire(w, ms)
    }
    w.contents().emit('did-finish-load')
    w.clock.t += 60_000
    failHub(w)
    await fire(w, 5_000)
    // and the count starts from nothing after that
    w.contents().emit('did-finish-load')
    w.clock.t += 1_000
    failHub(w)
    await fire(w, 15_000)
  })

  it('while the state is not online the view kicks nothing of its own, and the hub page loads once when it is online again', async () => {
    const w = await onlineWorld()
    failHub(w)
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    const [waiting] = armed(w)
    // the first step comes due while retrying: no kick (a kick resets the connection's backoff), no load, no next step
    await fire(w, 5_000)
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    expect(armed(w)).toEqual([])
    // the connection's own backoff keeps checking, so 30 minutes of retrying make no kick from the view
    for (let minute = 0; minute < 30; minute += 1) w.clock.t += 60_000
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(armed(w)).toEqual([])
    // online again: the view loads the hub page itself, once
    w.connect.set(hubState('online'))
    await settle()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL, `${ORIGIN}/`])
    expect(armed(w)).toEqual([])
    // a step that fires anyway does nothing
    waiting!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(w.contents().loads).toHaveLength(3)
  })

  it('a retry loads the hub page only when the device header would be sent for its origin right now', async () => {
    const w = await onlineWorld()
    failHub(w)
    // the state reads online, but no node check has passed (the header is withheld): the main document would get the hub's 403
    w.connect.deviceHeaderFor.mockImplementation(() => null)
    await fire(w, 5_000)
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    // the automatic schedule tries again at its next step
    expect(armed(w).map((t) => t.ms)).toEqual([15_000])
    expect(w.connect.deviceHeaderFor).toHaveBeenCalledWith(`${ORIGIN}/`)
    // the Retry button follows the same rule
    expect(await w.hub.retry()).toEqual({ ok: true })
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    // the header is back: the next step loads the hub page
    w.connect.deviceHeaderFor.mockImplementation(fakeHeaderFor)
    await fire(w, 15_000)
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL, `${ORIGIN}/`])
    expect(armed(w)).toEqual([])
  })

  it('arms nothing for a certificate error', async () => {
    for (const code of [-200, -202, -207, -219, -150]) {
      const w = await onlineWorld()
      w.contents().emit('did-fail-load', {}, code, 'ERR_CERT_AUTHORITY_INVALID', `${ORIGIN}/`, true)
      expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
      expect(armed(w), String(code)).toEqual([])
    }
  })

  it('arms the 5 s retry for the codes next to the certificate range and for other network errors', async () => {
    // -199 and -300 sit just outside -200..-299, and -107 (ERR_SSL_PROTOCOL_ERROR) is no certificate error
    for (const code of [-199, -300, -107, -105, -2]) {
      const w = await onlineWorld()
      w.contents().emit('did-fail-load', {}, code, 'ERR_SOMETHING', `${ORIGIN}/`, true)
      expect(w.contents().loads, String(code)).toEqual([`${ORIGIN}/`, OFFLINE_URL])
      expect(armed(w).map((t) => t.ms), String(code)).toEqual([5_000])
    }
  })

  describe('the guards behind the schedule each stop something', () => {
    const asConnection = (w: W, answer: () => unknown) => { (w.connect as unknown as { connection: () => unknown }).connection = answer }
    /** Holds the next kick open; the returned function lets it finish. */
    const holdKick = (w: W) => {
      let release: () => void = () => {}
      w.connect.kick.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ ok: true }) }))
      return () => release()
    }

    it('a step that comes due kicks nothing unless the connection is this hub, online', async () => {
      for (const answer of [
        () => hubState('retrying', 'unreachable'),
        () => hubState('refused', 'node_changed'),
        () => ({ mode: 'local' }),
        () => ({ mode: 'local', id: ID, state: 'online' }),
        () => hubState('online', null, { id: 'ffff0000' }),
        () => { throw new Error('no connection') },
      ]) {
        const w = await onlineWorld()
        failHub(w)
        asConnection(w, answer)
        await fire(w, 5_000)
        expect(w.connect.kick).not.toHaveBeenCalled()
        expect(armed(w)).toEqual([])
      }
    })

    it('a failed load while the app is stopping, or while the connection reads refused, arms nothing', async () => {
      const stopping = await onlineWorld()
      stopping.connect.set(hubState('retrying', 'stopped'))
      await settle()
      failHub(stopping)
      expect(armed(stopping)).toEqual([])
      expect(stopping.contents().loads.at(-1)).toBe(OFFLINE_URL)
      // refused while the hub page is still on screen cannot happen through a connection change (the
      // offline file replaces the page at once), so the connection is made to answer it directly
      const refused = await onlineWorld()
      asConnection(refused, () => hubState('refused', 'node_changed'))
      failHub(refused)
      expect(armed(refused)).toEqual([])
      expect(refused.contents().loads.at(-1)).toBe(OFFLINE_URL)
      const broken = await onlineWorld()
      asConnection(broken, () => { throw new Error('no connection') })
      failHub(broken)
      expect(armed(broken)).toEqual([])
    })

    it('a retry whose kick is still running arms nothing when the hub was switched or the view destroyed meanwhile', async () => {
      const switched = await onlineWorld()
      failHub(switched)
      const releaseSwitched = holdKick(switched)
      await fire(switched, 5_000)
      switched.connect.set(hubState('online', null, { id: 'ffff0000' }))
      await settle()
      // (the switch itself waits on a timer of its own, also 5 s: only a new timer after the kick ends counts)
      const timersBefore = switched.timers.length
      releaseSwitched()
      await settle()
      expect(switched.timers).toHaveLength(timersBefore)

      const destroyed = await onlineWorld()
      failHub(destroyed)
      const releaseDestroyed = holdKick(destroyed)
      await fire(destroyed, 5_000)
      destroyed.hub.destroy()
      releaseDestroyed()
      await settle()
      expect(armed(destroyed)).toEqual([])
    })

    it('a retry whose kick ends refused arms nothing', async () => {
      const w = await onlineWorld()
      failHub(w)
      const release = holdKick(w)
      await fire(w, 5_000)
      w.connect.set(hubState('refused', 'node_changed'))
      await settle()
      release()
      await settle()
      expect(armed(w)).toEqual([])
    })

    it('a step armed by a load that failed during the kick is not armed a second time', async () => {
      const w = await onlineWorld()
      failHub(w)
      const release = holdKick(w)
      await fire(w, 5_000)
      // while the kick runs the state comes back online, the view loads the page, and that load fails
      w.connect.set(hubState('retrying', 'unreachable'))
      w.connect.set(hubState('online'))
      await settle()
      expect(w.contents().loads.at(-1)).toBe(`${ORIGIN}/`)
      failHub(w)
      expect(armed(w).map((t) => t.ms)).toEqual([15_000])
      // the header is not there yet, so the retry itself loads nothing
      w.connect.deviceHeaderFor.mockImplementation(() => null)
      release()
      await settle()
      expect(w.contents().loads.at(-1)).toBe(OFFLINE_URL)
      expect(armed(w).map((t) => t.ms)).toEqual([15_000])
      expect(w.timers.filter((t) => STEPS.includes(t.ms))).toHaveLength(2)
    })
  })

  it('arms nothing while refused, clears a waiting retry when refused, and a late timer does nothing', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    w.connect.set(hubState('refused', 'node_changed'))
    await settle()
    expect(armed(w)).toEqual([])
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(w.contents().loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    // the Retry button still works while refused, as today
    expect(await w.hub.retry()).toEqual({ ok: true })
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
  })

  it('stops when the app stops (the connection says stopped)', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    w.connect.set(hubState('retrying', 'stopped'))
    await settle()
    expect(w.clearedTimers).toContain(timer!.id)
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
  })

  it('dropping the view clears the timer, and a late timer loads nothing', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    const contents = w.contents()
    w.connect.set({ mode: 'local' })
    await settle()
    expect(w.clearedTimers).toContain(timer!.id)
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(contents.loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
  })

  it('switching to another hub clears the timer, and a late timer loads nothing in either view', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    const first = w.contents()
    w.connect.set(hubState('online', null, { id: 'ffff0000' }))
    await settle()
    expect(w.views).toHaveLength(2)
    expect(w.clearedTimers).toContain(timer!.id)
    const second = w.contents()
    const before = second.loads.length
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
    expect(first.loads).toEqual([`${ORIGIN}/`, OFFLINE_URL])
    expect(second.loads).toHaveLength(before)
  })

  it('destroy() clears the timer, and a late timer does nothing', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    w.hub.destroy()
    expect(w.clearedTimers).toContain(timer!.id)
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
  })

  it('a page that closes its own view clears the timer', async () => {
    const w = await onlineWorld()
    failHub(w)
    const [timer] = armed(w)
    w.contents().close()
    expect(w.clearedTimers).toContain(timer!.id)
    timer!.fn()
    await settle()
    expect(w.connect.kick).not.toHaveBeenCalled()
  })

  it('an offline file that fails to load arms nothing', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    w.contents().emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', OFFLINE_URL, true)
    w.contents().emit('render-process-gone', {}, { reason: 'crashed' })
    expect(w.contents().loads).toEqual([OFFLINE_URL])
    expect(armed(w)).toEqual([])
  })
})

describe('createHubView: which view is on top', () => {
  it('keeps This Mac on top until asked, and switches with show()', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.current()).toBeNull()
    expect(w.view().visible).toBe(false)
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.view().visible).toBe(true)
    expect(w.hub.current()).toBe(ID)
    expect(w.log.at(-1)).toBe(`focus ${w.contents().id}`)
    expect(w.hub.show(null)).toEqual({ ok: true, showing: null })
    expect(w.view().visible).toBe(false)
    expect(w.log.at(-1)).toBe(`focus ${w.local.id}`)
  })

  it('refuses an id that is not the active hub', async () => {
    const w = world()
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'not_found' })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show('ffff0000')).toEqual({ ok: false, reason: 'not_found' })
    expect(w.hub.show('nope')).toEqual({ ok: false, reason: 'bad_id' })
    expect(w.hub.show(42)).toEqual({ ok: false, reason: 'bad_id' })
    expect(w.hub.current()).toBeNull()
  })

  it('shows the hub chosen before its view was made once it exists', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'connecting'))
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    await settle()
    expect(w.view().visible).toBe(true)
  })

  it('closes itself when its window closes, keeping the partition’s storage', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const changesBefore = w.changes.mock.calls.length
    w.window.emit('closed')
    expect(w.contents().destroyed).toBe(true)
    expect(w.ses().cleared).toBe(0)
    // its own close is not taken for the page closing itself: nothing more is announced
    expect(w.changes.mock.calls.length).toBe(changesBefore)
    // closed first, so what the page writes as it goes is in the session; written in will-quit by flush()
    expect(w.ses().flushed).toBe(0)
    w.hub.flush()
    expect(w.ses().flushed).toBe(1)
    expect(w.log.indexOf('close')).toBeLessThan(w.log.indexOf(`flush persist:hub-${ID}`))
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'destroyed' })
  })

  it('destroy() closes the view and keeps the partition’s storage', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.destroy()
    expect(w.contents().destroyed).toBe(true)
    expect(w.ses().cleared).toBe(0)
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'destroyed' })
    w.connect.set(hubState('refused', 'refused'))
    await settle()
    expect(w.views).toHaveLength(1)
  })
})

describe('createHubView: navigation and links', () => {
  async function shown() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    return w
  }

  it('lets the page navigate on the hub origin and to the offline file', async () => {
    const w = await shown()
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      for (const url of [`${ORIGIN}/?x`, OFFLINE_URL]) {
        const event = navEvent(url)
        w.contents().emit(name, event, url)
        expect(event.defaultPrevented, `${name} ${url}`).toBe(false)
      }
    }
  })

  it.each(['will-navigate', 'will-frame-navigate', 'will-redirect'])('%s off the origin is prevented, and opens nothing without a fresh input', async (name) => {
    const w = await shown()
    const event = navEvent('https://elsewhere.example.com/')
    w.contents().emit(name, event, event.url)
    expect(event.defaultPrevented).toBe(true)
    expect(w.opened).toEqual([])
  })

  it('a prevented top-level http(s) navigation opens externally only with focus and input under 5 seconds old, once per input', async () => {
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    w.clock.t += 4_000
    const first = navEvent('https://elsewhere.example.com/a')
    w.contents().emit('will-navigate', first, first.url)
    expect(first.defaultPrevented).toBe(true)
    expect(w.opened).toEqual(['https://elsewhere.example.com/a'])
    // the input was used up
    const second = navEvent('https://elsewhere.example.com/b')
    w.contents().emit('will-navigate', second, second.url)
    expect(w.opened).toEqual(['https://elsewhere.example.com/a'])
  })

  it('counts a mouse press as input, but not a mouse move', async () => {
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('input-event', {}, { type: 'mouseMove' })
    const moved = navEvent('https://elsewhere.example.com/m')
    w.contents().emit('will-navigate', moved, moved.url)
    expect(w.opened).toEqual([])
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    const clicked = navEvent('https://elsewhere.example.com/c')
    w.contents().emit('will-navigate', clicked, clicked.url)
    expect(w.opened).toEqual(['https://elsewhere.example.com/c'])
  })

  it('opens nothing for stale input, without focus, for a sub-frame, or for a scheme that is not http(s)', async () => {
    const w = await shown()
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    w.contents().focused = false
    const unfocused = navEvent('https://elsewhere.example.com/u')
    w.contents().emit('will-navigate', unfocused, unfocused.url)
    w.contents().focused = true
    w.clock.t += 5_000
    const stale = navEvent('https://elsewhere.example.com/s')
    w.contents().emit('will-navigate', stale, stale.url)
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    const frame = navEvent('https://elsewhere.example.com/f', false)
    w.contents().emit('will-frame-navigate', frame)
    for (const url of ['file:///etc/passwd', 'mailto:owner@example.com', 'javascript:alert(1)', 'x-apple-script:run']) {
      const event = navEvent(url)
      w.contents().emit('will-navigate', event, url)
      expect(event.defaultPrevented).toBe(true)
    }
    expect(w.opened).toEqual([])
  })

  it('denies every new window, and opens an http(s) one externally under the same rule', async () => {
    const w = await shown()
    const open = w.contents().windowOpen!
    expect(open({ url: 'https://elsewhere.example.com/w' })).toEqual({ action: 'deny' })
    expect(w.opened).toEqual([])
    w.contents().focused = true
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    expect(open({ url: `${ORIGIN}/elsewhere` })).toEqual({ action: 'deny' })
    expect(w.opened).toEqual([`${ORIGIN}/elsewhere`])
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    expect(open({ url: 'file:///Applications/Calculator.app' })).toEqual({ action: 'deny' })
    expect(w.opened).toEqual([`${ORIGIN}/elsewhere`])
  })

  it('registers no certificate-error handler', async () => {
    const w = await shown()
    expect(w.contents().listenerCount('certificate-error')).toBe(0)
  })
})

describe('createHubView: review round 1', () => {
  async function online(options: WorldOptions = {}) {
    const w = world(options)
    w.connect.set(hubState('online'))
    await settle()
    return w
  }

  it('answers a client-certificate request from the hub view with none, so no identity in the store is offered', async () => {
    const w = await online()
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    w.contents().emit('select-client-certificate', event, 'https://elsewhere.example.com/', [{ subjectName: 'me' }], callback)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(callback.mock.calls).toEqual([[]])
  })

  it('closes developer tools on the hub view in a packaged app, and keeps them in a checkout build', async () => {
    const packaged = await online({ isPackaged: true })
    packaged.contents().emit('devtools-opened')
    expect(packaged.contents().devtoolsClosed).toBe(1)
    const checkout = await online({ isPackaged: false })
    checkout.contents().emit('devtools-opened')
    expect(checkout.contents().devtoolsClosed).toBe(0)
    // not told: treated as packaged
    const unsaid = await online()
    unsaid.contents().emit('devtools-opened')
    expect(unsaid.contents().devtoolsClosed).toBe(1)
  })

  it('adds the device header only for its own partition’s origin, whatever deviceHeaderFor says for the hub active now', async () => {
    const w = await online()
    // the hub being replaced: deviceHeaderFor already answers for the new hub's origin
    w.connect.deviceHeaderFor.mockImplementation((url: unknown) => (String(url).startsWith('https://other.example.ts.net/') ? 'B-secret' : null))
    let answer: unknown
    w.ses().beforeSend!({ url: 'https://other.example.ts.net/api/items', requestHeaders: {} }, (response) => { answer = response })
    expect(answer).toEqual({ requestHeaders: {} })
    w.connect.deviceHeaderFor.mockImplementation(() => SECRET)
    w.ses().beforeSend!({ url: `${ORIGIN}/api/items?x=1`, requestHeaders: {} }, (response) => { answer = response })
    expect(answer).toEqual({ requestHeaders: { 'X-Agent-Inbox-Device': SECRET } })
    // asked with the request's own URL, the one the controller decides on
    expect(w.connect.deviceHeaderFor).toHaveBeenLastCalledWith(`${ORIGIN}/api/items?x=1`)
  })

  describe('a hub page that closes itself', () => {
    it('drops the dead view, shows This Mac, and makes a fresh one at the next connection change', async () => {
      const w = await online()
      w.hub.show(ID)
      const first = w.contents()
      first.destroyed = true
      first.emit('destroyed')
      expect(w.window.children).toEqual([])
      expect(w.hub.current()).toBeNull()
      expect(w.log.at(-1)).toBe(`focus ${w.local.id}`)
      // its partition keeps its storage: the hub did not go away
      expect(w.ses().cleared).toBe(0)
      w.connect.set(hubState('retrying', 'unreachable'))
      await settle()
      expect(w.views).toHaveLength(2)
      expect(w.window.children).toEqual([w.view()])
      expect(w.contents().loads).toEqual([OFFLINE_URL])
    })

    it('makes a fresh one when show(id) asks', async () => {
      const w = await online()
      w.contents().destroyed = true
      w.contents().emit('destroyed')
      expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
      await settle()
      expect(w.views).toHaveLength(2)
      expect(w.view().visible).toBe(true)
      expect(w.contents().loads).toEqual([`${ORIGIN}/`])
    })

    it('makes at most 3 fresh views a minute, then stays on This Mac until show() after the minute', async () => {
      const w = await online()
      for (let i = 0; i < 3; i += 1) {
        w.contents().destroyed = true
        w.contents().emit('destroyed')
        w.connect.set(hubState(i % 2 === 0 ? 'retrying' : 'online', i % 2 === 0 ? 'unreachable' : null))
        await settle()
      }
      expect(w.views).toHaveLength(4)
      w.contents().destroyed = true
      w.contents().emit('destroyed')
      w.connect.set(hubState('retrying', 'unreachable'))
      await settle()
      expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'busy' })
      await settle()
      expect(w.views).toHaveLength(4)
      expect(w.window.children).toEqual([])
      expect(w.hub.current()).toBeNull()
      w.clock.t += 60_000
      w.connect.set(hubState('online'))
      await settle()
      expect(w.views).toHaveLength(4)
      expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
      await settle()
      expect(w.views).toHaveLength(5)
    })

    it('does not count the view this module closed itself', async () => {
      const w = await online()
      w.connect.set(hubState('online', null, { id: 'ffff0000' }))
      await settle()
      // the first view closed by the replace emitted destroyed; the new one stands
      expect(w.views).toHaveLength(2)
      expect(w.window.children).toEqual([w.view()])
    })
  })

  describe('forgetting clears the partition, bounded', () => {
    it('cleared() waits for clearData', async () => {
      const w = await online()
      let release!: () => void
      w.ses().clearing = () => new Promise<void>((resolve) => { release = resolve })
      w.connect.set({ mode: 'local' })
      let done = false
      void w.hub.cleared().then(() => { done = true })
      await settle()
      expect(done).toBe(false)
      release()
      await settle()
      expect(done).toBe(true)
    })

    it('cleared() gives up after 5 seconds', async () => {
      const w = await online()
      w.ses().clearing = () => new Promise<void>(() => {})
      w.connect.set({ mode: 'local' })
      let done = false
      void w.hub.cleared().then(() => { done = true })
      await settle()
      expect(done).toBe(false)
      const timer = w.timers.find((t) => t.ms === 5_000)!
      expect(timer).toBeDefined()
      timer.fn()
      await settle()
      expect(done).toBe(true)
    })

    it('clears a partition still being set up when its hub is dropped, and never makes its view', async () => {
      const w = world()
      let release!: () => void
      w.connect.store.hold = new Promise<void>((resolve) => { release = resolve })
      w.connect.set(hubState('online'))
      await settle()
      w.connect.set({ mode: 'local' })
      await settle()
      expect(w.sessions.get(`persist:hub-${ID}`)?.cleared).toBe(1)
      release()
      await settle()
      expect(w.views).toHaveLength(0)
    })
  })

  describe('at start, clears every hub partition but the stored hub’s', () => {
    const NAMES = ['hub-0123abcd', 'hub-ffff0000', 'hub-aaaaaaaa', 'hub-XYZ', 'hub-0123abcd0', 'other', 'hub-0123ABCD']

    it('asks each other hub-<8 hex> partition’s session to clear, and never the stored one', async () => {
      const w = world({ partitions: () => NAMES, stored: ID })
      await settle()
      expect([...w.sessions.entries()].filter(([, s]) => s.cleared > 0).map(([name]) => name).sort()).toEqual(['persist:hub-aaaaaaaa', 'persist:hub-ffff0000'])
    })

    it('clears every one with no stored hub', async () => {
      const w = world({ partitions: () => NAMES, stored: null })
      await settle()
      expect([...w.sessions.entries()].filter(([, s]) => s.cleared > 0).map(([name]) => name).sort()).toEqual(['persist:hub-0123abcd', 'persist:hub-aaaaaaaa', 'persist:hub-ffff0000'])
    })

    it('clears nothing while the store has a problem, or when the folder cannot be read', async () => {
      const troubled = world({ partitions: () => NAMES, stored: null, problem: 'unreadable' })
      await settle()
      expect([...troubled.sessions.values()].filter((s) => s.cleared > 0)).toEqual([])
      const unreadable = world({ partitions: () => { throw new Error('ENOENT') }, stored: null })
      await settle()
      expect([...unreadable.sessions.values()].filter((s) => s.cleared > 0)).toEqual([])
    })

    it('never clears the partition of a hub that became active meanwhile', async () => {
      // the sweep read a store with no hub; then a connect made this one active before it cleared
      const w = world({ partitions: () => NAMES, stored: null })
      w.connect.store.stored = undefined
      w.connect.set(hubState('online'))
      await settle()
      expect(w.ses().cleared).toBe(0)
      expect(w.contents().loads).toEqual([`${ORIGIN}/`])
    })
  })

  it('a retry whose hub was replaced during the check loads nothing into either view', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    const first = w.contents()
    w.connect.kick.mockImplementationOnce(async () => {
      w.connect.set(hubState('retrying', 'unreachable', { id: 'ffff0000' }))
      await settle()
      w.connect.set(hubState('online', null, { id: 'ffff0000' }))
      return { ok: true }
    })
    expect(await w.hub.retry()).toEqual({ ok: false })
    expect(first.loads).toEqual([OFFLINE_URL])
    await settle()
    expect(w.contents().loads).toEqual([OFFLINE_URL, `${ORIGIN}/`])
  })

  it('tells the page of a change only while it shows the hub or the offline file', async () => {
    const w = await online()
    const before = w.contents().sent.length
    w.contents().url = 'https://elsewhere.example.com/'
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(w.contents().sent.length).toBe(before)
  })

  it('a sub-frame redirect off the origin is prevented and never opens anything, even with fresh input', async () => {
    const w = await online()
    w.hub.show(ID)
    w.contents().focused = true
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    const event = navEvent('https://elsewhere.example.com/r', false)
    w.contents().emit('will-redirect', event, event.url)
    expect(event.defaultPrevented).toBe(true)
    expect(w.opened).toEqual([])
  })
})

describe('trustedDeskSender', () => {
  async function shown() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    return w
  }
  const frame = (url: string, parent: unknown = null) => ({ url, parent })

  it('accepts the hub view’s top frame on the hub origin, and on the offline file', async () => {
    const w = await shown()
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(`${ORIGIN}/#x`) }, w.view(), ORIGIN, OFFLINE_URL)).toBe('hub')
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(OFFLINE_URL) }, w.view(), ORIGIN, OFFLINE_URL)).toBe('offline')
    expect(w.hub.trusts({ sender: w.contents(), senderFrame: frame(`${ORIGIN}/`) })).toBe('hub')
  })

  it('refuses a sub-frame, even on the hub origin', async () => {
    const w = await shown()
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(`${ORIGIN}/`, { url: `${ORIGIN}/` }) }, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: { url: `${ORIGIN}/` } }, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
  })

  it('refuses the view once it shows anything else', async () => {
    const w = await shown()
    for (const url of ['https://elsewhere.example.com/', 'http://127.0.0.1:4319/', `${OFFLINE_URL}?x`, 'about:blank', 'chrome-error://chromewebdata/']) {
      expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(url) }, w.view(), ORIGIN, OFFLINE_URL), url).toBeNull()
    }
  })

  it('refuses the local window’s webContents, whatever its frame says', async () => {
    const w = await shown()
    expect(trustedDeskSender({ sender: w.local, senderFrame: frame(`${ORIGIN}/`) }, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
    expect(w.hub.trusts({ sender: w.local, senderFrame: frame(`${ORIGIN}/`) })).toBeNull()
  })

  it('refuses a destroyed view, no view, no frame and no event', async () => {
    const w = await shown()
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: null }, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
    expect(trustedDeskSender(null, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(`${ORIGIN}/`) }, null, ORIGIN, OFFLINE_URL)).toBeNull()
    w.contents().destroyed = true
    expect(trustedDeskSender({ sender: w.contents(), senderFrame: frame(`${ORIGIN}/`) }, w.view(), ORIGIN, OFFLINE_URL)).toBeNull()
  })
})

// #617 PR 4b
describe('createHubView: takeGesture(event), Open desk’s gesture check', () => {
  async function shown() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    return w
  }
  const hubEvent = (w: Awaited<ReturnType<typeof shown>>, url = `${ORIGIN}/`, parent: unknown = null) => ({ sender: w.contents(), senderFrame: { url, parent } })

  it('answers the hub’s id for the hub page’s top frame with focus and a press under 5 seconds old, and uses the press up', async () => {
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    w.clock.t += 4_999
    expect(w.hub.takeGesture(hubEvent(w))).toBe(ID)
    expect(w.hub.takeGesture(hubEvent(w))).toBeNull()
    w.contents().emit('before-input-event', {}, { type: 'keyDown' })
    expect(w.hub.takeGesture(hubEvent(w))).toBe(ID)
  })

  it('shares the press with links: one press opens one link or one desk', async () => {
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    expect(w.hub.takeGesture(hubEvent(w))).toBe(ID)
    const nav = navEvent('https://elsewhere.example.com/a')
    w.contents().emit('will-navigate', nav, nav.url)
    expect(w.opened).toEqual([])
  })

  it('answers null, using nothing up, for stale input, no focus, a mouse move, the offline file, a sub-frame or another sender', async () => {
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('input-event', {}, { type: 'mouseMove' })
    expect(w.hub.takeGesture(hubEvent(w))).toBeNull()
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    expect(w.hub.takeGesture(hubEvent(w, OFFLINE_URL))).toBeNull()
    expect(w.hub.takeGesture(hubEvent(w, `${ORIGIN}/`, { url: `${ORIGIN}/` }))).toBeNull()
    expect(w.hub.takeGesture({ sender: w.local, senderFrame: { url: `${ORIGIN}/`, parent: null } })).toBeNull()
    expect(w.hub.takeGesture(null)).toBeNull()
    w.contents().focused = false
    expect(w.hub.takeGesture(hubEvent(w))).toBeNull()
    w.contents().focused = true
    // none of those used the press
    expect(w.hub.takeGesture(hubEvent(w))).toBe(ID)
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    w.clock.t += 5_000
    expect(w.hub.takeGesture(hubEvent(w))).toBeNull()
  })

  it('answers null with no view, and after destroy()', async () => {
    const empty = world()
    expect(empty.hub.takeGesture({ sender: {}, senderFrame: { url: `${ORIGIN}/`, parent: null } })).toBeNull()
    const w = await shown()
    w.contents().focused = true
    w.contents().emit('input-event', {}, { type: 'mouseDown' })
    const event = hubEvent(w)
    w.hub.destroy()
    expect(w.hub.takeGesture(event)).toBeNull()
  })
})

// electron.d.ts (the installed Electron): before-input-event hands a keyboard Input whose type is keyDown or
// keyUp, with `isAutoRepeat: boolean`; input-event hands an InputEvent, which marks a repeat with
// 'isautorepeat' in its optional `modifiers`. main.cjs's All window counts presses by the same rule.
describe('pressStart: only the start of a press', () => {
  it('is a mouseDown, a rawKeyDown or a keyDown, with or without modifiers', () => {
    for (const input of [{ type: 'mouseDown' }, { type: 'rawKeyDown' }, { type: 'keyDown' }, { type: 'mouseDown', modifiers: ['leftbuttondown'] },
      { type: 'keyDown', modifiers: ['shift'] }, { type: 'keyDown', isAutoRepeat: false }, { type: 'keyDown', isAutoRepeat: false, modifiers: [] }]) {
      expect(pressStart(input), JSON.stringify(input)).toBe(true)
    }
  })

  it('is never a repeat, in either form, nor a modifiers that cannot be read', () => {
    for (const type of ['rawKeyDown', 'keyDown']) {
      for (const input of [{ type, modifiers: ['isautorepeat'] }, { type, modifiers: ['shift', 'isautorepeat'] }, { type, isAutoRepeat: true },
        { type, isAutoRepeat: true, modifiers: [] }, { type, isAutoRepeat: false, modifiers: ['isautorepeat'] }, { type, isAutoRepeat: 1 },
        { type, modifiers: 'isautorepeat' }, { type, modifiers: null }]) {
        expect(pressStart(input), JSON.stringify(input)).toBe(false)
      }
    }
  })

  it('is never the rest of a press, a hover, touch, a gesture or something that is not an input', () => {
    for (const type of ['undefined', 'mouseUp', 'mouseMove', 'mouseEnter', 'mouseLeave', 'contextMenu', 'mouseWheel', 'keyUp', 'char', 'gestureTap',
      'gestureTapDown', 'gestureLongPress', 'touchStart', 'touchEnd', 'pointerDown', 'pointerUp', 'MouseDown']) {
      expect(pressStart({ type }), type).toBe(false)
    }
    for (const input of [undefined, null, 'mouseDown', 7, [], { type: ['mouseDown'] }]) expect(pressStart(input), String(input)).toBe(false)
  })
})

// One press arms the view's gate once, at its start. A click arrives as mouseDown then mouseUp, a key as
// before-input-event's keyDown with input-event's rawKeyDown, then char and keyUp from both: had every one
// of those armed it again, a page could take one action on mousedown and another on click from one press.
describe('createHubView: one press pays for one action', () => {
  async function shown() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    w.contents().focused = true
    return w
  }
  type W = Awaited<ReturnType<typeof shown>>
  const take = (w: W) => w.hub.takeGesture({ sender: w.contents(), senderFrame: { url: `${ORIGIN}/`, parent: null } })
  const open = (w: W, url: string) => w.contents().windowOpen!({ url })
  const input = (w: W, sent: unknown) => w.contents().emit('input-event', {}, sent)
  const before = (w: W, sent: unknown) => {
    const event = { defaultPrevented: false, preventDefault() { event.defaultPrevented = true } }
    w.contents().emit('before-input-event', event, sent)
    return event
  }
  const key = (type: string, k: string, extra: Record<string, unknown> = {}) =>
    ({ type, key: k, code: k, meta: false, control: false, alt: false, shift: false, isAutoRepeat: false, ...extra })
  // a key going down, as Electron hands it to both listeners
  const keyDown = (w: W, k: string) => {
    before(w, key('keyDown', k))
    input(w, { type: 'rawKeyDown', modifiers: [] })
  }
  // the rest of the same key: its char and its key going up
  const keyRest = (w: W, k: string) => {
    input(w, { type: 'char', modifiers: [] })
    before(w, key('keyUp', k))
    input(w, { type: 'keyUp', modifiers: [] })
  }

  it('a click: its mouseDown arms the gate, and its mouseUp does not arm it again once spent', async () => {
    const w = await shown()
    input(w, { type: 'mouseDown', modifiers: ['leftbuttondown'] })
    expect(take(w)).toBe(ID)
    input(w, { type: 'mouseUp', modifiers: [] })
    expect(take(w)).toBeNull()
    input(w, { type: 'mouseDown', modifiers: ['leftbuttondown'] })
    open(w, 'https://elsewhere.example.com/a')
    input(w, { type: 'mouseUp', modifiers: [] })
    open(w, 'https://elsewhere.example.com/b')
    expect(w.opened).toEqual(['https://elsewhere.example.com/a'])
  })

  it('a key: its key down arms the gate, and its char and keyUp do not arm it again once spent', async () => {
    const w = await shown()
    keyDown(w, 'Enter')
    open(w, 'https://elsewhere.example.com/a')
    keyRest(w, 'Enter')
    open(w, 'https://elsewhere.example.com/b')
    expect(take(w)).toBeNull()
    expect(w.opened).toEqual(['https://elsewhere.example.com/a'])
    keyDown(w, 'Enter')
    expect(take(w)).toBe(ID)
    keyRest(w, 'Enter')
    expect(take(w)).toBeNull()
  })

  it('a held key: its repeats never arm the gate, in either listener’s form', async () => {
    const w = await shown()
    keyDown(w, 'a')
    expect(take(w)).toBe(ID)
    for (let i = 0; i < 3; i++) {
      before(w, key('keyDown', 'a', { isAutoRepeat: true }))
      input(w, { type: 'rawKeyDown', modifiers: ['isautorepeat'] })
      input(w, { type: 'char', modifiers: ['isautorepeat'] })
      expect(take(w)).toBeNull()
    }
    for (const sent of [{ type: 'keyDown', modifiers: ['isautorepeat'] }, { type: 'rawKeyDown', isAutoRepeat: true }]) {
      input(w, sent)
      expect(take(w), JSON.stringify(sent)).toBeNull()
    }
  })

  it('Space on a button: the page acts on key up, and finds the press its key down armed, once', async () => {
    const w = await shown()
    keyDown(w, ' ')
    w.clock.t += 400
    keyRest(w, ' ')
    expect(take(w)).toBe(ID)
    expect(take(w)).toBeNull()
    keyDown(w, ' ')
    w.clock.t += 4_999
    keyRest(w, ' ')
    open(w, 'https://elsewhere.example.com/a')
    open(w, 'https://elsewhere.example.com/b')
    expect(w.opened).toEqual(['https://elsewhere.example.com/a'])
  })

  it('two separate presses pay for two actions', async () => {
    const w = await shown()
    input(w, { type: 'mouseDown', modifiers: [] })
    input(w, { type: 'mouseUp', modifiers: [] })
    expect(take(w)).toBe(ID)
    input(w, { type: 'mouseDown', modifiers: [] })
    input(w, { type: 'mouseUp', modifiers: [] })
    open(w, 'https://elsewhere.example.com/a')
    keyDown(w, 'Enter')
    expect(take(w)).toBe(ID)
    keyRest(w, 'Enter')
    keyDown(w, 'Enter')
    open(w, 'https://elsewhere.example.com/b')
    expect(w.opened).toEqual(['https://elsewhere.example.com/a', 'https://elsewhere.example.com/b'])
  })

  it('the Settings shortcut is kept from the page, asks once, and arms nothing, held or not, its Cmd key included', async () => {
    const asked = vi.fn()
    const w = world({ onSettingsKey: asked })
    w.connect.set(hubState('online'))
    await settle()
    w.hub.show(ID)
    w.contents().focused = true
    // Cmd goes down on its own first, and the page sees it as a press start
    before(w, key('keyDown', 'Meta', { meta: true }))
    input(w, { type: 'rawKeyDown', modifiers: ['meta'] })
    const first = before(w, key('keyDown', ',', { meta: true }))
    const held = before(w, key('keyDown', ',', { meta: true, isAutoRepeat: true }))
    expect([first.defaultPrevented, held.defaultPrevented]).toEqual([true, true])
    expect(asked).toHaveBeenCalledTimes(1)
    expect(take(w)).toBeNull()
    open(w, 'https://elsewhere.example.com/a')
    expect(w.opened).toEqual([])
    // the key that follows is the page's own press again
    keyDown(w, 'Enter')
    expect(take(w)).toBe(ID)
  })

  it('a mouse move, a wheel, touch, a gesture, and input that is not an object arm nothing', async () => {
    const w = await shown()
    for (const type of ['mouseMove', 'mouseWheel', 'mouseEnter', 'contextMenu', 'gestureTap', 'touchStart', 'touchEnd', 'pointerDown']) input(w, { type, modifiers: [] })
    for (const sent of [undefined, null, 'mouseDown', 7, { type: ['mouseDown'] }]) {
      input(w, sent)
      expect(() => before(w, sent)).not.toThrow()
    }
    expect(take(w)).toBeNull()
    open(w, 'https://elsewhere.example.com/a')
    expect(w.opened).toEqual([])
  })
})

// ── the IPC ─────────────────────────────────────────────────────────────────────

const PEERS = JSON.stringify({
  Version: '1.102.4-synthetic', BackendState: 'Running', MagicDNSSuffix: 'example.ts.net',
  Self: { ID: 'nLaptopCNTRL', HostName: 'laptop', DNSName: 'laptop.example.ts.net.', UserID: 7004356810051234 },
  Peer: { 'nodekey:hub': { ID: 'nHubStable1CNTRL', HostName: 'hub', DNSName: `${HOST}.`, UserID: 7004356810051234 } },
  User: { 7004356810051234: { ID: 7004356810051234, LoginName: 'owner@example.com' } },
})
const DEVICE = '3f9c0a1b2d4e5f60'

function fakeSafeStorage() {
  const flip = (bytes: Uint8Array) => Buffer.from(bytes.map((b) => b ^ 0x5a))
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.concat([Buffer.from('v10'), flip(Buffer.from(text, 'utf8'))]),
    decryptString: (blob: Buffer) => flip(blob.subarray(3)).toString('utf8'),
  }
}

const marked = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'x-agent-inbox-remote-boundary': 'tailnet-v1' } })

/** The real controller, connected to a hub through fake Tailscale, fetch and safeStorage. */
function realConnect(confirmDeskCommand?: (command: string) => boolean) {
  const dir = scratchDir('hv-')
  return createRemoteConnect({
    ...(confirmDeskCommand ? { confirmDeskCommand } : {}),
    filePath: join(dir, 'remote-connect.json'),
    execFile: fakeTailscale({ peers: { raw: PEERS } }),
    exists: cliExists,
    fetch: async (input: unknown) => {
      const url = String(input)
      if (url === `${ORIGIN}/api/remote/pair`) return marked({ ok: true, device: DEVICE, secret: SECRET })
      if (url === `${ORIGIN}/api/version`) return marked({ current: '2.12.0', machine: 'studio' })
      return new Response('no', { status: 404 })
    },
    safeStorage: fakeSafeStorage(),
    platform: 'darwin',
    hostname: () => 'laptop.local',
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  })
}

function ipcWorld(options: { connect?: ReturnType<typeof createRemoteConnect> | null; owned?: boolean; hubView?: unknown; deskOpen?: unknown; hubUpdate?: unknown; hubShared?: unknown; hubFiles?: unknown; signIn?: unknown; openSettings?: unknown; onForget?: (id: string) => void; shared?: unknown; onDeskCommand?: () => void } = {}) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  // Settings slice 2: the one synchronous channel (ipcMain.on), the view preferences the hub view's preload seeds
  const syncHandlers = new Map<string, (event: { returnValue?: unknown }, ...args: unknown[]) => void>()
  const owner = { id: 7 }
  const hubContents = { id: 8, isDestroyed: () => false }
  const settled = vi.fn(async () => {})
  const isOwned = vi.fn((event: { sender: unknown }) => (options.owned ?? true) && event.sender === owner)
  const shows: unknown[] = []
  const chosenArgs: unknown[] = []
  const retries: unknown[] = []
  const pageChanges: unknown[] = []
  const hubView = options.hubView === undefined
    ? {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, ORIGIN, OFFLINE_URL),
        show: (id: unknown, chosen: unknown) => { shows.push(id); chosenArgs.push(chosen); return { ok: true, showing: id } },
        showAll: (chosen: unknown) => { shows.push('all'); chosenArgs.push(chosen); return { ok: true } },
        mode: () => 'this',
        current: () => null,
        retry: async () => { retries.push(1); return { ok: true } },
        cleared: async () => {},
        takeGesture: () => null,
        pageChanged: () => { pageChanges.push(1) },
      }
    : options.hubView
  const connect = options.connect === undefined ? realConnect() : options.connect
  registerHubIpc({
    ipcMain: {
      handle: (channel: string, fn: never) => { if (handlers.has(channel)) throw new Error(`twice: ${channel}`); handlers.set(channel, fn) },
      on: (channel: string, fn: never) => { if (syncHandlers.has(channel)) throw new Error(`twice: ${channel}`); syncHandlers.set(channel, fn) },
    },
    settled,
    isOwned: isOwned as never,
    connect: () => connect,
    hubView: () => hubView as never,
    ...(options.deskOpen === undefined ? {} : { deskOpen: () => options.deskOpen as never }),
    ...(options.hubUpdate === undefined ? {} : { hubUpdate: () => options.hubUpdate as never }),
    ...(options.hubShared === undefined ? {} : { hubShared: () => options.hubShared as never }),
    ...(options.hubFiles === undefined ? {} : { hubFiles: () => options.hubFiles as never }),
    ...(options.signIn === undefined ? {} : { signIn: () => options.signIn as never }),
    ...(options.openSettings === undefined ? {} : { openSettings: options.openSettings as never }),
    ...(options.onForget === undefined ? {} : { onForget: options.onForget }),
    ...(options.shared === undefined ? {} : { shared: () => options.shared as never }),
    ...(options.onDeskCommand === undefined ? {} : { onDeskCommand: options.onDeskCommand }),
  })
  const local = { sender: owner, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }
  const hubEvent = { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
  const offlineEvent = { sender: hubContents, senderFrame: { url: OFFLINE_URL, parent: null } }
  const call = (channel: string, event: unknown, ...args: unknown[]) => handlers.get(channel)!(event, ...args)
  /** A synchronous message as ipcRenderer.sendSync sends it: what the handler left in returnValue, or 'unset'. */
  const callSync = (channel: string, event: object, ...args: unknown[]) => {
    const sent: { returnValue?: unknown } = { ...event }
    syncHandlers.get(channel)!(sent, ...args)
    return 'returnValue' in sent ? sent.returnValue : 'unset'
  }
  return { handlers, syncHandlers, call, callSync, local, hubEvent, offlineEvent, owner, hubContents, settled, isOwned, shows, chosenArgs, retries, connect, pageChanges }
}

const UNAVAILABLE = { available: false }

describe('registerHubIpc', () => {
  it('registers exactly the desk and connect channels', () => {
    const w = ipcWorld()
    // #617 PR 4b: desk-available, desk-open and connect-desk-command added deliberately
    expect([...w.handlers.keys()].sort()).toEqual([
      CONNECT_CHANNELS.connect, CONNECT_CHANNELS.forget, CONNECT_CHANNELS.show, CONNECT_CHANNELS.view, CONNECT_CHANNELS.deskCommand,
      CONNECT_CHANNELS.hubUpdate, CONNECT_CHANNELS.hubUpdateStart, CONNECT_CHANNELS.hubShared,
      DESK_CHANNELS.connection, DESK_CHANNELS.retry, DESK_CHANNELS.available, DESK_CHANNELS.open,
      DESK_CHANNELS.filesAvailable, DESK_CHANNELS.openFile,
      DESK_CHANNELS.signInBegin, DESK_CHANNELS.signInOpen, DESK_CHANNELS.signInCancel,
      DESK_CHANNELS.openSettings, DESK_CHANNELS.preferences, CONNECT_CHANNELS.viewPreferences,
      CONNECT_CHANNELS.joinProject, CONNECT_CHANNELS.leaveProject,
      ALL_DESK_CHANNELS.available, ALL_DESK_CHANNELS.open, ALL_DESK_CHANNELS.filesAvailable, ALL_DESK_CHANNELS.openFile,
    ].sort())
    // Task 4.2: the friend's join choice and leave, added deliberately
    expect([CONNECT_CHANNELS.joinProject, CONNECT_CHANNELS.leaveProject]).toEqual(['agent-inbox:connect-join-project', 'agent-inbox:connect-leave-project'])
    // Settings slice 2: This Mac's Settings from the hub's page, and this Mac's view preferences: added deliberately
    expect([DESK_CHANNELS.openSettings, DESK_CHANNELS.preferences, DESK_CHANNELS.preferencesSeed, CONNECT_CHANNELS.viewPreferences])
      .toEqual(['agent-inbox:desk-open-settings', 'agent-inbox:desk-preferences', 'agent-inbox:desk-preferences-seed', 'agent-inbox:connect-view-preferences'])
    // the one synchronous channel: the seed, read by the hub view's preload as the page loads
    expect([...w.syncHandlers.keys()]).toEqual([DESK_CHANNELS.preferencesSeed])
    // the shared location's browser sign-in: added deliberately
    expect([DESK_CHANNELS.signInBegin, DESK_CHANNELS.signInOpen, DESK_CHANNELS.signInCancel])
      .toEqual(['agent-inbox:desk-sign-in-begin', 'agent-inbox:desk-sign-in-open', 'agent-inbox:desk-sign-in-cancel'])
    // #634: added deliberately
    expect([DESK_CHANNELS.filesAvailable, DESK_CHANNELS.openFile]).toEqual(['agent-inbox:desk-files-available', 'agent-inbox:desk-open-file'])
    expect([DESK_CHANNELS.available, DESK_CHANNELS.open, CONNECT_CHANNELS.deskCommand])
      .toEqual(['agent-inbox:desk-available', 'agent-inbox:desk-open', 'agent-inbox:connect-desk-command'])
    // Settings slice 2: the hub's Google Drive in This Mac's Settings, added deliberately
    expect(CONNECT_CHANNELS.hubShared).toBe('agent-inbox:connect-hub-shared')
    // #637: added deliberately
    expect([CONNECT_CHANNELS.hubUpdate, CONNECT_CHANNELS.hubUpdateStart]).toEqual(['agent-inbox:connect-hub-update', 'agent-inbox:connect-hub-update-start'])
  })

  // #637
  it('connect-hub-update and connect-hub-update-start answer the owned local page only, with exactly one hub id', async () => {
    const seen: string[] = []
    const hubUpdate = {
      state: async (id: string) => { seen.push(`state ${id}`); return { ok: true, phase: 'idle' } },
      start: async (id: string) => { seen.push(`start ${id}`); return { ok: true } },
    }
    const w = ipcWorld({ hubUpdate })
    expect(await w.call(CONNECT_CHANNELS.hubUpdate, w.local, '0123abcd')).toEqual({ ok: true, phase: 'idle' })
    expect(await w.call(CONNECT_CHANNELS.hubUpdateStart, w.local, '0123abcd')).toEqual({ ok: true })
    const stranger = { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }
    for (const channel of [CONNECT_CHANNELS.hubUpdate, CONNECT_CHANNELS.hubUpdateStart]) {
      for (const event of [w.hubEvent, w.offlineEvent, stranger]) expect(await w.call(channel, event, '0123abcd')).toEqual(UNAVAILABLE)
      for (const args of [[], ['0123ABCD'], ['0123abcd', 'extra'], [{ id: '0123abcd' }], ['2.15.0'], [null]]) {
        expect(await w.call(channel, w.local, ...args), JSON.stringify(args)).toEqual(UNAVAILABLE)
      }
    }
    expect(seen).toEqual(['state 0123abcd', 'start 0123abcd'])
    // without the module (off macOS, or before the controller exists) both answer unavailable
    const bare = ipcWorld()
    expect(await bare.call(CONNECT_CHANNELS.hubUpdate, bare.local, '0123abcd')).toEqual(UNAVAILABLE)
    expect(await bare.call(CONNECT_CHANNELS.hubUpdateStart, bare.local, '0123abcd')).toEqual(UNAVAILABLE)
  })

  // #701: a guest's hub refuses these, but main does not count on an honest hub
  it('refuses Open desk, a card\u2019s files and the hub\u2019s update while the active pairing is a guest\u2019s, before any handler', async () => {
    const seen: string[] = []
    const deskOpen = { available: async () => { seen.push('desk available'); return { open: true } }, open: async () => { seen.push('desk open'); return { ok: true } } }
    const hubFiles = { available: async () => { seen.push('files available'); return { files: true } }, open: async () => { seen.push('files open'); return { ok: true } } }
    const hubUpdate = { state: async () => { seen.push('update state'); return { ok: true, phase: 'idle' } }, start: async () => { seen.push('update start'); return { ok: true } } }
    let stored: unknown = { id: '0123abcd', machine: 'studio', deskCommand: 'ssh -t studio {attach}', shown: true, guest: true }
    let unreadable = false
    const connect = { storedHub: async () => { if (unreadable) throw new Error('unreadable'); return stored } }
    const w = ipcWorld({ connect: connect as never, deskOpen, hubFiles, hubUpdate })
    const file = { kind: 'item', id: 'i1', path: '/Users/owner/spec.md' }
    const all = async () => [
      await w.call(DESK_CHANNELS.available, w.hubEvent), await w.call(DESK_CHANNELS.open, w.hubEvent, { session: 's1' }),
      await w.call(DESK_CHANNELS.filesAvailable, w.hubEvent), await w.call(DESK_CHANNELS.openFile, w.hubEvent, file),
      await w.call(CONNECT_CHANNELS.hubUpdate, w.local, '0123abcd'), await w.call(CONNECT_CHANNELS.hubUpdateStart, w.local, '0123abcd'),
    ]
    expect(await all()).toEqual([{ open: false }, { ok: false, reason: 'unavailable' }, { files: false }, { ok: false, reason: 'unavailable' }, UNAVAILABLE, UNAVAILABLE])
    // a stored hub that cannot be read is no proof it is the owner's
    unreadable = true
    expect(await all()).toEqual([{ open: false }, { ok: false, reason: 'unavailable' }, { files: false }, { ok: false, reason: 'unavailable' }, UNAVAILABLE, UNAVAILABLE])
    expect(seen).toEqual([])
    // the owner's own hub: each reaches its handler
    unreadable = false
    stored = { id: '0123abcd', machine: 'studio', deskCommand: 'ssh -t studio {attach}', shown: true, guest: false }
    expect(await all()).toEqual([{ open: true }, { ok: true }, { files: true }, { ok: true }, { ok: true, phase: 'idle' }, { ok: true }])
    expect(seen).toEqual(['desk available', 'desk open', 'files available', 'files open', 'update state', 'update start'])
  })

  // All view, release 2: Open desk and a card's file from the laptop's own window, on channels of their own
  describe('the All window\u2019s channels', () => {
    /** A handler that records what reaches it and answers as told. */
    function recordingAll(answers: { available?: unknown; open?: unknown; throws?: boolean } = {}) {
      const seen: unknown[][] = []
      const answer = (name: string, fallback: unknown) => async (event: unknown, args: unknown) => {
        seen.push([name, event, args])
        if (answers.throws) throw new Error('broken')
        return fallback
      }
      return {
        seen,
        desk: { availableFromAll: answer('desk available', answers.available ?? { open: true }), openFromAll: answer('desk open', answers.open ?? { ok: true }), available: answer('hub desk available', { open: true }), open: answer('hub desk open', { ok: true }) },
        files: { availableFromAll: answer('files available', answers.available ?? { files: true }), openFromAll: answer('files open', answers.open ?? { ok: true }), available: answer('hub files available', { files: true }), open: answer('hub files open', { ok: true }) },
      }
    }
    const file = { kind: 'item', id: 'ab12cd34_0f1e2d3c', path: '/Users/owner/garden/watering-plan.md' }

    it('registers the All channels apart from the hub view\u2019s', () => {
      expect(ALL_DESK_CHANNELS).toEqual({
        available: 'agent-inbox:all-desk-available',
        open: 'agent-inbox:all-desk-open',
        filesAvailable: 'agent-inbox:all-files-available',
        openFile: 'agent-inbox:all-open-file',
      })
      const desk = new Set<string>(Object.values(DESK_CHANNELS))
      const connect = new Set<string>(Object.values(CONNECT_CHANNELS))
      for (const channel of Object.values(ALL_DESK_CHANNELS)) expect(desk.has(channel) || connect.has(channel), channel).toBe(false)
      const w = ipcWorld()
      for (const channel of Object.values(ALL_DESK_CHANNELS)) expect(w.handlers.has(channel), channel).toBe(true)
    })

    it('the owned page reaches the handlers with the event and its arguments as given', async () => {
      const r = recordingAll()
      const w = ipcWorld({ connect: {} as never, deskOpen: r.desk, hubFiles: r.files })
      expect(await w.call(ALL_DESK_CHANNELS.available, w.local)).toEqual({ open: true })
      expect(await w.call(ALL_DESK_CHANNELS.open, w.local, { session: 'ab12cd34_s1' })).toEqual({ ok: true })
      expect(await w.call(ALL_DESK_CHANNELS.filesAvailable, w.local)).toEqual({ files: true })
      expect(await w.call(ALL_DESK_CHANNELS.openFile, w.local, file)).toEqual({ ok: true })
      expect(r.seen).toEqual([
        ['desk available', w.local, []], ['desk open', w.local, [{ session: 'ab12cd34_s1' }]],
        ['files available', w.local, []], ['files open', w.local, [file]],
      ])
      // an availability answer is rebuilt: only true is yes
      const loose = recordingAll({ available: { open: 'yes', files: 1, extra: true } })
      const lw = ipcWorld({ connect: {} as never, deskOpen: loose.desk, hubFiles: loose.files })
      expect([await lw.call(ALL_DESK_CHANNELS.available, lw.local), await lw.call(ALL_DESK_CHANNELS.filesAvailable, lw.local)]).toEqual([{ open: false }, { files: false }])
    })

    it('with no handler, or one that throws, answers no, unavailable or failed', async () => {
      const bare = ipcWorld({ connect: {} as never })
      expect(await bare.call(ALL_DESK_CHANNELS.available, bare.local)).toEqual({ open: false })
      expect(await bare.call(ALL_DESK_CHANNELS.open, bare.local, { session: 'ab12cd34_s1' })).toEqual({ ok: false, reason: 'unavailable' })
      expect(await bare.call(ALL_DESK_CHANNELS.filesAvailable, bare.local)).toEqual({ files: false })
      expect(await bare.call(ALL_DESK_CHANNELS.openFile, bare.local, file)).toEqual({ ok: false, reason: 'unavailable' })
      const r = recordingAll({ throws: true })
      const w = ipcWorld({ connect: {} as never, deskOpen: r.desk, hubFiles: r.files })
      expect(await w.call(ALL_DESK_CHANNELS.available, w.local)).toEqual({ open: false })
      expect(await w.call(ALL_DESK_CHANNELS.open, w.local, { session: 'ab12cd34_s1' })).toEqual({ ok: false, reason: 'failed' })
      expect(await w.call(ALL_DESK_CHANNELS.filesAvailable, w.local)).toEqual({ files: false })
      expect(await w.call(ALL_DESK_CHANNELS.openFile, w.local, file)).toEqual({ ok: false, reason: 'failed' })
    })

    it('the hub view\u2019s page gets nothing on the All channels', async () => {
      const r = recordingAll()
      const w = ipcWorld({ connect: {} as never, deskOpen: r.desk, hubFiles: r.files })
      const stranger = { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }
      for (const event of [w.hubEvent, w.offlineEvent, stranger]) {
        expect(await w.call(ALL_DESK_CHANNELS.available, event)).toEqual({ open: false })
        expect(await w.call(ALL_DESK_CHANNELS.open, event, { session: 'ab12cd34_s1' })).toEqual({ ok: false, reason: 'unavailable' })
        expect(await w.call(ALL_DESK_CHANNELS.filesAvailable, event)).toEqual({ files: false })
        expect(await w.call(ALL_DESK_CHANNELS.openFile, event, file)).toEqual({ ok: false, reason: 'unavailable' })
      }
      expect(r.seen).toEqual([])
    })

    it('the laptop\u2019s window still gets nothing on the hub view\u2019s channels', async () => {
      const r = recordingAll()
      const w = ipcWorld({ connect: { storedHub: async () => ({ id: 'ab12cd34', guest: false }) } as never, deskOpen: r.desk, hubFiles: r.files })
      expect(await w.call(DESK_CHANNELS.available, w.local)).toEqual({ open: false })
      expect(await w.call(DESK_CHANNELS.open, w.local, { session: 'ab12cd34_s1' })).toEqual({ ok: false, reason: 'unavailable' })
      expect(await w.call(DESK_CHANNELS.filesAvailable, w.local)).toEqual({ files: false })
      expect(await w.call(DESK_CHANNELS.openFile, w.local, file)).toEqual({ ok: false, reason: 'unavailable' })
      expect(r.seen).toEqual([])
    })

    it('a saved desk command tells the owned page', async () => {
      const told: unknown[] = []
      const w = ipcWorld({ connect: realConnect(() => true), onDeskCommand: () => { told.push(1) } })
      const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      // a refused save tells nobody
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x' })).toEqual({ ok: false, reason: 'bad_command' })
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.hubEvent, { id: connected.id, command: 'x {desk}' })).toEqual(UNAVAILABLE)
      expect(told).toEqual([])
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x {desk}' })).toEqual({ ok: true })
      expect(told).toEqual([1])
      // a cancelled save neither
      const cancelled: unknown[] = []
      const c = ipcWorld({ connect: realConnect(() => false), onDeskCommand: () => { cancelled.push(1) } })
      const other = await c.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      expect(await c.call(CONNECT_CHANNELS.deskCommand, c.local, { id: other.id, command: 'x {desk}' })).toEqual({ ok: false, reason: 'cancelled' })
      expect(cancelled).toEqual([])
      // a listener that throws changes nothing
      const t = ipcWorld({ connect: realConnect(() => true), onDeskCommand: () => { throw new Error('gone') } })
      const third = await t.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      expect(await t.call(CONNECT_CHANNELS.deskCommand, t.local, { id: third.id, command: 'x {desk}' })).toEqual({ ok: true })
    })
  })

  // Settings slice 2, decision 4
  describe('the hub\u2019s Google Drive in This Mac\u2019s Settings', () => {
    function recordingShared(answer: unknown = { state: 'connected' }) {
      const seen: unknown[][] = []
      return { seen, call: async (...args: unknown[]) => { seen.push(args); return answer } }
    }
    const stranger = { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }

    it('connect-hub-shared answers the owned local page only, and passes on the id, the action word and the page\u2019s body for main to rebuild', async () => {
      const shared = recordingShared()
      const w = ipcWorld({ hubShared: shared })
      expect(await w.call(CONNECT_CHANNELS.hubShared, w.local, '0123abcd', 'status')).toEqual({ state: 'connected' })
      expect(await w.call(CONNECT_CHANNELS.hubShared, w.local, '0123abcd', 'finish', { state: 's', code: 'c' })).toEqual({ state: 'connected' })
      expect(shared.seen).toEqual([['0123abcd', 'status', []], ['0123abcd', 'finish', [{ state: 's', code: 'c' }]]])
      // never the hub view (its page is hostile), the offline file or a stranger (test/main-ipc.test.ts covers a sub-frame)
      for (const event of [w.hubEvent, w.offlineEvent, stranger]) {
        expect(await w.call(CONNECT_CHANNELS.hubShared, event, '0123abcd', 'status')).toEqual(UNAVAILABLE)
      }
      expect(shared.seen).toHaveLength(2)
    })

    it('takes a well-formed hub id, a short action word and at most one body, and nothing more', async () => {
      const shared = recordingShared()
      const w = ipcWorld({ hubShared: shared })
      for (const args of [[], ['0123abcd'], ['0123ABCD', 'status'], ['0123abcd', 7], ['0123abcd', 'x'.repeat(33)], ['0123abcd', 'status', {}, {}], [{ id: '0123abcd' }, 'status'], [null, 'status']]) {
        expect(await w.call(CONNECT_CHANNELS.hubShared, w.local, ...args), JSON.stringify(args)).toEqual(UNAVAILABLE)
      }
      expect(shared.seen).toEqual([])
    })

    it('answers unavailable with no module (off macOS, or before the controller exists), and failed when it throws', async () => {
      const bare = ipcWorld()
      expect(await bare.call(CONNECT_CHANNELS.hubShared, bare.local, '0123abcd', 'status')).toEqual(UNAVAILABLE)
      const throwing = ipcWorld({ hubShared: { call: async () => { throw new Error('boom') } } })
      expect(await throwing.call(CONNECT_CHANNELS.hubShared, throwing.local, '0123abcd', 'status')).toEqual({ ok: false, reason: 'failed' })
    })
  })

  // #634
  describe('a card\u2019s files', () => {
    function recordingFiles() {
      const seen: Array<[string, unknown[]]> = []
      return {
        seen,
        available: async (_event: unknown, args: unknown[]) => { seen.push(['available', args]); return { files: true, extra: 'x' } },
        open: async (_event: unknown, args: unknown[]) => { seen.push(['open', args]); return { ok: true } },
      }
    }
    const REQUEST = { kind: 'item', id: 'i1', path: '/Users/owner/spec.md' }

    it('desk-files-available and desk-open-file reach the handler from the hub\u2019s own page only: not the offline file, the local page or a sub-frame', async () => {
      const files = recordingFiles()
      const w = ipcWorld({ hubFiles: files })
      expect(await w.call(DESK_CHANNELS.filesAvailable, w.hubEvent)).toEqual({ files: true })
      expect(await w.call(DESK_CHANNELS.openFile, w.hubEvent, REQUEST)).toEqual({ ok: true })
      const subFrame = { sender: w.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } }
      const stranger = { sender: { id: 99 }, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      for (const event of [w.offlineEvent, w.local, subFrame, stranger]) {
        expect(await w.call(DESK_CHANNELS.filesAvailable, event)).toEqual({ files: false })
        expect(await w.call(DESK_CHANNELS.openFile, event, REQUEST)).toEqual({ ok: false, reason: 'unavailable' })
      }
      expect(await w.call(DESK_CHANNELS.filesAvailable, w.hubEvent, 'extra')).toEqual({ files: false })
      expect(files.seen).toEqual([['available', []], ['open', [REQUEST]]])
    })

    it('without a handler (off macOS, or before the view exists) both answer no', async () => {
      const w = ipcWorld()
      expect(await w.call(DESK_CHANNELS.filesAvailable, w.hubEvent)).toEqual({ files: false })
      expect(await w.call(DESK_CHANNELS.openFile, w.hubEvent, REQUEST)).toEqual({ ok: false, reason: 'unavailable' })
      const throwing = ipcWorld({ hubFiles: { available: async () => { throw new Error('x') }, open: async () => { throw new Error('x') } } })
      expect(await throwing.call(DESK_CHANNELS.filesAvailable, throwing.hubEvent)).toEqual({ files: false })
      expect(await throwing.call(DESK_CHANNELS.openFile, throwing.hubEvent, REQUEST)).toEqual({ ok: false, reason: 'failed' })
    })
  })

  // the shared location's browser sign-in from the hub's own page (electron/sign-in.cjs)
  describe('the browser sign-in', () => {
    const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth?x=1'
    function recordingSignIn() {
      const seen: Array<[string, unknown, ...unknown[]]> = []
      return {
        seen,
        begin: (owner: unknown) => { seen.push(['begin', owner]); return true },
        open: async (owner: unknown, url: unknown) => { seen.push(['open', owner, url]); return { code: 'c', state: 's' } },
        cancel: (owner: unknown) => { seen.push(['cancel', owner]) },
      }
    }
    function gestures(answers: Array<string | null>) {
      const hubContents = { id: 8, isDestroyed: () => false }
      const taken: unknown[] = []
      const hubView = {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, ORIGIN, OFFLINE_URL),
        show: () => ({ ok: true }), current: () => null, retry: async () => ({ ok: true }), cleared: async () => {},
        takeGesture: (event: unknown) => { taken.push(event); return answers.shift() ?? null },
      }
      return { hubContents, hubView, taken }
    }

    it('begin needs the hub’s own page and a fresh press, and spends the press only after the checks', async () => {
      const signIn = recordingSignIn()
      const g = gestures(['0123abcd', null])
      const w = ipcWorld({ hubView: g.hubView, signIn })
      const hubEvent = { sender: g.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      expect(await w.call(DESK_CHANNELS.signInBegin, hubEvent, 'extra')).toBe(false)
      expect(g.taken).toEqual([])
      expect(await w.call(DESK_CHANNELS.signInBegin, hubEvent)).toBe(true)
      // the press is used up
      expect(await w.call(DESK_CHANNELS.signInBegin, hubEvent)).toBe(false)
      const subFrame = { sender: g.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } }
      const stranger = { sender: { id: 99 }, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      const offline = { sender: g.hubContents, senderFrame: { url: OFFLINE_URL, parent: null } }
      for (const event of [offline, w.local, subFrame, stranger]) expect(await w.call(DESK_CHANNELS.signInBegin, event)).toBe(false)
      expect(g.taken).toHaveLength(2)
      expect(signIn.seen).toEqual([['begin', g.hubContents]])
    })

    it('open and cancel reach the sign-in from the hub’s own page only, as that page’s webContents', async () => {
      const signIn = recordingSignIn()
      const g = gestures([])
      const w = ipcWorld({ hubView: g.hubView, signIn })
      const hubEvent = { sender: g.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      expect(await w.call(DESK_CHANNELS.signInOpen, hubEvent, AUTH)).toEqual({ code: 'c', state: 's' })
      expect(await w.call(DESK_CHANNELS.signInCancel, hubEvent)).toBeNull()
      for (const args of [[], [7], [AUTH, 'more']]) expect(await w.call(DESK_CHANNELS.signInOpen, hubEvent, ...args)).toEqual({ problem: 'bad_url' })
      expect(await w.call(DESK_CHANNELS.signInCancel, hubEvent, 'more')).toBeNull()
      const offline = { sender: g.hubContents, senderFrame: { url: OFFLINE_URL, parent: null } }
      for (const event of [offline, w.local, { sender: g.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } }]) {
        expect(await w.call(DESK_CHANNELS.signInOpen, event, AUTH)).toEqual({ problem: 'no_wait' })
        expect(await w.call(DESK_CHANNELS.signInCancel, event)).toBeNull()
      }
      expect(signIn.seen).toEqual([['open', g.hubContents, AUTH], ['cancel', g.hubContents]])
      expect(g.taken).toEqual([])
    })

    it('without the sign-in (before main made it) or with one that throws, nothing opens', async () => {
      const g = gestures(['0123abcd', '0123abcd'])
      const w = ipcWorld({ hubView: g.hubView })
      const hubEvent = { sender: g.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      expect(await w.call(DESK_CHANNELS.signInBegin, hubEvent)).toBe(false)
      expect(await w.call(DESK_CHANNELS.signInOpen, hubEvent, AUTH)).toEqual({ problem: 'no_wait' })
      expect(await w.call(DESK_CHANNELS.signInCancel, hubEvent)).toBeNull()
      const boom = () => { throw new Error('x') }
      const throwing = ipcWorld({ hubView: g.hubView, signIn: { begin: boom, open: boom, cancel: boom } })
      expect(await throwing.call(DESK_CHANNELS.signInBegin, hubEvent)).toBe(false)
      expect(await throwing.call(DESK_CHANNELS.signInOpen, hubEvent, AUTH)).toEqual({ problem: 'browser' })
      expect(await throwing.call(DESK_CHANNELS.signInCancel, hubEvent)).toBeNull()
    })
  })

  // Settings slice 2, decision 1: the hub page's Settings button brings This Mac's Settings forward
  describe('This Mac’s Settings, asked for from the hub’s page', () => {
    function settingsWorld(presses: Array<string | null>, onTop: string | null = ID) {
      const hubContents = { id: 8, isDestroyed: () => false }
      const taken: unknown[] = []
      const opened: number[] = []
      const hubView = {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, ORIGIN, OFFLINE_URL),
        show: () => ({ ok: true }), current: () => onTop, retry: async () => ({ ok: true }), cleared: async () => {},
        takeGesture: (event: unknown) => { taken.push(event); return presses.shift() ?? null },
      }
      // main's opener answers whether it had a window to bring forward
      const w = ipcWorld({ hubView, openSettings: () => { opened.push(1); return true } })
      const hubEvent = { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      const subFrame = { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } }
      const offline = { sender: hubContents, senderFrame: { url: OFFLINE_URL, parent: null } }
      const stranger = { sender: { id: 99 }, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      return { w, hubEvent, subFrame, offline, stranger, taken, opened }
    }

    it('opens them for the hub’s own page with the hub on top and a fresh press, which it spends', async () => {
      const t = settingsWorld([ID, null])
      expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: true })
      expect(t.opened).toEqual([1])
      // the press is spent: the next call without a new one opens nothing
      expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: false, reason: 'no_gesture' })
      expect(t.opened).toEqual([1])
      expect(t.taken).toHaveLength(2)
    })

    it('refuses arguments before anything else, and every sender but the hub’s own page without spending a press', async () => {
      const t = settingsWorld([ID, ID, ID, ID, ID])
      for (const args of [['now'], [{}], [null], [ID, 'more']]) {
        expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent, ...args), JSON.stringify(args)).toEqual({ ok: false, reason: 'bad_request' })
      }
      for (const event of [t.offline, t.w.local, t.subFrame, t.stranger, null]) {
        expect(await t.w.call(DESK_CHANNELS.openSettings, event)).toEqual({ ok: false, reason: 'unavailable' })
      }
      expect(t.taken).toEqual([])
      expect(t.opened).toEqual([])
    })

    it('refuses while This Mac is on top (the hub page is hidden), without spending a press', async () => {
      const t = settingsWorld([ID], null)
      expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: false, reason: 'unavailable' })
      expect(t.taken).toEqual([])
      expect(t.opened).toEqual([])
    })

    it('a page that calls it in a loop opens nothing without presses, and one Settings per press', async () => {
      const t = settingsWorld([...Array(50).fill(null), ID])
      for (let i = 0; i < 50; i += 1) expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: false, reason: 'no_gesture' })
      expect(t.opened).toEqual([])
      expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: true })
      expect(await t.w.call(DESK_CHANNELS.openSettings, t.hubEvent)).toEqual({ ok: false, reason: 'no_gesture' })
      expect(t.opened).toEqual([1])
    })

    it('without the opener, or with no window to bring forward, it is unavailable, and an opener that throws is failed', async () => {
      const bare = ipcWorld({ hubView: { trusts: () => 'hub', current: () => ID, takeGesture: () => ID } })
      expect(await bare.call(DESK_CHANNELS.openSettings, bare.hubEvent)).toEqual({ ok: false, reason: 'unavailable' })
      const throwing = ipcWorld({
        hubView: { trusts: () => 'hub', current: () => ID, takeGesture: () => ID },
        openSettings: () => { throw new Error('window gone') },
      })
      expect(await throwing.call(DESK_CHANNELS.openSettings, throwing.hubEvent)).toEqual({ ok: false, reason: 'failed' })
      const noWindow = ipcWorld({ hubView: { trusts: () => 'hub', current: () => ID, takeGesture: () => ID }, openSettings: () => false })
      expect(await noWindow.call(DESK_CHANNELS.openSettings, noWindow.hubEvent)).toEqual({ ok: false, reason: 'unavailable' })
      const noView = ipcWorld({ hubView: null, openSettings: () => { throw new Error('never') } })
      expect(await noView.call(DESK_CHANNELS.openSettings, noView.hubEvent)).toEqual({ ok: false, reason: 'unavailable' })
    })
  })

  // Settings slice 2, decision 3: this Mac's six view preferences, from the local page to the hub's, one way
  describe('this Mac’s view preferences', () => {
    const PREFS = { theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true }
    function prefsWorld(extra: { connect?: null } = {}) {
      const hubContents = { id: 8, isDestroyed: () => false }
      const notices: number[] = []
      const hubView = {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, ORIGIN, OFFLINE_URL),
        show: () => ({ ok: true }), current: () => ID, retry: async () => ({ ok: true }), cleared: async () => {}, takeGesture: () => ID,
        preferencesChanged: () => { notices.push(1) },
      }
      const w = ipcWorld({ hubView, ...extra })
      const hubEvent = { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      const others = {
        offline: { sender: hubContents, senderFrame: { url: OFFLINE_URL, parent: null } },
        subFrame: { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } },
        local: w.local,
        stranger: { sender: { id: 99 }, senderFrame: { url: `${ORIGIN}/`, parent: null } },
      }
      return { w, hubEvent, others, notices }
    }

    it('the owned local page sets them; the hub’s own page reads them; nothing before the first set', async () => {
      const t = prefsWorld()
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toBeNull()
      expect(t.w.callSync(DESK_CHANNELS.preferencesSeed, t.hubEvent)).toBeNull()
      expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)).toEqual({ ok: true })
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toEqual(PREFS)
      expect(t.w.callSync(DESK_CHANNELS.preferencesSeed, t.hubEvent)).toEqual(PREFS)
      // a fresh copy each time: a page cannot change main's by changing what it got
      const got = await t.w.call(DESK_CHANNELS.preferences, t.hubEvent) as Record<string, unknown>
      got.theme = 'dark'
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toEqual(PREFS)
    })

    it('tells the hub’s page only when a value changed, with nothing in the notice', async () => {
      const t = prefsWorld()
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, { ...PREFS })
      expect(t.notices).toEqual([1])
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, { ...PREFS, theme: 'dark' })
      expect(t.notices).toEqual([1, 1])
      // a view that throws on the notice changes nothing about the answer
      const throwing = ipcWorld({ hubView: { trusts: () => 'hub', preferencesChanged: () => { throw new Error('gone') } } })
      expect(await throwing.call(CONNECT_CHANNELS.viewPreferences, throwing.local, PREFS)).toEqual({ ok: true })
    })

    it.each([
      ['a theme off the list', { ...PREFS, theme: 'sepia' }],
      ['a motion off the list', { ...PREFS, motion: 'off' }],
      ['a sort off the list', { ...PREFS, sort: 'alpha' }],
      ['the Later switch as text', { ...PREFS, later: 'false' }],
      ['the plans switch as a number', { ...PREFS, groupPlans: 1 }],
      ['the copy switch missing', { theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true }],
      ['a seventh key', { ...PREFS, hues: '{}' }],
      ['a list', [PREFS]],
      ['null', null],
      ['an object with a prototype', Object.assign(Object.create({ theme: 'light' }), PREFS)],
    ])('main refuses %s from the owned local page, and keeps what it had', async (_label, value) => {
      const t = prefsWorld()
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)
      expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, value)).toEqual(UNAVAILABLE)
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toEqual(PREFS)
      expect(t.notices).toEqual([1])
    })

    it('refuses two arguments or none', async () => {
      const t = prefsWorld()
      expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local)).toEqual(UNAVAILABLE)
      expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS, 'more')).toEqual(UNAVAILABLE)
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toBeNull()
    })

    it('one way: the hub’s page has no path that writes them, and the setting channel refuses every sender but the owned local page', async () => {
      const t = prefsWorld()
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)
      const hostile = { ...PREFS, theme: 'dark', copy: false }
      for (const event of [t.hubEvent, ...Object.values(t.others).filter((e) => e !== t.w.local)]) {
        expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, event, hostile)).toEqual(UNAVAILABLE)
      }
      // every channel the hub's page can reach, sent the hostile values: none of them stores them
      for (const channel of Object.values(DESK_CHANNELS)) {
        if (t.w.handlers.has(channel)) await t.w.call(channel, t.hubEvent, hostile)
        if (t.w.syncHandlers.has(channel)) t.w.callSync(channel, t.hubEvent, hostile)
      }
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent)).toEqual(PREFS)
      expect(t.notices).toEqual([1])
    })

    it('reads them to the hub’s own page only: not the offline file, a sub-frame, the local page or a stranger; and nothing with arguments', async () => {
      const t = prefsWorld()
      await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)
      for (const [name, event] of Object.entries(t.others)) {
        expect(await t.w.call(DESK_CHANNELS.preferences, event), name).toBeNull()
        expect(t.w.callSync(DESK_CHANNELS.preferencesSeed, event), name).toBeNull()
      }
      expect(await t.w.call(DESK_CHANNELS.preferences, t.hubEvent, 'more')).toBeNull()
      expect(t.w.callSync(DESK_CHANNELS.preferencesSeed, t.hubEvent, 'more')).toBeNull()
    })

    it('the seed always answers, so the preload never waits: null with no view, a view that throws, or no controller', async () => {
      const noView = ipcWorld({ hubView: null })
      expect(noView.callSync(DESK_CHANNELS.preferencesSeed, noView.hubEvent)).toBeNull()
      const throwing = ipcWorld({ hubView: { trusts: () => { throw new Error('gone') } } })
      await throwing.call(CONNECT_CHANNELS.viewPreferences, throwing.local, PREFS)
      expect(throwing.callSync(DESK_CHANNELS.preferencesSeed, throwing.hubEvent)).toBeNull()
      expect(await throwing.call(DESK_CHANNELS.preferences, throwing.hubEvent)).toBeNull()
      // off macOS (no controller) the local page's report is refused like every connect channel
      const t = prefsWorld({ connect: null })
      expect(await t.w.call(CONNECT_CHANNELS.viewPreferences, t.w.local, PREFS)).toEqual(UNAVAILABLE)
      expect(t.w.callSync(DESK_CHANNELS.preferencesSeed, t.hubEvent)).toBeNull()
    })
  })

  // #617 PR 4b
  describe('Open desk', () => {
    function recordingDesk() {
      const seen: Array<[string, unknown[]]> = []
      return {
        seen,
        available: async (_event: unknown, args: unknown[]) => { seen.push(['available', args]); return { open: true, extra: 'x' } },
        open: async (_event: unknown, args: unknown[]) => { seen.push(['open', args]); return { ok: true } },
      }
    }

    it('desk-available and desk-open reach the handler from the hub’s own page only: not the offline file, the local page or a sub-frame', async () => {
      const desk = recordingDesk()
      const w = ipcWorld({ deskOpen: desk })
      expect(await w.call(DESK_CHANNELS.available, w.hubEvent)).toEqual({ open: true })
      expect(await w.call(DESK_CHANNELS.open, w.hubEvent, { session: 's1' })).toEqual({ ok: true })
      const subFrame = { sender: w.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } }
      const stranger = { sender: { id: 99 }, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      for (const event of [w.offlineEvent, w.local, subFrame, stranger]) {
        expect(await w.call(DESK_CHANNELS.available, event)).toEqual({ open: false })
        expect(await w.call(DESK_CHANNELS.open, event, { session: 's1' })).toEqual({ ok: false, reason: 'unavailable' })
      }
      expect(await w.call(DESK_CHANNELS.available, w.hubEvent, 'extra')).toEqual({ open: false })
      expect(desk.seen).toEqual([['available', []], ['open', [{ session: 's1' }]]])
    })

    it('without a handler (off macOS, or before the view exists) both answer no', async () => {
      const w = ipcWorld()
      expect(await w.call(DESK_CHANNELS.available, w.hubEvent)).toEqual({ open: false })
      expect(await w.call(DESK_CHANNELS.open, w.hubEvent, { session: 's1' })).toEqual({ ok: false, reason: 'unavailable' })
      const throwing = ipcWorld({ deskOpen: { available: async () => { throw new Error('x') }, open: async () => { throw new Error('x') } } })
      expect(await throwing.call(DESK_CHANNELS.available, throwing.hubEvent)).toEqual({ open: false })
      expect(await throwing.call(DESK_CHANNELS.open, throwing.hubEvent, { session: 's1' })).toEqual({ ok: false, reason: 'failed' })
    })

    it('with the real handler: the hub’s page with a saved command may open, and nothing else is offered', async () => {
      const connect = realConnect(() => true)
      const hubContents = { id: 8, isDestroyed: () => false }
      const hubView = {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, ORIGIN, OFFLINE_URL),
        show: () => ({ ok: true }), current: () => null, retry: async () => ({ ok: true }), cleared: async () => {},
        takeGesture: () => null,
      }
      const desk = createDeskOpen({
        platform: 'darwin', hubView: () => hubView, storedHub: () => connect.storedHub(), hubFetch: () => connect.hubFetch(),
        hubBase: (id) => connect.hubBase(id), scriptDir: '/Users/tester/.agent-inbox/desk-open',
        terminal: { read: async () => 'terminal', run: async () => { throw new Error('no terminal in tests') } },
      })
      const w = ipcWorld({ connect, hubView, deskOpen: desk })
      const hubEvent = { sender: hubContents, senderFrame: { url: `${ORIGIN}/`, parent: null } }
      const connected = await connect.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      expect(await w.call(DESK_CHANNELS.available, hubEvent)).toEqual({ open: false })
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'ssh -t studio {attach}' })).toEqual({ ok: true })
      expect(await w.call(DESK_CHANNELS.available, hubEvent)).toEqual({ open: true })
      expect(await w.call(DESK_CHANNELS.available, { sender: hubContents, senderFrame: { url: OFFLINE_URL, parent: null } })).toEqual({ open: false })
      // no gesture in this world: an open stops there, before any read or write
      expect(await w.call(DESK_CHANNELS.open, hubEvent, { session: 's1' })).toEqual({ ok: false, reason: 'no_gesture' })
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: '' })).toEqual({ ok: true })
      expect(await w.call(DESK_CHANNELS.available, hubEvent)).toEqual({ open: false })
    })

    it('connect-desk-command answers the owned local page only, with exactly { id, command }, both text', async () => {
      const w = ipcWorld({ connect: realConnect(() => true) })
      const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      for (const event of [w.hubEvent, w.offlineEvent, { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }]) {
        expect(await w.call(CONNECT_CHANNELS.deskCommand, event, { id: connected.id, command: 'ssh -t studio {attach}' })).toEqual(UNAVAILABLE)
      }
      const bad: unknown[][] = [
        [], [{ id: connected.id }], [{ command: 'x {desk}' }], [{ id: connected.id, command: 'x {desk}', host: 'studio' }],
        [{ id: connected.id, command: 7 }], [{ id: 7, command: 'x {desk}' }], [{ id: connected.id, command: 'x {desk}' }, 'extra'],
        [[connected.id, 'x {desk}']], [{ id: connected.id, command: 'x'.repeat(4097) }],
      ]
      for (const args of bad) expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, ...args), JSON.stringify(args)).toEqual(UNAVAILABLE)
      expect((await w.connect!.view()).hub?.deskCommand).toBeNull()
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x {desk} }' })).toEqual({ ok: false, reason: 'bad_command' })
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: 'ffffffff', command: 'x {desk}' })).toEqual({ ok: false, reason: 'not_found' })
      expect(w.pageChanges).toEqual([])
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x {desk}' })).toEqual({ ok: true })
      expect((await w.call(CONNECT_CHANNELS.view, w.local) as { hub: { deskCommand: unknown } }).hub.deskCommand).toBe('x {desk}')
      // the hub's page is told once per saved change, so it asks available() again without a reload
      expect(w.pageChanges).toEqual([1])
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: '' })).toEqual({ ok: true })
      expect(w.pageChanges).toEqual([1, 1])
    })

    it('a cancelled or refused command tells the hub’s page nothing', async () => {
      const w = ipcWorld({ connect: realConnect(() => false) })
      const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x {desk}' })).toEqual({ ok: false, reason: 'cancelled' })
      expect(await w.call(CONNECT_CHANNELS.deskCommand, w.local, { id: connected.id, command: 'x' })).toEqual({ ok: false, reason: 'bad_command' })
      expect(w.pageChanges).toEqual([])
    })
  })

  it('agentInboxConnect answers the owned viewer only, after the re-proof has settled', async () => {
    const w = ipcWorld()
    const view = await w.call(CONNECT_CHANNELS.view, w.local) as Record<string, unknown>
    expect(view).toMatchObject({ available: true, keychain: true, hub: null, problem: null, showing: null })
    expect(w.settled).toHaveBeenCalled()
    for (const event of [w.hubEvent, w.offlineEvent, { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }]) {
      expect(await w.call(CONNECT_CHANNELS.view, event)).toEqual(UNAVAILABLE)
      expect(await w.call(CONNECT_CHANNELS.connect, event, { address: HOST, code: '7K3QX-9M2PD' })).toEqual(UNAVAILABLE)
      expect(await w.call(CONNECT_CHANNELS.forget, event, ID)).toEqual(UNAVAILABLE)
      expect(await w.call(CONNECT_CHANNELS.show, event, null)).toEqual(UNAVAILABLE)
    }
    expect(w.shows).toEqual([])
    const unowned = ipcWorld({ owned: false })
    expect(await unowned.call(CONNECT_CHANNELS.view, unowned.local)).toEqual(UNAVAILABLE)
    expect(await unowned.call(CONNECT_CHANNELS.show, unowned.local, null)).toEqual(UNAVAILABLE)
  })

  it('checks the argument count and each argument’s type again in main', async () => {
    const w = ipcWorld({ connect: null })
    const real = ipcWorld()
    const bad: Array<[string, unknown[]]> = [
      [CONNECT_CHANNELS.view, ['extra']],
      [CONNECT_CHANNELS.connect, []],
      [CONNECT_CHANNELS.connect, ['hub.example.ts.net']],
      [CONNECT_CHANNELS.connect, [{ address: HOST, code: '7K3QX-9M2PD' }, 'extra']],
      [CONNECT_CHANNELS.connect, [{ address: HOST, code: 7 }]],
      [CONNECT_CHANNELS.connect, [{ address: 7, code: '7K3QX-9M2PD' }]],
      [CONNECT_CHANNELS.connect, [{ address: HOST, code: '7K3QX-9M2PD', replace: 'yes' }]],
      [CONNECT_CHANNELS.connect, [{ address: HOST, code: '7K3QX-9M2PD', extra: 1 }]],
      [CONNECT_CHANNELS.connect, [[HOST, '7K3QX-9M2PD']]],
      [CONNECT_CHANNELS.connect, [{ address: 'x'.repeat(301), code: '7K3QX-9M2PD' }]],
      [CONNECT_CHANNELS.forget, []],
      [CONNECT_CHANNELS.forget, [42]],
      [CONNECT_CHANNELS.forget, [ID, 'extra']],
      [CONNECT_CHANNELS.show, []],
      [CONNECT_CHANNELS.show, [42]],
      [CONNECT_CHANNELS.show, [undefined]],
      [CONNECT_CHANNELS.show, [ID, 'extra']],
    ]
    for (const [channel, args] of bad) {
      expect(await real.call(channel, real.local, ...args), `${channel} ${JSON.stringify(args)}`).toEqual(UNAVAILABLE)
    }
    expect(real.shows).toEqual([])
    // off macOS there is no controller: every channel answers unavailable
    expect(await w.call(CONNECT_CHANNELS.view, w.local)).toEqual(UNAVAILABLE)
    expect(await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' })).toEqual(UNAVAILABLE)
    expect(await w.call(DESK_CHANNELS.connection, w.hubEvent)).toEqual(UNAVAILABLE)
  })

  it('show() reaches the hub view only for the owned viewer, with null or an id', async () => {
    const w = ipcWorld()
    expect(await w.call(CONNECT_CHANNELS.show, w.local, null)).toEqual({ ok: true, showing: null })
    expect(await w.call(CONNECT_CHANNELS.show, w.local, ID)).toEqual({ ok: true, showing: ID })
    expect(w.shows).toEqual([null, ID])
    // #635: the page's own show is the person's choice (the strip's This Mac), so it is remembered
    expect(w.chosenArgs).toEqual([true, true])
    const none = ipcWorld({ hubView: null })
    expect(await none.call(CONNECT_CHANNELS.show, none.local, null)).toEqual(UNAVAILABLE)
  })

  // #787: All, the third choice; nothing offers it yet
  it('show(\'all\') reaches showAll as the person\u2019s choice, and view() says which of the three is on top', async () => {
    const w = ipcWorld()
    expect(await w.call(CONNECT_CHANNELS.show, w.local, 'all')).toEqual({ ok: true })
    expect(w.shows).toEqual(['all'])
    expect(w.chosenArgs).toEqual([true])
    expect(await w.call(CONNECT_CHANNELS.show, w.hubEvent, 'all')).toEqual(UNAVAILABLE)
    expect(w.shows).toEqual(['all'])
    expect(await w.call(CONNECT_CHANNELS.view, w.local)).toMatchObject({ showing: null, mode: 'this' })
    for (const mode of ['all', 'hub'] as const) {
      const on = ipcWorld({ hubView: { mode: () => mode, current: () => (mode === 'hub' ? ID : null), trusts: () => null } })
      expect(await on.call(CONNECT_CHANNELS.view, on.local)).toMatchObject({ showing: mode === 'hub' ? ID : null, mode })
    }
  })

  it('forget answers only once the forgotten hub’s partition has been cleared (or given up on)', async () => {
    let release!: () => void
    const cleared = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const w = ipcWorld({ hubView: { trusts: () => null, show: () => ({ ok: true }), current: () => null, retry: async () => ({ ok: true }), cleared } })
    const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
    let answer: unknown = 'pending'
    void (w.call(CONNECT_CHANNELS.forget, w.local, connected.id) as Promise<unknown>).then((value) => { answer = value })
    await vi.waitFor(() => expect(cleared).toHaveBeenCalled())
    await settle()
    expect(answer).toBe('pending')
    release()
    await vi.waitFor(() => expect(answer).toEqual({ ok: true }))
  })

  // shared project, task 3.3: removing the hub leaves the projects joined to it (src/shared-local.ts leaveHub)
  it('forget tells main which hub was removed, once the controller has forgotten it, and only from the owned page', async () => {
    const forgotten: string[] = []
    const w = ipcWorld({ onForget: (id) => { forgotten.push(id) } })
    const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
    expect(await w.call(CONNECT_CHANNELS.forget, w.hubEvent, connected.id)).toEqual(UNAVAILABLE)
    expect(await w.call(CONNECT_CHANNELS.forget, w.local, 'not-a-hub')).toMatchObject({ ok: false })
    expect(forgotten).toEqual([])
    expect(await w.call(CONNECT_CHANNELS.forget, w.local, connected.id)).toEqual({ ok: true })
    expect(forgotten).toEqual([connected.id])
    expect(w.connect!.connection()).toEqual({ mode: 'local' })
    // a callback that throws changes no answer
    const throwing = ipcWorld({ onForget: () => { throw new Error('boom') } })
    const again = await throwing.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
    expect(await throwing.call(CONNECT_CHANNELS.forget, throwing.local, again.id)).toEqual({ ok: true })
  })

  // fix round 1: connecting to a new hub replaces the stored pairing (one hub per file), so the old hub's
  // joins are left as on a forget, through the same callback, once the controller's connect has written the file
  it('a connect that replaces hub A with hub B leaves A’s joined projects and closes their open asks', async () => {
    const dbPath = join(scratchDir('hv-db-'), 'inbox.db')
    const db = openDb(dbPath)
    const local = openSharedLocal(dbPath)
    const watch = sharedAsksWatchModule.createSharedAsksWatch({ connect: () => null, local: () => local, pairing: 'ab12cd34ef567890' })
    const forgotten: string[] = []
    try {
      const w = ipcWorld({ onForget: (id) => { forgotten.push(id); watch.forgetHub(id) } })
      const first = await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' }) as { ok: boolean; id: string }
      expect(first).toMatchObject({ ok: true })
      joinProject(db, 'garden', first.id, 'studio', 'garden-hub', 'ab12cd34ef567890')
      recordSharedAsk(db, 'item:11111111-2222-4333-8444-555555555555', 'garden', 's1')
      const second = await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD', replace: true }) as { ok: boolean; id: string }
      expect(second).toMatchObject({ ok: true, replacedHub: true })
      expect(second.id).not.toBe(first.id)
      expect(forgotten).toEqual([first.id])
      expect(joinedProject(db, 'garden')).toBeNull()
      expect(sharedAsk(db, 'item:11111111-2222-4333-8444-555555555555')?.closed_at).toEqual(expect.any(String))
    } finally {
      watch.stop()
      local.close()
      db.close()
    }
  })

  it('a connect that wrote the new hub and then failed still leaves the old hub’s joins; an unreadable file forgets nothing', async () => {
    // the controller replaced the file, then answered ok:false ('forgotten' or 'changed') after its probe
    for (const [after, expected] of [[{ id: 'e5f6a7b8' }, ['a1b2c3d4']], [null, []]] as const) {
      const forgotten: string[] = []
      let written = false
      const fake = {
        storedHub: async () => (written ? after : { id: 'a1b2c3d4' }),
        connection: () => ({ mode: 'hub', id: written ? 'e5f6a7b8' : 'a1b2c3d4', state: 'online' }),
        connect: async () => {
          written = true
          return { ok: false, reason: 'forgotten' }
        },
      }
      const f = ipcWorld({ connect: fake as never, onForget: (id) => { forgotten.push(id) } })
      expect(await f.call(CONNECT_CHANNELS.connect, f.local, { address: HOST, code: '7K3QX-9M2PD', replace: true })).toEqual({ ok: false, reason: 'forgotten' })
      expect(forgotten).toEqual(expected)
    }
  })

  it('a connect that fails, or names the same hub again, leaves every join alone', async () => {
    const forgotten: string[] = []
    // the real controller: a second connect without replace is refused before anything is written
    const w = ipcWorld({ onForget: (id) => { forgotten.push(id) } })
    const first = await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' }) as { ok: boolean; id: string }
    expect(first).toMatchObject({ ok: true })
    expect(await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' })).toMatchObject({ ok: false, reason: 'hub_exists' })
    expect(forgotten).toEqual([])
    // a controller whose connect fails after the code, or answers with the hub already stored
    const stored = { id: 'a1b2c3d4' }
    for (const answer of [{ ok: false, reason: 'write_failed', pairedOnHub: true }, { ok: true, id: 'a1b2c3d4', label: 'studio', state: 'online' }]) {
      const fake = {
        storedHub: async () => ({ ...stored }),
        connection: () => ({ mode: 'hub', id: stored.id, state: 'online' }),
        connect: async () => answer,
      }
      const f = ipcWorld({ connect: fake as never, onForget: (id) => { forgotten.push(id) } })
      expect(await f.call(CONNECT_CHANNELS.connect, f.local, { address: HOST, code: '7K3QX-9M2PD', replace: true })).toEqual(answer)
    }
    expect(forgotten).toEqual([])
  })

  // Task 4.2: the friend's Settings joins one of its projects to a hub project, and leaves it; main writes the join
  describe('joining a shared project', () => {
    const stranger = { sender: { id: 99 }, senderFrame: { url: 'http://127.0.0.1:4319/', parent: null } }
    function recordingShared() {
      const seen: string[] = []
      return {
        seen,
        join: (id: string, project: string, hubProject: string) => { seen.push(`join ${id} ${project} ${hubProject}`); return { ok: true } },
        leave: async (project: string) => { seen.push(`leave ${project}`); return { ok: true, posted: false } },
        joins: (id: string) => { seen.push(`joins ${id}`); return [{ project: 'garden', hubProject: 'garden' }] },
      }
    }

    it('connect-join-project and connect-leave-project answer the owned local page only, and pass on exactly their names', async () => {
      const shared = recordingShared()
      const w = ipcWorld({ shared })
      expect(await w.call(CONNECT_CHANNELS.joinProject, w.local, '0123abcd', 'garden', 'garden')).toEqual({ ok: true })
      expect(await w.call(CONNECT_CHANNELS.leaveProject, w.local, 'garden')).toEqual({ ok: true, posted: false })
      expect(shared.seen).toEqual(['join 0123abcd garden garden', 'leave garden'])
      for (const event of [w.hubEvent, w.offlineEvent, stranger]) {
        expect(await w.call(CONNECT_CHANNELS.joinProject, event, '0123abcd', 'garden', 'garden')).toEqual(UNAVAILABLE)
        expect(await w.call(CONNECT_CHANNELS.leaveProject, event, 'garden')).toEqual(UNAVAILABLE)
      }
      const unowned = ipcWorld({ owned: false, shared })
      expect(await unowned.call(CONNECT_CHANNELS.joinProject, unowned.local, '0123abcd', 'garden', 'garden')).toEqual(UNAVAILABLE)
      expect(await unowned.call(CONNECT_CHANNELS.leaveProject, unowned.local, 'garden')).toEqual(UNAVAILABLE)
      expect(shared.seen).toEqual(['join 0123abcd garden garden', 'leave garden'])
      expect(w.settled).toHaveBeenCalled()
    })

    it('checks the argument count and each name again in main', async () => {
      const shared = recordingShared()
      const w = ipcWorld({ shared })
      const bad: Array<[string, unknown[]]> = [
        [CONNECT_CHANNELS.joinProject, []],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 'garden', 'garden', 'extra']],
        [CONNECT_CHANNELS.joinProject, ['0123ABCD', 'garden', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['studio', 'garden', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', '', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 'garden', '@sessions']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', '@mesh', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 'x'.repeat(255), 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 'gar\nden', 'garden']],
        [CONNECT_CHANNELS.joinProject, ['0123abcd', 7, 'garden']],
        [CONNECT_CHANNELS.joinProject, [{ id: '0123abcd', project: 'garden', hubProject: 'garden' }]],
        [CONNECT_CHANNELS.leaveProject, []],
        [CONNECT_CHANNELS.leaveProject, ['garden', 'extra']],
        [CONNECT_CHANNELS.leaveProject, ['']],
        [CONNECT_CHANNELS.leaveProject, ['@sessions']],
        [CONNECT_CHANNELS.leaveProject, [7]],
        [CONNECT_CHANNELS.leaveProject, [['garden']]],
      ]
      for (const [channel, args] of bad) {
        expect(await w.call(channel, w.local, ...args), `${channel} ${JSON.stringify(args)}`).toEqual(UNAVAILABLE)
      }
      expect(shared.seen).toEqual([])
      // without the watch (off macOS, or before it starts) both answer unavailable
      const bare = ipcWorld()
      expect(await bare.call(CONNECT_CHANNELS.joinProject, bare.local, '0123abcd', 'garden', 'garden')).toEqual(UNAVAILABLE)
      expect(await bare.call(CONNECT_CHANNELS.leaveProject, bare.local, 'garden')).toEqual(UNAVAILABLE)
    })

    it('view() lists the stored hub\u2019s joins, and none without a hub or the watch', async () => {
      const shared = recordingShared()
      const w = ipcWorld({ shared })
      expect(await w.call(CONNECT_CHANNELS.view, w.local)).toMatchObject({ hub: null, joins: [] })
      expect(shared.seen).toEqual([])
      const connected = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
      expect(await w.call(CONNECT_CHANNELS.view, w.local)).toMatchObject({ hub: { id: connected.id }, joins: [{ project: 'garden', hubProject: 'garden' }] })
      expect(shared.seen).toEqual([`joins ${connected.id}`])
      const bare = ipcWorld()
      await bare.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' })
      expect(await bare.call(CONNECT_CHANNELS.view, bare.local)).toMatchObject({ joins: [] })
    })
  })

  it('agentInboxDesk answers the hub view’s top frame only, and retry only from the offline file', async () => {
    const w = ipcWorld()
    const result = await w.connect!.connect({ address: HOST, code: '7K3QX-9M2PD' })
    expect(result).toMatchObject({ ok: true, state: 'online' })
    expect(await w.call(DESK_CHANNELS.connection, w.hubEvent)).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' })
    expect(await w.call(DESK_CHANNELS.connection, w.offlineEvent)).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' })
    expect(await w.call(DESK_CHANNELS.connection, w.local)).toEqual(UNAVAILABLE)
    expect(await w.call(DESK_CHANNELS.connection, { sender: w.hubContents, senderFrame: { url: `${ORIGIN}/`, parent: {} } })).toEqual(UNAVAILABLE)
    expect(await w.call(DESK_CHANNELS.connection, w.hubEvent, 'extra')).toEqual(UNAVAILABLE)
    expect(await w.call(DESK_CHANNELS.retry, w.hubEvent)).toEqual({ ok: false })
    expect(await w.call(DESK_CHANNELS.retry, w.local)).toEqual({ ok: false })
    expect(await w.call(DESK_CHANNELS.retry, w.offlineEvent, 'extra')).toEqual({ ok: false })
    expect(w.retries).toEqual([])
    expect(await w.call(DESK_CHANNELS.retry, w.offlineEvent)).toEqual({ ok: true })
    expect(w.retries).toEqual([1])
  })

  it('no answer on any channel holds the secret, the encrypted blob, the device id or the node id', async () => {
    const w = ipcWorld()
    const connected = await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' }) as { id: string }
    expect(connected).toMatchObject({ ok: true, label: 'studio', state: 'online' })
    const { readFileSync } = await import('node:fs')
    const stored = JSON.parse(readFileSync(w.connect!.file, 'utf8')) as { hubs: Record<string, { secret: string; node: string; device: string }> }
    const entry = Object.values(stored.hubs)[0]!
    const answers: unknown[] = [connected]
    answers.push(await w.call(CONNECT_CHANNELS.view, w.local))
    answers.push(await w.call(CONNECT_CHANNELS.show, w.local, connected.id))
    answers.push(await w.call(CONNECT_CHANNELS.show, w.local, null))
    answers.push(await w.call(DESK_CHANNELS.connection, w.hubEvent))
    answers.push(await w.call(DESK_CHANNELS.connection, w.offlineEvent))
    answers.push(await w.call(DESK_CHANNELS.retry, w.offlineEvent))
    answers.push(await w.call(CONNECT_CHANNELS.connect, w.local, { address: HOST, code: '7K3QX-9M2PD' }))
    answers.push(await w.call(CONNECT_CHANNELS.forget, w.local, connected.id))
    answers.push(await w.call(CONNECT_CHANNELS.view, w.local))
    const text = JSON.stringify(answers)
    for (const value of [SECRET, entry.secret, entry.device, entry.node, DEVICE, 'nHubStable1CNTRL', Buffer.from(SECRET).toString('base64')]) {
      expect(text.includes(value), value).toBe(false)
    }
  })
})

// #617 PR 3c fix round: the other Mac's view is on top only while this Mac's own page can draw the
// strip, and current() is a view really on top.
describe('createHubView: shown only where the strip can be drawn, and current() tells the truth', () => {
  it('refuses show(id) while this window’s page is not the one the app owns, and says so', async () => {
    const w = world({ owned: false })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.canShow()).toBe(false)
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'not_owned' })
    expect(w.hub.current()).toBeNull()
    expect(w.view().visible).toBe(false)
    // This Mac is always allowed
    expect(w.hub.show(null)).toEqual({ ok: true, showing: null })
  })

  it('never shows the hub when the caller does not give the guard', async () => {
    const w = world({ noGate: true })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.canShow()).toBe(false)
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'not_owned' })
  })

  it('goes back to This Mac the moment the page loses the binding, and offers the hub again once it has it back', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.current()).toBe(ID)
    w.changes.mockClear()
    w.gate.owned = false
    w.hub.ownerChanged()
    expect(w.hub.current()).toBeNull()
    expect(w.view().visible).toBe(false)
    expect(w.log.at(-1)).toBe(`focus ${w.local.id}`)
    expect(w.changes).toHaveBeenCalled()
    w.gate.owned = true
    w.hub.ownerChanged()
    expect(w.hub.canShow()).toBe(true)
    // it does not come back on top by itself
    expect(w.hub.current()).toBeNull()
  })

  it('a first build that finds no stored hub is tried again at the next change, and show(id) never answers ok with no view', async () => {
    const w = world({ stored: null })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.views).toHaveLength(0)
    expect(w.hub.show(ID)).toEqual({ ok: false, reason: 'not_ready' })
    expect(w.hub.current()).toBeNull()
    w.connect.store.stored = undefined
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.views).toHaveLength(1)
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.current()).toBe(ID)
  })

  it('a session that cannot be set up is tried again too', async () => {
    const w = world()
    const ses = w.session.fromPartition(`persist:hub-${ID}`) as unknown as { setProxy: () => Promise<void> }
    const real = ses.setProxy.bind(ses)
    ses.setProxy = async () => { throw new Error('no proxy') }
    w.connect.set(hubState('online'))
    await settle()
    expect(w.views).toHaveLength(0)
    ses.setProxy = real
    w.connect.set(hubState('retrying', 'unreachable'))
    await settle()
    expect(w.views).toHaveLength(1)
  })

  it('show(id) while the view is being built is accepted, but current() stays null until it is on top', async () => {
    const w = world()
    let release!: () => void
    w.connect.store.hold = new Promise<void>((resolve) => { release = resolve })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.current()).toBeNull()
    release()
    await settle()
    expect(w.hub.current()).toBe(ID)
    expect(w.view().visible).toBe(true)
  })

  it('a rebuilt view is not current until it exists', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.contents().destroyed = true
    w.contents().emit('destroyed')
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    expect(w.hub.current()).toBeNull()
    await settle()
    expect(w.hub.current()).toBe(ID)
  })

  it('gives the view an opaque background before it is added, so this Mac’s page never shows through', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.view().background).toBe('#101214')
    expect(w.log.indexOf('background #101214')).toBeLessThan(w.log.indexOf('add view'))
  })

  it('keeps the default background, and still adds the view, when no colour is given', async () => {
    const w = world({ noBackground: true })
    w.connect.set(hubState('online'))
    await settle()
    expect(w.log.some((line) => line.startsWith('background '))).toBe(false)
    expect(w.log).toContain('add view')
  })
})

describe('createHubView: the inset follows the local page’s zoom', () => {
  it('is the strip’s CSS height times the local page’s zoom factor, in window pixels', () => {
    expect(insetFor(1)).toBe(36)
    expect(insetFor(1.44)).toBe(52)
    expect(insetFor(0.8)).toBe(29)
    expect(insetFor(Number.NaN)).toBe(36)
    expect(insetFor(0)).toBe(36)
  })

  it('lays the view out at the local page’s zoom on show and on layout()', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    w.local.zoomLevel = 2
    w.hub.show(ID)
    expect(w.view().bounds).toEqual({ x: 0, y: 52, width: 1200, height: 748 })
    w.local.zoomLevel = 0
    w.hub.layout()
    expect(w.view().bounds).toEqual({ x: 0, y: 36, width: 1200, height: 764 })
  })

  it('the View menu’s zoom items zoom the focused contents, then lay the view out again', () => {
    const contents = { level: 0, getZoomLevel() { return this.level }, setZoomLevel(l: number) { this.level = l }, isDestroyed: () => false }
    const after = vi.fn()
    const items = zoomMenuItems({ focused: () => contents, after })
    expect(items.map((item) => [item.label, item.accelerator])).toEqual([
      ['Actual Size', 'CommandOrControl+0'], ['Zoom In', 'CommandOrControl+Plus'], ['Zoom Out', 'CommandOrControl+-'],
    ])
    items[1]!.click()
    items[1]!.click()
    expect(contents.level).toBe(1)
    expect(after).toHaveBeenCalledTimes(2)
    items[2]!.click()
    expect(contents.level).toBe(0.5)
    items[0]!.click()
    expect(contents.level).toBe(0)
    // with nothing focused, it still lays out
    zoomMenuItems({ focused: () => null, after })[1]!.click()
    expect(after).toHaveBeenCalledTimes(5)
  })
})

// #617 PR 4a: a click on a hub's notification lands on its ask inside the hub's page
describe('createHubView: land(id, hash)', () => {
  async function online() {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    expect(w.hub.show(ID)).toEqual({ ok: true, showing: ID })
    return w
  }

  it('sets location.hash in the hub’s page, JSON-quoted, for the active hub with its page loaded', async () => {
    const w = await online()
    expect(w.hub.land(ID, '#item/q-1.a_b~c%2Fd')).toEqual({ ok: true })
    expect(w.contents().scripts).toEqual(['location.hash = "#item/q-1.a_b~c%2Fd"'])
    // never in this Mac's own page
    expect(w.local.scripts).toEqual([])
  })

  it.each([
    ['another link', '#boards'],
    ['no id', '#item/'],
    ['a quote', '#item/a"b'],
    ['a space', '#item/a b'],
    ['a script', 'javascript:alert(1)'],
    ['a path', '#item/a/b'],
    ['too long', `#item/${'a'.repeat(201)}`],
    ['not text', 42],
    ['null', null],
  ])('does nothing for %s', async (_name, hash) => {
    const w = await online()
    expect(w.hub.land(ID, hash)).toEqual({ ok: false })
    expect(w.contents().scripts).toEqual([])
  })

  it('takes an id of at most 200 characters', async () => {
    const w = await online()
    expect(w.hub.land(ID, `#item/${'a'.repeat(200)}`)).toEqual({ ok: true })
  })

  it('does nothing over the offline page', async () => {
    const w = await online()
    w.connect.set(hubState('refused', 'refused'))
    await settle()
    expect(w.contents().url).toBe(OFFLINE_URL)
    expect(w.hub.land(ID, '#item/q-1')).toEqual({ ok: false })
    expect(w.contents().scripts).toEqual([])
  })

  it('does nothing while the first check runs and nothing is loaded', async () => {
    const w = world()
    w.connect.set(hubState('retrying', 'connecting'))
    await settle()
    expect(w.hub.land(ID, '#item/q-1')).toEqual({ ok: false })
  })

  it('does nothing when the page has gone off the hub’s origin', async () => {
    const w = await online()
    w.contents().url = 'https://elsewhere.example.com/'
    expect(w.hub.land(ID, '#item/q-1')).toEqual({ ok: false })
    expect(w.contents().scripts).toEqual([])
  })

  it('does nothing for another id', async () => {
    const w = await online()
    expect(w.hub.land('89abcdef', '#item/q-1')).toEqual({ ok: false })
    expect(w.hub.land(null, '#item/q-1')).toEqual({ ok: false })
    expect(w.contents().scripts).toEqual([])
  })

  it('does nothing once the view closed itself, was dropped or destroyed', async () => {
    const closed = await online()
    const contents = closed.contents()
    contents.close()
    expect(closed.hub.land(ID, '#item/q-1')).toEqual({ ok: false })
    expect(contents.scripts).toEqual([])

    const dropped = await online()
    dropped.connect.set({ mode: 'local' })
    await settle()
    expect(dropped.hub.land(ID, '#item/q-1')).toEqual({ ok: false })

    const destroyed = await online()
    destroyed.hub.destroy()
    expect(destroyed.hub.land(ID, '#item/q-1')).toEqual({ ok: false })
    expect(destroyed.contents().scripts).toEqual([])
  })
})

// #701 slice 5: a guest's hub tags every answer with its scope; a new tag means the owner changed what
// it shares, so the connection reads /api/version again at once and the strip redraws
describe('createHubView: a guest hub\'s scope tag', () => {
  it('kicks the connection when the hub\'s scope tag changes, and only then, and passes every answer on unchanged', async () => {
    const w = world()
    w.connect.set(hubState('online'))
    await settle()
    const receive = (url: string, responseHeaders: Record<string, string[]>) => {
      let answer: unknown
      w.ses().received!({ url, responseHeaders, resourceType: 'xhr' }, (response) => { answer = response })
      return answer
    }
    expect(receive(`${ORIGIN}/api/items`, { 'x-agent-inbox-scope': ['aaaa1111'] })).toEqual({})
    expect(w.connect.kick).not.toHaveBeenCalled()
    receive(`${ORIGIN}/api/boards`, { 'X-Agent-Inbox-Scope': ['aaaa1111'] })
    receive(`${ORIGIN}/api/items`, {})
    expect(w.connect.kick).not.toHaveBeenCalled()
    receive(`${ORIGIN}/api/items`, { 'x-agent-inbox-scope': ['bbbb2222'] })
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
    receive('https://elsewhere.example.ts.net/api/items', { 'x-agent-inbox-scope': ['cccc3333'] })
    expect(w.connect.kick).toHaveBeenCalledTimes(1)
  })
})
