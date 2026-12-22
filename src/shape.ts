// src/shape.ts — payload shaping for the MCP READ tools (issue #42).
//
// WHAT THIS IS FOR. `context` is written FOR THE HUMAN: the agent-inbox skill
// (docs/skills/agent-inbox/SKILL.md) tells agents it renders collapsed, so length
// there is free — and agents write generously, correctly. Then every agent that READS a board pays
// for it. Measured against the live db: `board_get()` with no title cost ~11,500
// tokens in one project, ~7,050 of which was the `context` field alone, and #37's
// at-least-once row delivery re-shipped a blocked row's full context on EVERY
// poll (27 rows carry >220 tokens of it; worst ~720; 20 polls ≈ 14,400 tokens of
// text the agent already had).
//
// WHERE IT LIVES AND WHY. Trimming is a SHAPING concern, not a storage one:
// store.ts stays the only door to SQLite and keeps returning whole rows, and this
// module reshapes what the MCP tools hand to an agent. The VIEWER never routes
// through here — /api/boards and /api/items must stay byte-identical (issue #42,
// constraint B; pinned in test/viewer.test.ts). Pure functions plus one tiny
// per-process ledger, so all of it is unit-testable without a server.
//
// THE ONE LINE THAT MATTERS: only AGENT-AUTHORED `context` is ever trimmed. The
// human's `annotation` (and `reply`/`reply_context`) is never omitted, on any
// path, under any option — that is the whole point of #37 and #42 must not undo
// it while saving tokens.
import type { ActionOwner, BoardWithRows, BoardRow, Progress, QuestionOption, ResponseKind, RowStatus, SharedFileView } from './store.js'
import type { IssueRel } from './issue-graph.js'

interface HasContext {
  context: string
}

/**
 * The swap: the long agent-authored text out, its SIZE in — `String.length`, so
 * UTF-16 CODE UNITS, not bytes and not code points (an astral emoji counts 2).
 * That is a size hint for "is this worth fetching", not a character count, and
 * the tool descriptions say so in those words; test/shape.test.ts pins the
 * astral case so the number can never quietly change meaning.
 *
 * `context_chars` present means "there is text here you do not have"; absent
 * means there is none, so an empty context costs nothing at all rather than the
 * `"context":""` every row used to carry.
 */
export type Trimmed<T extends HasContext> = Omit<T, 'context'> & { context_chars?: number }

export function trimContext<T extends HasContext>(o: T): Trimmed<T> {
  const { context, ...rest } = o
  return context ? { ...rest, context_chars: context.length } : rest
}

// ── the per-PROCESS ledger: an optimisation, not a delivery guarantee ───────
//
// WHAT IT ACTUALLY IS. A Map in the MCP server process, recording which contexts
// this PROCESS has already handed over. Not per session, and not per agent:
//
//   · one stdio server is spawned per CLI, and it is long-lived — a server can
//     outlive many "sessions" (one observed with 3.5 days of uptime);
//   · a Claude Code SUBAGENT does not get its own server. Its `pending()` is
//     served by the PARENT CLI's process, so an in-process fan-out — manager
//     plus N subagents — SHARES ONE LEDGER. The first sibling to poll consumes
//     the delivery; every other one is handed `context_chars` for text it has
//     never seen.
//
// Earlier revisions of this file asserted the opposite ("one process lives
// exactly as long as one session, which makes an in-memory Map precisely
// session-scoped"). That was measured and found false — do not restore it.
//
// WHY THAT IS SURVIVABLE. Because nothing depends on the ledger being right.
// Every trimmed context is RECOVERABLE on demand, by the agent that holds the
// `context_chars`, in the same call it is already making:
//
//   · `pending({ full: true })`          — items AND rows, this poll's payload
//   · `board_get({ title, full: true })` — a board's rows
//
// So the worst a wrong guess costs is one extra round-trip, chosen by the agent
// that noticed. Who-has-seen-what is not load-bearing; it only decides whether
// the common case is cheap. The persisted stamp could not even do that much:
// `annotation_seen_at` is per-ROW and `annotation_seen_by` is a CLIENT NAME
// ('claude-code') that every sibling shares, so "already stamped" says nothing
// about which agent holds the text.
//
// Keyed by id AND content: if the text changes it is new text, and it ships
// again. Bounded by the number of distinct rows/items handed over (one entry
// each, overwritten in place), not by how often anyone polls. It starts EMPTY,
// so a restart costs one extra ship, never a starve.
//
// Deliberately NOT claimed on WRITES (board_upsert / board_row), even though an
// agent that just wrote a context obviously has it: upsertBoard returns no row
// ids, so only half the write paths could claim, and a rule that holds for one
// tool and not its twin is a rule nobody can remember. Reads only.
export interface ContextLedger {
  /** true = this PROCESS has not handed over this exact text under this key yet (and it is now recorded). */
  claim(key: string, context: string): boolean
}

