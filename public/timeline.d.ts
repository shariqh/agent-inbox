// public/timeline.d.ts: the lane function behind the launcher's agents picture (release 4, T2) and the timeline's
// model and words (release 5).
import type { SessionCard } from './sessions.js'

/** A span as `activityHistory.spans` holds it; times are ISO strings or null. */
export interface Span {
  id?: number | string
  session: string
  project?: string | null
  stream?: string | null
  agent?: string | null
  doing?: string | null
  started_at: string
  last_active_at?: string | null
  ended_at?: string | null
  effective_ended_at?: string | null
}

/** An activity row as `activity` holds it; only these two times are read. */
export interface ActivityRow {
  session: string
  host_tool_at?: string | null
  claim_until?: string | null
  [key: string]: unknown
}

export interface Stretch {
  /** `${session}@${started_at}` */
  claim: string
  session: string
  kind: 'solid' | 'quiet'
  /** Epoch ms. */
  from: number
  /** Epoch ms. */
  to: number
  /** The span started before the window. */
  cut: boolean
  /** The stretch ends at now on an open span. */
  live: boolean
  span: Span
}

/** A claim's ends by the one solid rule (release 5, L2), in epoch ms. */
export interface ClaimEnds {
  startMs: number
  solidEndMs: number
  tailEndMs: number
  live: boolean
  held: boolean
}

/** One pill of a lane (release 5). `from`, `solidTo` and `to` are clipped to the window; the claim times are not. */
export interface Pill {
  /** `${claim}:${n}`, n counting the claim's pills from 0. */
  key: string
  claim: string
  session: string
  /** Null at run time when the span has no agent. */
  agent: string | null
  /** Null at run time when the span has no task. */
  doing: string | null
  from: number
  solidTo: number
  to: number
  claimStart: number
  claimEnd: number
  claimSolidEnd: number
  live: boolean
  held: boolean
  cut: boolean
}

export interface ClaimContext {
  nowMs: number
  row?: ActivityRow | null
  /** False for a session no longer listed: its open claim is never live. Default true. */
  listed?: boolean
}

/** The timeline's window, 30 minutes in ms. */
export const WINDOW_MS: number

/** 3 minutes for Claude Code and Copilot, 10 for any other agent. */
export function graceMs(agent: string | null | undefined): number

/** The server's rule: running unless `state` starts with an ending word. */
export function childIsRunning(child: { name?: string; doing?: string | null; state?: string | null } | null | undefined): boolean

/** Null when `started_at` does not parse. */
export function claimEnds(span: Span, ctx: ClaimContext): ClaimEnds | null

/** The claim's solid piece, unclipped, or nothing. */
export function solidSegments(span: Span, ctx: ClaimContext): Array<{ from: number; to: number }>

export function buildLane(
  spans: readonly Span[],
  opts: { nowMs: number; windowMs?: number; rows?: readonly ActivityRow[]; listed?: (session: string) => boolean },
): Pill[]

/** A card as the timeline reads it: a session card, and whether its turn runs with its task not reported. */
export type TimelineCard = SessionCard & { unreported?: boolean }

/** An item as the timeline reads it: done notes, asks and answers. */
export interface TimelineItem {
  id: string
  kind?: string
  title?: string
  session?: string | null
  agent?: string | null
  created_at: string
  status?: string
  reply?: string | null
  replied_at?: string | null
  handoff?: number | null
  [key: string]: unknown
}

/** A message to a session, as `lastData.messages` holds it. */
export interface TimelineMessage {
  id: string
  session: string
  text?: string
  status?: string
  created_at: string
  delivered_at?: string | null
  [key: string]: unknown
}

/** What `buildTimeline` reads (release 5). */
export interface TimelineInput {
  view: 'agents' | 'session' | 'home'
  nowMs: number
  /** The lens's history spans; null when history has not been read or failed. */
  spans: readonly Span[] | null
  historyError?: boolean
  /** The lens's cards (Agents), or the page's one card (session). */
  cards: readonly TimelineCard[]
  rows: readonly ActivityRow[]
  items: readonly TimelineItem[]
  messages: { open?: readonly TimelineMessage[]; closed?: readonly TimelineMessage[] } | null
  /** L14: always null in release 5. */
  frontSession?: string | null
  /** L13 */
  guest?: boolean
  /** "studio" in All; null for this Mac. */
  macName?: (record: object) => string | null
  /** The All view is on. */
  all?: boolean
  /** V2: true for a record of an offline Mac. */
  grey?: (record: object) => boolean
  /** V2: false for a session of an offline Mac. */
  countable?: (card: TimelineCard) => boolean
  /** The last paint's lane order, as lane keys. */
  order?: readonly string[]
  /** Release 6, home view only: the key of the lane that carried the live line at the last paint. */
  live?: string | null
}

/** How a past claim ended: a done note or an ask within a minute of its end. */
export interface PillEnding {
  kind: 'done' | 'question'
  title: string
  at: number
}

