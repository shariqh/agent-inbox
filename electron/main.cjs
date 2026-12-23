// Electron main process for the agent-inbox viewer (GitHub issue #11).
//
// This file is CommonJS (.cjs) on purpose: the repo is "type":"module" (TS ESM),
// and keeping the Electron main process in CJS avoids ESM/Electron loader friction.
//
// Behavior:
//   1. If a hardened viewer is already listening on
//      http://127.0.0.1:<AGENT_INBOX_PORT|4319, or 4392 unpackaged>, reuse it (never start a second
//      one, never kill it on quit). We re-probe before committing (a dying viewer
//      can answer one probe then vanish), and once reusing we watch it and start
//      our own server if it disappears (#23).
//   2. Otherwise run dist/viewer-server.js IN THIS PROCESS (Electron's bundled
//      Node) — this is what makes the packaged .app self-contained. It requires
//      better-sqlite3 built for Electron's ABI (the package script does this).
//   3. Dev fallback: if the in-process import fails (repo node_modules are built
//      for system Node 24, not Electron), spawn `node dist/viewer-server.js` as
//      before and kill that child on quit — only because we own it.
//   4. Open a BrowserWindow on the viewer URL once the server responds.

const {
  app, BrowserWindow, WebContentsView, dialog, ipcMain, Menu, Notification, nativeTheme, net, powerMonitor, safeStorage, screen, session, shell,
  webContents,
} = require('electron')
const { execFile, spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } = require('node:fs')
const os = require('node:os')
const http = require('node:http')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { classifyReuse, viewerPort, watchUpstream } = require('./reuse.cjs')
const { loadViewer, reloadViewer } = require('./viewer-navigation.cjs')
const { isTrustedLinkSender, isViewerUrl, openHubCopy, openLinkRequest, openWebLink } = require('./link-open.cjs')
const { createLinkPreferences, createLinkSettings } = require('./link-preferences.cjs')
const {
  canRunSetup, createInstallBinding, createInstallGate, driverRuntime, installerRepoRoot, runAgentInstall, runtimeKey,
  selectRuntimePayload, setupRuntimeRoot,
} = require('./setup-runner.cjs')
const { createSessionLaunchSettings } = require('./session-launch.cjs')
const { createLaunchKeys } = require('./launch-key.cjs')
const { captureShellEnv } = require('./shell-env.cjs')
const { runWorktreeCommand, startDriver } = require('./driver-process.cjs')
const { createLaunchController, quitChoice, runningAtQuit } = require('./launch-controller.cjs')
const { registerLaunchIpc } = require('./launch-ipc.cjs')
const { createMeshBridge, registerMeshIpc } = require('./mesh-process.cjs')
const { createChatResume, registerChatResumeIpc } = require('./chat-resume.cjs')
const { createRemoteConnect } = require('./remote-connect.cjs')
const { helpMenuTemplate, viewMenuTemplate } = require('./help-menu.cjs')
const { CONNECT_CHANNELS, allLandHash, createHubView, hubMenuItems, openSettings, registerHubIpc, watchOnline, windowTitle, zoomMenuItems } = require('./hub-view.cjs')
const { createDeskOpen, deskConfirmation } = require('./desk-open.cjs')
const { createHubUpdate } = require('./hub-update.cjs')
const { createHubShared } = require('./hub-shared.cjs')
const { createHubFiles, scheduleCopySweep } = require('./hub-files.cjs')
const { createSharedSocket } = require('./shared-socket.cjs')
const { createSharedAsksWatch } = require('./shared-asks-watch.cjs')
const { MANUAL_RELEASES_URL, createUpdateController, reviewReleaseOffered } = require('./update-controller.cjs')
const { createUpdateDownloader } = require('./update-download.cjs')
const { createInstallAttemptStore } = require('./update-install.cjs')
const { bundlePathFromExecPath, createMacInstaller } = require('./update-install-macos.cjs')
const { createAppImageInstaller } = require('./update-install-appimage.cjs')
const { checkForUpdate, runsFromAppImage } = require('./update-fetch.cjs')
const { createUpdatePreferences, createUpdateTrustState } = require('./update-preferences.cjs')
const { loadUpdateRegistry } = require('./update-trust.cjs')
const { syncSpellcheckLanguages } = require('./spellcheck-languages.cjs')
const { runOutcome } = require('./terminal-launch.cjs')
const { defaultWindowSize } = require('./window-size.cjs')
const { quitWhenRestartManagerAsks, setWindowsAppIdentity } = require('./windows-app.cjs')
const { createNotificationRetainer, runWakeAdapter, wakeAdapterFromEnv, wakeAdapterPayload } = require('./reply-watch.cjs')
const { badgeTotal, createAttentionWatch, createLostHubNotice, hubLive, viewerOf, waitingHubFetch } = require('./attention-watch.cjs')
const { createPacedPoll } = require('./poll-pace.cjs')
const { VAULT_KEY, createSharedHandOver } = require('./shared-vault.cjs')
const { ALL_CHANNEL_KEY, createAllChannel } = require('./all-channel.cjs')
const { appClient } = require('./google-client.cjs')
const { createSignIn, startTestDoor, testOriginFor } = require('./sign-in.cjs')
const { createPressGate, createRelayClient, createRelayKeys, createRelaySettings, registerRelayIpc, CHANNELS: RELAY_CHANNELS } = require('./relay-client.cjs')

// Windows (#87): the per-user MSI's Start-menu shortcut carries this app's
// AppUserModelID and toast activator CLSID; claim them before any window or
// notification exists (windows-app.cjs).
try {
  setWindowsAppIdentity({ app, platform: process.platform })
} catch (err) {
  console.error(`[agent-inbox] could not set the Windows app identity: ${err.message}`)
}

const PORT = viewerPort({ isPackaged: app.isPackaged, env: process.env })
// The viewer reads the same variable, in process or spawned, so a checkout build's lands on 4392 too.
if (!app.isPackaged) process.env.AGENT_INBOX_PORT ??= String(PORT)
const VIEWER_HOST = '127.0.0.1'
const URL_BASE = `http://${VIEWER_HOST}:${PORT}/`
const BOUNDARY_HEADER = 'x-agent-inbox-local-boundary'
const BOUNDARY_VERSION = 'loopback-v1'
const OWNER_TOKEN = randomBytes(32).toString('hex')
// the shared location's gate secret: only the app's own window may drive its sign-in. Handed to the
// in-process viewer with the vault; never served over HTTP, logged or written to disk
const SHARED_GATE = randomBytes(32).toString('hex')
// #787 All view: true once the viewer runs in this process (startInProcess). Only that viewer gets the
// channel to the hub, so a spawned or reused viewer reports All as not available
let viewerInProcess = false
const allChannel = createAllChannel({ inProcess: () => viewerInProcess && spawnedViewer === null })
const REPO_ROOT = path.resolve(__dirname, '..')
const updateKeyRegistry = loadUpdateRegistry({
  registryPath: path.join(REPO_ROOT, 'release', 'update-keys.json'),
})
const UPDATE_PLATFORMS = new Set(['darwin', 'linux'])
const UPDATE_ARCHITECTURES = new Set(['x64', 'arm64'])
const updateFeatureAvailable = (
  app.isPackaged &&
  updateKeyRegistry !== null &&
  UPDATE_PLATFORMS.has(process.platform) &&
  UPDATE_ARCHITECTURES.has(process.arch)
)
const notificationRetainer = createNotificationRetainer()
const wakeAdapter = wakeAdapterFromEnv(process.env)
const THEME_SOURCE_VALUES = new Set(['light', 'dark', 'system'])
const THEME_BACKGROUND_COLORS = {
  light: '#efefef',
  dark: '#181818',
}
let setupInstallEnabled = false
let setupInstallWebContentsId = null
// Grants the window Setup and update installs (#216); created with the window.
let installBinding = null
// The one Setup install in flight, and whether the app has begun to quit
// (#205 review): see beginAppQuit().
const installGate = createInstallGate()
// Issue #74: which exact runtime payload (if any) this release build selected
// for this host, computed once ownership of the viewer is proven. Stays at
// its unresolved default for a dev/legacy checkout — installerRepoRoot alone
// still gates that path, exactly as before.
let runtimeSelection = { ok: false, reason: 'unresolved', key: runtimeKey(process.platform, process.arch) }
let themeWindow = null
let themeWindowWebContentsId = null
// The one viewer window whose top frame may ask main to open a link (#300).
let linkWindow = null
// That window's id while it shows the viewer this app started and proved it
// owns (#300): only then may a link open, reveal or preview a local file. Held
// by the window's binding (#216), so a reload revokes it until the re-proof.
let fileLinkWebContentsId = null
let updateWindow = null
let updateController = null
// True only once waitForOwnership() proved the viewer is the one this app
// started; a reused or failed-over viewer never gets in-app update installs.
let viewerOwned = false
let updateInstallWebContentsId = null
// Driven sessions (#412 step 3): the switch's value as main last read or wrote
// it, and the window holding the `launch` grant (the owned viewer with the
// switch on, re-proved after every load like `files`).
let launchEnabled = false
let launchWebContentsId = null
let launchQuitAsked = false
// The mesh bridge (agent setup in the app, step 2a): the window holding it, which is the owned
// viewer's window as for local files, set only by the binding and dropped when a quit begins.
let meshWebContentsId = null
let updateRestartRequested = false
let quitAfterUpdateInstall = false

function isTrustedThemeSender(senderUrl) {
  try {
    return new URL(senderUrl).origin === new URL(URL_BASE).origin
  } catch {
    return false
  }
}

function isTrustedUpdateSender(senderUrl, sender) {
  if (!updateFeatureAvailable || !updateWindow || updateWindow.isDestroyed()) return false
  if (updateWindow.webContents.isDestroyed() || sender !== updateWindow.webContents) return false
  try {
    return new URL(senderUrl).origin === new URL(URL_BASE).origin
  } catch {
    return false
  }
}

// Whether the install IPC would accept the update window right now (#216), so
// Settings never offers an Install and restart that main would refuse. The
// IPC handler still checks the binding itself.
function updateInstallPermitted() {
  return !installGate.quitting() &&
    updateWindow !== null &&
    !updateWindow.isDestroyed() &&
    !updateWindow.webContents.isDestroyed() &&
    updateInstallWebContentsId === updateWindow.webContents.id
}

function unavailableUpdateState() {
  return {
    status: 'unsupported',
    currentVersion: app.getVersion(),
    automaticChecks: false,
    checkedAt: null,
    message: 'Updates are not available for this app build.',
  }
}

function sendUpdateState(state) {
  // #637: a paired Mac sees the change too (electron/remote-update.cjs reads the controller itself)
  remoteUpdate?.changed()
  if (!updateWindow || updateWindow.isDestroyed() || updateWindow.webContents.isDestroyed()) return
  updateWindow.webContents.send('agent-inbox:update-state-changed', state)
}

function validateReleaseUrl(value, version) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    return null
  }
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port !== '' ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.hash !== '' ||
      url.pathname !== `/shariqh/agent-inbox/releases/tag/v${version}`
    ) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}

function openUpdatesWindow(win) {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return
  // Settings → Updates is on This Mac's page: it comes forward over the hub view (#617 PR 3b), and
  // hears whether the hub was on top, so closing Settings shows the hub again (as showSettings)
  openSettings(hubView, (fromHub) => {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    win.webContents.send('agent-inbox:open-updates', fromHub)
  })
}

ipcMain.handle('agent-inbox:update-state', (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) {
    return unavailableUpdateState()
  }
  return updateController?.getState() ?? unavailableUpdateState()
})

ipcMain.handle('agent-inbox:update-check', (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) {
    return unavailableUpdateState()
  }
  return updateController?.checkNow() ?? unavailableUpdateState()
})

