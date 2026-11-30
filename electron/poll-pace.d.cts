// Type declarations for electron/poll-pace.cjs (#669): the pace of the connected hub's notification watch.

/** How long after a pass the next one starts: 5 s, twice a slow pass (at most 60 s), or 10, 20, 40, 60 s after failures in a row. */
export function nextPollDelay(pass?: { ok?: boolean; durationMs?: number; failures?: number }): number

export interface PacedPoll {
  /** A pass now, unless one is running (then its promise); that pass sets the next pace. */
  now(): Promise<void>
  /** Clears the timer for good; a pass in flight then sets nothing. */
  stop(): void
}

export function createPacedPoll(options: {
  /** One pass of the watch: `{ ok: true }` when it succeeded. */
  run: () => Promise<unknown>
  /** Whether the hub's watch may poll now. */
  live: () => boolean
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: never) => void
  now?: () => number
}): PacedPoll
