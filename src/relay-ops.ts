// The three operations a relay connection may run on this Inbox (docs/relay.md): `ask`, `pending`
// and `resolve`, nothing else. Electron main loads this module from dist/ and opens its own
// connection to the hub, as every other process does; no HTTP route reaches it.
//
// Every field the relay sends is rebuilt here, one by one, against the same limits the agents'
// `flag` tool has (and the relay's own table), before anything is written. Anything else is refused
// with one reason word, and nothing from the input is ever echoed back. Each operation names the
// connection, and the store's statements match on it, so a connection reads and closes only the
// asks it made.
import type Database from 'better-sqlite3'
import { countRelayUnanswered, insertItem, listRelayAnswered, markReplySeen, openDb, resolveRelayItem } from './store.js'
import type { QuestionOption } from './store.js'

export type RelayResult = { ok: true; data: object } | { ok: false; error: string }
/** What the Inbox itself knows of the connection: its label, which becomes an ask's stream. */
export interface RelayContext { label?: string }
export interface RelayOps {
  /** Runs one operation for connection `conn`; never throws. */
  call(conn: string, tool: string, args: unknown, context?: RelayContext): RelayResult
  close(): void
}

const RELAY_PROJECT = '@relay'
const RELAY_AGENT = 'relay'
const CONN = /^c_[0-9a-f]{32}$/
const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// a one-line field: no control character at all
const LINE_CONTROL = /[\u0000-\u001f\u007f]/
// a text field: line breaks and tabs, but no other control character
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
// an ask's project label: it starts with a letter or digit and holds no control, invisible or
// separator character the page uses ('·', '/', a leading '@')
const PROJECT_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._\-&+'#()]{0,39}$/u
const ANSWERS_MAX = 50
const OPEN_MAX = 50
const ANSWER_MAX = 2000
// the answers' share of one 64 KiB frame, leaving room for the frame around them
const ANSWERS_BYTES = 60 * 1024

const refuse = (error: string): RelayResult => ({ ok: false, error })
const BAD = refuse('bad_request')

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/** Exactly these keys at most, each one listed. */
const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(value).every((key) => allowed.includes(key))

/** A one-line field, trimmed, of `min`..`max` characters; null when it is not one. */
function line(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string' || LINE_CONTROL.test(value)) return null
  const text = value.trim()
  return text.length >= min && text.length <= max ? text : null
}

/** An optional text field of at most `max` characters ('' when absent); null when it is not one. */
function text(value: unknown, max: number): string | null {
  if (value === undefined) return ''
  if (typeof value !== 'string' || TEXT_CONTROL.test(value) || value.length > max) return null
  return value
}

function options(value: unknown): QuestionOption[] | null | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length < 2 || value.length > 4) return null
  const out: QuestionOption[] = []
  for (const given of value) {
    if (!isPlainObject(given) || !onlyKeys(given, ['label', 'detail'])) return null
    const label = line(given.label, 1, 60)
    const detail = given.detail === undefined ? undefined : line(given.detail, 0, 200)
    if (label === null || detail === null) return null
    out.push(detail ? { label, detail } : { label })
  }
  return out
}

/** The optional project label: '' when absent or blank, null when it is not one. */
function projectLabel(value: unknown): string | null {
  if (value === undefined) return ''
  if (typeof value !== 'string') return null
  const label = value.normalize('NFC').trim()
  if (label === '') return ''
  return PROJECT_LABEL.test(label) ? label : null
}

/**
 * The title without a leading "<label>:" (or – — |, or a - with a space beside it), so the page does
 * not name the project twice. A - inside a word stays: "garden-party" is not the garden project.
 */
function nameOnce(title: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // the label is NFC, so the title is matched in NFC too
  const composed = title.normalize('NFC')
  const rest = composed.replace(new RegExp(`^${escaped}(?: *[:–—|] *| +- *| *- +)`, 'iu'), '')
  return rest === '' || rest === composed ? title : rest
}