export function makeContextLedger(): ContextLedger {
  const shipped = new Map<string, string>()
  return {
    claim(key, context) {
      if (!context) return false // nothing to hand over
      if (shipped.get(key) === context) return false
      shipped.set(key, context)
      return true
    },
  }
}

/** Ledger keys are namespaced by entity so a row id and an item id can never collide. */
export const rowKey = (rowId: string): string => `row:${rowId}`
export const itemKey = (itemId: string): string => `item:${itemId}`

/**
 * pending()'s rule: the first delivery out of this process carries the context,
 * a re-delivery carries only its size — unless the caller asks for `full`, which
 * always returns the text and records the delivery. `full` is the escape hatch
 * that makes the ledger a mere optimisation: an agent handed `context_chars` for
 * text it has never seen (a sibling in the same process drained it) can always
 * get it back.
 *
 * The human's annotation/reply is untouched on every path — it is re-delivered
 * in full for as long as #37 says it should be.
 */
export function deliverContext<T extends HasContext>(
  o: T,
  key: string,
  ledger: ContextLedger,
  opts: { full?: boolean } = {},
): T | Trimmed<T> {
  // claim FIRST, and unconditionally: a `full` delivery is still a delivery, so
  // the next ordinary poll does not re-ship what this one just handed over.
  const first = ledger.claim(key, o.context)
  return first || opts.full === true ? o : trimContext(o)
}

// ── board_get ───────────────────────────────────────────────────────────────

// Issue #103 PR2 — an explicit link reaches an agent as ONE normalized string,
// `issue: "owner/name#N"`, the form it can send straight back; the raw columns
// never do. Absent when unlinked. Slice 2's `waits_on` is echoed the same way:
// exactly as stored, so a read → re-send is a no-op, and absent when none.
type RawRowLink = 'issue_repo' | 'issue_number'
type RawPlanPin = 'issue_pin_repo' | 'issue_pin_number'
interface IssueEcho { issue?: string; issue_rel?: IssueRel }

// Issue #324 — the folder an item or a plan was written from serves the viewer
// alone, which resolves repo-relative paths against it: it is a local path the
// agent already knows, so no agent read spends tokens on it. pending() strips it
// from items here, and shapeBoard from a titled board_get; summariseBoard never
// copies it, and pending()'s rows never select it.
type RepoRoot = 'repo_root'

// Issue #704 — whether a watcher's contract was issued for an ask is the viewer's
// evidence; an agent read never carries it.
//
// Shared project — whose a card is and who answered it reach an agent as the words `by` and
// `answered_by`, added by the caller only where the people differ; the raw person columns
// never do, so an owner-only hub's reads keep the keys they had.
type PersonColumns = 'person' | 'reply_by' | 'annotation_by'
// A relay ask's project label is for the page and the relay connection alone (docs/relay.md); no agent
// reads a relay item, and every other item would carry it only as null.
type RelayProject = 'relay_project'
export function agentItem<T extends { repo_root?: string | null; watch_issued_at?: string | null }>(item: T): Omit<T, RepoRoot | 'watch_issued_at' | PersonColumns | RelayProject> {
  const { repo_root: _root, watch_issued_at: _issued, person: _person, reply_by: _replyBy, annotation_by: _annotationBy, relay_project: _relayProject, ...rest } = item as T & Partial<Record<PersonColumns | RelayProject, unknown>>
  return rest as Omit<T, RepoRoot | 'watch_issued_at' | PersonColumns | RelayProject>
}

