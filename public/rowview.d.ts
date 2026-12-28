import type { AttentionBoard, AttentionEntry, AttentionItem, LiveSessionIds, Viewer } from './attention.js'

export interface RowOption { label: string; detail?: string; recommended?: boolean }

export interface RowItem {
  id: string
  project: string
  /** #701: the person whose ask it is; null or absent is the owner's */
  person?: string | null
  stream?: string
  agent?: string
  kind?: string
  title: string
  detail?: string
  next_step?: string
  status?: string
  session?: string | null
  options?: RowOption[] | null
  reply?: string | null
  reply_seen_at?: string | null
  reply_kind?: 'answer' | 'clarify' | 'decline' | null
  snoozed_until?: string | null
  /** issue #247 — the human set this ask aside with no return time. */
  pinned_at?: string | null
  /** issue #217 — who raised this ask, and the human's stop of its answer watcher. */
  action_agent?: string | null
  watch_stopped_at?: string | null
  watch_stopped_until?: string | null
  /** issue #704 — an item: when a watcher's contract was issued for it. */
  watch_issued_at?: string | null
  action_owner?: 'decision' | 'task' | 'approval' | null
  impact?: string
  next_after?: string
  updated_at?: string
  action_started_at?: string
  revision?: number
  created_at: string
}

export interface RowBoard { id: string; project: string; stream?: string; agent?: string; title: string; revision?: number }
export interface RowRow {
  id: string
  label: string
  note?: string
  next_step?: string
  options?: RowOption[] | null
  status?: string
  /** issue #37 — the human's answer on this row, and its delivery state. */
  annotation?: string | null
  annotation_seen_at?: string | null
  annotation_seen_by?: string | null
  /** issue #36 — the human's "I did my part" mark, and its own delivery state. */
  handled_at?: string | null
  handled_seen_at?: string | null
  handled_seen_by?: string | null
  snoozed_until?: string | null
  /** issue #247 — the human set this ask aside with no return time. */
  pinned_at?: string | null
  /** issue #217 — who raised this ask, and the human's stop of its answer watcher. */
  action_agent?: string | null
  watch_stopped_at?: string | null
  watch_stopped_until?: string | null
  /** issue #704 — a row: the action version a watcher's contract was issued for. */
  watch_issued_version?: number | null
  action_owner?: 'decision' | 'task' | 'approval' | null
  impact?: string
  next_after?: string
  created_at?: string
  updated_at?: string
  action_started_at?: string
  revision?: number
}

export type Liveness = 'waiting' | 'parked' | 'stale' | 'later'
/** issue #247 — why a deferred ask sits out of the queue. */
export type LaterReason = 'snoozed' | 'pinned'
export type Entry =
  | { kind: 'item'; item: RowItem; liveness: Liveness; later?: LaterReason }
  | { kind: 'row'; row: RowRow; board: RowBoard; liveness?: Liveness; later?: LaterReason }

export interface RowModel {
  kind: 'item' | 'row'
  id: string
  /** shared project: whose card or step it is, a person id; null is the hub's owner */
  person: string | null
  project: string
  stream: string
  agent: string
  title: string
  originalTitle: string
  headlineField: 'next-step' | 'title' | 'label'
  secondary: string
  liveness: string
  boardId: string | null
  boardTitle: string | null
  created_at: string | null
  askedAt: string | null
  snoozedUntil: string | null
  /** issue #247 — the deferred fold this ask sits in, or null outside one. */
  later: LaterReason | null
  pinnedAt: string | null
  /** issue #217 — when a Copilot asker's watcher stops waiting quietly, or null. */
  quietUntil: string | null
  ownerLabel: string
  actionCategory: 'decision' | 'task'
  changeKind: 'new' | 'changed' | null
  answered: boolean
  /** issue #36 — the human answered by DOING it rather than by writing. */
  handled: boolean
  handledAt: string | null
  handledPickedUp: boolean
  /** issue #37 — whether an agent has collected everything the human left, when, and which one. */
  pickedUp: boolean
  pickedUpAt: string | null
  pickedUpBy: string
  /** #787 All view: the Mac chip of the item, or of the row's plan; null for none */
  mac: string | null
  /** #787 All view: the record's Mac is greyed: what replaces its age (null: keep it) and why its actions are off */
  stale: { label: string; lastRead: string | null; reason: string } | null
}

