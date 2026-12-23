'use strict'
// The hub view (#617, PR 3b): another Mac's Inbox, shown in this app's window. The connected hub's
// own page is loaded from the hub into a sealed-off WebContentsView laid over the local page, which
// keeps running underneath and is never unloaded.
//
// Design: docs/superpowers/specs/2026-11-17-remote-inbox-design.md §3.3; architecture notes in
// docs/architecture/remote-inbox.md ("The hub view").
//
// The page in that view comes from another machine, so it gets none of this app's privileges: its
// own partition (storage, cache, headers, permission handlers), its own preload
// (remote-preload.cjs, one object, `agentInboxDesk`), a sandbox, a direct connection, no
// downloads, dialogs or client certificates, one permission (clipboard writes), navigation only on
// the hub's origin, and new windows only to the system browser after a key press or click in the
// view in the last 5 seconds (typing into the page counts). The device secret never reaches it: main
// adds the header to each request for its own hub (`sendHeaders`), a page-set one is always
// removed, and a packaged app closes developer tools on the view.
//
// Policy only, with every Electron object injected, so test/hub-view.test.ts runs without Electron.
const { pathToFileURL } = require('node:url')
const { DEVICE_HEADER, hubHref } = require('./remote-connect.cjs')

const HUB_ID = /^[0-9a-f]{8}$/
// how long after restore(id) the hub may still be put on top by itself (#635): a view that takes
// longer to appear than this would jump over whatever the person is doing by then
const RESTORE_WINDOW_MS = 60_000
const DEVICE_HEADER_NAME = DEVICE_HEADER.toLowerCase()
const INPUT_WINDOW_MS = 5_000
const ONLINE_EVERY_MS = 10_000
// a forget waits this long at most for the partition to be cleared
const CLEAR_WAIT_MS = 5_000
// a page that closes its own view gets a fresh one at most this often
const REBUILDS_PER_MINUTE = 3
const MINUTE_MS = 60_000
// #617 PR 3c: the local page draws whose Inbox is on screen in a strip this many CSS pixels tall at
// the top, since the hub's page controls every pixel of its own view. public/hub-strip.js draws it at
// the same height (test/dom/hub-strip.test.ts pins the two); the view starts insetFor(the local
// page's zoom factor) window pixels below the top, so the strip is never covered nor left short.
const HUB_STRIP_HEIGHT = 36
// the View menu's zoom steps, as Electron's zoomIn and zoomOut roles take them, within Chromium's range
const ZOOM_STEP = 0.5
const ZOOM_MIN = -7.5
const ZOOM_MAX = 8.5
const HUB_PARTITION = /^hub-[0-9a-f]{8}$/
// #617 PR 4a: the one kind of place a notification click may land on in the hub's page, an item link
const LAND_HASH = /^#item\/[A-Za-z0-9%._~-]{1,200}$/

/**
 * #787: where a hub notification click lands in the All view: the same item link on the local
 * page, its id prefixed with the hub's 8-hex id as the merged lists prefix it. Null for anything
 * that is not one item link, or a `hubId` that is not a hub id.
 */
function allLandHash(hubId, hash) {
  if (typeof hubId !== 'string' || !HUB_ID.test(hubId) || typeof hash !== 'string' || !LAND_HASH.test(hash)) return null
  return `#item/${hubId}_${hash.slice('#item/'.length)}`
}
const CLIPBOARD_WRITE = 'clipboard-sanitized-write'
// Chromium's code for a navigation that was cancelled, a prevented one included: not a failure
const ERR_ABORTED = -3
// #669: after the hub page fails, the Retry button's code runs by itself after these waits, the last
// repeated, until the hub page loads again
const RETRY_STEPS_MS = Object.freeze([5_000, 15_000, 30_000, 60_000])
// a hub page that stayed loaded this long before it failed starts the retry steps over from 5 s
const STEADY_MS = 60_000
/**
 * Chromium's certificate errors, which a retry would not mend: net/base/net_error_list.h reserves
 * -200 to -299 for them, and net::IsCertificateError also counts ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN
 * (-150).
 */
const certificateError = (code) => Number.isInteger(code) && ((code <= -200 && code >= -299) || code === -150)
const STATES = new Set(['online', 'retrying', 'refused'])
// Only a press's start arms a gate that wants a fresh press, so one press pays for one action: a click
// by its mouseDown, Enter or Space on a button by its key down. The same press's mouseUp, char and keyUp,
// a held key's auto-repeats, a hover or a wheel, and touch, gesture and pointer input never do (a Mac has
// no touch input, and a tap's synthesized mouse events would count it again).
const PRESS_STARTS = new Set(['mouseDown', 'rawKeyDown', 'keyDown'])

const DESK_CHANNELS = Object.freeze({
  connection: 'agent-inbox:desk-connection',
  retry: 'agent-inbox:desk-retry',
  // #617 PR 4b: Open desk, from the hub's own page only (electron/desk-open.cjs)
  available: 'agent-inbox:desk-available',
  open: 'agent-inbox:desk-open',
  // #634: a card's file, opened as a copy on this Mac, from the hub's own page only (electron/hub-files.cjs)
  filesAvailable: 'agent-inbox:desk-files-available',
  openFile: 'agent-inbox:desk-open-file',
  // the shared location's browser sign-in, from the hub's own page only (electron/sign-in.cjs)
  signInBegin: 'agent-inbox:desk-sign-in-begin',
  signInOpen: 'agent-inbox:desk-sign-in-open',
  signInCancel: 'agent-inbox:desk-sign-in-cancel',
  // Settings slice 2: This Mac's Settings, asked for by the hub's own page with a fresh press
  openSettings: 'agent-inbox:desk-open-settings',
  // Settings slice 2: this Mac's view preferences, read by the hub's own page: asked, or seeded (synchronously,
  // ipcMain.on) by the preload before the page's scripts run
  preferences: 'agent-inbox:desk-preferences',
  preferencesSeed: 'agent-inbox:desk-preferences-seed',
  // main to the hub view only, with nothing in it: the preload asks `connection` again
  changed: 'agent-inbox:desk-changed',
  // main to the hub view only, with nothing in it: the preload asks `preferences` again
  preferencesChanged: 'agent-inbox:desk-preferences-changed',
})
// All view, release 2: Open desk and a card's file from the laptop's own window while it shows All, apart from
// DESK_CHANNELS so nothing the hub view sends reaches them (electron/desk-open.cjs and hub-files.cjs openFromAll)
const ALL_DESK_CHANNELS = Object.freeze({
  available: 'agent-inbox:all-desk-available',
  open: 'agent-inbox:all-desk-open',
  filesAvailable: 'agent-inbox:all-files-available',
  openFile: 'agent-inbox:all-open-file',
})
const CONNECT_CHANNELS = Object.freeze({
  view: 'agent-inbox:connect-view',
  connect: 'agent-inbox:connect-connect',
  forget: 'agent-inbox:connect-forget',
  show: 'agent-inbox:connect-show',
  // #617 PR 4b: the Open desk command, proposed by the owned local page; main confirms it natively
  deskCommand: 'agent-inbox:connect-desk-command',
  // #637: the hub's update as the owned local page shows it, and the request to start it (electron/hub-update.cjs)
  hubUpdate: 'agent-inbox:connect-hub-update',
  hubUpdateStart: 'agent-inbox:connect-hub-update-start',
  // Settings slice 2: the hub's Google Drive in This Mac's Settings, asked for by the owned local page only (electron/hub-shared.cjs)
  hubShared: 'agent-inbox:connect-hub-shared',
  // Settings slice 2: the owned local page's six view preferences, kept by main in memory for the hub's page
  viewPreferences: 'agent-inbox:connect-view-preferences',
  // Task 4.2 (shared project): the friend's Settings joins one of this Mac's projects to a hub project, or leaves it
  joinProject: 'agent-inbox:connect-join-project',
  leaveProject: 'agent-inbox:connect-leave-project',
  // main to the owned local page only, with nothing in it
  changed: 'agent-inbox:connect-changed',
})

