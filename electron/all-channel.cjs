'use strict'
// #787 All view: main's channel to the hub for the in-process viewer. The viewer names a route from the
// fixed table below (method and path with `:param` segments) and its parameters; main fills the path,
// checks every value, and sends the request through the connection's hub fetch only. The viewer never
// names an address, a header or a raw path, and never sees the device secret.
//
// The table has 16 reads (Home, Plans, Find's history and chats, and the usage panel) and the 19 writes
// their cards make. Each route carries the first hub release that serves it as the viewer needs it (its
// floor); a hub below a route's floor is `needs_update` for that route. A query newer than its route
// (`usage` on chats, `end_ms` on usage) has its own floor too, checked after the route's. Every route is on
// the hub's own REMOTE_ROUTES (src/viewer-remote.ts), checked in test/all-channel-table.test.ts.
//
// Main checks a request in the design's order, each refusal with its own word: the route and its values
// are in the table (`route`), the pairing is the owner's (`guest`), the connection is online (`refused`,
// `offline`, or `checking` while the pairing is checked again), the hub's version is at or above the
// route's floor and then each query's own floor (`needs_update`), and fewer than 6 reads or 4 writes are in
// flight (`busy`). The limits are the All view's own, not electron/hub-shared.cjs's: GET /api/usage has 11 s,
// every other read 4.5 s, and a body is at most 8 MB.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (The channel).

const { waitingHubFetch } = require('./attention-watch.cjs')
const { discard, marked, readJson } = require('./remote-connect-rules.cjs')

// the global main hands the holder over on, beside electron/shared-vault.cjs's VAULT_KEY
const ALL_CHANNEL_KEY = 'agent-inbox.all-channel'

const FLOOR = '2.12.0'
// GET /api/boards/tags and /api/boards/plans arrived in 2.25.2
const PLANS_FLOOR = '2.25.2'
const RELEASE_FLOOR = PLANS_FLOOR
// a chat's tokens (`usage=1`) and GET /api/usage arrived in 3.9.0; `end_ms` on /api/usage is release 2's own version
const USAGE_FLOOR = '3.9.0'
const USAGE_END_FLOOR = '3.15.0'

const READ_MS = 4_500

// one path segment; `.` and `..` would move the URL to another route
const PARAM = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,200}$/
const QUERY_RULES = Object.freeze({
  ids: (value) => /^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,49}$/.test(value),
  since_ms: (value) => /^\d{1,15}$/.test(value),
  all: (value) => value === '1',
  usage: (value) => value === '1',
  range: (value) => value === '24h' || value === '7d' || value === '30d',
  end_ms: (value) => /^\d{1,15}$/.test(value),
  project: (value) => value.length >= 1 && value.length <= 200 && value.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(value),
})

const route = (method, path, floor = FLOOR, query = [], { queryFloors = {}, deadlineMs = READ_MS } = {}) => Object.freeze({
  key: `${method} ${path}`, method, path, floor, query: Object.freeze(query), queryFloors: Object.freeze({ ...queryFloors }), deadlineMs,
})

const ALL_ROUTES = Object.freeze([
  route('GET', '/api/items'),
  route('GET', '/api/items/history'),
  route('GET', '/api/boards'),
  route('GET', '/api/boards/tags', PLANS_FLOOR),
  route('GET', '/api/boards/plans', PLANS_FLOOR, ['ids']),
  route('GET', '/api/boards/archived'),
  route('GET', '/api/boards/archived/summary'),
  route('GET', '/api/boards/archived/plans', FLOOR, ['ids']),
  route('GET', '/api/activity'),
  route('GET', '/api/activity/history', FLOOR, ['since_ms', 'project']),
  route('GET', '/api/links'),
  route('GET', '/api/issues'),
  route('GET', '/api/messages'),
  route('GET', '/api/projects/closed'),
  route('GET', '/api/chats', FLOOR, ['all', 'usage'], { queryFloors: { usage: USAGE_FLOOR } }),
  route('GET', '/api/usage', USAGE_FLOOR, ['range', 'end_ms'], { queryFloors: { end_ms: USAGE_END_FLOOR }, deadlineMs: 11_000 }),
  ...['resolve', 'acknowledge', 'dismiss', 'annotate', 'reply', 'snooze', 'stop-waiting', 'later'].map((action) => route('POST', `/api/items/:id/${action}`)),
  route('POST', '/api/boards/:id/archive'),
  route('POST', '/api/boards/:id/unarchive'),
  ...['annotate', 'snooze', 'stop-waiting', 'later', 'handled'].map((action) => route('POST', `/api/boards/:id/rows/:rowId/${action}`)),
  route('POST', '/api/projects/close'),
  route('POST', '/api/projects/reopen'),
  route('POST', '/api/sessions/:session/messages'),
  route('POST', '/api/messages/:id/withdraw'),
])
const BY_KEY = new Map(ALL_ROUTES.map((entry) => [entry.key, entry]))

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownKeys = (value) => (value === undefined ? [] : isPlainObject(value) ? Object.keys(value) : null)
// a value safe in a query string; the comma between ids stays as the hub's own page sends it
const queryValue = (value) => encodeURIComponent(value).replace(/%2C/g, ',')

