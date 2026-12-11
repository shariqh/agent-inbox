'use strict'
// The hub's remote-entry controller (#617, PR 2c): what the desktop app's main process uses to
// own `remote.json` and to check Tailscale. Logic only: no window, no IPC, no page. PR 2d wires it:
// electron/main.cjs makes one per run, and ./remote-entry-ipc.cjs gives it its channels, its
// notifications and what Settings → Other devices (public/remote-settings.js) draws.
//
// Design: docs/superpowers/specs/2026-11-17-remote-inbox-design.md §3.2 ("Writers", "Serve's
// shape, checked by main", "Changes made behind the app's back", "The hub's Settings");
// architecture notes in docs/architecture/remote-inbox.md.
//
// Agents on the hub may run commands without asking, and a message to a session is as good as
// running commands, so turning the entry on exposes the whole hub to whoever passes the gate in
// src/viewer-remote.ts. This module decides when the entry may be on. `turnOn()` writes
// `enabled: true` only after this node's identity and Serve's shape both read ok just then. While
// the entry is on, a check that fails, or that throws, turns it off: a failed read after one retry
// 5 seconds later, anything else at once, and a turn-off that does not land is retried at every
// 5-second tick until it does. It only ever READS Tailscale, with three fixed argument lists, and
// never changes Tailscale's configuration; that half lives in ./remote-tailscale.cjs, and this
// file runs nothing itself (test/serve-state.test.ts checks both sources). It logs nothing.
//
// No callback and no `state()` carries a login, a secret hash, the owner token or a pairing code;
// `view().logins` holds the file's logins for the panel. `tailnetSelf()` (which returns this node's
// login) and `entryStatus()` are results for main only and must never be handed to a page. The
// identity comparison ignores case, as the viewer's gate does.
//
// Across restarts (PR 2e), through `options.stateStore` (./remote-entry-state.cjs), named for this
// remote.json and this viewer (the checkout build and the installed app share userData):
// - The digest of the state main last wrote or the owner accepted is kept: the watched fields
//   (`enabled`, `host`, `port`, `viewerPort`, `logins`, and each device's id, hash and whether the
//   reader keeps it; not a label that stays readable, `pairedAt` or an unknown field). A change made
//   while the app was closed is flagged at the next start. While a change is flagged, and around
//   every write main makes, the kept digest is PENDING, which no file has, so any start before the
//   review flags again, even when remote.json alone was put back to an earlier state main wrote.
//   A process that can write both files defeats this: it is a tripwire against a silent change,
//   not a boundary against a local process.
// - `wanted`, the owner's intent, is kept, so an entry the watch switched off comes back by itself
//   (design §3.5), but only when the file's watched fields are exactly those main wrote when it
//   switched off, with no flag, the same host and login as stored, and Serve ok, all read just
//   then; it writes `enabled: true` and nothing else, and never takes turnOn's identity-change path.
//   A stop for this node's identity never comes back by itself; one for Serve's shape does (see
//   stopEntry). A stop soon after a resume backs off, up to 30 minutes.
// - Off means off: when the state read for this file and viewer says `wanted: false` and the file
//   is on anyway, the watch switches it off again before any Tailscale read (keepOff).
// - The owner's turnOff, the watch's stop and the repair never wait on the state store, and no call
//   to it is waited for longer than STATE_TIMEOUT_MS.
// Without a state store, none of this happens: the first read after start() is the baseline, and
// an entry the watch switched off stays off until the owner switches it on.
const fsp = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { createLockedFile } = require('./update-preferences.cjs')
const { viewerPort: viewerPortFor } = require('./reuse.cjs')
const { PENDING, fileId, storedState } = require('./remote-entry-state.cjs')
const {
  REMOVAL_HINT, TAILSCALE_ARGS, TAILSCALE_PATHS, isObject, parseServeStatus, parseTailnetSelf, plainText, runTailscale, tailscaleCli, validHost,
} = require('./remote-tailscale.cjs')

const REMOTE_FILE = 'remote.json'
const SCHEMA = 1
const FILE_MAX = 64 * 1024
const FETCH_TIMEOUT_MS = 5_000
const CHECK_EVERY_MS = 60_000
const RETRY_AFTER_MS = 5_000
const FILE_EVERY_MS = 5_000
const CODE_RETRY_MS = 1_000
const CODE_WAIT_MS = 6_000
const CODE_WINDOW_MS = 11 * 60_000
const CODE_LIFE_MS = 10 * 60_000
const CODES_KEPT = 4
// #617 PR 2d: after turnOn's write, and before the self test, the viewer's status is read this
// often, for at most this long, until it listens on this port
const LISTEN_EVERY_MS = 250
const LISTEN_WAIT_MS = 6_000
// while sharing is off and Serve still names this address or port (the removal hint), Serve is read
// again this often, and on recheckHint() at most this often (review round 1, item 6)
const HINT_EVERY_MS = 60_000
const HINT_RECHECK_MS = 5_000
// the viewer's bind failure, as its status words it (src/viewer-remote.ts openServer)
const BIND_FAILURE = /^could not listen on 127\.0\.0\.1:(\d+) \(([A-Za-z0-9_]+)\)$/
// resuming: every 5 seconds for 2 minutes after start() or the watch's own stop, then every minute
const RESUME_FAST_MS = 5_000
const RESUME_FAST_FOR_MS = 2 * 60_000
const RESUME_SLOW_MS = 60_000
// a stop within 10 minutes of a resume doubles the wait before the next: 1, 2, 4, 8, 16, then 30 minutes
const FLAP_WINDOW_MS = 10 * 60_000
const BACKOFF_MAX_MS = 30 * 60_000
// the longest any call to the state store is waited for
const STATE_TIMEOUT_MS = 5_000
const PACKAGED_PORT = 4320
const CHECKOUT_PORT = 4393
// a checkout build only (#617, PR 2d), mirroring AGENT_INBOX_PORT: so the panel can be proven
// against a Serve configuration that already forwards to another port. The packaged app ignores it.
const REMOTE_PORT_ENV = 'AGENT_INBOX_REMOTE_PORT'

// The viewer's reader rules (src/viewer-remote.ts readRemoteSetting), mirrored;
// test/remote-entry-settings.test.ts compares the two over many files so they cannot drift.
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants
// A device label by the viewer's one rule (isDeviceLabel in src/remote-pair.ts): 1 to 40
// characters, none a control (Cc), format (Cf) or lone surrogate (Cs) character
const LABEL_FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}]/u
const DEVICE_ID = /^[0-9a-f]{16}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const PAIRED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
const CODE_SHAPE = /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/
const CODE_ID = /^[0-9a-f]{16}$/
const COUNTERS = Object.freeze(['host', 'funnel', 'login', 'path', 'origin', 'device', 'route', 'pair'])

const isPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535
const validLabel = (label) => typeof label === 'string' && Array.from(label).length >= 1 && Array.from(label).length <= 40 && !LABEL_FORBIDDEN.test(label)
// past this depth a watched value is never one the reader accepts, so it is compared as a marker
const CANONICAL_DEPTH = 32

// ── where the file is ──────────────────────────────────────────────────────

/** remote.json beside the hub database: the folder of AGENT_INBOX_DB, else ~/.agent-inbox (remoteDir in src/viewer-remote.ts). */
function remoteFile(env = process.env, home = os.homedir()) {
  const db = env.AGENT_INBOX_DB
  return path.join(db ? path.dirname(path.resolve(db)) : path.join(home, '.agent-inbox'), REMOTE_FILE)
}

/**
 * The entry's loopback port: 4320 for the packaged app; 4393 for a checkout build, or
 * AGENT_INBOX_REMOTE_PORT when that is written as a plain integer from 1024 to 65535.
 */
function entryPort({ isPackaged, env = process.env }) {
  if (isPackaged === true) return PACKAGED_PORT
  const text = env[REMOTE_PORT_ENV]
  const value = typeof text === 'string' && /^[1-9]\d{3,4}$/.test(text) ? Number(text) : null
  return value !== null && value >= 1024 && value <= 65535 ? value : CHECKOUT_PORT
}

// ── remote.json ────────────────────────────────────────────────────────────

/** A device entry the viewer's reader keeps: a 16-hex id, a label by the label rule, a 64-hex hash. */
function validDevice(entry) {
  return isObject(entry) && typeof entry.id === 'string' && DEVICE_ID.test(entry.id) && validLabel(entry.label)
    && typeof entry.secretSha256 === 'string' && SHA256_HEX.test(entry.secretSha256)
}

/**
 * Which entries of a device list the reader keeps: each valid by validDevice, and the first entry
 * with its id (#617, PR 2d review round 2). A later entry with an id already used is unreadable
 * whatever it holds, so a second key under a paired Mac's id never opens the gate. The viewer's
 * reader in src/viewer-remote.ts applies the same rule.
 */
function readableEntries(listed) {
  const seen = new Set()
  return listed.map((entry) => {
    const id = isObject(entry) ? entry.id : undefined
    const first = typeof id === 'string' && !seen.has(id)
    if (typeof id === 'string') seen.add(id)
    return first && validDevice(entry)
  })
}

// #701: a guest's grant by the reader's rule (guestGrant in src/remote-pair.ts), mirrored
const guestProject = (name) => plainText(name, 254) && !name.startsWith('@')
function grantOf(login, projects) {
  if (!plainText(login, 254) || !Array.isArray(projects) || !projects.every(guestProject)) return null
  return { login: login.toLowerCase(), projects: [...new Set(projects)].sort() }
}
// the reader keeps at most this many guests, and pairs no more (MAX_GUESTS in src/remote-pair.ts)
const MAX_GUESTS = 64
// a new guest's account, as Settings → Macs takes it: an account name with one @, like Tailscale's logins
const NEW_LOGIN = /^[^\s@]+@[^\s@]+$/

