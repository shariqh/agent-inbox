export interface StarOption {
  label: string
  detail?: string
  recommended?: boolean
}

export interface StarItem {
  options?: StarOption[] | null
  reply_seen_at?: string | null
}

export interface StagedSend<P> {
  /** schedule send(payload) after delayMs, replacing any pending payload for key */
  stage(key: string, payload: P): void
  /** cancel a still-pending send; false when it already fired or was never staged */
  undo(key: string): boolean
  /** send every pending payload now (tab blur/close) */
  flush(): void
  pending(key: string): boolean
}

export function starOption(item: StarItem): StarOption | null
export function createStagedSend<P>(opts: {
  delayMs: number
  setTimeoutFn: (fn: () => void, ms: number) => number
  clearTimeoutFn: (handle: number) => void
  send: (payload: P) => void
}): StagedSend<P>
export function canUndo(item: StarItem): boolean
export type HoldHow = 'answered' | 'sent' | 'done' | 'resolved' | 'dismissed' | 'snoozed' | 'tomorrow' | 'week' | 'pinned' | 'clarify' | 'declined' | 'later'
export interface Hold { id: string; how: HoldHow; words: string }
export interface Holds {
  /** False, changing nothing, when `same` names the decision of the ask's hold not yet let go. */
  hold(id: string, hold: { how: HoldHow; words: string; run: () => unknown; same?: string | null }): boolean
  undo(id: string): boolean
  undoNewest(): boolean
  flush(): void
  flushId(id: string): boolean
  ids(): string[]
  size(): number
  newest(): Hold | null
}
export const HOLD_MS: 5000
export function createHolds(opts?: {
  delayMs?: number
  setTimeoutFn?: (fn: () => void, ms: number) => unknown
  /** method syntax on purpose: it takes whatever handle setTimeoutFn returned, a number in the tests */
  clearTimeoutFn?(handle: unknown): void
  onChange?: () => void
}): Holds
export function holdWords(how: HoldHow, words?: { label?: string; text?: string; title?: string }): string
/** A record markOnHold marks or clears: an item or a plan row. It reads only `id` and writes only `onHold`. */
export interface HoldMarkable { id?: unknown; onHold?: unknown }
export function markOnHold(
  data: { g: { needsYou?: Array<{ items?: HoldMarkable[] }>; notes?: Array<{ items?: HoldMarkable[] }>; done?: HoldMarkable[] }; boards?: Array<{ rows?: HoldMarkable[] }> | null },
  ids: Set<string>,
): void
