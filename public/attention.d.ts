export type Liveness = 'waiting' | 'parked' | 'stale' | 'later'

export interface AttentionItem {
  id: string
  project: string
  /** #787: the Mac that holds it in All ('this' or a hub's 8-hex id); absent outside All */
  mac?: string
  kind?: string
  /** 'open' | 'resolved' | 'dismissed'; absent is treated as open */
  status?: string
  reply?: string | null
  reply_kind?: 'answer' | 'clarify' | 'decline' | null
  session?: string | null
  snoozed_until?: string | null
  /** issue #247 — the human set this ask aside with no return time. */
  pinned_at?: string | null
  created_at: string
  title?: string
  detail?: string
  next_step?: string
  action_owner?: 'decision' | 'task' | 'approval' | null
  /** issue #612 — 1 on a `done` item the server stored as a hand-off. */
  handoff?: number | null
  impact?: string
  next_after?: string
  reply_seen_at?: string | null
  updated_at?: string
  /** #701: the person whose agent asked; null or absent is the owner. */
  person?: string | null
  /** U1: set by the page while the ask is held under the Undo line; never from the server */
  onHold?: boolean
}

export interface AttentionRow {
  id: string
  label?: string
  status: string
  annotation: string | null
  annotation_kind?: 'answer' | 'clarify' | 'decline' | null
  annotation_unseen: boolean
  /** issue #37 — when the annotation was handed to an agent, and to which one. */
  annotation_seen_at?: string | null
  annotation_seen_by?: string | null
  /** issue #36 — the human's "I did my part" mark, and its own delivery stamps. */
  handled_at?: string | null
  handled_seen_at?: string | null
  handled_seen_by?: string | null
  snoozed_until?: string | null
  /** issue #247 — the human set this row's current action aside with no return time. */
  pinned_at?: string | null
  note?: string
  next_step?: string
  action_owner?: 'decision' | 'task' | 'approval' | null
  impact?: string
  next_after?: string
  options?: Array<{ label: string; detail?: string; recommended?: boolean }> | null
  created_at?: string
  action_started_at?: string
  updated_at?: string
  revision?: number
  /** #701: the person whose step it is; null or absent is the owner. */
  person?: string | null
  /** U1: set by the page while the ask is held under the Undo line; never from the server */
  onHold?: boolean
}

export interface AttentionBoard {
  id: string
  project: string
  /** #787: the Mac that holds it in All ('this' or a hub's 8-hex id); absent outside All */
  mac?: string
  title?: string
  revision?: number
  rows: AttentionRow[]
}

export type AttentionEntry =
  | { kind: 'item'; item: AttentionItem; liveness: Liveness }
  | { kind: 'row'; row: AttentionRow; board: AttentionBoard }

/** Why a deferred ask sits in Later (#247). A pin wins when both are set. */
export type LaterReason = 'snoozed' | 'pinned'

export type LaterEntry =
  | { kind: 'item'; item: AttentionItem; liveness: 'later'; later: LaterReason }
  | { kind: 'row'; row: AttentionRow; board: AttentionBoard; liveness: 'later'; later: LaterReason }

export interface StaleEntry {
  kind: 'item'
  item: AttentionItem
  liveness: 'stale'
}

export type LiveSessionIds = Set<string> | readonly string[]

/**
 * #701: who reads this Inbox: the owner (`guest` false), or a guest with its own person (`self`,
 * null while the hub has not said) and the projects where its agents are on. Null or undefined:
 * every ask counts, as before shared projects.
 */
export interface AttentionViewer {
  guest: boolean
  self?: string | null
  agents?: readonly string[]
}
export type Viewer = AttentionViewer | null | undefined

/** #701: whether `person` (null: the owner) is the reader's own. */
export function isViewerPerson(viewer: Viewer, person: string | null | undefined): boolean
/** #701: whether an ask of `project` counts for the reader (every ask, with no reader). */
export function countsForReader(viewer: Viewer, ask: { action_owner?: string | null; person?: string | null } | null | undefined, project: string): boolean
/** #701: an approval only another person may give. */
export function isOthersApproval(viewer: Viewer, ask: { action_owner?: string | null; person?: string | null } | null | undefined): boolean

export const STALE_MS: number
export const ESCALATE_MS: number
export const NOTE_AGE_MS: number

export function classifyLiveness(item: AttentionItem, nowMs: number, liveSessionIds: LiveSessionIds): Liveness
export function isAskingQuestion(item: AttentionItem, nowMs?: number): boolean
/** issue #612 — an open `done` item stored as a hand-off: an ask until acknowledged. */
export function isOpenHandoff(item: AttentionItem): boolean
export function isWaitingAsk(entity: AttentionItem | AttentionRow, kind: 'item' | 'row'): boolean
/** An open unanswered question or an open hand-off, not deferred: still asking. */
export function isAskingItem(item: AttentionItem, nowMs?: number): boolean
export function isBlockedRowAttention(row: AttentionRow, nowMs?: number): boolean
/** #247: why an unanswered ask sits in Later rather than in attention, or null. */
export function laterReason(entity: { pinned_at?: string | null; snoozed_until?: string | null }, nowMs?: number): 'pinned' | 'snoozed' | null
/** issue #36 — the human answered it in words, or went and did it. Either ends their part. */
export function humanActedOnRow(row: AttentionRow): boolean
/** A closed set: project names, as a Set (browser) or a plain array (JSON). */
export type ClosedProjects = Set<string> | readonly string[]

/** Blocked rows carrying the human's answer — the relabeled half of #36/#37. */
export function awaitingAgentRows(
  boards: AttentionBoard[] | undefined,
  closedProjects?: ClosedProjects,
  viewer?: Viewer,
): Array<{ kind: 'row'; row: AttentionRow; board: AttentionBoard }>

export function attentionEntries(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  closedProjects?: ClosedProjects,
  viewer?: Viewer,
): AttentionEntry[]
export function staleEntries(
  items: AttentionItem[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  viewer?: Viewer,
): StaleEntry[]
/** #701: unanswered asks another person sees to, for this reader; none with no reader. */
export function othersEntries(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  closedProjects?: ClosedProjects,
  viewer?: Viewer,
): AttentionEntry[]
/** Unanswered asks the human snoozed or pinned for later, each tagged with its reason (#247). */
export function laterEntries(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  closedProjects?: ClosedProjects,
  viewer?: Viewer,
): LaterEntry[]
export function attentionCount(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  closedProjects?: ClosedProjects,
  viewer?: Viewer,
): number
export function countsByProject(
  items: AttentionItem[],
  boards: AttentionBoard[],
  nowMs: number,
  liveSessionIds: LiveSessionIds,
  viewer?: Viewer,
): Map<string, { total: number; escalated: number }>
export function sortNeedsYou(entries: AttentionEntry[], nowMs: number): AttentionEntry[]
/** #303: the Dashboard rail's order — waiting asks first, then Needs-you order. Never changes membership. */
export function sortRail(entries: AttentionEntry[], nowMs: number): AttentionEntry[]