ipcMain.handle('agent-inbox:update-automatic', (event, enabled, ...args) => {
  if (
    args.length !== 0 ||
    typeof enabled !== 'boolean' ||
    !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)
  ) {
    return false
  }
  return updateController?.setAutomaticChecks(enabled) ?? false
})

// User-initiated only. The renderer names nothing: main downloads the artifact
// the signed manifest pinned, and progress arrives as state-changed events.
ipcMain.handle('agent-inbox:update-download', (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) {
    return unavailableUpdateState()
  }
  if (!updateController) return unavailableUpdateState()
  updateController.downloadNow().catch(() => {})
  return updateController.getState()
})

ipcMain.handle('agent-inbox:update-download-cancel', (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) {
    return unavailableUpdateState()
  }
  return updateController?.cancelDownload() ?? unavailableUpdateState()
})

// User-initiated only, and only from the window bound to a viewer this app
// started and owns: at its first navigation, or again once a later load has
// re-proven it (#216). The renderer names nothing: main installs the verified
// download behind the current offer, and progress arrives as state-changed
// events.
ipcMain.handle('agent-inbox:update-install', (event, ...args) => {
  const senderUrl = event.senderFrame?.url ?? ''
  if (args.length !== 0 || !isTrustedUpdateSender(senderUrl, event.sender)) {
    return unavailableUpdateState()
  }
  if (!updateController) return unavailableUpdateState()
  // Once the app has begun to quit, no update install starts (#205).
  if (installGate.quitting()) return updateController.getState()
  if (!canRunSetup(senderUrl, URL_BASE, event.sender.id, updateInstallWebContentsId)) {
    return updateController.refuseInstall('Restart Agent Inbox to install this update.')
  }
  updateController.installNow().catch(() => {})
  return updateController.getState()
})

// Settings offers Restart Agent Inbox only for a verified download this window
// may not install (#216), and main accepts the request only in exactly that
// state. No other state or page can quit the app or relaunch it in a loop
// through this, and it never cancels a running Setup (#205), which the update
// install path refuses too. macOS only: an AppImage relaunched by Electron would
// start from the image's mount, which is gone once the app exits, so there
// Settings asks to quit and reopen instead.
ipcMain.handle('agent-inbox:update-restart', (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) return false
  if (process.platform !== 'darwin' || !viewerOwned || !updateController) return false
  if (installGate.quitting() || installGate.running() || updateController.isInstalling()) return false
  const state = updateController.getState()
  const offered = (state.status === 'verified' || state.status === 'install-failed') && state.available?.installable === true
  if (!offered || updateInstallPermitted()) return false
  restartToInstallUpdate()
  return true
})

ipcMain.handle('agent-inbox:update-open-release', async (event, ...args) => {
  if (args.length !== 0 || !isTrustedUpdateSender(event.senderFrame?.url ?? '', event.sender)) return false
  const state = updateController?.getState()
  // Settings shows no Review release for a release this Intel Mac can't run (#343).
  if (!reviewReleaseOffered(state)) return false
  const verifiedUrl = state?.available
    ? validateReleaseUrl(state.available.releaseUrl, state.available.version)
    : null
  const releaseUrl = verifiedUrl ?? MANUAL_RELEASES_URL
  await shell.openExternal(releaseUrl)
  return true
})

// Every path that ends the app calls this FIRST — `before-quit` below, and any
// other quit or restart path (an update restart included) — and waits for the
// promise it returns before the app exits. From then on Setup starts nothing:
// an install started mid-shutdown can be killed halfway through replacing a
// registration (#205 review). It takes Setup and update installs away from the
// window (the update controller also checks installGate.quitting()) and cancels
// the Setup install already running; the promise settles once nothing runs.
function beginAppQuit() {
  setupInstallWebContentsId = null
  updateInstallWebContentsId = null
  // the launch gate (#412 step 3): nothing starts once a quit has begun
  launchWebContentsId = null
  launchController?.beginQuit()
  // the mesh bridge (step 2a): nothing starts, its run in flight is stopped and waited for too
  meshWebContentsId = null
  const meshStopping = meshBridge.beginQuit()
  const setupStopping = installGate.beginQuit()
  return setupStopping && meshStopping ? Promise.all([setupStopping, meshStopping]).then(() => undefined) : setupStopping ?? meshStopping
}

// Asked once per page load and again when Settings opens. A reload's re-proof
// may still be running (#216): answer once it has settled, so a reloaded window
// is not left with copy-only Setup.
ipcMain.handle('agent-inbox:install-available', async (event) => {
  await installBinding?.settled()
  return !installGate.quitting() &&
    setupInstallEnabled &&
    canRunSetup(event.senderFrame?.url ?? '', URL_BASE, event.sender.id, setupInstallWebContentsId)
})

ipcMain.handle('agent-inbox:install', async (event, target) => {
  if (installGate.quitting()) {
    return { ok: false, exitCode: null, output: 'Agent Inbox is quitting, so setup did not start.', target, timedOut: false, cancelled: true }
  }
  const senderUrl = event.senderFrame?.url ?? ''
  if (!setupInstallEnabled ||
      !canRunSetup(senderUrl, URL_BASE, event.sender.id, setupInstallWebContentsId)) {
    return { ok: false, exitCode: null, output: 'One-click setup is unavailable for this viewer.', target, timedOut: false }
  }
  // Issue #74: a release build's installer script lives INSIDE the exact,
  // digest-verified runtime payload DIRECTORY selectRuntimePayload resolved —
  // never installerRepoRoot(REPO_ROOT), which only ever finds a builder's own
  // checkout. A dev/legacy checkout (no runtimePayloads at all) is unaffected
  // and keeps looking for scripts/install-agents.sh via installerRepoRoot.
  const isReleaseBuild = runtimeSelection.reason !== 'no-release-payloads'
  const repoRoot = isReleaseBuild
    ? (runtimeSelection.ok ? runtimeSelection.path : null)
    : installerRepoRoot(REPO_ROOT)
  if (!repoRoot) {
    return { ok: false, exitCode: null, output: 'The agent-inbox checkout or installer could not be found.', target, timedOut: false }
  }
  // An app update and agent Setup never run together. Nothing awaits between
  // this check and installGate.run(), so neither can start in the gap.
  // `cancelled` stops a multi-host Setup run here, as a quit does, rather than
  // reporting every remaining host as refused.
  if (updateController?.isInstalling()) {
    return { ok: false, exitCode: null, output: 'An Agent Inbox update is being installed. Try again after it restarts.', target, timedOut: false, cancelled: true }
  }
  // Release builds (issue #74) pass the exact, digest-verified runtime payload
  // through so the installer stages a portable runtime instead of assuming a
  // source checkout; dev/legacy builds pass none and keep today's invocation.
  const started = installGate.run((onCancel) => runAgentInstall({
    repoRoot,
    target,
    runtimePayload: runtimeSelection.ok
      ? {
          key: runtimeSelection.key,
          path: runtimeSelection.path,
          digest: runtimeSelection.digest,
          packageVersion: runtimeSelection.packageVersion,
        }
      : null,
    onCancel,
  }))
  if (started.refused === 'quitting') {
    return { ok: false, exitCode: null, output: 'Agent Inbox is quitting, so setup did not start.', target, timedOut: false, cancelled: true }
  }
  if (started.refused) {
    return { ok: false, exitCode: null, output: 'Agent setup is already running.', target, timedOut: false }
  }
  return await started.promise
})

// Issue #300: the viewer asks, main decides. Only the viewer window's own top
// frame on the viewer origin may ask (see isTrustedLinkSender), with exactly one
// request; link-open.cjs re-validates it and opens a web link, opens a common
// document type with its default app or the app a Settings → Links rule names,
// or only reveals anything else. A local file is opened, revealed or previewed
// only while that window shows the viewer this app started and proved it owns
// (fileLinkWebContentsId, re-proved after every load as installs are), and only
// that viewer may read or change Settings → Links; a reused viewer's page can
// still open web links.
const linkSender = (event) => isTrustedLinkSender({ sender: event.sender, senderFrame: event.senderFrame, window: linkWindow, viewerUrl: URL_BASE })
const linkFilesPermitted = (event) => fileLinkWebContentsId !== null && event.sender.id === fileLinkWebContentsId
// The shared location's gate secret, to ONE place: the window's main frame on the local viewer's origin,
// while it shows the viewer this app started and owns. Nothing to the other Mac's view, a child frame,
// another origin or a reused viewer. The page keeps it in memory and sends it only on the four routes.
ipcMain.handle('agent-inbox:shared-gate', async (event, ...args) => {
  if (args.length !== 0) return null
  await installBinding?.settled()
  return linkSender(event) && linkFilesPermitted(event) ? SHARED_GATE : null
})

// Settings → Links (part 2): main's own file, read on each open, so a change
// applies to the next click. An unreadable file means the system defaults.
let linkPreferences = null
const linkPrefs = () => (linkPreferences ??= createLinkPreferences({ app }))
const linkRules = () => linkPrefs().read().catch(() => null)
const linkOpening = { platform: process.platform, spawnImpl: spawn }

ipcMain.handle('agent-inbox:open-link', async (event, request, ...args) => {
  if (args.length !== 0 || !linkSender(event)) return { ok: false, reason: 'unavailable' }
  // #787: while the window shows All, a local file request must name This Mac (electron/link-open.cjs)
  return openLinkRequest(request, {
    shell, homeDir: app.getPath('home'), filesPermitted: linkFilesPermitted(event), rules: await linkRules(), ...linkOpening, all: hubView?.mode() === 'all',
  })
})

// Whether this page may open local files, asked once per page load and again
// when Settings opens, as Setup's is: a reload's re-proof may still be running,
// so this answers once it has settled.
ipcMain.handle('agent-inbox:link-files-available', async (event, ...args) => {
  if (args.length !== 0) return false
  await installBinding?.settled()
  return linkSender(event) && linkFilesPermitted(event)
})

// The renderer names a rule and a handler, never an app: an app comes only from
// this native picker, limited to .app bundles, and is checked again before it
// is saved (link-preferences.cjs).
let linkSettings = null
const linkSettingsFor = () => (linkSettings ??= createLinkSettings({
  preferences: linkPrefs(),
  platform: process.platform,
  chooseApp: async () => {
    const options = {
      title: 'Choose an app', buttonLabel: 'Choose', defaultPath: '/Applications',
      properties: ['openFile'], filters: [{ name: 'Applications', extensions: ['app'] }],
    }
    const result = linkWindow && !linkWindow.isDestroyed()
      ? await dialog.showOpenDialog(linkWindow, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths
  },
}))

// Like local files, these rules are only for the viewer this app started and
// owns: any other page gets an empty view saying so, and changes nothing.
function handleLinkSettings(channel, arity, call) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (args.length !== arity) return { available: false, rules: [] }
    await installBinding?.settled()
    if (!linkSender(event)) return { available: false, rules: [] }
    if (!linkFilesPermitted(event)) return { available: false, rules: [], error: 'unowned' }
    return call(linkSettingsFor(), ...args)
  })
}
handleLinkSettings('agent-inbox:link-settings', 0, (settings) => settings.view())
handleLinkSettings('agent-inbox:link-settings-set', 2, (settings, ruleId, handler) => settings.setHandler(ruleId, handler))
handleLinkSettings('agent-inbox:link-settings-choose-app', 1, (settings, ruleId) => settings.chooseApp(ruleId))
handleLinkSettings('agent-inbox:link-settings-add-type', 1, (settings, extension) => settings.addType(extension))
handleLinkSettings('agent-inbox:link-settings-remove-type', 1, (settings, ruleId) => settings.removeType(ruleId))
// #586: which terminal the launchers open; the renderer names an id off a fixed list, which is checked again here
handleLinkSettings('agent-inbox:terminal-setting', 0, (settings) => settings.terminal())
handleLinkSettings('agent-inbox:terminal-setting-set', 1, (settings, id) => settings.setTerminal(id))