const UNAVAILABLE = Object.freeze({ available: false })
// the longest action word the page may name (electron/hub-shared.cjs has five, the longest of ten characters)
const SHARED_ACTION_MAX = 32

// ── the rules ──────────────────────────────────────────────────────────────

/** `persist:hub-<id>` for an 8-hex id; anything else throws. */
function partitionFor(id) {
  if (typeof id !== 'string' || !HUB_ID.test(id)) throw new TypeError('not a hub id')
  return `persist:hub-${id}`
}

/**
 * The headers a request from the hub view's partition goes out with: every header named
 * `x-agent-inbox-device`, in any case, removed first, then the one `deviceHeaderFor(details.url)`
 * answers, if it answers one. For every request, whatever its URL or type, so a page-set header
 * never leaves and the secret goes only where `deviceHeaderFor` says.
 */
function sendHeaders(details, deviceHeaderFor) {
  const given = details !== null && typeof details === 'object' && details.requestHeaders !== null && typeof details.requestHeaders === 'object'
    ? details.requestHeaders : {}
  const headers = {}
  for (const [name, value] of Object.entries(given)) {
    if (name.toLowerCase() !== DEVICE_HEADER_NAME) headers[name] = value
  }
  let value = null
  try {
    value = deviceHeaderFor(details?.url)
  } catch {
    value = null
  }
  if (typeof value === 'string' && value !== '') headers[DEVICE_HEADER] = value
  return headers
}

/** The offline file at its exact URL: no query, no fragment. */
function isOfflineUrl(url, offlineUrl) {
  if (typeof url !== 'string' || typeof offlineUrl !== 'string') return false
  try {
    const asked = new URL(url)
    const shipped = new URL(offlineUrl)
    return asked.protocol === 'file:' && shipped.protocol === 'file:' && asked.search === '' && asked.hash === '' && asked.href === shipped.href
  } catch {
    return false
  }
}

/** True only for an `https` URL on the hub's exact origin, or the shipped offline file's exact URL. */
function allowNavigation(url, origin, offlineUrl) {
  if (typeof url !== 'string') return false
  return hubHref(url, origin) !== null || isOfflineUrl(url, offlineUrl)
}

/** True only for `clipboard-sanitized-write`, asked by the top frame of a page on the hub's origin. */
function allowPermission(permission, requestingUrl, origin, isMainFrame) {
  return permission === CLIPBOARD_WRITE && isMainFrame === true && typeof requestingUrl === 'string' && hubHref(requestingUrl, origin) !== null
}

/**
 * Whether `input` starts a press, for the hub view and for main's All window. electron.d.ts: input-event
 * hands an InputEvent, which marks a repeat with 'isautorepeat' in its optional `modifiers`; the keyboard
 * Input of before-input-event has `isAutoRepeat: boolean`. Either form is a repeat, and a `modifiers` that
 * is there but not a list cannot be read, so it is not a press either.
 */
function pressStart(input) {
  if (input === null || typeof input !== 'object' || !PRESS_STARTS.has(input.type)) return false
  if (input.isAutoRepeat !== undefined && input.isAutoRepeat !== false) return false
  const { modifiers } = input
  return modifiers === undefined || (Array.isArray(modifiers) && !modifiers.includes('isautorepeat'))
}

/** True only while the view has focus and its last press started under 5 seconds ago. */
function mayOpenExternally({ focused, lastInputAt, now } = {}) {
  return focused === true && Number.isFinite(lastInputAt) && Number.isFinite(now) && now >= lastInputAt && now - lastInputAt < INPUT_WINDOW_MS
}

/**
 * Whether an IPC event really comes from the hub view: its webContents, its top frame, and that
 * frame on the hub origin (`'hub'`) or on the offline file (`'offline'`); else null. Read from
 * `event.sender` and `event.senderFrame` on every call, never from anything the page sent.
 */
function trustedDeskSender(event, view, origin, offlineUrl) {
  try {
    if (!event || !view) return null
    const contents = view.webContents
    if (!contents || contents.isDestroyed() || event.sender !== contents) return null
    const frame = event.senderFrame
    if (!frame || frame.parent !== null) return null
    const url = frame.url
    if (typeof url !== 'string') return null
    if (hubHref(url, origin) !== null) return 'hub'
    if (isOfflineUrl(url, offlineUrl)) return 'offline'
    return null
  } catch {
    return null
  }
}

/** What the hub view may know of the connection, rebuilt: label, state and version. Never an id, an origin or a reason. */
function deskConnection(connection) {
  if (connection === null || typeof connection !== 'object' || connection.mode !== 'hub' || !STATES.has(connection.state)) return null
  return {
    mode: 'hub',
    label: typeof connection.label === 'string' ? connection.label : '',
    state: connection.state,
    version: typeof connection.version === 'string' ? connection.version : null,
  }
}

const activeHub = (connection) => (connection !== null && typeof connection === 'object' && connection.mode === 'hub' && typeof connection.id === 'string' ? connection : null)

/** The window's title: the hub's label is added only while its view is on top. */
function windowTitle(connection, showing) {
  const hub = activeHub(connection)
  return hub !== null && showing === hub.id ? `Agent Inbox — ${hub.label}` : 'Agent Inbox'
}

/**
 * The Settings shortcut as the page reads it (public/app.js, initKeys): Cmd+, or Ctrl+, going down,
 * with no Option or Shift. Pressed in the hub view it must not reach the hub's page, which would open
 * its own short Settings unless a button or link had focus, when the Settings… menu item got it
 * instead: one key, two results.
 */
function settingsKey(input) {
  return input !== null && typeof input === 'object' && input.type === 'keyDown' && input.key === ',' &&
    (input.meta === true || input.control === true) && input.alt !== true && input.shift !== true
}

/**
 * What Settings… does, from the menu or from the shortcut pressed in the hub view. Settings is on
 * This Mac's page, so that page comes forward. `send(fromHub)` tells it whether the hub was on top:
 * then it opens Settings instead of toggling them, and shows the hub again when they are closed.
 */
function openSettings(hubView, send) {
  let fromHub = false
  try {
    fromHub = (hubView?.current() ?? null) !== null
    hubView?.show(null)
  } catch {
    fromHub = false
  }
  send(fromHub)
}

/**
 * The View menu's This Mac and <label> items, a radio pair, only while a hub exists. #787: with
 * `offerAll` exactly true, a third radio, All, checked in the All view and enabled only while
 * `allAvailable`; until then the pair is exactly what it was.
 */
function hubMenuItems({ connection, showing, mode, allAvailable, show, showAll, offerAll }) {
  const hub = activeHub(connection)
  if (hub === null) return []
  if (offerAll !== true) {
    return [
      { label: 'This Mac', type: 'radio', checked: showing !== hub.id, click: () => show(null) },
      { label: hub.label, type: 'radio', checked: showing === hub.id, click: () => show(hub.id) },
    ]
  }
  return [
    { label: 'This Mac', type: 'radio', checked: mode === 'this', click: () => show(null) },
    { label: hub.label, type: 'radio', checked: mode === 'hub', click: () => show(hub.id) },
    { label: 'All', type: 'radio', checked: mode === 'all', enabled: allAvailable === true, click: () => showAll() },
  ]
}

/** The view's top inset in window pixels: the strip's CSS height at the local page's zoom factor. */
function insetFor(zoom) {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return Math.round(HUB_STRIP_HEIGHT * factor)
}

/**
 * The View menu's Actual Size, Zoom In and Zoom Out, doing what Electron's roles do to the focused
 * contents and then calling `after` (main lays the hub view out again: no event says the local page's
 * zoom changed).
 */
