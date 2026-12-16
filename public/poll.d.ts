export type SuspendReason = 'draft'

export interface SuspendState {
  drafts?: Record<string, string | undefined>
  /**
   * When the pointer went down (issue #38 / D2). Deliberately NOT part of the
   * suspension vocabulary — `suspendReason`/`suspendHint` ignore it, because a
   * press is not a pause and must never light #pauseHint. Only
   * `shouldDeferRender` reads it.
   */
  pressedAt?: number | null
   /**
    * The open inspector's most recent wheel or scroll event. Like a press, active
    * scrolling defers only the editable rebuild and never enters the pause-hint
    * vocabulary.
    */
   scrolledAt?: number | null
}

export function suspendReason(state: SuspendState): SuspendReason | null
export function shouldSuspendRender(state: SuspendState): boolean
export function suspendHint(state: SuspendState): string | null
export const PRESS_GRACE_MS: number
export function pressHeld(pressedAt: number | null | undefined, nowMs: number): boolean
export const SCROLL_IDLE_MS: number
export function scrollActive(scrolledAt: number | null | undefined, nowMs: number): boolean
/** issue #563 — whether the human gave this window input within the last two minutes. */
export function recentInput(inputAt: number | null | undefined, nowMs: number): boolean
/** issue #563 — whether a typed draft may hold the poll's rebuild now. */
export function draftInUse(state: {
  inputAt?: number | null
  editorFocused?: boolean
  dialogOpen?: boolean
}, nowMs: number): boolean
export function shouldDeferRender(state: SuspendState, nowMs: number): boolean
export function pinOrder(current: string[], incoming: string[]): string[]
export function reconcileOpenRow(
  openId: string | null | undefined,
  renderedIds: string[] | Set<string> | null | undefined,
): string | null
/** Whether two frames' inputs are the same values, compared by identity. */
export function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean
/** issue #298 — whether the poll may keep the frame on screen instead of repainting. */
export function pollMaySkipPaint(state: {
  inputs: readonly unknown[]
  painted: { inputs: readonly unknown[]; at: number } | null
  renderDirty: boolean
  nowMs: number
}): boolean
