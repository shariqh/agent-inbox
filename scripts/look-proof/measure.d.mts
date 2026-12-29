import type { Theme } from './cases.mjs'

/** Channels 0-255, alpha 0-1. */
export type RGBA = [number, number, number, number]
export type Box = { x: number; y: number; width: number; height: number }

/** The colour stops of the first gradient on the way up; `at` is how many entries of `backgrounds` lie nearer than it. */
export type GradientSample = { at: number; stops: RGBA[] }

export type TextSample = {
  path: string
  text: string
  color: RGBA | null
  opacity: number
  /** nearest first */
  backgrounds: RGBA[]
  image: boolean
  gradient?: GradientSample | null
  excepted: boolean
}
export type MarkSample = { path: string; fill: RGBA | null; backgrounds: RGBA[]; image?: boolean; gradient?: GradientSample | null }

export type ContrastFailure = { path: string; text: string; ratio: number }
export type MarkFailure = { path: string; ratio: number }
export type UnmeasuredText = { path: string; text: string; reason: string }
export type UnmeasuredMark = { path: string; reason: string }

export const USED_METHODS: readonly string[]
export function missingMethods(protocol: { domains?: Array<{ domain: string; commands?: Array<{ name: string }> }> }, used: readonly string[]): string[]

/** The colour tokens of a computed `background-image` made of linear gradients; `[]` for none, null for anything else. */
export function gradientStops(css: string): string[] | null
export function composite(top: RGBA, bottom: RGBA): RGBA
export function contrastRatio(fg: RGBA, bg: RGBA): number
export function contrastFailures(texts: TextSample[], floor?: number): { failures: ContrastFailure[]; unmeasured: UnmeasuredText[] }
export function markFailures(marks: MarkSample[], floor?: number): { failures: MarkFailure[]; unmeasured: UnmeasuredMark[] }

export type Family = 'pink' | 'green' | 'red' | 'project'
export const FAMILIES: Readonly<Record<Family, readonly string[]>>
export function isNeutral(rgb: readonly number[], tol?: number): boolean
export type Palette = Record<Family, RGBA[]>
export function paletteOf(look: { tokens: Record<string, { light: string; dark: string }> }, theme: Theme): Palette
export type Allow = Partial<Record<Family, string[]>>
export type ColourSample = {
  path: string
  property: string
  colour: RGBA | null
  /** nearest first */
  backgrounds: RGBA[]
  /** the `allow` selectors, of any family, that match the sample's element (one ending in `::before` or `::after`, only that pseudo-element) */
  allowedBy: string[]
  excepted: boolean
}
export type ColourFailure = { path: string; colour: string; properties: string[] }
export function offMeaning(
  entries: ColourSample[],
  allow: Allow,
  palette: Palette,
): { failures: ColourFailure[]; unmeasured: Array<{ path: string; reason: string }> }

export type Matrix = readonly (readonly number[])[]
/** How a protanope and a deuteranope see colour, as matrices on linear sRGB (Machado, Oliveira and Fernandes 2009, severity 1). */
export const CVD: Readonly<{ protan: Matrix; deutan: Matrix }>
/** Linear sRGB times `matrix`, clipped to 0..1, back to 0-255 sRGB, not rounded; alpha kept. */
export function simulate(rgb: RGBA, matrix: Matrix): RGBA
export function oklab(rgb: RGBA): [number, number, number]
/** OKLab distance times 100; with `matrix`, of both colours as that vision sees them. */
export function oklabDistance(x: RGBA, y: RGBA, matrix?: Matrix): number
/** An opaque fill as itself, a translucent one over its settled backgrounds; null when it cannot be told (no fill, an image, a gradient, backgrounds never opaque). */
export function cvdColour(sample: MarkSample): RGBA | null
/** `normal` is the least distance in normal vision, `simulated` under each simulation. */
export type Pair = { a: string; b: string; normal: number; simulated: number }
export type PairException = { a: string; b: string; reason: string; themes?: Theme[] }
export type CvdFailure = { a: string; b: string; vision: 'normal' | 'protan' | 'deutan'; distance: number; target: number }
export function pairsTooClose(rows: Array<Pair & { colourA: RGBA; colourB: RGBA }>, exceptions?: PairException[], theme?: Theme): CvdFailure[]

/**
 * `box`: the part of the control (viewport pixels) its clipping ancestors show, so a control they cut away entirely is
 * not sampled. `covered`: the parts of that box a sticky or fixed bar draws over; `collectControls` always gives it
 */
export type ControlSample = { path: string; box: Box; within: number[]; excepted: boolean; covered?: Box[] }
export function overlappingPairs(controls: ControlSample[], tol?: number): Array<{ a: string; b: string; width: number; height: number }>