function zoomMenuItems({ focused, after }) {
  const apply = (next) => () => {
    let contents = null
    try {
      contents = focused()
    } catch {
      contents = null
    }
    try {
      if (contents && !contents.isDestroyed?.()) contents.setZoomLevel(next(contents.getZoomLevel()))
    } catch {
      // nothing zoomed
    }
    try {
      after()
    } catch {
      // nothing laid out
    }
  }
  return [
    { label: 'Actual Size', accelerator: 'CommandOrControl+0', click: apply(() => 0) },
    { label: 'Zoom In', accelerator: 'CommandOrControl+Plus', click: apply((level) => Math.min(level + ZOOM_STEP, ZOOM_MAX)) },
    { label: 'Zoom Out', accelerator: 'CommandOrControl+-', click: apply((level) => Math.max(level - ZOOM_STEP, ZOOM_MIN)) },
  ]
}

/** Main has no network-change event: `isOnline()` is read every 10 seconds, and a turn from false to true calls `onBack`. */
function watchOnline({ isOnline, onBack, setInterval: every = setInterval, intervalMs = ONLINE_EVERY_MS }) {
  const read = (fallback) => {
    try {
      return isOnline() === true
    } catch {
      return fallback
    }
  }
  let was = read(true)
  const timer = every(() => {
    const now = read(was)
    if (now && !was) onBack()
    was = now
  }, intervalMs)
  timer?.unref?.()
  return timer
}

// ── the view ───────────────────────────────────────────────────────────────

