'use strict'
// The pure rules of connect mode (#617, PR 3a), split from electron/remote-connect.cjs for size
// only; that file is the controller and requires this one (hub-view.cjs reads `hubHref` through
// remote-connect.cjs's re-export; #617 PR 4b's desk-open.cjs reads the place and Open desk command
// rules and the capped body reader from here). Nothing here does
// any I/O: the hub's address, the pairing code and label rules mirrored from the hub, the tailnet
// rules mirrored from the mesh command line, reading the peer list, recognising a certificate error, and the
// stored file's field rules. test/remote-connect.test.ts compares each mirrored rule with the
// TypeScript one it copies.
const { isObject, validHost } = require('./remote-tailscale.cjs')

const MAX_HUBS = 16
const BOUNDARY_HEADER = 'x-agent-inbox-remote-boundary'
const BOUNDARY = 'tailnet-v1'
const LABEL_MAX = 40
const DEVICE_ID = /^[0-9a-f]{16}$/
const SECRET = /^[A-Za-z0-9_-]{43}$/
// the encrypted secret as stored: standard base64
const BLOB = /^[A-Za-z0-9+/]+={0,2}$/
const BLOB_MAX = 4096
const HUB_ID = /^[0-9a-f]{8}$/
// a Tailscale stable node id: printable ASCII, compared exactly
const NODE_ID = /^[\x21-\x7e]{1,128}$/
// §3.1's place-name rule, the one /api/version's `machine` follows
const PLACE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
// A device label by the hub's one rule (isDeviceLabel in src/remote-pair.ts): 1 to 40 characters,
// none a control (Cc), format (Cf) or lone surrogate (Cs) character. Mirrored; a test compares them.
const LABEL_FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}]/u
const LABEL_FORBIDDEN_ALL = /[\p{Cc}\p{Cf}\p{Cs}]/gu
// The hub's code rule (normaliseCode in src/remote-pair.ts), mirrored; a test compares them.
const CODE_TYPED = /^[0-9A-Za-z -]{1,64}$/
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{10}$/
// The mesh command line's suffix rule (its suffixFrom), mirrored; a test compares them.
const SUFFIX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/
const USER_ID = /^[1-9]\d{0,30}$/
// Tailscale's placeholder user for tagged devices: never a person
const PLACEHOLDER_LOGIN = 'tagged-devices'
// #617 PR 4b: the Open desk command template, stored per hub (validDeskCommand)
const DESK_COMMAND_MAX = 512
// Printable ASCII only (space to tilde), so the template is one line with no control, bidi, zero-width
// or look-alike character, and the confirmation dialog shows exactly what will run.
const DESK_COMMAND_TEXT = /^[\x20-\x7e]{1,512}$/
const DESK_PLACEHOLDER = /\{(?:desk|attach)\}/g


// ── the rules ──────────────────────────────────────────────────────────────

/**
 * The hub's address as typed: `https://<host>` with no user, port, path other than `/`, query or
 * fragment, or a bare host, to which `https://` is added. The host is lowercased and must follow
 * the reader's host rule (letters, digits and dashes, two labels at least, the last holding a
 * letter, so no IP address). Gives `{ ok, origin, host }` with the origin canonical and no trailing
 * slash, or `{ ok: false, reason: 'bad_address' }`.
 */