ipcMain.handle('agent-inbox:set-theme-preference', (event, preference) => {
  const senderUrl = event.senderFrame?.url ?? ''
  if (!THEME_SOURCE_VALUES.has(preference) ||
      event.sender.id !== themeWindowWebContentsId ||
      !isTrustedThemeSender(senderUrl)) {
    return false
  }
  nativeTheme.themeSource = preference
  syncThemeChrome()
  if (themeWindow && !themeWindow.isDestroyed()) themeWindow.show()
  return true
})

// The shared location's browser sign-in (electron/sign-in.cjs): the page begins a wait in the press,
// main opens Google's sign-in address, and macOS hands back the client's redirect link (open-url, below).
// This window's page has the gate secret's guard; the other Mac's page (registerHubIpc) needs a fresh
// press to begin. The browser opens through the app's web-link opener, so Settings → Links holds; with
// the test switch (an unpackaged app only) the stand-in's address gets one plain GET instead, and the
// link comes back through the test door. The client is the one the viewer signs in with: a packaged
// macOS app's own ID, or the test switch's made-up one (electron/google-client.cjs appClient).
const signInTestOrigin = testOriginFor({ packaged: app.isPackaged, env: process.env })
const signIn = createSignIn({
  client: appClient({ packaged: app.isPackaged, platform: process.platform, env: process.env }),
  openWebLink: (url) => openWebLink(url, shell, { readRules: linkRules, ...linkOpening }),
  testOrigin: signInTestOrigin,
  log: (line) => console.log(line),
  focus: () => { if (linkWindow) bringWindowForward(linkWindow) },
})
// macOS delivers the redirect link here, also when the link launches the app; any other link with the
// scheme changes nothing (signIn.link logs the outcome word only)
app.on('open-url', (event, url) => {
  event.preventDefault()
  signIn.link(url)
})
// an unpackaged app in test mode only: the stand-in cannot follow the link, so the picture rig POSTs it
// here (the port is printed in the log); a packaged app has no test origin, and no door
startTestDoor({ testOrigin: signInTestOrigin, deliver: (link) => signIn.link(link), log: (line) => console.log(line) })
const signInPermitted = async (event) => {
  await installBinding?.settled()
  return linkSender(event) && linkFilesPermitted(event)
}
ipcMain.handle('agent-inbox:shared-sign-in-begin', async (event, ...args) => {
  if (args.length !== 0 || !(await signInPermitted(event))) return false
  return signIn.begin(event.sender)
})
ipcMain.handle('agent-inbox:shared-sign-in-open', async (event, ...args) => {
  if (args.length !== 1 || typeof args[0] !== 'string') return { problem: 'bad_url' }
  if (!(await signInPermitted(event))) return { problem: 'no_wait' }
  return signIn.open(event.sender, args[0])
})
ipcMain.handle('agent-inbox:shared-sign-in-cancel', async (event, ...args) => {
  if (args.length === 0 && (await signInPermitted(event))) signIn.cancel(event.sender)
  return null
})

// ── driven sessions (#412 step 3) ───────────────────────────────────────────
// Main alone starts a driven session, after a native confirmation it builds
// itself, and signs approvals with a key safeStorage keeps. It reaches the hub
// through the viewer's own routes, as notification answers do. Off by default:
// with the switch off nothing here captures an env, resolves a runtime or
// spawns anything (design §9 e).
// made on first use, as the link preferences are
let launchSettingsStore = null
const launchSettings = () => (launchSettingsStore ??= createSessionLaunchSettings({ app }))
let launchController = null

function launchHubPath() {
  const configured = process.env.AGENT_INBOX_DB
  return configured && path.isAbsolute(configured) ? configured : path.join(app.getPath('home'), '.agent-inbox', 'inbox.db')
}