const isHttp = (url) => {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * One view for the active hub. `show(id | null)` puts it or This Mac on top; `current()` says
 * which; `reload()`, `destroy()`, `layout()`, `flush()`, `retry()`, `land(id, hash)` and `trusts(event)`. What it
 * shows follows `connect.onConnection`: the hub page once online, kept through `retrying`; the
 * offline file when refused, or while retrying with no hub page; nothing while the first check
 * runs. The active hub going away closes the view and asks its partition to clear everything.
 */
function createHubView(options) {
  const { window: win, session, WebContentsView, connect, openWebLink, offlineFile, preload } = options
  const now = options.now ?? Date.now
  // developer tools on the hub view would show the device header as sent: closed in a packaged app
  const isPackaged = options.isPackaged !== false
  const readPartitions = options.readPartitions ?? (() => [])
  const setTimeoutFn = options.setTimeout ?? setTimeout
  const clearTimeoutFn = options.clearTimeout ?? clearTimeout
  // the Settings shortcut pressed in the hub view: main does what the Settings… menu item does
  const onSettingsKey = typeof options.onSettingsKey === 'function' ? options.onSettingsKey : null
  // #617 PR 3c: the one guard every way of showing the hub goes through. True only while this
  // window's page is the one the app owns, which alone hears agentInboxConnect and draws the strip;
  // false by default, so a caller that does not say never shows the hub.
  const mayShow = () => {
    try {
      return options.mayShow?.() === true
    } catch {
      return false
    }
  }
  const offlineUrl = pathToFileURL(offlineFile).href
  // sessions whose handlers are in place (a partition is configured once per run)
  const configured = new WeakSet()
  // { id, origin, ses, view, contents, loaded: null | 'hub' | 'offline', lastInputAt, tries, loadedAt }
  let active = null
  // the hub being made: its id, while its origin is read and its session set up
  let pending = null
  let showing = null
  // #787: the hub the All view is on for, else null: the local page is live, merged with that hub's, and the hub's view is hidden
  let all = null
  // #635: the hub to put on top by itself once its view exists and may be shown (the Inbox that was
  // on top when the app last quit), and until when; given up by any show(null), and after the window.
  // #787: wishAll, when what was on top was the All view
  let wish = null
  let wishAll = false
  let wishUntil = 0
  // a show() was asked in this run: a restore that arrives after it does nothing
  let moved = false
  // what was last reported through onChosen, as `<hub id>:<shown>`, so each change is reported once
  let reported = null
  let destroyed = false
  let epoch = 0
  // the session of the last view, kept after the window closes so will-quit can write it
  let kept = null
  // the hub whose page closed its own view, waiting for a fresh one; when the fresh ones made in the last minute; held: the limit was hit, so only show() makes the next
  let dead = null
  const rebuilds = []
  let held = false
  // the clears in flight, each bounded
  const clears = new Set()
  // #669: the retry waiting to run after a failed hub page, { entry, timer }, or null
  let again = null

  const clock = () => {
    try {
      const t = now()
      return Number.isFinite(t) ? t : Number.NaN
    } catch {
      return Number.NaN
    }
  }
  const changed = () => {
    try {
      options.onChange?.()
    } catch {
      // a listener that throws stops nothing
    }
  }

  /** #635: tells the caller (main stores it with the connection) whose Inbox the person has chosen, once per change. */
  function report(hubId, shown) {
    const key = `${hubId}:${shown}`
    if (reported === key) return
    reported = key
    try {
      options.onChosen?.(hubId, shown)
    } catch {
      // what is on top does not depend on it being stored
    }
  }

  /** #635: the wish, when its hub's view exists, may be shown, and the window has not passed. Sets `showing`; the caller places and tells. */
  function granted() {
    if (wish === null || destroyed) return false
    if (!(clock() <= wishUntil)) {
      wish = null
      return false
    }
    if (active === null || active.id !== wish || !mayShow()) return false
    if (wishAll) all = wish
    else showing = wish
    wish = null
    wishAll = false
    return true
  }

  async function configure(ses, origin) {
    if (configured.has(ses)) return
    // Chromium would use the system proxy and trust store; a TLS-intercepting proxy would see the header
    await ses.setProxy({ mode: 'direct' })
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      // this partition's own hub only: during a replace, deviceHeaderFor already answers for the new one
      callback({ requestHeaders: sendHeaders(details, (url) => (hubHref(url, origin) === null ? null : connect.deviceHeaderFor(url))) })
    })
    // #701 slice 5: a guest's hub tags each answer with its scope; a new tag means the owner changed
    // what it shares, so the connection reads /api/version again now and the strip redraws
    let scopeTag = null
    ses.webRequest.onHeadersReceived((details, callback) => {
      try {
        const headers = hubHref(details.url, origin) === null ? null : details.responseHeaders
        const name = headers ? Object.keys(headers).find((key) => key.toLowerCase() === 'x-agent-inbox-scope') : undefined
        const tag = name === undefined ? null : String([headers[name]].flat()[0] ?? '')
        if (tag !== null && tag !== scopeTag) {
          if (scopeTag !== null) connect.kick().catch(() => {})
          scopeTag = tag
        }
      } catch {
        // the answer goes on whatever the tag says
      }
      callback({})
    })
    ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
      callback(allowPermission(permission, details?.requestingUrl, origin, details?.isMainFrame))
    })
    ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
      allowPermission(permission, details?.requestingUrl ?? requestingOrigin, origin, details?.isMainFrame))
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event, item) => {
      event.preventDefault()
      try {
        item.cancel()
      } catch {
        // already gone
      }
    })
    configured.add(ses)
  }

  function maybeOpen(entry, url) {
    if (!isHttp(url)) return
    let focused = false
    try {
      focused = entry.contents.isFocused()
    } catch {
      focused = false
    }
    if (!mayOpenExternally({ focused, lastInputAt: entry.lastInputAt, now: clock() })) return
    // one input, one open: injected script cannot open a stream of tabs on one click
    entry.lastInputAt = null
    try {
      openWebLink(url)
    } catch {
      // nothing opened
    }
  }

  function guard(entry, event, mainFrame) {
    const url = typeof event?.url === 'string' ? event.url : ''
    if (allowNavigation(url, entry.origin, offlineUrl)) return
    event.preventDefault()
    if (mainFrame) maybeOpen(entry, url)
  }

  function load(entry, kind) {
    // #669: the hub page is being loaded again, so no retry waits for it
    if (kind === 'hub') disarm()
    entry.loaded = kind
    const url = kind === 'hub' ? `${entry.origin}/` : offlineUrl
    try {
      // a failed load also reports did-fail-load, which shows the offline file
      Promise.resolve(entry.contents.loadURL(url)).catch(() => {})
    } catch {
      // the view is going away
    }
  }

  /**
   * The hub page failed or its renderer went away: the offline file instead. A failing offline file
   * is left, so nothing loops. #669: then the Retry button's code is armed to run by itself, unless
   * the page failed on a certificate or the connection is refused.
   */
  function lost(entry, code) {
    if (entry !== active || entry.loaded !== 'hub') return
    // a page that had been up for a while failed afresh: the first wait again. One that failed soon after
    // its load keeps the count, so a page that loads and fails at once is not reloaded every 5 s for ever.
    const upSince = entry.loadedAt
    entry.loadedAt = null
    if (Number.isFinite(upSince) && clock() - upSince >= STEADY_MS) entry.tries = 0
    load(entry, 'offline')
    if (!certificateError(code) && !holding()) arm(entry)
  }

  /** #669: refused, or the app stopping: nothing retries by itself. */
  function holding() {
    try {
      const connection = connect.connection()
      return connection?.mode === 'hub' && (connection.state === 'refused' || connection.reason === 'stopped')
    } catch {
      return true
    }
  }

  function disarm() {
    if (again === null) return
    const { timer } = again
    again = null
    try {
      clearTimeoutFn(timer)
    } catch {
      // already gone
    }
  }

  /** #669: the next retry for `entry`: 5 s, 15 s, 30 s, then 60 s, counted since its hub page last stayed up (STEADY_MS). */
  function arm(entry) {
    disarm()
    const wait = RETRY_STEPS_MS[Math.min(entry.tries, RETRY_STEPS_MS.length - 1)]
    entry.tries += 1
    const armed = { entry, timer: null }
    again = armed
    try {
      armed.timer = setTimeoutFn(() => {
        if (again !== armed) return
        again = null
        retryAgain(entry).catch(() => {})
      }, wait)
      armed.timer?.unref?.()
    } catch {
      again = null
    }
  }

  /** Whether the connection is this entry's hub and online. */
  function isOnline(entry) {
    try {
      const connection = connect.connection()
      return connection?.mode === 'hub' && connection.id === entry.id && connection.state === 'online'
    } catch {
      return false
    }
  }

  /** #669: a retry that came due: the Retry button's code, then the next one if the hub page was not loaded. */
  async function retryAgain(entry) {
    // not online: the connection's own backoff keeps checking, and a kick here would reset it. When the
    // state is online again, render() loads the hub page. Nothing is armed, so the schedule ends here.
    // (The timer's own `again !== armed` check already drops a step of a view that is gone.)
    if (!isOnline(entry)) return
    await retryNow()
    // (a destroyed view has no active entry, so `entry === active` also covers it)
    if (entry === active && entry.loaded !== 'hub' && again === null && !holding()) arm(entry)
  }

  /**
   * Whether a request for the hub page would carry the device header right now, that is whether a
   * node check has passed. Without it the hub answers the main document with its 403 and nothing
   * would load it again, since the state does not change.
   */
  function headerWouldBeSent(entry) {
    try {
      return typeof connect.deviceHeaderFor(`${entry.origin}/`) === 'string'
    } catch {
      return false
    }
  }

  /** What the Retry button does: check the node and probe now, then the hub page if it is online and not loaded. */
  async function retryNow() {
    const entry = active
    if (entry === null || destroyed) return { ok: false }
    await connect.kick()
    if (entry !== active) return { ok: false }
    const connection = connect.connection()
    if (connection.mode === 'hub' && connection.id === entry.id && connection.state === 'online' && entry.loaded !== 'hub' && headerWouldBeSent(entry)) load(entry, 'hub')
    return { ok: true }
  }

  function wire(entry) {
    const { contents } = entry
    contents.setWindowOpenHandler(({ url }) => {
      maybeOpen(entry, url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event) => guard(entry, event, true))
    contents.on('will-frame-navigate', (event) => guard(entry, event, event?.isMainFrame === true))
    contents.on('will-redirect', (event) => guard(entry, event, event?.isMainFrame === true))
    contents.on('before-input-event', (event, input) => {
      // the Settings shortcut never reaches the hub's page or the menu: one press, one result. The page
      // never sees it, so it is not a press the page may spend, and neither is the Cmd or Ctrl key that
      // went down first on its own and armed the gate.
      if (!settingsKey(input)) {
        if (pressStart(input)) entry.lastInputAt = clock()
        return
      }
      entry.lastInputAt = null
      try {
        event.preventDefault()
        // a held key repeats: kept from the page too, asked once
        if (input.isAutoRepeat !== true) onSettingsKey?.()
      } catch {
        // the key is still kept from the page
      }
    })
    contents.on('input-event', (_event, input) => {
      if (pressStart(input)) entry.lastInputAt = clock()
    })
    contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame === true && code !== ERR_ABORTED) lost(entry, code)
    })
    contents.on('render-process-gone', () => lost(entry, null))
    // #669: the hub page loaded: when it later fails is what decides whether the waits start over (lost())
    contents.on('did-finish-load', () => {
      try {
        if (entry === active && entry.loaded === 'hub' && hubHref(contents.getURL(), entry.origin) !== null) entry.loadedAt = clock()
      } catch {
        // the page is going away
      }
    })
    // no identity from this Mac's store is ever offered to a server the page reaches
    contents.on('select-client-certificate', (event, _url, _list, callback) => {
      event.preventDefault()
      callback()
    })
    if (isPackaged) {
      contents.on('devtools-opened', () => {
        try {
          contents.closeDevTools()
        } catch {
          // already closed
        }
      })
    }
    // window.close() from the page: Electron destroys the contents
    contents.on('destroyed', () => gone(entry))
  }

  function layout() {
    if (active === null) return
    let zoom = 1
    try {
      zoom = win.webContents.getZoomFactor()
    } catch {
      zoom = 1
    }
    const inset = insetFor(zoom)
    try {
      const [width, height] = win.getContentSize()
      active.view.setBounds({ x: 0, y: inset, width, height: Math.max(0, height - inset) })
    } catch {
      // the window is going away
    }
  }

  function place() {
    // what is on top is laid out at the local page's zoom of this moment
    layout()
    if (active !== null) {
      try {
        active.view.setVisible(showing === active.id)
      } catch {
        // the view is going away
      }
    }
    try {
      if (active !== null && showing === active.id) active.contents.focus()
      else win.webContents.focus()
    } catch {
      // nothing to focus
    }
  }

  function tellPage(entry, channel = DESK_CHANNELS.changed) {
    try {
      if (entry.contents.isDestroyed() || !allowNavigation(entry.contents.getURL(), entry.origin, offlineUrl)) return
      entry.contents.send(channel)
    } catch {
      // the page is going away
    }
  }

  function render(connection) {
    const entry = active
    if (entry === null || connection.mode !== 'hub' || connection.id !== entry.id) return
    // #669: nothing retries by itself while refused or while the app stops
    if (connection.state === 'refused' || connection.reason === 'stopped') disarm()
    if (connection.state === 'online') {
      if (entry.loaded !== 'hub') load(entry, 'hub')
    } else if (connection.state === 'refused') {
      if (entry.loaded !== 'offline') load(entry, 'offline')
    } else if (entry.loaded === null && connection.reason !== 'connecting') {
      load(entry, 'offline')
    }
    tellPage(entry)
  }

  async function activate(id) {
    const at = ++epoch
    pending = id
    let origin = null
    try {
      const view = await connect.view()
      const hub = view?.hub
      if (hub && hub.id === id && typeof hub.origin === 'string' && hubHref(hub.origin, hub.origin) === `${hub.origin}/`) origin = hub.origin
    } catch {
      origin = null
    }
    if (at !== epoch || destroyed) return
    if (origin === null) {
      notBuilt(id)
      return
    }
    const ses = session.fromPartition(partitionFor(id))
    try {
      await configure(ses, origin)
    } catch {
      if (at === epoch && !destroyed) notBuilt(id)
      return
    }
    if (at !== epoch || destroyed) return
    const view = new WebContentsView({
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, disableDialogs: true, partition: partitionFor(id) },
    })
    // opaque before it is added: until its page paints, this Mac's page must not show through.
    // The colour comes from options.backgroundColor (main passes the theme's ground); with no
    // option the view keeps Electron's default background.
    try {
      const background = options.backgroundColor?.()
      if (background) view.setBackgroundColor(String(background))
    } catch {
      // the default background
    }
    const entry = { id, origin, ses, view, contents: view.webContents, loaded: null, lastInputAt: null, tries: 0, loadedAt: null }
    wire(entry)
    active = entry
    pending = null
    kept = ses
    win.contentView.addChildView(view)
    // #635: the Inbox that was on top when the app last quit is on top from the view's first moment
    granted()
    layout()
    place()
    render(connect.connection())
    changed()
  }

  /** A build that stopped early: nothing is being built, so the next change or show(id) tries again, and nothing claims to be on top. */
  function notBuilt(id) {
    if (pending === id) pending = null
    if (showing === id) {
      showing = null
      place()
    }
    changed()
  }

  function close(entry) {
    entry.closing = true
    try {
      win.contentView.removeChildView(entry.view)
    } catch {
      // already removed
    }
    try {
      if (!entry.contents.isDestroyed()) entry.contents.close()
    } catch {
      // already closed
    }
  }

  /** The active hub went away (forgotten or replaced): close its view, then clear its partition. */
  function drop() {
    epoch += 1
    disarm()
    const entry = active
    const id = entry?.id ?? pending ?? dead
    active = null
    pending = null
    dead = null
    held = false
    kept = null
    if (entry !== null) close(entry)
    if (id !== null) {
      try {
        clearPartition(entry?.ses ?? session.fromPartition(partitionFor(id)))
      } catch {
        // nothing stored
      }
    }
    showing = null
    all = null
    place()
  }

  /** Everything in the partition (cache, cookies, storage, service workers), waited for at most 5 seconds by cleared(). */
  function clearPartition(ses) {
    let done
    try {
      done = Promise.resolve(ses.clearData()).catch(() => {})
    } catch {
      done = Promise.resolve()
    }
    const bounded = Promise.race([done, new Promise((resolve) => {
      const timer = setTimeoutFn(resolve, CLEAR_WAIT_MS)
      timer?.unref?.()
    })])
    clears.add(bounded)
    bounded.then(() => clears.delete(bounded))
  }

  /** The page closed its own view: drop it and show This Mac; a fresh one comes at the next change or show(). */
  function gone(entry) {
    if (entry.closing || entry !== active) return
    disarm()
    try {
      win.contentView.removeChildView(entry.view)
    } catch {
      // already removed
    }
    active = null
    dead = entry.id
    showing = null
    place()
    changed()
  }

  function mayRebuild() {
    const t = clock()
    if (!Number.isFinite(t)) return false
    while (rebuilds.length > 0 && !(t - rebuilds[0] < MINUTE_MS)) rebuilds.shift()
    return rebuilds.length < REBUILDS_PER_MINUTE
  }

  function rebuild(id) {
    rebuilds.push(clock())
    dead = null
    held = false
    activate(id).catch(() => {})
  }

  /** At start: every hub-<8 hex> partition but the stored hub's is cleared. Only sessions are asked; no file is touched. */
  async function sweep() {
    let ids
    try {
      const names = readPartitions()
      ids = Array.isArray(names) ? names.filter((name) => typeof name === 'string' && HUB_PARTITION.test(name)).map((name) => name.slice(4)) : []
    } catch {
      return
    }
    if (ids.length === 0) return
    let stored
    try {
      const view = await connect.view()
      // a store that cannot be read may still hold the hub: clear nothing
      if (view === null || typeof view !== 'object' || (view.problem !== null && view.problem !== undefined)) return
      stored = view.hub?.id ?? null
    } catch {
      return
    }
    for (const id of ids) {
      const hub = activeHub(connect.connection())
      if (destroyed || id === stored || hub?.id === id || active?.id === id || pending === id || dead === id) continue
      try {
        clearPartition(session.fromPartition(partitionFor(id)))
      } catch {
        // nothing to clear
      }
    }
  }

  function update(connection) {
    if (destroyed) return
    const hub = activeHub(connection)
    if (hub === null) {
      if (active !== null || pending !== null || dead !== null || showing !== null || all !== null) drop()
    } else if (active !== null && active.id === hub.id) {
      render(hub)
    } else if (dead === hub.id) {
      if (!held && mayRebuild()) rebuild(hub.id)
      else held = true
    } else if (pending !== hub.id) {
      if (active !== null || pending !== null || dead !== null) drop()
      activate(hub.id).catch(() => {})
    }
    // the All view was chosen with another hub, whose view may never have been built
    if (all !== null && all !== hub?.id) {
      all = null
      place()
    }
    changed()
  }

  function flush() {
    try {
      ;(active?.ses ?? kept)?.flushStorageData()
    } catch {
      // nothing to write
    }
  }

  /** Closes the view and keeps its session, which will-quit writes with flush(); its storage stays (only the hub going away clears it). */
  function destroy() {
    if (destroyed) return
    destroyed = true
    epoch += 1
    disarm()
    try {
      unsubscribe()
      win.removeListener('resize', onResize)
      win.removeListener('closed', destroy)
    } catch {
      // nothing to remove
    }
    // closed first, so what the page writes as it goes reaches the session; flush() in will-quit writes it
    if (active !== null) close(active)
    active = null
    pending = null
    showing = null
    all = null
  }

  const unsubscribe = connect.onConnection(update)
  const onResize = () => layout()
  win.on('resize', onResize)
  win.once('closed', destroy)
  update(connect.connection())
  sweep().catch(() => {})

  return Object.freeze({
    /**
     * `chosen` (#635): exactly true when the person picked this Inbox (the View menu, the strip's
     * This Mac). The hub on top is always reported through onChosen; This Mac only when chosen, so
     * Settings…, Check for Updates… and a notification click leave what is stored alone. #787: for
     * the same reason only a chosen This Mac, or the hub put on top, ends the All view.
     */
    show(id, chosen = false) {
      if (destroyed) return { ok: false, reason: 'destroyed' }
      moved = true
      if (id === null) {
        // the hub This Mac was picked over: the connection's, or the one still waiting to be restored
        const over = activeHub(connect.connection())?.id ?? wish
        showing = null
        wish = null
        wishAll = false
        if (chosen === true) all = null
        if (chosen === true && over !== null) report(over, false)
      } else {
        if (typeof id !== 'string' || !HUB_ID.test(id)) return { ok: false, reason: 'bad_id' }
        const hub = activeHub(connect.connection())
        if (hub === null || hub.id !== id) return { ok: false, reason: 'not_found' }
        if (!mayShow()) return { ok: false, reason: 'not_owned' }
        if (dead === id) {
          if (!mayRebuild()) return { ok: false, reason: 'busy' }
          rebuild(id)
        } else if (active?.id !== id && pending !== id) {
          // no view and none being built: start one, and say it is not ready rather than show nothing
          if (active === null && pending === null) activate(id).catch(() => {})
          return { ok: false, reason: 'not_ready' }
        }
        showing = id
        all = null
        report(id, true)
      }
      place()
      changed()
      return { ok: true, showing }
    },
    /**
     * #787: the All view: the local page, merged with the active hub's, with the hub's view hidden.
     * Needs an active hub (`not_found`) and the owned page (`not_owned`), as show(id) does; the hub
     * may be out of reach. `chosen` as for show(): only then is it reported through onChosen.
     */
    showAll(chosen = false) {
      if (destroyed) return { ok: false, reason: 'destroyed' }
      moved = true
      const hub = activeHub(connect.connection())
      if (hub === null) return { ok: false, reason: 'not_found' }
      if (!mayShow()) return { ok: false, reason: 'not_owned' }
      showing = null
      wish = null
      wishAll = false
      all = hub.id
      if (chosen === true) report(hub.id, 'all')
      place()
      changed()
      return { ok: true }
    },
    /**
     * #635: puts this hub's Inbox on top by itself once its view exists and may be shown, within a
     * minute. For the start of the app only: after any show() in this run it does nothing. The
     * caller read from the store that this Inbox was on top, so nothing is reported for it. #787:
     * `shown` `'all'` turns the All view on instead, on the same terms.
     */
    restore(id, shown = true) {
      if (destroyed || moved || typeof id !== 'string' || !HUB_ID.test(id) || (shown !== true && shown !== 'all')) return
      wish = id
      wishAll = shown === 'all'
      wishUntil = clock() + RESTORE_WINDOW_MS
      reported = `${id}:${shown}`
      if (granted()) {
        place()
        changed()
      }
    },
    /** The hub whose view is really on top, else null: never one being built or rebuilt. */
    current: () => (showing !== null && active !== null && active.id === showing ? showing : null),
    /** #787: which of the three is on screen: `'hub'` only while current() names the hub. */
    mode: () => (all !== null ? 'all' : showing !== null && active !== null && active.id === showing ? 'hub' : 'this'),
    /** Whether the hub may be shown now (the menu offers it only then). */
    canShow: () => mayShow(),
    /** The local page gained or lost the binding: This Mac comes forward when it is lost. */
    ownerChanged() {
      if (destroyed) return
      if (!mayShow() && (showing !== null || all !== null)) {
        showing = null
        all = null
        place()
      }
      // #635: the page became the owned one after the view was built
      if (granted()) place()
      changed()
    },
    reload() {
      if (active === null || active.loaded !== 'hub') return
      try {
        active.contents.reloadIgnoringCache()
      } catch {
        // the page is going away
      }
    },
    destroy,
    layout,
    flush,
    retry: retryNow,
    /**
     * #617 PR 4a: a notification click lands on one item in the hub's page. Only when `id` is the
     * active hub, its view is alive, the hub's own page (not the offline file) is what loaded, and
     * `hash` is one item link; then it sets `location.hash` there, JSON-quoted, as the local path
     * does. Anything else does nothing.
     */
    land(id, hash) {
      const entry = active
      if (destroyed || entry === null || entry.id !== id || entry.loaded !== 'hub') return { ok: false }
      if (typeof hash !== 'string' || !LAND_HASH.test(hash)) return { ok: false }
      try {
        if (entry.contents.isDestroyed() || hubHref(entry.contents.getURL(), entry.origin) === null) return { ok: false }
        Promise.resolve(entry.contents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)).catch(() => {})
      } catch {
        return { ok: false }
      }
      return { ok: true }
    },
    /**
     * #617 PR 4b: Open desk's gesture check. The hub's id only when `event` comes from the active
     * view's top frame on the hub's page (trusts() says `'hub'`), that view is focused and its last
     * key press or click is under 5 seconds old; that input is then used up, as maybeOpen uses it, so
     * one input opens one desk. Anything else is null and uses nothing up.
     */
    takeGesture(event) {
      const entry = active
      if (destroyed || entry === null || trustedDeskSender(event, entry.view, entry.origin, offlineUrl) !== 'hub') return null
      let focused = false
      try {
        focused = entry.contents.isFocused()
      } catch {
        focused = false
      }
      if (!mayOpenExternally({ focused, lastInputAt: entry.lastInputAt, now: clock() })) return null
      entry.lastInputAt = null
      return entry.id
    },
    /**
     * #617 PR 4b: tells the hub's page that something it asks about changed, with nothing in the
     * message (the preload asks again through its checked channels), as a connection change does.
     * Main calls it after the Open desk command was saved or removed, so a page already loaded
     * learns whether to offer Open desk without a reload.
     */
    pageChanged() {
      if (!destroyed && active !== null) tellPage(active)
    },
    /** Settings slice 2: this Mac's view preferences changed; the message carries nothing, the preload asks again. */
    preferencesChanged() {
      if (!destroyed && active !== null) tellPage(active, DESK_CHANNELS.preferencesChanged)
    },
    /** Resolves when the partitions being cleared are cleared, or after 5 seconds. */
    cleared: () => Promise.all([...clears]).then(() => undefined),
    trusts: (event) => (active === null ? null : trustedDeskSender(event, active.view, active.origin, offlineUrl)),
  })
}

