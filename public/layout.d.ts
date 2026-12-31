export const NARROW_MAX: number
export const HOME_ONE_LINE_MAX: number
export function homeNarrow(width: number): boolean
export function homeAskRoom(viewportHeight: number, parts: { listTop: number; slot: number; undo: number; compact: number; foot: number; endPad: number }): number
export function layoutMode(width: number): 'narrow' | 'wide'
export function railLabel(name: string, mode: 'narrow' | 'wide'): string
export const RAIL_OPEN_W: number
export const RAIL_MIN_PAGE: number
export function railDrawnOpen(open: boolean, width: number): boolean
