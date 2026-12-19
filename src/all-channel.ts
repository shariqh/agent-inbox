// #787 All view: the channel main hands the in-process viewer (electron/all-channel.cjs). Main puts the
// holder on a global for the duration of src/viewer-server.ts's import, beside the shared vault, and
// deletes it after; the viewer takes it once at load and keeps the reference. A spawned or reused viewer
// has none, and the All view is not available there. The types mirror electron/all-channel.d.cts.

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
  clock_offset_ms: number | null
}

export interface AllStatus {
  available: boolean
  reason: null | 'not_ready' | 'not_in_process' | 'no_hub' | 'guest' | 'refused' | 'needs_update'
  macs: AllMac[]
}

export type ReadResult =
  | { ok: true; status: 200 | 304; etag: string | null; boot: string | null; body: unknown }
  | { ok: false; reason: AllRefusal }

export type ActResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: AllRefusal | 'not_sent' }

/** `route` is always a key of electron/all-channel.cjs ALL_ROUTES, method and path: `'GET /api/items'`. */
export interface AllChannel {
  read(request: { route: string; params?: Record<string, string>; query?: Record<string, string>; ifNoneMatch?: string | null }): Promise<ReadResult>
  act(request: { route: string; params: Record<string, string>; body: string }): Promise<ActResult>
  status(): AllStatus
}

/** The global main hands the holder over on: `globalThis[Symbol.for(ALL_CHANNEL_KEY)]`. */
export const ALL_CHANNEL_KEY = 'agent-inbox.all-channel'

/** The holder main set for this import, once: the global is deleted whatever it held. */
export function takeAllChannel(): AllChannel | null {
  const slot = globalThis as Record<symbol, unknown>
  const key = Symbol.for(ALL_CHANNEL_KEY)
  const value = slot[key] as Partial<AllChannel> | null | undefined
  delete slot[key]
  if (value === null || typeof value !== 'object') return null
  return typeof value.read === 'function' && typeof value.act === 'function' && typeof value.status === 'function' ? value as AllChannel : null
}