// ── the IPC ────────────────────────────────────────────────────────────────

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const shortText = (value, max) => typeof value === 'string' && value.length <= max
const CONNECT_KEYS = new Set(['address', 'code', 'replace'])

/** #617 PR 4b: `{ id, command }` rebuilt from exactly one plain object with exactly those two keys, both text; else null. */
function deskCommandInput(args) {
  if (args.length !== 1 || !isPlainObject(args[0])) return null
  const given = args[0]
  const keys = Object.keys(given)
  if (keys.length !== 2 || !keys.includes('id') || !keys.includes('command')) return null
  if (!shortText(given.id, 64) || !shortText(given.command, 4096)) return null
  return { id: given.id, command: given.command }
}

/**
 * Settings slice 2: the six view preferences, each with the only values the page has for it (public/theme.js,
 * public/motion.js, public/rowview.js ASK_SORT_OPTIONS, and three switches).
 */
const VIEW_PREFERENCES = Object.freeze({
  theme: Object.freeze(['light', 'dark', 'system']),
  motion: Object.freeze(['full', 'calm']),
  sort: Object.freeze(['priority', 'newest', 'oldest']),
  later: Object.freeze([true, false]),
  groupPlans: Object.freeze([true, false]),
  copy: Object.freeze([true, false]),
})