function ask(db: Database.Database, conn: string, args: unknown, known: RelayContext): RelayResult {
  if (!isPlainObject(args) || !onlyKeys(args, ['title', 'detail', 'options', 'context', 'project'])) return BAD
  const sent = line(args.title, 1, 120)
  const detail = text(args.detail, 240)
  const context = text(args.context, 4000)
  const choices = options(args.options)
  const label = projectLabel(args.project)
  if (sent === null || detail === null || context === null || choices === null || label === null) return BAD
  const title = label ? nameOnce(sent, label) : sent
  // a connection cannot fill the Inbox: at most 50 of its asks wait for an answer at once
  if (countRelayUnanswered(db, conn) >= OPEN_MAX) return refuse('too_many')
  const id = insertItem(db, {
    project: RELAY_PROJECT,
    // the connection's label as it is now ("Claude"): a later label leaves this item as it is
    stream: line(known.label, 1, 60) ?? '',
    agent: RELAY_AGENT,
    kind: 'question',
    title,
    detail,
    context,
    ...(choices ? { options: choices, action_owner: 'decision' as const } : {}),
    relay_conn: conn,
    ...(label ? { relay_project: label } : {}),
  })
  return { ok: true, data: { id } }
}

function pending(db: Database.Database, conn: string, args: unknown, _context: RelayContext): RelayResult {
  if (!isPlainObject(args) || Object.keys(args).length !== 0) return BAD
  // The answer goes back in one relay frame of at most 64 KiB: answers that would not fit wait for
  // the next call (an answered item comes back until it is resolved). Each is marked read as it is
  // handed over, so the card stops saying it waits for pickup; a reply changed between the read and
  // the mark is left for the next call, as the agents' pending does.
  const answers: object[] = []
  let bytes = 0
  for (const item of listRelayAnswered(db, conn, ANSWERS_MAX)) {
    const entry = {
      id: item.id,
      title: item.title,
      answer: (item.reply ?? '').slice(0, ANSWER_MAX),
      answered_at: item.replied_at,
      ...(item.reply_context ? { note: item.reply_context.slice(0, ANSWER_MAX) } : {}),
      // the person asked to clarify the question, or declined it: a plain answer carries no kind
      ...(item.reply_kind === 'clarify' || item.reply_kind === 'decline' ? { kind: item.reply_kind } : {}),
      ...(item.relay_project ? { project: item.relay_project } : {}),
    }
    const size = Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1
    if (bytes + size > ANSWERS_BYTES) break
    if (!markReplySeen(db, item.id, item.replied_at, item.response_revision)) continue
    answers.push(entry)
    bytes += size
  }
  return { ok: true, data: { answers, open: countRelayUnanswered(db, conn) } }
}

function resolve(db: Database.Database, conn: string, args: unknown, _context: RelayContext): RelayResult {
  if (!isPlainObject(args) || !onlyKeys(args, ['id', 'outcome'])) return BAD
  const id = typeof args.id === 'string' && ITEM_ID.test(args.id) ? args.id : null
  const outcome = args.outcome === undefined ? '' : line(args.outcome, 0, 240)
  if (id === null || outcome === null) return BAD
  const result = resolveRelayItem(db, conn, id, outcome)
  return result.ok ? { ok: true, data: { ok: true } } : refuse(result.reason)
}

const TOOLS = { ask, pending, resolve } as const

/** The operations, on the hub at `path` (opened here, closed by close()). */
export function createRelayOps(path: string): RelayOps {
  const db = openDb(path)
  return {
    call(conn, tool, args, context = {}) {
      if (typeof conn !== 'string' || !CONN.test(conn)) return refuse('bad_connection')
      if (!Object.hasOwn(TOOLS, tool)) return refuse('unknown_tool')
      try {
        return TOOLS[tool as keyof typeof TOOLS](db, conn, args, isPlainObject(context) ? context : {})
      } catch {
        // a store error carries no input back
        return refuse('failed')
      }
    },
    close: () => db.close(),
  }
}