function parseHubOrigin(text) {
  const no = { ok: false, reason: 'bad_address' }
  if (typeof text !== 'string' || text.length > 300) return no
  const typed = text.trim()
  // the URL parser would quietly drop tabs and newlines and turn a backslash into a slash
  if (typed === '' || /[\s\\\u0000-\u001f\u007f-\u009f]/.test(typed)) return no
  const full = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(typed) ? typed : `https://${typed}`
  if (writtenUserInfo(full)) return no
  // checked as written: an empty user, `:443`, an empty query or fragment all vanish once parsed
  const match = /^https:\/\/([^/?#@:[\]%]+)\/?$/i.exec(full)
  if (!match) return no
  const host = match[1].toLowerCase()
  if (!validHost(host)) return no
  let url
  try {
    url = new URL(full)
  } catch {
    return no
  }
  if (url.protocol !== 'https:' || url.hostname !== host || url.port !== '' || url.username !== '' || url.password !== ''
    || url.pathname !== '/' || url.search !== '' || url.hash !== '') return no
  return { ok: true, origin: `https://${host}`, host }
}

/**
 * Whether `text`, read as the URL parser reads it, writes user info: an `@` anywhere before the
 * first `/`, `?` or `#` after the scheme and its leading slashes and backslashes. Tabs and newlines
 * are removed first and edge spaces and controls trimmed, as the parser does, so `https:@host`,
 * `https:\@host`, `https:/\@host` and `https:/<tab>/@host` all count, even where the user is empty.
 */
function writtenUserInfo(text) {
  if (typeof text !== 'string') return false
  const plain = text.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '')
  const match = /^[A-Za-z][A-Za-z0-9+.-]*:[/\\]*([^/?#]*)/.exec(plain)
  return match !== null && match[1].includes('@')
}

/**
 * The one decision of "is this URL on the hub's origin": `url` a string or a `URL` (its href read
 * once), written with no user info, parsing as `https:` with no user or password, and its parsed
 * origin exactly `origin`. Gives the parsed href the decision was made on, else null. Shared by
 * the device header (remote-connect.cjs) and the hub view's navigation and permission rules
 * (hub-view.cjs), so there is no second parser.
 */
function hubHref(url, origin) {
  const text = typeof url === 'string' ? url : url instanceof URL ? url.href : null
  // user info, even empty and however it is written, which the parser drops without a trace
  if (typeof text !== 'string' || typeof origin !== 'string' || writtenUserInfo(text)) return null
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.origin !== origin) return null
  return parsed.href
}

/** A typed pairing code, the hub's way: case, spaces and dashes ignored, I and L read as 1, O as 0; null unless 10 letters of the alphabet. */
function normaliseCode(text) {
  if (typeof text !== 'string' || !CODE_TYPED.test(text)) return null
  const plain = text.replace(/[ -]/g, '').toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0')
  return CODE_PATTERN.test(plain) ? plain : null
}

/** A device label by the hub's rule. */
function isDeviceLabel(value) {
  if (typeof value !== 'string') return false
  const length = Array.from(value).length
  return length >= 1 && length <= LABEL_MAX && !LABEL_FORBIDDEN.test(value)
}

const cut = (text, max) => Array.from(text).slice(0, max).join('')

/** This Mac's name on the hub: its host name up to the first dot, without refused characters, at most 40 characters, else `Mac`. */
function deviceLabelFor(name) {
  if (typeof name !== 'string') return 'Mac'
  const label = cut(name.split('.')[0].replace(LABEL_FORBIDDEN_ALL, ''), LABEL_MAX)
  return isDeviceLabel(label) ? label : 'Mac'
}

/** The hub's name on this Mac: the machine it reports, else the first label of its address, at most 40 characters. */
// #617 PR 3c: names the strip and the View menu would show beside This Mac as if they were it
const SELF_NAMES = new Set(['thismac', 'local'])
const selfName = (name) => SELF_NAMES.has(name.toLowerCase().replace(/[\s_.-]/g, ''))

function hubLabelFor(machine, host) {
  // the machine is the hub's own choice: one that reads as This Mac or local gives way to the typed address
  if (typeof machine === 'string' && PLACE.test(machine) && !selfName(machine)) return cut(machine, LABEL_MAX)
  return cut(String(host).split('.')[0], LABEL_MAX)
}

const suffixOf = (status) => {
  const suffix = status?.MagicDNSSuffix
  if (status?.BackendState !== 'Running' || typeof suffix !== 'string') return undefined
  return SUFFIX.test(suffix) ? suffix : undefined
}

/** The MagicDNS suffix in `tailscale status --json`, only while the backend runs (the mesh command line's suffixFrom). */
function suffixFrom(json) {
  let status
  try {
    status = JSON.parse(json)
  } catch {
    // not JSON
  }
  return suffixOf(isObject(status) ? status : undefined)
}

/**
 * This tailnet's MagicDNS suffix for reading peers, or undefined when none is known: never a guess.
 * Tailscale's ipn/ipnstate/ipnstate.go keeps it in `CurrentTailnet.MagicDNSSuffix` and marks the
 * top-level `MagicDNSSuffix` deprecated for it. Either may be missing or empty; both, when given,
 * must agree, and each must pass SUFFIX.
 */
function tailnetSuffix(status) {
  if (status?.BackendState !== 'Running') return undefined
  const current = isObject(status.CurrentTailnet) ? status.CurrentTailnet.MagicDNSSuffix : undefined
  const given = [current, status.MagicDNSSuffix].filter((value) => value !== undefined && value !== null && value !== '')
  if (given.length === 0 || !given.every((value) => typeof value === 'string' && SUFFIX.test(value) && value === given[0])) return undefined
  return given[0]
}

/** A host is in the tailnet when it is one label in front of the suffix (inTailnet in src/mesh-config.ts). */
function inTailnet(host, suffix) {
  return suffix !== undefined && host.slice(host.indexOf('.') + 1) === suffix
}

/**
 * A `UserID` as its digits. The JSON text is read where the runtime offers it, so an id past 2^53
 * keeps every digit; a number with no text that is not a safe integer, and anything that is not a
 * positive integer, is dropped, so it never equals anything.
 */
function userIdText(raw, context) {
  if (typeof raw === 'number') {
    const source = context?.source
    if (typeof source === 'string') return USER_ID.test(source) ? source : undefined
    return Number.isSafeInteger(raw) && raw > 0 ? String(raw) : undefined
  }
  return typeof raw === 'string' && USER_ID.test(raw) ? raw : undefined
}

const untagged = (tags) => tags === undefined || tags === null || (Array.isArray(tags) && tags.length === 0)
// a node's DNS name as compared with a host: lowercased, the trailing dot dropped; null when not text
const dnsName = (node) => (typeof node.DNSName === 'string' ? node.DNSName.toLowerCase().replace(/\.$/, '') : null)

// #669: the internal word for "no peer carries the hub's name", which parsePeers answers as
// `not_found` (as it does for a node with no usable ID). The connection check alone reads it apart:
// on a slow link Tailscale may list the hub late, so it is soft for a while (remote-connect.cjs).
const NO_PEER = 'no_peer'

/**
 * From `tailscale status --json`: `{ ok: true, node }` only when the backend runs, this node is
 * untagged and has a person's user, `host` is one label in front of the tailnet's suffix, and
 * exactly one peer has that DNS name, with this node's user, no tags and a string ID (the node).
 * `host` may also be this node's own DNS name (the app on the hub itself): then no peer may share
 * it (`duplicate_name`), and the node is `Self.ID`. Otherwise `{ ok: false, reason }`. Nothing of
 * the document outlives the call.
 */
function parsePeers(text, host) {
  return outwardPeers(readPeers(text, host))
}

/** A peer answer as every caller but the connection check reads it: NO_PEER is `not_found`. */
function outwardPeers(found) {
  return !found.ok && found.reason === NO_PEER ? { ok: false, reason: 'not_found' } : found
}

/**
 * #701: a hub shared INTO this tailnet from another account, for a guest pairing only (`login`: the
 * hub's login a stored guest pairing was bound to; undefined while pairing). From Tailscale's source
 * (tailscale/tailscale, main, read 2026-12-06): ipn/ipnlocal/local.go sets a peer's `DNSName` from
 * the node's Name, its FQDN (tailcfg/tailcfg.go), which for a shared-in node is its name in the
 * sharer's tailnet (ComputedName: "FQDN ... for shared-in nodes"), so outside this tailnet's suffix;
 * its `UserID` is the node's user, described in the `User` map (ipn/ipnstate/ipnstate.go); a
 * `ShareeNode` is a node shared OUT to us, never a hub. Not yet seen on two real Macs. The checks:
 * this node as readPeers checks it, a `.ts.net` host outside this tailnet, exactly one peer of that
 * name, untagged, not a ShareeNode, with a person's user that is not this node's (and is `login`
 * when given), and a stable ID: `{ ok, node, login }`.
 */
function readSharedPeer(text, host, login) {
  const read = readPeers(text, host)
  if (read.ok || read.reason !== 'not_in_tailnet') return login === undefined ? read : { ok: false, reason: read.ok ? 'not_in_tailnet' : read.reason }
  const status = JSON.parse(text, (key, raw, context) => (key === 'UserID' ? userIdText(raw, context) : raw))
  const no = (reason) => ({ ok: false, reason })
  // only a known suffix proves the hub is outside this tailnet; without one, a coworker's node here would pass
  const suffix = tailnetSuffix(status)
  if (suffix === undefined || typeof host !== 'string' || inTailnet(host, suffix) || !SUFFIX.test(host.slice(host.indexOf('.') + 1))) return no('not_in_tailnet')
  const named = (isObject(status.Peer) ? Object.values(status.Peer) : []).filter((peer) => isObject(peer) && dnsName(peer) === host)
  if (named.length === 0) return no(NO_PEER)
  if (named.length > 1) return no('duplicate_name')
  const peer = named[0]
  if (!untagged(peer.Tags)) return no('tagged_device')
  const user = isObject(status.User) && peer.UserID !== undefined && Object.hasOwn(status.User, peer.UserID) ? status.User[peer.UserID] : null
  const owner = isObject(user) && typeof user.LoginName === 'string' ? user.LoginName.toLowerCase() : PLACEHOLDER_LOGIN
  if (peer.ShareeNode === true || peer.UserID === status.Self.UserID || owner === PLACEHOLDER_LOGIN) return no('not_in_tailnet')
  if (login !== undefined && owner !== login) return no('not_your_device')
  if (typeof peer.ID !== 'string' || !NODE_ID.test(peer.ID)) return no('not_found')
  return { ok: true, node: peer.ID, login: owner }
}

/** parsePeers, with NO_PEER kept apart from the other `not_found` cases. */
function readPeers(text, host) {
  const no = (reason) => ({ ok: false, reason })
  let status
  try {
    status = JSON.parse(text, (key, raw, context) => (key === 'UserID' ? userIdText(raw, context) : raw))
  } catch {
    return no('failed')
  }
  if (!isObject(status)) return no('failed')
  if (status.BackendState !== 'Running') return no('not_running')
  const self = status.Self
  if (!isObject(self) || !untagged(self.Tags) || self.UserID === undefined) return no('tagged_self')
  const user = isObject(status.User) && Object.hasOwn(status.User, self.UserID) ? status.User[self.UserID] : null
  if (!isObject(user) || typeof user.LoginName !== 'string' || user.LoginName.toLowerCase() === PLACEHOLDER_LOGIN) return no('tagged_self')
  if (typeof host !== 'string' || !inTailnet(host, tailnetSuffix(status))) return no('not_in_tailnet')
  const peers = isObject(status.Peer) ? Object.values(status.Peer) : []
  const named = peers.filter((peer) => isObject(peer) && dnsName(peer) === host)
  // PR 3b: this node's own name is the hub when the app runs on the hub itself. A node is never in
  // its own peer list, so it is read from Self, already checked untagged with a person's user.
  if (dnsName(self) === host) {
    if (named.length > 0) return no('duplicate_name')
    if (typeof self.ID !== 'string' || !NODE_ID.test(self.ID)) return no('not_found')
    return { ok: true, node: self.ID }
  }
  if (named.length === 0) return no(NO_PEER)
  if (named.length > 1) return no('duplicate_name')
  const peer = named[0]
  if (!untagged(peer.Tags)) return no('tagged_device')
  if (peer.UserID === undefined || peer.UserID !== self.UserID) return no('not_your_device')
  if (typeof peer.ID !== 'string' || !NODE_ID.test(peer.ID)) return no('not_found')
  return { ok: true, node: peer.ID }
}

// ── HTTP ───────────────────────────────────────────────────────────────────

// How Node's fetch reports a certificate it does not accept: a TypeError `fetch failed` whose
// `cause` carries OpenSSL's verify code (seen on Node 24: DEPTH_ZERO_SELF_SIGNED_CERT for a
// self-signed certificate, ERR_TLS_CERT_ALTNAME_INVALID for one issued to another name).
const CERT_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_CRL', 'UNABLE_TO_DECRYPT_CERT_SIGNATURE', 'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY', 'CERT_SIGNATURE_FAILURE', 'CRL_SIGNATURE_FAILURE', 'CERT_NOT_YET_VALID', 'CERT_HAS_EXPIRED',
  'CRL_NOT_YET_VALID', 'CRL_HAS_EXPIRED', 'ERROR_IN_CERT_NOT_BEFORE_FIELD', 'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'ERROR_IN_CRL_LAST_UPDATE_FIELD', 'ERROR_IN_CRL_NEXT_UPDATE_FIELD', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_CHAIN_TOO_LONG', 'CERT_REVOKED', 'INVALID_CA',
  'PATH_LENGTH_EXCEEDED', 'INVALID_PURPOSE', 'CERT_UNTRUSTED', 'CERT_REJECTED', 'HOSTNAME_MISMATCH', 'ERR_TLS_CERT_ALTNAME_INVALID',
])

