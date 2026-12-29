// public/timeline.d.ts: the lane function behind the launcher's agents picture (release 4, T2).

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
  agent: string
  doing: string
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

export function laneStretches(input: {
  spans: readonly Span[] | null | undefined
  sessions: Iterable<string>
  row?: ActivityRow | null
  nowMs: number
  windowMs?: number
}): Stretch[]

/** T4: the longest whole-word prefix of `text` that fits `widthPx` as `measure` reads it, with "…"; never fewer than `minWords` words (release 5). */
export function fitLabel(text: string, widthPx: number, measure: (text: string) => number, options?: { minWords?: number }): string