// Shared project: a display name (a guest's, or the owner's own), as the viewer's reader takes it
// (displayName in src/viewer-remote.ts): trimmed, 1 to 40 characters, no control characters
const NAME_MAX = 40
function displayName(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return plainText(trimmed, NAME_MAX) ? trimmed : null
}

/**
 * The first release with the person rules (PR 1 of the shared project) in the hub's own store:
 * a session older than this could write to a shared project without them. A fixed floor, never the
 * running build, so a hub's own update does not move it. Only main reads it, so it lives here.
 */
const SHARED_MIN_SERVER_VERSION = '3.8.0'

/** `3.7.1` against `3.8.0`, numerically by dotted part; a version that is not dotted numbers is older than any. */
function versionBelow(version, minimum) {
  if (typeof version !== 'string' || !/^\d+(\.\d+)*$/.test(version)) return true
  const have = version.split('.').map(Number)
  const need = minimum.split('.').map(Number)
  for (let i = 0; i < Math.max(have.length, need.length); i += 1) {
    const a = have[i] ?? 0
    const b = need[i] ?? 0
    if (a !== b) return a < b
  }
  return false
}

/** How long a session row with no server pid main can check, or one from another Mac, still counts. */
const OPEN_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * This Mac's name as a session's server records it (src/session-place.ts readPlace): AGENT_INBOX_MACHINE,
 * else the host name up to its first dot.
 */
function thisMachine(env) {
  const override = env.AGENT_INBOX_MACHINE
  return typeof override === 'string' && override !== '' ? override : os.hostname().split('.')[0]
}

/** Whether a process with this pid runs: signal 0 checks and sends nothing. ESRCH is gone; EPERM, or any other answer, runs. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
  }
}

/** #701: the guests the reader keeps, as the panel draws them: an id no device or earlier guest holds, a whole grant, the first MAX_GUESTS. */
function readableGuests(doc, devices) {
  const seen = new Set(devices.map((entry) => entry.id))
  const kept = []
  for (const entry of Array.isArray(doc.guests) ? doc.guests : []) {
    const id = isObject(entry) ? entry.id : undefined
    const first = typeof id === 'string' && !seen.has(id)
    if (typeof id === 'string') seen.add(id)
    const grant = validDevice(entry) ? grantOf(entry.login, entry.projects) : null
    // a name or switch the reader cannot read is dropped, never the guest; `agents` outside the guest's projects is dropped
    const agents = grant && Array.isArray(entry.agents) && entry.agents.every(guestProject)
      ? [...new Set(entry.agents)].filter((name) => grant.projects.includes(name)).sort()
      : []
    if (first && grant) kept.push({ id, label: entry.label, pairedAt: typeof entry.pairedAt === 'string' && PAIRED_AT.test(entry.pairedAt) ? entry.pairedAt : null, ...grant, name: displayName(entry.name), agents })
    if (kept.length === MAX_GUESTS) break
  }
  return kept
}

/** The entries the reader keeps, in order. */
const readableOf = (listed) => {
  const keep = readableEntries(listed)
  return listed.filter((_, i) => keep[i])
}

/** The reader's field rules on a parsed document: the checked setting, or the fixed reason it is off. */
function parseSetting(doc) {
  const host = typeof doc.host === 'string' ? doc.host.toLowerCase() : ''
  if (!validHost(host)) return { ok: false, reason: 'bad_host' }
  const logins = doc.logins
  if (!Array.isArray(logins) || logins.length < 1 || logins.length > 16 || !logins.every((login) => plainText(login, 254))) {
    return { ok: false, reason: 'bad_logins' }
  }
  const { port, viewerPort } = doc
  if (!isPort(viewerPort) || !isPort(port) || port < 1024 || port === viewerPort) return { ok: false, reason: 'bad_port' }
  const listed = doc.devices === undefined ? [] : doc.devices
  if (!Array.isArray(listed) || listed.length > 16) return { ok: false, reason: 'bad_devices' }
  // a malformed device is dropped, never turning the rest off, but still counted
  const devices = readableOf(listed).map(({ id, label, pairedAt }) => ({
    id, label, pairedAt: typeof pairedAt === 'string' && PAIRED_AT.test(pairedAt) ? pairedAt : null,
  }))
  return {
    ok: true,
    setting: {
      enabled: doc.enabled === true, viewerPort, port, host, logins: logins.map((login) => login.toLowerCase()), devices,
      unreadableDevices: listed.length - devices.length,
      // the device ids the reader saw, readable or not, are taken
      guests: readableGuests(doc, listed.filter(isObject)),
      ownerName: displayName(doc.ownerName),
    },
  }
}

/**
 * Reads remote.json by the viewer's rules: opened without following a symlink, checked on the open
 * descriptor (a regular file this user owns, no group or other bits unless `allowOpen`, at most
 * 64 KiB), strict UTF-8, a JSON object with schema 1. Never throws. Gives `{ state: 'missing' }`,
 * `{ state: 'refused', reason }`, or `{ state: 'document', doc, setting, problem }`, where
 * `setting` is null and `problem` names the field when the reader would read it as off.
 */
async function readDocument(file, fsImpl, uid, allowOpen = false) {
  const refused = (reason) => ({ state: 'refused', reason })
  if (uid === undefined || uid === null) return refused('unsupported')
  let handle
  try {
    handle = await fsImpl.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing' }
    return refused(error?.code === 'ELOOP' ? 'not_regular' : 'unreadable')
  }
  let bytes
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return refused('not_regular')
    if (stat.uid !== uid) return refused('not_owner')
    if ((stat.mode & 0o077) && !allowOpen) return refused('open_to_others')
    if (stat.size > FILE_MAX) return refused('too_large')
    const buffer = Buffer.alloc(FILE_MAX + 1)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total === buffer.length) break
    }
    if (total > FILE_MAX) return refused('too_large')
    bytes = buffer.subarray(0, total)
  } catch {
    return refused('unreadable')
  } finally {
    try {
      await handle.close()
    } catch {
      // a handle that will not close changes nothing that was read
    }
  }
  let value
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return refused('not_json')
  }
  if (!isObject(value)) return refused('not_object')
  if (!Number.isSafeInteger(value.schema) || value.schema < 1) return refused('no_schema')
  // a newer schema is never read as on, and never written over
  if (value.schema > SCHEMA) return refused('newer_schema')
  const parsed = parseSetting(value)
  return parsed.ok
    ? { state: 'document', doc: value, setting: parsed.setting, problem: null }
    : { state: 'document', doc: value, setting: null, problem: parsed.reason }
}

/**
 * JSON with every object's keys sorted, so equal values give equal text. Past CANONICAL_DEPTH a
 * value is written as one marker: no reader-accepted watched value is that deep, so two such values
 * are both dormant, and a change to or from one still differs from any accepted value.
 */
function canonical(value, depth = 0) {
  if (depth > CANONICAL_DEPTH) return '"\u0000too-deep"'
  if (Array.isArray(value)) return `[${value.map((child) => canonical(child, depth + 1)).join(',')}]`
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`).join(',')}}`
  return JSON.stringify(value === undefined ? null : value)
}

/**
 * What the outside-change watch compares: the fields that decide who gets in, as they are in the
 * file, and for each device its id, its hash and whether the reader keeps it. A label decides that
 * last part (the reader drops a device with a bad label), so an edit that makes a dormant hash live,
 * or a live one dormant, is a change; a rename that keeps it readable is not.
 */
function watchedState(read) {
  if (read.state !== 'document') return { file: read.state === 'missing' ? 'missing' : read.reason }
  const doc = read.doc
  const pick = (key) => (doc[key] === undefined ? null : doc[key])
  return {
    file: 'document',
    enabled: pick('enabled'),
    host: pick('host'),
    port: pick('port'),
    viewerPort: pick('viewerPort'),
    logins: pick('logins'),
    devices: Array.isArray(doc.devices)
      ? ((keep) => doc.devices.map((entry, i) => (isObject(entry)
        ? { id: entry.id ?? null, secretSha256: entry.secretSha256 ?? null, readable: keep[i] }
        : { entry, readable: false })))(readableEntries(doc.devices))
      : pick('devices'),
    // #701: guests get in too, so any change to them is one; only when present, so a file with none
    // keeps the digest an earlier build recorded
    ...(doc.guests === undefined ? {} : { guests: doc.guests }),
  }
}

const digestOf = (state) => crypto.createHash('sha256').update(canonical(state)).digest('hex')

/** Each readable device's label by id, from a document (never its hash). */
function labelsOf(doc) {
  const labels = new Map()
  if (isObject(doc) && Array.isArray(doc.devices)) for (const entry of readableOf(doc.devices)) labels.set(entry.id, entry.label)
  return labels
}

// what a missing file is compared as: no setting and no device
const NO_FILE = Object.freeze({ file: 'document', enabled: null, host: null, port: null, viewerPort: null, logins: null, devices: [] })

/** #701: the guests a watched state lets in, by id, with the hash each pairs with. */
function guestsIn(state) {
  const raw = Array.isArray(state.guests) ? state.guests : []
  const devices = (Array.isArray(state.devices) ? state.devices : []).filter(isObject)
  return new Map(readableGuests({ guests: raw }, devices)
    .map((guest) => [guest.id, { ...guest, secretSha256: raw.find((entry) => isObject(entry) && entry.id === guest.id).secretSha256 }]))
}

const guestFact = ({ label, login, projects, agents }) => ({ label, account: login, projects: [...projects], agents: [...agents] })

/**
 * What changed between the state the owner last accepted (`base`, with its labels) and the file as
 * read now, as facts with no values: no owner's login, host, port or hash, only labels, counts, and
 * a guest's account and projects (review round 1, item 7). `unknown` when there is nothing to compare with: the change was found at the
 * first look after a start, so it was made while the app was closed.
 */
