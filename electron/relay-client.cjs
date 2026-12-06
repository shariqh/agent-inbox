'use strict'
// Remote access through a relay (docs/relay.md): this Inbox keeps one outgoing WebSocket to a relay
// the person names, and serves the relay three operations, ask, pending and resolve, against its own
// store. Nothing on this Mac accepts a connection.
//
// - The relay key: an Ed25519 pair made here with node:crypto. Its private half is kept only as
//   safeStorage's encryption of it, in userData `relay-key` (0600); there is no plain-text fallback,
//   so where safeStorage cannot encrypt the feature says so and stays off. A key file that exists but
//   cannot be decrypted is never replaced: the relay knows this Inbox by its public half.
// - The relay settings: the address and whether it is on, in userData `relay-settings.json` (0600).
// - The client: protocol v1 (docs/relay.md). Each connection signs the relay's fresh challenge.
//   The upgrade request carries the public key in X-Agent-Inbox-Key, the key the hello signs with.
//   The hello signs `agent-inbox-relay-v1:<the relay's origin>:<nonce>`, so the signature is good at
//   the relay this Inbox dialed and nowhere else, and after it the Inbox sends nothing but ping until
//   the welcome. Every frame from the relay is checked; a malformed one closes the socket with 1008 and nothing
//   is echoed. Calls go to the store's operations (src/relay-ops.ts) only for a connection this
//   Inbox has; a connector key is made here, shown once to the caller, and only its SHA-256 goes
//   to the relay. Lost connections come back with backoff (1 s doubling to 5 minutes, with jitter);
//   a relay that does not know this Inbox, or says it is not active, is asked again after its
//   retry_after; a replaced connection stays off until the person turns it on again.
// - The IPC: five owned channels, agent-inbox:relay-*, answered only for this Mac's own Settings
//   page (main's isOwned). Turning on, creating a key and removing a connection also need a fresh
//   press in that window (main's takePress). No HTTP route reaches any of it.
//
// Logs carry reason words only: never a key, an address, a status, an argument or a frame.
//
// Policy only, every dependency injected (keys, settings, the store's operations, the socket, the
// clock), so test/relay-client.test.ts runs without Electron or a network.
const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes: nodeRandomBytes, randomUUID, sign } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants: { O_NOFOLLOW, O_RDONLY } } = require('node:fs')
const path = require('node:path')

const CHANNELS = Object.freeze({
  view: 'agent-inbox:relay-view',
  turnOn: 'agent-inbox:relay-turn-on',
  turnOff: 'agent-inbox:relay-turn-off',
  createKey: 'agent-inbox:relay-create-key',
  remove: 'agent-inbox:relay-remove',
  // main to this Mac's own page only, with nothing in it: the page asks view() again
  changed: 'agent-inbox:relay-changed',
})

const SIGN_PREFIX = 'agent-inbox-relay-v1:'
const KEY_HEADER = 'X-Agent-Inbox-Key'
const FRAME_MAX = 64 * 1024
const NONCE = /^[A-Za-z0-9_-]{43}$/
const CONN = /^c_[0-9a-f]{32}$/
const INBOX = /^[A-Za-z0-9_-]{1,64}$/
const CALL_ID = /^[A-Za-z0-9-]{1,64}$/
const WORD = /^[a-z_]{1,40}$/
// one line of text: no control, format or line-separator character
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu
const HIGH_SURROGATE_END = /[\uD800-\uDBFF]$/
const STATUS_MAX = 200
const LABEL_MAX = 60
const ADDRESS_MAX = 300
const CONNECTIONS_MAX = 10
const KEYS_MAX = 3
const ACK_MS = 10_000
const HANDSHAKE_MS = 20_000
const PING_MS = 30_000
const PINGS_UNANSWERED_MAX = 2
const BACKOFF_FIRST_MS = 1_000
const BACKOFF_MAX_MS = 5 * 60_000
const RETRY_AFTER_MAX_S = 24 * 60 * 60
const PRESS_MS = 5_000
const CALLS_PER_MINUTE = 30
// input that is a person's press, not a hover: a mouse move or wheel does not count (electron/hub-view.cjs)
const PRESSES = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'keyUp', 'char', 'gestureTap', 'touchStart', 'touchEnd'])
const UNAVAILABLE = Object.freeze({ available: false })
const BAD_REQUEST = Object.freeze({ ok: false, reason: 'bad_request' })

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/**
 * The relay's origin from what the person typed: https; or, with `loopback` (an unpackaged build, for a
 * relay under test), also http on 127.0.0.1 or localhost; else null.
 */
