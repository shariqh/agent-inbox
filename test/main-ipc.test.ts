// Every IPC channel electron/main.cjs registers, and what the hub view gets from each (#617, PR 3b;
// design §3.3 "The view" and §3.6). The hub view shows another Mac's page in this app's window, in
// its own webContents. It must get none of this app's privileges: every channel but the two
// agentInboxDesk ones must answer the hub view exactly as it answers a stranger, and call nothing.
//
// The real main.cjs runs here against a fake `electron` whose `app.whenReady()` never resolves:
// its top level registers every channel it has, with the real policy modules behind them, and no
// window, server, network or Keychain is touched. A direct `eval` closure appended to the source
// sets the window's grants the way createWindow and the install binding would, so the local
// window is trusted and the comparison means something.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import hubViewModule from '../electron/hub-view.cjs'
import { scratchDir } from './scratch.js'

const { trustedDeskSender } = hubViewModule

const REPO = join(import.meta.dirname, '..')
const MAIN = join(REPO, 'electron', 'main.cjs')
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8')
const HUB_ORIGIN = 'https://hub.example.ts.net'
const OFFLINE_URL = pathToFileURL(join(REPO, 'electron', 'remote-offline.html')).href
const ID = '0123abcd'
const CHAT_ID = '0f1e2d3c-4b5a-4968-8776-655443322110'
const LAUNCH_ID = '11111111-2222-4333-8444-555555555555'
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
const MADE_UP_ID = '1234567890-agentinbox.apps.googleusercontent.com'
const REDIRECT = 'com.googleusercontent.apps.1234567890-agentinbox:/oauth2redirect'
const googleClient = createRequire(import.meta.url)('../electron/google-client.cjs') as typeof import('../electron/google-client.cjs')
const signInModule = createRequire(import.meta.url)('../electron/sign-in.cjs') as typeof import('../electron/sign-in.cjs')
/** Google's sign-in address for the made-up client, as the hub builds it. */
const address = (state: string) => `${AUTH}?${new URLSearchParams({
  client_id: MADE_UP_ID, redirect_uri: REDIRECT, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file',
  code_challenge: 'C'.repeat(43), code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent',
})}`

type Handler = (event: unknown, ...args: unknown[]) => unknown

// Each channel main registers: who may use it, and arguments that pass its own arity and type
// checks, so the sender check is what decides. A channel missing here fails the test below.
const CHANNELS: Record<string, { allows: 'local page only' | 'hub view'; args: unknown[] }> = {
  'agent-inbox:update-state': { allows: 'local page only', args: [] },
  'agent-inbox:update-check': { allows: 'local page only', args: [] },
  'agent-inbox:update-automatic': { allows: 'local page only', args: [true] },
  'agent-inbox:update-download': { allows: 'local page only', args: [] },
  'agent-inbox:update-download-cancel': { allows: 'local page only', args: [] },
  'agent-inbox:update-install': { allows: 'local page only', args: [] },
  'agent-inbox:update-restart': { allows: 'local page only', args: [] },
  'agent-inbox:update-open-release': { allows: 'local page only', args: [] },
  'agent-inbox:install-available': { allows: 'local page only', args: [] },
  'agent-inbox:install': { allows: 'local page only', args: ['claude'] },
  'agent-inbox:open-link': { allows: 'local page only', args: [{ kind: 'web', url: 'https://example.com/' }] },
  'agent-inbox:link-files-available': { allows: 'local page only', args: [] },
  'agent-inbox:link-settings': { allows: 'local page only', args: [] },
  'agent-inbox:link-settings-set': { allows: 'local page only', args: ['web', 'default'] },
  'agent-inbox:link-settings-choose-app': { allows: 'local page only', args: ['markdown'] },
  'agent-inbox:link-settings-add-type': { allows: 'local page only', args: ['txt'] },
  'agent-inbox:link-settings-remove-type': { allows: 'local page only', args: ['txt'] },
  'agent-inbox:terminal-setting': { allows: 'local page only', args: [] },
  'agent-inbox:terminal-setting-set': { allows: 'local page only', args: ['terminal'] },
  'agent-inbox:set-theme-preference': { allows: 'local page only', args: ['dark'] },
  'agent-inbox:launch-available': { allows: 'local page only', args: [] },
  'agent-inbox:launch-set-enabled': { allows: 'local page only', args: [false] },
  'agent-inbox:launch-choose-folder': { allows: 'local page only', args: [] },
  'agent-inbox:launch-choose-worktree-root': { allows: 'local page only', args: [] },
  'agent-inbox:launch-reset-worktree-root': { allows: 'local page only', args: [] },
  'agent-inbox:launch-start': { allows: 'local page only', args: [{ folder: '/tmp' }] },
  'agent-inbox:launch-stop': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-close': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-resume': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-approve': { allows: 'local page only', args: [{ launch: LAUNCH_ID }] },
  'agent-inbox:launch-remove-worktree': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-open-worktree': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-take-over': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-forget': { allows: 'local page only', args: [LAUNCH_ID] },
  'agent-inbox:launch-resume-with-budget': { allows: 'local page only', args: [{ id: LAUNCH_ID, add: 1 }] },
  'agent-inbox:launch-set-max-sessions': { allows: 'local page only', args: [2] },
  'agent-inbox:launch-continue-chat': { allows: 'local page only', args: [{ tool: 'claude', id: CHAT_ID, mode: 'ask', prompt: 'go' }] },
  'agent-inbox:chat-resume-available': { allows: 'local page only', args: [] },
  'agent-inbox:chat-resume': { allows: 'local page only', args: [{ tool: 'claude', id: CHAT_ID }] },
  // agent setup in the app, step 2a: the mesh bridge, for the owned local page only
  'agent-inbox:mesh-available': { allows: 'local page only', args: [] },
  'agent-inbox:mesh-run': { allows: 'local page only', args: ['servers', {}] },
  'agent-inbox:mesh-choose-file': { allows: 'local page only', args: ['key'] },
  // Settings → Other devices (#617, PR 2d): the hub controller's panel, for the owned local page only
  'agent-inbox:remote-entry': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-turn-on': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-turn-on-remove-devices': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-turn-off': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-remove-device': { allows: 'local page only', args: ['3f9c0a1b2d4e5f60'] },
  'agent-inbox:remote-entry-clear-unreadable': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-repair': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-acknowledge': { allows: 'local page only', args: ['a'.repeat(64)] },
  'agent-inbox:remote-entry-test': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-add-device': { allows: 'local page only', args: [] },
  'agent-inbox:remote-entry-open-at-login': { allows: 'local page only', args: [true] },
  'agent-inbox:remote-entry-recheck': { allows: 'local page only', args: [] },
  // #701: Add someone else's Mac and Change projects, on the hub's own page only
  'agent-inbox:remote-entry-add-guest': { allows: 'local page only', args: ['friend@example.com', ['garden']] },
  'agent-inbox:remote-entry-set-guest-projects': { allows: 'local page only', args: ['3f9c0a1b2d4e5f60', ['garden']] },
  // shared project: a guest's name, the owner's own name and a guest's agent switch, on the hub's own page only
  'agent-inbox:remote-entry-set-guest-name': { allows: 'local page only', args: ['3f9c0a1b2d4e5f60', 'Friend'] },
  'agent-inbox:remote-entry-set-owner-name': { allows: 'local page only', args: ['Owner'] },
  'agent-inbox:remote-entry-set-guest-agents': { allows: 'local page only', args: ['3f9c0a1b2d4e5f60', 'garden', true] },
  'agent-inbox:connect-view': { allows: 'local page only', args: [] },
  'agent-inbox:connect-connect': { allows: 'local page only', args: [{ address: 'hub.example.ts.net', code: '7K3QX-9M2PD' }] },
  'agent-inbox:connect-forget': { allows: 'local page only', args: [ID] },
  'agent-inbox:connect-show': { allows: 'local page only', args: [ID] },
  // #617 PR 4b: the Open desk command, proposed by the owned local page only
  'agent-inbox:connect-desk-command': { allows: 'local page only', args: [{ id: ID, command: 'ssh -t studio {attach}' }] },
  // #637: the hub's update, read and started by the owned local page only
  'agent-inbox:connect-hub-update': { allows: 'local page only', args: [ID] },
  'agent-inbox:connect-hub-update-start': { allows: 'local page only', args: [ID] },
  // Settings slice 2: the hub's Google Drive in This Mac's Settings, asked for by the owned local page only
  'agent-inbox:connect-hub-shared': { allows: 'local page only', args: [ID, 'status'] },
  // Task 4.2: the friend's join choice and leave, from the owned local page only
  'agent-inbox:connect-join-project': { allows: 'local page only', args: [ID, 'garden', 'garden'] },
  'agent-inbox:connect-leave-project': { allows: 'local page only', args: ['garden'] },
  // the shared location's gate secret: the owned local page's main frame only
  'agent-inbox:shared-gate': { allows: 'local page only', args: [] },
  // the shared location's browser sign-in (electron/sign-in.cjs), from the owned local page's main frame
  'agent-inbox:shared-sign-in-begin': { allows: 'local page only', args: [] },
  'agent-inbox:shared-sign-in-open': { allows: 'local page only', args: [`${AUTH}?state=x`] },
  'agent-inbox:shared-sign-in-cancel': { allows: 'local page only', args: [] },
  // the only six the hub view may use: its connection (label, state, version), Retry from the offline
  // file, (#617 PR 4b) Open desk and (#634) a card's file from the hub's own page
  'agent-inbox:desk-connection': { allows: 'hub view', args: [] },
  'agent-inbox:desk-retry': { allows: 'hub view', args: [] },
  'agent-inbox:desk-available': { allows: 'hub view', args: [] },
  'agent-inbox:desk-open': { allows: 'hub view', args: [{ session: 'session-1' }] },
  // #634: a card's file, opened as a copy on this Mac, from the hub's own page
  'agent-inbox:desk-files-available': { allows: 'hub view', args: [] },
  'agent-inbox:desk-open-file': { allows: 'hub view', args: [{ kind: 'item', id: 'item-1', path: '/Users/owner/docs/spec.md' }] },
  // the shared location's browser sign-in, from the hub's own page, with a press for begin
  'agent-inbox:desk-sign-in-begin': { allows: 'hub view', args: [] },
  'agent-inbox:desk-sign-in-open': { allows: 'hub view', args: [`${AUTH}?state=x`] },
  'agent-inbox:desk-sign-in-cancel': { allows: 'hub view', args: [] },
  // Settings slice 2: This Mac's Settings, asked for from the hub's own page with a press
  'agent-inbox:desk-open-settings': { allows: 'hub view', args: [] },
  // Settings slice 2: this Mac's six view preferences, set by the owned local page and read by the hub's own page
  'agent-inbox:connect-view-preferences': { allows: 'local page only', args: [{ theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true }] },
  'agent-inbox:desk-preferences': { allows: 'hub view', args: [] },
  // All view, release 2: Open desk and a card's file from the laptop's own window while it shows All, on channels of their own
  'agent-inbox:all-desk-available': { allows: 'local page only', args: [] },
  'agent-inbox:all-desk-open': { allows: 'local page only', args: [{ session: `${ID}_session-1` }] },
  'agent-inbox:all-files-available': { allows: 'local page only', args: [] },
  'agent-inbox:all-open-file': { allows: 'local page only', args: [{ kind: 'item', id: `${ID}_item-1`, path: '/Users/owner/garden/watering-plan.md' }] },
  // remote access through a relay (electron/relay-client.cjs): this Mac's own Settings only
  'agent-inbox:relay-view': { allows: 'local page only', args: [] },
  'agent-inbox:relay-turn-on': { allows: 'local page only', args: ['https://relay.example.com'] },
  'agent-inbox:relay-turn-off': { allows: 'local page only', args: [] },
  'agent-inbox:relay-create-key': { allows: 'local page only', args: ['Claude'] },
  'agent-inbox:relay-remove': { allows: 'local page only', args: [`c_${'a'.repeat(32)}`] },
}
// the one channel registered with ipcMain.on: the hub view's preload asks it synchronously as the hub's page loads
const SYNC_CHANNELS = ['agent-inbox:desk-preferences-seed']

/** An object that records every method called on it and answers each with `answer`. */
function recorder(label: string, calls: string[], answer: unknown = { recorded: true }) {
  return new Proxy({}, {
    get: (_target, name) => (name === 'then' ? undefined : (..._args: unknown[]) => { calls.push(`${label}.${String(name)}`); return answer }),
  })
}

// what BrowserWindow.fromWebContents answers: the test sets it to the window, for the local page AND the hub view, so a handler that trusts "it is in my window" is caught
const windowFor: { value: unknown } = { value: null }

// `importer`: the viewer's dynamic import, which code built by `new Function` cannot run under vitest,
// is routed to it, so startInProcess can be driven with a scratch entry
function loadMain(importer?: (url: string) => Promise<unknown>, modules: Record<string, unknown> = {}, over: { packaged?: boolean; env?: Record<string, string> } = {}) {
  const handlers = new Map<string, Handler>()
  const syncHandlers = new Map<string, (event: { returnValue?: unknown }, ...args: unknown[]) => void>()
  // what main registers with app.on, by event name
  const appEvents = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const other: string[] = []
  const calls: string[] = []
  // each application menu main sets, as its template
  const menus: unknown[] = []
  const scratch = scratchDir('main-ipc-')
  const shell = recorder('shell', calls, Promise.resolve(''))
  const dialog = recorder('dialog', calls, Promise.resolve({ canceled: true, filePaths: [], response: 1 }))
  const nativeTheme = { on: () => {}, themeSource: 'system', shouldUseDarkColors: false }
  const app = {
    isPackaged: over.packaged ?? true, name: 'Agent Inbox', runningUnderARM64Translation: false,
    getVersion: () => '2.12.0', getPath: (name: string) => join(scratch, name),
    whenReady: () => new Promise(() => {}), setBadgeCount: () => {}, isReady: () => false,
    on: (name: string, fn: (...args: unknown[]) => unknown) => { appEvents.set(name, [...appEvents.get(name) ?? [], fn]) },
    quit: () => calls.push('app.quit'), exit: () => calls.push('app.exit'), relaunch: () => calls.push('app.relaunch'),
  }
  const ipcMain = {
    handle: (channel: string, fn: Handler) => {
      if (handlers.has(channel)) throw new Error(`registered twice: ${channel}`)
      handlers.set(channel, fn)
    },
    handleOnce: (channel: string) => other.push(`handleOnce ${channel}`),
    on: (channel: string, fn: (event: { returnValue?: unknown }, ...args: unknown[]) => void) => { other.push(`on ${channel}`); syncHandlers.set(channel, fn) },
    once: (channel: string) => other.push(`once ${channel}`),
    addListener: (channel: string) => other.push(`addListener ${channel}`),
    prependListener: (channel: string) => other.push(`prependListener ${channel}`),
  }
  const electron = {
    app, ipcMain, shell, dialog, nativeTheme,
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => windowFor.value, getFocusedWindow: () => windowFor.value },
    WebContentsView: class {},
    Menu: { setApplicationMenu: (menu: unknown) => { menus.push(menu) }, buildFromTemplate: (template: unknown) => template },
    Notification: { isSupported: () => false },
    net: { isOnline: () => true },
    powerMonitor: { on: () => {} },
    safeStorage: recorder('safeStorage', calls, false),
    screen: {},
    session: { defaultSession: recorder('defaultSession', calls), fromPartition: () => recorder('partition', calls) },
  }
  const realRequire = createRequire(MAIN)
  const fakeProcess = Object.create(process, { platform: { value: 'darwin' }, arch: { value: 'arm64' }, env: { value: { HOME: scratch, ...over.env } } })
  let source = readFileSync(MAIN, 'utf8')
  if (importer) {
    const viewerImport = 'await import(pathToFileURL(entry).href)'
    expect(source.split(viewerImport)).toHaveLength(2)
    source = source.replace(viewerImport, 'await __importViewer(pathToFileURL(entry).href)')
  }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function('require', 'process', '__dirname', '__filename', 'module', 'exports', '__importViewer', `${source}\n;return (code) => eval(code)`) as
    (...args: unknown[]) => (code: string) => unknown
  const evaluate = run((id: string) => (id === 'electron' ? electron : Object.hasOwn(modules, id) ? modules[id] : realRequire(id)), fakeProcess, dirname(MAIN), MAIN, { exports: {} }, {}, importer)
  return { handlers, syncHandlers, other, calls, evaluate, nativeTheme, appEvents, menus }
}