/** Whether a fetch failure is a certificate the TLS check refused: a known code on the error or along its `cause` chain. */
function certificateFailure(error) {
  let current = error
  for (let depth = 0; depth < 8 && current !== null && typeof current === 'object'; depth += 1) {
    if (typeof current.code === 'string' && CERT_CODES.has(current.code)) return true
    current = current.cause
  }
  return false
}

const marked = (response) => response.headers.get(BOUNDARY_HEADER) === BOUNDARY
// #787: a 304 answers a conditional read (If-None-Match) and carries no Location, so it is not a redirect
const isRedirect = (response) => response.type === 'opaqueredirect' || response.redirected === true || (response.status >= 300 && response.status < 400 && response.status !== 304)

async function discard(response) {
  try {
    await response.body?.cancel()
  } catch {
    // nothing to read
  }
}

/**
 * The body as JSON, read up to `max` bytes as strict UTF-8; undefined when larger, not UTF-8 or not
 * JSON. Never reads past the limit. #669: a read that fails before the body is whole (the request's
 * time ran out, its signal aborted or the connection dropped) gives `timedOut` instead, undefined
 * unless the caller passes one; a body over the limit, bad UTF-8 and bad JSON stay undefined.
 */
async function readJson(response, max, timedOut = undefined) {
  const chunks = []
  let total = 0
  try {
    if (response.body) {
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > max) {
          await reader.cancel().catch(() => {})
          return undefined
        }
        chunks.push(value)
      }
    }
  } catch {
    // the body did not arrive: the time ran out, the signal aborted or the connection dropped (a
    // reset surfaces as a plain TypeError). That is the link, not the content, so a caller that passed
    // its marker gets it for any of them; one that passed none gets undefined as before
    return timedOut
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    return undefined
  }
}

