import { homedir } from 'node:os'
import { openDb } from './store.js'
import { createViewer } from './viewer.js'
import { staticFiles } from './viewer-static.js'
import { startGithubPoller } from './issue-poller.js'
import { startLocalViewer } from './viewer-network.js'
import { remoteDir, remoteGuestOf, startRemoteEntry, syncPeople } from './viewer-remote.js'
import { remoteCodeRoute } from './remote-pair.js'
import { createRemoteUpdate, remoteUpdateReportRoute } from './remote-update.js'
import { openSessionsRoute } from './shared-calls.js'
import { linkedFiles } from './remote-file.js'
import { AGENT_INBOX_VERSION } from './version.js'
import { meshDir } from './mesh-config.js'
import { meshAgents } from './mesh-agents.js'
import { GOOGLE_ENDPOINTS, googleDrive, testEndpoints } from './shared-google.js'
import { createSharedLocation } from './shared-location.js'
import { startSharedUploader } from './shared-uploader.js'
import { createIconSearch } from './project-icons.js'
import { sharedSetup, takeHandOver } from './shared-vault.js'
import { takeAllChannel } from './all-channel.js'
import { allRoutes } from './all-routes.js'
import { makeOpencodeSessionReader } from './opencode-sessions.js'
import { exitWithParent } from './exit-with-parent.js'

const port = Number(process.env.AGENT_INBOX_PORT ?? 4319)
const db = openDb()
const mesh = meshAgents({ dir: meshDir() })
// read once, now: the desktop app sets it only while it imports this module in-process
const ownerToken = process.env.AGENT_INBOX_OWNER_TOKEN
// #786: a token with no Electron here means the desktop app spawned this process (electron/main.cjs spawnViewer);
// it ends with the app, so a killed app leaves no viewer running. In-process under Electron, the app is this process.
if (ownerToken && !process.versions.electron) exitWithParent()
// The shared location (src/shared-location.ts): main hands the in-process viewer a vault and the gate
// secret as it hands it the owner token; a spawned or reused viewer has neither, and the feature is off
// there. The app's public Google client ID is read from release/google-client.json, and only a packaged
// macOS app signs in with it. The test switch AGENT_INBOX_SHARED_TEST points it at a loopback stand-in
// for Google; set but invalid, it is off; in a packaged app it is ignored (src/shared-vault.ts sharedSetup).
const sharedSet = sharedSetup(takeHandOver(), process.env)
// #787 All view: main's channel to the hub, handed over beside the vault for this import only; null in a
// spawned or reused viewer, where the All view is not available
const allChannel = takeAllChannel()
const shared = createSharedLocation({
  db, dir: remoteDir(), vault: sharedSet.vault, builtIn: sharedSet.builtIn,
  provider: googleDrive(sharedSet.origin === null ? GOOGLE_ENDPOINTS : testEndpoints(sharedSet.origin)), endpoints: sharedSet.origin === null ? 'google' : 'test',
})
if (sharedSet.origin !== null) console.log(`shared location: test switch on, ${sharedSet.origin}`)
// #709: opencode's sessions table, read-only, for subagent grouping; one reader keeps one answer
const opencodeSessions = makeOpencodeSessionReader()
// The search for each project's picture in its folder, in the background (src/project-icons.ts): once now for
// the open projects, then when the icons read sees a folder first recorded, and on Find again
const projectIcons = createIconSearch(db)
projectIcons.start()
const app = createViewer(db, { ownerToken, mesh, shared, sharedGate: sharedSet.gate, opencodeSessions, projectIcons })
// issue #30 — this is the ONE process allowed to run `gh` (the stdio MCP server
// never may). Started here rather than inside createViewer because every viewer
// test constructs the app with app.request(...) and a timer there would leak
// into all of them. NOTE: Electron loads the COMPILED dist/viewer-server.js, so
// the poller only reaches the packaged app after `npm run build`. Issue #103:
// one tick runs the issue class (sub-issues) first, then the PR class.
startGithubPoller(db)
// The shared location's job: it only scans and uploads once someone connects and turns a project on.
if (shared.state() !== 'unavailable') {
  const uploader = startSharedUploader(db, shared)
  shared.onChange(() => uploader.nudge())
}

// #617: the remote entry, off unless remote.json beside the hub database turns it on
// (src/viewer-remote.ts, docs/architecture/remote-inbox.md). remoteDir() is the database's
// folder, never AGENT_INBOX_MESH_DIR. Its app is a second createViewer built with no owner
// token, so /api/owner does not exist on it; createViewer starts no timers, so building it
// twice is safe. The entry copies the app's routes when it starts: add nothing to it after.
// #637: what a paired device may see of this hub's update, and its request to start it, relayed to
// the desktop app's main, which reports here (src/remote-update.ts)
// #634: a file a card links, read-only, for a paired device: the card's file links from this database,
// `~/` under this user's home (src/remote-file.ts)
// The shared location's status and setup routes take the pairing as their key there (the owner's
// decision, 2026-11-30): a paired Mac runs the one setup of this Inbox; the remote app has no gate secret.
const update = createRemoteUpdate({ version: AGENT_INBOX_VERSION })
// The pictures' search too: another Mac's icons read queues a search for a folder first recorded, as this Mac's does
const remoteApp = createViewer(db, { mesh, shared, sharedPaired: true, opencodeSessions, projectIcons })
remoteApp.get('/*', staticFiles('./public'))
// #701: a guest's requests are answered by a viewer scoped to its projects, with no owner token, mesh or
// shared location: none of its routes reads them (src/viewer-remote.ts GUEST_ROUTES)
const remote = startRemoteEntry({ app: remoteApp, dir: remoteDir(), viewerPort: port, update, files: { linked: linkedFiles(db), home: homedir() }, scoped: (projects) => createViewer(db, { scope: projects, opencodeSessions, guestOf: remoteGuestOf }), people: (setting) => syncPeople(db, setting) })
// loopback only, and never on the remote allowlist: counts since start, no login or secret
app.get('/api/remote-entry', (c) => c.json(remote.status()))
// loopback only, and only for the desktop app that started this viewer with an owner token: a
// pairing code (src/remote-pair.ts). Without a token the route does not exist.
if (ownerToken) app.post('/api/remote-entry/code', remoteCodeRoute(remote, ownerToken))
// #637: main's report of its update state, and the request a paired device made since; loopback only,
// only with the owner token. It starts nothing: main decides on its own state.
if (ownerToken) app.post('/api/remote-entry/update', remoteUpdateReportRoute(update, ownerToken))
// shared project: every open session of a project, idle or not, for main's check before a guest's agents
// go on (electron/remote-entry.cjs); loopback only, only with the owner token
if (ownerToken) app.get('/api/remote-entry/sessions', openSessionsRoute(db, ownerToken))

// #787 All view: the merged lists and the hub's state, loopback only and behind the gate secret (src/all-routes.ts)
allRoutes(app, { channel: allChannel, gate: sharedSet.gate, local: (path, init) => app.request(path, init) })
app.get('/*', staticFiles('./public'))

startLocalViewer(app, port)
console.log(`agent-inbox viewer on http://127.0.0.1:${port}`)
