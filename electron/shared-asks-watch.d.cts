// Type declarations for electron/shared-asks-watch.cjs (shared project, task 3.3): the friend's app keeps
// the wake mirror of its agents' asks on the hub current, and leaves joined projects.

/** The fixed lines it logs; a refusal adds ` (<status>)`. */
export const SHARED_ASKS_WORDS: Readonly<Record<'unreachable' | 'refused' | 'unreadable' | 'database' | 'leave' | 'older', string>>

export interface SharedAsksWatch {
  /** Follows a connection change: reads the hub's list at once when it is live. */
  sync(connection: { mode: string; id?: string; state?: string; label?: string } | null): void
  /** Reads the hub's list now, when it is live. */
  now(): void
  /** Posts /api/shared/leave when the join's hub is online (best-effort), then leaves the project here. */
  leave(project: string): Promise<{ ok: boolean; posted?: boolean; reason?: string }>
  /**
   * Task 4.2: joins this Mac's `project` to `hubProject` on hub `id`, only while that hub is active, online, lets this
   * Mac's agents work there and is the one the pairing file holds; synchronous.
   */
  join(id: string, project: string, hubProject: string): { ok: true } | { ok: false; reason: 'unavailable' | 'bad_project' | 'offline' | 'not_shared' | 'changed' | 'joined' | 'taken' }
  /** Task 4.2: this pairing's joins to hub `id`, by project. */
  joins(id: string): Array<{ project: string; hubProject: string }>
  /** The hub was removed: this pairing's joins to it go and their open asks close. How many projects were joined to it. */
  forgetHub(id: string): number
  /** Ends it for good; a read in flight then writes nothing. */
  stop(): void
}

export function createSharedAsksWatch(options: {
  /** The connection controller (electron/remote-connect.cjs), or null. */
  connect: () => {
    connection(): { mode: string; id?: string; state?: string; label?: string; agents?: string[] }
    hubBase(id: string): string | null
    hubFetch(): (input: string, init: Record<string, unknown>) => Promise<Response>
    tick(): Promise<unknown>
  } | null
  /** Main's own connection to this Mac's database (src/shared-local.ts openSharedLocal). */
  local: () => {
    joinedProject(project: string): { hub: string; hubProject: string } | null
    openAsks(hub: string): 'none' | 'unseen' | 'seen'
    markAsks(hub: string, asks: ReadonlyArray<{ key: string; answered: boolean; revision: number }>, options?: { listedAt?: string }): unknown
    leaveProject(project: string): boolean
    joinProject(project: string, hub: string, hubLabel: string, hubProject: string, pairing: string): boolean
    joins(pairing: string): Array<{ project: string; hub: string; hubProject: string }>
    leaveHub(pairing: string, hub: string): number
    sweepJoins(pairing: string, keep: string | null): number
  }
  /** The id this app's joins are made under (remoteConnect.pairing); without a valid one nothing is swept or forgotten. */
  pairing?: string
  /**
   * The pairing file's active hub, read synchronously (remoteConnect.storedHubIdSync): `{ id }`, id null when none
   * is stored, or null when the file cannot be read. This pairing's joins to every other hub are dropped at start
   * and on each sync; left out, nothing is swept.
   */
  storedHub?: () => { id: string | null } | null
  log?: (line: string) => void
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: never) => void
}): SharedAsksWatch
