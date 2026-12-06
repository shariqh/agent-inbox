'use strict'
// The hub's Google Drive in This Mac's own Settings (Settings slice 2, decision 4), main's half on the
// connecting Mac. On a Mac that shows another Mac's Inbox (the hub), Settings is this Mac's page, which
// runs on 127.0.0.1 and cannot call the hub (another origin, no device header). It asks this module
// instead, through one owned channel (agentInboxConnect, electron/hub-view.cjs): a hub id and one of five
// action words, with a body the module rebuilds by the hub's own rules (src/shared-location.ts). The page
// never names a path, a header or an address.
//
// Main builds every request itself, in this order of checks, each with its own reason word: the request
// is one of the five actions with exactly the hub's body (`bad_request`, nothing sent), the id is the
// hub the connection has now (`not_found`), the connection sees it online (`unreachable`) and on 3.3.0
// or newer (`old_hub`; the routes arrived in 3.2.0 and the browser sign-in with the app's own client in
// 3.3.0, #687), no other call is in flight and fewer than 60 went in the last minute (`too_many`), then
// at least 500 ms since the last (waited out, then the hub is looked up again). The request goes through the
// connection's hub fetch only (electron/remote-connect.cjs): the hub's origin, the device header added
// there, no redirect, a timeout; a POST carries `Origin` of exactly the hub's origin, which its gate
// needs, and `Content-Type`; no other header. A 403 is `old_hub` from a hub that probed older than the
// release, else `not_paired`. Only an answer carrying the hub's marker is read (`unreachable`
// otherwise), at most 256 KB, and it is rebuilt field by field: a state word the page knows, strings
// clamped, counts checked, a folder link only https. Anything else is dropped. A refusal word is kept
// only when the page has a sentence for it, else `failed`.
//
// What never passes in either direction: the device secret (it stays inside the hub fetch), the gate
// secret of this Mac's own listener (this module has no access to it), the hub's tokens, the sign-in's
// verifier and the authorization code (the code is the page's, and goes only as the body of finish).
// A refusal logs its reason word only: no host, id, path, address or code. The sign-in runs in the page
// through the existing agentInboxShared begin, open and cancel, and this channel's connect and finish.
//
// Policy only, with the connection, the clock and the log injected, so test/hub-shared.test.ts runs no
// fetch. Architecture notes: docs/architecture/remote-inbox.md.
const { discard, marked, readJson } = require('./remote-connect-rules.cjs')