/** The six rebuilt, frozen, from exactly one plain object with exactly those keys, each on its list; else null. */
function viewPreferencesInput(args) {
  if (args.length !== 1 || !isPlainObject(args[0])) return null
  const given = args[0]
  const keys = Object.keys(given)
  if (keys.length !== Object.keys(VIEW_PREFERENCES).length || !keys.every((key) => Object.hasOwn(VIEW_PREFERENCES, key))) return null
  const out = {}
  for (const [key, allowed] of Object.entries(VIEW_PREFERENCES)) {
    if (!allowed.includes(given[key])) return null
    out[key] = given[key]
  }
  return Object.freeze(out)
}

// a project name as src/shared-local.ts takes one: 1 to 254 characters, no control character, never an `@` one
const joinName = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 254 && !/[\u0000-\u001f\u007f]/.test(value) && !value.startsWith('@')

/** `{ address, code, replace }` rebuilt from exactly one plain object with those keys and types, else null. */
function connectInput(args) {
  if (args.length !== 1 || !isPlainObject(args[0])) return null
  const given = args[0]
  if (Object.keys(given).some((key) => !CONNECT_KEYS.has(key))) return null
  if (!shortText(given.address, 300) || !shortText(given.code, 64)) return null
  if (given.replace !== undefined && typeof given.replace !== 'boolean') return null
  return { address: given.address, code: given.code, replace: given.replace === true }
}

