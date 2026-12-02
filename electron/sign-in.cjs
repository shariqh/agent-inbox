'use strict'
// The shared location's browser sign-in, on the Mac the person sits at (architecture notes in
// docs/architecture/remote-inbox.md). The page starts a wait (`begin`, inside the press), asks its hub
// for Google's sign-in address, and hands the address here (`open`). Main checks it and opens it in the
// person's browser through the app's web-link opener, so their Settings → Links choice holds (never an
// embedded window: Google forbids it). Google then sends the browser to the app's redirect link,
// `com.googleusercontent.apps.<the client ID's first part>:/oauth2redirect?code=…&state=…`, which macOS
// hands to this app (`open-url`, the scheme being declared in the app's Info.plist); `link` takes it.
// The code goes back to the page, which gives it to the hub; the hub alone holds the PKCE verifier, so
// the code is useless anywhere else.
//
// The address must be Google's sign-in for installed apps
// (https://developers.google.com/identity/protocols/oauth2/native-app, read 2026-12-01) for this app's
// client, returning to exactly its redirect link, for drive.file only, with S256 PKCE and a state;
// anything else opens nothing. The address itself is opened: the answer can only come back through a
// link opened in this person's own login session, and a code is useless without the verifier.
//
// Any web page or program can ask the system to open a link with this scheme, at any time and as often
// as it likes. A link is taken only when its scheme and path are exactly the redirect, a sign-in begun
// by one of this app's windows is waiting and less than 10 minutes old, and its state is the waiting
// one (compared in constant time). Any other link changes nothing: a waiting sign-in goes on. The log
// names the outcome word only, never the link, the code or the state.
//
// With the test switch (AGENT_INBOX_SHARED_TEST, an unpackaged app only), the stand-in for Google's
// address is taken too, and it is never opened in a browser: it gets ONE plain GET, no redirect
// followed. The stand-in cannot follow a custom-scheme link, so the link comes back through the test
// door (`startTestDoor`): a loopback port that takes one link per POST and hands it to `link`, exactly
// as `open-url` does. A packaged app has no test origin, and the door is never opened there.
//
// Policy only, with every dependency injected (the opener, the fetch, the timers, the clock, the
// window focus and the server factory), so test/sign-in.test.ts runs with no browser and no Electron.
const { createHash, timingSafeEqual } = require('node:crypto')
const http = require('node:http')
const { sharedTestOrigin } = require('./shared-vault.cjs')

const AUTH_PATH = '/o/oauth2/v2/auth'
const AUTH_ADDRESS = `https://accounts.google.com${AUTH_PATH}`
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const LIFETIME_MS = 10 * 60_000
const URL_MAX = 2048
const REDIRECT_PATH = ':/oauth2redirect'
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const STATE = /^[A-Za-z0-9_-]{43,128}$/
// what the hub takes back (src/shared-location.ts finish)
const CODE = /^[\x21-\x7e]{1,512}$/
const ERROR = /^[\x21-\x7e]{1,200}$/
const TEST_GET_MS = 5_000
// exactly the hub's nine parameters (src/shared-google.ts startSignIn), each once, and nothing else
const PARAMETERS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state', 'access_type', 'prompt']
const HOST = '127.0.0.1'

const digest = (text) => createHash('sha256').update(text, 'utf8').digest()

/** The test switch's origin in an unpackaged app (src/shared-vault.ts reads the same rule); null packaged. */
function testOriginFor({ packaged, env }) {
  return packaged === true ? null : sharedTestOrigin(env?.AGENT_INBOX_SHARED_TEST)
}

/**
 * The address to open, the state it carries and whether it is the stand-in's, when `value` is Google's
 * sign-in for installed apps (or, with the test switch, the stand-in's) for `client` and returning to
 * its redirect link; else null.
 */
function signInAddress(value, client, testOrigin) {
  if (client === null || typeof client !== 'object') return null
  if (typeof value !== 'string' || value.length > URL_MAX || value.includes('#')) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.username !== '' || url.password !== '' || url.search === '') return null
  const at = `${url.origin}${url.pathname}`
  const test = typeof testOrigin === 'string' && at === `${testOrigin}${AUTH_PATH}`
  if (at !== AUTH_ADDRESS && !test) return null
  const query = url.searchParams
  if ([...query.keys()].length !== PARAMETERS.length || PARAMETERS.some((name) => query.getAll(name).length !== 1)) return null
  const field = (name) => query.get(name)
  if (field('client_id') !== client.id || field('redirect_uri') !== client.redirect) return null
  if (field('response_type') !== 'code' || field('scope') !== SCOPE || field('code_challenge_method') !== 'S256') return null
  if (field('access_type') !== 'offline' || field('prompt') !== 'consent') return null
  if (!CHALLENGE.test(field('code_challenge')) || !STATE.test(field('state'))) return null
  return { href: url.href, state: field('state'), test }
}

/**
 * The query of `value` when it is exactly `client`'s redirect link (its scheme, compared as a scheme is,
 * without regard to case, and its path) with a query; else null. A fragment is dropped.
 */
function redirectQuery(value, client) {
  if (client === null || typeof client !== 'object' || typeof value !== 'string' || value.length > URL_MAX) return null
  const mark = value.indexOf('?')
  if (mark < 0) return null
  const head = value.slice(0, mark)
  const colon = head.indexOf(':')
  if (colon < 0 || head.slice(0, colon).toLowerCase() !== client.scheme.toLowerCase() || head.slice(colon) !== REDIRECT_PATH) return null
  const rest = value.slice(mark + 1)
  const hash = rest.indexOf('#')
  return new URLSearchParams(hash < 0 ? rest : rest.slice(0, hash))
}

