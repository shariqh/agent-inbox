// Type declarations for electron/hub-shared.cjs (Settings slice 2): the hub's Google Drive in This Mac's own Settings,
// main's half on the connecting Mac. Runtime lives in the .cjs.

export type HubSharedAction = 'status' | 'connect' | 'finish' | 'disconnect' | 'projects'

/** Every reason word an answer can carry: the page's sentences, the routes' own and this Mac's main about the hub. */
export type HubSharedRefusal =
  | 'bad_client' | 'blocked' | 'browser' | 'busy' | 'denied' | 'expired' | 'newer_file' | 'no_bridge' | 'no_client' | 'no_keychain'
  | 'no_lasting_signin' | 'no_wait' | 'offline' | 'other_account' | 'refused' | 'revoke_failed' | 'stale'
  | 'bad_request' | 'connected' | 'unavailable'
  | 'failed' | 'not_found' | 'not_paired' | 'old_hub' | 'too_many' | 'unreachable'

/** The hub's status (src/shared-location.ts SharedStatus), rebuilt field by field. `projects.open` is absent from a 3.3 hub. */
export interface HubSharedStatus {
  available: boolean
  kind: 'google-drive'
  label: 'Google Drive'
  state: 'unavailable' | 'unreadable' | 'disconnected' | 'waiting' | 'connected' | 'needs_reconnect'
  built_in: boolean
  account: { email: string | null } | null
  folder: string | null
  sign_in: { expires_at: string } | null
  problem: string | null
  projects: { all: boolean; names: string[]; open?: string[] }
  counts: { shared: number; waiting: number; failed: number }
  failures: Array<{ reason: string; count: number }>
  today: { files: number; bytes: number; files_limit: number; bytes_limit: number }
  paused: { reason: string; until: string } | null
}

export type HubSharedAnswer =
  | HubSharedStatus
  | { ok: true; auth_url: string; expires_at: string }
  | { ok: true; told_google: boolean; problem?: 'revoke_failed' }
  | { ok: true }
  | { ok: false; reason: HubSharedRefusal }

export const ACTIONS: readonly HubSharedAction[]
/** The first hub version this Mac asks: older answers `old_hub` with nothing sent. */
export const SHARED_FROM: string
export const BODY_MAX: number
export const GAP_MS: number
export const PER_MINUTE: number
export const REFUSALS: readonly HubSharedRefusal[]
export const RESERVED_PROJECTS: readonly string[]

export interface HubShared {
  call(id: unknown, action: unknown, args: unknown): Promise<HubSharedAnswer>
}

export function createHubShared(options: {
  connect: () => {
    connection(): Record<string, unknown>
    hubBase(id: string): string | null
    hubFetch(): (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number }) => Promise<Response>
  } | null
  now?: () => number
  delay?: (ms: number) => Promise<unknown>
  log?: (line: string) => void
}): HubShared