const versionText = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 64 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)

/** The Keychain-backed store can encrypt here (on Linux, not with its plain-text backend). */
function keychainReady(safeStorage, platform) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false
    return !(platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function'
      && safeStorage.getSelectedStorageBackend() === 'basic_text')
  } catch {
    return false
  }
}

// ── remote-connect.json ────────────────────────────────────────────────────

/**
 * #617 PR 4b: whether `text` is an Open desk command template: 1 to 512 printable ASCII characters
 * (space to tilde, so one line and nothing the confirmation dialog could show differently), holding `{desk}` or `{attach}` at least once, and no other `{` or `}`
 * anywhere. electron/desk-open.cjs fills only a template that passes this, and the store reads a
 * stored one that fails it as none.
 */
function validDeskCommand(text) {
  if (typeof text !== 'string' || !DESK_COMMAND_TEXT.test(text)) return false
  const rest = text.replace(DESK_PLACEHOLDER, '')
  return rest !== text && !/[{}]/.test(rest)
}

/**
 * A stored hub: every field by its rule, unknown fields allowed. `deskCommand` (#617 PR 4b) is not
 * checked here: an invalid one does not make the entry invalid, activeOf() reads it as none.
 */
function validEntry(entry) {
  if (!isObject(entry)) return false
  const origin = parseHubOrigin(entry.origin)
  return origin.ok && origin.origin === entry.origin && isDeviceLabel(entry.label)
    && typeof entry.node === 'string' && NODE_ID.test(entry.node)
    && (entry.machine === undefined || entry.machine === null || (typeof entry.machine === 'string' && PLACE.test(entry.machine)))
    && typeof entry.device === 'string' && DEVICE_ID.test(entry.device)
    && typeof entry.secret === 'string' && entry.secret.length % 4 === 0 && entry.secret.length <= BLOB_MAX && BLOB.test(entry.secret)
}