function changesOf(base, current) {
  const facts = {
    unknown: false, missing: false, unreadable: false, switched: null, address: false, account: false, port: false,
    added: [], removed: [], keyChanged: [], unreadableAdded: 0, unreadableRemoved: 0, guestsAdded: [], guestsRemoved: [], guestsChanged: [],
  }
  if (current.state === 'missing') return { ...facts, missing: true }
  if (current.state !== 'document') return { ...facts, unreadable: true }
  if (base === null || (base.state.file !== 'document' && base.state.file !== 'missing')) return { ...facts, unknown: true }
  const before = base.state.file === 'missing' ? NO_FILE : base.state
  const after = watchedState(current)
  const same = (key) => canonical(before[key]) === canonical(after[key])
  if ((before.enabled === true) !== (after.enabled === true)) facts.switched = after.enabled === true ? 'on' : 'off'
  facts.address = !same('host')
  facts.account = !same('logins')
  facts.port = !same('port') || !same('viewerPort')
  const entries = (devices) => (Array.isArray(devices) ? devices : [])
  const keys = (devices) => new Map(entries(devices).filter((entry) => entry.readable).map((entry) => [entry.id, entry.secretSha256]))
  const was = keys(before.devices)
  const now = keys(after.devices)
  const labels = labelsOf(current.doc)
  for (const [id, hash] of now) {
    if (!was.has(id)) facts.added.push(labels.get(id))
    else if (was.get(id) !== hash) facts.keyChanged.push(labels.get(id))
  }
  for (const id of was.keys()) if (!now.has(id)) facts.removed.push(base.labels.get(id) ?? 'a paired Mac')
  const dormant = entries(after.devices).length - now.size - (entries(before.devices).length - was.size)
  facts.unreadableAdded = Math.max(dormant, 0)
  facts.unreadableRemoved = Math.max(-dormant, 0)
  // #701: a guest's account, projects, key or (shared project) agent switch, any of which changes what it reaches
  const guestsWas = guestsIn(before)
  const guestsNow = guestsIn(after)
  for (const [id, guest] of guestsNow) {
    const old = guestsWas.get(id)
    if (!old) facts.guestsAdded.push(guestFact(guest))
    else if (old.login !== guest.login || old.secretSha256 !== guest.secretSha256 || canonical(old.projects) !== canonical(guest.projects) || canonical(old.agents) !== canonical(guest.agents)) facts.guestsChanged.push(guestFact(guest))
  }
  for (const [id, guest] of guestsWas) if (!guestsNow.has(id)) facts.guestsRemoved.push(guestFact(guest))
  return facts
}

/** A bind failure in the viewer's status for this port, as a fixed word; null for anything else. */
function listenFailure(status, port) {
  if (!status.on || status.listening || typeof status.error !== 'string') return null
  const match = status.error.match(BIND_FAILURE)
  if (!match || Number(match[1]) !== port) return null
  return match[2] === 'EADDRINUSE' ? 'port_in_use' : 'cannot_listen'
}

/** The devices and guests (#701) added at the end of their lists, when nothing else changed; else null. */
function addedDevices(before, after) {
  // no state to compare with: a baseline kept only as a digest, across a restart
  if (before === null || before.file !== 'document' || after.file !== 'document') return null
  for (const key of ['enabled', 'host', 'port', 'viewerPort', 'logins']) if (canonical(before[key]) !== canonical(after[key])) return null
  const tail = (key) => {
    const was = before[key] ?? []
    const now = after[key] ?? []
    if (!Array.isArray(was) || !Array.isArray(now) || now.length < was.length) return null
    for (let i = 0; i < was.length; i += 1) if (canonical(was[i]) !== canonical(now[i])) return null
    return now.slice(was.length)
  }
  const devices = tail('devices')
  const guests = tail('guests')
  return devices && guests && devices.length + guests.length > 0 ? [...devices, ...guests] : null
}

/** The status route's answer, only when its shape is right, copied field by field. */
function checkStatus(body) {
  if (!isObject(body)) return null
  const { on, listening, port, host, error, codePending, paired, refused } = body
  if (typeof on !== 'boolean' || typeof listening !== 'boolean' || typeof codePending !== 'boolean') return null
  if (!(port === null || isPort(port)) || !(host === null || (typeof host === 'string' && host.length <= 253))) return null
  if (!(error === null || (typeof error === 'string' && error.length <= 500))) return null
  // each pairing names the device and the code it used, so main can tell its own code from another's
  if (!Array.isArray(paired) || paired.length > 16 || !paired.every((entry) => isObject(entry)
    && typeof entry.device === 'string' && DEVICE_ID.test(entry.device) && typeof entry.codeId === 'string' && CODE_ID.test(entry.codeId))) return null
  if (!isObject(refused) || !COUNTERS.every((key) => Number.isSafeInteger(refused[key]) && refused[key] >= 0)) return null
  return {
    on, listening, port, host, error, codePending, paired: paired.map(({ device, codeId }) => ({ device, codeId })),
    refused: Object.fromEntries(COUNTERS.map((key) => [key, refused[key]])),
  }
}

/**
 * The fields the reader knows, from primitives only, for the one write that must land when the
 * document cannot be written back (an unknown field nested too deep to serialise): turning off.
 */
function knownFields(doc) {
  const known = { schema: SCHEMA, enabled: false }
  if (typeof doc.host === 'string') known.host = doc.host
  if (isPort(doc.port)) known.port = doc.port
  if (isPort(doc.viewerPort)) known.viewerPort = doc.viewerPort
  if (Array.isArray(doc.logins) && doc.logins.every((login) => typeof login === 'string')) known.logins = [...doc.logins]
  known.devices = Array.isArray(doc.devices)
    ? readableOf(doc.devices).map(({ id, label, secretSha256, pairedAt }) => (
      typeof pairedAt === 'string' ? { id, label, secretSha256, pairedAt } : { id, label, secretSha256 }))
    : []
  return known
}

/** The document as written, or null when it cannot be serialised. */
function serialise(doc) {
  try {
    return `${JSON.stringify(doc, null, 2)}\n`
  } catch {
    return null
  }
}

async function discard(response) {
  try {
    await response.body?.cancel()
  } catch {
    // nothing to read
  }
}

// a reading of this node that may come right by itself (Tailscale starting, a read that failed)
const SELF_NOT_YET = new Set(['no_cli', 'failed', 'not_json', 'unreadable', 'no_dns_name', 'bad_host', 'no_login'])
const IDENTITY_STOPS = new Set(['identity_changed', 'tagged'])

/** The word state().resume gives for why the entry is not back yet, from a stop's or a check's reason. */
function waitingFor(reason) {
  if (reason === 'not_running') return 'tailscale_not_running'
  if (IDENTITY_STOPS.has(reason)) return 'needs_owner'
  if (SELF_NOT_YET.has(reason)) return 'tailscale_unreadable'
  return `serve_not_ok:${reason}`
}

// ── the controller ─────────────────────────────────────────────────────────

/**
 * Everything main needs for the remote entry, in one object: the Tailscale reads, the settings
 * store (the only writer of remote.json besides the viewer's pairing write, under the same lock),
 * the pairing code and status requests to the app's own viewer, the self test, and the watch.
 */
