// scripts/look-proof/views.mjs: the two views of an Inbox that lives on another Mac. The other Mac (`studio`) runs
// a viewer whose real remote entry is on (src/viewer-remote.ts): a remote.json beside its store names one paired
// device of the owner's and one guest who sees the garden project. In front of that entry stands what Tailscale
// Serve does on a real tailnet: a small proxy on 127.0.0.1 that sets the hub's Host, the Tailscale login and the
// pairing secret, so every request still passes the app's own gate. In the page, a stand-in for the hub view's
// preload (electron/remote-preload.cjs) answers that the page is studio's, as the app's window would. A case may also
// ask, by view, for a stand-in of the app's launch bridge (electron/setup-preload.cjs), which a hub page never has.
//
// Every port goes through checkPort, so it lies in 4400-4499 and is never 4319 or 4392. Nothing here imports
// from src/.
import { createHash, randomBytes } from 'node:crypto'
import { Agent, createServer, request } from 'node:http'
import { UnsafeRunError, checkPort } from './env.mjs'

export const HUB = Object.freeze({ host: 'studio.example.ts.net', login: 'owner@example.com', guestLogin: 'guest@example.com' })

// the name the hub view gives the other Mac, which the page draws as "studio's Inbox"
const HUB_LABEL = 'studio'
// a secret as pairing hands it out: 32 random bytes as 43 base64url characters (src/viewer-remote.ts DEVICE_SECRET)
const SECRET = /^[A-Za-z0-9_-]{43}$/
// what the stand-in for Serve replaces, or drops when the browser sent it
const SERVE_HEADERS = Object.freeze(['host', 'origin', 'tailscale-user-login', 'tailscale-funnel-request', 'x-agent-inbox-device'])

/** A new pairing secret: 32 random bytes as 43 base64url characters. */
export function newSecret() {
  return randomBytes(32).toString('base64url')
}

/** What remote.json stores for a secret: the SHA-256 of its 43 ASCII characters, as lowercase hex. */
const secretSha256 = (secret) => createHash('sha256').update(secret, 'ascii').digest('hex')

function portProblem(port, what, taken) {
  const problem = checkPort(port)
  if (problem) return `${what}: ${problem}`
  if (!taken?.has(port)) return `${what}: port ${port} was not picked by this run`
  return null
}

/**
 * studio's remote.json: on, for the viewer on `viewerPort`, with its remote entry on `port`, one device of the
 * owner's and one guest who sees garden. Both ports must pass checkPort, be ones this run picked (`taken`), and
 * differ; the app itself only asks for a port of 1024 or more that is not the viewer's.
 */
export function remoteSetting({ viewerPort, port, ownerSecret, guestSecret, taken }) {
  const problems = [portProblem(viewerPort, 'the viewer', taken), portProblem(port, 'the remote entry', taken)].filter(Boolean)
  if (viewerPort === port) problems.push(`the viewer and the remote entry cannot share port ${port}`)
  for (const [what, secret] of [['the owner', ownerSecret], ['the guest', guestSecret]]) {
    if (typeof secret !== 'string' || !SECRET.test(secret)) problems.push(`${what}'s secret is not 43 base64url characters`)
  }
  if (problems.length > 0) throw new UnsafeRunError(problems.join('; '))
  return {
    schema: 1,
    enabled: true,
    viewerPort,
    port,
    host: HUB.host,
    logins: [HUB.login],
    devices: [{ id: '3f9c0a1b2d4e5f60', label: 'laptop', secretSha256: secretSha256(ownerSecret) }],
    guests: [{
      id: 'a1b2c3d4e5f60718',
      label: 'guest laptop',
      secretSha256: secretSha256(guestSecret),
      login: HUB.guestLogin,
      projects: ['garden'],
      name: 'Guest',
    }],
  }
}

/**
 * The headers a request reaches studio's remote entry with, as Serve and the hub view send them: the hub's
 * Host, the Tailscale login, the pairing secret, and an Origin of https://<host> only when the browser sent one.
 * Whatever the browser sent for those, and a Tailscale-Funnel-Request, is dropped.
 */
export function proxiedHeaders(incoming, who) {
  const out = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (!SERVE_HEADERS.includes(name.toLowerCase())) out[name] = value
  }
  const sentOrigin = Object.keys(incoming).some((name) => name.toLowerCase() === 'origin')
  out.host = HUB.host
  out['tailscale-user-login'] = who.login
  out['x-agent-inbox-device'] = who.secret
  if (sentOrigin) out.origin = `https://${HUB.host}`
  return out
}

/**
 * The stand-in for Tailscale Serve: listens on 127.0.0.1:<listenPort> and passes each request, its target as
 * sent, to 127.0.0.1:<targetPort> with proxiedHeaders. Both ports must pass checkPort and be ones this run picked
 * (`taken`), as remoteSetting's are. The gate and everything behind it are the app's own.
 */
