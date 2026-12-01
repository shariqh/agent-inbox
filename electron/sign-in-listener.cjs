'use strict'
// The shared location's browser sign-in, on the Mac the person sits at (architecture notes in
// docs/architecture/remote-inbox.md). The page asks for a listener (`listen`), asks its hub for
// Google's sign-in address with this listener's port, and hands the address here (`open`). Main opens
// it in the person's browser through the app's web-link opener, so their Settings → Links choice holds
// (never an embedded window: Google forbids it), and waits for Google to send the browser back to
// `http://127.0.0.1:<port>/?code=…&state=…`. The code goes back to the page, which gives it to the hub;
// the hub alone holds the PKCE verifier and the client secret, so the code is useless anywhere else.
//
// The address must be Google's sign-in for installed apps
// (https://developers.google.com/identity/protocols/oauth2/native-app, read 2026-12-01), returning to
// exactly this listener, for drive.file only, with S256 PKCE and a state; anything else opens nothing.
// The listener binds 127.0.0.1 only, one at a time, for 10 minutes, and answers once: `GET /` with this
// port's Host and the opened address's state (compared in constant time). Any other request gets an
// empty 400 or 404 and changes nothing, so another program on this Mac can neither finish nor end the
// sign-in. The page it answers holds nothing from the request. The log names the host and the outcome
// word only, never the code, the state or the address.
//
// The hop: Google's address carries the state, the challenge and this port, and a Settings → Links rule
// that names a browser puts the opened address on a command line (`open -a <app> -- <address>`), where
// any local user reads it with ps. So the opener never gets it: it gets `http://127.0.0.1:<port>/go/<token>`
// (32 random bytes), and the first GET of that answers 302 to Google's address. A second GET of the hop
// means two programs have it, so the sign-in ends at once with `interrupted`: whichever asks first, the
// person's own browser always asks too, and the attack fails closed. Any other `/go/…` is a 404.
//
// With the test switch (AGENT_INBOX_SHARED_TEST, an unpackaged app only), the stand-in for Google's
// address is taken too, and it is never opened in a browser: it gets ONE plain GET, no redirect
// followed, and the stand-in then plays the browser.
//
// Policy only, with every dependency injected (the server factory, the opener, the fetch, the timers
// and the clock), so test/sign-in-listener.test.ts runs on a real loopback socket with no browser.
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto')
const http = require('node:http')
const { GOOGLE_CLIENT_ID, sharedTestOrigin } = require('./shared-vault.cjs')

const AUTH_PATH = '/o/oauth2/v2/auth'
const AUTH_ADDRESS = `https://accounts.google.com${AUTH_PATH}`
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const LIFETIME_MS = 10 * 60_000
const URL_MAX = 2048
const HOST = '127.0.0.1'
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const STATE = /^[A-Za-z0-9_-]{43,128}$/
// what the hub takes back (src/shared-location.ts finish)
const CODE = /^[\x21-\x7e]{1,512}$/
const ERROR = /^[\x21-\x7e]{1,200}$/
const TEST_GET_MS = 5_000
// exactly the hub's nine parameters (src/shared-google.ts startSignIn), each once, and nothing else
const PARAMETERS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state', 'access_type', 'prompt']
const HOP_PREFIX = '/go/'
const HOP = /^[A-Za-z0-9_-]{43}$/

const page = (sentence) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Agent Inbox</title>'
  + '<style>body{font:16px -apple-system,system-ui,sans-serif;margin:4em auto;max-width:32em;text-align:center}</style>'
  + `</head><body><p>${sentence}</p></body></html>`
