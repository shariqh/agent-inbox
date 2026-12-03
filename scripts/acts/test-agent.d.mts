export type Timing = { longRunningMs: number; cancelSafetyMs: number }
export type Outcome =
  | { outcome: 'completed'; text: string; data?: Record<string, unknown> }
  | { outcome: 'failed'; reason: string }
  | { outcome: 'aborted' }
export const BEHAVIOURS: readonly string[]
export const TIMING: Timing
export function behaviourOf(text: string): string | undefined
export function act(text: string, signal: AbortSignal, onState: (state: string) => void, timing?: Timing): Promise<Outcome>
export function pathARun(timing?: Timing): (task: { text: string; signal: AbortSignal }, onState: (state: string) => void) => Promise<{ code: number; status: string; reason?: string; text: string; [field: string]: unknown }>
export function pathBRun(timing?: Timing): (input: string, options: Record<string, unknown>, signal: AbortSignal, onState: (state: string) => void) => Promise<
  { state: 'completed'; text: string; data?: Record<string, unknown> } | { state: 'failed'; reason: string }
>
