// public/agent-figures.d.ts: the dot figure and the tool shapes (release 5, F5).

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