/**
 * The sign-in: `begin(owner)` → true or false, `open(owner, url)` → one answer, `cancel(owner)`,
 * `link(value)` → the outcome word (what macOS or the test door delivered), and `closeAll()` when the
 * app quits. `owner` is the webContents that began it: only it may open or cancel, and its `destroyed`
 * event ends the wait. `client` is electron/google-client.cjs appClient's; with none, nothing begins.
 */
function createSignIn(options) {
  const {
    client = null,
    openWebLink,
    testOrigin = null,
    fetchImpl = (...args) => fetch(...args),
    setTimeout: schedule = setTimeout,
    clearTimeout: unschedule = clearTimeout,
    now = Date.now,
    log = () => {},
    focus = () => {},
  } = options
  let current = null

  function finish(entry, word, answer) {
    if (entry.closed) return
    entry.closed = true
    if (current === entry) current = null
    unschedule(entry.timer)
    try {
      entry.owner?.removeListener?.('destroyed', entry.gone)
    } catch {
      // a window already gone
    }
    log(`[agent-inbox] sign-in: ${word}`)
    entry.settle?.(answer)
  }

  // ONE plain GET to the stand-in's address: no redirect followed, the answer read and dropped
  async function testGet(href) {
    try {
      const res = await fetchImpl(href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TEST_GET_MS) })
      await res.body?.cancel().catch(() => {})
      return true
    } catch {
      return false
    }
  }

  async function browser(href) {
    try {
      return (await openWebLink(href)) === true
    } catch {
      return false
    }
  }

  // the answer a delivered link carries for `entry`, or null when it is not the one waited for
  function answerOf(entry, value) {
    const query = redirectQuery(value, client)
    if (query === null || entry === null || entry.closed || entry.expected === null || now() > entry.deadline) return null
    const states = query.getAll('state')
    if (states.length !== 1 || !timingSafeEqual(digest(states[0]), entry.expected)) return null
    const codes = query.getAll('code')
    const errors = query.getAll('error')
    if (codes.length === 1 && errors.length === 0 && CODE.test(codes[0])) return { code: codes[0], state: states[0] }
    if (errors.length === 1 && codes.length === 0 && ERROR.test(errors[0])) return { error: errors[0] === 'access_denied' ? 'access_denied' : 'other' }
    return null
  }

  return Object.freeze({
    begin(owner) {
      if (client === null) return false
      if (current !== null) finish(current, 'replaced', { problem: 'cancelled' })
      const entry = { owner, deadline: now() + LIFETIME_MS, timer: null, expected: null, opened: false, closed: false, settle: null, gone: null }
      entry.gone = () => finish(entry, 'closed', { problem: 'cancelled' })
      current = entry
      entry.timer = schedule(() => finish(entry, 'timeout', { problem: 'timeout' }), LIFETIME_MS)
      entry.timer?.unref?.()
      try {
        owner?.once?.('destroyed', entry.gone)
      } catch {
        // a window that cannot tell us it goes: the timer still ends the wait
      }
      return true
    },

    async open(owner, value) {
      const entry = current
      if (entry === null || entry.owner !== owner || entry.opened || now() > entry.deadline) return { problem: 'no_wait' }
      entry.opened = true
      const address = signInAddress(value, client, testOrigin)
      if (address === null) {
        finish(entry, 'bad_url', null)
        return { problem: 'bad_url' }
      }
      entry.expected = digest(address.state)
      const answer = new Promise((resolve) => { entry.settle = resolve })
      const started = address.test ? await testGet(address.href) : await browser(address.href)
      if (!started) finish(entry, 'browser', { problem: 'browser' })
      return answer
    },

    cancel(owner) {
      if (current !== null && current.owner === owner) finish(current, 'cancelled', { problem: 'cancelled' })
    },

    link(value) {
      const entry = current
      const answer = answerOf(entry, value)
      if (answer === null) {
        log('[agent-inbox] sign-in link: ignored')
        return 'ignored'
      }
      const word = answer.code === undefined ? 'error' : 'code'
      log(`[agent-inbox] sign-in link: ${word}`)
      finish(entry, word, answer)
      try {
        focus(entry.owner)
      } catch {
        // a window already gone
      }
      return word
    },

    closeAll() {
      if (current !== null) finish(current, 'quit', { problem: 'cancelled' })
    },
  })
}

/**
 * The test door, for a real unpackaged app run in test mode (the picture rig): when, and only when,
 * `testOrigin` is the test switch's loopback origin (null in a packaged app), a listener on 127.0.0.1
 * takes one link as the body of each `POST /` and hands it to `deliver`, exactly as `open-url` does. It
 * answers 204 whatever came of it, and prints its port. Anything else is 404; a body over 2,048 bytes
 * is 413. Answers the server, or null when there is no door.
 */
function startTestDoor({ testOrigin, deliver, createServer = http.createServer, log = () => {} }) {
  if (sharedTestOrigin(testOrigin) === null) return null
  const server = createServer((req, res) => {
    const refuse = (status) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
      res.end()
    }
    if (req.method !== 'POST' || req.url !== '/') {
      req.resume()
      return refuse(404)
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= URL_MAX) chunks.push(chunk)
    })
    req.on('end', () => {
      if (size > URL_MAX) return refuse(413)
      try {
        deliver(Buffer.concat(chunks).toString('utf8'))
      } catch {
        // the handler logs its own word
      }
      refuse(204)
    })
  })
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000
  server.listen({ port: 0, host: HOST, exclusive: true }, () => {
    const bound = server.address()
    if (bound !== null && typeof bound === 'object') log(`[agent-inbox] sign-in test door on ${HOST}:${bound.port}`)
  })
  server.unref?.()
  return server
}

module.exports = { AUTH_ADDRESS, LIFETIME_MS, createSignIn, signInAddress, startTestDoor, testOriginFor }