describe('electron/main.cjs: every IPC channel, and the hub view', () => {
  let main: ReturnType<typeof loadMain>
  let urlBase: string
  const local = { id: 7, isDestroyed: () => false, send: () => {}, isFocused: () => true }
  const hubContents = { id: 8, isDestroyed: () => false }
  const stranger = { id: 99, isDestroyed: () => false }
  const shown: unknown[] = []
  // the hub the fake view says is on top; null is This Mac
  const onTop: { value: string | null } = { value: null }
  const retried: unknown[] = []

  beforeAll(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // the made-up client, as a packaged Mac app with its ID set has its own (electron/google-client.cjs)
    main = loadMain(undefined, { './google-client.cjs': { ...googleClient, appClient: () => googleClient.clientFor(MADE_UP_ID) } })
    urlBase = main.evaluate('URL_BASE') as string
    const win = { webContents: local, isDestroyed: () => false, show: () => {}, setBackgroundColor: () => {} }
    windowFor.value = win
    const harness = {
      win,
      installBinding: { settled: async () => {}, refresh: () => {} },
      update: recorder('updateController', main.calls, { status: 'idle', fake: true }),
      launch: recorder('launchController', main.calls, { available: true, enabled: true }),
      chat: recorder('chatResume', main.calls, { available: true, terminal: 'terminal' }),
      links: recorder('linkSettings', main.calls, { available: true, rules: [] }),
      connect: {
        view: async () => { main.calls.push('remoteConnect.view'); return { available: true, keychain: true, hub: null, problem: null } },
        connect: async () => { main.calls.push('remoteConnect.connect'); return { ok: false, reason: 'refused' } },
        forget: async () => { main.calls.push('remoteConnect.forget'); return { ok: true } },
        connection: () => ({ mode: 'hub', id: ID, label: 'studio', state: 'online', reason: null, version: '2.12.0' }),
        // #617 PR 4b: Open desk reads the stored hub and its base; it never gets as far as a fetch here
        storedHub: async () => ({ id: ID, machine: 'studio', deskCommand: 'ssh -t studio {attach}', guest: false }),
        hubBase: (id: unknown) => (id === ID ? `${HUB_ORIGIN}/` : null),
        hubFetch: () => async () => { main.calls.push('remoteConnect.hubFetch'); return new Response('[]') },
      },
      hub: {
        trusts: (event: unknown) => trustedDeskSender(event, { webContents: hubContents }, HUB_ORIGIN, OFFLINE_URL),
        current: () => onTop.value,
        mode: () => (onTop.value === null ? 'this' : 'hub'),
        show: (id: unknown) => { shown.push(id); return { ok: true, showing: id } },
        // #787: the All view, recorded as ['all', chosen]
        showAll: (chosen: unknown) => { shown.push(['all', chosen]); return { ok: true } },
        retry: async () => { retried.push(1); return { ok: true } },
        // no gesture in this harness: an open from the hub's page stops at the gesture check
        takeGesture: () => null,
      },
      relay: recorder('relayClient', main.calls, { available: true, enabled: false }),
    }
    ;(globalThis as Record<string, unknown>).__mainIpcHarness = harness
    // the window's grants as createWindow and the install binding set them for the owned viewer
    main.evaluate(`{
      const h = globalThis.__mainIpcHarness
      linkWindow = h.win; updateWindow = h.win; themeWindow = h.win; themeWindowWebContentsId = 7
      fileLinkWebContentsId = 7; setupInstallWebContentsId = 7; updateInstallWebContentsId = 7; launchWebContentsId = 7; meshWebContentsId = 7
      viewerOwned = true; setupInstallEnabled = true; launchEnabled = true
      installBinding = h.installBinding; updateController = h.update; launchController = h.launch; chatResume = h.chat
      linkSettings = h.links; remoteConnect = h.connect; hubView = h.hub; relayClient = h.relay
    }`)
  })

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).__mainIpcHarness
    vi.restoreAllMocks()
  })

  const frame = (url: string, parent: unknown = null) => ({ url, parent })
  const events = () => ({
    local: { sender: local, senderFrame: frame(urlBase) },
    stranger: { sender: stranger, senderFrame: frame(urlBase) },
    hub: { sender: hubContents, senderFrame: frame(`${HUB_ORIGIN}/`) },
    // the hub view with a frame claiming the local viewer's URL: still the hub view
    hubAsLocal: { sender: hubContents, senderFrame: frame(urlBase) },
    hubOffline: { sender: hubContents, senderFrame: frame(OFFLINE_URL) },
    hubSubFrame: { sender: hubContents, senderFrame: frame(`${HUB_ORIGIN}/`, frame(`${HUB_ORIGIN}/`)) },
    localSubFrame: { sender: local, senderFrame: frame(`${HUB_ORIGIN}/`, frame(urlBase)) },
  })

  it('registers only ipcMain.handle channels, but the one synchronous seed, and every one of them is classified here', () => {
    // Settings slice 2: the hub view's preload seeds this Mac's view preferences before the hub's page runs (added deliberately)
    expect(main.other).toEqual(SYNC_CHANNELS.map((channel) => `on ${channel}`))
    const registered = [...main.handlers.keys()].sort()
    const unclassified = registered.filter((channel) => !(channel in CHANNELS))
    expect(unclassified, 'classify each new channel in CHANNELS: local page only, or hub view').toEqual([])
    expect(registered).toEqual(Object.keys(CHANNELS).sort())
  })

  it('names in main.cjs only channels it registers at its top level, through one of six register functions or a literal', () => {
    const source = read('electron/main.cjs')
    // every use of ipcMain: the require, ipcMain.handle with a literal or handleLinkSettings' parameter, or a register call
    const uses = [...source.matchAll(/\bipcMain\b[^\n]*/g)].map((m) => m[0])
    for (const use of uses) {
      expect(use, use).toMatch(/^ipcMain(, Menu,|\.handle\('agent-inbox:[a-z-]+', |\.handle\(channel, async \(event, \.\.\.args\) => \{$|,$)/)
    }
    expect([...source.matchAll(/^(register\w+)\(\{\n {2}ipcMain,$/gm)].map((m) => m[1])).toEqual(['registerLaunchIpc', 'registerChatResumeIpc', 'registerMeshIpc', 'registerRemoteEntryIpc', 'registerHubIpc', 'registerRelayIpc'])
    expect(source.match(/\bipcMain,\n/g)).toHaveLength(6)
    // no channel is registered later, inside a function that runs after start-up
    const literals = [...source.matchAll(/ipcMain\.handle\('([a-z:-]+)'/g), ...source.matchAll(/handleLinkSettings\('([a-z:-]+)'/g)].map((m) => m[1])
    for (const channel of literals) expect(main.handlers.has(channel!), channel).toBe(true)
  })

  it.each(Object.entries(CHANNELS).filter(([, c]) => c.allows === 'local page only').map(([channel, c]) => [channel, c.args]))(
    '%s answers the hub view exactly as a stranger, and calls nothing',
    async (channel, args) => {
      const handler = main.handlers.get(channel)!
      const e = events()
      main.calls.length = 0
      const asStranger = await handler(e.stranger, ...args)
      const asHub = await handler(e.hub, ...args)
      const asHubLocalUrl = await handler(e.hubAsLocal, ...args)
      const asHubOffline = await handler(e.hubOffline, ...args)
      const asHubSubFrame = await handler(e.hubSubFrame, ...args)
      expect(asHub).toEqual(asStranger)
      expect(asHubLocalUrl).toEqual(asStranger)
      expect(asHubOffline).toEqual(asStranger)
      expect(asHubSubFrame).toEqual(asStranger)
      expect(main.calls, 'a refused sender reached something privileged').toEqual([])
      expect(shown).toEqual([])
    },
  )

  it.each([
    ['agent-inbox:link-files-available', []],
    ['agent-inbox:set-theme-preference', ['dark']],
    ['agent-inbox:install-available', []],
    ['agent-inbox:launch-available', []],
    ['agent-inbox:chat-resume-available', []],
    // the harness's home has no shim: not-installed, where a stranger hears unavailable
    ['agent-inbox:mesh-available', []],
    ['agent-inbox:mesh-run', ['servers', {}]],
    ['agent-inbox:connect-view', []],
    ['agent-inbox:connect-show', [null]],
    // #637: the harness's hub is online and its fetch answers an empty list, which reads as unreadable
    ['agent-inbox:connect-hub-update', [ID]],
    // the harness's hub is online but older than 3.3.0 or silent: any answer but a stranger's
    ['agent-inbox:connect-hub-shared', [ID, 'status']],
    ['agent-inbox:remote-entry', []],
    ['agent-inbox:shared-gate', []],
    ['agent-inbox:connect-view-preferences', [{ theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true }]],
    ['agent-inbox:relay-view', []],
    ['agent-inbox:relay-turn-off', []],
  ])('%s does answer the owned local page, so the comparison above is meaningful', async (channel, args) => {
    const handler = main.handlers.get(channel)!
    const e = events()
    const asStranger = await handler(e.stranger, ...args)
    const asLocal = await handler(e.local, ...args)
    expect(asLocal).not.toEqual(asStranger)
    expect(await handler(e.localSubFrame, ...args)).toEqual(asStranger)
  })

  it('the relay’s turn-on, create-key and remove need a fresh press in the window: one press, one call', async () => {
    const e = events()
    const create = main.handlers.get('agent-inbox:relay-create-key')!
    main.calls.length = 0
    expect(await create(e.local, 'Claude')).toEqual({ ok: false, reason: 'no_press' })
    // a hover is not a press
    main.evaluate(`relayPress.record({ type: 'mouseMove' })`)
    expect(await create(e.local, 'Claude')).toEqual({ ok: false, reason: 'no_press' })
    main.evaluate(`relayPress.record({ type: 'mouseDown' })`)
    expect(await create(e.local, 'Claude')).toEqual({ available: true, enabled: false })
    expect(await create(e.local, 'Claude')).toEqual({ ok: false, reason: 'no_press' })
    // a press is not spent by another window's call
    main.evaluate(`relayPress.record({ type: 'keyDown' })`)
    expect(await create(e.stranger, 'Claude')).toEqual({ available: false })
    expect(await main.handlers.get('agent-inbox:relay-remove')!(e.local, `c_${'a'.repeat(32)}`)).toEqual({ available: true, enabled: false })
    expect(main.calls).toEqual(['relayClient.createKey', 'relayClient.removeConnection'])
  })

  // All view, release 2: Open desk and a card's file from the All window take a fresh press of their own (allPress)
  describe('the All window’s own press gate', () => {
    const all = () => main.evaluate('allPressFrom({ sender: linkWindow.webContents })')
    const relay = () => main.evaluate('relayPressFrom({ sender: linkWindow.webContents })')

    it('a press in the window opens one desk or file, once', () => {
      main.evaluate(`allPress.record({ type: 'mouseDown' })`)
      expect(all()).toBe(true)
      expect(all()).toBe(false)
    })

    it('a relay press does not spend it, nor it the relay’s', () => {
      main.evaluate(`relayPress.record({ type: 'keyDown' })`)
      expect(all()).toBe(false)
      expect(relay()).toBe(true)
      main.evaluate(`allPress.record({ type: 'keyDown' })`)
      expect(relay()).toBe(false)
      expect(all()).toBe(true)
      // one press fed to both, as the window's listener does: each spends its own
      main.evaluate(`relayPress.record({ type: 'mouseDown' }); allPress.record({ type: 'mouseDown' })`)
      expect(relay()).toBe(true)
      expect(all()).toBe(true)
      expect([all(), relay()]).toEqual([false, false])
    })

    it('refuses a press older than 5 s, from another sender, or in an unfocused window', () => {
      const clock = { now: 1_000_000 }
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now)
      try {
        // a main of its own, made while the clock is the test's, so its gate reads that clock
        const fresh = loadMain()
        const focus = { value: true }
        const contents = { id: 7, isDestroyed: () => false, isFocused: () => focus.value }
        ;(fresh.evaluate('(win) => { linkWindow = win }') as (win: unknown) => void)({ webContents: contents, isDestroyed: () => false })
        const record = fresh.evaluate('(input) => allPress.record(input)') as (input: unknown) => void
        const take = fresh.evaluate('(event) => allPressFrom(event)') as (event: unknown) => boolean
        record({ type: 'mouseDown' })
        clock.now += 5_000
        expect(take({ sender: contents })).toBe(false)
        record({ type: 'mouseDown' })
        clock.now += 4_999
        expect(take({ sender: contents })).toBe(true)
        // another sender, the hub view's or a stranger's, neither takes nor spends it
        record({ type: 'keyDown' })
        for (const sender of [{ id: 8, isDestroyed: () => false }, { id: 99 }, null]) expect(take({ sender })).toBe(false)
        expect(take(null)).toBe(false)
        expect(take({ sender: contents })).toBe(true)
        // an unfocused window takes nothing, and keeps the press for when it is focused again
        record({ type: 'mouseDown' })
        focus.value = false
        expect(take({ sender: contents })).toBe(false)
        focus.value = true
        expect(take({ sender: contents })).toBe(true)
      } finally {
        spy.mockRestore()
      }
    })

    it('a mouse move is not a press', () => {
      for (const type of ['mouseMove', 'mouseWheel', 'mouseEnter', 'mouseLeave']) main.evaluate(`allPress.record({ type: '${type}' })`)
      main.evaluate('allPress.record(null)')
      expect(all()).toBe(false)
    })

    // One physical press pays for one action: only a press's start arms the gate. A main of its own on the test's
    // clock, showing All; time moves only when a test says so. An open that passes the press check reads the
    // harness hub: Open desk finds no session (`not_found`), a file finds no remote entry (`unreachable`).
    async function onAllClock(run: (rig: {
      press: (...inputs: unknown[]) => void
      later: (ms: number) => void
      take: () => boolean
      desk: () => Promise<unknown>
      file: () => Promise<unknown>
    }) => Promise<void>) {
      const clock = { now: 1_000_000 }
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now)
      try {
        const fresh = loadMain()
        fresh.evaluate(`{
          const h = globalThis.__mainIpcHarness
          linkWindow = h.win; fileLinkWebContentsId = 7; remoteConnect = h.connect; hubView = { ...h.hub, mode: () => 'all' }
        }`)
        const record = fresh.evaluate('(input) => allPress.record(input)') as (input: unknown) => void
        const e = events()
        await run({
          press: (...inputs) => { for (const input of inputs) record(input) },
          later: (ms) => { clock.now += ms },
          take: () => fresh.evaluate('allPressFrom({ sender: linkWindow.webContents })') as boolean,
          desk: async () => fresh.handlers.get('agent-inbox:all-desk-open')!(e.local, { session: `${ID}_session-1` }),
          file: async () => fresh.handlers.get('agent-inbox:all-open-file')!(e.local, { kind: 'item', id: `${ID}_item-1`, path: '/Users/owner/garden/watering-plan.md' }),
        })
      } finally {
        spy.mockRestore()
      }
    }
    const DESK_PASSED = { ok: false, reason: 'not_found' }
    const FILE_PASSED = { ok: false, reason: 'unreachable' }
    const NO_GESTURE = { ok: false, reason: 'no_gesture' }

    it('a click’s mouseDown pays for one action, and its mouseUp for none: file then desk, desk then file', async () => {
      await onAllClock(async ({ press, desk, file }) => {
        press({ type: 'mouseDown' })
        expect(await file()).toEqual(FILE_PASSED)
        press({ type: 'mouseUp' })
        expect(await desk()).toEqual(NO_GESTURE)
      })
      await onAllClock(async ({ press, desk, file }) => {
        press({ type: 'mouseDown' })
        expect(await desk()).toEqual(DESK_PASSED)
        press({ type: 'mouseUp' })
        expect(await file()).toEqual(NO_GESTURE)
      })
    })

    it('one keystroke (rawKeyDown, char, keyUp) pays for exactly one action', async () => {
      await onAllClock(async ({ press, later, desk, file }) => {
        press({ type: 'rawKeyDown' })
        expect(await file()).toEqual(FILE_PASSED)
        press({ type: 'char' })
        expect(await desk()).toEqual(NO_GESTURE)
        // past the file rate's gap, so only the press check can refuse it
        later(1_000)
        press({ type: 'keyUp' })
        expect(await file()).toEqual(NO_GESTURE)
      })
    })

    // electron.d.ts (the installed Electron): a window's input-event hands an InputEvent, whose optional
    // `modifiers` lists 'isautorepeat' for a repeat; the keyboard Input of before-input-event has `isAutoRepeat: boolean`
    it('a key’s auto-repeat is not a press, in every form Electron’s types give it', async () => {
      await onAllClock(async ({ press, take }) => {
        for (const type of ['rawKeyDown', 'keyDown']) {
          for (const repeat of [
            { type, modifiers: ['isautorepeat'] },
            { type, modifiers: ['shift', 'isautorepeat'] },
            { type, isAutoRepeat: true },
            { type, isAutoRepeat: true, modifiers: [] },
            { type, isAutoRepeat: false, modifiers: ['isautorepeat'] },
            // a `modifiers` that is there but not a list cannot be read: not a press
            { type, modifiers: 'isautorepeat' },
            { type, modifiers: null },
          ]) {
            press(repeat)
            expect(take(), JSON.stringify(repeat)).toBe(false)
          }
        }
        // a held key: its first rawKeyDown pays for one action, and its repeats for none
        press({ type: 'rawKeyDown' })
        expect(take()).toBe(true)
        for (let i = 0; i < 3; i++) {
          press({ type: 'rawKeyDown', modifiers: ['isautorepeat'] })
          expect(take()).toBe(false)
        }
        // with modifiers but no repeat, or no modifiers at all, it is a press
        for (const start of [{ type: 'keyDown', modifiers: ['shift'] }, { type: 'mouseDown', modifiers: ['leftbuttondown'] }, { type: 'keyDown', isAutoRepeat: false, modifiers: [] }]) {
          press(start)
          expect(take(), JSON.stringify(start)).toBe(true)
        }
      })
    })

    it('no input but a press’s start arms it: mouseUp, keyUp, char, touch, gesture and pointer input alone do not', async () => {
      // every InputEvent type in the installed electron.d.ts but mouseDown, rawKeyDown and keyDown
      const others = ['undefined', 'mouseUp', 'mouseMove', 'mouseEnter', 'mouseLeave', 'contextMenu', 'mouseWheel', 'keyUp', 'char',
        'gestureScrollBegin', 'gestureScrollEnd', 'gestureScrollUpdate', 'gestureFlingStart', 'gestureFlingCancel', 'gesturePinchBegin',
        'gesturePinchEnd', 'gesturePinchUpdate', 'gestureTapDown', 'gestureShowPress', 'gestureTap', 'gestureTapCancel', 'gestureShortPress',
        'gestureLongPress', 'gestureLongTap', 'gestureTwoFingerTap', 'gestureTapUnconfirmed', 'gestureDoubleTap', 'touchStart', 'touchMove',
        'touchEnd', 'touchCancel', 'touchScrollStarted', 'pointerDown', 'pointerUp', 'pointerMove', 'pointerRawUpdate', 'pointerCancel',
        'pointerCausedUaAction']
      await onAllClock(async ({ press, take }) => {
        for (const type of others) {
          press({ type })
          expect(take(), type).toBe(false)
        }
        press(undefined, {}, { type: 'MouseDown' }, { type: ['mouseDown'] })
        expect(take()).toBe(false)
      })
    })

    it('a click, Enter and Space on a focused button each still open one desk or file', async () => {
      await onAllClock(async ({ press, later, desk, file }) => {
        // a click: the page's click handler sends the request after mouseUp
        press({ type: 'mouseDown' }, { type: 'mouseUp' })
        expect(await desk()).toEqual(DESK_PASSED)
        expect(await desk()).toEqual(NO_GESTURE)
        // Enter: the button's click comes on keydown, before the char and keyUp
        later(60_000)
        press({ type: 'rawKeyDown' })
        expect(await file()).toEqual(FILE_PASSED)
        press({ type: 'char' }, { type: 'keyUp' })
        expect(await file()).toEqual(NO_GESTURE)
        // Space: the button's click comes on keyup
        later(60_000)
        press({ type: 'rawKeyDown' }, { type: 'char' }, { type: 'keyUp' })
        expect(await desk()).toEqual(DESK_PASSED)
        expect(await file()).toEqual(NO_GESTURE)
      })
    })

    it('the All channels reach the handlers with the window’s mode and press', async () => {
      const harness = (globalThis as unknown as Record<string, { hub: { mode: () => string } }>).__mainIpcHarness!
      const mode = harness.hub.mode
      const e = events()
      const desk = main.handlers.get('agent-inbox:all-desk-open')!
      const file = main.handlers.get('agent-inbox:all-open-file')!
      const deskAsk = [{ session: `${ID}_session-1` }]
      const fileAsk = [{ kind: 'item', id: `${ID}_item-1`, path: '/Users/owner/garden/watering-plan.md' }]
      main.calls.length = 0
      try {
        // This Mac on top: refused before any press is spent or the hub is asked
        harness.hub.mode = () => 'this'
        main.evaluate(`allPress.record({ type: 'mouseDown' })`)
        expect(await desk(e.local, ...deskAsk)).toEqual({ ok: false, reason: 'unavailable' })
        expect(await file(e.local, ...fileAsk)).toEqual({ ok: false, reason: 'unavailable' })
        expect(await main.handlers.get('agent-inbox:all-desk-available')!(e.local)).toEqual({ open: false })
        expect(await main.handlers.get('agent-inbox:all-files-available')!(e.local)).toEqual({ files: false })
        expect(main.calls).toEqual([])
        // All on top: the press is the window's, the hub is the harness's (online, with a saved command)
        harness.hub.mode = () => 'all'
        expect(await main.handlers.get('agent-inbox:all-desk-available')!(e.local)).toEqual({ open: true })
        expect(await main.handlers.get('agent-inbox:all-files-available')!(e.local)).toEqual({ files: true })
        // the press recorded above, still fresh, opens one desk: the harness hub's activity is an empty list
        expect(await desk(e.local, ...deskAsk)).toEqual({ ok: false, reason: 'not_found' })
        expect(main.calls).toEqual(['remoteConnect.hubFetch'])
        expect(await desk(e.local, ...deskAsk)).toEqual({ ok: false, reason: 'no_gesture' })
        // a file: one more press, and the harness's fetch answers without the remote entry's marker
        main.evaluate(`allPress.record({ type: 'keyDown' })`)
        expect(await file(e.local, ...fileAsk)).toEqual({ ok: false, reason: 'unreachable' })
        expect(main.calls).toEqual(['remoteConnect.hubFetch', 'remoteConnect.hubFetch'])
        // the hub view's page, in All with a press waiting, is still nobody here
        main.evaluate(`allPress.record({ type: 'keyDown' })`)
        expect(await desk(e.hub, ...deskAsk)).toEqual({ ok: false, reason: 'unavailable' })
        expect(await main.evaluate('allPressFrom({ sender: linkWindow.webContents })')).toBe(true)
      } finally {
        harness.hub.mode = mode
      }
    })

    it('the window’s input-event listener feeds both gates', () => {
      const source = read('electron/main.cjs')
      const head = "win.webContents.on('input-event', (_event, input) => {"
      // one listener, and no other input-event listener anywhere in main
      expect(source.split("'input-event'")).toHaveLength(2)
      expect(source.split(head)).toHaveLength(2)
      const start = source.indexOf(head)
      const block = source.slice(start, source.indexOf('\n  })\n', start))
      expect(block).toContain('relayPress.record(input)')
      expect(block).toContain('allPress.record(input)')
      expect(block.indexOf('relayPress.record(input)')).toBeLessThan(block.indexOf('allPress.record(input)'))
    })
  })

  it('agentInboxConnect answers a reused viewer (the window’s page with no file-link grant) { available: false } on every channel', async () => {
    const e = events()
    const shownBefore = shown.length
    main.evaluate('fileLinkWebContentsId = null')
    try {
      for (const channel of Object.keys(CHANNELS).filter((name) => name.startsWith('agent-inbox:connect-'))) {
        expect(await main.handlers.get(channel)!(e.local, ...CHANNELS[channel]!.args), channel).toEqual({ available: false })
      }
    } finally {
      main.evaluate('fileLinkWebContentsId = 7')
    }
    expect(shown).toHaveLength(shownBefore)
  })

  // the shared location: its gate secret goes to ONE place, the owned local page's main frame on the viewer's origin
  it('answers the gate secret only to the window’s main frame on the local viewer’s origin while it shows the owned viewer', async () => {
    const gate = main.handlers.get('agent-inbox:shared-gate')!
    const e = events()
    const secret = main.evaluate('SHARED_GATE') as string
    expect(secret).toMatch(/^[0-9a-f]{64}$/)
    expect(await gate(e.local)).toBe(secret)
    // nothing to a child frame, the other Mac's view (whatever its frame claims), a stranger, another origin, or extra arguments
    for (const [name, event] of Object.entries({ ...e, localOtherOrigin: { sender: local, senderFrame: frame('https://example.com/') } })) {
      if (name !== 'local') expect(await gate(event), name).toBeNull()
    }
    expect(await gate(e.local, 'more')).toBeNull()
    // a reused viewer (the window's page with no file-link grant) gets nothing either
    main.evaluate('fileLinkWebContentsId = null')
    try {
      expect(await gate(e.local)).toBeNull()
    } finally {
      main.evaluate('fileLinkWebContentsId = 7')
    }
  })

  // the grant a launch sets (fileLinkWebContentsId) is read only once the install binding has settled
  it('answers the gate secret only after the install binding has settled, so a window asking at launch is not refused', async () => {
    const gate = main.handlers.get('agent-inbox:shared-gate')!
    const secret = main.evaluate('SHARED_GATE') as string
    let settle: () => void = () => {}
    const settled = new Promise<void>((resolve) => { settle = () => { main.evaluate('fileLinkWebContentsId = 7'); resolve() } })
    ;(globalThis as Record<string, unknown>).__lateBinding = { settled: () => settled, refresh: () => {} }
    main.evaluate('installBinding = globalThis.__lateBinding; fileLinkWebContentsId = null')
    try {
      let answer: unknown = 'not yet'
      const asked = (async () => { answer = await gate(events().local) })()
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      await new Promise<void>((resolve) => setTimeout(resolve, 20))
      expect(answer).toBe('not yet')
      settle()
      await asked
      expect(answer).toBe(secret)
    } finally {
      main.evaluate('installBinding = globalThis.__mainIpcHarness.installBinding; fileLinkWebContentsId = 7')
      delete (globalThis as Record<string, unknown>).__lateBinding
    }
  })

  // the shared location's browser sign-in: the local page as the gate secret's guard has it
  it('the sign-in answers only the window’s main frame on the local viewer’s origin while it shows the owned viewer', async () => {
    const e = events()
    const begin = main.handlers.get('agent-inbox:shared-sign-in-begin')!
    const open = main.handlers.get('agent-inbox:shared-sign-in-open')!
    const cancel = main.handlers.get('agent-inbox:shared-sign-in-cancel')!
    const local = e.local
    main.calls.length = 0
    try {
      for (const [name, event] of Object.entries(e)) {
        if (name !== 'local') expect(await begin(event), name).toBe(false)
      }
      expect(await begin(local, 'more')).toBe(false)
      main.evaluate('fileLinkWebContentsId = null')
      try {
        expect(await begin(local)).toBe(false)
      } finally {
        main.evaluate('fileLinkWebContentsId = 7')
      }
      expect(await begin(local)).toBe(true)
      // only the sender that began it may open it, and only with one string
      for (const [name, event] of Object.entries(e)) {
        if (name !== 'local') expect(await open(event, address('s'.repeat(43))), name).toEqual({ problem: 'no_wait' })
      }
      for (const args of [[], [7], [`${AUTH}?state=x`, 'more']]) expect(await open(local, ...args), JSON.stringify(args)).toEqual({ problem: 'bad_url' })
      // another sender's cancel leaves it; a bad address (a loopback redirect) ends it and opens nothing
      expect(await cancel(e.hub)).toBeNull()
      expect(await open(local, address('s'.repeat(43)).replace(encodeURIComponent(REDIRECT), encodeURIComponent('http://127.0.0.1:51234')))).toEqual({ problem: 'bad_url' })
      expect(await open(local, address('s'.repeat(43)))).toEqual({ problem: 'no_wait' })
      expect(main.calls, 'nothing was opened').toEqual([])
      // cancel by its sender ends the next one
      expect(await begin(local)).toBe(true)
      expect(await cancel(local)).toBeNull()
      expect(await open(local, address('s'.repeat(43)))).toEqual({ problem: 'no_wait' })
    } finally {
      main.evaluate('signIn.closeAll()')
    }
  })

  // macOS hands main the redirect link (open-url), registered at main's top level, before the app is ready
  it('open-url: the link goes to the sign-in, whose waiting one only the right state ends; any other link changes nothing', async () => {
    const handlers = main.appEvents.get('open-url') ?? []
    expect(handlers).toHaveLength(1)
    const deliver = (url: unknown) => {
      const event = { preventDefault: vi.fn() }
      handlers[0]!(event, url)
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
    }
    const source = read('electron/main.cjs')
    expect(source.indexOf("app.on('open-url', (event, url) => {")).toBeGreaterThan(-1)
    expect(source.indexOf("app.on('open-url', (event, url) => {")).toBeLessThan(source.indexOf('app.whenReady()'))
    const slot = globalThis as Record<string, unknown>
    // a link with no wait: nothing changes
    deliver(`${REDIRECT}?code=c&state=${'s'.repeat(43)}`)
    expect(await main.handlers.get('agent-inbox:shared-sign-in-begin')!(events().local)).toBe(true)
    try {
      const STATE = 't'.repeat(43)
      main.calls.length = 0
      main.evaluate(`signIn.open(globalThis.__mainIpcHarness.win.webContents, ${JSON.stringify(address(STATE))}).then((a) => { globalThis.__signedIn = a })`)
      await vi.waitFor(() => expect(main.calls.some((call) => call.startsWith('shell.'))).toBe(true))
      // stray links during the wait: nothing changes
      for (const stray of [`${REDIRECT}?code=c&state=${'s'.repeat(43)}`, `https://example.com/?code=c&state=${STATE}`, 'not a link', 7]) deliver(stray)
      await new Promise((resolve) => setImmediate(resolve))
      expect(slot.__signedIn).toBeUndefined()
      deliver(`${REDIRECT}?code=the-code&state=${STATE}`)
      await vi.waitFor(() => expect(slot.__signedIn).toEqual({ code: 'the-code', state: STATE }))
    } finally {
      delete slot.__signedIn
      main.evaluate('signIn.closeAll()')
    }
  })

  it('the hub view’s sign-in channels answer only its top frame on the hub’s own page, and begin needs a press', async () => {
    const e = events()
    const begin = main.handlers.get('agent-inbox:desk-sign-in-begin')!
    const open = main.handlers.get('agent-inbox:desk-sign-in-open')!
    const cancel = main.handlers.get('agent-inbox:desk-sign-in-cancel')!
    main.calls.length = 0
    // the harness has no press: the hub's own page is refused at the gesture check
    for (const event of Object.values(e)) expect(await begin(event)).toBe(false)
    for (const event of Object.values(e)) expect(await open(event, address('s'.repeat(43)))).toEqual({ problem: 'no_wait' })
    for (const event of Object.values(e)) expect(await cancel(event)).toBeNull()
    expect(main.calls).toEqual([])
  })

  // agent setup in the app, step 2a
  it('the mesh bridge answers only the window holding its grant: dropped, it answers that window as a stranger and calls nothing', async () => {
    const e = events()
    const available = main.handlers.get('agent-inbox:mesh-available')!
    const run = main.handlers.get('agent-inbox:mesh-run')!
    const choose = main.handlers.get('agent-inbox:mesh-choose-file')!
    // the harness's home has no shim, so the granted page hears why, and nothing runs
    expect(await available(e.local)).toEqual({ available: false, reason: 'not-installed' })
    expect(await run(e.local, 'servers', {})).toEqual({ ok: false, reason: 'not-installed' })
    expect(await run(e.local, 'shell', { command: 'id' })).toEqual({ ok: false, reason: 'invalid' })
    main.calls.length = 0
    main.evaluate('meshWebContentsId = null')
    try {
      expect(await available(e.local)).toEqual(await available(e.stranger))
      expect(await run(e.local, 'servers', {})).toEqual({ ok: false, reason: 'unavailable' })
      expect(await choose(e.local, 'key')).toEqual({ ok: false, reason: 'unavailable' })
    } finally {
      main.evaluate('meshWebContentsId = 7')
    }
    expect(main.calls).toEqual([])
    // the granted page's picker is main's own, on the window; cancelled here
    expect(await choose(e.local, 'key')).toEqual({ ok: false, reason: 'cancelled' })
    expect(main.calls).toEqual(['dialog.showOpenDialog'])
  })

  it('Check for Updates… and an update notification bring This Mac forward first (openUpdatesWindow)', () => {
    const calls: string[] = []
    const shownBefore = shown.length
    const target = { isDestroyed: () => false, isMinimized: () => false, show: () => calls.push('show'), focus: () => calls.push('focus'), webContents: { isDestroyed: () => false, send: (...sent: unknown[]) => calls.push(sent.join(' ')) } }
    ;(globalThis as Record<string, unknown>).__updatesTarget = target
    try {
      main.evaluate('openUpdatesWindow(globalThis.__updatesTarget)')
      // with the hub on top the page hears so, and shows the hub again when Settings close
      onTop.value = ID
      main.evaluate('openUpdatesWindow(globalThis.__updatesTarget)')
    } finally {
      onTop.value = null
      delete (globalThis as Record<string, unknown>).__updatesTarget
    }
    expect(shown.slice(shownBefore)).toEqual([null, null])
    expect(calls).toEqual(['show', 'focus', 'agent-inbox:open-updates false', 'show', 'focus', 'agent-inbox:open-updates true'])
    shown.length = shownBefore
  })

  it('Settings… brings This Mac forward, then tells its page whether the hub was on top (showSettings)', () => {
    const sent: unknown[][] = []
    const shownBefore = shown.length
    const target = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => { sent.push([...args, `after ${shown.length - shownBefore} show`]) } } }
    const closed = { isDestroyed: () => true, webContents: { send: (...args: unknown[]) => { sent.push(args) } } }
    ;(globalThis as Record<string, unknown>).__settingsTarget = target
    ;(globalThis as Record<string, unknown>).__settingsClosed = closed
    try {
      onTop.value = ID
      main.evaluate('showSettings(globalThis.__settingsTarget)')
      onTop.value = null
      main.evaluate('showSettings(globalThis.__settingsTarget)')
      main.evaluate('showSettings(globalThis.__settingsClosed)')
    } finally {
      onTop.value = null
      delete (globalThis as Record<string, unknown>).__settingsTarget
      delete (globalThis as Record<string, unknown>).__settingsClosed
    }
    expect(shown.slice(shownBefore)).toEqual([null, null, null])
    expect(sent).toEqual([
      ['agent-inbox:toggle-settings', true, 'after 1 show'],
      ['agent-inbox:toggle-settings', false, 'after 2 show'],
    ])
    shown.length = shownBefore
  })

  it('Help items bring This Mac forward, then tell its page which one (showHelp)', () => {
    const sent: unknown[][] = []
    const shownBefore = shown.length
    const target = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => { sent.push([...args, `after ${shown.length - shownBefore} show`]) } } }
    const closed = { isDestroyed: () => true, webContents: { send: (...args: unknown[]) => { sent.push(args) } } }
    ;(globalThis as Record<string, unknown>).__helpTarget = target
    ;(globalThis as Record<string, unknown>).__helpClosed = closed
    try {
      onTop.value = ID
      main.evaluate("showHelp(globalThis.__helpTarget, 'guide')")
      onTop.value = null
      main.evaluate("showHelp(globalThis.__helpTarget, 'keyboard')")
      main.evaluate("showHelp(globalThis.__helpClosed, 'guide')")
    } finally {
      onTop.value = null
      delete (globalThis as Record<string, unknown>).__helpTarget
      delete (globalThis as Record<string, unknown>).__helpClosed
    }
    expect(shown.slice(shownBefore)).toEqual([null, null, null])
    expect(sent).toEqual([
      ['agent-inbox:open-help', 'guide', 'after 1 show'],
      ['agent-inbox:open-help', 'keyboard', 'after 2 show'],
    ])
    shown.length = shownBefore
  })

  it('agentInboxDesk answers the hub view’s top frame only, and retry only from the offline file', async () => {
    const e = events()
    const connection = main.handlers.get('agent-inbox:desk-connection')!
    expect(await connection(e.hub)).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' })
    expect(await connection(e.hubOffline)).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' })
    for (const refused of [e.local, e.stranger, e.hubAsLocal, e.hubSubFrame, e.localSubFrame]) expect(await connection(refused)).toEqual({ available: false })
    const retry = main.handlers.get('agent-inbox:desk-retry')!
    for (const refused of [e.local, e.stranger, e.hub, e.hubAsLocal, e.hubSubFrame]) expect(await retry(refused)).toEqual({ ok: false })
    expect(retried).toEqual([])
    expect(await retry(e.hubOffline)).toEqual({ ok: true })
    expect(retried).toEqual([1])
  })

  // All view: a saved Open desk command tells the owned page, and only it, to ask again whether Open desk is offered
  it('a saved desk command sends connect-changed to the owned page once, and to a reused viewer or a closed window never', async () => {
    const e = events()
    const save = main.handlers.get('agent-inbox:connect-desk-command')!
    const connect = ((globalThis as Record<string, unknown>).__mainIpcHarness as { connect: Record<string, unknown> }).connect
    const answer: { value: unknown } = { value: { ok: true } }
    const sent: unknown[][] = []
    const send = local.send
    connect.setDeskCommand = async () => answer.value
    local.send = (...args: unknown[]) => { sent.push(args) }
    try {
      expect(await save(e.local, { id: ID, command: 'ssh -t studio {attach}' })).toEqual({ ok: true })
      expect(sent).toEqual([['agent-inbox:connect-changed']])
      sent.length = 0
      answer.value = { ok: false, reason: 'refused' }
      expect(await save(e.local, { id: ID, command: 'ssh -t studio {attach}' })).toEqual({ ok: false, reason: 'refused' })
      expect(sent).toEqual([])
      answer.value = { ok: true }
      // the window's page without the file-link grant is refused at the channel and never told
      main.evaluate('fileLinkWebContentsId = null')
      try {
        expect(await save(e.local, { id: ID, command: 'ssh -t studio {attach}' })).toEqual({ available: false })
      } finally {
        main.evaluate('fileLinkWebContentsId = 7')
      }
      expect(sent).toEqual([])
      // the grant goes (a reused viewer loads) while the save runs: the save stands, the page is not told
      connect.setDeskCommand = async () => { main.evaluate('fileLinkWebContentsId = null'); return { ok: true } }
      try {
        expect(await save(e.local, { id: ID, command: 'ssh -t studio {attach}' })).toEqual({ ok: true })
      } finally {
        main.evaluate('fileLinkWebContentsId = 7')
        connect.setDeskCommand = async () => answer.value
      }
      expect(sent).toEqual([])
      // the window closes while the save runs: it gets nothing, and the save stands
      connect.setDeskCommand = async () => {
        main.evaluate('linkWindow = { isDestroyed: () => true, webContents: globalThis.__mainIpcHarness.win.webContents }')
        return { ok: true }
      }
      try {
        expect(await save(e.local, { id: ID, command: 'ssh -t studio {attach}' })).toEqual({ ok: true })
      } finally {
        main.evaluate('linkWindow = globalThis.__mainIpcHarness.win')
      }
      expect(sent).toEqual([])
    } finally {
      local.send = send
      delete connect.setDeskCommand
    }
  })

  // #787: the page's own All is the person's choice, as its This Mac is; nothing offers it yet
  it('connect-show \'all\' calls showAll(true)', async () => {
    const e = events()
    const show = main.handlers.get('agent-inbox:connect-show')!
    const shownBefore = shown.length
    expect(await show(e.local, 'all')).toEqual({ ok: true })
    expect(shown.slice(shownBefore)).toEqual([['all', true]])
    for (const refused of [e.stranger, e.hub, e.hubAsLocal, e.localSubFrame]) {
      expect(await show(refused, 'all')).toEqual({ available: false })
    }
    expect(shown.slice(shownBefore)).toEqual([['all', true]])
    expect(await main.handlers.get('agent-inbox:connect-view')!(e.local)).toMatchObject({ showing: null, mode: 'this' })
    shown.length = shownBefore
  })

  // Settings slice 2, decision 1
  it('This Mac’s Settings from the hub’s page: its top frame only, with the hub on top and a press, then exactly what Settings… does', async () => {
    const e = events()
    const open = main.handlers.get('agent-inbox:desk-open-settings')!
    const hub = ((globalThis as Record<string, unknown>).__mainIpcHarness as { hub: { takeGesture: () => unknown } }).hub
    const sent: unknown[][] = []
    const shownBefore = shown.length
    ;(globalThis as Record<string, unknown>).__settingsTarget = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => { sent.push(args) } } }
    main.calls.length = 0
    try {
      // the harness has no press
      onTop.value = ID
      expect(await open(e.hub)).toEqual({ ok: false, reason: 'no_gesture' })
      hub.takeGesture = () => ID
      // before startRemoteConnect has a window there is nothing to bring forward
      expect(await open(e.hub)).toEqual({ ok: false, reason: 'unavailable' })
      main.evaluate('remoteWindow = globalThis.__settingsTarget')
      for (const refused of [e.local, e.stranger, e.hubAsLocal, e.hubOffline, e.hubSubFrame, e.localSubFrame]) {
        expect(await open(refused)).toEqual({ ok: false, reason: 'unavailable' })
      }
      expect(await open(e.hub, 'extra')).toEqual({ ok: false, reason: 'bad_request' })
      expect(sent).toEqual([])
      expect(await open(e.hub)).toEqual({ ok: true })
    } finally {
      hub.takeGesture = () => null
      onTop.value = null
      main.evaluate('remoteWindow = null')
      delete (globalThis as Record<string, unknown>).__settingsTarget
    }
    // showSettings: This Mac's page comes forward, and hears that the hub was on top
    expect(shown.slice(shownBefore)).toEqual([null])
    expect(sent).toEqual([['agent-inbox:toggle-settings', true]])
    expect(main.calls).toEqual([])
    shown.length = shownBefore
  })

  // Settings slice 2, decision 3
  it('this Mac’s view preferences: set by the owned local page, read by the hub’s own page, seeded synchronously, one way', async () => {
    const e = events()
    const set = main.handlers.get('agent-inbox:connect-view-preferences')!
    const read = main.handlers.get('agent-inbox:desk-preferences')!
    const seed = main.syncHandlers.get('agent-inbox:desk-preferences-seed')!
    const sync = (event: object, ...args: unknown[]) => { const sent: { returnValue?: unknown } = { ...event }; seed(sent, ...args); return sent.returnValue }
    const prefs = { theme: 'system', motion: 'full', sort: 'priority', later: true, groupPlans: false, copy: true }
    expect(await set(e.local, prefs)).toEqual({ ok: true })
    expect(await read(e.hub)).toEqual(prefs)
    expect(sync(e.hub)).toEqual(prefs)
    for (const refused of [e.local, e.stranger, e.hubAsLocal, e.hubOffline, e.hubSubFrame, e.localSubFrame]) {
      expect(await read(refused)).toBeNull()
      expect(sync(refused)).toBeNull()
    }
    // the hub view cannot set them
    expect(await set(e.hub, { ...prefs, theme: 'dark' })).toEqual({ available: false })
    expect(await set(e.local, { ...prefs, theme: 'sepia' })).toEqual({ available: false })
    expect(await read(e.hub)).toEqual(prefs)
  })

  // #617 PR 4b
  it('Open desk answers the hub view’s top frame on the hub’s own page only: never the offline file, a sub-frame or the local page', async () => {
    const e = events()
    const available = main.handlers.get('agent-inbox:desk-available')!
    const open = main.handlers.get('agent-inbox:desk-open')!
    main.calls.length = 0
    expect(await available(e.hub)).toEqual({ open: true })
    expect(await available(e.hub, 'extra')).toEqual({ open: false })
    expect(await open(e.hub, { session: 'session-1' })).toEqual({ ok: false, reason: 'no_gesture' })
    for (const refused of [e.local, e.stranger, e.hubAsLocal, e.hubOffline, e.hubSubFrame, e.localSubFrame]) {
      expect(await available(refused)).toEqual({ open: false })
      expect(await open(refused, { session: 'session-1' })).toEqual({ ok: false, reason: 'unavailable' })
    }
    expect(main.calls).toEqual([])
  })

  // #634
  it('a card\u2019s files answer the hub view\u2019s top frame on the hub\u2019s own page only: never the offline file, a sub-frame or the local page', async () => {
    const e = events()
    const available = main.handlers.get('agent-inbox:desk-files-available')!
    const open = main.handlers.get('agent-inbox:desk-open-file')!
    const request = { kind: 'item', id: 'item-1', path: '/Users/owner/docs/spec.md' }
    main.calls.length = 0
    expect(await available(e.hub)).toEqual({ files: true })
    expect(await available(e.hub, 'extra')).toEqual({ files: false })
    // the harness has no press: an open stops at the gesture check, before any fetch
    expect(await open(e.hub, request)).toEqual({ ok: false, reason: 'no_gesture' })
    for (const refused of [e.local, e.stranger, e.hubAsLocal, e.hubOffline, e.hubSubFrame, e.localSubFrame]) {
      expect(await available(refused)).toEqual({ files: false })
      expect(await open(refused, request)).toEqual({ ok: false, reason: 'unavailable' })
    }
    expect(main.calls).toEqual([])
  })

  it('the Open desk command dialog is native, on the window, Cancel by default, and saves only on Save', async () => {
    main.calls.length = 0
    const answer = await (main.evaluate('confirmDeskCommand(globalThis.__mainIpcHarness.win, "ssh -t studio {attach}")') as Promise<unknown>)
    expect(answer).toBe(false)
    expect(main.calls).toEqual(['dialog.showMessageBox'])
    main.calls.length = 0
    expect(await (main.evaluate('confirmDeskCommand(globalThis.__mainIpcHarness.win, "ssh -t studio {attach}", "Studio Mac")') as Promise<unknown>)).toBe(false)
    expect(main.calls).toEqual(['dialog.showMessageBox'])
    main.calls.length = 0
    expect(await (main.evaluate('confirmDeskCommand(globalThis.__mainIpcHarness.win, "no placeholder")') as Promise<unknown>)).toBe(false)
    expect(main.calls).toEqual([])
  })
})

