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

export function laneStretches(input: {
  spans: readonly Span[] | null | undefined
  sessions: Iterable<string>
  row?: ActivityRow | null
  nowMs: number
  windowMs?: number
}): Stretch[]

/** T4: the longest whole-word prefix of `text` that fits `widthPx` as `measure` reads it, with "…"; never fewer than `minWords` words (release 5). */
export function fitLabel(text: string, widthPx: number, measure: (text: string) => number, options?: { minWords?: number }): string