/** The table's entry for `key`, or null. */
function entryFor(key) {
  return typeof key === 'string' ? BY_KEY.get(key) ?? null : null
}

/**
 * The hub-relative path for route `key` with its `:params` filled and its query appended, or null when
 * the key is not in the table, a parameter is missing, extra or not PARAM, or a query is not the route's
 * or breaks its rule.
 */
function routeFor(key, params, query) {
  const entry = entryFor(key)
  if (entry === null) return null
  const paramKeys = ownKeys(params)
  const queryKeys = ownKeys(query)
  if (paramKeys === null || queryKeys === null) return null
  const names = entry.path.split('/').filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1))
  if (paramKeys.length !== names.length || !paramKeys.every((name) => names.includes(name))) return null
  let path = entry.path
  for (const name of names) {
    const value = params[name]
    if (typeof value !== 'string' || !PARAM.test(value)) return null
    path = path.replace(`:${name}`, value)
  }
  // the hub's URL parser must read the same route that was checked
  if (new URL(path, 'https://hub.invalid').pathname !== path) return null
  if (!queryKeys.every((name) => entry.query.includes(name))) return null
  const parts = []
  for (const name of entry.query) {
    if (!queryKeys.includes(name)) continue
    const value = query[name]
    if (typeof value !== 'string' || !QUERY_RULES[name](value)) return null
    parts.push(`${name}=${queryValue(value)}`)
  }
  return { path: parts.length === 0 ? path : `${path}?${parts.join('&')}` }
}

const READS_MAX = 6
const WRITES_MAX = 4
const BODY_MAX = 8 * 1024 * 1024
const WRITE_BODY_MAX = 256 * 1024
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
// an ETag the viewer got from the hub, sent back as it came
const VALIDATOR = /^[\x20-\x7e]{1,512}$/
// reply is the one write sent twice: the hub's item_reply_intents replays it without a second reply
const REPLY = 'POST /api/items/:id/reply'
// readJson's answer for a body that stopped arriving; module-private, so no hub body can equal it
const TIMED_OUT = Object.freeze({})

/** Whether `version` is plain x.y.z at or above `floor`. */
function atLeast(version, floor) {
  if (typeof version !== 'string' || !VERSION.test(version)) return false
  const left = VERSION.exec(version).slice(1).map(BigInt)
  const right = VERSION.exec(floor).slice(1).map(BigInt)
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return true
}

// a version not known yet (the hub has not answered a probe this run) passes; the hub's gate still decides
const meetsFloor = (version, floor) => version === null || version === undefined || atLeast(version, floor)

/**
 * Main's channel to the hub for the in-process viewer. `holder` is what main hands over before the
 * viewer's import; it answers `not_ready` until `attach(connect)` gives it the connection
 * (electron/remote-connect.cjs). Nothing here rejects or logs.
 */