// the driver's own environment: just enough to run; the session's comes from the capture
function launchDriverEnv() {
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  for (const name of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG']) if (process.env[name]) env[name] = process.env[name]
  const root = process.env.AGENT_INBOX_RUNTIME_ROOT
  if (root && path.isAbsolute(root)) env.AGENT_INBOX_RUNTIME_ROOT = root
  return env
}

function launchDriverRuntime() {
  if (runtimeSelection.reason === 'no-release-payloads') {
    const node = process.env.npm_node_execpath
    const entry = path.join(REPO_ROOT, 'dist', 'driver-cli.js')
    return node && path.isAbsolute(node) && existsSync(entry)
      ? { node, entry }
      : { error: 'A checkout runs sessions from its own build: npm run build, then npm run electron.' }
  }
  // the installed runtime first; on macOS, this app's own verified payload when none is installed (#435)
  return driverRuntime({ runtimeRoot: setupRuntimeRoot(process.env), selection: runtimeSelection })
}

const launchViewer = {
  async getJson(route) {
    try {
      const response = await fetch(`${URL_BASE}${route.slice(1)}`, { signal: AbortSignal.timeout(5000) })
      return response.ok ? await response.json() : null
    } catch {
      return null
    }
  },
  async postJson(route, body) {
    try {
      const response = await fetch(`${URL_BASE}${route.slice(1)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: new URL(URL_BASE).origin },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(5000),
      })
      return response.ok ? await response.json() : null
    } catch {
      return null
    }
  },
}

// A process's start as the driver recorded it (scripts/runtime-pins.mjs on macOS)
function launchProcessStart(pid) {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-o', 'pid=,lstart=', '-p', String(pid)], {
      env: { PATH: '/usr/bin:/bin', TZ: 'UTC', LC_ALL: 'C' }, timeout: 5000,
    }, (error, stdout) => {
      const match = error ? null : /^\s*(\d+)\s+(\S.*\S)\s*$/m.exec(String(stdout))
      resolve(match && Number(match[1]) === pid ? `darwin:${match[2].replace(/\s+/g, ' ')}` : null)
    })
  })
}

// #586: the one runner for terminal-launch.cjs's argv, shared by the launchers and Resume a chat
function runTerminalCommand(command) {
  return new Promise((resolve) => {
    execFile(command.file, command.args, { env: { PATH: '/usr/bin:/bin' }, timeout: 10_000 }, (error) => resolve(runOutcome(error)))
  })
}

function launchControllerFor() {
  if (launchController) return launchController
  const owner = () => (linkWindow && !linkWindow.isDestroyed() ? linkWindow : undefined)
  launchController = createLaunchController({
    platform: process.platform,
    isEnabled: () => launchEnabled,
    keys: createLaunchKeys({ safeStorage, filePath: path.join(app.getPath('userData'), 'launch-master-key') }),
    viewer: launchViewer,
    captureEnv: (cwd) => {
      const shellPath = os.userInfo().shell || process.env.SHELL
      return captureShellEnv({
        shell: shellPath, cwd, spawnImpl: spawn,
        baseEnv: { ...launchDriverEnv(), SHELL: shellPath ?? '', TERM: 'dumb' },
      })
    },
    confirm: async (text) => {
      const options = { type: 'warning', message: text.message, detail: text.detail, buttons: text.buttons, defaultId: 1, cancelId: 1, noLink: true }
      const { response } = owner() ? await dialog.showMessageBox(owner(), options) : await dialog.showMessageBox(options)
      return response === 0
    },
    chooseFolder: async () => {
      const options = { title: 'Choose the folder for the session', buttonLabel: 'Choose', properties: ['openDirectory'] }
      const result = owner() ? await dialog.showOpenDialog(owner(), options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    // #432: where session worktrees go, read only with the switch on
    worktreeSettings: {
      read: () => launchSettings().readWorktreeRoot(),
      write: (root) => launchSettings().setWorktreeRoot(root),
    },
    // #432 PR 5: a start's phase, to the window holding the launch grant only, and how long each took
    progress: (phase, launch, startId) => {
      const target = launchWebContentsId === null ? null : BrowserWindow.getAllWindows().map((win) => win.webContents).find((wc) => wc.id === launchWebContentsId)
      if (target && !target.isDestroyed()) target.send('agent-inbox:launch-progress', phase, launch, startId)
    },
    log: (line) => console.log(`[agent-inbox] ${line}`),
    // #432 §5: the cap on sessions at once, read only with the switch on
    sessionCap: {
      read: () => launchSettings().readMaxDrivers(),
      write: (cap) => launchSettings().setMaxDrivers(cap),
    },
    // #432 §5: `driver-cli.js worktree inspect|remove`, from the same verified runtime
    runWorktree: (args) => runWorktreeCommand({ ...args, spawnImpl: spawn }),
    // Remove worktree's three-way choice: the index of the button, Cancel by default
    ask: async (text) => {
      const cancel = text.buttons.length - 1
      const options = { type: 'warning', message: text.message, detail: text.detail, buttons: text.buttons, defaultId: cancel, cancelId: cancel, noLink: true }
      const { response } = owner() ? await dialog.showMessageBox(owner(), options) : await dialog.showMessageBox(options)
      return response
    },
    // #432 §6: a terminal at the worktree, argv only; step 5: a terminal running a Take over script.
    // #586: which one is Settings → Terminal, read and checked on every use; terminal-launch.cjs builds
    // the argv, and a run says whether the app was missing or the open was killed by the timeout
    terminal: {
      read: () => linkPrefs().readTerminal(),
      run: runTerminalCommand,
    },
    // step 5: the Take over script, 0700 in the launch's 0700 log folder, by temp file and rename
    writeScript: (file, text) => {
      try {
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        const temp = `${file}.${process.pid}.tmp`
        writeFileSync(temp, text, { mode: 0o700 })
        chmodSync(temp, 0o700)
        renameSync(temp, file)
        return true
      } catch {
        return false
      }
    },
    chooseWorktreeFolder: async () => {
      const options = { title: 'Choose the folder for session worktrees', buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'] }
      const result = owner() ? await dialog.showOpenDialog(owner(), options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    driverRuntime: launchDriverRuntime,
    startDriver: (args) => startDriver({ ...args, spawnImpl: spawn }),
    hubPath: launchHubPath(),
    driverEnv: launchDriverEnv(),
    randomUUID,
    realDirectory: (folder) => {
      try {
        // the on-disk letter case: Node's realpathSync keeps the case it was given (#432 review)
        const real = realpathSync.native(folder)
        return statSync(real).isDirectory() ? real : null
      } catch {
        return null
      }
    },
    processStart: launchProcessStart,
    kill: (pid, signal) => process.kill(pid, signal),
    // #586 phase 2: Continue here… checks that the shell's COPILOT_HOME is <home>/.copilot, the index's
    homeDir: app.getPath('home'),
  })
  if (installGate.quitting()) launchController.beginQuit()
  return launchController
}

registerLaunchIpc({
  ipcMain,
  controller: launchControllerFor,
  settings: { setEnabled: (enabled) => launchSettings().setEnabled(enabled) },
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isOwned: (event) => linkSender(event) && linkFilesPermitted(event),
  isGranted: (event) => linkSender(event) && launchWebContentsId !== null && event.sender.id === launchWebContentsId,
  onEnabled: (enabled) => {
    launchEnabled = enabled
    installBinding?.refresh()
  },
})

// #586 PR 3: Resume a chat in Terminal. The page sends { tool, id }; main reads the folder from the
// index through the viewer, as the launchers reach the hub. The owned viewer on macOS only, and no
// driven-sessions switch: it opens the person's own terminal on the tool's own resume command.
// #586 phase 2: with that switch on, it also refuses a Copilot chat a launch of this app holds.
let chatResume = null
const chatResumeFor = () => (chatResume ??= createChatResume({
  platform: process.platform,
  isQuitting: () => installGate.quitting(),
  viewer: launchViewer,
  isDirectory: (folder) => {
    try {
      return statSync(folder).isDirectory()
    } catch {
      return false
    }
  },
  terminal: { read: () => linkPrefs().readTerminal(), run: runTerminalCommand },
  scriptDir: path.join(path.dirname(launchHubPath()), 'chat-resume'),
  // #586 phase 2: with the driven-sessions switch on, a chat driven here is refused
  isEnabled: () => launchEnabled === true,
  // ...and so is one Continue here… is starting now (no controller made means none is)
  isContinuing: (id) => launchController !== null && launchController.isContinuing(id) === true,
}))
registerChatResumeIpc({
  ipcMain,
  platform: process.platform,
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isOwned: (event) => linkSender(event) && linkFilesPermitted(event),
  chatResume: chatResumeFor,
})

// ── the mesh bridge (agent setup in the app, step 2a) ──────────────────────
// The owned viewer's page asks main to run one operation off a fixed list with the person's own
// mesh command line (electron/mesh-process.cjs): main checks every value, builds the argv itself, and runs
// the node and script the person's shim names, with no shell. A key or token file is chosen in
// this picker, on the window, and the page only ever holds a handle for it. The grant is the
// window's file grant (the owned viewer), revoked with it; one run at a time, of its own gate, and
// none while Setup runs, an update installs or the app quits. Nothing here is logged.
const meshGate = createInstallGate()
const meshBridge = createMeshBridge({
  platform: process.platform,
  env: () => process.env,
  home: () => app.getPath('home'),
  spawnImpl: spawn,
  gate: meshGate,
  choose: async (purpose) => {
    const options = {
      title: purpose === 'key' ? 'Choose the key file' : 'Choose the token file', buttonLabel: 'Choose',
      properties: ['openFile', 'showHiddenFiles'],
    }
    const result = linkWindow && !linkWindow.isDestroyed()
      ? await dialog.showOpenDialog(linkWindow, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0] ?? null
  },
  isQuitting: () => installGate.quitting(),
  isSetupRunning: () => installGate.running(),
  isUpdateInstalling: () => updateController?.isInstalling() === true,
})
registerMeshIpc({
  ipcMain,
  bridge: meshBridge,
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isGranted: (event) => linkSender(event) && meshWebContentsId !== null && event.sender.id === meshWebContentsId,
})

// ── sharing this Inbox with your other Macs (#617, PR 2d) ───────────────────
// One hub controller per run (electron/remote-entry.cjs), made only on macOS for the viewer this
// app started and owns, and started once that viewer is up. Settings → Other devices reaches it
// through electron/remote-entry-ipc.cjs's channels, gated as Settings → Links is. On quit it is
// stopped and its state store waited for, at most 5 seconds.
const { createRemoteEntry } = require('./remote-entry.cjs')
const { createRemoteEntryState } = require('./remote-entry-state.cjs')
const {
  CHANGED: REMOTE_ENTRY_CHANGED, createRemoteEntryPanel, createRemoteNotifier, loginItemFor, registerRemoteEntryIpc, stopRemoteEntry, watchRemoteEntry,
} = require('./remote-entry-ipc.cjs')
let remoteEntry = null
let remotePanel = null
let remoteWatch = null
let remoteEntryQuitting = false
// #637: what a paired Mac may see of this hub's update, and its request to start one, through the
// viewer's remote entry (electron/remote-update.cjs, src/remote-update.ts). Made with the controller.
const { createRemoteUpdateLink } = require('./remote-update.cjs')
let remoteUpdate = null
// #637: true while this Mac's remote entry is on and has a paired device (read from the watch's own
// get() every 5 seconds); the update link reports to the viewer only then
let remoteShared = false
const remoteSharedOf = (view) => view?.enabled === true && Array.isArray(view.devices) && view.devices.length > 0
// the notifications' words: the table Settings → Other devices shows (public/remote-words.js)
const remoteWords = import(pathToFileURL(path.join(REPO_ROOT, 'public', 'remote-words.js')).href)
remoteWords.catch(() => {})

// a bare ping to the viewer window; the page asks for the panel again
function remoteEntryChanged() {
  if (!linkWindow || linkWindow.isDestroyed() || linkWindow.webContents.isDestroyed()) return
  linkWindow.webContents.send(REMOTE_ENTRY_CHANGED)
}

const remoteNotifier = createRemoteNotifier({
  words: remoteWords,
  changed: remoteEntryChanged,
  show: ({ title, body }) => {
    if (!Notification.isSupported()) return
    const note = new Notification({ title, body })
    note.on('click', () => {
      const win = linkWindow
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    notificationRetainer.show(note)
  },
})

registerRemoteEntryIpc({
  ipcMain,
  platform: process.platform,
  panel: () => remotePanel,
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isTrusted: linkSender,
  isOwned: linkFilesPermitted,
})

function startRemoteEntry() {
  if (process.platform !== 'darwin' || !viewerOwned || remoteEntry !== null) return
  remoteEntry = createRemoteEntry({
    isPackaged: app.isPackaged,
    ownerToken: OWNER_TOKEN,
    stateStore: createRemoteEntryState({ app }),
    onStopped: remoteNotifier.onStopped,
    onResumed: remoteNotifier.onResumed,
    onPaired: remoteNotifier.onPaired,
    onOutsideChange: remoteNotifier.onOutsideChange,
  })
  remotePanel = createRemoteEntryPanel({
    controller: remoteEntry, loginItem: loginItemFor({ app, platform: process.platform }), changed: remoteEntryChanged,
    // the owner's own switch: a held or remembered pause is no longer news
    switched: () => remoteNotifier.reset(),
  })
  remoteNotifier.started()
  remoteEntry.start()
  remoteWatch = watchRemoteEntry({
    panel: remotePanel,
    changed: remoteEntryChanged,
    onView: (view) => {
      const was = remoteShared
      remoteShared = remoteSharedOf(view)
      // turning shared on reports at once; turning it off needs nothing: the viewer answers not_ready
      if (remoteShared && !was) remoteUpdate?.changed()
    },
  })
  // #637: the update a paired Mac may start runs this app's own controller, gated as the local install is
  const entry = remoteEntry
  remoteUpdate = createRemoteUpdateLink({
    controller: () => updateController,
    version: app.getVersion(),
    base: URL_BASE,
    ownerToken: OWNER_TOKEN,
    shared: () => remoteShared,
    setupRunning: () => installGate.running(),
    quitting: () => installGate.quitting(),
    deviceLabel: async (id) => (await entry.view()).devices.find((device) => device.id === id)?.label ?? null,
    notify: showRemoteUpdateNotice,
  })
  remoteUpdate.start()
  // the removal hint is read again when the window regains focus (Settings opening asks too)
  const controller = remoteEntry
  linkWindow?.on('focus', () => {
    controller.recheckHint().then(remoteEntryChanged, () => {})
  })
  // a panel drawn as unowned while the controller was not made yet asks again
  remoteEntryChanged()
}

// #637: on the hub, the owner hears that a paired Mac started an update; the label is display text only
function showRemoteUpdateNotice({ label, version }) {
  if (!Notification.isSupported()) return
  const note = new Notification({
    title: 'Agent Inbox is updating',
    body: `${label ?? 'A paired Mac'} started the update to version ${version}. Agent Inbox restarts by itself when it is ready.`,
  })
  note.on('click', () => {
    if (updateWindow) openUpdatesWindow(updateWindow)
  })
  notificationRetainer.show(note)
}

// For before-quit: true when it held this quit to stop the controller first; app.quit() follows.
function quitRemoteEntry(event) {
  if (remoteEntry === null || remoteEntryQuitting) return false
  remoteEntryQuitting = true
  event.preventDefault()
  remoteWatch?.stop()
  remoteUpdate?.stop()
  stopRemoteEntry(remoteEntry).finally(() => app.quit())
  return true
}
// ── end of sharing this Inbox with your other Macs ──────────────────────────

// #617 PR 3b: another Mac's Inbox (the hub) in this window, in its own sealed-off view; the policy
// is electron/hub-view.cjs. macOS only: elsewhere both stay null and every channel answers
// { available: false }. agentInboxConnect is the owned local page's, gated as chat resume is;
// agentInboxDesk answers only the hub view's top frame, and never grants anything above.
let remoteConnect = null
let hubView = null
// #617 PR 4b: Open desk, made on first use once the controller and the view exist (macOS only). It
// reads the hub's activity through the hub fetch, writes its scripts to desk-open/ beside the local
// database (where chat-resume/ is), and opens them with Settings → Terminal's app.
let deskOpen = null
// All view, release 2: the laptop's own window while it shows All, for Open desk and a card's file: its owned
// page (the gate secret's pair), its mode, and its own fresh press (allPressFrom)
const allWindow = () => ({
  owns: (event) => linkSender(event) && linkFilesPermitted(event),
  showsAll: () => hubView?.mode() === 'all',
  takePress: allPressFrom,
})
const deskOpenFor = () => (remoteConnect === null || hubView === null ? null : (deskOpen ??= createDeskOpen({
  platform: process.platform,
  hubView: () => hubView,
  allWindow,
  connection: () => remoteConnect?.connection() ?? null,
  storedHub: () => remoteConnect.storedHub(),
  hubFetch: () => remoteConnect.hubFetch(),
  hubBase: (id) => remoteConnect.hubBase(id),
  scriptDir: path.join(path.dirname(launchHubPath()), 'desk-open'),
  terminal: { read: () => linkPrefs().readTerminal(), run: runTerminalCommand },
  userShell: () => os.userInfo().shell,
  readShells: () => readFileSync('/etc/shells', 'utf8'),
  log: (line) => console.log(`[agent-inbox] ${line}`),
})))
// #637: the hub's update, read and started through the connection's hub fetch only (macOS: made once
// the controller exists)
let hubUpdate = null
const hubUpdateFor = () => (remoteConnect === null ? null : (hubUpdate ??= createHubUpdate({ connect: () => remoteConnect })))
// Settings slice 2: the hub's Google Drive for This Mac's own Settings, through the same hub fetch only; it never sees the gate secret
let hubShared = null
const hubSharedFor = () => (remoteConnect === null ? null : (hubShared ??= createHubShared({ connect: () => remoteConnect, log: (line) => console.log(`[agent-inbox] ${line}`) })))
// #634: a card's file on the hub, made on first use once the controller and the view exist (macOS
// only). It fetches through the connection's hub fetch only, writes private copies to hub-files/ beside
// the local database, and opens a copy with its default app through link-open.cjs's openHubCopy only.
let hubFiles = null
const hubFilesFor = () => {
  if (remoteConnect === null || hubView === null) return null
  const dir = path.join(path.dirname(launchHubPath()), 'hub-files')
  return (hubFiles ??= createHubFiles({
    platform: process.platform,
    hubView: () => hubView,
    allWindow,
    connect: () => remoteConnect,
    dir,
    openCopy: (file) => openHubCopy(file, { dir, shell }),
    log: (line) => console.log(`[agent-inbox] ${line}`),
  }))
}
// Settings slice 2: the window the hub view is in (startRemoteConnect), so the hub's page can ask for Settings…
let remoteWindow = null
registerHubIpc({
  ipcMain,
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isOwned: (event) => linkSender(event) && linkFilesPermitted(event),
  connect: () => remoteConnect,
  hubView: () => hubView,
  deskOpen: deskOpenFor,
  hubUpdate: hubUpdateFor,
  hubShared: hubSharedFor,
  hubFiles: hubFilesFor,
  signIn: () => signIn,
  openSettings: () => {
    const win = remoteWindow
    if (win === null || win.isDestroyed()) return false
    showSettings(win)
    return true
  },
  // shared project (task 3.3): a removed or replaced hub's joins go, and their asks close here (switching
  // to This Mac or losing the link never does this)
  onForget: (id) => { sharedAsksWatch?.forgetHub(id) },
  // All view: a saved or removed Open desk command; the owned page asks again whether Open desk is offered
  onDeskCommand: () => {
    const win = linkWindow
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
    if (fileLinkWebContentsId === win.webContents.id) win.webContents.send(CONNECT_CHANNELS.changed)
  },
  // shared project (task 4.2): the friend's Settings joins one of this Mac's projects to a hub project, or leaves it;
  // main is the only writer of joins
  shared: () => (sharedAsksWatch === null ? null : {
    join: (id, project, hubProject) => sharedAsksWatch?.join(id, project, hubProject) ?? { ok: false, reason: 'unavailable' },
    leave: (project) => leaveSharedProject(project),
    joins: (id) => sharedAsksWatch?.joins(id) ?? [],
  }),
})

// ── remote access through a relay (docs/relay.md) ──────────────────────────
// One client per run, made for the viewer this app started and owns (startRelay). It runs the store's
// three relay operations itself, on its own connection to the hub (src/relay-ops.ts, required from
// dist/ only when first needed: it loads where the viewer runs in this process, as in a packaged app).
// No HTTP route reaches any of it. The relay key lives in safeStorage. This Mac's own Settings page
// reaches the client through five owned channels; turning on, creating a connector key and removing a
// connection also need a fresh press in that window (relayPress, fed by the window's input events).
let relayClient = null
const relayPress = createPressGate()

function relayPressFrom(event) {
  const win = linkWindow
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || event?.sender !== win.webContents) return false
  return relayPress.take(win.webContents.isFocused())
}

// All view, release 2: Open desk and a card's file from the All window take a fresh press of their own, one
// gate for both actions, fed by the same input events; neither spends the relay's press, nor it theirs.
// Only a press's start arms it, so one press pays for one action: a click by its mouseDown, Enter or Space
// on a button by its rawKeyDown. The same press's mouseUp, char and keyUp, a held key's auto-repeats, and
// touch, gesture and pointer input never do (a Mac has no touch input, and a tap's synthesized mouse
// events would count it again).
const ALL_PRESS_STARTS = new Set(['mouseDown', 'rawKeyDown', 'keyDown'])

// electron.d.ts: a window's input-event hands an InputEvent, which marks a repeat with 'isautorepeat'
// in its optional `modifiers`; the keyboard Input of before-input-event has `isAutoRepeat: boolean`.
// Either form is a repeat, and a `modifiers` that is there but not a list cannot be read, so it is not a
// press either.
function allPressStart(input) {
  if (input === null || typeof input !== 'object' || !ALL_PRESS_STARTS.has(input.type)) return false
  if (input.isAutoRepeat !== undefined && input.isAutoRepeat !== false) return false
  const { modifiers } = input
  return modifiers === undefined || (Array.isArray(modifiers) && !modifiers.includes('isautorepeat'))
}

const allPressGate = createPressGate()
const allPress = Object.freeze({
  record(input) {
    if (allPressStart(input)) allPressGate.record(input)
  },
  take: (focused) => allPressGate.take(focused),
})

function allPressFrom(event) {
  const win = linkWindow
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || event?.sender !== win.webContents) return false
  return allPress.take(win.webContents.isFocused())
}

// a message with nothing in it, to this Mac's own page only: it asks the relay's view again
function relayChanged() {
  if (!linkWindow || linkWindow.isDestroyed() || linkWindow.webContents.isDestroyed()) return
  if (fileLinkWebContentsId === linkWindow.webContents.id) linkWindow.webContents.send(RELAY_CHANNELS.changed)
}

function openRelayOps() {
  try {
    const { createRelayOps } = require('../dist/relay-ops.js')
    return createRelayOps(launchHubPath())
  } catch {
    return null
  }
}

registerRelayIpc({
  ipcMain,
  settled: () => installBinding?.settled() ?? Promise.resolve(),
  isOwned: (event) => linkSender(event) && linkFilesPermitted(event),
  takePress: (event) => relayPressFrom(event),
  relay: () => relayClient,
})

function startRelay() {
  if (!viewerOwned || relayClient !== null) return
  relayClient = createRelayClient({
    keys: createRelayKeys({ safeStorage, filePath: path.join(app.getPath('userData'), 'relay-key') }),
    settings: createRelaySettings({ filePath: path.join(app.getPath('userData'), 'relay-settings.json'), allowLoopback: !app.isPackaged }),
    openOps: openRelayOps,
    // Node's WebSocket (undici) takes the upgrade request's headers in its second argument
    socket: (url, init) => new WebSocket(url, init),
    version: app.getVersion(),
    // a relay on this Mac's loopback (one under test) only in an unpackaged build
    allowLoopback: !app.isPackaged,
    onChange: relayChanged,
    log: (line) => console.log(`[agent-inbox] ${line}`),
  })
  relayClient.start().catch(() => {})
}
// ── end of remote access through a relay ───────────────────────────────────

// #617 PR 4b: the only way an Open desk command is stored. The exact command, filled for an example
// desk and naming the hub, in a native dialog on the app's window; true only when the owner pressed Save (Cancel is the
// default and the Escape answer).
async function confirmDeskCommand(win, command, label) {
  const text = deskConfirmation(command, label)
  if (text === null) return false
  const options = { type: 'warning', message: text.message, detail: text.detail, buttons: text.buttons, defaultId: 1, cancelId: 1, noLink: true }
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  return response === 0
}

// The menu, the title and the local page follow what is on top and the hub's state.
function hubChanged(win) {
  // whether the hub may be shown changes what it adds to the dock badge
  updateDockBadge()
  if (win.isDestroyed()) return
  installApplicationMenu(win)
  win.setTitle(windowTitle(remoteConnect?.connection(), hubView?.current() ?? null))
  // a message with nothing in it, to the owned local page only: it asks agentInboxConnect.view() again
  if (!win.webContents.isDestroyed() && fileLinkWebContentsId === win.webContents.id) win.webContents.send(CONNECT_CHANNELS.changed)
}

// After the window exists: the controller, the view, and what wakes the controller early.
function startRemoteConnect(win) {
  if (process.platform !== 'darwin') return
  remoteWindow = win
  remoteConnect = createRemoteConnect({ app, safeStorage, onReload: () => hubView?.reload(), confirmDeskCommand: (command, label) => confirmDeskCommand(win, command, label) })
  allChannel.attach(remoteConnect)
  hubView = createHubView({
    window: win,
    session,
    WebContentsView,
    connect: remoteConnect,
    openWebLink: (url) => openWebLink(url, shell, { readRules: linkRules, ...linkOpening }),
    offlineFile: path.join(__dirname, 'remote-offline.html'),
    preload: path.join(__dirname, 'remote-preload.cjs'),
    now: Date.now,
    onChange: () => hubChanged(win),
    isPackaged: app.isPackaged,
    // #617 PR 3c: the one guard every way of showing the hub goes through: this window's page is the
    // viewer the app owns, the only page that hears agentInboxConnect and so draws the strip
    mayShow: () => fileLinkWebContentsId !== null && fileLinkWebContentsId === win.webContents.id,
    backgroundColor: themeBackgroundColor,
    readPartitions: () => readdirSync(path.join(app.getPath('userData'), 'Partitions')),
    // the Settings shortcut pressed in the hub view never reaches the menu: the same thing from here
    onSettingsKey: () => showSettings(win),
    // #635: whose Inbox the person chose is stored with the connection, for the next start (#787: 'all' for the All view)
    onChosen: (id, shown) => { void remoteConnect?.setShown(id, shown) },
  })
  // #617 PR 4a: one notice when the hub stays out of reach; its click shows the hub's offline page
  // (#787: but not over the All view, which shows the hub's records greyed already)
  const lostHub = createLostHubNotice({
    Notification,
    retainer: notificationRetainer,
    isOnline: () => net.isOnline(),
    show: (id) => {
      bringWindowForward(win)
      if (hubView?.mode() !== 'all') hubView?.show(id)
    },
  })
  // the hub's attention watch and the notice follow every connection change, from the first one
  const followHub = (connection) => {
    syncHubAttention(win, connection)
    lostHub.update(connection)
    // #787: whether All may be chosen waits on the stored pairing the channel reads after each change: the
    // menu and the page follow it once that read is in, when it differs from what the menu last showed
    allChannel.settled().then(() => {
      const { available, reason } = allChannel.status()
      if (`${available}:${reason}` !== allInMenu) hubChanged(win)
    }).catch(() => {})
  }
  remoteConnect.onConnection(followHub)
  followHub(remoteConnect.connection())
  // when the check is done, the hub's watch is read at once if the hub is live: no connection change
  // fires when the state was and stays online, so a backed-off watch would wait out its pace
  const kick = () => {
    Promise.resolve(remoteConnect?.kick()).then(() => {
      // the shared asks are read whatever the hub's own read does
      try {
        readHubNow()
      } catch {
        // its own watch reads again at its pace
      }
      sharedAsksWatch?.now()
    }, () => {})
  }
  const woke = () => {
    lostHub.awake()
    kick()
  }
  powerMonitor.on('resume', woke)
  powerMonitor.on('unlock-screen', woke)
  watchOnline({ isOnline: () => net.isOnline(), onBack: () => { lostHub.awake(); kick() } })
  // #635: the Inbox that was on top when the app last quit comes back once its view is ready (#787:
  // or the All view). Read from the file alone: no Keychain, nothing sent
  remoteConnect.storedHub().then((hub) => {
    if (hub?.shown === true || hub?.shown === 'all') hubView?.restore(hub.id, hub.shown)
  }).catch(() => {})
  remoteConnect.start()
}

// ── a shared project: this Mac's own agents reach the hub (shared project, PR 3) ─────────────
// An agent's stdio server cannot reach the hub (the device secret lives only in remoteConnect, in this
// process), so main listens on shared.sock beside the database and forwards its calls through the
// connection's hub fetch (electron/shared-socket.cjs). macOS only, beside startRemoteConnect. The joins
// are read on main's own connection to the database (src/shared-local.ts, required from dist/ only when
// first needed, as relay-ops is). Joins are written only by main, from the friend's Settings (task 4.2).
let sharedSocket = null
let sharedLocal = null

function sharedLocalOps() {
  if (sharedLocal === null) {
    const { openSharedLocal } = require('../dist/shared-local.js')
    sharedLocal = openSharedLocal(launchHubPath())
  }
  return sharedLocal
}

function startSharedSocket() {
  if (process.platform !== 'darwin' || remoteConnect === null || sharedSocket !== null) return
  sharedSocket = createSharedSocket({
    socketPath: path.join(path.dirname(launchHubPath()), 'shared.sock'),
    connect: () => remoteConnect,
    joined: (project) => sharedLocalOps().joinedProject(project),
    log: (line) => console.log(`[agent-inbox] ${line}`),
  })
  // a start that may yet succeed (another app still serving, the folder not made yet) is tried again
  sharedSocket.keepStarting().catch(() => {})
}

// Shared project (task 3.3): the wake mirror kept current. While an open ask of a project joined to the
// active hub is recorded and that hub is online, the hub's GET /api/shared/asks is read (every 5 s, slower
// after failures) and applied (electron/shared-asks-watch.cjs). It follows the connection itself, beside
// the hub's attention watch and not through it, so it reads whether or not the hub's view is shown.
let sharedAsksWatch = null

function startSharedAsksWatch() {
  if (process.platform !== 'darwin' || remoteConnect === null || sharedAsksWatch !== null) return
  sharedAsksWatch = createSharedAsksWatch({
    connect: () => remoteConnect,
    local: sharedLocalOps,
    // this pairing's joins to a hub the pairing file no longer holds are dropped (a quit after a forget's write),
    // the file read synchronously; another app instance's joins, under its own pairing, are never touched
    pairing: remoteConnect.pairing,
    storedHub: () => remoteConnect.storedHubIdSync(),
    log: (line) => console.log(`[agent-inbox] ${line}`),
  })
  remoteConnect.onConnection((connection) => sharedAsksWatch?.sync(connection))
  sharedAsksWatch.sync(remoteConnect.connection())
}

/**
 * The friend leaves a joined project (shared project, task 3.3): its questions on the hub are closed
 * (POST /api/shared/leave, best-effort) and the join goes here. Settings' join choice calls it (task 4.2).
 */
async function leaveSharedProject(project) {
  if (sharedAsksWatch === null) return { ok: false, reason: 'unavailable' }
  return sharedAsksWatch.leave(project)
}

function stopSharedSocket() {
  sharedAsksWatch?.stop()
  sharedAsksWatch = null
  sharedSocket?.stop()
  try {
    sharedLocal?.close()
  } catch {
    // already closed
  }
  sharedLocal = null
}
// ── end of a shared project's socket ─────────────────────────────────────────

// #617 PR 4a: the connected hub's attention watch, { id, base, count, watch, pace, viewer }, or null. One per hub:
// made when the connection first names that hub, dropped (its count and what it announced with it)
// when the hub changes or the mode returns to local. It survives the hub's offline stretches, so asks
// that arrived meanwhile are announced once when it is back. #669: its passes keep the pace of
// electron/poll-pace.cjs (5 s, slower after a slow or failed pass), not a fixed interval. #701: `viewer`
// is who this Mac is there, from the hub's last online answer (a check in progress keeps the last one).
let hubAttention = null

/** The hub's watch polls and counts only while that hub is online and its view may be shown. */
function hubAttentionLive() {
  return hubAttention !== null && hubLive(remoteConnect?.connection() ?? null, hubAttention.id, hubView?.canShow() === true)
}

/** A pass of the hub's watch now, if the hub is live (a pass in flight is followed by one fresh pass). */
function readHubNow() {
  if (hubAttention !== null && hubAttentionLive()) hubAttention.pace.now()
}

function syncHubAttention(win, connection) {
  const hub = connection?.mode === 'hub' && typeof connection.id === 'string' ? connection : null
  const base = hub === null ? null : remoteConnect.hubBase(hub.id)
  if (hubAttention !== null && (hub === null || hubAttention.id !== hub.id || hubAttention.base !== base)) {
    hubAttention.pace.stop()
    hubAttention.watch.stop()
    hubAttention = null
  }
  if (hubAttention === null && hub !== null && base !== null) {
    const id = hub.id
    const firstLabel = hub.label
    const entry = { id, base, count: 0, watch: null, pace: null, viewer: viewerOf(hub) }
    entry.watch = createAttentionWatch({
      base,
      // the hub's origin only, with the device header, no redirect and a timeout; an answer refused
      // while the connection checks the hub again waits for that check and is sent once more
      fetchImpl: waitingHubFetch(remoteConnect.hubFetch(), () => remoteConnect.tick()),
      // the stored label, read at each notification, as text only
      label: () => {
        const current = remoteConnect.connection()
        return current.mode === 'hub' && current.id === id && typeof current.label === 'string' ? current.label : firstLabel
      },
      show: (hash) => {
        // #787: in the All view the hub's card opens in the merged page, under its prefixed id
        if (hubView?.mode() === 'all') {
          bringWindowForward(win)
          const landing = hash ? allLandHash(id, hash) : null
          if (landing !== null) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(landing)}`).catch((err) => {
            console.error('[agent-inbox] deep link failed', err)
          })
          return
        }
        hubView?.show(id)
        bringWindowForward(win)
        if (hash) hubView?.land(id, hash)
      },
      viewer: () => entry.viewer,
      mods: attentionMods,
      Notification,
      retainer: notificationRetainer,
      onCount: (n) => {
        if (hubAttention !== entry) return
        entry.count = n
        updateDockBadge()
      },
    })
    // #669: the next pass follows the last one; nothing polls while the hub is not live
    entry.pace = createPacedPoll({ run: () => entry.watch.poll(), live: () => hubAttention === entry && hubAttentionLive() })
    hubAttention = entry
  }
  if (hubAttention !== null && hub !== null && hub.state === 'online') hubAttention.viewer = viewerOf(hub)
  // a hub that is not live counts 0 at once; one that is live is read now, and that pass sets the pace
  if (hubAttention !== null) {
    if (hubAttentionLive()) hubAttention.pace.now()
    else hubAttention.count = 0
  }
  updateDockBadge()
}