const ACTIONS = Object.freeze(['status', 'connect', 'finish', 'disconnect', 'projects'])
// the route table: method and path under the hub's origin. The page's word picks a row; it never sends a path.
const ROUTES = Object.freeze({
  status: Object.freeze({ method: 'GET', path: 'api/shared-location' }),
  connect: Object.freeze({ method: 'POST', path: 'api/shared-location/connect' }),
  finish: Object.freeze({ method: 'POST', path: 'api/shared-location/finish' }),
  disconnect: Object.freeze({ method: 'POST', path: 'api/shared-location/disconnect' }),
  projects: Object.freeze({ method: 'POST', path: 'api/shared-location/projects' }),
})
// the first release that signs in with the app's own client, which the page's Connect needs
const SHARED_FROM = '3.3.0'
const BODY_MAX = 256 * 1024
const GAP_MS = 500
const PER_MINUTE = 60
const MINUTE_MS = 60_000
// a finish may wait for Google to exchange the code
const FETCH_MS = 20_000
const HUB_ID = /^[0-9a-f]{8}$/
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
// src/shared-location.ts STATE, CODE, ERROR, CONTROL and parseProjects
const STATE = /^[A-Za-z0-9_-]{1,128}$/
const CODE = /^[\x21-\x7e]{1,512}$/
const ERROR = /^[\x21-\x7e]{1,200}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/
const NAMES_MAX = 200
const NAME_MAX = 200
const EMAIL_MAX = 320
const LINK_MAX = 2048
const FAILURES_MAX = 32
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
// the hub's own reserved projects (public/reserved-projects.js), compared in a test
const RESERVED_PROJECTS = Object.freeze(['@sessions', '@mesh', '@relay'])
const STATES = new Set(['unavailable', 'unreadable', 'disconnected', 'waiting', 'connected', 'needs_reconnect'])
// the words public/shared-settings.js draws a sentence for (its PROBLEMS), compared in a test
const PAGE_WORDS = Object.freeze([
  'bad_client', 'blocked', 'browser', 'busy', 'denied', 'expired', 'newer_file', 'no_bridge', 'no_client', 'no_keychain', 'no_lasting_signin',
  'no_wait', 'offline', 'other_account', 'refused', 'revoke_failed', 'stale',
])
// what the routes themselves refuse with, which the page draws as no sentence of its own
const ROUTE_WORDS = Object.freeze(['bad_request', 'connected', 'unavailable'])
// this Mac's main speaking about the hub itself
const MAIN_WORDS = Object.freeze(['failed', 'not_found', 'not_paired', 'old_hub', 'too_many', 'unreachable'])
const REFUSALS = Object.freeze([...PAGE_WORDS, ...ROUTE_WORDS, ...MAIN_WORDS])
// the words the hub may send: never one of main's own
const HUB_WORDS = new Set([...PAGE_WORDS, ...ROUTE_WORDS])
const PROBLEM_WORDS = new Set(PAGE_WORDS)
// public/shared-settings.js SHARED_REASONS and PAUSES keys
const FAILURE_WORDS = new Set([
  'offline', 'drive_busy', 'storage_full', 'refused', 'upload_host', 'changed', 'mismatch', 'not_found', 'too_large', 'unreadable',
  'not_a_document', 'gave_up', 'link',
])
const PAUSE_WORDS = new Set(['offline', 'busy', 'storage_full', 'upload_host'])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isPlainObject = (value) => isObject(value) && Object.getPrototypeOf(value) === Object.prototype
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const time = (value) => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value))
const httpsLink = (value) => typeof value === 'string' && value.length <= LINK_MAX && value.startsWith('https://') && !CONTROL_OR_SPACE.test(value)
const projectName = (value) => typeof value === 'string' && value.length >= 1 && value.length <= NAME_MAX && !CONTROL.test(value) && !RESERVED_PROJECTS.includes(value)

/** Whether `version` is plain x.y.z and older than `than`; false for any other string (a 403 from such a hub is not_paired). */
function isOlder(version, than) {
  if (typeof version !== 'string' || !VERSION.test(version)) return false
  const left = VERSION.exec(version).slice(1).map(BigInt)
  const right = VERSION.exec(than).slice(1).map(BigInt)
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index]
  }
  return false
}

/**
 * The request a page's call stands for, built from fresh copies of what it sent: `{ route, body }` where
 * `body` is the JSON text (or undefined for a GET), or null when it is not exactly an action with the hub's
 * own body shape. Reads each value of `args` once.
 */
function buildRequest(action, args) {
  if (typeof action !== 'string' || !Object.hasOwn(ROUTES, action) || !Array.isArray(args)) return null
  const route = ROUTES[action]
  const given = Array.from(args)
  if (action === 'status') return given.length === 0 ? { route, body: undefined } : null
  if (given.length !== 1 || !isPlainObject(given[0])) return null
  const body = given[0]
  const keys = Object.keys(body).sort().join(',')
  if (action === 'connect' || action === 'disconnect') return keys === '' ? { route, body: '{}' } : null
  if (action === 'finish') {
    const { state } = body
    if (typeof state !== 'string' || !STATE.test(state)) return null
    if (keys === 'code,state') return typeof body.code === 'string' && CODE.test(body.code) ? { route, body: JSON.stringify({ state, code: body.code }) } : null
    if (keys === 'error,state') return typeof body.error === 'string' && ERROR.test(body.error) ? { route, body: JSON.stringify({ state, error: body.error }) } : null
    return null
  }
  // projects
  if (keys !== 'all,names' || typeof body.all !== 'boolean' || !Array.isArray(body.names) || body.names.length > NAMES_MAX) return null
  const names = Array.from(body.names)
  if (!names.every(projectName)) return null
  return { route, body: JSON.stringify({ all: body.all, names }) }
}