function createAllChannel(options) {
  const now = options.now ?? Date.now
  const setTimeoutFn = options.setTimeout ?? setTimeout
  const clearTimeoutFn = options.clearTimeout ?? clearTimeout
  let connect = null
  let unsubscribe = null
  // what this run knows of the current hub, started over when the connection names another
  let hubId = null
  let lastState = null
  let everOnline = false
  let since = null
  let rechecking = false
  let clockOffset = null
  // the stored pairing's guest flag, read once per connection change
  let owner = null
  let readsInFlight = 0
  let writesInFlight = 0

  const clock = () => {
    try {
      const t = now()
      return Number.isFinite(t) ? t : Date.now()
    } catch {
      return Date.now()
    }
  }
  const connectionOf = () => {
    try {
      const current = connect?.connection()
      return isPlainObject(current) && current.mode === 'hub' && typeof current.id === 'string' ? current : null
    } catch {
      return null
    }
  }

  // until the new read settles, status keeps the last answer for the same hub
  function readOwner(sameHub) {
    const memo = { value: sameHub ? owner?.value : undefined, promise: null }
    memo.promise = Promise.resolve()
      .then(() => connect.storedHub())
      .then((stored) => isPlainObject(stored) && stored.guest !== true, () => false)
      .then((value) => {
        memo.value = value
        return value
      })
    owner = memo
  }

  function heard(current) {
    if (!isPlainObject(current) || current.mode !== 'hub' || typeof current.id !== 'string') {
      hubId = null
      lastState = null
      everOnline = false
      since = null
      rechecking = false
      clockOffset = null
      readOwner(false)
      return
    }
    const sameHub = current.id === hubId
    if (!sameHub) {
      hubId = current.id
      lastState = null
      everOnline = false
      since = null
      rechecking = false
      clockOffset = null
    }
    if (current.state === 'online') {
      // a probe passed, so the pairing was checked again
      if (lastState !== 'online') rechecking = false
      everOnline = true
      since = null
    } else if (lastState === 'online') {
      since = new Date(clock()).toISOString()
    }
    lastState = current.state
    readOwner(sameHub)
  }

  /** The hub's state word, in the design's order. */
  function stateOf(current) {
    if (current.state === 'refused') return 'refused'
    if (!meetsFloor(current.version, RELEASE_FLOOR)) return 'needs_update'
    if (current.state === 'retrying' && current.reason === 'connecting' && !everOnline) return 'checking'
    if (current.state !== 'online') return 'offline'
    return rechecking ? 'checking' : 'online'
  }

  const guestScope = (current) => Array.isArray(current.scope)
  const inProcessNow = () => {
    try {
      return options.inProcess() === true
    } catch {
      return false
    }
  }

  function status() {
    try {
      if (connect === null) return { available: false, reason: 'not_ready', macs: [] }
      const current = connectionOf()
      const inProcess = inProcessNow()
      if (current === null) return { available: false, reason: inProcess ? 'no_hub' : 'not_in_process', macs: [] }
      const state = stateOf(current)
      const mac = {
        id: current.id,
        label: typeof current.label === 'string' ? current.label : '',
        state,
        since: state === 'online' ? null : since,
        version: typeof current.version === 'string' ? current.version : null,
        clock_offset_ms: clockOffset,
      }
      let reason = null
      if (!inProcess) reason = 'not_in_process'
      else if (guestScope(current) || owner?.value === false) reason = 'guest'
      else if (owner?.value !== true) reason = 'not_ready'
      else if (state === 'refused') reason = 'refused'
      else if (state === 'needs_update') reason = 'needs_update'
      return { available: reason === null, reason, macs: [mac] }
    } catch {
      return { available: false, reason: 'not_ready', macs: [] }
    }
  }

  /** `{ current, base }` when the request may go, else `{ word }`: checks 2 to 4 of the design's order. */
  async function admit(entry, query = {}) {
    const first = connectionOf()
    if (first === null) return { word: 'offline' }
    if (guestScope(first)) return { word: 'guest' }
    const isOwner = await owner.promise
    const current = connectionOf()
    if (!isOwner || current === null || current.id !== first.id || guestScope(current)) return { word: 'guest' }
    if (current.state === 'refused') return { word: 'refused' }
    if (current.state !== 'online') return { word: current.reason === 'connecting' && !everOnline ? 'checking' : 'offline' }
    // while the pairing is checked again a request still tries: the hub fetch says whether it may go
    if (!meetsFloor(current.version, entry.floor)) return { word: 'needs_update' }
    // a query that needs a newer hub than the route does is refused alone: the Mac's state follows RELEASE_FLOOR only
    for (const name of Object.keys(query)) {
      if (Object.hasOwn(entry.queryFloors, name) && !meetsFloor(current.version, entry.queryFloors[name])) return { word: 'needs_update' }
    }
    let base = null
    try {
      base = connect.hubBase(current.id)
    } catch {
      base = null
    }
    if (typeof base !== 'string') return { word: 'offline' }
    return { current, base }
  }

  /** A bare 403 is the hub's gate: a hub below the route's floor lacks the route, else the pairing is gone. */
  function forbidden(id, entry) {
    const current = connectionOf()
    return current !== null && current.id === id && typeof current.version === 'string' && !meetsFloor(current.version, entry.floor)
      ? 'needs_update'
      : 'not_paired'
  }

  function answered(sentAt, response) {
    rechecking = false
    const date = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(date)) clockOffset = Math.round(date - (sentAt + clock()) / 2)
  }

  const refuse = (reason) => ({ ok: false, reason })

  async function read(request) {
    try {
      if (connect === null) return refuse('not_ready')
      if (!isPlainObject(request)) return refuse('route')
      const entry = entryFor(request.route)
      if (entry === null || entry.method !== 'GET') return refuse('route')
      const built = routeFor(entry.key, request.params ?? {}, request.query ?? {})
      const validator = request.ifNoneMatch ?? null
      if (built === null || (validator !== null && (typeof validator !== 'string' || !VALIDATOR.test(validator)))) return refuse('route')
      const admitted = await admit(entry, request.query ?? {})
      if (admitted.word !== undefined) return refuse(admitted.word)
      if (readsInFlight >= READS_MAX) return refuse('busy')
      readsInFlight += 1
      const limit = new AbortController()
      const timer = setTimeoutFn(() => limit.abort(), entry.deadlineMs)
      try {
        return await readOnce(admitted, entry, built.path, validator, limit.signal)
      } finally {
        readsInFlight -= 1
        try {
          clearTimeoutFn(timer)
        } catch {
          // already gone
        }
      }
    } catch {
      return refuse('unreadable')
    }
  }

  async function readOnce({ current, base }, entry, path, validator, signal) {
    const sentAt = clock()
    let response
    try {
      response = await connect.hubFetch()(`${base}${path.slice(1)}`, {
        method: 'GET', headers: validator === null ? {} : { 'If-None-Match': validator }, signal,
      })
    } catch (error) {
      if (signal.aborted) return refuse('timeout')
      if (error?.code === 'not_hub_origin') {
        rechecking = true
        return refuse('checking')
      }
      return refuse('offline')
    }
    if (response.status === 403 && !marked(response)) {
      await discard(response)
      return refuse(forbidden(current.id, entry))
    }
    if (!marked(response) || (response.status !== 200 && response.status !== 304)) {
      await discard(response)
      return refuse('unreadable')
    }
    const head = { etag: response.headers.get('etag'), boot: response.headers.get('x-inbox-boot') }
    if (response.status === 304) {
      await discard(response)
      answered(sentAt, response)
      return { ok: true, status: 304, ...head, body: null }
    }
    const body = await readJson(response, BODY_MAX, TIMED_OUT)
    if (body === TIMED_OUT) return refuse('timeout')
    if (body === undefined) return refuse('unreadable')
    answered(sentAt, response)
    return { ok: true, status: 200, ...head, body }
  }

  async function act(request) {
    try {
      if (connect === null) return refuse('not_ready')
      if (!isPlainObject(request)) return refuse('route')
      const entry = entryFor(request.route)
      if (entry === null || entry.method !== 'POST') return refuse('route')
      const built = routeFor(entry.key, request.params ?? {}, {})
      const body = request.body
      if (built === null || typeof body !== 'string' || Buffer.byteLength(body) > WRITE_BODY_MAX) return refuse('route')
      const admitted = await admit(entry)
      if (admitted.word !== undefined) return refuse(admitted.word)
      if (writesInFlight >= WRITES_MAX) return refuse('busy')
      writesInFlight += 1
      try {
        return await send(admitted, entry, built.path, body)
      } finally {
        writesInFlight -= 1
      }
    } catch {
      return refuse('not_sent')
    }
  }

  async function send({ current, base }, entry, path, body) {
    const fetch = waitingHubFetch(connect.hubFetch(), () => connect.tick(), { setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn })
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base.slice(0, -1) }, body }
    const url = `${base}${path.slice(1)}`
    const sentAt = clock()
    let response
    try {
      response = await fetch(url, init)
    } catch (error) {
      if (error?.code === 'not_hub_origin') {
        // refused before sending, also after the pairing's recheck: nothing went
        rechecking = true
        return refuse('checking')
      }
      if (entry.key !== REPLY) return refuse('not_sent')
      try {
        response = await connect.hubFetch()(url, init)
      } catch {
        return refuse('not_sent')
      }
    }
    if (response.status === 403 && !marked(response)) {
      await discard(response)
      return refuse(forbidden(current.id, entry))
    }
    if (!marked(response)) {
      await discard(response)
      return refuse('unreadable')
    }
    const answer = await readJson(response, BODY_MAX, TIMED_OUT)
    if (answer === TIMED_OUT) return refuse('not_sent')
    if (answer === undefined) return refuse('unreadable')
    answered(sentAt, response)
    return { ok: true, status: response.status, body: answer }
  }

  function attach(remoteConnect) {
    try {
      unsubscribe?.()
    } catch {
      // the old connection is gone
    }
    connect = remoteConnect
    heard(connectionOf())
    unsubscribe = connect.onConnection((next) => heard(next))
  }

  /** Resolves once the stored pairing read for the latest connection change is in: status() may answer otherwise from then. */
  const settled = () => (owner === null ? Promise.resolve() : owner.promise.then(() => undefined, () => undefined))

  const holder = Object.freeze({ act, read, status })
  return Object.freeze({ holder, attach, status, settled })
}

module.exports = {
  ALL_CHANNEL_KEY,
  ALL_ROUTES,
  RELEASE_FLOOR,
  USAGE_END_FLOOR,
  USAGE_FLOOR,
  createAllChannel,
  routeFor,
}
