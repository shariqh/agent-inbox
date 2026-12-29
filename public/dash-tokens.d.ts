import type { ActivityRow } from './timeline.js'
export type Tool = 'claude-code' | 'copilot' | 'opencode' | 'other'
export type Mode = 'hidden' | 'off' | 'counting' | 'uncounted' | 'ready'
export type Figure =
  | { kind: 'hidden' | 'off' | 'counting' | 'uncounted' | 'none' }
  | { kind: 'tokens'; in: number; out: number }

export interface AgentSpan {
  session?: string
  project?: string
  agent?: string
  started_at: string
  last_active_at?: string | null
  ended_at?: string | null
  effective_ended_at?: string | null
}

export interface ProjectTime { tools: Map<Tool, number>; chats: number }
export interface AgentTime { totalMs: number; byTool: Map<Tool, number>; byProject: Map<string, ProjectTime> }

export interface TimelineProject { in: number[]; out: number[]; uncounted: number }
export interface TimelinePart {
  startMs: number
  bucketMs: number
  buckets: number
  projects: Map<string, TimelineProject>
  chats: number
  counting: boolean
  uncounted: number
}
/** Claude Code's part, with Copilot's and OpenCode's beside it (#693 release 2), each null when the reply has none. */
export interface Timeline extends TimelinePart {
  parts: { copilot: TimelinePart | null; opencode: TimelinePart | null }
  /** #787 All: what the reply says of each Mac's tokens (readUsageMacs), set by public/dash-usage.js; null outside All. */
  macs?: UsageMac[] | null
}

/** #787 All: one Mac's part of the merged reply (src/all-usage.ts `UsageMac`). `away`: not asked (checking, offline or gone). */
export interface UsageMac {
  mac: string
  added: boolean
  why: null | 'update' | 'not_counted' | 'away'
  tokens: Record<string, number> | null
}

export interface Rect { left: number; top: number; right: number; bottom: number; width: number; height: number }

export const RANGE_KEYS: Map<number, string>
export const TOOL_LABELS: Record<Tool, string>
export function formatDuration(ms: number): string
export function toolOf(agent: unknown): Tool
export function agentTime(spans: readonly AgentSpan[] | null | undefined, startMs: number, endMs: number): AgentTime
/** design 5 Chart range: the three ranges the charts draw, with each one's bucket and bucket count. */
export interface ChartRange { ms: number; bucketMs: number; n: number }
export const CHART_RANGES: Readonly<Record<'24h' | '7d' | '30d', Readonly<ChartRange>>>
/** L3: a span cut to [startMs, endMs] (a live one runs to the end), or null when nothing is left. */
export function clipSpan(span: AgentSpan, startMs: number, endMs: number): { from: number; to: number } | null
/** spec 4.4: whole percentages adding to 100 by largest remainder; empty when the values add to nothing. */
export function shares(values: readonly number[]): number[]
export type ProjectBlock = { project: string; ms: number; share: number } | { others: number; ms: number; share: number }
/** F1: the by-project blocks, biggest first: six by name, a lone seventh by name, two or more folded into others. */
export function projectBlocks(byProject: Map<string, ProjectTime>, opts?: { max?: number }): ProjectBlock[]
/** F3: tokens per chart bucket, or null unless tokens are ready and the chart's bucket is a whole number of the reply's. */
export function tokenSeries(input: { mode: Mode | string; timeline: Timeline | null | undefined; byProject: Map<string, ProjectTime> | undefined; include?: (project: string) => boolean; chartBucketMs: number }): number[] | null
/** The context both series take: the activity rows (a held claim stays solid) and the listed sessions (null: all listed). */
export interface SeriesContext { rows?: readonly ActivityRow[]; listed?: ReadonlySet<string> | null }
/** L3: solid time in ms per bucket (bucket k starts at startMs + k * bucketMs), over one project's spans when `project` is set. */
export function agentTimeSeries(spans: readonly AgentSpan[] | null | undefined, startMs: number, endMs: number, bucketMs: number, project?: string | null, ctx?: SeriesContext): number[]
/** Design 5 Tiles: per bucket, the most distinct sessions with solid time at one moment. */
export function sessionsSeries(spans: readonly AgentSpan[] | null | undefined, startMs: number, endMs: number, bucketMs: number, ctx?: SeriesContext): number[]
export function readTimelineBody(body: unknown): Timeline | null
/** The reply's `usage_macs`, or null when it has none or one the page cannot trust. */
export function readUsageMacs(body: unknown): UsageMac[] | null
/** The sum's hover text in All: each Mac's tokens, over the projects `include` keeps. */
export function splitTitle(macs: readonly UsageMac[], include: (project: string) => boolean, labelOf: (mac: string) => string): string
/** A tools-line entry saying why a Mac is not in the sum, or null. */
export function studioToolLine(entry: UsageMac, label: string): { name: string; rest: string; joiner: string } | null
export function bucketSum(timeline: TimelinePart | null | undefined, project: string, fromMs?: number, toMs?: number): { in: number; out: number } | null
export function tokenMode(input: { owner: boolean; on: boolean; timeline: Timeline | null | undefined; failed: boolean }): Mode
export const COPILOT_BLOCK_WORDS: string
export function toolMode(tool: Tool | string, mode: Mode | string, timeline: Timeline | null | undefined): Mode | string
type FigureInput = { mode: Mode | string; timeline: Timeline | null | undefined; project: string; tools: Map<Tool | string, number> | undefined; fromMs?: number; toMs?: number; block?: boolean }
export function figuresFor(input: FigureInput): Map<Tool, Figure>
export function figureFor(input: FigureInput): Figure
/** `include`: which projects without time the figures may count (the card's lens); every project when left out. */
export function toolFigures(input: { mode: Mode | string; timeline: Timeline | null | undefined; byProject: Map<string, ProjectTime> | undefined; include?: (project: string) => boolean }): Map<Tool, Figure>
export function totalFigure(input: { mode: Mode | string; timeline: Timeline | null | undefined; byProject: Map<string, ProjectTime> | undefined; include?: (project: string) => boolean }): { figure: Figure | null; uncounted: number }
/** `mac` (#787, All): the Mac whose tokens the figure counts, named before them */
export function sumText(figure: Figure | null | undefined, opts?: { mac?: string | null }): string
/** One tools-line entry: `tool` is its key and `time` its duration words, empty when the tool has no time. */
export interface ToolLine { name: string; rest: string; joiner?: string; tool: string; time: string }
export function toolsLine(input: { byTool: Map<Tool | string, number> | undefined; figure: Figure | null | undefined; uncounted: number; mode: Mode | string; figures?: Map<Tool | string, Figure> }): ToolLine[]
export function laneTail(workMs: number, figure: Figure | null | undefined): string
export function laneSentence(input: { project: string; workMs: number; chats: number; tools: Map<Tool | string, number> | undefined; figure: Figure | null | undefined; figures?: Map<Tool | string, Figure> }): string
export function blockTip(input: { from: string; to: string; ms: number; figure: Figure | null | undefined; tools: Map<Tool | string, number> | undefined; figures?: Map<Tool | string, Figure> }): string
export function tipPlacement(input: { bar: Rect; card: Rect; tip: Pick<Rect, 'width' | 'height'>; pointerX: number; gap?: number; inset?: number; avoid?: readonly Rect[] }): { left: number; top: number }
