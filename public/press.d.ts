/** How long a write started by a press may wait for its answer. */
export const PRESS_LIMIT_MS: number
/** Beside a control whose write got no answer, an HTTP error, or a refusal with no sentence of its own. */
export const PRESS_FAILED: string
/** Beside a control whose write got no answer within PRESS_LIMIT_MS. */
export const PRESS_TIMED_OUT: string

export type PressLook = 'sending' | 'sent' | 'held'
export type WriteOutcome = 'ok' | 'refused' | 'failed' | 'timeout'

export interface Presses {
  /** A press of `control` on `scope`: its token, or null while that ask has a press in flight. */
  start(scope: string, control: string, quiet?: boolean): number | null
  /** A write made for the press `token` was answered. The scope whose look changed, or null. */
  answered(token: number, outcome: WriteOutcome): string | null
  /** The handler of the press `token` has explained a refusal: its look and lock end now. The scope, or null. */
  refused(token: number, reason?: string): string | null
  /** The handler of the press `token` has finished: the press is forgotten. Its scope, or null. */
  end(token: number): string | null
  /** How `control` of `scope` looks now. */
  look(scope: string, control: string): PressLook | null
  /** The control the press `token` of `scope` was made with, or null. */
  control(token: number | null, scope: string): string | null
  /** Whether `scope` has a quiet press sending or sent. */
  quiet(scope: string): boolean
  /** A quiet press of `scope` draws its look from now on. */
  show(scope: string): void
  /** Whether `scope` has a press sending or sent. */
  live(scope: string): boolean
  /** The reason a failed press of `scope` gives while its handler finishes, or ''. */
  reason(scope: string): string
}

export function createPresses(): Presses
