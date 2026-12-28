export type PaneKind = 'inspector'

export interface PanePreferences {
  inspector?: number
}

export interface PaneDimension {
  value: number
  min: number
  max: number
}

export interface PaneLayout {
  inspector: PaneDimension
  center: number
}

export const PANE_DEFAULTS: Readonly<{
  inspector: number
}>

export const RAIL_WIDTH: number

export function resolvePaneLayout(
  viewportWidth: number,
  preferences?: PanePreferences,
): PaneLayout

export function paneValueFromPointer(
  kind: PaneKind,
  clientX: number,
  viewportWidth: number,
): number

export function paneKeyValue(
  kind: PaneKind,
  key: string,
  current: number,
  min: number,
  max: number,
  largeStep?: boolean,
): number | null