const names = (value) => (Array.isArray(value) ? value.filter(projectName).slice(0, NAMES_MAX) : [])

/** The hub's status (src/shared-location.ts SharedStatus), rebuilt field by field; null for a state the page does not know. */
function readStatus(value) {
  if (!isObject(value) || typeof value.state !== 'string' || !STATES.has(value.state)) return null
  const email = isObject(value.account) && typeof value.account.email === 'string' && value.account.email.length >= 1
    && value.account.email.length <= EMAIL_MAX && !CONTROL.test(value.account.email) ? value.account.email : null
  const projects = isObject(value.projects) ? value.projects : {}
  const shown = { all: projects.all === true, names: names(projects.names) }
  // a 3.3 hub does not list its open projects: the field is absent, not empty
  if (Array.isArray(projects.open)) shown.open = names(projects.open)
  const counts = isObject(value.counts) ? value.counts : {}
  const today = isObject(value.today) ? value.today : {}
  const failures = Array.isArray(value.failures)
    ? value.failures.filter(isObject).slice(0, FAILURES_MAX).map((failure) => ({
      reason: typeof failure.reason === 'string' && FAILURE_WORDS.has(failure.reason) ? failure.reason : 'refused',
      count: count(failure.count),
    }))
    : []
  const paused = isObject(value.paused) && typeof value.paused.reason === 'string' && PAUSE_WORDS.has(value.paused.reason) && time(value.paused.until)
    ? { reason: value.paused.reason, until: value.paused.until }
    : null
  let problem = null
  if (value.problem !== null && value.problem !== undefined) problem = typeof value.problem === 'string' && PROBLEM_WORDS.has(value.problem) ? value.problem : 'refused'
  return {
    available: value.available === true,
    kind: 'google-drive',
    label: 'Google Drive',
    state: value.state,
    built_in: value.built_in === true,
    account: isObject(value.account) ? { email } : null,
    folder: httpsLink(value.folder) ? value.folder : null,
    sign_in: isObject(value.sign_in) && time(value.sign_in.expires_at) ? { expires_at: value.sign_in.expires_at } : null,
    problem,
    projects: shown,
    counts: { shared: count(counts.shared), waiting: count(counts.waiting), failed: count(counts.failed) },
    failures,
    today: { files: count(today.files), bytes: count(today.bytes), files_limit: count(today.files_limit), bytes_limit: count(today.bytes_limit) },
    paused,
  }
}

/**
 * The shared location of the hub, for This Mac's own Settings. `connect()` is the connection controller
 * (its `connection()`, `hubBase(id)` and `hubFetch()`). `call(id, action, args)` answers for the active hub
 * `id` only and never rejects: the rebuilt answer, or `{ ok: false, reason }`.
 */
