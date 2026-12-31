import type { Page } from './cdp.mjs'
import type { Check, Combo, Step, Theme, View } from './cases.mjs'
import type { Palette } from './measure.mjs'

export type RunOptions = {
  mode: 'run' | 'attach'
  /** Resolved; never inside the repository. */
  out: string
  /** Absolute case files. */
  cases: string[]
  views?: View[]
  themes?: Theme[]
  sizes?: Array<[number, number]>
  chrome: string
  /** Attach mode only: the DevTools port, the viewer's port and its database. */
  attach?: number
  viewerPort?: number
  db?: string
  /** Run mode only, and present only with --forced: forced colours emulated, overlap and clip alone, output in <out>/forced. */
  forced?: true
}

export type StepResult = {
  /** 1-based within its list; a still step's `during` steps count from 1 again. */
  index: number
  do: string
  ok: boolean
  problems: string[]
  /** A measure step's samples it could not measure; reportOf lifts them into the report's `unmeasured`. */
  unmeasured?: Array<{ path: string; text?: string; reason: string }>
  during?: StepResult[]
  [measured: string]: unknown
}

export type ComboResult = { id: string; gutter: number | null; steps: StepResult[]; error?: string }

export type Report = {
  tool: 'look-proof'
  commit: string
  runRoot: string
  ok: boolean
  combos: Array<{ id: string; ok: boolean; gutter: number | null; steps: StepResult[]; error?: string }>
  unmeasured: Array<{ combo: string; step: number; path: string; text?: string; reason: string }>
  pids: number[]
  /** What the clean-up left alone: each recorded pid found alive with another command, as the tool said on stderr. */
  cleanup: string[]
}

/**
 * `ok` only when the press landed and its click was trusted; an untrusted landing has its own problem sentence.
 * `rebuilt` is there, and true, only when the click landed on the selector's first match because the page had built
 * the marked node again; it is a record, not a problem.
 */
export type PressStepResult = { ok: boolean; problems: string[]; landed: boolean; trusted: boolean; hit: boolean; target: string | null; rebuilt?: true }

/** `ok` only when the pointer is on the element's centre and the page says it is `:hover`; a missing element is not moved to, a covered one is. */
export type HoverStepResult = { ok: boolean; problems: string[]; hit: boolean; hovered: boolean }

/**
 * `ok` only when the wheel moved the scroller's `scrollTop`. `scroller` is `document` or a path of up to four
 * segments, as a control's; `before` is its `scrollTop` at the aim, `after` where it settled (null when it was not read).
 */
export type ScrollStepResult = { ok: boolean; problems: string[]; hit: boolean; scroller: string | null; before: number | null; after: number | null }

/** What a step handler gets. `hovering` is the selector the real pointer was last moved to, or null after a press or a scroll. */
export type StepContext = {
  page: Page
  marker: string
  combo: Combo
  refs: Record<string, string>
  seeder: unknown
  out: string
  hovering: string | null
  /** The design's colour families in a theme, from design/look-tokens.json (paletteReader). */
  palette: (theme: Theme) => Palette
}

export function parseRunArgs(argv: string[]): RunOptions
/** A forced run's checks: `overlap` and `clip`, in their order. */
export function clipAndOverlap(checks: readonly Check[]): Check[]
/** The combination a forced run runs in place of `combo`: `-forced` ends its id, and `forced` is true. */
export function forcedTwin(combo: Combo): Combo
/** Where a run writes its pictures and report.json: `<out>/forced` in a forced run, else `out`. */
export function outDirOf(o: RunOptions): string
/** Forced colours with the theme in a forced run; else the theme for a page case alone; else nothing. */
export function emulateMedia(page: Page, combo: Combo): Promise<void>
export function pickViewerPage(list: unknown, viewerPort: number): { id: string; webSocketDebuggerUrl: string } | undefined
export function pressStep(page: Page, selector: string): Promise<PressStepResult>
export function hoverStep(page: Page, selector: string): Promise<HoverStepResult>
/** One real mouse wheel of `dy` CSS px (down when positive) at the centre of the element's part in the window, then the pointer at rest. */
export function scrollStep(page: Page, selector: string, dy: number): Promise<ScrollStepResult>
/** The hub strip's height in CSS px, taken off the window by fit in other-mac and guest. */
export const HUB_INSET: number
/** The step handlers by `do`, exported for tests only. */
export const STEPS: Readonly<Record<string, (step: Step, ctx: StepContext) => Promise<{ problems: string[]; [measured: string]: unknown }>>>
/** The seeded ids an /api/items answer (needsYou and notes by project, and done) does not list, in order. */
export function unseenItems(ids: readonly string[], answer: unknown): string[]
/** Attach mode, after seeding: rejects with UnsafeRunError unless the viewer on `viewerPort` lists every seeded id. */
export function confirmSeeded(viewerPort: number, ids: readonly string[]): Promise<void>
/** studio's version from /api/version through the proxy; throws when the answer has no string `current`. */
export function hubVersion(proxyPort: number): Promise<string>
/** The problems of a measure step that measured nothing; [] when it measured something for every check it asked. */
export function emptyMeasure(o: {
  scope: string
  checks: string[]
  /** How many elements the scope matches. */
  scoped: number
  texts: number
  unmeasuredTexts: number
  controls: number
  /** Only when the case declares marks. */
  marks?: number
  unmeasuredMarks?: number
  /** How many colour samples a colours check found, and how many of them it could not read. */
  colours?: number
  unmeasuredColours?: number
}): string[]
/** Each theme's palette from a token file, read on the first call only; the same object for the same theme. */
export function paletteReader(file: string): (theme: Theme) => Palette
export function reportOf(results: ComboResult[], meta: { commit: string; runRoot: string; pids: number[]; cleanup?: string[] }): Report
/** `surfaces [--write]`: prints the Markdown of the tests that pin each surface, or writes it to design/one-at-a-time/tests-by-surface.md. */
export function surfacesCommand(argv: string[], print?: (text: string) => void): void
export function main(argv: string[]): Promise<void>
/** The recorder's poll count, or -1 unless the document ran the start-up source stamped with `marker`. */
export function pollsIn(win: object, marker: string): number
/**
 * Waits until the page's first round has ended: the second read of /api/items has started (the first within `firstMs`, the second
 * within `roundMs` more), then two frames. Null when it has; else the problem that names the deadline that passed.
 */
export function firstPaint(page: Page, marker: string, firstMs?: number, roundMs?: number): Promise<string | null>
/** What every new document in the tab runs first; it stamps `marker` on each document on `origin`, and runs `desk` (deskBridge, then launchBridge where a case asks for it) there first. */
export function startSource(opts: { origin: string; theme: Theme; storage?: Record<string, string>; marker: string; desk?: string }): string
/** What a page case's tab runs first: on the document at `url` only, it runs `desk` (offlineBridge), stamps `marker` and installs the press recorder once. */
export function pageSource(opts: { url: string; marker: string; desk: string }): string
/** True once the document ran pageSource stamped with `marker` and has loaded (`readyState` complete). */
export function pageReadyIn(win: { document: { readyState: string } }, marker: string): boolean

/** What a signal or a crash must stop: `track` adds one stop (run at most once), `stopAll` starts every stop at once and waits for them. */
export function makeStopper(): { track(stop: () => unknown): () => Promise<void>; stopAll(): Promise<void> }
