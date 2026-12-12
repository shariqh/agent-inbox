'use strict'
// The shared project's wake mirror, kept current by the friend's app (shared project, task 3.3;
// docs/superpowers/specs/2026-12-10-shared-project-design.md, "The friend's agents reach the project").
// This Mac's agents' questions and blocked steps in a joined project live on the hub. Their stdio servers
// record each one in `shared_asks` (src/shared-local.ts), and the hooks and `watch-cli --shared` wake a
// session when a row there is marked answered or closed. Only main can reach the hub (the device secret
// lives in electron/remote-connect.cjs), so main reads the hub's `GET /api/shared/asks` and applies it.
//
// When: only while an open ask belongs to a project joined to the active hub, and that hub is online (the
// socket's test). Every 5 s while one is unseen (unanswered, or answered and not yet delivered), slower after
// failures (electron/poll-pace.cjs); every 30 s while all are answered and seen, for a changed answer or a
// close (PR 3b). Never because the hub view is shown: the hub's attention watch is separate. An ask recorded by
// another process is noticed by reading the open asks' state from the database, at most every 15 s, and
// nothing is sent while there are none.
//
// Fail closed: a status other than 200, an answer without the hub's marker, a body over 256 KiB or one that
// is not `{ asks: [{ key, answered, revision }] }` changes nothing. The list's time is when it was asked for, so an
// ask recorded while it was on its way is never closed. Logs carry fixed words and at most a status or a
// sanitised error code, never a body, a key, a project or the hub.
//
// Also: leaving a project (POST /api/shared/leave with the hub's project, best-effort, then leaveProject)
// and dropping a removed hub's joins (leaveHub). At start and on each connection change it drops the joins
// of every hub the pairing file no longer holds (`storedHub()`, read from the file through remote-connect):
// a quit between a forget's file write and its onForget, or a connect that failed after its write, leaves
// them behind otherwise. A file that cannot be read drops nothing. Only the joins made under this app's
// pairing (`pairing`, a hash of its pairing file's path) are ever dropped: another app instance with its own
// userData shares the database (PR 3b, ruling 1). The sweep is synchronous, the file read and the joins
// dropped in one turn of main, the only writer of joins, so no join can be written in between (ruling 2).
// Policy only: the connection, the database and the timers
// are injected, so test/shared-asks-watch.test.ts runs no Electron and no network.
const { waitingHubFetch } = require('./attention-watch.cjs')
const { createPacedPoll } = require('./poll-pace.cjs')
const { discard, marked, readJson } = require('./remote-connect-rules.cjs')

const BODY_MAX = 256 * 1024
const ASKS_MAX = 1000
// how long "no open asks" is believed while there is nothing to poll for
const IDLE_MS = 15_000
// how often the list is read while every open ask is answered and seen
const SEEN_MS = 30_000
const FETCH_TIMEOUT_MS = 15_000
// the keys of the hub's GET /api/shared/asks (src/store.ts listPersonAsks; src/shared-client.ts SHARED_ASK_KEY)
const ASK_KEY = /^(?:item:[0-9A-Za-z-]{1,64}|row:[0-9A-Za-z-]{1,64}:[1-9][0-9]{0,9})$/
const HUB_ID = /^[0-9a-f]{8}$/
const PAIRING = /^[0-9a-f]{16}$/

