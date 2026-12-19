// #787 All view: which Mac holds a record on the page. The merged routes (src/all-routes.ts) prefix
// every id the hub sends with its 8-hex connection id (`<hub8>_<id>`) and set `mac` on each record:
// `'this'` or the hub's id. Outside All no record carries either, so every record is This Mac's.
//
// The id decides, not `mac` alone: a hub record that somehow arrived with `mac: 'this'` still holds a
// prefixed id, and `isThis` is the only test a bridge or a This-Mac-only action may use.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (Ids and routing writes).

export const HUB_PREFIX = /^([0-9a-f]{8})_(.+)$/
const HUB8 = /^[0-9a-f]{8}$/
// a record's own ids that the merged routes prefix: an item's, a plan's or a row's id, a session
const ID_FIELDS = ['id', 'session', 'board_id']

/** The Mac that holds `record`: its 8-hex `mac`, else the prefix of one of its ids, else `'this'`. */
export function macOf(record) {
  if (record === null || typeof record !== 'object') return 'this'
  if (typeof record.mac === 'string' && HUB8.test(record.mac)) return record.mac
  for (const field of ID_FIELDS) {
    const value = record[field]
    const match = typeof value === 'string' ? HUB_PREFIX.exec(value) : null
    if (match) return match[1]
  }
  return 'this'
}

/** True only for This Mac's own record. */
export function isThis(record) {
  return macOf(record) === 'this'
}

/** The id as its own Mac stores it. */
export function unprefixed(id) {
  const match = HUB_PREFIX.exec(String(id))
  return match ? match[2] : String(id)
}

/** The six characters the page shows for an id, from the Mac's own id. */
export function shortId(id) {
  return unprefixed(id).slice(0, 6)
}

/** The closed set's key of `project` on `mac`: the bare name for This Mac. */
export function closedKey(mac, project) {
  return mac === 'this' ? project : `${mac}\u001f${project}`
}

/**
 * The Mac chip each record in one list shows, or null for none: a hub record always says its Mac, and
 * a This Mac record says so only when a hub record with the same key (`keyOf`) sits in the same list.
 */
export function macChips(records, keyOf, labelOf) {
  const hubKeys = new Set(records.filter((record) => !isThis(record)).map(keyOf))
  const chips = new Map()
  for (const record of records) {
    const mac = macOf(record)
    chips.set(record, mac !== 'this' ? labelOf(mac) : hubKeys.has(keyOf(record)) ? labelOf('this') : null)
  }
  return chips
}

/** Whether `entity`'s project is closed on the Mac that holds it, and only there. */
export function isClosedFor(closed, entity) {
  return closed.has(closedKey(macOf(entity), entity.project))
}

/** A clock time as the strip and the quiet line say it ("9:42"), or null for no time. */
export function macClock(iso) {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null
}