/** A pill of a timeline lane. */
export interface LanePill extends Pill {
  /** The pill's task, "" when the span has none. */
  label: string
  ending: PillEnding | null
  /** Its claim is the session's latest. */
  newest: boolean
  /** L4: the newest claim of a row with a hook stamp. */
  orToolUse: boolean
  /** "Task not reported" (R23). */
  unreported?: boolean
}

/** An open ask, from max(asked, window start) to now. */
export interface Rail {
  /** The item's id, or `row:<id>` for a board row. */
  ask: string
  title: string
  askedAt: number
  from: number
  to: number
}

export type Mark =
  | { mark: 'done'; id: string; at: number; title: string }
  | { mark: 'answer'; id: string; from: number; at: number; title: string; reply: string; place: 'under' | 'gap' }
  | { mark: 'message'; id: string; at: number; text: string }

export interface LaneMessage {
  id: string
  at: number
  deliveredAt: number | null
  /** Whether the message is still open; one closed before pickup waits on nothing. */
  open: boolean
  text: string
}

export interface TimelineLane {
  /** The card's id, or `span:<session>` for a session with no card. */
  key: string
  /** Null for a launch card with no session. */
  session: string | null
  sessions: string[]
  project: string
  branch: string
  state: 'working' | 'waiting' | 'quiet'
  /** "garden · main", then " · studio" in All. */
  who: string
  mac: string | null
  machine: string | null
  grey: boolean
  front: boolean
  helpers: number
  turn: string | null
  /** The live line, on the first working lane only. */
  live: { sentence: string; words: string } | null
  /** Release 6, home view only: the lane is 6 px taller while its session has an open, held or answered ask (H3). */
  tall?: boolean
  /** Release 6, home view only: a quiet lane whose card holds an answer not picked up yet, or a held ask, stays in the active band. */
  held?: boolean
  /** The lane's session has an ask held under the Undo line (an item, or its card's plan row), or its card a plan row answered and not picked up yet. */
  holding: boolean
  /** The waiting line, on a waiting lane; none in the home view. */
  wait: { text: string; since: string } | null
  lastTask: string
  row: ActivityRow | null
  pills: LanePill[]
  rails: Rail[]
  marks: Mark[]
  /** Messages created in the window; none for a guest. */
  messages: LaneMessage[]
}

export interface TimelineModel {
  view: 'agents' | 'session' | 'home'
  startMs: number
  endMs: number
  all: boolean
  error: boolean
  empty: boolean
  lanes: TimelineLane[]
  quiet: Array<{ session: string | null; project: string }>
  quietWord: string
  /** The minute and the records; the painter redraws when it changes (L11). */
  key: string
}

export interface LogRow {
  kind: 'ask' | 'solid' | 'tail' | 'answer' | 'done' | 'message' | 'empty'
  label: string
  time: string
  length: string
  at: number
}

export interface HoverCard {
  dot: 'working' | 'quiet' | 'waits' | 'done' | 'answer' | 'message'
  title: string
  kind: string
  lines: string[]
  time: string
  place: string
}

/** L6: the Mac's own hour and minute. */
export function clockTime(ms: number): string

/** Design 5: the live line's turn and last sign of life. */
export function liveWords(row: ActivityRow | null | undefined, nowMs: number): { turn: string | null; last: string | null }

export function buildTimeline(input: TimelineInput): TimelineModel

/** The lane's solid time in the window, "Task not reported" left out. */
export function solidMs(lane: TimelineLane | null | undefined): number

/** The session page's log, newest first. */
export function sessionLog(lane: TimelineLane, ctx: { nowMs: number; guest?: boolean }): LogRow[]

/** Null when the target's key is not on the lane. */
export function hoverCard(
  target: { kind: 'pill' | 'tail' | 'rail' | 'mark'; key: string },
  lane: TimelineLane,
  ctx: { nowMs: number; guest?: boolean; macLabel?: string },
): HoverCard | null

/** K6: the one description for the timeline's role="img". */
export function describeTimeline(model: TimelineModel): string

/** What `paintTimeline` needs from the page (release 5). */
export interface TimelineDeps {
  /** The project's colour slot, "1" to "6" or "stone". */
  slotOf(project: string): string
  /** The tool's svg path, or null for a circle (F3). */
  toolShape(tool: string): string | null
  /** A text's width in px; without it the painter measures with a hidden `span.tl-measure` in the host. */
  measure?(text: string): number
  /** L13: the page is a guest's. Default false. */
  guest?: boolean
  /** The hover card's place for this Mac. Default "This Mac". */
  macLabel?: string
  /** Release 6: the head's title, default "Last 30 minutes". */
  title?: string
  /** Release 6: an element appended to the head after the title when the head is built. */
  headExtra?: Element
  /** Release 6: the quiet words become a button that calls this. */
  onQuiet?: () => void
}

