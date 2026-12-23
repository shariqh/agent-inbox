// #787 All view: the page's side of the third choice. While `agentInboxConnect.view().mode` is `'all'`
// and main has handed this page the gate secret, the page reads and writes release 1's routes through
// `/api/all/<path>` (src/all-routes.ts), which merge or route both Macs' records; every other route
// stays This Mac's own. The view is read at start and again on each change main announces.
//
// `/api/all/status` says each hub's state and what its records are worth: `live`, `stale` (greyed)
// or `gone`. A greyed hub's records are drawn but disabled; a hub's records count toward the page's
// badges only while it is `online` or `checking`, as the Dock counts it (the title badge equals the
// Dock badge in every state but `needs_update`). A status read the viewer refuses (403: no gate, or a
// viewer outside the app's process) ends All on this page until the view changes again.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md.
import { HUB_PREFIX, isThis, macOf } from '/mac.js'

/** The reads the merged routes serve (release 1's, and release 2's chats and usage), by their This Mac path. */
export const ALL_READS = Object.freeze([
  '/api/items', '/api/items/history', '/api/boards', '/api/boards/tags', '/api/boards/plans', '/api/boards/archived',
  '/api/boards/archived/summary', '/api/boards/archived/plans', '/api/activity', '/api/activity/history',
  '/api/projects/closed', '/api/links', '/api/issues', '/api/messages', '/api/chats', '/api/usage',
])

/** The release-1 writes the viewer routes to the Mac that holds the record (src/all-routes.ts). */
export const ALL_WRITES = Object.freeze([
  ...['resolve', 'acknowledge', 'dismiss', 'annotate', 'reply', 'snooze', 'stop-waiting', 'later'].map((action) => `/api/items/:id/${action}`),
  '/api/boards/:id/archive',
  '/api/boards/:id/unarchive',
  ...['annotate', 'snooze', 'stop-waiting', 'later', 'handled'].map((action) => `/api/boards/:id/rows/:rowId/${action}`),
  '/api/sessions/:session/messages',
  '/api/messages/:id/withdraw',
  '/api/projects/close',
  '/api/projects/reopen',
])

/**
 * What `#status` says when the viewer refuses a write in All before or after it reached the other Mac
 * (src/all-routes.ts: a 503 or a 502 with a `reason`). A reason not listed here is a failed write, as
 * any other.
 */
export const ALL_WRITE_WORDS = Object.freeze({
  offline: (label) => `${label} can't be reached; try again`,
  checking: (label) => `${label} can't be reached; try again`,
  busy: (label) => `${label} can't be reached; try again`,
  not_sent: (label) => `Not sent: ${label} may not have it. Your draft is kept.`,
})

/**
 * Why All cannot be chosen, by the status route's `reason`: the strip's tooltip on All and the line under Settings →
 * Macs. A reason not listed here (the pairing still being read, no hub) has no words.
 */
export const ALL_OFFER_WORDS = Object.freeze({
  guest: () => 'All is for your own Macs.',
  not_in_process: () => 'All needs Agent Inbox’s own viewer.',
  needs_update: (label) => `${label} needs update.`,
  refused: (label) => `${label} removed this Mac.`,
})

/** The words for `reason` about the hub named `label`, or null when there are none. */
export function allOfferWords(reason, label) {
  return typeof reason === 'string' && Object.hasOwn(ALL_OFFER_WORDS, reason) ? ALL_OFFER_WORDS[reason](label) : null
}