type RowPersonColumns = 'person' | 'annotation_by' | 'handled_by'
type RowWithoutHistory = Omit<BoardRow, 'history' | RawRowLink | 'waits_on' | 'watch_issued_version' | RowPersonColumns> & IssueEcho & { history_count?: number; waits_on?: string[] }
export type ShapedRow = RowWithoutHistory | Trimmed<RowWithoutHistory>
// Issue #306 — a plan's `session` is the writing server's own presence id, read
// by the Dashboard to put the plan on that session's lane; no agent read carries it.
export type ShapedBoard = Omit<BoardWithRows, 'rows' | RawPlanPin | RepoRoot | 'session' | 'person'> & IssueEcho & { rows: ShapedRow[] }

/** issue_rel for the plan and for rows by id, read from the cache by the caller (§10). */
export interface BoardIssueRelations {
  plan?: IssueRel
  rows: Map<string, IssueRel>
}

function issueText(repo: string | null, number: number | null): string | undefined {
  return repo !== null && number !== null ? `${repo}#${number}` : undefined
}

function shapeRow(row: BoardRow, full: boolean, rel: IssueRel | undefined): ShapedRow {
  const { history, issue_repo, issue_number, waits_on, watch_issued_version: _issued, person: _person, annotation_by: _annotationBy, handled_by: _handledBy, ...rest } = row
  const issue = issueText(issue_repo, issue_number)
  const base: RowWithoutHistory = {
    ...rest,
    ...(history.length ? { history_count: history.length } : {}),
    ...(issue ? { issue } : {}),
    ...(waits_on ? { waits_on } : {}),
    ...(rel ? { issue_rel: rel } : {}),
  }
  return full ? base : trimContext(base)
}

/**
 * board_get({ title }) — the whole board, with row context swapped for its size.
 * board_get({ title, full: true }) — the real text, and the delivery is recorded
 * so a pending() poll later from the same process does not re-ship what this
 * call just handed over. It is also the recovery path: an agent handed
 * `context_chars` for a row it has never seen asks for the board in full.
 * `issues` adds issue_rel where the cache knows something (#103 PR2).
 */
export function shapeBoard(
  board: BoardWithRows,
  opts: { full?: boolean; ledger: ContextLedger; issues?: BoardIssueRelations },
): ShapedBoard {
  const full = opts.full === true
  if (full) for (const r of board.rows) opts.ledger.claim(rowKey(r.id), r.context)
  const { issue_pin_repo, issue_pin_number, repo_root: _root, session: _session, person: _person, ...rest } = board
  const issue = issueText(issue_pin_repo, issue_pin_number)
  // overriding `rows` in place keeps every key where it was before PR2
  const shaped: ShapedBoard = {
    ...rest,
    rows: board.rows.map((row) => {
      const shapedRow = shapeRow(row, full, opts.issues?.rows.get(row.id))
      return full ? shapedRow : leaveOutEmpty(shapedRow, (key, all) => key === 'annotation' && Boolean(all.annotated_at))
    }),
    ...(issue ? { issue } : {}),
    ...(opts.issues?.plan ? { issue_rel: opts.issues.plan } : {}),
  }
  return full ? shaped : leaveOutEmpty(shaped, (key) => key === 'rows')
}

// A titled read without `full` sends no null, empty string or empty array: a cleared
// annotation (empty text with its time) is the human's word, so it stays. What the
// agent needs to write back (label, status, revision, action_version) is never empty.
function leaveOutEmpty<T extends object>(o: T, keep: (key: string, all: T) => boolean): T {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(o)) {
    const empty = value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
    if (!empty || keep(key, o)) out[key] = value
  }
  return out as T
}

export interface RowSummary {
  label: string
  status: RowStatus
  note?: string
  next_step?: string
  action_owner?: ActionOwner
  impact?: string
  next_after?: string
  options?: QuestionOption[]
  annotation_kind?: ResponseKind
  snoozed_until?: string
  // issue #247 — the human set the ask aside with no time ("Pin for later")
  pinned_at?: string
  // issue #217 — the human asked the watcher to stop: for good when no until
  watch_stopped_at?: string
  watch_stopped_until?: string | null
  outcome?: string
  outcome_at?: string
  action_started_at?: string
  action_version: number
  revision: number
  updated_at: string
  history_count?: number
  context_chars?: number
  annotation?: string
  annotated_at?: string | null
  annotation_seen_at?: string | null
  annotation_seen_by?: string | null
  annotation_unseen?: boolean
  // issue #36 — the human's OTHER answer on a blocked row. Same rule as the
  // annotation: it is theirs, so it is never trimmed and never omitted when it
  // exists; an unmarked row spends nothing on it.
  handled_at?: string | null
  handled_seen_at?: string | null
  handled_seen_by?: string | null
}