describe('electron/main.cjs never hands the hub view a grant (source)', () => {
  const main = read('electron/main.cjs')

  it.each([
    ['linkWindow', ['win', 'null']],
    ['themeWindow', ['win', 'null']],
    ['updateWindow', ['win', 'null']],
    ['themeWindowWebContentsId', ['webContentsId', 'null']],
    ['fileLinkWebContentsId', ['files ? setupWindowWebContentsId : null', 'null']],
    ['setupInstallWebContentsId', ['setup ? setupWindowWebContentsId : null', 'null']],
    ['updateInstallWebContentsId', ['update ? setupWindowWebContentsId : null', 'null']],
    ['launchWebContentsId', ['launch ? setupWindowWebContentsId : null', 'null']],
    ['meshWebContentsId', ['files ? setupWindowWebContentsId : null', 'null']],
    ['installBinding', ['createInstallBinding({', 'null']],
  ])('assigns %s only from the window or the binding', (name, allowed) => {
    const assigned = [...main.matchAll(new RegExp(`\\b${name} = (?!=)([^\\n]*)`, 'g'))].map((m) => m[1]!.trim())
    expect(assigned.length).toBeGreaterThan(0)
    for (const value of assigned) expect(allowed, `${name} = ${value}`).toContain(value)
  })

  it('binds the install binding and the grants to the window’s own webContents id', () => {
    expect(main).toContain('const setupWindowWebContentsId = win.webContents.id')
    expect(main.match(/createInstallBinding\(/g)).toHaveLength(1)
    expect(main).toMatch(/win\.webContents\.on\('did-start-navigation'[\s\S]{0,120}installBinding\.navigationStarted\(url\)/)
  })

  it('keeps the hub view’s module and preload free of every grant and privileged name', () => {
    const privileged = [
      'installBinding', 'linkWindow', 'themeWindow', 'updateWindow', 'fileLinkWebContentsId', 'launchWebContentsId', 'setupInstall', 'agentInboxSetup', 'agentInboxLinks',
      'agentInboxLaunch', 'agentInboxChats', 'agentInboxUpdates', 'agentInboxTheme',
      // agent setup in the app, step 2a: the mesh bridge is the owned local page's only
      'agentInboxMesh', 'meshBridge', 'meshWebContentsId', 'mesh-process',
    ]
    // hub-view.cjs registers agentInboxConnect's channels for the local page; the preload must not know them
    for (const [file, names] of [['electron/hub-view.cjs', [...privileged, 'shared-gate', 'agentInboxShared']],
      ['electron/remote-preload.cjs', [...privileged, 'agentInboxConnect', 'connect-', 'mesh-', 'meshctl', 'shared-gate', 'agentInboxShared']]] as const) {
      const text = read(file)
      for (const name of names) {
        expect(text.includes(name), `${file} names ${name}`).toBe(false)
      }
    }
  })
})

describe('no IPC handler is registered any other way (source)', () => {
  it('nothing in electron/ uses webContents.ipc or a frame’s ipc', () => {
    const dir = join(REPO, 'electron')
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.cjs'))) {
      const text = readFileSync(join(dir, name), 'utf8')
      expect(text, name).not.toMatch(/\.ipc\s*\.\s*(handle|handleOnce|on|once|addListener|removeHandler)\b|\bipc\s*:/)
    }
  })
})

// #787: main keeps a third choice, All, beside This Mac and the hub. startRemoteConnect runs for real
// here, with the connection controller, the hub view and the watches as recorders.
describe('electron/main.cjs: the All view, run', () => {
  const HUB8 = 'ab12cd34'
  const realRequire = createRequire(import.meta.url)

  function allMain(stored: unknown, opts: { inProcess?: boolean } = {}) {
    const log: unknown[][] = []
    const captured: { view?: Record<string, (...args: never[]) => unknown>; hubWatch?: { show: (hash: string | null) => void }; lostHub?: { show: (id: string) => void } } = {}
    const state = { mode: 'this' as 'this' | 'hub' | 'all' }
    let connection = { mode: 'hub', id: HUB8, label: 'studio', state: 'online', reason: null, version: '3.11.1' }
    const listeners: Array<(next: unknown) => void> = []
    // a stored-pairing read held open by a test, else the stored pairing at once
    const pairing: { held: Promise<unknown> | null } = { held: null }
    const controller = {
      connection: () => ({ ...connection }),
      onConnection: (callback: (next: unknown) => void) => {
        listeners.push(callback)
        return () => {}
      },
      storedHub: () => pairing.held ?? Promise.resolve(stored),
      setShown: async (...args: unknown[]) => { log.push(['setShown', ...args]); return { ok: true } },
      start: () => {},
      kick: async () => ({ ok: true }),
      tick: () => {},
      hubBase: (id: unknown) => (id === HUB8 ? `${HUB_ORIGIN}/` : null),
      hubFetch: () => async () => new Response('[]'),
    }
    const hubViewReal = realRequire('../electron/hub-view.cjs') as Record<string, unknown>
    const watchReal = realRequire('../electron/attention-watch.cjs') as Record<string, unknown>
    const view = {
      mode: () => state.mode,
      current: () => (state.mode === 'hub' ? HUB8 : null),
      canShow: () => true,
      show: (...args: unknown[]) => { log.push(['show', ...args]); return { ok: true } },
      showAll: (...args: unknown[]) => { log.push(['showAll', ...args]); return { ok: true } },
      land: (...args: unknown[]) => { log.push(['land', ...args]); return { ok: true } },
      restore: (...args: unknown[]) => { log.push(['restore', ...args]) },
      reload: () => {},
      layout: () => {},
    }
    const main = loadMain(undefined, {
      './remote-connect.cjs': { createRemoteConnect: () => controller },
      './hub-view.cjs': {
        ...hubViewReal,
        createHubView: (options: Record<string, (...args: never[]) => unknown>) => { captured.view = options; return view },
        watchOnline: () => {},
      },
      './attention-watch.cjs': {
        ...watchReal,
        createAttentionWatch: (options: { show: (hash: string | null) => void }) => { captured.hubWatch = options; return { poll: () => {}, stop: () => {} } },
        createLostHubNotice: (options: { show: (id: string) => void }) => { captured.lostHub = options; return { update: () => {}, awake: () => {} } },
      },
      './poll-pace.cjs': { createPacedPoll: () => ({ now: () => {}, stop: () => {} }) },
    })
    const win = {
      isDestroyed: () => false,
      setTitle: (title: string) => { log.push(['setTitle', title]) },
      isMinimized: () => false,
      restore: () => {},
      show: () => { log.push(['window.show']) },
      focus: () => {},
      webContents: {
        id: 7,
        isDestroyed: () => false,
        send: () => {},
        executeJavaScript: (code: string) => { log.push(['executeJavaScript', code]); return Promise.resolve() },
      },
    }
    ;(globalThis as Record<string, unknown>).__allWin = win
    if (opts.inProcess) main.evaluate('viewerInProcess = true')
    try {
      main.evaluate('startRemoteConnect(globalThis.__allWin)')
    } finally {
      delete (globalThis as Record<string, unknown>).__allWin
    }
    /** A new connection, told to the listeners in the order they subscribed (the channel's first), as remote-connect does. */
    const connectTo = (next: Partial<typeof connection>) => {
      connection = { ...connection, ...next }
      for (const listener of listeners) listener({ ...connection })
    }
    return { main, log, captured, state, pairing, connectTo }
  }

  const settled = () => new Promise((resolve) => setImmediate(resolve))

  it('onChosen stores all', async () => {
    const run = allMain(null)
    run.captured.view!.onChosen!(HUB8 as never, 'all' as never)
    run.captured.view!.onChosen!(HUB8 as never, false as never)
    await settled()
    expect(run.log.filter(([name]) => name === 'setShown')).toEqual([['setShown', HUB8, 'all'], ['setShown', HUB8, false]])
  })

  it('a studio notification click in All lands in the merged page', () => {
    const run = allMain(null)
    run.state.mode = 'all'
    run.log.length = 0
    run.captured.hubWatch!.show('#item/abc')
    expect(run.log).toEqual([['window.show'], ['executeJavaScript', `location.hash = "#item/${HUB8}_abc"`]])
    // a click with no card, or a hash that is not one card, only brings the window forward
    run.log.length = 0
    run.captured.hubWatch!.show(null)
    run.captured.hubWatch!.show('#plans')
    expect(run.log).toEqual([['window.show'], ['window.show']])
    // the lost-hub notice too: the hub's records are on the page already, greyed
    run.log.length = 0
    run.captured.lostHub!.show(HUB8)
    expect(run.log).toEqual([['window.show']])
  })

  it('in the hub view it shows the hub as before', () => {
    for (const mode of ['hub', 'this'] as const) {
      const run = allMain(null)
      run.state.mode = mode
      run.log.length = 0
      run.captured.hubWatch!.show('#item/abc')
      expect(run.log, mode).toEqual([['show', HUB8], ['window.show'], ['land', HUB8, '#item/abc']])
      run.log.length = 0
      run.captured.lostHub!.show(HUB8)
      expect(run.log, mode).toEqual([['window.show'], ['show', HUB8]])
    }
  })

  // #787 Task 7.2: the View menu's third radio
  type MenuItem = { label?: string; type?: string; checked?: boolean; enabled?: boolean; click?: () => void; submenu?: MenuItem[] }
  const viewItems = (run: ReturnType<typeof allMain>) => {
    const menu = run.main.menus.at(-1) as MenuItem[] | undefined
    return (menu?.find((item) => item.label === 'View')?.submenu ?? []).filter((item) => item.type === 'radio')
  }

  it('offers All in the View menu once the stored pairing is read, and only to the hub’s owner in the app’s own viewer', async () => {
    const owner = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown: false, guest: false }, { inProcess: true })
    await settled()
    expect(viewItems(owner).map(({ label, checked, enabled }) => ({ label, checked, enabled }))).toEqual([
      { label: 'This Mac', checked: true, enabled: undefined },
      { label: 'studio', checked: false, enabled: undefined },
      { label: 'All', checked: false, enabled: true },
    ])
    // a guest, and a viewer outside the app's process: All is there but off
    const guest = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown: false, guest: true }, { inProcess: true })
    const spawned = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown: false, guest: false })
    await settled()
    expect(viewItems(guest).at(-1)).toMatchObject({ label: 'All', enabled: false })
    expect(viewItems(spawned).at(-1)).toMatchObject({ label: 'All', enabled: false })
  })

  it('All’s click is the person’s choice, and the window title stays in All', async () => {
    const run = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown: false, guest: false }, { inProcess: true })
    await settled()
    run.log.length = 0
    viewItems(run).at(-1)!.click!()
    expect(run.log).toEqual([['showAll', true]])
    run.state.mode = 'all'
    run.log.length = 0
    run.captured.view!.onChange!()
    expect(run.log).toEqual([['setTitle', 'Agent Inbox']])
    expect(viewItems(run).map((item) => item.checked)).toEqual([false, false, true])
  })

  it('enables All again once a replaced pairing’s read settles, though the menu was rebuilt while it was pending', async () => {
    const run = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown: false, guest: false }, { inProcess: true })
    await settled()
    expect(viewItems(run).at(-1)).toMatchObject({ label: 'All', enabled: true })
    let release = (_value: unknown) => {}
    run.pairing.held = new Promise((resolve) => { release = resolve })
    run.connectTo({ id: 'cd34ab12', label: 'workshop' })
    // the hub view hears the same change and rebuilds the menu before the read is in
    run.captured.view!.onChange!()
    expect(viewItems(run).at(-1)).toMatchObject({ label: 'All', enabled: false })
    run.pairing.held = null
    release({ id: 'cd34ab12', machine: 'workshop', deskCommand: null, shown: false, guest: false })
    await settled()
    expect(viewItems(run).at(-1)).toMatchObject({ label: 'All', enabled: true })
  })

  it('restores All at start, and the hub as before', async () => {
    for (const [shown, expected] of [['all', [['restore', HUB8, 'all']]], [true, [['restore', HUB8, true]]], [false, []], ['both', []]] as const) {
      const run = allMain({ id: HUB8, machine: 'studio', deskCommand: null, shown, guest: false })
      await settled()
      expect(run.log.filter(([name]) => name === 'restore'), String(shown)).toEqual(expected)
    }
  })
})