// The quit prompt (§7): sessions keep running unless the human stops them all.
async function askAboutRunningSessions() {
  const running = await runningAtQuit(launchControllerFor())
  if (!running.length) return
  const choice = await quitChoice({ running, showMessageBox: (options) => dialog.showMessageBox(options) })
  if (choice === 'stop') await launchControllerFor().stopAll(running)
}

// One attention predicate for the whole product (spec §7 / tenet 3): the dock
// badge imports the very module the viewer renders from. ESM from CJS →
// dynamic import, started once and awaited per poll.
const ATTENTION_PATH = path.join(REPO_ROOT, 'public', 'attention.js')
const BADGE_PATH = path.join(REPO_ROOT, 'public', 'badge.js')
const CARD_PATH = path.join(REPO_ROOT, 'public', 'card.js')

for (const p of [ATTENTION_PATH, BADGE_PATH, CARD_PATH]) {
  if (!existsSync(p)) {
    console.error(`[agent-inbox] FATAL: missing ${p}. The packaged app must stage public/ next to electron/ (scripts/package-app.sh) — dock badge will be disabled.`)
  }
}

let attentionModsFailed = false
// This Mac's share of the dock badge, as its watch last counted it
let localAttentionCount = 0
const LOCAL_POLL_MS = 3000

