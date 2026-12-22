// Type declarations for electron/all-channel.cjs (#787 All view): main's channel to the hub for the
// in-process viewer. Runtime lives in the .cjs.

export type AllQueryName = 'ids' | 'since_ms' | 'project' | 'all' | 'usage' | 'range' | 'end_ms'

export interface AllRoute {
  /** `${method} ${path}`, with `:param` segments, e.g. `'POST /api/boards/:id/rows/:rowId/handled'`. */
  key: string
  method: 'GET' | 'POST'
  path: string
  /** The first hub release that serves the route as the viewer needs it. */
  floor: string
  query: ReadonlyArray<AllQueryName>
  /** The first hub release that serves a query name; a hub below it is `needs_update` for that read only. Empty for most routes. */
  queryFloors: Readonly<Record<string, string>>
  /** How long a read may take, in milliseconds: 4_500 unless the route says more. */
  deadlineMs: number
}

/** Release 2's 16 reads and 19 writes, every one on the hub's REMOTE_ROUTES. */
export const ALL_ROUTES: ReadonlyArray<AllRoute>
/** The highest floor in the table. */
export const RELEASE_FLOOR: string
/** The first hub release that counts a chat's tokens and serves GET /api/usage. */
export const USAGE_FLOOR: string
/** The first hub release that reads GET /api/usage up to an `end_ms`. */
export const USAGE_END_FLOOR: string

/** The hub-relative path with params filled and the query appended, or null for anything not in the table or not valid. */
export function routeFor(key: string, params: Record<string, string>, query: Record<string, string>): { path: string } | null

/** The global main hands the holder over on: `globalThis[Symbol.for(ALL_CHANNEL_KEY)]`. */
export const ALL_CHANNEL_KEY: 'agent-inbox.all-channel'

/** `too_large` is `unreadable`: readJson answers alike for a body over the limit, bad UTF-8 and bad JSON. */
export type AllRefusal =
  | 'not_ready' | 'route' | 'guest' | 'refused' | 'offline' | 'checking' | 'needs_update' | 'busy' | 'timeout' | 'unreadable' | 'not_paired'

export type AllMacState = 'online' | 'checking' | 'offline' | 'refused' | 'needs_update'

export interface AllMac {
  /** The hub's 8-hex connection id. */
  id: string
  label: string
  state: AllMacState
  /** ISO time the connection last left online this run; null while online or never online this run. */
  since: string | null
  version: string | null
  /** The hub's Date header less the midpoint of the last good request; null before one. */
  clock_offset_ms: number | null
}

export interface AllStatus {
  available: boolean
  reason: null | 'not_ready' | 'not_in_process' | 'no_hub' | 'guest' | 'refused' | 'needs_update'
  macs: AllMac[]
}

export type AllReadResult =
  | { ok: true; status: 200 | 304; etag: string | null; boot: string | null; body: unknown }
  | { ok: false; reason: AllRefusal }

export type AllActResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: AllRefusal | 'not_sent' }

/** What main hands the in-process viewer. `route` is always an ALL_ROUTES key. */
export interface AllChannelHolder {
  read(request: { route: string; params?: Record<string, string>; query?: Record<string, string>; ifNoneMatch?: string | null }): Promise<AllReadResult>
  act(request: { route: string; params: Record<string, string>; body: string }): Promise<AllActResult>
  status(): AllStatus
}

/** The part of electron/remote-connect.cjs's controller the channel uses. */
export interface AllChannelConnect {
  connection(): Record<string, unknown>
  onConnection(callback: (connection: Record<string, unknown>) => void): () => void
  storedHub(): Promise<{ guest: boolean } | null>
  tick(): Promise<unknown>
  hubBase(id: string): string | null
  hubFetch(): (url: string, init?: RequestInit) => Promise<Response>
}

export function createAllChannel(options: {
  now?: () => number
  /** Whether the viewer runs in main's process (not a development spawn, not a reused viewer). */
  inProcess: () => boolean
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
}): {
  holder: AllChannelHolder
  attach(connect: AllChannelConnect): void
  status(): AllStatus
  /** Resolves once the stored pairing read for the latest connection change is in. */
  settled(): Promise<void>
}
