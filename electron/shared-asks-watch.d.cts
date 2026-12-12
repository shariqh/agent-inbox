// Type declarations for electron/shared-asks-watch.cjs (shared project, task 3.3): the friend's app keeps
// the wake mirror of its agents' asks on the hub current, and leaves joined projects.

/** The fixed lines it logs; a refusal adds ` (<status>)`. */
export const SHARED_ASKS_WORDS: Readonly<Record<'unreachable' | 'refused' | 'unreadable' | 'database' | 'leave', string>>

export interface SharedAsksWatch {
  /** Follows a connection change: reads the hub's list at once when it is live. */
  sync(connection: { mode: string; id?: string; state?: string; label?: string } | null): void
  /** Reads the hub's list now, when it is live. */
  now(): void
  /** Posts /api/shared/leave when the join's hub is online (best-effort), then leaves the project here. */
  leave(project: string): Promise<{ ok: boolean; posted?: boolean; reason?: string }>
  /** The hub was removed: its joins go and their open asks close. How many projects were joined to it. */
  forgetHub(id: string): number
  /** Ends it for good; a read in flight then writes nothing. */
  stop(): void
}

export function createSharedAsksWatch(options: {
  /** The connection controller (electron/remote-connect.cjs), or null. */
  connect: () => {
    connection(): { mode: string; id?: string; state?: string }
    hubBase(id: string): string | null
    hubFetch(): (input: string, init: Record<string, unknown>) => Promise<Response>
    tick(): Promise<unknown>
  } | null
  /** Main's own connection to this Mac's database (src/shared-local.ts openSharedLocal). */
  local: () => {
    joinedProject(project: string): { hub: string; hubProject: string } | null
    hasOpenAsks(hub: string): boolean
    markAsks(hub: string, asks: ReadonlyArray<{ key: string; answered: boolean }>, options?: { listedAt?: string }): unknown
    leaveProject(project: string): boolean
    leaveHub(hub: string): number
    joinedHubs(): string[]
  }
  /**
   * The pairing file's active hub (remoteConnect.storedHubId): `{ id }`, id null when none is stored, or null
   * when the file cannot be read. The joins of every other hub are dropped at start and on each sync; left
   * out, nothing is swept.
   */
  storedHub?: () => Promise<{ id: string | null } | null>
  log?: (line: string) => void
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: never) => void
}): SharedAsksWatch