/**
 * The channels of the two bridges. `agentInboxConnect` (connect-*) answers only the viewer this
 * app started and owns (`isOwned`, after `settled()`, as the link settings do), with the argument
 * count and types checked again here; any other sender, and every sender off macOS (no
 * controller), gets `{ available: false }`. `agentInboxDesk` (desk-*) answers only the hub view's
 * top frame on the hub origin or the offline file, checked on every call; retry only the offline
 * file. #617 PR 4b: desk-available and desk-open answer only the top frame on the hub's own page
 * (never the offline file), and pass the call to `deskOpen()` (electron/desk-open.cjs), which checks
 * the sender again; connect-desk-command proposes the Open desk command, which main stores only
 * after its native confirmation. #634: desk-files-available and desk-open-file the same way, passed to
 * `hubFiles()` (electron/hub-files.cjs). The shared location's browser sign-in: desk-sign-in-begin,
 * -open and -cancel the same way, passed to `signIn()` (electron/sign-in.cjs) with the hub view's
 * webContents as the owner; begin also spends the view's fresh press (`takeGesture`). Settings slice 2:
 * desk-open-settings the same way, with the hub on top and a press, runs `openSettings()` (main's Settings…);
 * connect-view-preferences takes the owned local page's six view preferences, which desk-preferences and the
 * synchronous desk-preferences-seed hand to the hub's own page only. Shared project (task 3.3): once
 * connect-forget has forgotten a hub id, or connect-connect has replaced the stored hub with another,
 * `onForget(id)` tells main, which leaves the projects joined to the old one. Task 4.2: connect-join-project and
 * connect-leave-project, for the owned local page only, pass one hub id and project names to `shared()` (main's join
 * watch), which checks the hub and writes the join; view() adds that page's joins to the stored hub.
 */