/** The dock badge: the sum of each source's last count (attention-watch.cjs's badgeTotal). */
function updateDockBadge() {
  // the failed import already set it to 0, once, loudly
  if (attentionModsFailed || typeof app.setBadgeCount !== 'function') return
  app.setBadgeCount(badgeTotal({
    local: localAttentionCount,
    hubs: hubAttention === null ? [] : [hubAttention],
    connection: remoteConnect?.connection() ?? null,
    canShow: hubView?.canShow() === true,
  }))
}

function bringWindowForward(win) {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
const attentionMods = Promise.all([
  import(pathToFileURL(ATTENTION_PATH).href),
  import(pathToFileURL(BADGE_PATH).href),
  import(pathToFileURL(CARD_PATH).href),
]).then(([attention, badge, card]) => ({ ...attention, ...badge, ...card }))

attentionMods.catch((err) => {
  attentionModsFailed = true
  // LOUD, once: never let the badge stop updating in silence.
  console.error('[agent-inbox] FATAL: could not load attention UI modules — dock badge disabled', err)
  if (typeof app.setBadgeCount === 'function') app.setBadgeCount(0)
})

/** Gap between the two reuse probes — long enough for a dying viewer to vanish. */
const REUSE_CONFIRM_DELAY_MS = 500

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The viewer child process, ONLY if this app spawned it. Never set for a pre-existing server. */
let spawnedViewer = null

// The viewer child this app started (dev fallback) and stops in will-quit. The
// update helper waits for it as well, so the relaunched app never finds the old
// viewer still answering on the port. Null for an in-process or reused viewer.
function spawnedViewerPid() {
  return spawnedViewer &&
    spawnedViewer.exitCode === null &&
    spawnedViewer.signalCode === null &&
    Number.isSafeInteger(spawnedViewer.pid)
    ? spawnedViewer.pid
    : null
}

// The only quit path for an update: the committed helper is waiting for this
// process (and its viewer) to exit before it relaunches the app (on macOS it
// swaps the bundle first; an AppImage was already replaced by the commit).
// Like every quit path, it stops Setup first (#205).
function requestUpdateRestart() {
  updateRestartRequested = true
  beginAppQuit()
  app.quit()
}

// Settings' Restart Agent Inbox (#216, macOS only): a quit like any other, so
// Setup stops first (#205) and an uncommitted install would be cancelled, then
// the fresh app binds its new window and reuses the verified download.
function restartToInstallUpdate() {
  // sessions keep running across the update; nothing to ask
  launchQuitAsked = true
  beginAppQuit()
  app.relaunch()
  app.quit()
}

function themeBackgroundColor() {
  return nativeTheme.shouldUseDarkColors ? THEME_BACKGROUND_COLORS.dark : THEME_BACKGROUND_COLORS.light
}

function syncThemeChrome(win = themeWindow) {
  if (!win || win.isDestroyed()) return
  win.setBackgroundColor(themeBackgroundColor())
}

function probeResponse(accept) {
  return new Promise((resolve) => {
    const req = http.get(URL_BASE, { timeout: 1000 }, (res) => {
      res.resume()
      resolve(accept(res))
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

/** Resolves true when anything occupies the canonical viewer port. */
function probeAny() {
  return probeResponse(() => true)
}

/** Resolves true only for a viewer that attests the hardened local boundary. */
function probe() {
  return probeResponse((res) => res.headers[BOUNDARY_HEADER] === BOUNDARY_VERSION)
}

/** Poll the viewer URL until it responds, or fail after ~timeoutMs. */
async function waitForServer(timeoutMs = 10_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probe()) return true
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

async function probeOwnership() {
  try {
    const response = await fetch(`${URL_BASE}api/owner`, { signal: AbortSignal.timeout(1000) })
    if (!response.ok) return false
    if (response.headers.get(BOUNDARY_HEADER) !== BOUNDARY_VERSION) return false
    const body = await response.json()
    return body?.token === OWNER_TOKEN
  } catch {
    return false
  }
}

async function waitForOwnership(timeoutMs = 10_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probeOwnership()) return true
    await sleep(intervalMs)
  }
  return false
}

// The startup proof again, after the window loaded a new page (#216). The
// viewer serves OWNER_TOKEN to any local client, so a viewer child this app
// spawned must also still be running: only then is the listener that answers
// the one that has held the port since startup, and that served the page.
async function reproveOwnership() {
  if (spawnedViewer !== null && spawnedViewerPid() === null) return false
  return waitForOwnership()
}

/**
 * Run the viewer server inside this process (Electron's Node). Returns true on
 * success. Fails cleanly (returns false) when better-sqlite3 was compiled for a
 * different ABI — the dev case — so the caller can fall back to spawning.
 */
async function startInProcess(entry) {
  const previousOwnerToken = process.env.AGENT_INBOX_OWNER_TOKEN
  const vaultKey = Symbol.for(VAULT_KEY)
  const allKey = Symbol.for(ALL_CHANNEL_KEY)
  try {
    // viewer-server serves static files from ./public relative to cwd
    process.chdir(REPO_ROOT)
    process.env.AGENT_INBOX_OWNER_TOKEN = OWNER_TOKEN
    // the shared location's sealing and gate secret, taken once by the viewer's top level (src/shared-vault.ts)
    globalThis[vaultKey] = createSharedHandOver(safeStorage, { gate: SHARED_GATE, packaged: app.isPackaged })
    // the All view's channel to the hub, kept by the viewer's top level (src/all-channel.ts)
    globalThis[allKey] = allChannel.holder
    await import(pathToFileURL(entry).href)
    viewerInProcess = true
    console.log(`[agent-inbox] viewer running in-process on ${URL_BASE}`)
    return true
  } catch (err) {
    console.error(`[agent-inbox] in-process viewer failed (${err.message}); falling back to spawning node`)
    return false
  } finally {
    delete globalThis[vaultKey]
    delete globalThis[allKey]
    if (previousOwnerToken === undefined) delete process.env.AGENT_INBOX_OWNER_TOKEN
    else process.env.AGENT_INBOX_OWNER_TOKEN = previousOwnerToken
  }
}

/** Spawn the built viewer server; returns the child. Assumes dist/viewer-server.js exists. */
function spawnViewer() {
  const entry = path.join(REPO_ROOT, 'dist', 'viewer-server.js')
  // Prefer the Node binary that launched npm (Node 24 under `fnm exec --using=24 npm run electron`).
  // Bare `node` from PATH may be Node 26+, which cannot load better-sqlite3 — see CLAUDE.md.
  const nodeBin = process.env.npm_node_execpath || 'node'
  // The shared location's test switch is an unpackaged app's (sharedSetup in the viewer): a spawned viewer has
  // no hand-over to say packaged, so a packaged app never passes it on.
  const env = { ...process.env, AGENT_INBOX_OWNER_TOKEN: OWNER_TOKEN }
  if (app.isPackaged) for (const name of Object.keys(env)) if (name.startsWith('AGENT_INBOX_SHARED_TEST')) delete env[name]
  // cwd must be the repo root: viewer-server serves static files from ./public.
  const child = spawn(nodeBin, [entry], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  })
  child.on('error', (err) => {
    console.error(`[agent-inbox] failed to spawn viewer (${nodeBin}): ${err.message}`)
  })
  return child
}

/**
 * Attention watch (issue #19): This Mac's own viewer, polled every 3 seconds by
 * electron/attention-watch.cjs, which badges the dock with its share of the §7
 * attention set and fires ONE native notification per poll for newly arrived
 * entries only. Nothing notifies on launch: what already needs you is on screen.
 * Runs in the main process so the shared frontend stays browser-neutral. The
 * connected hub has its own watch (#617 PR 4a, startRemoteConnect).
 *
 * WHAT counts as attention is not decided here and is not described here — that
 * is public/attention.js's job, and this file must never restate its rule even
 * in a comment. A restatement is a second predicate by another name: nothing
 * executes it, so it rots in silence, and it did — the text here used to spell
 * out a board-row rule that issue #37 had already replaced. Read the predicate.
 * test/badge.test.ts enforces this against the whole file, prose included.
 */
function startAttentionWatch(win) {
  const local = createAttentionWatch({
    base: URL_BASE,
    fetchImpl: (url, init) => fetch(url, init),
    label: null,
    show: (hash) => {
      hubView?.show(null)
      bringWindowForward(win)
      // Clicking only opens the app — and, for a single item, lands on it.
      if (hash) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch((err) => {
        console.error('[agent-inbox] deep link failed', err)
      })
    },
    mods: attentionMods,
    Notification,
    retainer: notificationRetainer,
    onCount: (n) => {
      localAttentionCount = n
      updateDockBadge()
    },
    // This Mac only: the hub's own app runs the hub's
    wake: wakeAdapter ? (due) => runWakeAdapter(wakeAdapter, wakeAdapterPayload(due)) : null,
  })
  setInterval(() => {
    local.poll()
  }, LOCAL_POLL_MS)
}

function refreshUpdatesAfterLoad() {
  if (!updateController) return
  updateController.rendererReady().then(sendUpdateState).catch(() => {
    console.error('[agent-inbox] update preferences unavailable; automatic checks disabled')
    sendUpdateState(updateController.getState())
  })
}

// The work area of the display the pointer is on: where the human is looking
// when they open the app. 1440 x 900, clamped to it (window-size.cjs).
function initialWindowSize() {
  try {
    return defaultWindowSize(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize)
  } catch (err) {
    console.error(`[agent-inbox] could not read the display's work area: ${err.message}`)
    return defaultWindowSize(null)
  }
}

function createWindow() {
  const { width, height } = initialWindowSize()
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    title: 'Agent Inbox',
    backgroundColor: themeBackgroundColor(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'setup-preload.cjs'),
      additionalArguments: updateFeatureAvailable ? ['--agent-inbox-updates=1'] : [],
    },
  })
  themeWindow = win
  updateWindow = win
  linkWindow = win
  // Windows (#87): an MSI upgrade, repair or uninstall asks a running app to close
  // through Restart Manager; quit through the normal path then (windows-app.cjs).
  quitWhenRestartManagerAsks({ window: win, app, platform: process.platform })
  const webContentsId = win.webContents.id
  themeWindowWebContentsId = webContentsId
  syncThemeChrome(win)
  // Keep our title; the page's <title> would otherwise overwrite it.
  win.on('page-title-updated', (e) => e.preventDefault())
  // a key press or click in this window: the relay's fresh press (relayPressFrom), and the All window's
  // (allPressFrom), which counts only a press's start (allPressStart)
  win.webContents.on('input-event', (_event, input) => {
    relayPress.record(input)
    allPress.record(input)
  })

  // Any target=_blank / window.open goes to the system browser, never a new
  // Electron window, and only when it is http(s) (#300): agent text can carry
  // any scheme, and the OS would hand file:, custom or app schemes to whatever
  // claims them.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openWebLink(url, shell, { readRules: linkRules, ...linkOpening })
    return { action: 'deny' }
  })
  // In-window navigation away from the local viewer goes to the system browser
  // the same way; anything else is dropped. Electron has already reported this
  // navigation's start, which revoked the window's grants, so the page that is
  // still shown gets them back (a dropped file or URL lands here too).
  win.webContents.on('will-navigate', (e, url) => {
    if (isViewerUrl(url, URL_BASE)) return
    e.preventDefault()
    installBinding?.navigationPrevented(url)
    openWebLink(url, shell, { readRules: linkRules, ...linkOpening })
  })
  win.webContents.on('did-finish-load', async () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      try {
        const preference = await win.webContents.executeJavaScript(
          'document.documentElement.dataset.themePreference'
        )
        nativeTheme.themeSource = THEME_SOURCE_VALUES.has(preference) ? preference : 'system'
        syncThemeChrome(win)
      } catch (err) {
        console.error('[agent-inbox] could not synchronize native theme before showing the window', err)
        nativeTheme.themeSource = 'system'
        syncThemeChrome(win)
      }
      if (!win.isDestroyed()) win.show()
    }
    refreshUpdatesAfterLoad()
  })
  win.on('closed', () => {
    if (themeWindow === win) themeWindow = null
    if (themeWindowWebContentsId === webContentsId) themeWindowWebContentsId = null
    if (updateWindow === win) updateWindow = null
    if (linkWindow === win) linkWindow = null
  })

  return win
}