function relayAddress(value, { loopback = false } = {}) {
  if (typeof value !== 'string' || value.length > ADDRESS_MAX) return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || (url.pathname !== '/' && url.pathname !== '')) return null
  if (url.protocol === 'https:') return url.origin
  if (loopback === true && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return url.origin
  return null
}

/**
 * One line of the relay's text, made safe to show: unsafe characters dropped, at most `max` UTF-16 units
 * (as the preload and the page count them), with no half of a pair left at the cut.
 */
function plainText(value, max) {
  if (typeof value !== 'string') return ''
  const text = value.replace(UNSAFE, '').slice(0, max)
  return HIGH_SURROGATE_END.test(text) ? text.slice(0, -1) : text
}

/** A label of 1..60 characters with no unsafe character, trimmed; else null. */
function labelOf(value) {
  if (typeof value !== 'string') return null
  UNSAFE.lastIndex = 0
  if (UNSAFE.test(value)) return null
  const text = value.trim()
  return text.length >= 1 && text.length <= LABEL_MAX ? text : null
}

function encryptionAvailable(safeStorage, platform) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false
    if (platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false
    return true
  } catch {
    return false
  }
}

const KEY_FORM = /^ed25519:([A-Za-z0-9+/]+={0,2})$/

/**
 * This Inbox's relay key. `available()` says whether safeStorage can keep it; `publicKey()` (the raw
 * 32 bytes, base64url) and `sign(text)` make the pair on first use. Everything is injected.
 */
function createRelayKeys({ safeStorage, filePath, platform = process.platform, fsImpl = fs, random = nodeRandomBytes }) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError('filePath must be absolute')
  let loaded = null

  async function load(attempt = 0) {
    if (loaded) return loaded
    if (!encryptionAvailable(safeStorage, platform)) throw Object.assign(new Error('safeStorage cannot encrypt here'), { code: 'no_keychain' })
    // only a regular file is ever read: a link (dangling or not), a folder or anything else is refused
    let info = null
    try {
      info = await fsImpl.lstat(filePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error('the relay key file cannot be read')
    }
    let stored = null
    if (info !== null) {
      if (!info.isFile()) throw new Error('the relay key file cannot be read')
      try {
        stored = await fsImpl.readFile(filePath, { flag: O_RDONLY | O_NOFOLLOW })
      } catch {
        throw new Error('the relay key file cannot be read')
      }
    }
    if (stored !== null) {
      let text
      try {
        text = safeStorage.decryptString(stored)
      } catch {
        throw new Error('the relay key cannot be decrypted')
      }
      const match = typeof text === 'string' ? KEY_FORM.exec(text) : null
      if (match === null) throw new Error('the relay key file is not one')
      const privateKey = createPrivateKey({ key: Buffer.from(match[1], 'base64'), format: 'der', type: 'pkcs8' })
      if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('the relay key file is not one')
      loaded = { privateKey, publicKey: createPublicKey(privateKey).export({ format: 'jwk' }).x }
      return loaded
    }
    const pair = generateKeyPairSync('ed25519')
    const der = pair.privateKey.export({ format: 'der', type: 'pkcs8' })
    const encrypted = safeStorage.encryptString(`ed25519:${der.toString('base64')}`)
    der.fill(0)
    await fsImpl.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const temp = `${filePath}.${process.pid}.${random(6).toString('hex')}.tmp`
    await fsImpl.writeFile(temp, encrypted, { mode: 0o600, flag: 'wx' })
    try {
      // a link, never a rename: a key another process just made wins
      await fsImpl.link(temp, filePath)
    } catch (error) {
      await fsImpl.unlink(temp).catch(() => {})
      if (error?.code !== 'EEXIST') throw error
      // another process made the key first: read it, once
      if (attempt >= 1) throw new Error('the relay key file cannot be read')
      return load(attempt + 1)
    }
    await fsImpl.unlink(temp).catch(() => {})
    loaded = { privateKey: pair.privateKey, publicKey: pair.publicKey.export({ format: 'jwk' }).x }
    return loaded
  }

  let loading = null
  const key = () => (loading ??= load().finally(() => { loading = null }))

  return Object.freeze({
    available: () => encryptionAvailable(safeStorage, platform),
    /** The public key if it was already loaded in this run, else null: never touches safeStorage or the file. */
    peek: () => loaded?.publicKey ?? null,
    publicKey: async () => (await key()).publicKey,
    sign: async (text) => sign(null, Buffer.from(text, 'utf8'), (await key()).privateKey).toString('base64url'),
  })
}

