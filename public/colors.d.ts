export type ProjectSlot = '1' | '2' | '3' | '4' | '5' | '6' | 'stone'

export interface ProjectColor {
  slot: ProjectSlot
  /** the slot's token, for a site that still sets an inline fill */
  dot: `var(--app-p${'1' | '2' | '3' | '4' | '5' | '6'})` | 'var(--app-p-stone)'
  /** the name's first letter or digit, in lower case; '' for an empty name */
  letter: string
}

/** localStorage in the browser; a plain object in tests */
export type SlotStore = { getItem(key: string): string | null; setItem(key: string, value: string): void } | Record<string, string>

export function projectColor(name: string, store?: SlotStore | null, nowMs?: number): ProjectColor

/** the stored slot, or stone; never writes and never moves an entry's clock */
export function knownProjectColor(name: string, store?: SlotStore | null, nowMs?: number): ProjectColor