export type ClipSample = {
  path: string
  scrollWidth: number
  clientWidth: number
  scrollHeight: number
  clientHeight: number
  overflowX: string
  overflowY: string
  /** how far, in CSS px, content (text, an image or a control, or any in-flow element by its box) passes a padding edge of the x axis (left or right), whichever passes farther; 0 when nothing does, null when not measured */
  spillX?: number | null
  /** how far, in CSS px, content (text, an image or a control, or any in-flow element by its box) passes a padding edge of the y axis (top or bottom), whichever passes farther; 0 when nothing does, null when not measured */
  spillY?: number | null
  /** the path of the element whose box or text passes the x edge farthest; null when nothing passes or x is not measured */
  spillByX?: string | null
  /** the path of the element whose box or text passes the y edge farthest; null when nothing passes or y is not measured */
  spillByY?: string | null
  excepted: boolean
}
export function clippedText(
  entries: ClipSample[],
  tol?: number,
): Array<{
  path: string
  axes: Array<'x' | 'y'>
  scrollWidth: number
  clientWidth: number
  scrollHeight: number
  clientHeight: number
  /** the entry's `spillX`, null when it had none */
  spillX: number | null
  /** the entry's `spillY`, null when it had none */
  spillY: number | null
  /** the entry's `spillByX`, null when it had none */
  spillByX: string | null
  /** the entry's `spillByY`, null when it had none */
  spillByY: string | null
}>

export function movedBoxes(
  before: Record<string, Box | null>,
  after: Record<string, Box | null>,
  tol?: number,
): Array<{ selector: string; before: Box | null; after: Box | null }>

/** One write the page sent: a fetch whose method is not GET or HEAD, `at` the page clock when it was called. */
export type WriteRecord = { method: string; path: string; at: number; keepalive: boolean }
/** The start of a hold: a trusted click inside a control marked data-press-control, `at` the page clock. */
export type HoldStart = { at: number; control: string }
/** A write timed from the press that started its hold; `from` and `afterMs` are null when it had no press of its own. */
export type TimedWrite = { method: string; path: string; keepalive: boolean; from: string | null; afterMs: number | null }

/** Each write, timed from the press that started its hold: the k-th write from the k-th press; extra presses are dropped. */
export function timeWrites(writes: readonly WriteRecord[], inputs: readonly HoldStart[]): TimedWrite[]
/** One problem naming every write when the count is not `equals`, none when it is. */
export function writesProblems(writes: readonly TimedWrite[], equals: number): string[]
/** One problem saying by how much the page scrolls, none when it fits; `inset` is the hub strip taken from the window. */
export function fitProblems(o: { scrollHeight: number; clientHeight: number; inset: number }): string[]

// Page functions: the driver sends `(${fn})(window, ...args)`. The `win` argument is the page's window.
type Win = Window & typeof globalThis
type Exceptions = ReadonlyArray<string | { selector: string }>

export function installRecorder(win: Win): void
/** The writes and hold starts the recorder holds, emptied; throws `look-proof recorder is not installed` without it. */
export function takeWrites(win: Win): { writes: WriteRecord[]; inputs: HoldStart[] }
/**
 * Marks the first match, arms the recorder and aims at that match in one call;
 * `{ marked: false }` when nothing matches, and `aim` null for an empty box.
 */
export function armPress(
  win: Win,
  selector: string,
): { marked: false } | { marked: true; aim: { x: number; y: number; hit: boolean } | null }
/** The first match's centre and whether that point is on it; null when nothing matches or its box is empty. */
export function aimHover(win: Win, selector: string): { x: number; y: number; hit: boolean } | null
/** `el.matches(':hover')` on the first match; false when nothing matches. */
export function isHovered(win: Win, selector: string): boolean
/**
 * `clicks` counts a label's click and the one the browser then sends its control as one; `trusted` is true only for a
 * landed, trusted click; `rebuilt` is there, and true, only for a click that landed on the selector's first match
 * because the marked node had left the document.
 */
export function pressResult(win: Win): { clicks: number; landed: boolean; trusted: boolean; target: string | null; rebuilt?: true }
/** Text of each element and of each `::before` and `::after` that draws words; a pseudo-element's path ends in its suffix. */
export function collectTexts(win: Win, scope: string, exceptions?: Exceptions): TextSample[]
/** The width of each match of `selector` the page draws (checkVisibility() not false), to a tenth of a px, in document order. */
export function drawnOf(win: Win, selector: string): number[]
/** A selector ending in `::before` or `::after` reads that pseudo-element of each element the part before it matches. */
export function collectMarks(win: Win, selectors: readonly string[]): MarkSample[]
/**
 * Every painted colour under `scope`, one sample per element and property (background, gradient stops, borders,
 * outline, own text, shadows, SVG fill and stroke), and the same from each `::before` and `::after`; `allowedBy` holds each
 * of `allowSelectors` the element is inside.
 */
export function collectColours(win: Win, scope: string, allowSelectors: readonly string[], exceptions?: Exceptions): ColourSample[]
export function collectControls(win: Win, scope: string, exceptions?: Exceptions): ControlSample[]
export function collectClips(win: Win, scope: string, exceptions?: Exceptions): ClipSample[]
export function boxesOf(win: Win, selectors: readonly string[]): Record<string, Box | null>