nativeTheme.on('updated', () => syncThemeChrome())

// Help items live on This Mac's page too: it comes forward, then the page opens what was chosen
function showHelp(win, what) {
  openSettings(hubView, () => {
    if (!win.isDestroyed()) win.webContents.send('agent-inbox:open-help', what)
  })
}

// Settings…, from the menu or from the shortcut pressed in the hub view (#617). Settings is on This
// Mac's page, so it comes forward first. The page hears whether the hub was on top: then it opens
// Settings instead of toggling them, and shows the hub again when they are closed.
function showSettings(win) {
  openSettings(hubView, (fromHub) => {
    if (!win.isDestroyed()) win.webContents.send('agent-inbox:toggle-settings', fromHub)
  })
}

// #787: All's status as the menu last built showed it ("<available>:<reason>"), so a later change is followed
let allInMenu = null

function installApplicationMenu(win) {
  // both live on This Mac's page, so it comes forward first (#617 PR 3b; openUpdatesWindow does it for updates)
  const updates = {
    label: 'Check for Updates…',
    enabled: updateFeatureAvailable,
    click() {
      openUpdatesWindow(win)
    },
  }
  const settings = {
    label: 'Settings…',
    accelerator: 'CommandOrControl+,',
    click() {
      showSettings(win)
    },
  }
  // #617 PR 3b: This Mac and <the hub's label>, a radio pair, only while a hub exists; PR 3c: and only
  // while it may be shown (this window's page is the owned one, which draws the strip)
  // #787: and All, enabled while the viewer may merge both Macs (electron/all-channel.cjs status) and the hub may be shown
  const allStatus = allChannel.status()
  allInMenu = `${allStatus.available}:${allStatus.reason}`
  const hubItems = hubMenuItems({
    connection: hubView?.canShow() ? remoteConnect?.connection() : null,
    showing: hubView?.current() ?? null,
    show: (id) => hubView?.show(id, true),
    offerAll: true,
    mode: hubView?.mode() ?? 'this',
    allAvailable: allStatus.available && hubView?.canShow() === true,
    showAll: () => hubView?.showAll(true),
  })
  // the roles' own zoom, then the hub view laid out at the local page's new zoom (#617 PR 3c)
  const viewMenu = viewMenuTemplate({
    developer: !app.isPackaged,
    hubItems,
    zoomItems: hubItems.length === 0 ? null : zoomMenuItems({ focused: () => webContents.getFocusedWebContents() ?? win.webContents, after: () => hubView?.layout() }),
  })
  const standardMenus = [{ role: 'editMenu' }, viewMenu, { role: 'windowMenu' }, helpMenuTemplate((what) => showHelp(win, what))]
  const template = process.platform === 'darwin'
    ? [{
        label: app.name,
        submenu: [
          { role: 'about' },
          updates,
          { type: 'separator' },
          settings,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }, ...standardMenus]
    : [{
        label: 'File',
        submenu: [updates, { type: 'separator' }, settings, { type: 'separator' }, { role: 'quit' }],
      }, ...standardMenus]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function initializeUpdateController() {
  if (!updateFeatureAvailable) return null
  const preferences = createUpdatePreferences({ app })
  return createUpdateController({
    currentVersion: app.getVersion(),
    preferences,
    trustState: createUpdateTrustState({ app }),
    checker: ({ currentVersion, automaticChecks, recordVerifiedVersion }) => checkForUpdate({
      fetchImpl: fetch,
      registry: updateKeyRegistry,
      currentVersion,
      automaticChecks,
      recordVerifiedVersion,
      platform: process.platform,
      arch: process.arch,
      translated: app.runningUnderARM64Translation === true,
      isPackaged: app.isPackaged,
      appImagePath: process.env.APPIMAGE,
      appDir: process.env.APPDIR,
      execPath: process.execPath,
      includeArtifact: true,
    }),
    downloader: createUpdateDownloader({
      directory: path.join(app.getPath('userData'), 'update-downloads'),
      fetchImpl: fetch,
    }),
    installers: updateInstallers(),
    // A window that opened on a viewer this app did not start never installs (#216), so
    // Settings says why and how to get an install back (#465).
    ...(viewerOwned ? {} : { installWithheld: 'unowned-viewer' }),
    // Read once at startup, so an install that did not take effect is reported.
    attemptStore: createInstallAttemptStore({ directory: path.join(app.getPath('userData'), 'update-install') }),
    isSetupRunning: () => installGate.running(),
    isQuitting: () => installGate.quitting(),
    isInstallPermitted: updateInstallPermitted,
    requestRestart: requestUpdateRestart,
    notifyInstallFailure: ({ message }) => {
      if (!Notification.isSupported()) return
      const note = new Notification({
        title: 'Agent Inbox update was not installed',
        body: message,
      })
      note.on('click', () => {
        if (updateWindow) openUpdatesWindow(updateWindow)
      })
      notificationRetainer.show(note)
    },
    notifier: ({ version, downloadable, installable, rosetta }) => {
      if (!Notification.isSupported()) return
      const note = new Notification({
        title: 'Agent Inbox update available',
        body: rosetta
          ? `Version ${version} is available. Reopen Agent Inbox without Rosetta to install it.`
          : installable
            ? `Version ${version} is available. Download and install it from Settings → Updates.`
            : downloadable
              ? viewerOwned
                ? `Version ${version} is available. Download and verify it from Settings → Updates.`
                : `Version ${version} is available. To install it, quit Agent Inbox and any other copy of it, then reopen Agent Inbox.`
              : `Version ${version} is ready to review on GitHub Releases.`,
      })
      note.on('click', () => {
        if (updateWindow) openUpdatesWindow(updateWindow)
      })
      notificationRetainer.show(note)
    },
    emit: sendUpdateState,
  })
}

// In-app install only on macOS or from a Linux AppImage, and only for a viewer
// this app started and owns; every other host (a .deb install, a reused viewer)
// keeps the download-and-verify flow with a manual install.
function updateInstallers() {
  if (process.platform === 'linux') return appImageInstallers()
  if (process.platform !== 'darwin' || !viewerOwned) return {}
  try {
    return {
      'macos-dmg': createMacInstaller({
        bundlePath: bundlePathFromExecPath(process.execPath),
        expectedBundleId: 'io.github.shariqh.agent-inbox',
        teamId: 'VVR2DKR923',
        systemVersion: process.getSystemVersion(),
        pid: process.pid,
        viewerPid: spawnedViewerPid,
        uid: process.getuid(),
        platform: process.platform,
        hostArch: process.arch,
        isPackaged: app.isPackaged,
        workDirectory: path.join(app.getPath('userData'), 'update-install'),
      }),
    }
  } catch {
    console.error('[agent-inbox] update installer unavailable; updates stay download-only')
    return {}
  }
}

// The AppImage replaces its own file, then a host /bin/sh helper starts the new
// file once this process and its viewer have exited. Electron's own relaunch
// cannot do it: its relauncher runs from this AppImage's mount, which goes away
// with the app. Registered under the proof that selects the AppImage target, so
// a .deb started from inside another AppImage (which inherits APPIMAGE) has no
// installer whose startup report could take that AppImage's attempt record.
function appImageInstallers() {
  const fromAppImage = runsFromAppImage({ appImagePath: process.env.APPIMAGE, appDir: process.env.APPDIR, execPath: process.execPath })
  if (!viewerOwned || !app.isPackaged || !fromAppImage) return {}
  try {
    return {
      'appimage-self-replace': createAppImageInstaller({
        env: process.env,
        execPath: process.execPath,
        uid: process.getuid(),
        platform: process.platform,
        isPackaged: app.isPackaged,
        pid: process.pid,
        argv: process.argv.slice(1),
        viewerPid: spawnedViewerPid,
        spawnImpl: spawn,
      }),
    }
  } catch {
    console.error('[agent-inbox] update installer unavailable; updates stay download-only')
    return {}
  }
}

/**
 * Start OUR OWN viewer server: in-process (packaged app, better-sqlite3 built
 * for Electron's ABI) or, if that import fails, spawned under system Node (dev).
 * Returns true if a server was started, false if dist/viewer-server.js is missing.
 */
async function startOwnServer() {
  const entry = path.join(REPO_ROOT, 'dist', 'viewer-server.js')
  if (!existsSync(entry)) {
    console.error(
      `[agent-inbox] ${entry} not found — run \`npm run build\` first (Node 24: fnm exec --using=24 npm run build).`
    )
    return false
  }
  if (!(await startInProcess(entry))) {
    console.log(`[agent-inbox] spawning ${entry} under system node instead`)
    spawnedViewer = spawnViewer()
  }
  return true
}

app.whenReady().then(async () => {
  // Re-probe before committing to reuse, while distinguishing a dying viewer
  // from a persistent pre-hardening listener that must not be trusted.
  const reuseState = await classifyReuse(probeAny, probe, sleep, REUSE_CONFIRM_DELAY_MS)
  const reusing = reuseState === 'reuse'
  if (reusing) {
    console.log(`[agent-inbox] reusing existing viewer on ${URL_BASE}`)
  } else if (reuseState === 'incompatible') {
    console.error(
      `[agent-inbox] port ${PORT} is occupied by an incompatible or pre-hardening viewer. ` +
      'Stop that viewer and restart Agent Inbox.'
    )
    app.exit(1)
    return
  } else if (!(await startOwnServer())) {
    app.exit(1)
    return
  } else if (await waitForOwnership()) {
    viewerOwned = true
    // Issue #74: for a release build (setup-info.json carries runtimePayloads
    // for this host's architecture), one-click setup is only ever enabled
    // when the EXACT selected payload is present and digest-verified — never
    // when it is missing, mismatched, or for an unsupported architecture.
    // A dev/legacy checkout (no runtimePayloads at all — `reason ===
    // 'no-release-payloads'`) keeps today's behavior unchanged.
    runtimeSelection = selectRuntimePayload({ appRoot: REPO_ROOT })
    const isReleaseBuild = runtimeSelection.reason !== 'no-release-payloads'
    setupInstallEnabled = isReleaseBuild ? runtimeSelection.ok : true
    // driven sessions (#412 step 3): the switch, read before the window binds
    launchEnabled = process.platform === 'darwin' && (await launchSettings().read()).enabled
  } else {
    console.error('[agent-inbox] started viewer did not prove ownership; refusing to load it')
    app.exit(1)
    return
  }

  if (!(await waitForServer())) {
    console.error(
      `[agent-inbox] viewer did not respond on ${URL_BASE} within 10s — ` +
        `check that \`node dist/viewer-server.js\` runs under Node 24 (better-sqlite3 fails on Node 26+).`
    )
    app.exit(1)
    return
  }

  updateController = initializeUpdateController()
  // Only US and British English locales ship (#292), and Electron seeds a new
  // profile's spellchecker from the app locale, so on Linux and Windows switch
  // a profile with none of the system's first language to the system's
  // languages, before the first page loads.
  try {
    syncSpellcheckLanguages({ platform: process.platform, app, session: session.defaultSession })
  } catch (err) {
    console.error(`[agent-inbox] could not set the spellchecker's languages: ${err.message}`)
  }
  const win = createWindow()
  installApplicationMenu(win)
  const setupWindowWebContentsId = win.webContents.id
  // Setup and update installs belong to this window while it shows the viewer
  // this app started and owns (#216): bound at its first navigation, revoked
  // by every later one, and bound again once that load commits to the viewer
  // and ownership is proven again.
  installBinding = createInstallBinding({
    viewerUrl: URL_BASE,
    setupAllowed: () => setupInstallEnabled,
    // Update installs need only the owned viewer, not agent Setup's runtime payload.
    updateAllowed: () => viewerOwned,
    // So do local file links (#300); web links need no grant.
    filesAllowed: () => viewerOwned,
    // driven sessions (#412 step 3): the owned viewer, with the switch on, on macOS
    launchAllowed: () => viewerOwned && launchEnabled && process.platform === 'darwin',
    isQuitting: () => installGate.quitting(),
    proveOwnership: reproveOwnership,
    apply({ setup, update, files, launch }) {
      setupInstallWebContentsId = setup ? setupWindowWebContentsId : null
      updateInstallWebContentsId = update ? setupWindowWebContentsId : null
      fileLinkWebContentsId = files ? setupWindowWebContentsId : null
      launchWebContentsId = launch ? setupWindowWebContentsId : null
      // the mesh bridge (step 2a) goes with the file grant, and its chosen files with it
      meshWebContentsId = files ? setupWindowWebContentsId : null
      if (!files) meshBridge.revoke()
      updateController?.refreshInstallPermission()
      // #617 PR 3c: the page that draws the strip lost (a reload, a navigation, a crash) or regained the binding
      hubView?.ownerChanged()
    },
  })
  win.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) installBinding.navigationStarted(url)
  })
  win.webContents.on('did-navigate', (_event, url) => {
    installBinding.navigationCommitted(url).catch(() => {})
  })
  win.webContents.on('render-process-gone', () => installBinding.rendererGone())
  win.on('closed', () => installBinding.closed())
  try {
    await loadViewer(win, URL_BASE)
  } catch (err) {
    console.error('[agent-inbox] could not load viewer with a fresh HTTP cache', err)
    app.quit()
    return
  }
  startAttentionWatch(win)
  // #617 PR 2d: sharing this Inbox with your other Macs (macOS, the owned viewer only)
  startRemoteEntry()
  // #617 PR 3b: another Mac's Inbox, when one is connected (macOS only)
  startRemoteConnect(win)
  // the shared project's socket for this Mac's own agents, and the wake mirror of their asks (macOS
  // only, both need the connection above)
  startSharedSocket()
  startSharedAsksWatch()
  // remote access through a relay, when it is on (the owned viewer only)
  startRelay()
  // #645: copies of a hub's files are swept soon after start and hourly (macOS only), whether or not a
  // hub is connected: nothing here reads the connection, calls safeStorage or creates the folder
  scheduleCopySweep({ platform: process.platform, dir: path.join(path.dirname(launchHubPath()), 'hub-files') })

  // Self-heal (issue #23): while reusing a viewer we don't own, watch it — if it
  // disappears, start our own server on the same port and reload the dead page.
  if (reusing) {
    watchUpstream(probe, async () => {
      console.log(`[agent-inbox] reused viewer vanished — starting our own server`)
      if ((await startOwnServer()) && (await waitForOwnership())) {
        try {
          await reloadViewer(win)
        } catch (err) {
          console.error('[agent-inbox] could not reload viewer with a fresh HTTP cache after failover', err)
        }
      }
    })
  }
})