const SHARED_ASKS_WORDS = Object.freeze({
  unreachable: 'shared asks: the other Mac could not be reached',
  refused: 'shared asks: the other Mac did not give the list',
  unreadable: "shared asks: the other Mac's list could not be read",
  database: "shared asks: this Mac's database could not be read",
  leave: 'shared asks: the other Mac did not confirm leaving the project',
  older: 'shared asks: the other Mac may need a newer Agent Inbox',
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
// a project name as src/shared-local.ts takes one: 1 to 254 characters, no control character, never an `@` one
const projectName = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 254 && !/[\u0000-\u001f\u007f]/.test(value) && !value.startsWith('@')

/**
 * `{ asks }` when the body is the hub's list, every entry `{ key, answered, revision }` with a key of an ask and
 * its answer's revision a whole number from 0 (PR 3b); else null.
 */
function readList(body) {
  if (!isObject(body) || !Array.isArray(body.asks) || body.asks.length > ASKS_MAX) return null
  const asks = []
  for (const ask of body.asks) {
    if (!isObject(ask) || typeof ask.key !== 'string' || !ASK_KEY.test(ask.key) || typeof ask.answered !== 'boolean') return null
    if (!Number.isSafeInteger(ask.revision) || ask.revision < 0) return null
    asks.push({ key: ask.key, answered: ask.answered, revision: ask.revision })
  }
  return asks
}

/** A status for a log line: a whole number, nothing else. */
const statusCode = (status) => (Number.isSafeInteger(status) && status >= 100 && status <= 599 ? String(status) : 'status')

/**
 * The watch. Options: `connect()` (the connection controller: `connection()`, `hubBase(id)`, `hubFetch()`,
 * `tick()`, or null), `local()` (src/shared-local.ts openSharedLocal's object), `storedHub()` (the pairing
 * file's `{ id }`, id null for none, or null when it cannot be read: remoteConnect.storedHubId), `log(line)`, and for tests
 * `now`, `setTimeout`, `clearTimeout`. `sync(connection)` follows a connection change; `now()` reads at once
 * when live; `leave(project)` and `forgetHub(id)` change the joins; `stop()` ends it for good.
 */
function createSharedAsksWatch(options) {
  const now = options.now ?? Date.now
  const pairing = typeof options.pairing === 'string' && PAIRING.test(options.pairing) ? options.pairing : null
  const timers = { setTimeout: options.setTimeout ?? setTimeout, clearTimeout: options.clearTimeout ?? clearTimeout }
  let watched = null
  let stopped = false
  // the last open asks' state for one hub ('none', 'unseen' or 'seen'), and when it was read
  let known = null
  // when the list was last asked for, and of which hub
  let listed = null
  // the last failure logged in a row of them, so a hub that stays out of reach logs once
  let lastLogged = null
  const ending = new AbortController()

  const clock = () => {
    try {
      const t = now()
      return Number.isFinite(t) ? t : Date.now()
    } catch {
      return Date.now()
    }
  }
  const log = (line) => {
    if (line === lastLogged) return
    lastLogged = line
    try {
      options.log?.(line)
    } catch {
      // a logger that throws changes nothing
    }
  }

  /** The active hub, when it is `id` and online, with its base; else null. */
  function onlineHub(id) {
    try {
      const connect = options.connect()
      const current = connect?.connection()
      if (!isObject(current) || current.mode !== 'hub' || current.id !== id || current.state !== 'online') return null
      const base = connect.hubBase(id)
      return typeof base === 'string' ? { connect, base } : null
    } catch {
      return null
    }
  }

  /** The open asks' state of the projects joined to `id`: read again once the last answer is 15 s old. */
  function openAsks(id, fresh = false) {
    const t = clock()
    if (!fresh && known !== null && known.hub === id && t - known.at < IDLE_MS && t >= known.at) return known.state
    let state = 'none'
    try {
      const read = options.local().openAsks(id)
      if (read === 'unseen' || read === 'seen') state = read
    } catch {
      log(SHARED_ASKS_WORDS.database)
    }
    known = { hub: id, state, at: t }
    return state
  }

  /** Online, with an unseen open ask, or only seen ones and the list last asked for 30 s ago or more. */
  function live(id) {
    if (stopped || onlineHub(id) === null) return false
    const state = openAsks(id)
    if (state !== 'seen') return state === 'unseen'
    const since = listed !== null && listed.hub === id ? clock() - listed.at : Infinity
    return !(since >= 0 && since < SEEN_MS)
  }

  /** One read of the hub's list, applied: `{ ok }`, or `{ ok: false, held: true }` when nothing was sent. */
  async function pass(id) {
    const hub = stopped ? null : onlineHub(id)
    if (hub === null) return { ok: false, held: true }
    // the list's time: an ask recorded after this is never closed by it
    listed = { hub: id, at: clock() }
    const listedAt = new Date(listed.at).toISOString()
    let response
    try {
      response = await hub.connect.hubFetch()(`${hub.base}api/shared/asks`, { method: 'GET', timeoutMs: FETCH_TIMEOUT_MS, signal: ending.signal })
    } catch (error) {
      if (stopped) return { ok: false, held: true }
      // refused before anything was sent, while the connection checks the hub again
      if (error?.code === 'not_hub_origin') return { ok: false, held: true }
      // the hub fetch refuses a redirect (`redirect: 'error'`): an answer from the other side, not the link
      const redirected = error?.code === 'redirect' || error?.cause?.message === 'unexpected redirect'
      log(redirected ? SHARED_ASKS_WORDS.unreadable : SHARED_ASKS_WORDS.unreachable)
      return { ok: false }
    }
    if (!isObject(response) || response.status !== 200) {
      if (isObject(response)) await discard(response)
      log(`${SHARED_ASKS_WORDS.refused} (${statusCode(response?.status)})`)
      return { ok: false }
    }
    const carried = marked(response)
    const body = await readJson(response, BODY_MAX)
    const asks = carried ? readList(body) : null
    if (asks === null) {
      // a list whose every ask lacks a revision is an older hub's (before PR 3b)
      const older = carried && isObject(body) && Array.isArray(body.asks) && body.asks.length > 0
        && body.asks.every((ask) => isObject(ask) && !Object.hasOwn(ask, 'revision'))
      log(older ? SHARED_ASKS_WORDS.older : SHARED_ASKS_WORDS.unreadable)
      return { ok: false }
    }
    if (stopped) return { ok: false, held: true }
    try {
      options.local().markAsks(id, asks, { listedAt })
    } catch {
      log(SHARED_ASKS_WORDS.database)
      return { ok: false }
    }
    openAsks(id, true)
    lastLogged = null
    return { ok: true }
  }

  /** Drops this pairing's joins to every hub the pairing file does not hold; nothing when it cannot be read. */
  function sweep() {
    if (stopped || pairing === null || typeof options.storedHub !== 'function') return
    let stored
    try {
      stored = options.storedHub()
    } catch {
      return
    }
    // a promise is not the file's answer (its `id` is undefined): only a synchronous read keeps a join's write out of the gap
    if (!isObject(stored)) return
    const keep = stored.id
    if (keep !== null && (typeof keep !== 'string' || !HUB_ID.test(keep))) return
    try {
      options.local().sweepJoins(pairing, keep)
    } catch {
      log(SHARED_ASKS_WORDS.database)
    }
    known = null
  }

  function drop() {
    if (watched === null) return
    watched.pace.stop()
    watched = null
  }

  /** Follows a connection change: one paced read per hub, made when the connection first names it. */
  function sync(connection) {
    if (stopped) return
    sweep()
    const id = isObject(connection) && connection.mode === 'hub' && typeof connection.id === 'string' && HUB_ID.test(connection.id) ? connection.id : null
    if (watched !== null && watched.id !== id) drop()
    if (id === null) return
    if (watched === null) {
      const entry = { id, pace: null }
      entry.pace = createPacedPoll({ run: () => pass(id), live: () => watched === entry && live(id), ...timers, now: clock })
      watched = entry
    }
    // a change may have made it live: the open asks are read fresh, and a live hub is read now
    openAsks(id, true)
    if (live(id)) void watched.pace.now()
  }

  /** A read now, when live (after a wake, an unlock or the network coming back). */
  function readNow() {
    if (watched !== null && live(watched.id)) void watched.pace.now()
  }

  /**
   * Leaves this Mac's `project`: posts `/api/shared/leave` with the join's hub project when that hub is the
   * active, online one (best-effort: its questions there are closed), then leaves here whatever the post
   * gave. `{ ok: true, posted }`, or `{ ok: false, reason }` when it was not joined or could not be read.
   */
  async function leave(project) {
    let join
    try {
      join = options.local().joinedProject(project)
    } catch {
      return { ok: false, reason: 'unavailable' }
    }
    if (!isObject(join) || typeof join.hub !== 'string' || typeof join.hubProject !== 'string') return { ok: false, reason: 'not_joined' }
    let posted = false
    const hub = stopped ? null : onlineHub(join.hub)
    if (hub !== null) {
      try {
        const fetchImpl = waitingHubFetch(hub.connect.hubFetch(), () => hub.connect.tick())
        const response = await fetchImpl(`${hub.base}api/shared/leave`, {
          method: 'POST',
          // the hub's gate wants exactly its own origin on an unsafe method
          headers: { 'Content-Type': 'application/json', Origin: hub.base.slice(0, -1) },
          body: JSON.stringify({ project: join.hubProject }),
          timeoutMs: FETCH_TIMEOUT_MS,
        })
        if (isObject(response) && response.status === 200 && marked(response)) {
          const body = await readJson(response, BODY_MAX)
          posted = isObject(body) && body.ok === true
        } else if (isObject(response)) {
          await discard(response)
        }
      } catch {
        posted = false
      }
      if (!posted) log(SHARED_ASKS_WORDS.leave)
    }
    let left
    try {
      left = options.local().leaveProject(project) === true
    } catch {
      return { ok: false, reason: 'unavailable', posted }
    }
    if (watched !== null) openAsks(watched.id, true)
    return { ok: left, posted }
  }

  /**
   * Task 4.2: joins this Mac's `project` to `hubProject` on hub `id`, the friend's choice in Settings. Only while
   * `id` is the active hub, online, and its last answer lets this Mac's agents work in `hubProject` (`offline`,
   * `not_shared`); only when the pairing file holds `id`, read synchronously as the sweep reads it, so no sweep
   * drops the join (`changed`); never a project joined to another hub project (`joined`) or a hub project
   * another project joins (`taken`). Synchronous: main is the only writer of joins, so nothing comes between
   * these checks and the write.
   */
  function join(id, project, hubProject) {
    if (stopped || pairing === null || typeof options.storedHub !== 'function') return { ok: false, reason: 'unavailable' }
    if (!projectName(project) || !projectName(hubProject)) return { ok: false, reason: 'bad_project' }
    let current = null
    try {
      current = options.connect()?.connection() ?? null
    } catch {
      current = null
    }
    if (!isObject(current) || current.mode !== 'hub' || current.id !== id || current.state !== 'online' || typeof current.label !== 'string') {
      return { ok: false, reason: 'offline' }
    }
    if (!Array.isArray(current.agents) || !current.agents.includes(hubProject)) return { ok: false, reason: 'not_shared' }
    let stored = null
    try {
      stored = options.storedHub()
    } catch {
      stored = null
    }
    if (!isObject(stored) || stored.id !== id) return { ok: false, reason: 'changed' }
    try {
      const local = options.local()
      const mine = local.joinedProject(project)
      if (isObject(mine)) return mine.hub === id && mine.hubProject === hubProject ? { ok: true } : { ok: false, reason: 'joined' }
      if (local.joins(pairing).some((each) => each.hub === id && each.hubProject === hubProject)) return { ok: false, reason: 'taken' }
      if (local.joinProject(project, id, current.label, hubProject, pairing) !== true) return { ok: false, reason: 'bad_project' }
    } catch {
      log(SHARED_ASKS_WORDS.database)
      return { ok: false, reason: 'unavailable' }
    }
    known = null
    return { ok: true }
  }

  /** Task 4.2: this pairing's joins to hub `id`, `{ project, hubProject }` by project; none when they cannot be read. */
  function joins(id) {
    if (pairing === null) return []
    try {
      const listed = options.local().joins(pairing)
      return Array.isArray(listed) ? listed.filter((each) => isObject(each) && each.hub === id).map((each) => ({ project: each.project, hubProject: each.hubProject })) : []
    } catch {
      return []
    }
  }

  /** The hub `id` was removed: its joins go and their open asks close. How many projects were joined to it. */
  function forgetHub(id) {
    let dropped = 0
    if (pairing === null) return 0
    try {
      dropped = options.local().leaveHub(pairing, id)
    } catch {
      log(SHARED_ASKS_WORDS.database)
    }
    known = null
    return Number.isSafeInteger(dropped) ? dropped : 0
  }

  function stop() {
    stopped = true
    ending.abort()
    drop()
  }

  return Object.freeze({ sync, now: readNow, leave, join, joins, forgetHub, stop })
}

module.exports = { SHARED_ASKS_WORDS, createSharedAsksWatch }