const GATE_HEADER = 'X-Agent-Inbox-Shared'
const GATE = /^[0-9a-f]{64}$/
const READY_MS = 1000
const STATES = new Set(['online', 'checking', 'offline', 'refused', 'needs_update'])
const RECORDS = new Set(['live', 'stale', 'gone'])
// the states whose records the Dock counts: the connection is online, which it still is while checking
const COUNTED = new Set(['online', 'checking'])
const READS = new Set(ALL_READS)
const WRITES = ALL_WRITES.map((pattern) => new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, '[^/]+')}$`))

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// a hub's entry as the status route sends it; anything else is left out
function macEntry(value) {
  if (!isRecord(value) || typeof value.id !== 'string' || !/^[0-9a-f]{8}$/.test(value.id) || typeof value.label !== 'string') return null
  if (!STATES.has(value.state) || !RECORDS.has(value.records)) return null
  return {
    id: value.id, label: value.label, state: value.state, records: value.records,
    since: typeof value.since === 'string' ? value.since : null,
    version: typeof value.version === 'string' ? value.version : null,
    // how far that Mac's clock is from this one's, for the read time of its usage block
    clockOffsetMs: typeof value.clock_offset_ms === 'number' && Number.isFinite(value.clock_offset_ms) ? value.clock_offset_ms : null,
  }
}

function statusOf(value) {
  if (!isRecord(value) || typeof value.available !== 'boolean' || !Array.isArray(value.macs)) return null
  return {
    available: value.available,
    reason: typeof value.reason === 'string' ? value.reason : null,
    macs: value.macs.map(macEntry).filter((mac) => mac !== null),
  }
}

export function installAllView({
  connect = () => globalThis.agentInboxConnect,
  shared = () => globalThis.agentInboxShared,
  fetchImpl = (url, init) => globalThis.fetch(url, init),
  setTimeout: later = (fn, ms) => globalThis.setTimeout(fn, ms),
  onChange = () => {},
  // told each status read while All is on (the strip's state word follows it)
  onStatus = () => {},
} = {}) {
  const api = connect()
  let mode = 'this'
  let secret = null
  // the viewer refused the status read: All is off on this page until the view changes
  let refused = false
  let last = null
  let views = 0
  // the first answer is the one ready() waits for, and the page's first read follows it: it tells no
  // one, unless it came after ready() stopped waiting
  let quiet = true

  const on = () => mode === 'all' && secret !== null && !refused

  function told(before) {
    if (on() === before) return
    try {
      onChange()
    } catch {
      // the page's own error
    }
  }

  async function askGate() {
    try {
      const bridge = shared()
      const given = bridge && typeof bridge.gate === 'function' ? await bridge.gate() : null
      if (typeof given === 'string' && GATE.test(given)) secret = given
    } catch {
      // no secret: All stays off on this page
    }
  }

  async function follow() {
    const mine = ++views
    let answer = null
    try {
      answer = await api.view()
    } catch {
      answer = null
    }
    // an answer that is not main's says nothing about the view
    if (mine !== views || !isRecord(answer) || answer.available !== true) return
    const next = answer.mode === 'all' ? 'all' : 'this'
    if (next === 'all' && secret === null) await askGate()
    if (mine !== views) return
    const before = on()
    if (next !== mode) {
      refused = false
      last = null
    }
    mode = next
    if (!quiet) told(before)
    quiet = false
  }

  let ready = Promise.resolve()
  if (api && typeof api.view === 'function') {
    ready = Promise.race([follow(), new Promise((resolve) => {
      later(() => {
        quiet = false
        resolve()
      }, READY_MS)
    })])
    if (typeof api.onChange === 'function') {
      try {
        api.onChange(() => { void follow() })
      } catch {
        // no change messages: the first answer stands
      }
    }
  }

  function url(path) {
    if (!on() || typeof path !== 'string' || !path.startsWith('/api/')) return path
    const route = path.split('?')[0]
    if (!READS.has(route) && !WRITES.some((pattern) => pattern.test(route))) return path
    return `/api/all/${path.slice('/api/'.length)}`
  }

  function init(target, given = {}) {
    if (secret === null || typeof target !== 'string' || !target.startsWith('/api/all/')) return given
    const headers = Object.fromEntries(new Headers(given.headers ?? {}))
    return { ...given, headers: { ...headers, [GATE_HEADER]: secret } }
  }

  async function readStatus(signal) {
    if (!on()) return null
    const path = '/api/all/status'
    const response = await fetchImpl(path, init(path, { cache: 'no-store', ...(signal ? { signal } : {}) }))
    if (response.status === 403) {
      const before = on()
      refused = true
      last = null
      told(before)
      return null
    }
    if (!response.ok) return null
    const next = statusOf(await response.json())
    if (next !== null) {
      last = next
      try {
        onStatus(next)
      } catch {
        // the page's own error
      }
    }
    return next
  }

  // whether All may be chosen, read now in any view: the strip and Settings offer it only when it may. A
  // page given no gate secret is not the app's own viewer, which the status route would refuse as well.
  async function offer() {
    if (secret === null) await askGate()
    if (secret === null || refused) return { available: false, reason: 'not_in_process', macs: [] }
    const path = '/api/all/status'
    try {
      const response = await fetchImpl(path, init(path, { cache: 'no-store' }))
      if (response.status === 403) return { available: false, reason: 'not_in_process', macs: [] }
      return response.ok ? statusOf(await response.json()) : null
    } catch {
      return null
    }
  }

  const macEntryOf = (mac) => last?.macs.find((entry) => entry.id === mac) ?? null

  // the Mac a refused write was for: the one its path names, else (closing a project) the first
  // that is not online
  function writtenMac(target) {
    for (const part of target.split('?')[0].split('/')) {
      let segment = part
      try {
        segment = decodeURIComponent(part)
      } catch {
        // as sent
      }
      const match = HUB_PREFIX.exec(segment)
      if (match) return macEntryOf(match[1])
    }
    return last?.macs.find((entry) => entry.state !== 'online') ?? last?.macs[0] ?? null
  }

  return {
    /** Resolves at the first answer about the view, or after a second without one. */
    ready: () => ready,
    on,
    url,
    init,
    readStatus,
    /** All's status read now, whatever the view: `{ available, reason, macs }`, or null when it could not be read. */
    offer,
    /** The last status read while All was on, or null. */
    status: () => (on() ? last : null),
    /** The Mac's name to show: This Mac, a hub as it names itself, or null for a Mac the status does not list. */
    label: (mac) => (mac === 'this' ? 'This Mac' : macEntryOf(mac)?.label ?? null),
    /** False while that Mac's records are greyed. */
    live: (mac) => mac === 'this' || macEntryOf(mac)?.records !== 'stale',
    /**
     * Whether that Mac's records are still on the page: This Mac's, and those of a Mac the status lists as live or greyed. A
     * Mac the status does not list, or lists as gone, has left (its records go after ten minutes, with no re-read of a list).
     */
    present: (mac) => mac === 'this' || macEntryOf(mac)?.records === 'live' || macEntryOf(mac)?.records === 'stale',
    /** The words for a write the viewer refused in All with `reason`, or null when it has none. */
    writeRefusal(target, reason) {
      const words = typeof reason === 'string' && Object.hasOwn(ALL_WRITE_WORDS, reason) ? ALL_WRITE_WORDS[reason] : null
      if (words === null || typeof target !== 'string' || !target.startsWith('/api/all/')) return null
      return words(writtenMac(target)?.label ?? 'the other Mac')
    },
    /** The records the page counts: This Mac's, and those of a Mac the Dock counts. */
    countable: (records) => records.filter((record) => isThis(record) || COUNTED.has(macEntryOf(macOf(record))?.state)),
  }
}