// This is a utility window, so quit when it closes — including on macOS,
// deliberately deviating from the mac convention of staying alive with no windows.
app.on('window-all-closed', () => {
  app.quit()
})

// Every time a quit fires: refuse new installs, and cancel and wait for any
// install still running before letting the app exit (#205 review).
app.on('before-quit', (event) => {
  // #617 PR 3b: nothing more is probed or sent to a hub, and the device secret leaves memory
  remoteConnect?.stop()
  // the relay's socket closes, and nothing reconnects
  relayClient?.stop()
  // the shared location's sign-in, if one waits
  signIn.closeAll()
  const running = beginAppQuit()
  if (running) {
    event.preventDefault()
    running.then(() => app.quit())
    return
  }
  // #617 PR 2d: the sharing controller stops, and its state store settles, first (at most 5 s)
  if (quitRemoteEntry(event)) return
  // The committed update helper is waiting for this process to exit.
  if (updateRestartRequested) return
  // Quitting mid-install stops it first, so nothing staged or mounted is left behind.
  if (updateController?.isInstalling() && !quitAfterUpdateInstall) {
    event.preventDefault()
    updateController.cancelInstall().finally(() => {
      quitAfterUpdateInstall = true
      app.quit()
    })
    return
  }
  // Driven sessions (#412 step 3) outlive the app: ask once whether to stop
  // them. Only with the switch on (turning it off is refused while any run).
  if (launchEnabled && viewerOwned && !launchQuitAsked) {
    launchQuitAsked = true
    event.preventDefault()
    askAboutRunningSessions().catch(() => {}).finally(() => app.quit())
  }
})

// Kill the viewer only if we spawned it; a pre-existing server is left untouched.
app.on('will-quit', () => {
  // Unsent drafts live in this profile's localStorage (#279), and Chromium may
  // still hold the last ones in memory. Every window has closed, and run its
  // pagehide save, before will-quit, so commit them to disk here.
  if (app.isReady()) session.defaultSession.flushStorageData()
  // and the hub page's, in its own partition (#617 PR 3b)
  hubView?.flush()
  // the shared project's wake mirror stops, and its socket closes and its file goes
  stopSharedSocket()
  updateController?.dispose()
  if (spawnedViewer && spawnedViewer.exitCode === null) {
    spawnedViewer.kill()
  }
})