/** The active hub of a schema-1 document, or null; `false` when any part fails its rule. */
function activeOf(doc) {
  const hubs = doc.hubs === undefined ? {} : doc.hubs
  if (!isObject(hubs)) return false
  const ids = Object.keys(hubs)
  if (ids.length > MAX_HUBS || !ids.every((id) => HUB_ID.test(id) && validEntry(hubs[id]))) return false
  if (doc.active === undefined || doc.active === null) return null
  if (typeof doc.active !== 'string' || !Object.hasOwn(hubs, doc.active)) return false
  const entry = hubs[doc.active]
  return {
    id: doc.active, origin: entry.origin, label: entry.label, node: entry.node, machine: entry.machine ?? null, device: entry.device, secret: entry.secret,
    // #617 PR 4b: a stored command that fails its rule is never run nor shown as saved
    deskCommand: validDeskCommand(entry.deskCommand) ? entry.deskCommand : null,
    // #635: this hub's Inbox was the one the person had on top; only exactly `true` says so
    shown: entry.shown === true,
    // #787: the All view was on top; an older app reads it as This Mac, since `shown` is not `true`
    all: entry.shown === 'all',
    // #701: a guest pairing with a hub shared in from another account, bound to that hub's login
    guest: isObject(entry.guest) && typeof entry.guest.login === 'string' && entry.guest.login.length <= 254 ? entry.guest.login : null,
  }
}

/** What a write may start from: a readable document, or nothing when the owner confirmed a replace. */
function writeBase(read, replace) {
  if (read.state === 'problem' && read.problem === 'newer_schema') return { refuse: 'newer_schema' }
  if (read.state === 'problem' && !replace) return { refuse: 'bad_file' }
  if (read.state === 'ok' && !replace && isObject(read.doc.hubs) && Object.keys(read.doc.hubs).length > 0) return { refuse: 'hub_exists' }
  return { base: read.doc ?? {} }
}


module.exports = {
  BLOB,
  BLOB_MAX,
  DESK_COMMAND_MAX,
  DEVICE_ID,
  HUB_ID,
  MAX_HUBS,
  NODE_ID,
  NO_PEER,
  PLACE,
  SECRET,
  activeOf,
  certificateFailure,
  deviceLabelFor,
  discard,
  hubHref,
  hubLabelFor,
  inTailnet,
  isDeviceLabel,
  isRedirect,
  keychainReady,
  marked,
  normaliseCode,
  outwardPeers,
  parseHubOrigin,
  parsePeers,
  readJson,
  readPeers,
  readSharedPeer,
  suffixFrom,
  validDeskCommand,
  validEntry,
  versionText,
  writeBase,
  writtenUserInfo,
}