function registerHubIpc({ ipcMain, settled, isOwned, connect, hubView, deskOpen = () => null, hubUpdate = () => null, hubShared = () => null, hubFiles = () => null, signIn = () => null, openSettings = null, onForget = () => {}, shared = () => null, onDeskCommand = () => {} }) {
  function owned(channel, read, call) {
    ipcMain.handle(channel, async (event, ...args) => {
      const input = read(args)
      if (input === null) return { ...UNAVAILABLE }
      await settled()
      const controller = connect()
      if (controller === null || !isOwned(event)) return { ...UNAVAILABLE }
      return call(controller, input)
    })
  }
  owned(CONNECT_CHANNELS.view, (args) => (args.length === 0 ? [] : null), async (controller) => {
    const view = await controller.view()
    const id = typeof view?.hub?.id === 'string' ? view.hub.id : null
    // Task 4.2: this Mac's projects joined to the stored hub, for the friend's join choices
    let joins = []
    try {
      joins = id === null ? [] : shared()?.joins(id) ?? []
    } catch {
      joins = []
    }
    // #787: `mode` says which of the three is on top; `showing` keeps its meaning (the hub's id or null)
    return { ...view, showing: hubView()?.current() ?? null, mode: hubView()?.mode() ?? 'this', joins }
  })
  // Task 4.2: the friend's join choice: one hub id and two project names; main checks the hub and writes the join
  // (electron/shared-asks-watch.cjs join). Leave closes the project's asks there, best-effort, and leaves here
  owned(CONNECT_CHANNELS.joinProject, (args) => (args.length === 3 && typeof args[0] === 'string' && HUB_ID.test(args[0]) && joinName(args[1]) && joinName(args[2])
    ? { id: args[0], project: args[1], hubProject: args[2] } : null), (_controller, { id, project, hubProject }) => {
    const watch = shared()
    return watch === null ? { ...UNAVAILABLE } : watch.join(id, project, hubProject)
  })
  owned(CONNECT_CHANNELS.leaveProject, (args) => (args.length === 1 && joinName(args[0]) ? { project: args[0] } : null), async (_controller, { project }) => {
    const watch = shared()
    return watch === null ? { ...UNAVAILABLE } : watch.leave(project)
  })
  // Shared project (task 3.3, fix round 1): the file holds one hub, so a connect that pairs a new hub
  // forgets the one stored before. Once that connect has written the file, main is told as on a forget,
  // and leaves the old hub's joined projects; a connect that failed or kept the same id changes no join
  owned(CONNECT_CHANNELS.connect, connectInput, async (controller, input) => {
    const before = await storedHubId(controller)
    const result = await controller.connect(input)
    if (before === null) return result
    if (result?.ok === true && typeof result.id === 'string' && result.id !== before) {
      forgot(before)
      return result
    }
    // a connect may fail after its file write (the new hub forgotten or changed during its probe): the file
    // decides. Another hub stored there replaced this one; a file that cannot be read forgets nothing
    const after = await fileHubId(controller)
    if (after !== null && after !== before) forgot(before)
    return result
  })
  // the stored active hub's id, or null when there is none or the file cannot be read
  async function fileHubId(controller) {
    try {
      const stored = await controller.storedHub?.()
      return typeof stored?.id === 'string' && HUB_ID.test(stored.id) ? stored.id : null
    } catch {
      return null
    }
  }
  // the active hub's id before a connect: the file's, else the connection's
  async function storedHubId(controller) {
    const stored = await fileHubId(controller)
    if (stored !== null) return stored
    try {
      const current = controller.connection?.()
      return current?.mode === 'hub' && typeof current.id === 'string' && HUB_ID.test(current.id) ? current.id : null
    } catch {
      return null
    }
  }
  function forgot(id) {
    try {
      onForget(id)
    } catch {
      // the hub is forgotten either way
    }
  }
  // answered once the forgotten hub's partition is cleared, or after 5 seconds. Shared project (task 3.3):
  // a hub id the controller took is forgotten in memory whatever its file allowed, so main is told, and
  // leaves the projects joined to it
  owned(CONNECT_CHANNELS.forget, (args) => (args.length === 1 && shortText(args[0], 64) ? args[0] : null), async (controller, id) => {
    const result = await controller.forget(id)
    if (HUB_ID.test(id)) forgot(id)
    await hubView()?.cleared()
    return result
  })
  owned(CONNECT_CHANNELS.show, (args) => (args.length === 1 && (args[0] === null || shortText(args[0], 64)) ? { id: args[0] } : null), (_controller, { id }) => {
    const view = hubView()
    if (view === null) return { ...UNAVAILABLE }
    // #635: the page's own show is the person's choice (the strip's This Mac), so it is remembered;
    // #787: the word 'all' is the All view
    return id === 'all' ? view.showAll(true) : view.show(id, true)
  })
  // a saved or removed command changes what the hub's page may offer: it is told, and asks again
  owned(CONNECT_CHANNELS.deskCommand, deskCommandInput, async (controller, input) => {
    const result = await controller.setDeskCommand(input)
    if (result?.ok === true) {
      try {
        hubView()?.pageChanged?.()
      } catch {
        // a page that is going away asks again when it loads
      }
      // the laptop's own page asks again too, whether Open desk is offered in All
      try {
        onDeskCommand()
      } catch {
        // a listener that throws changes nothing: the save stands
      }
    }
    return result
  })

  // #701: a guest pairing gets no update, Open desk or file copy from main, whatever its hub would
  // answer; a stored hub that cannot be read counts as a guest's
  async function guestPaired(controller = connect()) {
    try {
      return (await controller?.storedHub?.())?.guest === true
    } catch {
      return true
    }
  }

  // #637: one hub id, the active hub's; the request names nothing else
  const hubIdInput = (args) => (args.length === 1 && typeof args[0] === 'string' && HUB_ID.test(args[0]) ? args[0] : null)
  for (const [channel, call] of [[CONNECT_CHANNELS.hubUpdate, 'state'], [CONNECT_CHANNELS.hubUpdateStart, 'start']]) {
    owned(channel, hubIdInput, async (controller, id) => {
      const update = hubUpdate()
      return update === null || (await guestPaired(controller)) ? { ...UNAVAILABLE } : update[call](id)
    })
  }

  // Settings slice 2: the hub's Google Drive, for the owned local page only. The page names a hub id, one action word and at
  // most one body; electron/hub-shared.cjs rebuilds the body by the hub's own rules and checks the id against the connection.
  // A bridge that is not main's own, or a page the app does not own, gets nothing.
  owned(CONNECT_CHANNELS.hubShared, (args) => {
    if (args.length < 2 || args.length > 3 || typeof args[0] !== 'string' || !HUB_ID.test(args[0]) || !shortText(args[1], SHARED_ACTION_MAX)) return null
    return { id: args[0], action: args[1], rest: args.slice(2) }
  }, async (_controller, { id, action, rest }) => {
    const shared = hubShared()
    if (shared === null) return { ...UNAVAILABLE }
    try {
      return await shared.call(id, action, rest)
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  // the hub's own page only: the offline file, the local page and a sub-frame get nothing
  const deskFor = async (event) => {
    try {
      const view = hubView()
      const desk = deskOpen()
      return view !== null && desk !== null && view.trusts(event) === 'hub' && !(await guestPaired()) ? desk : null
    } catch {
      return null
    }
  }
  ipcMain.handle(DESK_CHANNELS.available, async (event, ...args) => {
    const desk = args.length === 0 ? await deskFor(event) : null
    if (desk === null) return { open: false }
    try {
      const answer = await desk.available(event, args)
      return { open: answer?.open === true }
    } catch {
      return { open: false }
    }
  })
  ipcMain.handle(DESK_CHANNELS.open, async (event, ...args) => {
    const desk = await deskFor(event)
    if (desk === null) return { ok: false, reason: 'unavailable' }
    try {
      return await desk.open(event, args)
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  // #634: the same sender rule as Open desk; the handler checks it again
  const filesFor = async (event) => {
    try {
      const view = hubView()
      const files = hubFiles()
      return view !== null && files !== null && view.trusts(event) === 'hub' && !(await guestPaired()) ? files : null
    } catch {
      return null
    }
  }
  ipcMain.handle(DESK_CHANNELS.filesAvailable, async (event, ...args) => {
    const files = args.length === 0 ? await filesFor(event) : null
    if (files === null) return { files: false }
    try {
      const answer = await files.available(event, args)
      return { files: answer?.files === true }
    } catch {
      return { files: false }
    }
  })
  ipcMain.handle(DESK_CHANNELS.openFile, async (event, ...args) => {
    const files = await filesFor(event)
    if (files === null) return { ok: false, reason: 'unavailable' }
    try {
      return await files.open(event, args)
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  // All view, release 2: the laptop's own page only; each handler runs the All window's checks itself, in order
  // (the window, All on top, the owner's pairing, the form, a fresh press, the rate, the hub online)
  function allHandle(channel, handler, call, refusal, failure, answer = (value) => value) {
    ipcMain.handle(channel, async (event, ...args) => {
      await settled()
      let target = null
      try {
        target = isOwned(event) ? handler() : null
      } catch {
        target = null
      }
      if (target === null || target === undefined) return { ...refusal }
      try {
        return answer(await target[call](event, args))
      } catch {
        return { ...failure }
      }
    })
  }
  const UNREACHED = { ok: false, reason: 'unavailable' }
  const FAILED = { ok: false, reason: 'failed' }
  allHandle(ALL_DESK_CHANNELS.available, deskOpen, 'availableFromAll', { open: false }, { open: false }, (value) => ({ open: value?.open === true }))
  allHandle(ALL_DESK_CHANNELS.open, deskOpen, 'openFromAll', UNREACHED, FAILED)
  allHandle(ALL_DESK_CHANNELS.filesAvailable, hubFiles, 'availableFromAll', { files: false }, { files: false }, (value) => ({ files: value?.files === true }))
  allHandle(ALL_DESK_CHANNELS.openFile, hubFiles, 'openFromAll', UNREACHED, FAILED)

  // the same sender rule; begin needs the press, open and cancel the wait this page began
  const signInFor = (event) => {
    try {
      const view = hubView()
      const sign = signIn()
      return view !== null && sign !== null && view.trusts(event) === 'hub' ? { view, sign } : null
    } catch {
      return null
    }
  }
  ipcMain.handle(DESK_CHANNELS.signInBegin, (event, ...args) => {
    const found = args.length === 0 ? signInFor(event) : null
    try {
      if (found === null || found.view.takeGesture(event) === null) return false
      return found.sign.begin(event.sender) === true
    } catch {
      return false
    }
  })
  ipcMain.handle(DESK_CHANNELS.signInOpen, async (event, ...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') return { problem: 'bad_url' }
    const found = signInFor(event)
    if (found === null) return { problem: 'no_wait' }
    try {
      return await found.sign.open(event.sender, args[0])
    } catch {
      return { problem: 'browser' }
    }
  })
  ipcMain.handle(DESK_CHANNELS.signInCancel, (event, ...args) => {
    const found = args.length === 0 ? signInFor(event) : null
    try {
      found?.sign.cancel(event.sender)
    } catch {
      // nothing to end
    }
    return null
  })

  // Settings slice 2: Settings live on This Mac's page. The hub's own page, while it is on top, may ask for them
  // once per fresh press (so a page cannot keep the person on Settings); main then does what Settings… does.
  // `openSettings()` answers false when there is no window to bring forward.
  ipcMain.handle(DESK_CHANNELS.openSettings, (event, ...args) => {
    if (args.length !== 0) return { ok: false, reason: 'bad_request' }
    try {
      const view = hubView()
      if (view === null || typeof openSettings !== 'function' || view.trusts(event) !== 'hub' || view.current() === null) return { ok: false, reason: 'unavailable' }
      if (view.takeGesture(event) === null) return { ok: false, reason: 'no_gesture' }
      return openSettings() === true ? { ok: true } : { ok: false, reason: 'unavailable' }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  // Settings slice 2: this Mac's six view preferences, one way. The owned local page reports them (each value
  // checked against its list here); main keeps the last good set in memory only; the hub's own page reads a fresh
  // copy and hears, with nothing in the message, when one changed. No channel lets the hub's page write them.
  let preferences = null
  owned(CONNECT_CHANNELS.viewPreferences, viewPreferencesInput, (_controller, input) => {
    const changed = preferences === null || Object.keys(input).some((key) => preferences[key] !== input[key])
    preferences = input
    if (changed) {
      try {
        hubView()?.preferencesChanged?.()
      } catch {
        // a page that is going away reads them when it loads
      }
    }
    return { ok: true }
  })
  const preferencesFor = (event, args) => {
    try {
      const view = hubView()
      return args.length === 0 && preferences !== null && view !== null && view.trusts(event) === 'hub' ? { ...preferences } : null
    } catch {
      return null
    }
  }
  ipcMain.handle(DESK_CHANNELS.preferences, (event, ...args) => preferencesFor(event, args))
  // synchronous, for the preload to seed the page's storage before the page's scripts read it: always answered
  ipcMain.on(DESK_CHANNELS.preferencesSeed, (event, ...args) => {
    event.returnValue = preferencesFor(event, args)
  })

  ipcMain.handle(DESK_CHANNELS.connection, (event, ...args) => {
    const view = hubView()
    const controller = connect()
    if (args.length !== 0 || view === null || controller === null || view.trusts(event) === null) return { ...UNAVAILABLE }
    return deskConnection(controller.connection()) ?? { ...UNAVAILABLE }
  })
  ipcMain.handle(DESK_CHANNELS.retry, async (event, ...args) => {
    const view = hubView()
    if (args.length !== 0 || view === null || view.trusts(event) !== 'offline') return { ok: false }
    const result = await view.retry()
    return { ok: result?.ok === true }
  })
}

module.exports = {
  ALL_DESK_CHANNELS,
  CONNECT_CHANNELS,
  DESK_CHANNELS,
  HUB_STRIP_HEIGHT,
  INPUT_WINDOW_MS,
  RESTORE_WINDOW_MS,
  allLandHash,
  insetFor,
  allowNavigation,
  allowPermission,
  createHubView,
  deskConnection,
  hubMenuItems,
  mayOpenExternally,
  openSettings,
  partitionFor,
  pressStart,
  registerHubIpc,
  sendHeaders,
  trustedDeskSender,
  watchOnline,
  windowTitle,
  zoomMenuItems,
}