/** The relay settings file: `{ address, enabled }`, off when missing, unreadable or not valid. */
function createRelaySettings({ filePath, fsImpl = fs, random = nodeRandomBytes, allowLoopback = false }) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError('filePath must be absolute')
  const OFF = () => ({ address: null, enabled: false })
  return Object.freeze({
    async read() {
      try {
        const parsed = JSON.parse(await fsImpl.readFile(filePath, 'utf8'))
        if (!isPlainObject(parsed) || parsed.schema !== 1) return OFF()
        const address = parsed.address === null ? null : relayAddress(parsed.address, { loopback: allowLoopback === true })
        if (address === null && parsed.address !== null) return OFF()
        return { address, enabled: parsed.enabled === true && address !== null }
      } catch {
        return OFF()
      }
    },
    async write({ address, enabled }) {
      const temp = `${filePath}.${process.pid}.${random(6).toString('hex')}.tmp`
      try {
        await fsImpl.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
        await fsImpl.writeFile(temp, `${JSON.stringify({ schema: 1, address, enabled: enabled === true })}\n`, { mode: 0o600, flag: 'wx' })
        await fsImpl.rename(temp, filePath)
        return true
      } catch {
        await fsImpl.unlink(temp).catch(() => {})
        return false
      }
    },
  })
}

/** A press gate for one window: `record(input)` from its input events, `take(focused)` true once per press under 5 s. */
function createPressGate({ now = Date.now } = {}) {
  let last = null
  return Object.freeze({
    record(input) {
      if (PRESSES.has(input?.type)) last = now()
    },
    take(focused) {
      const t = now()
      if (focused !== true || last === null || !Number.isFinite(t) || t < last || t - last >= PRESS_MS) return false
      last = null
      return true
    },
  })
}

/** The relay's list of connections, rebuilt: at most ten of `{ id, label, keys }`; null when it is not one. */
function connectionsOf(value) {
  if (!Array.isArray(value) || value.length > CONNECTIONS_MAX) return null
  const out = []
  for (const given of value) {
    if (!isPlainObject(given) || typeof given.id !== 'string' || !CONN.test(given.id)) return null
    const label = plainText(given.label, LABEL_MAX)
    const keys = Number.isSafeInteger(given.keys) && given.keys >= 0 && given.keys <= KEYS_MAX ? given.keys : null
    if (label === '' || keys === null || out.some((c) => c.id === given.id)) return null
    out.push({ id: given.id, label, keys })
  }
  return out
}

/**
 * The client. Options: `keys`, `settings`, `openOps()` (the store's operations, `{ call(conn, tool,
 * args) }`, or null where they cannot load), `socket(url, { headers })` (a WebSocket), `version`, and for the test
 * `now`, `random()` (0..1, the jitter), `randomBytes`, `setTimeout`/`clearTimeout`/`setInterval`/
 * `clearInterval`, `onChange()` and `log(line)`. No method rejects.
 */