describe('electron/main.cjs wires the hub view (source)', () => {
  const main = read('electron/main.cjs')

  // #617 PR 4b
  it('wires Open desk: the hub fetch, the stored hub, its own script folder, the terminal runner and the dialog', () => {
    expect(main).toContain("const { createDeskOpen, deskConfirmation } = require('./desk-open.cjs')")
    const desk = main.slice(main.indexOf('const deskOpenFor = () =>'), main.indexOf('registerHubIpc({'))
    expect(desk).toContain('storedHub: () => remoteConnect.storedHub(),')
    // the hub's activity is read through the hub fetch only: its origin, the device header, no redirect
    expect(desk).toContain('hubFetch: () => remoteConnect.hubFetch(),')
    expect(desk).toContain('hubBase: (id) => remoteConnect.hubBase(id),')
    expect(desk).not.toMatch(/\bfetch\(/)
    expect(desk).toContain("scriptDir: path.join(path.dirname(launchHubPath()), 'desk-open'),")
    expect(desk).toContain('terminal: { read: () => linkPrefs().readTerminal(), run: runTerminalCommand },')
    expect(desk).toContain('userShell: () => os.userInfo().shell,')
    expect(desk).toContain("readShells: () => readFileSync('/etc/shells', 'utf8'),")
    const register = main.slice(main.indexOf('registerHubIpc({'), main.indexOf('})', main.indexOf('registerHubIpc({')))
    expect(register).toContain('deskOpen: deskOpenFor,')
    // #637: the hub's update goes through the connection controller's hub fetch, never its own fetch
    expect(register).toContain('hubUpdate: hubUpdateFor,')
    expect(main).toContain('const hubUpdateFor = () => (remoteConnect === null ? null : (hubUpdate ??= createHubUpdate({ connect: () => remoteConnect })))')
    expect(read('electron/hub-update.cjs')).not.toMatch(/\bfetch\(|globalThis\.fetch|safeStorage|deviceHeaderFor/)
    // Settings slice 2: the hub's Google Drive goes through the same hub fetch, and the module never sees the gate secret or the device secret
    expect(register).toContain('hubShared: hubSharedFor,')
    expect(main).toContain('const hubSharedFor = () => (remoteConnect === null ? null : (hubShared ??= createHubShared({ connect: () => remoteConnect, log: (line) => console.log(`[agent-inbox] ${line}`) })))')
    expect(read('electron/hub-shared.cjs')).not.toMatch(/\bfetch\(|globalThis\.fetch|safeStorage|deviceHeaderFor|SHARED_GATE|x-agent-inbox-shared/i)
    const confirm = main.slice(main.indexOf('async function confirmDeskCommand(win, command, label) {'), main.indexOf('\n}\n', main.indexOf('async function confirmDeskCommand(win, command, label) {')))
    expect(confirm).toContain('const text = deskConfirmation(command, label)')
    expect(confirm).toContain('if (text === null) return false')
    expect(confirm).toContain("const options = { type: 'warning', message: text.message, detail: text.detail, buttons: text.buttons, defaultId: 1, cancelId: 1, noLink: true }")
    expect(confirm).toContain('await dialog.showMessageBox(win, options)')
    expect(confirm).toContain('return response === 0')
    // the controller is the only caller of the dialog, and only through its option
    expect(main.match(/confirmDeskCommand\(/g)).toHaveLength(2)
  })
  // #634
  it('wires a card\u2019s files: the connection\u2019s hub fetch, its own folder beside the local database, and link-open\u2019s opener', () => {
    expect(main).toContain("const { createHubFiles, scheduleCopySweep } = require('./hub-files.cjs')")
    const files = main.slice(main.indexOf('const hubFilesFor = () =>'), main.indexOf('registerHubIpc({'))
    expect(files).toContain('connect: () => remoteConnect,')
    expect(files).toContain("const dir = path.join(path.dirname(launchHubPath()), 'hub-files')")
    // the copy opens only through link-open.cjs's opener, held to that same folder
    expect(files).toContain('openCopy: (file) => openHubCopy(file, { dir, shell }),')
    expect(files).not.toMatch(/shell\.openPath/)
    expect(files).not.toMatch(/\bfetch\(|safeStorage|deviceHeaderFor/)
    const register = main.slice(main.indexOf('registerHubIpc({'), main.indexOf('})', main.indexOf('registerHubIpc({')))
    expect(register).toContain('hubFiles: hubFilesFor,')
    expect(read('electron/hub-files.cjs')).not.toMatch(/\bfetch\(|globalThis\.fetch|safeStorage|deviceHeaderFor|child_process|require\('electron'\)/)
  })
  // #645: old copies are swept soon after start and hourly, whether or not a hub is connected
  it('sweeps old copies of a hub\u2019s files after start and hourly, without a hub, a connection or a key', () => {
    expect(main).toContain("const { createHubFiles, scheduleCopySweep } = require('./hub-files.cjs')")
    const ready = main.slice(main.indexOf('app.whenReady().then(async () => {'))
    expect(ready).toContain("scheduleCopySweep({ platform: process.platform, dir: path.join(path.dirname(launchHubPath()), 'hub-files') })")
    // not inside the controller: it runs when no hub is connected too
    expect(main.slice(main.indexOf('function startRemoteConnect(win)'), main.indexOf('\n}\n', main.indexOf('function startRemoteConnect(win)')))).not.toContain('scheduleCopySweep')
    expect(main.indexOf('scheduleCopySweep({')).toBeGreaterThan(main.indexOf('const win = createWindow()'))
  })
  const startRemote = main.slice(main.indexOf('function startRemoteConnect(win)'), main.indexOf('\n}\n', main.indexOf('function startRemoteConnect(win)')))

  it('requires the two modules by destructuring, so the dead-module guard sees them', () => {
    expect(main).toContain("const { createRemoteConnect } = require('./remote-connect.cjs')")
    expect(main).toContain("const { CONNECT_CHANNELS, allLandHash, createHubView, hubMenuItems, openSettings, pressStart, registerHubIpc, watchOnline, windowTitle, zoomMenuItems } = require('./hub-view.cjs')")
  })

  // #635: quitting with the hub's Inbox on top and opening the app again showed This Mac
  it('stores whose Inbox the person chose, and restores the hub’s at start from the file alone', () => {
    const view = main.slice(main.indexOf('hubView = createHubView({'), main.indexOf('const lostHub = createLostHubNotice({'))
    expect(view).toContain('onChosen: (id, shown) => { void remoteConnect?.setShown(id, shown) },')
    const restore = startRemote.indexOf('remoteConnect.storedHub().then((hub) => {')
    expect(restore).toBeGreaterThan(-1)
    expect(startRemote.slice(restore)).toContain("if (hub?.shown === true || hub?.shown === 'all') hubView?.restore(hub.id, hub.shown)")
    // asked before the controller starts, so the wish is there when the first view is built
    expect(restore).toBeLessThan(startRemote.indexOf('remoteConnect.start()'))
    // nothing else restores, and nothing at start asks for more than the file
    expect(main.split('hubView?.restore(').length - 1).toBe(1)
    expect(startRemote.slice(restore, startRemote.indexOf('remoteConnect.start()'))).not.toMatch(/safeStorage|view\(\)/)
  })

  it('makes connect mode on macOS only, after the window exists, and starts it last', () => {
    expect(startRemote).toContain("if (process.platform !== 'darwin') return")
    // #617 PR 4b: the Open desk command is stored only through the native dialog on this window
    expect(startRemote).toContain('remoteConnect = createRemoteConnect({ app, safeStorage, onReload: () => hubView?.reload(), confirmDeskCommand: (command, label) => confirmDeskCommand(win, command, label) })')
    expect(startRemote).toContain("offlineFile: path.join(__dirname, 'remote-offline.html'),")
    expect(startRemote).toContain("preload: path.join(__dirname, 'remote-preload.cjs'),")
    // developer tools on the hub view are closed in a packaged app only
    expect(startRemote).toContain('isPackaged: app.isPackaged,')
    // the profile's Partitions folder, listed so start-up clears every hub partition but the stored hub's
    expect(startRemote).toContain("readPartitions: () => readdirSync(path.join(app.getPath('userData'), 'Partitions')),")
    expect(startRemote.trimEnd().endsWith('remoteConnect.start()')).toBe(true)
    expect(main.indexOf('startRemoteConnect(win)\n')).toBeGreaterThan(main.indexOf('const win = createWindow()'))
  })

  it('kicks the controller on wake, on unlock and when the network comes back', () => {
    // #617 PR 4a: waking or unlocking also restarts the lost-hub notice's 2 minutes
    expect(startRemote).toMatch(/const woke = \(\) => \{\s*lostHub\.awake\(\)\s*kick\(\)\s*\}/)
    // #669: when the kick is done the hub's watch is read at once if the hub is live (no connection change
    // fires when the state was and stays online, so a backed-off watch would wait out its 60 s)
    // shared project (task 3.3): and so is the shared project's wake mirror, by its own pace
    // (final review of PR 3, finding 6: even when the hub's own read throws)
    expect(startRemote).toMatch(/const kick = \(\) => \{\s*Promise\.resolve\(remoteConnect\?\.kick\(\)\)\.then\(\(\) => \{[^]*?try \{\s*readHubNow\(\)\s*\} catch \{[^}]*\}\s*sharedAsksWatch\?\.now\(\)\s*\}, \(\) => \{\}\)\s*\}/)
    expect(main).toMatch(/function readHubNow\(\) \{\s*if \(hubAttention !== null && hubAttentionLive\(\)\) hubAttention\.pace\.now\(\)\s*\}/)
    expect(startRemote).toContain("powerMonitor.on('resume', woke)")
    expect(startRemote).toContain("powerMonitor.on('unlock-screen', woke)")
    // #617 PR 4a: the network coming back also restarts the lost-hub notice's 2 minutes
    expect(startRemote).toContain('watchOnline({ isOnline: () => net.isOnline(), onBack: () => { lostHub.awake(); kick() } })')
  })

  it('wires the hub watch: its own waiting fetch, polled only while live, and a count of 0 while not live', () => {
    // an answer refused while the connection checks the hub again waits for that check
    expect(main).toContain('fetchImpl: waitingHubFetch(remoteConnect.hubFetch(), () => remoteConnect.tick()),')
    const sync = main.slice(main.indexOf('function syncHubAttention(win, connection)'), main.indexOf('\n}\n', main.indexOf('function syncHubAttention(win, connection)')))
    // #669: the fixed 5-second interval became a pace that follows the last pass (electron/poll-pace.cjs,
    // tested in test/poll-pace.test.ts), gated by the same hubLive check; it used to be a setInterval here
    expect(startRemote).not.toContain('hubAttention.watch.poll()')
    expect(main).not.toContain('HUB_POLL_MS')
    expect(main).toContain("const { createPacedPoll } = require('./poll-pace.cjs')")
    expect(main.match(/createPacedPoll\(/g)).toHaveLength(1)
    expect(sync).toContain('entry.pace = createPacedPoll({ run: () => entry.watch.poll(), live: () => hubAttention === entry && hubAttentionLive() })')
    // a dropped hub's pace stops with its watch
    expect(sync).toMatch(/hubAttention\.pace\.stop\(\)\s*hubAttention\.watch\.stop\(\)\s*hubAttention = null/)
    // after every connection change: a hub that is not live counts 0, a live one is read now, and that pass sets the pace
    expect(sync).toMatch(/if \(hubAttention !== null\) \{\s*if \(hubAttentionLive\(\)\) hubAttention\.pace\.now\(\)\s*else hubAttention\.count = 0\s*\}\s*updateDockBadge\(\)\s*$/)
    // This Mac's own watch keeps its fixed 3 seconds
    expect(main).toContain('const LOCAL_POLL_MS = 3000')
    expect(main).toMatch(/setInterval\(\(\) => \{\s*local\.poll\(\)\s*\}, LOCAL_POLL_MS\)/)
  })

  it('stops the controller before quitting, and writes the hub partition’s storage on quit', () => {
    const beforeQuit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('will-quit'"))
    expect(beforeQuit.indexOf('remoteConnect?.stop()')).toBeGreaterThan(-1)
    expect(beforeQuit.indexOf('remoteConnect?.stop()')).toBeLessThan(beforeQuit.indexOf('const running = beginAppQuit()'))
    const willQuit = main.slice(main.indexOf("app.on('will-quit'"))
    expect(willQuit).toContain('hubView?.flush()')
  })

  it('shows This Mac before Settings… and Check for Updates…, and adds the hub pair to the View menu', () => {
    const menu = main.slice(main.indexOf('function installApplicationMenu(win)'), main.indexOf('function initializeUpdateController()'))
    // Settings… goes through showSettings: openSettings (hub-view.cjs, tested there) shows This Mac
    // first, then the page hears whether the hub was on top
    const settingsClick = menu.slice(menu.indexOf("label: 'Settings…'"), menu.indexOf('const hubItems ='))
    expect(settingsClick).toContain('showSettings(win)')
    expect(settingsClick).not.toContain('toggle-settings')
    const showSettings = main.slice(main.indexOf('function showSettings(win)'), main.indexOf('function installApplicationMenu(win)'))
    expect(showSettings).toContain('openSettings(hubView, (fromHub) => {')
    expect(showSettings).toContain("if (!win.isDestroyed()) win.webContents.send('agent-inbox:toggle-settings', fromHub)")
    // the same thing for the shortcut pressed in the hub view, which never reaches the menu
    const view = main.slice(main.indexOf('hubView = createHubView({'), main.indexOf('const lostHub = createLostHubNotice({'))
    expect(view).toContain('onSettingsKey: () => showSettings(win),')
    expect(main.split("'agent-inbox:toggle-settings'").length - 1).toBe(1)
    // Check for Updates… goes through openUpdatesWindow, which shows This Mac first (tested above)
    const updatesClick = menu.slice(menu.indexOf("label: 'Check for Updates…'"), menu.indexOf('const settings = {'))
    expect(updatesClick).toContain('openUpdatesWindow(win)')
    // #617 PR 3c: offered only while the hub may be shown, and only through the one guard (show)
    // #635: the View menu's pair is the person's choice of Inbox, so it is remembered
    expect(menu).toContain('connection: hubView?.canShow() ? remoteConnect?.connection() : null,')
    expect(menu).toContain('showing: hubView?.current() ?? null,')
    expect(menu).toContain('show: (id) => hubView?.show(id, true),')
    // #787: and All, the person's choice too
    expect(menu).toContain('offerAll: true,')
    expect(menu).toContain('showAll: () => hubView?.showAll(true),')
    // the zoom items lay the hub view out again, at the local page's new zoom
    expect(menu).toContain('zoomItems: hubItems.length === 0 ? null : zoomMenuItems({ focused: () => webContents.getFocusedWebContents() ?? win.webContents, after: () => hubView?.layout() })')
    expect(menu).not.toContain("{ role: 'zoomIn' }")
    // developer tools only in a developer build, and Help last on every platform
    expect(menu).toContain('developer: !app.isPackaged,')
    expect(menu).toContain("{ role: 'windowMenu' }, helpMenuTemplate((what) => showHelp(win, what))]")
  })

  // #617 PR 4a: every click of This Mac's attention notifications goes through its watch's one
  // `show`; a hub's goes through the hub watch's, which lands inside the hub's view
  it('every attention notification click brings This Mac forward before it shows the window and sets its location', () => {
    const watch = main.slice(main.indexOf('function startAttentionWatch(win)'), main.indexOf('function refreshUpdatesAfterLoad()'))
    const shows = [...watch.matchAll(/show: \(hash\) => \{\n([\s\S]*?)\n\s{4}\},/g)].map((m) => m[1]!)
    expect(shows).toHaveLength(1)
    expect(shows[0]!.trim().startsWith('hubView?.show(null)'), shows[0]).toBe(true)
    expect(shows[0]!.indexOf('bringWindowForward(win)')).toBeGreaterThan(0)
    expect(shows[0]).toContain('executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)')
    const forward = main.slice(main.indexOf('function bringWindowForward(win)'), main.indexOf('\n}\n', main.indexOf('function bringWindowForward(win)')))
    expect(forward).toMatch(/if \(win\.isMinimized\(\)\) win\.restore\(\)\s*win\.show\(\)\s*win\.focus\(\)/)
    // every notification the watch makes is clicked through `open(hash)`, which calls that `show`
    const watchFile = read('electron/attention-watch.cjs')
    const watchClicks = [...watchFile.matchAll(/\.on\('click', ([^\n]*)\n/g)].map((m) => m[1]!)
    // the reminder, the new asks and the answer that was not applied, in the watch; one more in the lost-hub notice
    expect(watchClicks.filter((line) => line.startsWith('open('))).toHaveLength(3)
    expect(watchClicks.filter((line) => !line.startsWith('open('))).toEqual(['() => {'])
    // the hub's: its view first, then the window, then the landing inside that view only; #787: in the
    // All view, the window and then the merged page's prefixed item link (run in 'the All view, run')
    const hub = main.slice(main.indexOf('function syncHubAttention(win, connection)'), main.indexOf('\n}\n', main.indexOf('function syncHubAttention(win, connection)')))
    expect(hub).toMatch(/show: \(hash\) => \{\s*\/\/[^\n]*\n\s*if \(hubView\?\.mode\(\) === 'all'\) \{\s*bringWindowForward\(win\)\s*const landing = hash \? allLandHash\(id, hash\) : null\s*if \(landing !== null\) win\.webContents\.executeJavaScript\(`location\.hash = \$\{JSON\.stringify\(landing\)\}`\)[^]*?return\s*\}\s*hubView\?\.show\(id\)\s*bringWindowForward\(win\)\s*if \(hash\) hubView\?\.land\(id, hash\)\s*\}/)
    // the update notifications open Settings → Updates through openUpdatesWindow (#637: and the hub's
    // notice that a paired Mac started an update)
    expect(main.match(/note\.on\('click', \(\) => \{\n\s*if \(updateWindow\) openUpdatesWindow\(updateWindow\)/g)).toHaveLength(3)
  })

  it('names the hub in the title while its view is on top, and tells only the owned local page of a change', () => {
    const changed = main.slice(main.indexOf('function hubChanged(win)'), main.indexOf('\n}\n', main.indexOf('function hubChanged(win)')))
    expect(changed).toContain('win.setTitle(windowTitle(remoteConnect?.connection(), hubView?.current() ?? null))')
    expect(changed).toContain('fileLinkWebContentsId === win.webContents.id')
    expect(changed).toContain('win.webContents.send(CONNECT_CHANNELS.changed)')
  })

  // #617 PR 3c fix round: the hub is on top only while this window's page can draw the strip
  it('lets the hub be shown only while the window shows the viewer the app owns, and goes back to This Mac when that ends', () => {
    expect(startRemote).toContain('mayShow: () => fileLinkWebContentsId !== null && fileLinkWebContentsId === win.webContents.id,')
    expect(startRemote).toContain('backgroundColor: themeBackgroundColor,')
    const binding = main.slice(main.indexOf('installBinding = createInstallBinding({'), main.indexOf("win.webContents.on('did-start-navigation'"))
    const apply = binding.slice(binding.indexOf('apply({ setup, update, files, launch }) {'))
    expect(apply.indexOf('hubView?.ownerChanged()')).toBeGreaterThan(apply.indexOf('fileLinkWebContentsId = files ? setupWindowWebContentsId : null'))
    // nothing else in main shows a hub: every path is hubView.show(id), behind mayShow
    // (#617 PR 4a: the hub watch's notification click and the lost-hub notice's click are two more, by id)
    expect([...main.matchAll(/hubView\?\.show\(([^)]*)\)/g)].map((m) => m[1]).filter((arg) => arg !== 'null')).toEqual(['id', 'id', 'id, true'])
  })
})

// remote access through a relay (docs/relay.md)
describe('electron/main.cjs wires the relay client (source)', () => {
  const main = read('electron/main.cjs')

  it('requires the client and the store operations by destructuring, the operations lazily from dist/', () => {
    expect(main).toContain("const { createPressGate, createRelayClient, createRelayKeys, createRelaySettings, registerRelayIpc, CHANNELS: RELAY_CHANNELS } = require('./relay-client.cjs')")
    const open = main.slice(main.indexOf('function openRelayOps() {'), main.indexOf('\n}\n', main.indexOf('function openRelayOps() {')))
    expect(open).toContain("const { createRelayOps } = require('../dist/relay-ops.js')")
    expect(open).toContain('return createRelayOps(launchHubPath())')
    expect(main.match(/createRelayClient\(/g)).toHaveLength(1)
  })

  it('answers only this Mac’s own page, and takes a press only from the window it came from, while that window is focused', () => {
    expect(main).toContain('isOwned: (event) => linkSender(event) && linkFilesPermitted(event),\n  takePress: (event) => relayPressFrom(event),')
    const take = main.slice(main.indexOf('function relayPressFrom(event) {'), main.indexOf('\n}\n', main.indexOf('function relayPressFrom(event) {')))
    expect(take).toContain('event?.sender !== win.webContents) return false')
    expect(take).toContain('win.webContents.isFocused()')
    expect(take).toContain('relayPress.take(')
    const create = main.slice(main.indexOf('function createWindow() {'), main.indexOf('\n}\n', main.indexOf('function createWindow() {')))
    expect(create).toContain("win.webContents.on('input-event', (_event, input) => {\n    relayPress.record(input)\n")
  })

  it('keeps the key in safeStorage under userData, starts only for the owned viewer, and stops before quitting', () => {
    const start = main.slice(main.indexOf('function startRelay() {'), main.indexOf('\n}\n', main.indexOf('function startRelay() {')))
    expect(start).toContain('if (!viewerOwned || relayClient !== null) return')
    expect(start).toContain("keys: createRelayKeys({ safeStorage, filePath: path.join(app.getPath('userData'), 'relay-key') }),")
    expect(start).toContain('socket: (url, init) => new WebSocket(url, init),')
    // a loopback relay (one under test) only in an unpackaged build
    expect(start).toContain("settings: createRelaySettings({ filePath: path.join(app.getPath('userData'), 'relay-settings.json'), allowLoopback: !app.isPackaged }),")
    expect(start).toContain('allowLoopback: !app.isPackaged,')
    expect(main).toContain('  startRelay()\n')
    const beforeQuit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('will-quit'"))
    expect(beforeQuit).toContain('relayClient?.stop()')
    // a change reaches this Mac's own page only, with nothing in it
    const changed = main.slice(main.indexOf('function relayChanged() {'), main.indexOf('\n}\n', main.indexOf('function relayChanged() {')))
    expect(changed).toContain('fileLinkWebContentsId === linkWindow.webContents.id')
    expect(changed).toContain('linkWindow.webContents.send(RELAY_CHANNELS.changed)')
  })
})

// agent setup in the app, step 2a
describe('electron/main.cjs wires the mesh bridge (source)', () => {
  const main = read('electron/main.cjs')
  const section = main.slice(main.indexOf('const meshGate = createInstallGate()'), main.indexOf('// ── sharing this Inbox with your other Macs'))

  it('runs with its own gate, and refuses while Setup runs, an update installs or the app quits', () => {
    expect(main).toContain("const { createMeshBridge, registerMeshIpc } = require('./mesh-process.cjs')")
    expect(main.match(/createMeshBridge\(/g)).toHaveLength(1)
    expect(section).toContain('gate: meshGate,')
    expect(section).toContain('spawnImpl: spawn,')
    expect(section).toContain("home: () => app.getPath('home'),")
    expect(section).toContain('isQuitting: () => installGate.quitting(),')
    expect(section).toContain('isSetupRunning: () => installGate.running(),')
    expect(section).toContain('isUpdateInstalling: () => updateController?.isInstalling() === true,')
    // the picker is main's own, on the window, for one file; the page never names a path
    expect(section).toContain("properties: ['openFile', 'showHiddenFiles'],")
    expect(section).toContain('return result.canceled ? null : result.filePaths[0] ?? null')
    expect(section).not.toMatch(/console\.|log:/)
  })

  it('answers only the owned viewer’s top frame holding the grant, which goes with the file grant and is dropped when a quit begins', () => {
    expect(section).toContain('isGranted: (event) => linkSender(event) && meshWebContentsId !== null && event.sender.id === meshWebContentsId,')
    expect(section).toContain('settled: () => installBinding?.settled() ?? Promise.resolve(),')
    const binding = main.slice(main.indexOf('installBinding = createInstallBinding({'), main.indexOf("win.webContents.on('did-start-navigation'"))
    expect(binding).toContain('meshWebContentsId = files ? setupWindowWebContentsId : null')
    // its chosen files go with the grant: a navigation, a reload, a crash or closing forgets them
    expect(binding).toContain('if (!files) meshBridge.revoke()')
    const begin = main.slice(main.indexOf('function beginAppQuit()'), main.indexOf('\n}\n', main.indexOf('function beginAppQuit()')))
    expect(begin).toContain('meshWebContentsId = null')
    expect(begin).toContain('const meshStopping = meshBridge.beginQuit()')
    // the quit waits for the mesh run as it does for Setup
    expect(begin).toContain('return setupStopping && meshStopping ? Promise.all([setupStopping, meshStopping]).then(() => undefined) : setupStopping ?? meshStopping')
  })
})

// #637: the hub's update, as a paired Mac sees it
describe('electron/main.cjs reports the update controller to the remote update link (source)', () => {
  const main = read('electron/main.cjs')

  it('tells the link of every state the controller emits, before anything else, whether or not a window is open', () => {
    const send = main.slice(main.indexOf('function sendUpdateState(state) {'), main.indexOf('\n}\n', main.indexOf('function sendUpdateState(state) {')))
    expect(send.indexOf('remoteUpdate?.changed()')).toBeGreaterThan(-1)
    expect(send.indexOf('remoteUpdate?.changed()')).toBeLessThan(send.indexOf('return'))
    expect(main).toContain('    emit: sendUpdateState,\n')
    expect(main).toContain("const { createRemoteUpdateLink } = require('./remote-update.cjs')")
    // made in one place only: with the sharing controller, for the owned viewer on macOS
    expect(main.match(/createRemoteUpdateLink\(/g)).toHaveLength(1)
    const start = main.slice(main.indexOf('function startRemoteEntry() {'), main.indexOf('\n}\n', main.indexOf('function startRemoteEntry() {')))
    expect(start).toContain("if (process.platform !== 'darwin' || !viewerOwned || remoteEntry !== null) return")
    expect(start).toContain('remoteUpdate = createRemoteUpdateLink({')
  })
})

// The shared location's vault (spec §7.1): main hands the in-process viewer a safeStorage vault under a
// global symbol for the length of the viewer's import, as it does the owner token.
describe('electron/main.cjs hands the in-process viewer the shared location’s vault and gate secret', () => {
  const key = Symbol.for('agent-inbox.shared-vault')
  const slot = globalThis as Record<string | symbol, unknown>

  it('loading main calls no safeStorage method', () => {
    const fresh = loadMain()
    expect(fresh.calls.filter((call) => call.startsWith('safeStorage.'))).toEqual([])
  })

  it('hands the viewer no client: main and the viewer each read the app’s own (electron/google-client.cjs appClient)', () => {
    const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8')
    expect(main).toContain('createSharedHandOver(safeStorage, { gate: SHARED_GATE, packaged: app.isPackaged })')
    expect(main).not.toMatch(/BUILT_IN|readBuiltInClient|google-client\.json/)
    expect(main.match(/appClient\(/g)).toHaveLength(1)
    expect(main).toContain('client: appClient({ packaged: app.isPackaged, platform: process.platform, env: process.env }),')
  })

  it('the sign-in opens through the app’s web-link opener, takes the test switch only unpackaged, and ends when the app quits', () => {
    const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8')
    const made = main.slice(main.indexOf('const signIn = createSignIn({'), main.indexOf('})\n', main.indexOf('const signIn = createSignIn({')))
    expect(made).toContain('openWebLink: (url) => openWebLink(url, shell, { readRules: linkRules, ...linkOpening }),')
    expect(made).toContain('testOrigin: signInTestOrigin,')
    expect(main).toContain('const signInTestOrigin = testOriginFor({ packaged: app.isPackaged, env: process.env })\n')
    const quit = main.slice(main.indexOf("app.on('before-quit', (event) => {"), main.indexOf("app.on('will-quit'"))
    expect(quit).toContain('signIn.closeAll()')
    expect(main).toContain('signIn: () => signIn,')
  })

  // The test door (electron/sign-in.cjs startTestDoor): how the picture rig hands the stand-in's link to a
  // real unpackaged app. A packaged app never opens it, whatever its environment says.
  it('the test door: opened only by an unpackaged app with the test switch, never by a packaged one, and it hands links to the same sign-in', () => {
    const switches = { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555', AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }
    const made: unknown[] = []
    const fakeServer = () => { made.push(1); return { listen: () => {}, unref: () => {}, address: () => null, requestTimeout: 0, headersTimeout: 0 } }
    for (const packaged of [true, false]) {
      const asked: Array<{ testOrigin: string | null; deliver: (link: string) => unknown }> = []
      const opened: unknown[] = []
      made.length = 0
      const wrapped = {
        ...signInModule,
        startTestDoor: (o: { testOrigin: string | null; deliver: (link: string) => unknown }) => {
          asked.push(o)
          const door = signInModule.startTestDoor({ ...o, createServer: fakeServer as never })
          opened.push(door)
          return door
        },
      }
      loadMain(undefined, { './sign-in.cjs': wrapped }, { packaged, env: switches })
      expect(asked, `packaged: ${packaged}`).toHaveLength(1)
      if (packaged) {
        expect(asked[0]!.testOrigin).toBeNull()
        expect(opened).toEqual([null])
        expect(made).toEqual([])
      } else {
        expect(asked[0]!.testOrigin).toBe('http://127.0.0.1:4555')
        expect(opened[0]).not.toBeNull()
        expect(made).toEqual([1])
        // what it hands on goes to the sign-in's link handler, as open-url's does
        expect(asked[0]!.deliver(`${REDIRECT}?code=c&state=${'s'.repeat(43)}`)).toBe('ignored')
      }
    }
    // the main source gives the door nothing but the one test origin
    const source = read('electron/main.cjs')
    expect(source).toContain('startTestDoor({ testOrigin: signInTestOrigin, deliver: (link) => signIn.link(link), log: (line) => console.log(line) })')
    expect(source.match(/startTestDoor\(/g)).toHaveLength(1)
  })

  it('a spawned viewer gets no vault: its environment is the owner token on top of main’s', () => {
    const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8')
    const spawn = main.slice(main.indexOf('function spawnViewer() {'), main.indexOf('\n}\n', main.indexOf('function spawnViewer() {')))
    expect(spawn).toContain('AGENT_INBOX_OWNER_TOKEN: OWNER_TOKEN')
    expect(spawn).not.toMatch(/vault/i)
  })

  // Fix round 1, item 3: the test switch is for an unpackaged app; a packaged app's fallback viewer never gets it.
  it('a packaged app’s spawned viewer carries no AGENT_INBOX_SHARED_TEST* variable; an unpackaged one keeps them', () => {
    const spawned: Array<Record<string, string | undefined>> = []
    const childProcess = {
      ...createRequire(MAIN)('node:child_process'),
      spawn: (_command: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
        spawned.push(options.env)
        return { on: () => {} }
      },
    }
    const switches = {
      AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555', AGENT_INBOX_SHARED_TEST_GATE: 'g'.repeat(40), AGENT_INBOX_SHARED_TEST_BUILT_IN: '1',
      AGENT_INBOX_SHARED_TESTING: 'x', OTHER_SETTING: 'kept',
    }
    for (const packaged of [true, false]) {
      const fresh = loadMain(undefined, { 'node:child_process': childProcess })
      fresh.evaluate(`app.isPackaged = ${packaged}; Object.assign(process.env, ${JSON.stringify(switches)})`)
      fresh.evaluate('spawnViewer()')
      const env = spawned.at(-1)!
      expect(env.OTHER_SETTING).toBe('kept')
      expect(env.AGENT_INBOX_OWNER_TOKEN).toBe(fresh.evaluate('OWNER_TOKEN'))
      const tests = Object.keys(env).filter((name) => name.startsWith('AGENT_INBOX_SHARED_TEST')).sort()
      expect(tests, `packaged: ${packaged}`).toEqual(packaged ? [] : Object.keys(switches).filter((name) => name !== 'OTHER_SETTING').sort())
    }
  })

  it('sets the hand-over (the vault, the gate secret, packaged) before the viewer’s import and removes it after, also when the import throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    const fresh = loadMain((url) => import(url))
    const dir = scratchDir('main-vault-')
    const look = "const h = globalThis[Symbol.for('agent-inbox.shared-vault')]; globalThis.__vaultSeen = h ? [Object.keys(h).sort(), Object.isFrozen(h), Object.keys(h.vault).sort(), h.gate, h.packaged] : null"
    writeFileSync(join(dir, 'viewer.mjs'), `${look}\n`)
    writeFileSync(join(dir, 'throws.mjs'), `${look}\nthrow new Error('boom')\n`)
    try {
      const gates: string[] = []
      for (const [entry, started] of [['viewer.mjs', true], ['throws.mjs', false]] as const) {
        slot.__vaultSeen = 'not run'
        expect(await (fresh.evaluate(`startInProcess(${JSON.stringify(join(dir, entry))})`) as Promise<boolean>), entry).toBe(started)
        const [keys, frozen, vaultKeys, gate, packaged] = slot.__vaultSeen as [string[], boolean, string[], string, boolean]
        // no client: the viewer reads the app's own public ID itself (src/shared-vault.ts sharedSetup)
        expect([keys, frozen, vaultKeys, packaged], entry).toEqual([['gate', 'packaged', 'vault'], true, ['available', 'open', 'seal'], true])
        expect(gate, entry).toMatch(/^[0-9a-f]{64}$/)
        gates.push(gate)
        expect(key in slot, entry).toBe(false)
      }
      // one gate secret per launch, never the owner token, and never in main's output
      expect(gates[1]).toBe(gates[0])
      expect(gates[0]).not.toBe(fresh.evaluate('OWNER_TOKEN'))
      expect(JSON.stringify([...errors.mock.calls, ...logs.mock.calls])).not.toContain(gates[0])
      // made and handed over, never used by main itself
      expect(fresh.calls.filter((call) => call.startsWith('safeStorage.'))).toEqual([])
    } finally {
      delete slot.__vaultSeen
      delete slot[key]
      vi.restoreAllMocks()
    }
  })
})

// #787 All view: main hands the in-process viewer its channel to the hub beside the vault, for the length of
// the viewer's import only, and never to a spawned viewer.
describe('electron/main.cjs hands the in-process viewer the All view\u2019s channel', () => {
  const key = Symbol.for('agent-inbox.all-channel')
  const vaultKey = Symbol.for('agent-inbox.shared-vault')
  const slot = globalThis as Record<string | symbol, unknown>

  it('hands the all channel to the viewer\u2019s import and removes it after, also when the import throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const fresh = loadMain((url) => import(url))
    const dir = scratchDir('main-all-')
    const look = [
      "const h = globalThis[Symbol.for('agent-inbox.all-channel')]",
      "const v = globalThis[Symbol.for('agent-inbox.shared-vault')]",
      'globalThis.__allSeen = h ? [Object.keys(h).sort(), Object.isFrozen(h), Object.keys(h).map((k) => typeof h[k]), Object.keys(v).sort()] : null',
    ].join('\n')
    writeFileSync(join(dir, 'viewer.mjs'), `${look}\n`)
    writeFileSync(join(dir, 'throws.mjs'), `${look}\nthrow new Error('boom')\n`)
    try {
      expect(fresh.evaluate('viewerInProcess')).toBe(false)
      for (const [entry, started] of [['throws.mjs', false], ['viewer.mjs', true]] as const) {
        slot.__allSeen = 'not run'
        expect(await (fresh.evaluate(`startInProcess(${JSON.stringify(join(dir, entry))})`) as Promise<boolean>), entry).toBe(started)
        expect(slot.__allSeen, entry).toEqual([['act', 'read', 'status'], true, ['function', 'function', 'function'], ['gate', 'packaged', 'vault']])
        expect(key in slot, entry).toBe(false)
        expect(vaultKey in slot, entry).toBe(false)
        // in process only once an import has succeeded
        expect(fresh.evaluate('viewerInProcess'), entry).toBe(started)
      }
      // the holder handed over is main's own
      expect(fresh.evaluate('allChannel.holder.status().reason')).toBe('not_ready')
    } finally {
      delete slot.__allSeen
      delete slot[key]
      delete slot[vaultKey]
      vi.restoreAllMocks()
    }
  })

  it('never hands the channel to a spawned viewer', () => {
    const main = read('electron/main.cjs')
    const spawn = main.slice(main.indexOf('function spawnViewer() {'), main.indexOf('\n}\n', main.indexOf('function spawnViewer() {')))
    expect(spawn).not.toMatch(/all-channel|ALL_CHANNEL|allChannel/)
    const spawned: Array<Record<string, string | undefined>> = []
    const childProcess = {
      ...createRequire(MAIN)('node:child_process'),
      spawn: (_command: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
        spawned.push(options.env)
        return { on: () => {} }
      },
    }
    const fresh = loadMain(undefined, { 'node:child_process': childProcess })
    fresh.evaluate('spawnedViewer = spawnViewer()')
    expect(Object.keys(spawned.at(-1)!).filter((name) => /all/i.test(name) && /channel/i.test(name))).toEqual([])
    expect(key in slot).toBe(false)
    // a spawned viewer is not in process, so the channel says All is not available there
    expect(fresh.evaluate('viewerInProcess')).toBe(false)
  })

  it('answers not_ready until the connection is up, and is attached as the connection is made', () => {
    const fresh = loadMain()
    expect(fresh.evaluate('allChannel.holder.status()')).toEqual({ available: false, reason: 'not_ready', macs: [] })
    const main = read('electron/main.cjs')
    expect(main).toContain('const allChannel = createAllChannel({ inProcess: () => viewerInProcess && spawnedViewer === null })')
    const start = main.slice(main.indexOf('function startRemoteConnect(win) {'), main.indexOf('\n}\n', main.indexOf('function startRemoteConnect(win) {')))
    const made = start.indexOf('remoteConnect = createRemoteConnect(')
    expect(made).toBeGreaterThan(-1)
    expect(start.slice(made).split('\n')[1]).toBe('  allChannel.attach(remoteConnect)')
    expect(main.match(/allChannel\.attach\(/g)).toHaveLength(1)
  })
})

// The page's side of the gate: agentInboxShared in electron/setup-preload.cjs, run for real against a fake
// `electron`. It asks one channel with no argument, and passes on only a 64-character hex secret.
describe('agentInboxShared: the gate secret’s one bridge (electron/setup-preload.cjs)', () => {
  function loadPreload(answer: () => unknown) {
    const exposed: Record<string, unknown> = {}
    const invoke = vi.fn(async (..._args: unknown[]) => answer())
    const electron = {
      contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api } },
      ipcRenderer: { invoke, on: () => {}, removeListener: () => {} },
    }
    const factory = vm.runInThisContext(`(function (require, process) {\n${read('electron/setup-preload.cjs')}\n})`, { filename: 'setup-preload.cjs' }) as
      (require: (id: string) => unknown, process: { argv: string[] }) => void
    factory((id) => (id === 'electron' ? electron : null), { argv: [] })
    return { shared: exposed.agentInboxShared as Record<'gate' | 'signInBegin' | 'signInOpen' | 'signInCancel', (...args: unknown[]) => Promise<unknown>>, invoke }
  }

  it('has gate() and the three sign-in methods, and gate() asks agent-inbox:shared-gate with nothing and passes on only a hex secret', async () => {
    const secret = 'a'.repeat(64)
    const { shared, invoke } = loadPreload(() => secret)
    expect(Object.keys(shared)).toEqual(['gate', 'signInBegin', 'signInOpen', 'signInCancel'])
    expect(await shared.gate('ignored')).toBe(secret)
    expect(invoke.mock.calls).toEqual([['agent-inbox:shared-gate']])
    for (const answer of [null, 'A'.repeat(64), 'a'.repeat(63), { gate: secret }, 7]) expect(await loadPreload(() => answer).shared.gate()).toBeNull()
    expect(await loadPreload(() => { throw new Error('refused') }).shared.gate()).toBeNull()
  })

  it('the app’s own window loads it, and no other view does', () => {
    expect(read('electron/main.cjs').match(/setup-preload\.cjs/g)).toHaveLength(1)
  })

  it('signInBegin() asks with nothing and passes on only true; anything else is false', async () => {
    const yes = loadPreload(() => true)
    expect(await yes.shared.signInBegin!()).toBe(true)
    expect(yes.invoke.mock.calls).toEqual([['agent-inbox:shared-sign-in-begin']])
    expect(await yes.shared.signInBegin!('more')).toBe(false)
    expect(yes.invoke).toHaveBeenCalledTimes(1)
    for (const answer of [null, false, 'true', 1, { port: 51234 }, [true]]) {
      expect(await loadPreload(() => answer).shared.signInBegin!(), JSON.stringify(answer)).toBe(false)
    }
    expect(await loadPreload(() => { throw new Error('gone') }).shared.signInBegin!()).toBe(false)
  })

  it('signInOpen(url) passes on only a string of at most 2,048 characters, and only a fresh answer of the known shapes', async () => {
    const STATE = 'a'.repeat(43)
    const answers: unknown[] = [
      { code: '4/0AbC', state: STATE }, { error: 'access_denied' }, { error: 'other' },
      ...['bad_url', 'no_wait', 'browser', 'timeout', 'cancelled'].map((problem) => ({ problem })),
    ]
    for (const answer of answers) {
      const { shared, invoke } = loadPreload(() => ({ ...answer as object, extra: 'x' }))
      expect(await shared.signInOpen!(`${AUTH}?x=1`)).toEqual(answer)
      expect(invoke.mock.calls).toEqual([['agent-inbox:shared-sign-in-open', `${AUTH}?x=1`]])
    }
    const { shared, invoke } = loadPreload(() => answers[0])
    for (const args of [[], [7], [{ url: AUTH }], [AUTH, 'more'], ['x'.repeat(2049)]]) {
      expect(await shared.signInOpen!(...args), JSON.stringify(args).slice(0, 40)).toEqual({ problem: 'bad_url' })
    }
    expect(invoke).not.toHaveBeenCalled()
    expect(await shared.signInOpen!('x'.repeat(2048))).toEqual(answers[0])
    for (const odd of [null, 'code', { code: 7, state: STATE }, { code: 'a b', state: STATE }, { code: 'c', state: 'short' }, { code: 'c' },
      { error: 'server_error' }, { problem: 'other' }, { problem: 'no_listener' }, { problem: 'interrupted' }, { ok: true }, { code: 'x'.repeat(513), state: STATE }]) {
      expect(await loadPreload(() => odd).shared.signInOpen!(AUTH), JSON.stringify(odd).slice(0, 60)).toEqual({ problem: 'bad_url' })
    }
    expect(await loadPreload(() => { throw new Error('gone') }).shared.signInOpen!(AUTH)).toEqual({ problem: 'bad_url' })
  })

  it('signInCancel() asks with nothing and answers null', async () => {
    const { shared, invoke } = loadPreload(() => ({ ok: true }))
    expect(await shared.signInCancel!()).toBeNull()
    expect(await shared.signInCancel!('more')).toBeNull()
    expect(invoke.mock.calls).toEqual([['agent-inbox:shared-sign-in-cancel']])
    expect(await loadPreload(() => { throw new Error('gone') }).shared.signInCancel!()).toBeNull()
  })
})
