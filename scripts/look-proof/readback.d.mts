import type { Page } from './cdp.mjs'

export type ReadbackMode = 'strip' | 'pills' | 'rails' | 'figures'

export type Box = { x: number; y: number; width: number; height: number }

/** What readStrip reads in the page: the routes' keys, the strip's box, its count, its "+N working" and its items. */
export type StripRead = {
  /** Every /api/activity row's `session`. */
  sessions: string[]
  /** Every /api/launches launch as `launch:<id>`; read only while a launch item is drawn, else empty. */
  launches: string[]
  slot: Box
  /** The text of `#sessionsIndicator .si-k`, the working figure. */
  count: string
  more: { hidden: boolean; text: string }
  items: Array<{ key: string; asking: boolean; working: boolean; hidden: boolean; mark: boolean; box: Box }>
}

/** What readPills reads: the timeline's now and window, the window's spans from history, and each pill. */
export type PillRead = {
  now: number
  win: number
  spans: Array<{ session: string; started_at: string; ended_at: string | null; effective_ended_at: string | null }>
  /** `key` is `data-span` (`<session>@<started_at>:<n>`, or `unreported:<session>`); `row` its row's `data-lane`. */
  pills: Array<{ key: string; row: string | null; from: number; solidTo: number; to: number; box: Box; track: Box }>
}

/** What readRails reads: the timeline's now and window, the lanes drawn, the open asks and each rail. */
export type RailRead = {
  now: number
  win: number
  lanes: Array<string | null>
  /** Open questions with no reply and not a hook's, and (while a row rail is drawn) blocked rows as `row:<id>`. */
  asks: Array<{ id: string; session: string; created_at: string }>
  rails: Array<{ ask: string | null; row: string | null; from: number; box: Box; track: Box }>
}

/** One Agents tile as readFigures reads it. */
export type FigureTile = {
  figure: string | null
  range: string | null
  endMs: number | null
  /** The time tile's `data-ms`; null on a history error and on the other tiles. */
  ms: number | null
  /** The figure's words for a screen reader. */
  said: string
  word: string
  /** The chart's `data-sum`; null while the chart is hidden or has none. */
  sum: number | null
  tokensIn?: string | null
}

/** What readFigures reads: the checked range, each tile, history's claim time over the time tile's range, the panel. */
export type FigureRead = {
  checked: string | null
  tiles: FigureTile[]
  history: number | null
  blocks: Array<{ share: number; ms: number }>
  tools: Array<{ ms: number }>
}

export type ReadbackResult = {
  problems: string[]
  mode: ReadbackMode
  selector: string
  items: number
  /** Mode rails, when something was read: each rail's length in px and in minutes to the timeline's now (ruling C106). */
  rails?: Array<{ ask: string | null; px: number; minutes: number }>
}

/** The in-page reader, sent as `(${fn})(window, selector)`; null when nothing matches `selector`. */
export function readStrip(win: Window & typeof globalThis, selector: string): Promise<StripRead | null>
/** The strip's problems, one line each, item by item and then over the whole strip; [] when it matches the routes. */
export function stripProblems(read: StripRead): string[]
export function readPills(win: Window & typeof globalThis, selector: string): Promise<PillRead | null>
export function pillProblems(read: PillRead): string[]
export function readRails(win: Window & typeof globalThis, selector: string): Promise<RailRead | null>
export function railProblems(read: RailRead): string[]
export function readFigures(win: Window & typeof globalThis, selector: string): Promise<FigureRead | null>
export function figureProblems(read: FigureRead): string[]
/** Reads `mode` under `selector` (the mode's own when none is given) in the page and reports its problems. */
export function readback(page: Page, mode: ReadbackMode, selector?: string): Promise<ReadbackResult>