/** What the hover card must keep clear of (spec 4.3), in px from the top of the window. */
export interface HoverDeps {
  /** The bottom of what the card must not cover above its target. */
  avoid(): number
  /** The top of the strip; the card's bottom stays 8 px above it. */
  floor(): number
}

/** LP "Pill label": the label cut at a whole word for a pill `widthPx` wide, or null for none. */
export function pillLabel(text: string, widthPx: number, measure: (text: string) => number): string | null

/** L1, L11: paints the model into its host, patched in place by key; the same key writes nothing. */
export function paintTimeline(host: HTMLElement, model: TimelineModel, deps: TimelineDeps): void

/** Spec 4.3: one hover card per host, shown for a mouse over a pill, a tail, a rail or a mark. */
export function installTimelineHover(host: HTMLElement, deps: HoverDeps): void

export function laneStretches(input: {
  spans: readonly Span[] | null | undefined
  sessions: Iterable<string>
  row?: ActivityRow | null
  nowMs: number
  windowMs?: number
}): Stretch[]

/** T4: the longest whole-word prefix of `text` that fits `widthPx` as `measure` reads it, with "…"; never fewer than `minWords` words (release 5). */
export function fitLabel(text: string, widthPx: number, measure: (text: string) => number, options?: { minWords?: number }): string

// ── Release 6: Home's timeline (H2-H4)
/** H4: the band's height in px. */
export declare const BAND_H: 74
/** H2-H4: the rows' heights in px; the stage under the ask is arithmetic on these. */
export declare const HOME_ROWS: Readonly<{ full: 26; tight: 24; tall: 6; live: 20; head: 36; headTight: 30; line: 24; empty: 26; axis: 20; lineNarrow: 36 }>
export type HomeStage = 'full' | 'tight' | 'line' | 'gone'
export interface HomeStagePick { stage: HomeStage; band: boolean; live: boolean }
export interface HomeLane { state: 'working' | 'waiting' | 'quiet'; tall?: boolean; held?: boolean; live?: unknown }
/** H3: Tight folds the lanes that neither work nor wait. */
export declare function foldTight<L extends HomeLane>(lanes: L[]): { shown: L[]; folded: L[] }
/** H2-H4: the height a stage takes; `narrow` is the window at 1180 or narrower. */
export declare function homeTimelineHeight(input: { lanes: HomeLane[]; stage: HomeStage; band: boolean; live: boolean; narrow?: boolean }): number
/** H2: the first stage that fits `room` wins; a paint (`loosen` false) never picks a looser stage than `previous`. */
export declare function pickHomeStage(input: { room: number; lanes: HomeLane[]; width: number; calm: boolean; canBand: boolean; previous?: HomeStagePick | null; loosen?: boolean }): HomeStagePick
/** LP: the one-line form; lanes that don't fit give way, the last working lane first and waiting lanes last. */
export declare function lineForm<L extends HomeLane>(lanes: L[], budget: number): { shown: L[]; moreWorking: number; quiet: number }
export interface HourBand { startMs: number; endMs: number; hours: { ms: number; parts: { project: string | null; ms: number }[] }[]; sum: number; max: number }
/** LP: the last 24 hours, one column an hour, each project's share stacked; `sum` is the band's figure (P5). */
export declare function hourBand(spans: readonly Span[] | null, nowMs: number, project?: string | null, ctx?: { rows?: readonly ActivityRow[]; listed?: Set<string> | null }): HourBand
export declare const HOME_GAP: Readonly<{ wide: 32; narrow: 12 }>
/** H2, U9: the room under the ask for the timeline: Home's room less row 1 and the gap. */
export declare function homeTimelineRoom(viewportHeight: number, parts: { listTop: number; slot: number; undo: number; compact: number; foot: number; endPad: number; askHeight: number; gap: number }): number
/** T18: the lanes the one-line form has room for, from the window's width. */
export declare function homeLineBudget(windowWidth: number): number
export interface HomeTimelineDeps {
  host: HTMLElement
  slotOf(project: string): string
  toolShape(tool: string): string | null
  measure?(text: string): number
  /** The last 24 hours for the minute `nowMs`, or null when history is not ready. */
  band(nowMs: number): HourBand | null
  /** The lane key of the session that asked `askId`, or null. */
  laneOfAsk(askId: string, model: TimelineModel): string | null
  onQuiet(): void
  /** The room under the ask, in px. */
  room(): number
  width(): number
  calm(): boolean
  canBand(): boolean
  /** The hover card's words for a guest (spec 4.3); default false. */
  guest?(): boolean
  /** The hover card's place for a lane whose row names none; default "This Mac". */
  macLabel?(): string
}
/** Release 6 (H1): Home's timeline, built once and painted in place; a paint never loosens the stage, only refit() does (T24). */
export declare function installHomeTimeline(deps: HomeTimelineDeps): { element(): HTMLElement; paint(model: TimelineModel): void; setFront(askId: string | null): void; refit(): void }