function createRelayClient(options) {
  const { keys, settings, openOps, socket: openSocket, version } = options
  const random = options.random ?? Math.random
  const randomBytes = options.randomBytes ?? nodeRandomBytes
  const later = options.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
  const cancel = options.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle))
  const every = options.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms))
  const stopEvery = options.clearInterval ?? ((handle) => globalThis.clearInterval(handle))
  const log = (word) => {
    try {
      options.log?.(`relay: ${word}`)
    } catch {
      // a logger that throws changes nothing
    }
  }
  const changed = () => {
    try {
      options.onChange?.()
    } catch {
      // a listener that throws stops nothing
    }
  }

  let current = { address: null, enabled: false }
  let started = false
  let stopped = false
  let ops = null
  // 'off' | 'connecting' | 'online' | 'retrying' | 'not_added' | 'not_active' | 'replaced' | 'key_unreadable'
  let state = 'off'
  let status = ''
  let connections = []
  // safeStorage could not keep the key when the relay, on, last tried to connect; Turn off or on clears it
  let keychainMissing = false
  // the relay has added this Inbox, in this run: Settings stops offering the key to give its owner
  let added = false
  let socket = null
  let retry = null
  let attempt = 0
  const pendingAcks = new Map()
  // each connection's calls: a bucket of 30 that refills over a minute
  const buckets = new Map()
  const clock = options.now ?? Date.now

  function takeToken(conn) {
    const t = clock()
    const bucket = buckets.get(conn) ?? { tokens: CALLS_PER_MINUTE, at: t }
    const elapsed = Number.isFinite(t) && t > bucket.at ? t - bucket.at : 0
    bucket.tokens = Math.min(CALLS_PER_MINUTE, bucket.tokens + (elapsed * CALLS_PER_MINUTE) / 60_000)
    bucket.at = Number.isFinite(t) ? Math.max(t, bucket.at) : bucket.at
    buckets.set(conn, bucket)
    if (bucket.tokens < 1) return false
    bucket.tokens -= 1
    return true
  }

  // the store's operations, loaded on first need; one that could not load is asked for again next time
  let storeMissing = false
  const storeOps = () => {
    if (ops) return ops
    try {
      ops = openOps() ?? null
    } catch {
      ops = null
    }
    if (ops === null && !storeMissing) log('store unavailable')
    storeMissing = ops === null
    return ops
  }
  const loopback = options.allowLoopback === true
  const setState = (next) => {
    state = next
    changed()
  }

  function clearRetry() {
    if (retry !== null) cancel(retry)
    retry = null
  }

  function settleAcks(answer) {
    for (const [req, entry] of pendingAcks) {
      pendingAcks.delete(req)
      cancel(entry.timer)
      entry.resolve(answer)
    }
  }

  /**
   * Ends the socket in hand, as `code`, and forgets it: its close event, whenever it comes (if ever),
   * changes nothing. The caller says what follows.
   */
  function drop(code) {
    const open = socket
    if (open === null) return
    socket = null
    open.dropped = true
    settleAcks({ ok: false, reason: 'offline' })
    open.end(code)
  }

  function schedule(ms) {
    clearRetry()
    retry = later(() => {
      retry = null
      void connect()
    }, ms)
    retry?.unref?.()
  }

  function backoff() {
    const step = Math.min(BACKOFF_FIRST_MS * 2 ** attempt, BACKOFF_MAX_MS)
    attempt += 1
    let jitter = 1
    try {
      const r = random()
      jitter = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 1
    } catch {
      jitter = 1
    }
    return Math.round(step / 2 + (jitter * step) / 2)
  }

  async function connect() {
    clearRetry()
    if (stopped || !current.enabled || current.address === null || socket !== null) return
    // an address this build would not take (a loopback one, saved by an unpackaged build) is not dialed
    if (relayAddress(current.address, { loopback }) === null) {
      setState('off')
      return
    }
    if (storeOps() === null) {
      setState('off')
      return
    }
    // the relay is on: the key is read (or made) through safeStorage only now
    let publicKey
    try {
      publicKey = await keys.publicKey()
    } catch (error) {
      if (error?.code === 'no_keychain') {
        keychainMissing = true
        log('no keychain')
        setState('off')
        return
      }
      log('key unreadable')
      setState('key_unreadable')
      return
    }
    keychainMissing = false
    if (stopped || !current.enabled || socket !== null) return
    const origin = new URL(current.address).origin
    const url = new URL('/connect', origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let ws
    try {
      // the upgrade request names the key the hello will sign with (protocol v1): the relay refuses a mismatch
      ws = openSocket(url.href, { headers: { [KEY_HEADER]: publicKey } })
    } catch {
      log('socket failed')
      setState('retrying')
      schedule(backoff())
      return
    }
    const entry = { ws, phase: 'challenge', retryAfter: 0, ping: null, missed: 0, handshake: null, closed: false, dropped: false, end: null }
    socket = entry
    status = ''
    setState('connecting')

    const send = (frame) => {
      if (entry.closed) return
      try {
        ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
      } catch {
        // the close that follows says what happened
      }
    }
    entry.send = send
    const finish = () => {
      if (entry.ping !== null) stopEvery(entry.ping)
      if (entry.handshake !== null) cancel(entry.handshake)
      entry.ping = null
      entry.handshake = null
    }
    entry.end = (code) => {
      finish()
      if (entry.closed) return
      try {
        ws.close(code)
      } catch {
        // already closed
      }
    }
    // a broken relay or link: this socket is ended at once and a new one follows with backoff, whether
    // or not the old one ever reports its close
    const fail = (word) => {
      log(word)
      if (socket !== entry) {
        entry.dropped = true
        entry.end(1008)
        return
      }
      drop(1008)
      if (stopped || !current.enabled) return
      setState('retrying')
      schedule(backoff())
    }

    entry.handshake = later(() => {
      entry.handshake = null
      if (socket === entry && entry.phase !== 'online') fail('handshake timeout')
    }, HANDSHAKE_MS)

    async function onChallenge(message) {
      if (message.v !== 1 || typeof message.nonce !== 'string' || !NONCE.test(message.nonce)) return fail('bad challenge')
      entry.phase = 'welcome'
      let sig
      try {
        // the signed words name the relay this Inbox dialed: a relay elsewhere cannot replay them
        sig = await keys.sign(`${SIGN_PREFIX}${origin}:${message.nonce}`)
      } catch {
        return fail('key unreadable')
      }
      if (socket !== entry) return
      send({ t: 'hello', v: 1, key: publicKey, sig, app: typeof version === 'string' ? version : '0.0.0' })
    }

    function onWelcome(message) {
      const inbox = message.inbox === null ? null : typeof message.inbox === 'string' && INBOX.test(message.inbox) ? message.inbox : undefined
      const list = connectionsOf(message.connections)
      const after = message.retry_after
      if (message.v !== 1 || inbox === undefined || typeof message.entitled !== 'boolean' || list === null || !Number.isSafeInteger(after) || after < 0) return fail('bad welcome')
      status = plainText(message.status, STATUS_MAX)
      entry.retryAfter = Math.min(after, RETRY_AFTER_MAX_S)
      if (inbox === null || !message.entitled) {
        entry.phase = 'refused'
        if (inbox !== null) added = true
        connections = list
        log(inbox === null ? 'not added' : 'not active')
        setState(inbox === null ? 'not_added' : 'not_active')
        return
      }
      entry.phase = 'online'
      added = true
      if (entry.handshake !== null) cancel(entry.handshake)
      entry.handshake = null
      connections = list
      attempt = 0
      // two pings in a row with no pong: the socket is half open, so it is ended and made again
      entry.ping = every(() => {
        if (entry.missed >= PINGS_UNANSWERED_MAX) return fail('no pong')
        entry.missed += 1
        send('ping')
      }, PING_MS)
      entry.ping?.unref?.()
      log('online')
      setState('online')
    }

    function onCall(message) {
      if (typeof message.id !== 'string' || !CALL_ID.test(message.id)) return fail('bad call')
      const reply = (result) => send(result.ok === true
        ? { t: 'result', id: message.id, ok: true, data: result.data }
        : { t: 'result', id: message.id, ok: false, error: typeof result.error === 'string' && WORD.test(result.error) ? result.error : 'failed' })
      if (typeof message.conn !== 'string' || !connections.some((c) => c.id === message.conn)) return reply({ ok: false, error: 'unknown_connection' })
      if (typeof message.tool !== 'string') return reply({ ok: false, error: 'unknown_tool' })
      if (!takeToken(message.conn)) return reply({ ok: false, error: 'busy' })
      const store = storeOps()
      if (store === null) return reply({ ok: false, error: 'unavailable' })
      let result
      try {
        // the connection's label, which the store files as the ask's stream
        const label = connections.find((c) => c.id === message.conn)?.label
        result = store.call(message.conn, message.tool, message.args, { label })
      } catch {
        result = null
      }
      reply(isPlainObject(result) ? result : { ok: false, error: 'failed' })
    }

    function onAck(message) {
      const waiting = typeof message.req === 'string' ? pendingAcks.get(message.req) : undefined
      if (waiting === undefined) return
      pendingAcks.delete(message.req)
      cancel(waiting.timer)
      waiting.resolve(message.ok === true ? { ok: true } : { ok: false, reason: typeof message.error === 'string' && WORD.test(message.error) ? message.error : 'refused' })
    }

    function onReplaced() {
      entry.phase = 'replaced'
      log('replaced')
      current = { ...current, enabled: false }
      void settings.write(current)
      status = ''
      setState('replaced')
      drop(1000)
    }

    ws.onmessage = (event) => {
      if (socket !== entry) return
      const data = event?.data
      if (typeof data !== 'string') return fail('bad frame')
      if (data === 'pong') {
        entry.missed = 0
        return
      }
      if (Buffer.byteLength(data, 'utf8') > FRAME_MAX) return fail('frame too large')
      let message
      try {
        message = JSON.parse(data)
      } catch {
        return fail('bad frame')
      }
      if (!isPlainObject(message)) return fail('bad frame')
      if (message.t === 'challenge' && entry.phase === 'challenge') return void onChallenge(message)
      if (message.t === 'welcome' && entry.phase === 'welcome') return onWelcome(message)
      if (message.t === 'call' && entry.phase === 'online') return onCall(message)
      if (message.t === 'ack' && entry.phase === 'online') return onAck(message)
      if (message.t === 'replaced') return onReplaced()
      return fail('bad frame')
    }
    ws.onerror = () => {}
    ws.onclose = (event) => {
      entry.closed = true
      finish()
      // a socket this Inbox already ended, or an old one closing late, changes nothing
      if (entry.dropped || socket !== entry) return
      socket = null
      settleAcks({ ok: false, reason: 'offline' })
      if (stopped || entry.phase === 'replaced' || !current.enabled) return
      const code = event?.code
      if (code === 4000) return onReplaced()
      // a relay that names no Inbox in either refusal says which it was by the close: 4002 knows this
      // Inbox but does not serve it, 4003 does not know it
      if (entry.phase === 'refused' && code === 4002) {
        added = true
        setState('not_active')
      } else if (entry.phase === 'refused' && code === 4003) {
        setState('not_added')
      }
      if (entry.phase === 'refused' && entry.retryAfter > 0) {
        schedule(entry.retryAfter * 1000)
        return
      }
      setState('retrying')
      schedule(backoff())
    }
  }

  async function ask(frame) {
    const open = socket
    if (open === null || state !== 'online') return { ok: false, reason: 'offline' }
    return await new Promise((resolve) => {
      const timer = later(() => {
        pendingAcks.delete(frame.req)
        resolve({ ok: false, reason: 'no_answer' })
      }, ACK_MS)
      pendingAcks.set(frame.req, { resolve, timer })
      open.send(frame)
    })
  }

  function viewNow() {
    // whether it is on, and where, even then: the page keeps Turn off for settings that say on
    const settled = { enabled: current.enabled, address: current.address }
    // known only from a turn on or a connect: a view never asks safeStorage
    if (keychainMissing) return { available: false, reason: 'no_keychain', ...settled }
    if (storeOps() === null) return { available: false, reason: 'store', ...settled }
    return {
      available: true,
      address: current.address,
      enabled: current.enabled,
      state,
      status,
      added,
      connections: connections.map((c) => ({ ...c })),
    }
  }

  return Object.freeze({
    /** Reads the settings and connects if they say on. */
    async start() {
      if (started) return
      started = true
      try {
        current = await settings.read()
      } catch {
        current = { address: null, enabled: false }
      }
      if (current.enabled) await connect()
      changed()
    },
    /** Closes the socket for good (the app quits). */
    stop() {
      stopped = true
      clearRetry()
      drop(1000)
      settleAcks({ ok: false, reason: 'offline' })
      try {
        ops?.close?.()
      } catch {
        // closing at quit
      }
    },
    /**
     * The block's view. With the relay off it never touches safeStorage: the key is the one already
     * loaded in this run, or null (so a launch with the relay off never reaches the Keychain).
     */
    async view() {
      const view = viewNow()
      if (view.available !== true) return view
      view.key = keys.peek()
      if (view.key === null && current.enabled) {
        try {
          view.key = await keys.publicKey()
        } catch {
          view.key = null
        }
      }
      return view
    },
    async turnOn(given) {
      const address = relayAddress(given, { loopback })
      if (address === null) return { ok: false, reason: 'bad_address' }
      // the one place that asks whether safeStorage can keep the key: a press on Turn on
      // refused here, the block keeps Turn on and says why, so the person can unlock and press again
      if (!keys.available()) return { ok: false, reason: 'no_keychain' }
      keychainMissing = false
      if (storeOps() === null) return { ok: false, reason: 'store' }
      const next = { address, enabled: true }
      if (!(await settings.write(next))) return { ok: false, reason: 'not_saved' }
      clearRetry()
      drop(1000)
      current = next
      attempt = 0
      status = ''
      connections = []
      setState('connecting')
      void connect()
      return { ok: true }
    },
    async turnOff() {
      keychainMissing = false
      const next = { address: current.address, enabled: false }
      const saved = await settings.write(next)
      current = next
      clearRetry()
      drop(1000)
      status = ''
      setState('off')
      return saved ? { ok: true } : { ok: false, reason: 'not_saved' }
    },
    async createKey(given) {
      if (socket === null || state !== 'online') return { ok: false, reason: 'offline' }
      const label = labelOf(given)
      if (label === null) return { ok: false, reason: 'bad_label' }
      if (connections.length >= CONNECTIONS_MAX) return { ok: false, reason: 'too_many' }
      const conn = `c_${randomBytes(16).toString('hex')}`
      const key = `irk_${randomBytes(32).toString('base64url')}`
      const hash = createHash('sha256').update(key, 'utf8').digest('hex')
      const answer = await ask({ t: 'key_add', req: randomUUID(), conn, label, hash })
      if (answer.ok !== true) return answer
      connections = [...connections, { id: conn, label, keys: 1 }]
      changed()
      return { ok: true, key, url: `${current.address}/mcp`, label }
    },
    async removeConnection(conn) {
      if (typeof conn !== 'string' || !connections.some((c) => c.id === conn)) return { ok: false, reason: 'not_found' }
      const answer = await ask({ t: 'key_remove', req: randomUUID(), conn })
      if (answer.ok !== true) return answer
      connections = connections.filter((c) => c.id !== conn)
      changed()
      return { ok: true }
    },
  })
}

