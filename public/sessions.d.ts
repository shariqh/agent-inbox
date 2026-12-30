import type { AttentionEntry } from './attention.js'
import type { LaneActivity, LaneBoard, PlanBar, StepState } from './lanes.js'

export type SessionState = 'failed' | 'lost' | 'starting' | 'stopping' | 'working' | 'idle' | 'parked' | 'terminal' | 'ended' | 'dormant'
export type SessionPlace = 'main' | 'ended' | 'earlier' | 'dormant' | 'closed'
export type SessionLane = 'working' | 'quiet'

export interface SessionCard {
  /** `launch:<id>` or `session:<session>` */
  id: string
  /** the live session a Message goes to, if any */
  session: string | null
  /** every session id the card's asks can name */
  sessions: string[]
  row: LaneActivity | null
  launch: Record<string, any> | null
  status: { state: string; text: string; actions: string[] } | null
  project: string
  branch: string
  agent: string
  /** "Copilot", "Claude Code", or the agent name */
  host: string
  origin: 'started here' | 'terminal' | 'driven'
  /** the card's own state; asks never change it (dashboard lanes design §3.3) */
  base: SessionState
  /** the same as `base` */
  state: SessionState
  label: string
  /** the card's one line: the task (release 5's strip item and session page heading read it) */
  line: string
  text: string
  historical: boolean
  recency: string
  lastCallAt: string | null
  worktree: string | null
  /** the plan's bar: its counts, and its steps' states in step order (M16) */
  plan: (PlanBar & { states: StepState[] }) | null
  children: Array<{ name: string; doing: string; state: string }>
  trace: number[] | null
  /** the asks this card holds, in sortRail order: the Needs you lane shows them, the card counts them */
  asks: AttentionEntry[]
  /** this session's answers the agent has not picked up yet: shown in the panel, never counted */
  answered: Array<Record<string, any>>
  /** its plan rows held under the Undo line, or answered and not picked up yet: out of `asks`, still its card's */
  held: AttentionEntry[]
  place: SessionPlace
  activeAt: number
}

export function sessionCards(input: {
  activity: LaneActivity[] | null | undefined
  launches?: Array<Record<string, any>> | null
  boards?: LaneBoard[]
  attention?: AttentionEntry[]
  /** the frame's answered-awaiting-pickup entries (relay's `agent`) */
  answered?: Array<Record<string, any>>
  closed?: Iterable<string>
  nowMs: number
  /** #701: the reader a card's plan bar reads for */
  viewer?: import('./attention.js').Viewer
}): SessionCard[]
/** the lane a card is in: Working, Quiet, or null for a fold (dashboard lanes design §3.3, §3.4) */
export function laneOf(card: SessionCard): SessionLane | null
/** the main cards split into the two lanes, each in input order */
export function splitLanes(cards: SessionCard[]): { working: SessionCard[]; quiet: SessionCard[] }
/** the page head's Working and Quiet chips: the two lanes' sizes (dashboard lanes design §3.1) */
export function laneCounts(cards: SessionCard[]): { working: number; quiet: number }
/** one item of the strip (release 5, T3) */
export interface StripItem { key: string; project: string; doing: string; mac: string; lastCallAt: string | null; asking: boolean; working: boolean }
/** the strip's model: the Working cards and the asking Quiet cards, in card order, and the two counts (release 5, T3) */
export function stripModel(cards: SessionCard[]): { items: StripItem[]; working: number; quiet: number }
/** the card a session page key names: a card id, a live session, or a session a launch remembers (release 5) */
export function cardForKey(cards: SessionCard[], key: string | null | undefined): SessionCard | null
/** the card holding an ask, by the ask's id (release 5) */
export function cardForAsk(cards: SessionCard[], id: string): SessionCard | null
/** "Copilot", "Claude Code", or the agent name */
export function hostLabel(agent: string): string
/** the Working lane's project groups, each where its first card is */
export function groupCards(cards: SessionCard[]): Array<{ key: string; label: string; cards: SessionCard[] }>
export function messageHint(row: LaneActivity | null | undefined): string
