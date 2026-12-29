// public/agent-figures.d.ts: the dot figure, the tool shapes and the tiles' and panel's painter (release 5, F5).
import type { AgentSpan, Mode, Timeline } from './dash-tokens.js'
import type { SessionCard } from './sessions.js'
import type { ActivityRow } from './timeline.js'

/** One piece of a dot figure: a run of glyphs as dots, a unit kept as text, or a space. */
export type DotPart =
  | { kind: 'dots'; width: number; circles: Array<[number, number]> }
  | { kind: 'unit'; text: string }
  | { kind: 'space' }

/** A figure's text (`label`, for the spoken copy) and its parts, left to right. */
export interface DotFigure {
  label: string
  parts: DotPart[]
}

/** Lays a figure such as "17h 5m" out as 5 by 7 dots; each circle's centre is in cells, in a box `width` by 7. */
export function dotFigure(text: string): DotFigure

/** A tool's mark as a path for `viewBox="0 0 12 12"`, or null for any other tool (drawn as a circle). */
export function toolShape(tool: string): string | null

/** What one paint of the tiles and the panel reads. */
export interface FiguresInput {
  range: '24h' | '7d' | '30d'
  nowMs: number
  /** the lens's history spans; null on a history error */
  spans: readonly AgentSpan[] | null
  error: boolean
  rows: readonly ActivityRow[]
  /** the lens's cards, for Sessions now */
  cards: readonly SessionCard[]
  /** tokenMode's answer */
  mode: Mode
  /** the usage reply as readTimelineBody gives it */
  timeline: Timeline | null
  include: (project: string) => boolean
  /** figureScope().place */
  place: string
  /** figureScope().phrase */
  phrase: string
  /** All, and the other Mac's tokens are not in (F7) */
  thisMacOnly: boolean
  /** splitTitle's text for the Tokens tile's title, in All */
  split: string | null
  /** studioToolLine's lines, drawn after the tools on the by-tool legend */
  extraLines: ReadonlyArray<{ name: string; rest: string; joiner: string }>
}

export interface AgentFigures {
  paint(input: FiguresInput): void
}

/** Paints the three tiles into `stats` (section#agentsStats) and the panel into `usage` (section#agentsUsage), patched in place. */
export function installAgentFigures(opts: {
  stats: HTMLElement
  usage: HTMLElement
  deps: { slotOf(project: string): string; openTokenSettings(): void }
}): AgentFigures