/**
 * The five channels. Every one checks its arguments first (`bad_request`), then waits for main's
 * proof of the window (`settled()`), then answers only `isOwned(event)`, this Mac's own Settings
 * page; any other sender gets `{ available: false }` and nothing is called. Turning on, creating a
 * key and removing a connection then need `takePress(event)`, a fresh press in that window.
 */
function registerRelayIpc({ ipcMain, settled, isOwned, takePress, relay }) {
  function handle(channel, read, press, call) {
    ipcMain.handle(channel, async (event, ...args) => {
      const input = read(args)
      if (input === null) return { ...BAD_REQUEST }
      await settled()
      const client = relay()
      if (client === null || !isOwned(event)) return { ...UNAVAILABLE }
      if (press && takePress(event) !== true) return { ok: false, reason: 'no_press' }
      try {
        return await call(client, input)
      } catch {
        return { ok: false, reason: 'failed' }
      }
    })
  }
  const none = (args) => (args.length === 0 ? [] : null)
  const text = (max) => (args) => (args.length === 1 && typeof args[0] === 'string' && args[0].length <= max ? args[0] : null)
  handle(CHANNELS.view, none, false, (client) => client.view())
  handle(CHANNELS.turnOn, text(ADDRESS_MAX), true, (client, address) => client.turnOn(address))
  handle(CHANNELS.turnOff, none, false, (client) => client.turnOff())
  handle(CHANNELS.createKey, text(200), true, (client, label) => client.createKey(label))
  handle(CHANNELS.remove, (args) => (args.length === 1 && typeof args[0] === 'string' && CONN.test(args[0]) ? args[0] : null), true,
    (client, conn) => client.removeConnection(conn))
}

module.exports = {
  CHANNELS,
  createPressGate,
  createRelayClient,
  createRelayKeys,
  createRelaySettings,
  registerRelayIpc,
  relayAddress,
}
