// Type declarations for electron/shared-socket.cjs (shared project, PR 3): the local socket this Mac's own
// agents send their calls for a joined project through.

/** The fixed lines a start that did not happen logs, and the fixed words an agent reads. */
export const SHARED_SOCKET_WORDS: Readonly<Record<
  'too_long' | 'folder' | 'no_folder' | 'occupied' | 'in_use' | 'mode' | 'moved' | 'failed' | 'bad_request' | 'not_joined' | 'hub_not_connected'
  | 'unavailable' | 'unreachable' | 'refused' | 'bad_answer' | 'busy',
  string
>>

export interface SharedSocket {
  /** Checks the folder and the path, binds, and sets the mode; never rejects. */
  start(): Promise<{ ok: true } | { ok: false; reason: string }>
  /** start(), tried again every 5 s, at most 12 times more, after `in_use` or `no_folder`; `stopped` once stop() ends it. */
  keepStarting(): Promise<{ ok: true } | { ok: false; reason: string }>
  /** Closes every connection and the listener, which removes the socket file. */
  stop(): void
  readonly path: string
}

export function createSharedSocket(options: {
  socketPath: string
  /** The connection controller (electron/remote-connect.cjs), or null. */
  connect: () => {
    connection(): { mode: string; id?: string; state?: string }
    hubBase(id: string): string | null
    hubFetch(): (input: string, init: Record<string, unknown>) => Promise<Response>
  } | null
  /** The join of this Mac's `project` (src/shared-local.ts joinedProject), or null. */
  joined: (project: string) => { hub: string; hubProject: string } | null
  log?: (line: string) => void
  platform?: string
  totalMs?: number
  answerMarginMs?: number
  retryMs?: number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: never) => void
}): SharedSocket
