import type { Page } from './cdp.mjs'

export type ReadbackMode = 'strip'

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

export type ReadbackResult = { problems: string[]; mode: ReadbackMode; selector: string; items: number }

/** The in-page reader, sent as `(${fn})(window, selector)`; null when nothing matches `selector`. */
export function readStrip(win: Window & typeof globalThis, selector: string): Promise<StripRead | null>
/** The strip's problems, one line each, item by item and then over the whole strip; [] when it matches the routes. */
export function stripProblems(read: StripRead): string[]
/** Reads `mode` under `selector` in the page and reports its problems. */
export function readback(page: Page, mode: ReadbackMode, selector: string): Promise<ReadbackResult>