export async function startHeaderProxy({ listenPort, targetPort, who, taken }) {
  const problems = [portProblem(listenPort, 'the proxy', taken), portProblem(targetPort, 'the remote entry', taken)].filter(Boolean)
  if (listenPort === targetPort) problems.push(`the proxy and the remote entry cannot share port ${listenPort}`)
  if (problems.length > 0) throw new UnsafeRunError(problems.join('; '))
  // its own connections, so close() leaves none open to the entry
  const agent = new Agent({ keepAlive: false })
  const server = createServer((req, res) => {
    const forward = request({
      host: '127.0.0.1',
      port: targetPort,
      method: req.method,
      path: req.url,
      headers: proxiedHeaders(req.headers, who),
      agent,
    }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    })
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
      res.end('the remote entry did not answer')
    })
    req.pipe(forward)
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen({ port: listenPort, host: '127.0.0.1', exclusive: true }, done)
  })
  return {
    port: listenPort,
    close() {
      return new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
        agent.destroy()
      })
    },
  }
}

/**
 * Source for the page's start-up script that stands in for electron/remote-preload.cjs: the hub view's bridge,
 * answering that this page is studio's and online, so the page draws "studio's Inbox" (public/hub-mode.js).
 */
export function deskBridge(version) {
  const answer = JSON.stringify({ mode: 'hub', label: HUB_LABEL, state: 'online', version })
  return `window.agentInboxDesk = {
    connection: async () => (${answer}),
    onConnection: () => () => {},
    available: async () => ({ open: false }),
    filesAvailable: async () => ({ files: false }),
  }`
}

/**
 * Source for a page case's start-up script that stands in for electron/remote-preload.cjs when studio does not
 * answer: the hub view's bridge for studio, retrying, whose retry fails, so electron/remote-offline.js draws
 * "Can’t reach studio".
 */
export function offlineBridge() {
  const answer = JSON.stringify({ mode: 'hub', label: HUB_LABEL, state: 'retrying', version: null })
  return `window.agentInboxDesk = {
    connection: async () => (${answer}),
    onConnection: () => () => {},
    retry: async () => ({ ok: false }),
  }`
}

// the launch the stand-in's start names once it is starting Copilot, as main names a launch once it has a row
const STAND_IN_LAUNCH = 'look-proof-launch'

/**
 * Source for the page's start-up script that stands in for the app's launch bridge (window.agentInboxLaunch,
 * electron/setup-preload.cjs) on this Mac's own window: launches granted and the switch on, so New session opens its
 * native dialog (public/launch-ui.js). It answers with fixed values, launches nothing and changes nothing: a start
 * says it is starting Copilot and never ends until it is stopped, so the page holds a start in flight; every setting
 * and action answers that it was not done. It has no chooseFolder, so New session starts in a folder it lists, or none.
 */
export function launchBridge() {
  const state = JSON.stringify({ owned: true, enabled: true, available: true, canEnable: true, terminal: 'terminal' })
  const launch = JSON.stringify(STAND_IN_LAUNCH)
  return `window.agentInboxLaunch = (() => {
    const no = async () => ({ ok: false, error: 'The proof tool\u2019s stand-in does not do this.' })
    let progress = null
    let started = null
    const start = (request) => new Promise((resolve) => {
      started = resolve
      if (progress) progress('copilot', ${launch}, request && request.startId)
    })
    return {
      available: async () => (${state}),
      start,
      continueChat: start,
      stop: async () => {
        const done = started
        started = null
        if (done) done({ ok: false, error: 'It was stopped before the session started.' })
        return { ok: true, status: 'stopping' }
      },
      onStartProgress: (listener) => {
        progress = typeof listener === 'function' ? listener : null
        return true
      },
      setEnabled: no, setMaxSessions: no, chooseWorktreeRoot: no, resetWorktreeRoot: no,
      close: no, resume: no, resumeWithBudget: no, approve: no, takeOver: no, openWorktree: no, removeWorktree: no, forget: no,
    }
  })()`
}

/**
 * The start-up source for one view of a case: `desk` (deskBridge, on a hub page; undefined on this Mac's) and, after
 * it, launchBridge when the case lists the view under `bridges.launch` and it is this Mac's (the app gives the launch
 * bridge only to its own window). Undefined when there is neither.
 */
export function bridgeSource(c, view, desk) {
  const launch = view === 'this-mac' && c.bridges?.launch?.includes(view) ? launchBridge() : undefined
  const parts = [desk, launch].filter((part) => part !== undefined)
  return parts.length > 0 ? parts.join('\n') : undefined
}