function createHubShared(options) {
  const delay = options.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const stamps = []
  let inFlight = false

  const log = (line) => {
    try {
      options.log?.(line)
    } catch {
      // a logger that throws changes nothing
    }
  }
  // the reason word is all a refusal logs
  const refused = (reason) => {
    log(`hub-shared: ${reason}`)
    return { ok: false, reason }
  }
  const clock = () => {
    try {
      const t = (options.now ?? Date.now)()
      return Number.isFinite(t) ? t : Number.NaN
    } catch {
      return Number.NaN
    }
  }
  const connectionOf = () => {
    try {
      return options.connect() ?? null
    } catch {
      return null
    }
  }

  /** `{ connect, base, version }` while the connection has hub `id` online on a release with the routes, else `{ word }`. */
  function resolve(id) {
    try {
      const connect = connectionOf()
      const current = connect === null ? null : connect.connection()
      if (!isObject(current) || current.mode !== 'hub' || current.id !== id) return { word: 'not_found' }
      const base = connect.hubBase(id)
      if (typeof base !== 'string') return { word: 'not_found' }
      if (current.state !== 'online') return { word: 'unreachable' }
      // as electron/hub-update.cjs reads it: a version that is not plain x.y.z is not one the routes can be trusted on
      if (typeof current.version !== 'string' || !VERSION.test(current.version) || isOlder(current.version, SHARED_FROM)) return { word: 'old_hub' }
      return { connect, base }
    } catch {
      return { word: 'not_found' }
    }
  }

  /** Whether the connection probed hub `id` on a release older than the routes' (read again, when a 403 comes). */
  function olderHub(connect, id) {
    try {
      const current = connect.connection()
      return isObject(current) && current.mode === 'hub' && current.id === id && isOlder(current.version, SHARED_FROM)
    } catch {
      return false
    }
  }

  function mayStart(t) {
    if (!Number.isFinite(t)) return false
    // a clock set back leaves stamps from the future, which would hold every call until it caught up
    while (stamps.length > 0 && stamps[stamps.length - 1] > t) stamps.pop()
    while (stamps.length > 0 && !(t - stamps[0] < MINUTE_MS)) stamps.shift()
    return stamps.length < PER_MINUTE
  }

  async function answer(action, response) {
    const body = await readJson(response, BODY_MAX)
    if (isObject(body) && body.ok === false) return refused(HUB_WORDS.has(body.reason) ? body.reason : 'failed')
    if (response.status !== 200 || !isObject(body)) return refused('failed')
    if (action === 'status' || action === 'finish') {
      const status = readStatus(body)
      return status === null ? refused('failed') : status
    }
    if (body.ok !== true) return refused('failed')
    if (action === 'connect') {
      return httpsLink(body.auth_url) && time(body.expires_at) ? { ok: true, auth_url: body.auth_url, expires_at: body.expires_at } : refused('failed')
    }
    if (action === 'disconnect') {
      const told = { ok: true, told_google: body.told_google === true }
      return body.problem === 'revoke_failed' ? { ...told, problem: 'revoke_failed' } : told
    }
    return { ok: true }
  }

  async function send(id, request, action) {
    const first = resolve(id)
    if (first.word !== undefined) return refused(first.word)
    const t = clock()
    if (!mayStart(t)) return refused('too_many')
    const wait = stamps.length === 0 ? 0 : Math.min(GAP_MS, Math.max(0, GAP_MS - (t - stamps[stamps.length - 1])))
    if (wait > 0) await delay(wait)
    // the hub may have been replaced while this waited
    const now = resolve(id)
    if (now.word !== undefined) return refused(now.word)
    const sentAt = clock()
    if (!Number.isFinite(sentAt)) return refused('failed')
    stamps.push(sentAt)
    const { connect, base } = now
    const init = { method: request.route.method, timeoutMs: FETCH_MS }
    if (request.route.method === 'POST') {
      // the hub's gate wants exactly its own origin on an unsafe method
      init.headers = { 'Content-Type': 'application/json', Origin: base.slice(0, -1) }
      init.body = request.body
    }
    let response
    try {
      response = await connect.hubFetch()(`${base}${request.route.path}`, init)
    } catch {
      return refused('unreachable')
    }
    if (!response || typeof response !== 'object') return refused('unreachable')
    if (response.status === 403) {
      await discard(response)
      return refused(olderHub(connect, id) ? 'old_hub' : 'not_paired')
    }
    if (!marked(response)) {
      await discard(response)
      return refused('unreachable')
    }
    if (response.status !== 200 && response.status !== 400) {
      await discard(response)
      return refused('failed')
    }
    return answer(action, response)
  }

  async function call(id, action, args) {
    try {
      // the body is rebuilt first, before anything waits: nothing the page changes later reaches the hub
      const request = buildRequest(action, args)
      if (request === null) return { ok: false, reason: 'bad_request' }
      if (typeof id !== 'string' || !HUB_ID.test(id)) return refused('not_found')
      if (inFlight) return refused('too_many')
      inFlight = true
      try {
        return await send(id, request, action)
      } finally {
        inFlight = false
      }
    } catch {
      return refused('failed')
    }
  }

  return Object.freeze({ call })
}

module.exports = {
  ACTIONS,
  BODY_MAX,
  GAP_MS,
  PER_MINUTE,
  REFUSALS,
  RESERVED_PROJECTS,
  SHARED_FROM,
  createHubShared,
}
