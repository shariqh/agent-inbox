// #787 All view: which Mac holds a record. Every id the hub sends is prefixed with the hub's 8-hex
// connection id (`<hub8>_<id>`), so one merged list never mixes two Macs' ids and a write is routed by
// its id alone. The laptop's ids are left as they are, so its drafts, pins and `#item/<id>` links keep
// working. Every merged record, nested ones included, gets `mac`: `'this'` or the hub's id, set last so a
// `mac` a hub sent never survives.
//
// Person ids (`person`, `reply_by`, `annotation_by`, `handled_by`) are not prefixed: a friend's stream is
// stored as `<person>/<stream>` and public/people.js `ownStream` strips it by the record's own `person`,
// and the page needs only null against non-null to tell the owner from others. Integers (revisions, span
// ids, GitHub numbers), `waits_on` labels, agent names, `host_session`, `machine`/`desk`/`pane` and paths
// are left alone too. Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (Ids and routing writes).

/** A hub's connection id: 8 lowercase hex characters. */
export const HUB8 = /^[0-9a-f]{8}$/
const HUB_PREFIX = /^([0-9a-f]{8})_(.+)$/

type WithMac<T, M extends string> = Omit<T, 'mac'> & { mac: M }
type Rows<T> = T extends { rows: ReadonlyArray<infer R> } ? { rows: Array<WithMac<R, string>> } : unknown
type Marked<T, M extends string> = Omit<WithMac<T, M>, 'rows'> & Rows<T>

export function prefixId(hub8: string, id: string): string {
  return `${hub8}_${id}`
}

/** The Mac an id names (null: the laptop's own) and the id as that Mac stores it. */
export function splitId(id: string): { mac: string | null; id: string } {
  const match = HUB_PREFIX.exec(id)
  return match ? { mac: match[1]!, id: match[2]! } : { mac: null, id }
}

const ITEM_IDS = ['id', 'session', 'relay_conn']
const BOARD_IDS = ['id', 'session']
const ROW_IDS = ['id']
const ACTIVITY_IDS = ['session', 'parent_session', 'driven_launch']
const SPAN_IDS = ['session']
const MESSAGE_IDS = ['id', 'session']
const CHAT_IDS = ['id', 'session']

function stamp(record: object, fields: readonly string[], mac: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...record }
  if (mac !== 'this') {
    for (const field of fields) {
      const value = copy[field]
      if (typeof value === 'string') copy[field] = prefixId(mac, value)
    }
  }
  delete copy['mac']
  copy['mac'] = mac
  return copy
}

// a plan and each of its rows, full (`/api/boards`) or brief (`/api/boards/archived/summary`)
function stampBoard(board: object, mac: string): Record<string, unknown> {
  const copy = stamp(board, BOARD_IDS, mac)
  const rows = copy['rows']
  if (Array.isArray(rows)) copy['rows'] = rows.map((row: object) => stamp(row, ROW_IDS, mac))
  return copy
}

export function prefixItem<T extends object>(hub8: string, item: T): Marked<T, string> {
  return stamp(item, ITEM_IDS, hub8) as Marked<T, string>
}

export function prefixBoard<T extends object>(hub8: string, board: T): Marked<T, string> {
  return stampBoard(board, hub8) as Marked<T, string>
}

export function prefixActivity<T extends object>(hub8: string, row: T): Marked<T, string> {
  return stamp(row, ACTIVITY_IDS, hub8) as Marked<T, string>
}

export function prefixSpan<T extends object>(hub8: string, span: T): Marked<T, string> {
  return stamp(span, SPAN_IDS, hub8) as Marked<T, string>
}

export function prefixMessage<T extends object>(hub8: string, message: T): Marked<T, string> {
  return stamp(message, MESSAGE_IDS, hub8) as Marked<T, string>
}

export function prefixChat<T extends object>(hub8: string, chat: T): Marked<T, string> {
  return stamp(chat, CHAT_IDS, hub8) as Marked<T, string>
}

/** The laptop's record with `mac: 'this'`, on each of its rows too; no id changes. */
export function markThis<T extends object>(record: T): Marked<T, 'this'> {
  return stampBoard(record, 'this') as Marked<T, 'this'>
}
