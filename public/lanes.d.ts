import type { AttentionEntry, Viewer } from './attention.js'

export interface LaneActivity {
  session: string
  project: string
  stream?: string
  agent: string
  doing?: string
  detail?: string
  idle?: boolean
  children?: Array<{ name?: string; doing?: string }>
  started_at?: string
  updated_at?: string
  last_call_at?: string | null
  claim_until?: string
  calls?: number[]
  calls_at?: number
  [key: string]: unknown
}

export interface LaneBoard {
  id: string
  project: string
  stream?: string
  agent?: string
  title: string
  updated_at?: string
  session?: string | null
  progress?: { done: number; partial: number; countable: number; [key: string]: number }
  rows?: Array<Record<string, any>>
  [key: string]: unknown
}

export interface PlanBar {
  id: string
  title: string
  done: number
  countable: number
  /** #701: `others`, the steps another person sees to, only when there is one */
  segments: { done: number; partial: number; waiting: number; others?: number; todo: number }
}

export interface Lane {
  session: string
  project: string
  branch: string
  agent: string
  doing: string
  detail: string
  lastCallAt: string
  sinceMs: number
  quiet: boolean
  children: Array<{ name: string; doing: string }>
  plan: PlanBar | null
  /** MCP calls a minute over the last 30 minutes, oldest first (#306) */
  trace: number[]
  asks: AttentionEntry[]
  /** the lane's oldest ask, while any waits on the human */
  waiting: { entry: AttentionEntry; ms: number } | null
}

export const QUIET_MS: number
export function isWorking(row: LaneActivity, nowMs: number): boolean
export function linkedPlan<B extends LaneBoard>(row: LaneActivity, boards: B[], working?: Set<string>): B | null
export const TRACE_MINUTES: number
export function callTrace(row: LaneActivity, nowMs: number): number[]
export function tracePath(trace: number[]): string
export function planBar(board: LaneBoard, nowMs: number, viewer?: Viewer): PlanBar
/** UX pass, slice 3: one vocabulary for a step's state (done, in progress, needs you, to do). */
/** #701: `others`, a step another person sees to, waiting on them, for the reader. */
/** `na`, a not-needed step (drawn in place, never counted), and `missing`, a step of its own state. */
export type StepState = 'done' | 'progress' | 'needs' | 'todo' | 'others' | 'na' | 'missing'
export interface StepCounts { done: number; progress: number; needs: number; todo: number; na: number; missing: number; others?: number }
export function planStepStates(
  plan: { status?: string; project?: string; rows?: Array<Record<string, any>> },
  nowMs: number,
  viewer?: Viewer,
): { states: StepState[]; counts: StepCounts; waitingOn?: Array<string | null> }
export function planSegments(
  states: StepState[],
  maxPerStep: number,
): { runs: boolean; segments: Array<{ state: StepState; grow: number }> }
export function planBarLabel(counts: StepCounts, names?: string[]): string
export function buildLanes(input: {
  activity: LaneActivity[]
  boards: LaneBoard[]
  asks: AttentionEntry[]
  nowMs: number
  viewer?: Viewer
}): { lanes: Lane[]; idle: number }
export function pinLaneOrder(previous: string[], lanes: Array<{ session: string }>): string[]
export function sessionFocus(lane: Lane, input: { items?: any[]; boards?: any[]; outcomes?: any[] }): {
  board: any | null
  source: any | null
  outcomes: any[]
}
