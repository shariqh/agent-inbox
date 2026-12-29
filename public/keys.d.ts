export interface KeyContext {
  typing?: boolean
  deckOpen?: boolean
  optionCount?: number
  priorityOpen?: boolean
  moreOpen?: boolean
  detailsOpen?: boolean
  peeking?: boolean
}

export type KeyIntent =
  | { type: 'move'; delta: number }
  | { type: 'first' }
  | { type: 'option'; index: number }
  | { type: 'resolve' }
  | { type: 'dismiss' }
  | { type: 'snooze' }
  | { type: 'pin' }
  | { type: 'details' }
  | { type: 'more' }
  | { type: 'note' }
  | { type: 'undo' }
  | { type: 'closePriority' }
  | { type: 'closeMore' }
  | { type: 'closeDetails' }
  | { type: 'exitPeek' }
  | { type: 'clearSelection' }
  | { type: 'blur' }
  | { type: 'search' }
  | { type: 'deckPrev' }
  | { type: 'deckNext' }
  | { type: 'closeDeck' }

export const KEYS: { next: string[]; prev: string[] }
export interface KeyboardCommand {
  id: string
  key: string
  display: string
  label: string
  group: string
  prefix?: string
  selector?: string
  legacy?: boolean
}
export const KEYBOARD_COMMANDS: readonly KeyboardCommand[]
export function keyAction(key: string, ctx?: KeyContext): KeyIntent | null
export function rovingIndex(current: number, key: string, count: number): number
export function deckEntryAt<T>(entries: readonly T[] | null | undefined, index: number): T | null