const PAGE_CODE = page('You can close this tab and go back to Agent Inbox.')
const PAGE_ERROR = page('Sign-in was not finished. You can close this tab and go back to Agent Inbox.')
const PAGE_HEADERS = Object.freeze({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
  Connection: 'close',
})
const REFUSAL_HEADERS = Object.freeze({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' })
const HOP_HEADERS = Object.freeze({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Length': '0', Connection: 'close' })

const digest = (text) => createHash('sha256').update(text, 'utf8').digest()

/** The test switch's origin in an unpackaged app (src/shared-vault.ts reads the same rule); null packaged. */
function testOriginFor({ packaged, env }) {
  return packaged === true ? null : sharedTestOrigin(env?.AGENT_INBOX_SHARED_TEST)
}

/**
 * The address to open, the state it carries and whether it is the stand-in's, when `value` is
 * Google's sign-in for installed apps (or, with the test switch, the stand-in's) returning to
 * `http://127.0.0.1:<port>`; else null.
 */
function signInAddress(value, port, testOrigin) {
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
  if (field('redirect_uri') !== `http://${HOST}:${port}`) return null
  if (field('response_type') !== 'code' || field('scope') !== SCOPE || field('code_challenge_method') !== 'S256') return null
  if (field('access_type') !== 'offline' || field('prompt') !== 'consent') return null
  if (!CHALLENGE.test(field('code_challenge')) || !STATE.test(field('state')) || !GOOGLE_CLIENT_ID.test(field('client_id'))) return null
  return { href: url.href, state: field('state'), test }
}

/**
 * The listener: `listen(owner)` → `{ port }` or null, `open(owner, url)` → one answer, `cancel(owner)`,
 * and `closeAll()` when the app quits. `owner` is the webContents that asked: only it may open or
 * cancel, and its `destroyed` event closes the listener.
 */
function createSignInListener(options) {
  const {
    openWebLink,
    createServer = http.createServer,
    testOrigin = null,
    fetchImpl = (...args) => fetch(...args),
    setTimeout: schedule = setTimeout,
    clearTimeout: unschedule = clearTimeout,
    now = Date.now,
    log = () => {},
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
    try {
      entry.server.close()
      entry.server.closeAllConnections?.()
    } catch {
      // never bound
    }
    log(`[agent-inbox] sign-in listener on ${HOST}: ${word}`)
    const bound = entry.bound
    entry.bound = null
    bound?.(null)
    entry.settle?.(answer)
  }

  function refuse(res, status) {
    res.writeHead(status, REFUSAL_HEADERS)
    res.end()
  }

  function request(entry, req, res) {
    if (entry.closed || entry.answered) return refuse(res, 400)
    const target = req.url
    if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//')) return refuse(res, 400)
    let url
    try {
      url = new URL(target, `http://${HOST}`)
    } catch {
      return refuse(res, 400)
    }
    if (url.pathname.startsWith(HOP_PREFIX)) return hop(entry, req, res, url.pathname.slice(HOP_PREFIX.length))
    if (url.pathname !== '/') return refuse(res, 404)
    if (req.method !== 'GET' || req.headers.host !== `${HOST}:${entry.port}`) return refuse(res, 400)
    if (entry.expected === null || now() > entry.deadline) return refuse(res, 400)
    const query = url.searchParams
    const states = query.getAll('state')
    if (states.length !== 1 || !timingSafeEqual(digest(states[0]), entry.expected)) return refuse(res, 400)
    const codes = query.getAll('code')
    const errors = query.getAll('error')
    let answer = null
    if (codes.length === 1 && errors.length === 0 && CODE.test(codes[0])) answer = { code: codes[0], state: states[0] }
    else if (errors.length === 1 && codes.length === 0 && ERROR.test(errors[0])) answer = { error: errors[0] === 'access_denied' ? 'access_denied' : 'other' }
    if (answer === null) return refuse(res, 400)
    entry.answered = true
    res.once('close', () => finish(entry, answer.code === undefined ? 'error' : 'code', answer))
    res.writeHead(200, PAGE_HEADERS)
    res.end(answer.code === undefined ? PAGE_ERROR : PAGE_CODE)
  }

  // The hop: the first GET sends the browser on to Google's address; a second one ends the sign-in.
  function hop(entry, req, res, token) {
    if (entry.hop === null || !HOP.test(token) || !timingSafeEqual(digest(token), entry.hop)) return refuse(res, 404)
    if (req.method !== 'GET' || req.headers.host !== `${HOST}:${entry.port}` || now() > entry.deadline) return refuse(res, 400)
    if (entry.hopped) {
      entry.answered = true
      res.once('close', () => finish(entry, 'interrupted', { problem: 'interrupted' }))
      return refuse(res, 400)
    }
    entry.hopped = true
    res.writeHead(302, { ...HOP_HEADERS, Location: entry.href })
    res.end()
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

  return Object.freeze({
    listen(owner) {
      if (current !== null) finish(current, 'replaced', { problem: 'cancelled' })
      return new Promise((resolve) => {
        const entry = {
          owner, server: null, port: null, timer: null, deadline: now() + LIFETIME_MS, expected: null,
          href: null, hop: null, hopped: false, opened: false, answered: false, closed: false, settle: null, gone: null,
          // the listen promise until the port is bound: a listen that replaces this one resolves it null
          bound: resolve,
        }
        entry.gone = () => finish(entry, 'closed', { problem: 'cancelled' })
        current = entry
        entry.timer = schedule(() => finish(entry, 'timeout', { problem: 'timeout' }), LIFETIME_MS)
        entry.timer?.unref?.()
        try {
          owner?.once?.('destroyed', entry.gone)
          entry.server = createServer()
          entry.server.requestTimeout = 10_000
          entry.server.headersTimeout = 5_000
          entry.server.on('request', (req, res) => request(entry, req, res))
          entry.server.once('error', () => finish(entry, 'failed', { problem: 'cancelled' }))
          entry.server.listen({ port: 0, host: HOST, exclusive: true }, () => {
            const bound = entry.server.address()
            if (entry.closed || bound === null || typeof bound !== 'object' || bound.address !== HOST) {
              return finish(entry, 'failed', { problem: 'cancelled' })
            }
            entry.port = bound.port
            entry.bound = null
            resolve({ port: bound.port })
          })
        } catch {
          finish(entry, 'failed', { problem: 'cancelled' })
        }
      })
    },

    async open(owner, value) {
      const entry = current
      if (entry === null || entry.owner !== owner || entry.port === null || entry.opened) return { problem: 'no_listener' }
      entry.opened = true
      const address = signInAddress(value, entry.port, testOrigin)
      if (address === null) {
        finish(entry, 'bad_url', null)
        return { problem: 'bad_url' }
      }
      entry.expected = digest(address.state)
      const answer = new Promise((resolve) => { entry.settle = resolve })
      let started
      if (address.test) started = await testGet(address.href)
      else {
        const token = randomBytes(32).toString('base64url')
        entry.href = address.href
        entry.hop = digest(token)
        started = await browser(`http://${HOST}:${entry.port}${HOP_PREFIX}${token}`)
      }
      if (!started) finish(entry, 'browser', { problem: 'browser' })
      return answer
    },

    cancel(owner) {
      if (current !== null && current.owner === owner) finish(current, 'cancelled', { problem: 'cancelled' })
    },

    closeAll() {
      if (current !== null) finish(current, 'quit', { problem: 'cancelled' })
    },
  })
}

module.exports = { AUTH_ADDRESS, LIFETIME_MS, createSignInListener, signInAddress, testOriginFor }
