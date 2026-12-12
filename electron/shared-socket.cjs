'use strict'
// The shared project's way in for this Mac's own agents (docs/superpowers/specs/2026-12-10-shared-project-design.md,
// "The friend's agents reach the project"), main's half on the friend's Mac. An agent's stdio server
// cannot reach the hub: the device secret lives only in main's memory (electron/remote-connect.cjs). So
// main listens on a Unix socket beside the database, `shared.sock`, and forwards each call to the hub it
// is connected to, through that connection's hub fetch.
//
// Who may connect: only this user's processes. The folder must be this user's, with no group or other
// write bit, and the socket is born owner-only and set to 0600 (macOS checks write permission on
// connect), and the folder is checked again after the bind to be the same one. Anything at the path that is
// not this user's socket is left alone, and nothing starts; the
// path is only ever read with lstat, so a symlink there is seen as one. A stale socket of this user's is replaced, one another app still
// serves is not. Each refusal at start logs one fixed line.
//
// A start that may yet succeed (another app still serving the path, the folder not made yet) is tried
// again by keepStarting(), every 5 s, at most 12 times; any other refusal is final.
//
// The protocol: one JSON line in, one JSON line out, at most 256 KiB each way, 25 s for the whole
// connection, then it closes. At most 16 calls at once: one more is answered `busy` and nothing of it is
// read or sent. The line is `{ call, tool, project, args, caller }` with the local
// project. Main looks the project up in `joined_projects` (src/shared-local.ts), refuses unless its
// hub is the connection's active, online hub, swaps in the hub's project and posts the rest unchanged
// to `/api/shared/call`. It adds no identity: the hub takes the person from the pairing. A network
// error or timeout is sent once more with the same call id, which the hub replays if it already ran;
// an answer is never sent again. A 200 answers `{ ok: true, result, asks }`, `asks` being the keys of the
// asks the call made there (checked, at most 200; none named is none). The hub's own
// `{ ok: false, reason, message }` is passed through, a 403 without it is `refused`, and anything else it
// answers is `bad_answer`.
//
// Policy only, with the connection, the join lookup, the platform and the log injected, so
// test/shared-socket.test.ts runs no Electron and no network. Architecture notes:
// docs/architecture/remote-inbox.md.
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { discard, marked, readJson } = require('./remote-connect-rules.cjs')

const LINE_MAX = 256 * 1024
const TOTAL_MS = 25_000
// the answer goes out this long before the connection's time runs out
const ANSWER_MARGIN_MS = 1_000
const HUB_TIMEOUT_MS = 20_000
// macOS keeps a Unix socket's path in 104 bytes, its terminating NUL included
const PATH_MAX = 104
const CONNECTIONS_MAX = 16
// connections past the cap are answered `busy` and closed; past this many in all, Node drops them unanswered
const OPEN_MAX = CONNECTIONS_MAX * 2
const RETRY_MS = 5_000
const RETRIES = 12
// the refusals a later start may get past: another app still serving the path, the folder not made yet
const RETRY_REASONS = new Set(['in_use', 'no_folder'])
const PROBE_MS = 1_000
// how long a connection may stay open after its answer
const GRACE_MS = 2_000
const CALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REASON = /^[a-z_]{1,40}$/
const MESSAGE_MAX = 2_000
// the keys of the asks a call made on the hub, as its GET /api/shared/asks names them (src/shared-client.ts)
const ASK_KEY = /^(?:item:[0-9A-Za-z-]{1,64}|row:[0-9A-Za-z-]{1,64}:[1-9][0-9]{0,9})$/
const ASKS_MAX = 200