export interface BoardSummary {
  title: string
  stream: string
  agent: string
  status: 'active' | 'archived'
  revision: number
  updated_at: string
  progress: Progress
  rows: RowSummary[]
}

/**
 * board_get() with NO title — the shape of "what are my boards". Titles, labels,
 * statuses, notes and the human's annotations; never row context. Naming a board
 * is what buys full rows.
 *
 * Absent fields are omitted rather than sent as ''/null: with 37 rows in one
 * project, `"note":""` and a four-field null annotation block on every unannotated
 * row is real money for zero information. An annotation that EXISTS is always
 * carried, in full, with the delivery stamps the human's card is showing.
 */
export function summariseBoard(b: BoardWithRows): BoardSummary {
  return {
    title: b.title,
    stream: b.stream,
    agent: b.agent,
    status: b.status,
    revision: b.revision,
    updated_at: b.updated_at,
    progress: b.progress,
    rows: b.rows.map(summariseRow),
  }
}

function summariseRow(r: BoardRow): RowSummary {
  const out: RowSummary = {
    label: r.label,
    status: r.status,
    action_version: r.action_version,
    revision: r.revision,
    updated_at: r.updated_at,
  }
  if (r.note) out.note = r.note
  if (r.next_step) out.next_step = r.next_step
  if (r.action_owner) out.action_owner = r.action_owner
  if (r.impact) out.impact = r.impact
  if (r.next_after) out.next_after = r.next_after
  if (r.options?.length) out.options = r.options
  if (r.snoozed_until) out.snoozed_until = r.snoozed_until
  if (r.pinned_at) out.pinned_at = r.pinned_at
  if (r.watch_stopped_at) {
    out.watch_stopped_at = r.watch_stopped_at
    out.watch_stopped_until = r.watch_stopped_until
  }
  if (r.outcome) out.outcome = r.outcome
  if (r.outcome_at) out.outcome_at = r.outcome_at
  if (r.action_started_at) out.action_started_at = r.action_started_at
  if (r.history.length) out.history_count = r.history.length
  if (r.context) out.context_chars = r.context.length
  // the same predicate store.ts's withUnseen() uses for "this row has a note"
  if (r.annotation != null && r.annotation !== '') {
    out.annotation = r.annotation
    if (r.annotation_kind) out.annotation_kind = r.annotation_kind
    out.annotated_at = r.annotated_at
    out.annotation_seen_at = r.annotation_seen_at
    out.annotation_seen_by = r.annotation_seen_by
    out.annotation_unseen = r.annotation_unseen
  }
  // #36 — the mark is the human's word too, and it is the one fact that decides
  // what the agent does next ("the account exists now, go on"). A summary that
  // dropped it would send every agent back to board_get for it, which is the
  // round-trip this shape exists to avoid. No `annotation_unseen`-style derived
  // twin: `handled_at && !handled_seen_at` says undelivered on its own.
  if (r.handled_at) {
    out.handled_at = r.handled_at
    out.handled_seen_at = r.handled_seen_at
    out.handled_seen_by = r.handled_seen_by
  }
  return out
}

/**
 * The shared location's copies (docs/architecture/remote-inbox.md): an entry whose card names a file
 * the hub copied, or tried to, gains `shared_files`, added after the shaping above. The rest are
 * returned as they are, so a read with no copies is unchanged.
 */
export function withSharedFiles<T>(list: T[], idOf: (x: T) => string, files: Map<string, SharedFileView[]>): T[] {
  if (files.size === 0) return list
  return list.map((x) => {
    const shared = files.get(idOf(x))
    return shared?.length ? { ...x, shared_files: shared } : x
  })
}