export interface RowModelOpts {
  streams?: Map<string, number>
  agents?: Map<string, number>
  showProject?: boolean
  lastVisitAt?: string | null
  /** #787 All view: the Mac chip of an item, or of a row's plan (app.js chipsFor) */
  macChip?: ((record: RowItem | RowBoard) => string | null) | null
  /** #787 All view: a greyed Mac's record (app.js macGrey) */
  macGrey?: ((record: RowItem | RowBoard) => { label: string; lastRead: string | null; reason: string } | null) | null
}

export function secondaryLine(item: RowItem): string
export function streamCounts(entities: Array<{ project: string; stream?: string }>): Map<string, number>
export function agentCounts(entities: Array<{ project: string; agent?: string }>): Map<string, number>
export function rowModel(entry: Entry, opts?: RowModelOpts): RowModel
export const ASK_SORT_OPTIONS: ReadonlyArray<{
  value: 'priority' | 'newest' | 'oldest'
  label: string
}>
export type AskSortableEntry =
  | {
      kind: 'item'
      item: { id: string; created_at?: string; action_started_at?: string }
      liveness?: unknown
    }
  | {
      kind: 'row'
      row: { id: string; created_at?: string; action_started_at?: string }
      board?: unknown
      liveness?: unknown
    }
export function currentAskAt(entry: AskSortableEntry): string | null
export function sortNeedsYouByAsk<T extends AskSortableEntry>(
  entries: T[],
  mode: 'priority' | 'newest' | 'oldest',
): T[]
/** issue #247 — the Later section's order: snoozed soonest back first, then pinned oldest first. */
export function sortLaterEntries<T extends Entry>(entries: T[]): T[]
/** issue #247 — the Later header's breakdown, e.g. `2 pinned · 1 snoozed, next back in 2h`. */
export function laterBreakdown(entries: Entry[], nowMs: number): string
export function askTimeModel(askedAt: string | null, nowMs: number): {
  datetime: string
  exact: string
  text: string
  /** The short age the Inbox row shows: now, 10m, 3h, 2d. */
  short: string
  accessibleLabel: string
} | null
export function urgencyChip(model: RowModel, nowMs: number): { text: string; tone: string; rest?: true }
/** An age as the Dashboard lane and the Inbox row show it: now, 10m, 3h, 2d. */
export function shortAge(ms: number): string
export function relMs(ms: number): string
export const FRESH_MS: number
export const AGING_MS: number
export function freshnessTone(ageMs: number): 'fresh' | 'aging' | 'quiet'
export function needsYouEntries(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  extra?: AttentionEntry[],
  viewer?: Viewer,
): AttentionEntry[]
export function nextFront(order: readonly string[], frontId: string, place: readonly string[]): string | null
export function staleFoldLabel(n: number): string
export const SECONDARY_BUDGET: number
export function rowStarOption(model: RowModel, item: RowItem): RowOption | null
export function stagedLabel(staged: { label: string }): string
export function undoRefusal(item: RowItem, nowMs: number): string | null
export function handledUndoRefusal(row: RowRow, nowMs: number): string | null
/** Whether the session that raised this ask runs the answer watcher a stop talks about (Copilot CLI; opencode when a contract was issued for the ask). */
export function runsAnswerWatcher(ask: { action_agent?: string | null; action_version?: number; watch_issued_at?: string | null; watch_issued_version?: number | null } | null | undefined): boolean
export function rowPickup(row: RowRow): { pickedUp: boolean; pickedUpAt: string | null; pickedUpBy: string }
export function repliedEntries(items: RowItem[], nowMs: number, liveSessionIds: Set<string>, viewer?: Viewer): Entry[]