// The lines a start that did not happen logs, and the words an agent reads. Fixed: no path, no project,
// no hub, nothing from the caller.
const SHARED_SOCKET_WORDS = Object.freeze({
  too_long: 'shared socket: not started, its path is too long',
  folder: "shared socket: not started, its folder is not this user's alone",
  no_folder: 'shared socket: not started, its folder does not exist yet',
  occupied: 'shared socket: not started, something else is at its path',
  in_use: 'shared socket: not started, another Agent Inbox is serving it',
  mode: 'shared socket: not started, its mode could not be set',
  moved: 'shared socket: not started, its folder changed while it started',
  failed: 'shared socket: not started',
  bad_request: 'The call must be one JSON object of at most 256 KiB, with a call id and a project.',
  not_joined: 'This project is not joined to a project on another Mac.',
  hub_not_connected: 'Agent Inbox is not connected to the other Mac right now. Nothing was sent. Try again once it is back.',
  unavailable: "Agent Inbox could not read this Mac's database. Nothing was sent.",
  unreachable: 'The call may or may not have reached the other Mac. Read with pending or board_get before you try again.',
  refused: 'The other Mac refused the call. It may need a newer Agent Inbox, or it no longer shares this project.',
  bad_answer: "The other Mac's answer could not be read. The call may have run there: read with pending or board_get before you try again.",
  busy: 'Agent Inbox is busy with other calls on this Mac. Nothing was sent: try again in a moment.',
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isPlainObject = (value) => isObject(value) && Object.getPrototypeOf(value) === Object.prototype
const refusal = (reason) => ({ ok: false, reason, message: SHARED_SOCKET_WORDS[reason] })

/** The request a line stands for, or null when it is not one: a JSON object with a call id and a project. */
function parseLine(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(value)) return null
  if (typeof value.call !== 'string' || !CALL_ID.test(value.call)) return null
  if (typeof value.project !== 'string' || value.project.length < 1 || value.project.length > 254) return null
  return value
}

/** The hub's own refusal, `{ ok: false, reason, message }` with a short word and a message; else null. */
function envelope(body) {
  if (!isObject(body) || body.ok !== false) return null
  if (typeof body.reason !== 'string' || !REASON.test(body.reason)) return null
  if (typeof body.message !== 'string' || body.message.length < 1 || body.message.length > MESSAGE_MAX) return null
  return { ok: false, reason: body.reason, message: body.message }
}

/**
 * The socket server. Options: `socketPath`, `connect()` (the connection controller: its `connection()`,
 * `hubBase(id)` and `hubFetch()`), `joined(project)` (the row of `joined_projects`, or null), `log(line)`,
 * and for tests `platform`, `totalMs`, `answerMarginMs`, `retryMs`, `setTimeout` and `clearTimeout`. `start()`
 * resolves to `{ ok: true }` or `{ ok: false, reason }` and never rejects; `keepStarting()` does the same,
 * trying again after `in_use` or `no_folder`; `stop()` ends the tries, closes every connection and removes
 * the socket.
 */
function createSharedSocket(options) {
  const socketPath = options.socketPath
  const platform = options.platform ?? process.platform
  const totalMs = options.totalMs ?? TOTAL_MS
  const answerMarginMs = options.answerMarginMs ?? ANSWER_MARGIN_MS
  const retryMs = options.retryMs ?? RETRY_MS
  const timers = { setTimeout: options.setTimeout ?? setTimeout, clearTimeout: options.clearTimeout ?? clearTimeout }
  const connections = new Set()
  // connections answered `busy`, until they close
  const turnedAway = new Set()
  let server = null
  let stopped = false
  // keepStarting()'s waiting try, and how its promise ends early on stop()
  let retry = null
  // the last refusal logged, so tries that keep meeting the same one log it once
  let lastRefusal = null

  const log = (line) => {
    try {
      options.log?.(line)
    } catch {
      // a logger that throws changes nothing
    }
  }
  const notStarted = (reason) => {
    const line = SHARED_SOCKET_WORDS[reason] ?? SHARED_SOCKET_WORDS.failed
    if (line !== lastRefusal) log(line)
    lastRefusal = line
    return { ok: false, reason }
  }
  const lstat = (file) => {
    try {
      return fs.lstatSync(file)
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  }
  const myUid = () => process.getuid()

  /** Whether a socket at the path answers a connection: another app still serves it. */
  function answers(file) {
    return new Promise((resolve) => {
      const probe = net.createConnection(file)
      const done = (live) => {
        clearTimeout(timer)
        probe.destroy()
        resolve(live)
      }
      // a socket that neither accepts nor refuses within the time is treated as served
      const timer = setTimeout(() => done(true), PROBE_MS)
      probe.once('connect', () => done(true))
      probe.once('error', (error) => done(error?.code !== 'ECONNREFUSED' && error?.code !== 'ENOENT'))
    })
  }

  function listen(file) {
    return new Promise((resolve) => {
      const made = net.createServer({ allowHalfOpen: true }, (connection) => serve(connection))
      made.maxConnections = OPEN_MAX
      made.once('error', (error) => resolve({ error }))
      // the socket is born owner-only (0700 at most, never group or other), then set to 0600 below.
      // The bind is synchronous inside listen(), so the mask is back before anything else runs here.
      let mask = null
      try {
        mask = process.umask(0o077)
      } catch {
        // a worker cannot set the mask; the mode is set and checked below either way
      }
      try {
        made.listen(file, () => resolve({ server: made }))
      } catch (error) {
        resolve({ error })
      } finally {
        if (mask !== null) process.umask(mask)
      }
    })
  }

  async function start() {
    try {
      if (stopped || server !== null) return { ok: false, reason: 'started' }
      if (platform !== 'darwin') return { ok: false, reason: 'unsupported' }
      if (typeof socketPath !== 'string' || !path.isAbsolute(socketPath)) return notStarted('failed')
      if (Buffer.byteLength(socketPath) >= PATH_MAX) return notStarted('too_long')
      const folder = lstat(path.dirname(socketPath))
      if (folder === null) return notStarted('no_folder')
      if (!folder.isDirectory() || folder.uid !== myUid() || (folder.mode & 0o022) !== 0) return notStarted('folder')
      const there = lstat(socketPath)
      if (there !== null) {
        if (!there.isSocket() || there.uid !== myUid()) return notStarted('occupied')
        if (await answers(socketPath)) return notStarted('in_use')
        // checked again just before it goes: still this user's socket, never anything else
        const again = lstat(socketPath)
        if (again !== null) {
          if (!again.isSocket() || again.uid !== myUid() || again.ino !== there.ino || again.dev !== there.dev) return notStarted('occupied')
          fs.unlinkSync(socketPath)
        }
      }
      if (stopped) return { ok: false, reason: 'stopped' }
      const listening = await listen(socketPath)
      if (listening.error) {
        log(`${SHARED_SOCKET_WORDS.failed} (${typeof listening.error.code === 'string' ? listening.error.code.replace(/[^A-Z_]/g, '') : 'error'})`)
        return { ok: false, reason: 'failed' }
      }
      server = listening.server
      server.on('error', () => {})
      // the folder checked before the bind must be the one it is in now: same directory, still this user's alone
      const after = lstat(path.dirname(socketPath))
      if (after === null || !after.isDirectory() || after.ino !== folder.ino || after.dev !== folder.dev || after.uid !== myUid()
        || (after.mode & 0o022) !== 0) {
        closeServer()
        return notStarted('moved')
      }
      // macOS cannot lchmod a socket (EOPNOTSUPP), so the path is checked to be this user's socket just
      // before chmod, and the same socket, at 0600, just after: only this user can change the folder
      const bound = lstat(socketPath)
      if (bound === null || !bound.isSocket() || bound.uid !== myUid()) {
        closeServer()
        return notStarted('mode')
      }
      try {
        fs.chmodSync(socketPath, 0o600)
      } catch {
        // checked below
      }
      const made = lstat(socketPath)
      if (made === null || !made.isSocket() || made.uid !== myUid() || made.ino !== bound.ino || made.dev !== bound.dev
        || (made.mode & 0o777) !== 0o600) {
        closeServer()
        return notStarted('mode')
      }
      if (stopped) {
        closeServer()
        return { ok: false, reason: 'stopped' }
      }
      return { ok: true }
    } catch {
      closeServer()
      return notStarted('failed')
    }
  }

  /**
   * start(), tried again every 5 s while it meets a refusal a later try may get past (`in_use`, `no_folder`),
   * at most 12 times more. Resolves to the last answer, or `stopped` when stop() ends the tries; never rejects.
   */
  function keepStarting() {
    if (retry !== null) return retry.promise
    let tries = 0
    let settle
    const promise = new Promise((resolve) => { settle = resolve })
    const entry = { promise, timer: null, end: null }
    const finish = (result) => {
      if (retry === entry) retry = null
      settle(result)
    }
    entry.end = () => finish({ ok: false, reason: 'stopped' })
    const attempt = async () => {
      entry.timer = null
      const result = await start()
      if (retry !== entry) return
      if (result.ok || stopped || !RETRY_REASONS.has(result.reason) || tries >= RETRIES) {
        finish(result)
        return
      }
      tries += 1
      try {
        entry.timer = timers.setTimeout(() => { void attempt() }, retryMs)
        entry.timer?.unref?.()
      } catch {
        finish(result)
      }
    }
    retry = entry
    void attempt()
    return promise
  }

  function closeServer() {
    for (const connection of connections) connection.destroy()
    connections.clear()
    for (const connection of turnedAway) connection.destroy()
    turnedAway.clear()
    if (server === null) return
    // closing the listener removes its socket file (libuv unlinks the path it bound)
    try {
      server.close()
    } catch {
      // already closed
    }
    server = null
  }

  function stop() {
    stopped = true
    if (retry !== null) {
      if (retry.timer !== null) {
        try {
          timers.clearTimeout(retry.timer)
        } catch {
          // gone already
        }
      }
      retry.end()
    }
    closeServer()
  }

  /** A connection past the cap: one fixed `busy` line, nothing read, closed soon after. */
  function turnAway(connection) {
    turnedAway.add(connection)
    const timer = setTimeout(() => connection.destroy(), GRACE_MS)
    connection.on('close', () => {
      clearTimeout(timer)
      turnedAway.delete(connection)
    })
    connection.on('error', () => connection.destroy())
    try {
      connection.end(`${JSON.stringify(refusal('busy'))}\n`)
      // whatever it sends is read and dropped, so its write finishes and it can read the answer
      connection.resume()
    } catch {
      connection.destroy()
    }
  }

  /** One connection: read one line, answer once, close. */
  function serve(connection) {
    if (stopped || server === null) {
      connection.destroy()
      return
    }
    if (connections.size >= CONNECTIONS_MAX) {
      turnAway(connection)
      return
    }
    connections.add(connection)
    const deadline = new AbortController()
    let answered = false
    let received = []
    let size = 0
    let graceTimer = null
    const finish = () => {
      clearTimeout(graceTimer)
      clearTimeout(closeTimer)
      clearTimeout(answerTimer)
      deadline.abort()
      connections.delete(connection)
    }
    const closeTimer = setTimeout(() => connection.destroy(), totalMs)
    const answerTimer = setTimeout(() => deadline.abort(), Math.max(0, totalMs - answerMarginMs))
    connection.on('close', finish)
    connection.on('error', () => connection.destroy())

    const reply = (answer) => {
      if (connection.destroyed) return
      // a hub's result can parse and still not stringify (nested too deep): it is then no answer
      let text
      try {
        text = JSON.stringify(answer)
      } catch {
        text = undefined
      }
      if (typeof text !== 'string' || Buffer.byteLength(text) > LINE_MAX) text = JSON.stringify(refusal('bad_answer'))
      // one answer, then this side ends. Whatever the other side still sends is read and dropped, so it
      // can finish its write and read the answer, and the connection is gone a moment later in any case.
      try {
        connection.end(`${text}\n`)
        connection.resume()
      } catch {
        connection.destroy()
        return
      }
      graceTimer = setTimeout(() => connection.destroy(), GRACE_MS)
    }
    const handle = (text) => {
      if (answered) return
      answered = true
      received = []
      // nothing more is read until the answer is out
      connection.pause()
      // nothing here may reject unhandled: a reply that throws is closed with no answer
      forward(text, deadline.signal)
        .then(reply, () => reply(refusal('bad_answer')))
        .catch(() => connection.destroy())
    }

    connection.on('data', (chunk) => {
      if (answered) return
      const newline = chunk.indexOf(0x0a)
      const part = newline === -1 ? chunk : chunk.subarray(0, newline)
      size += part.length
      if (size > LINE_MAX) {
        answered = true
        received = []
        reply(refusal('bad_request'))
        return
      }
      received.push(part)
      if (newline !== -1) handle(Buffer.concat(received).toString('utf8'))
    })
    connection.on('end', () => {
      if (answered) return
      if (size === 0) {
        answered = true
        connection.end()
        return
      }
      handle(Buffer.concat(received).toString('utf8'))
    })
  }

  /** The answer for one line: never rejects. */
  async function forward(text, signal) {
    const request = parseLine(text)
    if (request === null) return refusal('bad_request')
    let joined
    try {
      joined = options.joined(request.project)
    } catch {
      return refusal('unavailable')
    }
    if (!isObject(joined) || typeof joined.hub !== 'string' || typeof joined.hubProject !== 'string') return refusal('not_joined')
    let connect
    let base
    try {
      connect = options.connect()
      const current = connect?.connection()
      if (!isObject(current) || current.mode !== 'hub' || current.id !== joined.hub || current.state !== 'online') return refusal('hub_not_connected')
      base = connect.hubBase(joined.hub)
    } catch {
      return refusal('hub_not_connected')
    }
    if (typeof base !== 'string') return refusal('hub_not_connected')
    // the local project becomes the hub's; everything else goes as the caller sent it
    const body = JSON.stringify({ ...request, project: joined.hubProject })
    const init = {
      method: 'POST',
      // the hub's gate wants exactly its own origin on an unsafe method
      headers: { 'Content-Type': 'application/json', Origin: base.slice(0, -1) },
      body,
      timeoutMs: HUB_TIMEOUT_MS,
      signal,
    }
    const url = `${base}api/shared/call`
    let response
    for (let attempt = 0; ; attempt += 1) {
      if (signal.aborted) return refusal('unreachable')
      try {
        response = await connect.hubFetch()(url, init)
        break
      } catch (error) {
        // a redirect is an answer from the other side: never sent again. The hub fetch asks for
        // `redirect: 'error'`, so a real one rejects as fetch's TypeError whose cause says so
        if (error?.code === 'redirect' || error?.cause?.message === 'unexpected redirect') return refusal('bad_answer')
        // the hub fetch refused before sending (the connection checks the hub again): nothing went, unless
        // an earlier try may have
        if (error?.code === 'not_hub_origin' && attempt === 0) return refusal('hub_not_connected')
        if (attempt >= 1 || signal.aborted) return refusal('unreachable')
      }
    }
    if (!isObject(response) || typeof response.status !== 'number') return refusal('bad_answer')
    const status = response.status
    if (status !== 200 && status !== 403 && status !== 409) {
      await discard(response)
      return refusal('bad_answer')
    }
    const carried = marked(response)
    const value = await readJson(response, LINE_MAX)
    if (status === 200) {
      if (!carried || !isObject(value) || value.ok !== true || !Object.hasOwn(value, 'result')) return refusal('bad_answer')
      // the keys of the asks the call made, passed on for the agent's server to wake on; none named is none
      const asks = Object.hasOwn(value, 'asks') ? value.asks : []
      if (!Array.isArray(asks) || asks.length > ASKS_MAX || !asks.every((key) => typeof key === 'string' && ASK_KEY.test(key))) return refusal('bad_answer')
      return { ok: true, result: value.result, asks }
    }
    const theirs = carried ? envelope(value) : null
    if (theirs !== null) return theirs
    return status === 403 ? refusal('refused') : refusal('bad_answer')
  }

  return { start, keepStarting, stop, path: socketPath }
}

module.exports = {
  SHARED_SOCKET_WORDS,
  createSharedSocket,
}