function createRemoteEntry(options = {}) {
  const env = options.env ?? process.env
  const file = remoteFile(env, options.home ?? os.homedir())
  const viewerPort = options.viewerPort ?? viewerPortFor({ isPackaged: options.isPackaged === true, env })
  const port = options.port ?? entryPort({ isPackaged: options.isPackaged === true, env })
  const fsImpl = options.fsImpl ?? fsp
  const uid = options.uid ?? process.getuid?.()
  const ownerToken = options.ownerToken
  const fetchImpl = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const setIntervalFn = options.setInterval ?? setInterval
  const clearIntervalFn = options.clearInterval ?? clearInterval
  const deps = {
    execFile: options.execFile,
    exists: options.exists,
    setTimeout: options.setTimeout ?? setTimeout,
    clearTimeout: options.clearTimeout ?? clearTimeout,
  }
  const call = (callback, ...args) => {
    try {
      callback?.(...args)
    } catch {
      // a callback that throws never stops the watch
    }
  }
  const locked = createLockedFile(file, fsImpl)
  const read = (allowOpen = false) => readDocument(file, fsImpl, uid, allowOpen)

  // the watch's memory
  let recorded = null // { state, digest } main last wrote or accepted
  // what the owner last accepted, with its labels, for review()'s facts (review round 1, item 7):
  // moves with main's own writes only while nothing is flagged, so the facts are always against the
  // state before the change; null when there is nothing to compare with
  let base = null
  let flag = false
  const notified = new Set()
  // the codes main's own requestCode() received, newest last: { codeId, at }; the code itself is never kept
  const codes = []
  let lastServe = null
  let lastSelf = null
  let lastCheckAt = null
  let retryAt = null
  let hintRead = false
  let stopped = null
  // a turn-off that failed: retried at every tick until it lands
  let pendingStop = null
  let flagDigest = null
  // rises with each of main's own writes, so a file check that read before one is not compared after it
  let writes = 0
  let timer = null
  let ticking = null
  // kept across restarts through the state store (PR 2e); none of it is used without one
  const stateStore = options.stateStore ?? null
  // what the kept state is for: this remote.json and this viewer (the other build shares userData)
  const stateFor = { file: fileId(file), viewerPort }
  let loading = null // the first read of the store: never rejects, settles within STATE_TIMEOUT_MS
  let loadDone = false
  let firstSeen = null // the file as first seen, when main wrote before the kept state was read
  let keptDigest = null // the digest of the state main last wrote or accepted
  let wanted = false // the owner's intent
  let ownerSetWanted = false
  // the first read of the store succeeded and found a state for this remote.json and viewer
  let stateRead = false
  let stateSaved = null
  let stateDirty = false
  let saving = Promise.resolve()
  // rises with each of the owner's own operations, so a resume checked before one never writes after it
  let intent = 0
  // rises with each start() and stop(), so a resume checked in one run of the watch never writes in another
  let runs = 0
  let startedAt = null
  let resumeAt = null
  let fastUntil = 0
  let resumedAt = null
  let flaps = 0
  let waiting = null
  let needsOwner = null
  // whether the viewer's last status said it listens on this port (#617, PR 2d); null before any read
  let listening = null
  // the viewer's bind failure for this port, as a fixed word, from the last status read
  let listenError = null
  const NO_STATUS = Object.freeze({ ok: false, reason: 'unreachable' })
  const FALLBACK_VIEW = Object.freeze({
    available: false, enabled: false, host: null, port, viewerPort, logins: [], devices: [], guests: [], unreadableDevices: 0, problem: 'unreadable',
  })

  async function tailnetSelf() {
    const run = await runTailscale('self', deps)
    return run.ok ? parseTailnetSelf(run.text) : { ok: false, reason: run.reason }
  }

  async function serveState(host, servePort) {
    const run = await runTailscale('serve', deps)
    if (!run.ok) return { ok: false, reason: 'unreadable', present: false }
    try {
      return parseServeStatus(run.text, host, servePort)
    } catch {
      return { ok: false, reason: 'unreadable', present: false }
    }
  }

  function viewOf(current) {
    const base = { available: true, enabled: false, host: null, port, viewerPort, logins: [], devices: [], guests: [], ownerName: null, unreadableDevices: 0, problem: null }
    if (current.state === 'missing') return base
    if (current.state === 'refused') return { ...base, available: false, problem: current.reason }
    if (!current.setting) return { ...base, problem: current.problem }
    const setting = current.setting
    const mine = setting.viewerPort === viewerPort
    return {
      available: true,
      enabled: setting.enabled && mine,
      host: setting.host,
      port: setting.port,
      viewerPort: setting.viewerPort,
      logins: [...setting.logins],
      // never a secretSha256, never anything else from the file
      devices: setting.devices.map(({ id, label, pairedAt }) => ({ id, label, pairedAt })),
      // #701: a guest's login is the account the owner typed for it
      guests: setting.guests.map(({ id, label, pairedAt, login, projects, name, agents }) => ({ id, label, pairedAt, login, projects: [...projects], name, agents: [...agents] })),
      ownerName: setting.ownerName,
      // entries the reader drops still count toward its limit of 16, so the panel says how many
      unreadableDevices: setting.unreadableDevices,
      problem: setting.enabled && !mine ? 'other_viewer' : null,
    }
  }

  async function view() {
    await locked.settled()
    return viewOf(await read())
  }

  function record(state, doc) {
    recorded = { state, digest: digestOf(state) }
    if (!flag) base = { state, labels: labelsOf(doc) }
  }

  /** A store call, never longer than STATE_TIMEOUT_MS: a call that takes longer counts as failed. */
  function bounded(callStore) {
    return new Promise((resolve, reject) => {
      let guard = null
      const done = (settle) => (value) => {
        try {
          if (guard !== null) deps.clearTimeout(guard)
        } catch {
          // the guard fires into a settled promise, which changes nothing
        }
        settle(value)
      }
      try {
        guard = deps.setTimeout(() => reject(new Error('state store timed out')), STATE_TIMEOUT_MS)
        guard?.unref?.()
      } catch {
        guard = null
      }
      Promise.resolve().then(callStore).then(done(resolve), done(reject))
    })
  }

  /**
   * Reads the kept state once. A store that fails to read, times out or answers anything else, and a
   * state kept for another remote.json or viewer, is none kept.
   */
  function loadState() {
    if (loading === null) {
      if (!stateStore) {
        loadDone = true
        loading = Promise.resolve()
        return loading
      }
      loading = (async () => {
        let stored = null
        try {
          stored = storedState(await bounded(() => stateStore.read()))
          stateSaved = true
        } catch {
          stateSaved = false
        }
        if (stored && (stored.file !== stateFor.file || stored.viewerPort !== stateFor.viewerPort)) stored = null
        stateRead = stored !== null
        keptDigest = stored ? stored.digest : null
        if (stored && !ownerSetWanted) wanted = stored.wanted
        loadDone = true
        if (firstSeen !== null) judgeFirstSeen()
      })()
    }
    return loading
  }

  /**
   * Queues one write of the kept state, after the read. While a change is flagged, while no digest
   * is kept, and for `kind: 'pending'` (before main writes remote.json), it writes PENDING, which no
   * file has: any start before the review, a crash mid-write or a failed later save, flags. `wanted`
   * is the owner's intent, or what an operation will leave; only the owner's turnOn may raise it
   * (`allowRaise`), and a store that refuses to raise it is followed. A store that fails or takes
   * longer than STATE_TIMEOUT_MS never fails the operation: `stateSaved` says so.
   */
  function queueSave(kind = 'real', { allowRaise = false, leaving } = {}) {
    if (!stateStore) return Promise.resolve()
    stateDirty = false
    saving = saving.then(async () => {
      await loadState()
      const real = kind === 'real' && !flag && recorded !== null && keptDigest !== null && keptDigest !== PENDING
      const next = { digest: real ? keptDigest : PENDING, wanted: leaving ?? wanted, ...stateFor }
      try {
        const answer = await bounded(() => stateStore.write(next, { allowRaise }))
        stateSaved = true
        // another copy switched it off since: follow the store, never the stale copy
        if (next.wanted && isObject(answer) && answer.wanted === false) wanted = false
      } catch {
        stateSaved = false
      }
    })
    return saving
  }

  /** Main wrote or accepted this state: it is the kept baseline, and while a change is flagged, the one Review accepts. */
  function keep(digest) {
    if (flag) flagDigest = digest
    if (!stateStore) return
    keptDigest = digest
    stateDirty = true
  }

  function setWanted(value, byOwner = false) {
    if (!stateStore) return
    wanted = value
    if (byOwner) ownerSetWanted = true
    stateDirty = true
  }

  /** With no digest kept, a file that is absent, or off with no device entry at all, is a quiet baseline. */
  function quietWithoutState(current) {
    if (current.state === 'missing') return true
    if (current.state !== 'document') return false
    const { enabled, devices } = current.doc
    return enabled !== true && (devices === undefined || (Array.isArray(devices) && devices.length === 0))
  }

  const quietFirst = (current, digest) => digest === keptDigest || (keptDigest === null && quietWithoutState(current))

  /** The first look after this controller was made: compared with the kept digest when there is a store. */
  function firstLook(current, state, digest) {
    if (!stateStore || (loadDone && quietFirst(current, digest))) {
      recorded = { state, digest }
      base = { state, labels: labelsOf(current.doc) }
      keep(digest)
      return
    }
    if (!loadDone) {
      // the owner's switch-off, or the watch's stop, ran before the kept state was read: the file
      // as it was is judged once it is
      firstSeen = { current, digest }
      recorded = { state, digest }
      base = { state, labels: labelsOf(current.doc) }
      return
    }
    // changed while the app was closed (or no state kept, and the file is on or holds devices):
    // the baseline stays the kept digest until the owner acknowledges
    recorded = { state: null, digest: keptDigest }
    base = null
    flagOutside(digest)
  }

  function judgeFirstSeen() {
    const seen = firstSeen
    firstSeen = null
    if (!quietFirst(seen.current, seen.digest)) {
      // what it was before the app started is not known
      base = null
      flagOutside(seen.digest)
      // main wrote since: Review accepts the file as it now is
      if (recorded.digest !== seen.digest) flagDigest = recorded.digest
    }
    keptDigest = recorded.digest
    stateDirty = true
  }

  function flagOutside(digest) {
    flag = true
    flagDigest = digest
    // saved at once: a review is due whatever the file holds at the next start
    stateDirty = true
    if (notified.has(digest)) return
    notified.add(digest)
    call(options.onOutsideChange)
  }

  /** The codes main received within `ms`, dropping older ones (a clock that went back drops them too). */
  function recentCodes(ms) {
    const t = now()
    while (codes.length > 0 && !(t - codes[0].at <= CODE_WINDOW_MS && t >= codes[0].at)) codes.shift()
    return codes.filter((entry) => t - entry.at <= ms)
  }

  /**
   * Compares the file as read with what main last wrote or accepted. Only devices added at the
   * end, each listed in the viewer's `paired` with the id of a code main's own requestCode()
   * received in the last 11 minutes (one code per device), is an expected pairing: announced, and
   * accepted. Anything else is flagged once per distinct state; a code any other local process
   * made proves nothing. Nothing is ever reverted. Synchronous: the viewer's status is read before,
   * by the caller, so this can run under the lock and two calls can never interleave.
   *
   * Known limit: the viewer's `paired` list carries no hash, so a hash swapped under a just-paired id
   * before the next check is announced as the expected pairing; the owner's device then fails to
   * connect. The viewer's list also starts empty when it restarts, so a pairing seen across a
   * restart is flagged (the safe side).
   */
  function observe(current, status) {
    const state = watchedState(current)
    const digest = digestOf(state)
    if (recorded === null) {
      firstLook(current, state, digest)
      return
    }
    if (digest === recorded.digest) return
    const added = addedDevices(recorded.state, state)
    if (added && current.setting && recentCodes(CODE_WINDOW_MS).length >= added.length) {
      const mine = new Set(recentCodes(CODE_WINDOW_MS).map((entry) => entry.codeId))
      const used = new Set()
      const labels = added.map((entry) => {
        const device = [...current.setting.devices, ...current.setting.guests].find((known) => isObject(entry) && known.id === entry.id)
        const pairing = status.ok ? status.status.paired.find((seen) => isObject(entry) && seen.device === entry.id) : undefined
        if (!device || !pairing || !mine.has(pairing.codeId) || used.has(pairing.codeId)) return null
        used.add(pairing.codeId)
        return device.label
      })
      if (labels.every((label) => label !== null)) {
        // each code pairs once: forget the ones used
        for (let i = codes.length - 1; i >= 0; i -= 1) if (used.has(codes[i].codeId)) codes.splice(i, 1)
        recorded = { state, digest }
        if (!flag) base = { state, labels: labelsOf(current.doc) }
        keep(digest)
        for (const label of labels) call(options.onPaired, label)
        return
      }
    }
    flagOutside(digest)
  }

  /** The viewer's status when a code main asked for could explain a change, read before any lock. */
  async function statusIfNeeded() {
    return recentCodes(CODE_WINDOW_MS).length > 0 ? entryStatus() : NO_STATUS
  }

  /** The watch's file check: the status first, then the file, then observe; skipped when main wrote meanwhile. */
  async function checkFile() {
    // the first look needs the kept digest: waited for at most STATE_TIMEOUT_MS
    await loadState()
    const status = await statusIfNeeded()
    const before = writes
    const current = await read()
    if (writes !== before) return
    observe(current, status)
    // saved without waiting here: the tick waits once Serve was checked
    if (stateDirty) queueSave()
    await keepOff(current)
  }

  /**
   * Off means off. When the state read for this remote.json and viewer says the owner wants the
   * entry off, and the file is on for this viewer anyway (put back, or edited, behind the app's
   * back), the watch switches it off again: `enabled: false` and nothing else, the same write as its
   * own stop, before any Tailscale read and without waiting for one, announced once as `not_wanted`
   * and retried at every tick if it does not land. The change is flagged as any other. Only an
   * explicit `wanted: false` read for this file and viewer counts: no state, another file's or
   * viewer's, a read that failed or timed out, or no store at all is not the owner's Off.
   */
  async function keepOff(current) {
    if (!stateStore || !stateRead || wanted || pendingStop !== null) return
    const setting = current.state === 'document' ? current.setting : null
    if (setting === null || !setting.enabled || setting.viewerPort !== viewerPort) return
    await stopEntry('not_wanted', setting)
  }

  /**
   * One write under the lock. `change(current)` returns `{ doc }` to write, `{ refuse }`, or `{}`
   * for nothing to do. The file as read under the lock is observed first, so a change made
   * outside the app is flagged and never hidden by main's own write.
   */
  async function write(change, { off = false, allowRaise = false, leaving } = {}) {
    // Nothing that waits on a process or the network runs under the lock: the viewer's pairing write
    // waits at most about 5 seconds for it. So the viewer's status is read first, and only when a
    // code main asked for could explain a change; under the lock it is only compared, synchronously.
    // A pairing that lands after that read is flagged.
    //
    // `off`: the owner's switch-off, the watch's stop and the repair never wait on the state store;
    // they write the file and leave the state to follow.
    const loaded = loadState()
    if (!off) await loaded
    const status = await statusIfNeeded()
    // before remote.json changes, the kept state says a review is due, with the `wanted` the
    // operation will leave; the real digest follows the write
    const before = queueSave('pending', { allowRaise, leaving })
    if (!off) await before
    let outcome
    try {
      outcome = await locked.mutate(async () => {
        const current = await read()
        observe(current, status)
        const decided = await change(current)
        if (decided.refuse) return { ok: false, reason: decided.refuse }
        if (!decided.doc) return { ok: true }
        let doc = decided.doc
        let text = serialise(doc)
        let unknownFieldsDropped = false
        // only turning off falls back to the known fields: that write must land
        if (text === null && decided.fallback) {
          doc = decided.fallback
          text = serialise(doc)
          unknownFieldsDropped = true
        }
        if (text === null) return { ok: false, reason: 'not_serialisable' }
        if (Buffer.byteLength(text) > FILE_MAX) return { ok: false, reason: 'too_large_to_write' }
        await locked.atomicWrite(doc)
        writes += 1
        record(watchedState({ state: 'document', doc }), doc)
        keep(recorded.digest)
        // any write voids a pending code (the viewer ties a code to the file it was made under)
        const voided = recentCodes(CODE_LIFE_MS).length > 0
        codes.length = 0
        return { ok: true, voidedCode: voided, unknownFieldsDropped }
      })
    } catch {
      outcome = { ok: false, reason: 'write_failed' }
    }
    // after the lock: the state store has its own
    const after = queueSave('real', { allowRaise })
    if (!off) await after
    if (!outcome.ok) return outcome
    const result = { ok: true, view: await view(), voidedCode: outcome.voidedCode === true }
    return outcome.unknownFieldsDropped ? { ...result, unknownFieldsDropped: true } : result
  }

  /** `{ removeDevices: true }`: the owner agreed that a changed account or address removes the paired Macs. */
  async function turnOn(options) {
    const removeDevices = isObject(options) && options.removeDevices === true
    intent += 1
    await loadState()
    if (!isPort(viewerPort) || !isPort(port) || port < 1024 || port === viewerPort) return { ok: false, reason: 'port_clash', step: 'file' }
    // both, checked now: this node's identity, then Serve's shape for it
    const self = await tailnetSelf()
    if (!self.ok) return { ok: false, reason: self.reason, step: 'self' }
    const serve = await serveState(self.host, port)
    if (!serve.ok) return { ok: false, reason: serve.reason, step: 'serve' }
    let removed = 0
    let dropped = 0
    let entries = 0
    const result = await write((current) => {
      if (current.state === 'refused') return { refuse: current.reason }
      const doc = current.state === 'missing' ? { schema: SCHEMA } : current.doc
      // never take the entry over from the other build's viewer while it is on there
      if (current.setting?.enabled && current.setting.viewerPort !== viewerPort) return { refuse: 'other_viewer' }
      const listed = doc.devices === undefined ? [] : doc.devices
      if (!Array.isArray(listed)) return { refuse: 'bad_devices' }
      // devices were paired under the stored identity: another host or account voids every one
      const sameHost = typeof doc.host === 'string' && doc.host.toLowerCase() === self.host
      const sameLogins = Array.isArray(doc.logins) && doc.logins.length === 1 && typeof doc.logins[0] === 'string'
        && doc.logins[0].toLowerCase() === self.login.toLowerCase()
      // #701: guests were paired under it too, and are voided with the devices
      const guests = Array.isArray(doc.guests) ? doc.guests.length : 0
      // never without the owner's word: the panel asks first (review round 1, item 8)
      if (!(sameHost && sameLogins) && listed.length + guests > 0 && !removeDevices) {
        entries = listed.length + guests
        return { refuse: 'would_remove_devices' }
      }
      // entries the reader would drop are dropped here, the one place main does not keep what it does not understand
      const readable = readableOf(listed)
      const devices = sameHost && sameLogins ? readable : []
      dropped = listed.length - readable.length
      removed = readable.length - devices.length
      const voided = !(sameHost && sameLogins) && doc.guests !== undefined
      if (voided) removed += guests
      const next = { ...doc, schema: SCHEMA, enabled: true, host: self.host, port, viewerPort, logins: [self.login], devices, ...(voided ? { guests: [] } : {}) }
      // never a file the viewer's reader would refuse
      if (!parseSetting(next).ok) return { refuse: 'bad_file' }
      return { doc: next }
    }, { allowRaise: true, leaving: true })
    if (!result.ok) return result.reason === 'would_remove_devices' ? { ...result, step: 'file', devices: entries } : { ...result, step: 'file' }
    // a new episode: the last stop is history, and the owner wants the entry on
    stopped = null
    pendingStop = null
    clearResume()
    setWanted(true, true)
    await queueSave('real', { allowRaise: true })
    // answered once the Inbox is really answering on the port, or after 6 seconds: the file is on either way
    const up = await waitListening()
    return { ok: true, view: result.view, voidedCode: result.voidedCode, devicesRemoved: removed, droppedEntries: dropped, listening: up }
  }

  /** What an owner's operation forgets: any resume in progress, and why it waited. */
  function clearResume() {
    needsOwner = null
    waiting = null
    resumedAt = null
    flaps = 0
  }

  /** `enabled: false` and nothing else. Never waits on the state store. */
  async function writeOff() {
    const result = await write((current) => {
      if (current.state === 'missing') return {}
      if (current.state === 'refused') return { refuse: current.reason }
      return { doc: { ...current.doc, enabled: false }, fallback: knownFields(current.doc) }
    }, { off: true })
    if (result.ok) nudgeViewer()
    return result
  }

  /** The owner's switch: off, and not wanted, so nothing turns it back on by itself. Never waits on the state store. */
  async function turnOff() {
    intent += 1
    clearResume()
    setWanted(false, true)
    return writeOff()
  }

  /** Removes the device with this id (never by label: labels are not unique). An unknown id changes nothing. */
  async function removeDevice(id) {
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) return { ok: false, reason: 'bad_id' }
    let dropped = 0
    const result = await write((current) => {
      if (current.state === 'missing') return {}
      if (current.state === 'refused') return { refuse: current.reason }
      const listed = current.doc.devices
      // #701: a guest goes by its id as a device does
      if (Array.isArray(current.doc.guests) && current.doc.guests.some((entry) => isObject(entry) && entry.id === id)) {
        return { doc: { ...current.doc, guests: current.doc.guests.filter((entry) => !(isObject(entry) && entry.id === id)) } }
      }
      if (!Array.isArray(listed) || !readableOf(listed).some((entry) => entry.id === id)) return {}
      // the write also drops every entry the reader would drop
      const kept = readableOf(listed).filter((entry) => entry.id !== id)
      dropped = listed.length - 1 - kept.length
      return { doc: { ...current.doc, devices: kept } }
    })
    return result.ok ? { ...result, droppedEntries: dropped } : result
  }

  /**
   * Drops the device entries the reader drops (#617, PR 2d: the panel's Clear), since they still
   * count toward its limit of 16, and nothing else. Only on a file the reader reads: on one it
   * refuses, dropping entries could make the rest readable, and so switch the entry on.
   */
  async function clearUnreadable() {
    let removed = 0
    const result = await write((current) => {
      if (current.state === 'missing') return {}
      if (current.state === 'refused') return { refuse: current.reason }
      if (!current.setting) return { refuse: current.problem }
      const listed = current.doc.devices
      if (!Array.isArray(listed)) return {}
      const kept = readableOf(listed)
      if (kept.length === listed.length) return {}
      removed = listed.length - kept.length
      return { doc: { ...current.doc, devices: kept } }
    })
    return result.ok ? { ...result, removed } : result
  }

  /**
   * The one repair: a file with group or other bits is rewritten 0600, turned off, and stripped of
   * its devices and guests (#701), since another user may have edited it and added one. The result
   * says how many.
   */
  async function repairPermissions() {
    intent += 1
    // whatever the repair finds, the entry stays off until the owner switches it on
    clearResume()
    setWanted(false, true)
    let removed = 0
    const result = await write(async (current) => {
      if (current.state !== 'refused' || current.reason !== 'open_to_others') return { refuse: 'not_needed' }
      const again = await read(true)
      if (again.state !== 'document') return { refuse: again.state === 'missing' ? 'missing' : again.reason }
      // #701: and of its guests, which get in as devices do
      removed = (Array.isArray(again.doc.devices) ? again.doc.devices.length : 0) + (Array.isArray(again.doc.guests) ? again.doc.guests.length : 0)
      return { doc: { ...again.doc, enabled: false, devices: [], ...(again.doc.guests === undefined ? {} : { guests: [] }) } }
    }, { off: true })
    if (result.ok) nudgeViewer()
    return result.ok ? { ...result, devicesRemoved: removed } : result
  }

  /**
   * #701: what the guest with this id sees, and nothing else of the file: its `projects`, a list (an
   * empty one sees nothing), never everything. An owner's write, so the watch accepts it.
   */
  async function setGuestProjects(id, projects) {
    const grant = Array.isArray(projects) ? grantOf('x', projects) : null
    if (typeof id !== 'string' || !DEVICE_ID.test(id) || grant === null) return { ok: false, reason: 'bad_projects' }
    return write((current) => {
      if (current.state !== 'document' || !current.setting) return { refuse: 'not_found' }
      if (!current.setting.guests.some((entry) => entry.id === id)) return { refuse: 'not_found' }
      // the switch follows the list: a project taken away is off, and off when given back
      const prune = (entry) => (Array.isArray(entry.agents) ? { agents: entry.agents.filter((name) => grant.projects.includes(name)) } : {})
      return { doc: { ...current.doc, guests: current.doc.guests.map((entry) => (isObject(entry) && entry.id === id ? { ...entry, projects: grant.projects, ...prune(entry) } : entry)) } }
    })
  }

  /** The ids of the readable guests with this guest's login: they share one name and one switch. */
  const sameLogin = (current, id) => {
    const found = current.setting.guests.find((entry) => entry.id === id)
    return found ? { found, ids: new Set(current.setting.guests.filter((entry) => entry.login === found.login).map((entry) => entry.id)) } : null
  }

  /** The doc's guests, with `change(entry, parsed)` applied to each entry of `ids`. */
  const withGuests = (current, ids, change) => current.doc.guests.map((entry) => {
    const parsed = isObject(entry) && ids.has(entry.id) ? current.setting.guests.find((guest) => guest.id === entry.id) : null
    return parsed ? change(entry, parsed) : entry
  })

  /**
   * Shared project: the display name the owner gives a guest, written to every entry with that
   * guest's login. An empty or blank name clears it, and clearing it switches that guest's agents off.
   */
  async function setGuestName(id, name) {
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) return { ok: false, reason: 'bad_id' }
    const blank = typeof name === 'string' && name.trim() === ''
    const clean = blank ? null : displayName(name)
    if (!blank && clean === null) return { ok: false, reason: 'bad_name' }
    return write((current) => {
      if (current.state !== 'document' || !current.setting) return { refuse: 'not_found' }
      const group = sameLogin(current, id)
      if (!group) return { refuse: 'not_found' }
      return {
        doc: {
          ...current.doc,
          guests: withGuests(current, group.ids, (entry) => {
            const rest = { ...entry }
            delete rest.name
            if (clean === null) {
              delete rest.agents
              return rest
            }
            return { ...rest, name: clean }
          }),
        },
      }
    })
  }

  /** Shared project: the owner's own display name. An empty or blank name clears it. */
  async function setOwnerName(name) {
    const blank = typeof name === 'string' && name.trim() === ''
    const clean = blank ? null : displayName(name)
    if (!blank && clean === null) return { ok: false, reason: 'bad_name' }
    return write((current) => {
      if (current.state !== 'document') return { refuse: 'not_found' }
      const doc = { ...current.doc }
      delete doc.ownerName
      return { doc: clean === null ? doc : { ...doc, ownerName: clean } }
    })
  }

  /**
   * Shared project, the check before turning the switch on: how many open sessions in `project` report
   * a server_version below SHARED_MIN_SERVER_VERSION, none or unreadable included. Every session that has
   * not ended is read from the loopback viewer (GET /api/remote-entry/sessions), however long it has been
   * idle, since one left open in a terminal can still write. One on this Mac with a recorded server pid
   * counts while that pid runs; any other counts when it moved in the last 24 hours (a time that cannot
   * be read counts). Null when the check cannot be made: no answer, no 200, no JSON list of rows that
   * each name a project. Never under the file's lock.
   */
  async function oldSessionsIn(project) {
    const base = `http://127.0.0.1:${viewerPort}`
    let response
    try {
      response = await fetchImpl(`${base}/api/remote-entry/sessions?project=${encodeURIComponent(project)}`, {
        headers: { Origin: base, ...(typeof ownerToken === 'string' && ownerToken !== '' ? { 'X-Agent-Inbox-Owner': ownerToken } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
    } catch {
      return null
    }
    if (response.status !== 200) {
      await discard(response)
      return null
    }
    let rows
    try {
      rows = await response.json()
    } catch {
      return null
    }
    if (!Array.isArray(rows) || !rows.every((row) => isObject(row) && typeof row.project === 'string')) return null
    const here = thisMachine(env)
    const at = now()
    const stillThere = (row) => {
      const pid = row.server_pid
      if (row.machine === here && Number.isSafeInteger(pid) && pid > 0) return pidAlive(pid)
      const moved = typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : Number.NaN
      return !Number.isFinite(moved) || at - moved < OPEN_SESSION_WINDOW_MS
    }
    return rows.filter((row) => row.project === project && versionBelow(row.server_version, SHARED_MIN_SERVER_VERSION) && stillThere(row)).length
  }

  /**
   * Shared project: the per-project switch for a guest's agents, written to every entry with that
   * guest's login whose projects include it. Only a project the guest has (`not_shared`), only
   * with a name (`no_name`), only while no other login's agents are on there (`other_guest`: one
   * friend per project, as the design has it), and only when no open session in the project is older
   * than SHARED_MIN_SERVER_VERSION (`old_sessions`, with `count`); a check that cannot be made refuses
   * (`unreachable`). Turning it off needs none of that but the project.
   */
  async function setGuestAgents(id, project, on) {
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) return { ok: false, reason: 'bad_id' }
    if (!guestProject(project)) return { ok: false, reason: 'bad_project' }
    if (typeof on !== 'boolean') return { ok: false, reason: 'bad_agents' }
    // the rules that need only the file, in one place: before the check, and again under the lock
    const rule = (current) => {
      if (current.state !== 'document' || !current.setting) return 'not_found'
      const group = sameLogin(current, id)
      if (!group) return 'not_found'
      if (!group.found.projects.includes(project)) return 'not_shared'
      if (on && group.found.name === null) return 'no_name'
      if (on && current.setting.guests.some((entry) => entry.login !== group.found.login && entry.agents.includes(project))) return 'other_guest'
      return null
    }
    if (on) {
      await locked.settled()
      const refused = rule(await read())
      if (refused) return { ok: false, reason: refused }
      const count = await oldSessionsIn(project)
      if (count === null) return { ok: false, reason: 'unreachable' }
      if (count > 0) return { ok: false, reason: 'old_sessions', count }
    }
    return write((current) => {
      const refused = rule(current)
      if (refused) return { refuse: refused }
      const group = sameLogin(current, id)
      return {
        doc: {
          ...current.doc,
          guests: withGuests(current, group.ids, (entry, parsed) => {
            const kept = parsed.agents.filter((name) => name !== project)
            const agents = on && parsed.projects.includes(project) ? [...kept, project].sort() : kept
            const rest = { ...entry }
            delete rest.agents
            return agents.length === 0 && entry.agents === undefined ? rest : { ...rest, agents }
          }),
        },
      }
    })
  }

  /** A pairing code; #701: with `guest` ({ login, projects }), a guest code, for that account and those projects only. */
  async function requestCode(guest) {
    const grant = guest === undefined ? null : isObject(guest) && typeof guest.login === 'string' && NEW_LOGIN.test(guest.login) ? grantOf(guest.login, guest.projects) : null
    if (guest !== undefined && (grant === null || grant.projects.length === 0)) return { ok: false, reason: 'bad_guest' }
    await locked.settled()
    const current = await read()
    if (!viewOf(current).enabled) return { ok: false, reason: 'off' }
    // the pairing route counts every entry, readable or not, so this does too
    if (grant && Array.isArray(current.doc?.guests) && current.doc.guests.length >= MAX_GUESTS) return { ok: false, reason: 'too_many_guests' }
    if (typeof ownerToken !== 'string' || ownerToken === '') return { ok: false, reason: 'no_owner_token' }
    const base = `http://127.0.0.1:${viewerPort}`
    const started = now()
    for (;;) {
      let response
      try {
        response = await fetchImpl(`${base}/api/remote-entry/code`, {
          method: 'POST',
          headers: { Origin: base, 'X-Agent-Inbox-Owner': ownerToken, ...(grant ? { 'Content-Type': 'application/json' } : {}) },
          ...(grant ? { body: JSON.stringify({ guest: grant }) } : {}),
          redirect: 'error',
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
      } catch {
        return { ok: false, reason: 'unreachable' }
      }
      if (response.status === 409) {
        // the listener is not up yet
        await discard(response)
        if (now() - started >= CODE_WAIT_MS) return { ok: false, reason: 'not_listening' }
        await sleep(CODE_RETRY_MS)
        continue
      }
      if (response.status !== 200) {
        await discard(response)
        return { ok: false, reason: response.status === 403 ? 'refused' : 'failed' }
      }
      let body
      try {
        body = await response.json()
      } catch {
        return { ok: false, reason: 'bad_answer' }
      }
      if (!isObject(body) || typeof body.code !== 'string' || !CODE_SHAPE.test(body.code)
        || typeof body.expiresAt !== 'string' || Number.isNaN(Date.parse(body.expiresAt))
        || typeof body.codeId !== 'string' || !CODE_ID.test(body.codeId)) {
        return { ok: false, reason: 'bad_answer' }
      }
      // the code's id stays here, for the expected-pairing rule; the caller gets the code to show
      codes.push({ codeId: body.codeId, at: now() })
      if (codes.length > CODES_KEPT) codes.splice(0, codes.length - CODES_KEPT)
      return { ok: true, code: body.code, expiresAt: body.expiresAt }
    }
  }

  async function entryStatus() {
    let response
    try {
      response = await fetchImpl(`http://127.0.0.1:${viewerPort}/api/remote-entry`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
    } catch {
      return { ok: false, reason: 'unreachable' }
    }
    if (response.status !== 200) {
      await discard(response)
      return { ok: false, reason: 'bad_status' }
    }
    let body
    try {
      body = await response.json()
    } catch {
      return { ok: false, reason: 'bad_shape' }
    }
    const status = checkStatus(body)
    listening = status !== null && status.on && status.listening && status.port === port
    listenError = status === null ? listenError : listenFailure(status, port)
    return status ? { ok: true, status } : { ok: false, reason: 'bad_shape' }
  }

  /** One status read, recording whether the viewer listens on this port; any failure is not listening. */
  async function readListening() {
    try {
      const status = await entryStatus()
      if (!status.ok) listening = false
    } catch {
      listening = false
    }
    return listening === true
  }

  /** Reads the status every LISTEN_EVERY_MS until the viewer listens, for at most LISTEN_WAIT_MS. Never under the lock. */
  async function waitListening() {
    const started = now()
    // bounded by the count of reads too, so a clock that stands still cannot keep it waiting
    for (let read = 0; ; read += 1) {
      if (await readListening()) return true
      // a bind failure does not go away by waiting: another program holds the port
      if (listenError !== null) return false
      if (read >= LISTEN_WAIT_MS / LISTEN_EVERY_MS || now() - started >= LISTEN_WAIT_MS) return false
      await sleep(LISTEN_EVERY_MS)
    }
  }

  /**
   * One status read after a write, not waited for: the viewer reconciles its listener when its
   * status is read (src/viewer-remote.ts), so it opens or closes now instead of at its next poll.
   */
  function nudgeViewer() {
    readListening().catch(() => {})
  }

  // Settled on 2026-11-17 (Tailscale 1.102.4, macOS; design §9 item 3): a request the hub makes to
  // its own Serve address arrives with the hub user's login, so this request with no secret is a 403
  // counted under `device`. Still, nothing else (not turnOn, not the watch) depends on it.
  async function selfTest() {
    const current = await view()
    if (!current.enabled || !current.host) return { ok: false, reason: 'off', rose: null }
    // Serve answers 502 while nothing listens behind it: that is not a Serve that skips the gate
    if (!(await waitListening())) return { ok: false, reason: listenError ?? 'not_listening', rose: null }
    const before = await entryStatus()
    if (!before.ok) return { ok: false, reason: 'no_status', rose: null }
    let status = null
    try {
      const response = await fetchImpl(`https://${current.host}/api/version`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      status = response.status
      await discard(response)
    } catch {
      status = null
    }
    const after = await entryStatus()
    if (!after.ok) return { ok: false, reason: 'no_status', rose: null }
    const rose = COUNTERS.find((key) => after.status.refused[key] > before.status.refused[key]) ?? null
    if (status === 403 && after.status.refused.device - before.status.refused.device === 1) return { ok: true }
    if (status === 502 || status === 503 || status === 504) return { ok: false, reason: 'no_backend', rose }
    return { ok: false, reason: status === null ? 'unreachable' : status !== 403 ? 'not_refused' : 'no_device_count', rose }
  }

  const READ_FAILURES = new Set(['no_cli', 'failed', 'not_json', 'unreadable'])

  /** A setting a resume may switch back on: this viewer's, this build's port, and one login (as turnOn writes). */
  const resumableFile = (setting) => setting !== null && setting.viewerPort === viewerPort && setting.port === port && setting.logins.length === 1

  /** Only the owner's switch turns the entry on again: not wanted (kept across restarts), and needsOwner says why. */
  function identityChanged() {
    if (!stateStore) return
    needsOwner = 'identity_changed'
    setWanted(false)
  }

  /**
   * The watch's stop. It never waits on the state store. A stop for this node's identity (another
   * host or login, or a tagged node) clears `wanted`: turnOn would remove every device, so only the
   * owner's switch turns it on again, across restarts too. A stop for Serve's shape (Funnel, another
   * path, a TCP forward, a foreground session) or a Tailscale that is not up does not: the resume
   * switches the entry on only when the shape is again exactly the one the owner switched on under,
   * and the owner is usually not at this Mac, so an ad-hoc `tailscale serve` run in a terminal must
   * not cost them the Inbox until they are back at the keyboard.
   */
  async function stopEntry(reason, setting) {
    if (IDENTITY_STOPS.has(reason)) identityChanged()
    const result = await writeOff()
    const t = now()
    const willResume = stateStore !== null && startedAt !== null && wanted && !flag && needsOwner === null && resumableFile(setting)
    stopped = { reason, at: t, off: result.ok, willResume }
    // a turn-off that did not land is tried again at every tick (checkServe), never left for the
    // next check, and without calling this again: so each stop is announced once. An entry switched
    // back on (by turnOn or by hand) that fails again is a new stop, announced again.
    pendingStop = result.ok ? null : reason
    // Tried again 5 seconds later, then every 5 seconds for 2 minutes. A stop within 10 minutes of a
    // resume backs off instead: 1 minute, then 2, 4, 8, 16 and at most 30 minutes, and then every
    // minute; the wait is back to normal once the entry stayed on for 10 minutes. No lockout.
    flaps = resumedAt !== null && t - resumedAt <= FLAP_WINDOW_MS ? flaps + 1 : 0
    resumeAt = t + (flaps > 0 ? Math.min(RESUME_SLOW_MS * 2 ** (flaps - 1), BACKOFF_MAX_MS) : RESUME_FAST_MS)
    fastUntil = flaps > 0 ? t : t + RESUME_FAST_FOR_MS
    // never a Tailscale wait for a stop that will not resume
    if (stateStore) waiting = willResume ? waitingFor(reason) : flag ? 'flagged' : 'needs_owner'
    call(options.onStopped, reason, { off: result.ok, willResume })
  }

  /** The resume, when it is due (see the cadence in stopEntry); true when the entry is on again. */
  async function maybeResume(t) {
    if (!stateStore || startedAt === null || !wanted || !loadDone) return false
    if (resumeAt !== null && t < resumeAt) return false
    resumeAt = t + (t < fastUntil ? RESUME_FAST_MS : RESUME_SLOW_MS)
    waiting = await tryResume()
    return waiting === null
  }

  /**
   * Switches the entry back on, only when all of this holds now: no flag and no identity change
   * seen; the file passes the reader, is for this viewer and port, holds one login and is off; its
   * watched fields are exactly those main last wrote and kept (`enabled`, `host`, `port`,
   * `viewerPort`, `logins`, and each device's id, hash and whether the reader keeps it; not a label
   * that stays readable, `pairedAt` or an unknown field), so a file switched off or edited by
   * anything else is never resumed; this node reads the stored host and the one stored login
   * (ignoring case); and Serve is ok for them. It writes `enabled: true` and nothing else, under the
   * lock, after reading the file again and finding it equal to the one checked, while the watch is
   * still started and no owner operation ran. Never turnOn's path: no device is ever removed.
   */
  async function tryResume() {
    if (flag) return 'flagged'
    if (needsOwner !== null) return 'needs_owner'
    const epoch = intent
    const run = runs
    const before = writes
    const checked = await read()
    // the state main last wrote and kept (with no flag, main's in-memory baseline is the same digest)
    if (digestOf(watchedState(checked)) !== keptDigest) return 'changed_outside'
    const setting = checked.state === 'document' ? checked.setting : null
    if (!resumableFile(setting) || setting.enabled) return 'needs_owner'
    const self = await tailnetSelf()
    const at = now()
    if (!self.ok) {
      lastSelf = { ok: false, reason: self.reason, at }
      if (self.reason === 'tagged') identityChanged()
      return waitingFor(self.reason)
    }
    const sameLogin = setting.logins[0] === self.login.toLowerCase()
    lastSelf = { ok: true, host: self.host, loginAllowed: setting.logins.includes(self.login.toLowerCase()), at }
    if (self.host !== setting.host || !sameLogin) {
      identityChanged()
      return 'needs_owner'
    }
    const answer = await serveState(setting.host, setting.port)
    hintRead = true
    lastServe = { answer, at: now() }
    if (!answer.ok) return `serve_not_ok:${answer.reason}`
    const text = serialise(checked.doc)
    const result = await write((current) => {
      if (intent !== epoch || runs !== run || writes !== before || !wanted || flag || needsOwner !== null) return { refuse: 'changed_outside' }
      // the file as read under the lock, value for value and key for key the one checked, at any depth
      if (current.state !== 'document' || text === null || serialise(current.doc) !== text) return { refuse: 'changed_outside' }
      return { doc: { ...current.doc, enabled: true } }
    })
    if (!result.ok) return result.reason === 'changed_outside' ? 'changed_outside' : 'write_failed'
    // the owner switched off while it was written: their switch wins, and no resume is announced
    if (intent !== epoch) return 'changed_outside'
    resumedAt = now()
    nudgeViewer()
    // a new episode, watched at once: the next tick checks Serve and the identity again
    stopped = null
    pendingStop = null
    lastCheckAt = null
    retryAt = null
    call(options.onResumed)
    return null
  }

  /** Serve's shape and this node's identity while the entry is on; one reading for the removal hint while it is off. */
  async function checkServe(force) {
    const current = await read()
    const setting = current.state === 'document' ? current.setting : null
    const active = setting !== null && setting.enabled && setting.viewerPort === viewerPort
    if (pendingStop !== null) {
      if (active) {
        const result = await writeOff()
        if (!result.ok) return
      }
      pendingStop = null
      stopped = { ...stopped, off: true }
      return
    }
    const t = now()
    if (!active) {
      retryAt = null
      if (await maybeResume(t)) return
      if (setting && (force || !hintRead || hintDue(t))) {
        hintRead = true
        lastServe = { answer: await serveState(setting.host, setting.port), at: now() }
      }
      if (force) {
        const self = await tailnetSelf()
        lastSelf = self.ok
          ? { ok: true, host: self.host, loginAllowed: setting !== null && setting.logins.includes(self.login.toLowerCase()), at: now() }
          : { ok: false, reason: self.reason, at: now() }
      }
      return
    }
    const retrying = retryAt !== null && t >= retryAt
    if (!(force || retrying || lastCheckAt === null || t - lastCheckAt >= CHECK_EVERY_MS)) return
    lastCheckAt = t
    let reason = null
    try {
      const self = await tailnetSelf()
      if (!self.ok) {
        lastSelf = { ok: false, reason: self.reason, at: now() }
        reason = self.reason
      } else {
        // the stored logins are lowercased by the reader, so case is ignored
        const loginAllowed = setting.logins.includes(self.login.toLowerCase())
        lastSelf = { ok: true, host: self.host, loginAllowed, at: now() }
        if (self.host !== setting.host || !loginAllowed) reason = 'identity_changed'
      }
      if (reason === null) {
        const answer = await serveState(setting.host, setting.port)
        hintRead = true
        lastServe = { answer, at: now() }
        if (!answer.ok) reason = answer.reason
      }
    } catch {
      // anything that throws here is a read that failed: one more try, then off
      reason = 'unreadable'
    }
    if (reason === null) {
      retryAt = null
      return
    }
    // a read that failed gets one more try, 5 seconds later, before it counts
    if (READ_FAILURES.has(reason) && !retrying) {
      retryAt = t + RETRY_AFTER_MS
      return
    }
    retryAt = null
    await stopEntry(reason, setting)
  }

  /** The removal hint is shown (Serve still names this address or port) and was read a minute ago or more. */
  function hintDue(t, every = HINT_EVERY_MS) {
    return lastServe !== null && (lastServe.answer.ok || lastServe.answer.present === true) && t - lastServe.at >= every
  }

  /** While sharing is off and the hint is shown: Serve read now, at most every 5 seconds (the window regained focus, Settings opened). */
  async function recheckHint() {
    const current = await view()
    if (current.enabled || !current.host || !hintDue(now(), HINT_RECHECK_MS)) return
    lastServe = { answer: await serveState(current.host, current.port), at: now() }
  }

  /** Wraps an operation so it never rejects: a throw answers `fallback`. */
  const safe = (operation, fallback) => async (...args) => {
    try {
      return await operation(...args)
    } catch {
      return typeof fallback === 'function' ? fallback() : fallback
    }
  }

  async function acknowledge(digest) {
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return { ok: false, reason: 'bad_digest' }
    await loadState()
    const before = writes
    const current = await read()
    const state = watchedState(current)
    const now_ = digestOf(state)
    if (writes !== before) return { ok: false, reason: 'changed' }
    if (now_ !== digest) {
      // the owner saw another state: the flag stays, and a state not yet announced is announced
      if (recorded !== null && now_ !== recorded.digest) flagOutside(now_)
      return { ok: false, reason: 'changed' }
    }
    recorded = { state, digest: now_ }
    base = { state, labels: labelsOf(current.state === 'document' ? current.doc : null) }
    flag = false
    flagDigest = null
    notified.clear()
    keep(now_)
    // The owner accepted a file that is not on here (switched off or edited by something else):
    // it stays off until they switch it on, so a resume never follows a review.
    if (!(current.state === 'document' && current.setting?.enabled && current.setting.viewerPort === viewerPort)) {
      waiting = null
      setWanted(false)
    }
    await queueSave()
    return { ok: true }
  }

  /**
   * One read for the panel's review: the view, and the digest of that same file, which is what its
   * Review button passes to acknowledge(); so what the owner accepts is what they were shown.
   */
  async function review() {
    await locked.settled()
    const current = await read()
    return { view: viewOf(current), digest: digestOf(watchedState(current)), flag, changes: flag ? changesOf(base, current) : null }
  }

  /** state()'s fields for the state kept across restarts. */
  const keptFields = (enabled) => ({
    wanted,
    stateSaved,
    // why the entry is not back yet, and when the next try is due, while the watch waits to resume it
    resume: stateStore && startedAt !== null && wanted && !enabled && waiting !== null ? { waiting, nextAt: resumeAt } : null,
    needsOwner,
  })

  async function state() {
    await loadState()
    const current = await view()
    const present = lastServe !== null && (lastServe.answer.ok || lastServe.answer.present === true)
    return {
      view: current,
      serve: lastServe && { answer: { ...lastServe.answer }, at: lastServe.at },
      self: lastSelf && { ...lastSelf },
      flag,
      // the digest of the flagged state, for acknowledge(): only that state is accepted
      flagDigest: flag ? flagDigest : null,
      stopped: stopped && { ...stopped },
      removalHint: !current.enabled && present ? REMOVAL_HINT : null,
      listening,
      listenError,
      ...keptFields(current.enabled),
    }
  }

  function tick() {
    if (ticking) return ticking
    ticking = (async () => {
      try {
        await checkFile()
      } catch {
        // the next tick tries again
      }
      try {
        await checkServe(false)
      } catch {
        // the next tick tries again
      }
      // the state store last, after the stop: never longer than STATE_TIMEOUT_MS a write
      if (stateDirty) queueSave()
      await saving
    })().finally(() => {
      ticking = null
    })
    return ticking
  }

  const failed = { ok: false, reason: 'failed' }
  // No public operation rejects: each answers `{ ok: false, reason }` (or an unavailable view) instead.
  return Object.freeze({
    file,
    port,
    viewerPort,
    tailnetSelf: safe(tailnetSelf, { ok: false, reason: 'failed' }),
    serveState: safe(serveState, { ok: false, reason: 'unreadable', present: false }),
    view: safe(view, () => ({ ...FALLBACK_VIEW })),
    turnOn: safe(turnOn, { ok: false, reason: 'failed', step: 'file' }),
    turnOff: safe(turnOff, failed),
    removeDevice: safe(removeDevice, failed),
    setGuestProjects: safe(setGuestProjects, failed),
    setGuestName: safe(setGuestName, failed),
    setOwnerName: safe(setOwnerName, failed),
    setGuestAgents: safe(setGuestAgents, failed),
    clearUnreadable: safe(clearUnreadable, failed),
    repairPermissions: safe(repairPermissions, failed),
    requestCode: safe(requestCode, failed),
    entryStatus: safe(entryStatus, { ok: false, reason: 'unreachable' }),
    selfTest: safe(selfTest, { ok: false, reason: 'failed', rose: null }),
    start() {
      if (timer !== null) return
      runs += 1
      loadState()
      try {
        // resuming is tried at once, then every 5 seconds for 2 minutes, then every minute
        startedAt = now()
        fastUntil = startedAt + RESUME_FAST_FOR_MS
        resumeAt = startedAt
      } catch {
        startedAt = null
      }
      try {
        timer = setIntervalFn(() => { tick() }, FILE_EVERY_MS)
        timer?.unref?.()
      } catch {
        timer = null
      }
      tick()
    },
    stop() {
      try {
        if (timer !== null) clearIntervalFn(timer)
      } catch {
        // nothing more to stop
      }
      timer = null
      startedAt = null
      // a resume checked before this never writes after it
      runs += 1
    },
    tick: safe(tick, undefined),
    recheckHint: safe(recheckHint, undefined),
    refresh: safe(async () => {
      await tick()
      await checkFile().catch(() => {})
      await checkServe(true).catch(() => {})
    }, undefined),
    state: safe(state, () => ({
      view: { ...FALLBACK_VIEW }, serve: null, self: null, flag, flagDigest: flag ? flagDigest : null, stopped: stopped && { ...stopped }, removalHint: null, listening, listenError,
      ...keptFields(false),
    })),
    acknowledge: safe(acknowledge, failed),
    review: safe(review, () => ({ view: { ...FALLBACK_VIEW }, digest: null, flag, changes: null })),
    /** Resolves once the state store has every write queued so far (each waited for at most STATE_TIMEOUT_MS). */
    settled: safe(() => saving, undefined),
  })
}

module.exports = {
  REMOVAL_HINT,
  SHARED_MIN_SERVER_VERSION,
  TAILSCALE_ARGS,
  TAILSCALE_PATHS,
  createRemoteEntry,
  entryPort,
  parseServeStatus,
  parseTailnetSelf,
  remoteFile,
  tailscaleCli,
}
