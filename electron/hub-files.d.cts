// Type declarations for electron/hub-files.cjs (#634): a card's file on the connected hub, fetched by
// main, saved as a private copy and opened on this Mac. Runtime lives in the .cjs.

export type HubFileReason =
  | 'unavailable' | 'bad_request' | 'no_gesture' | 'busy' | 'unreachable' | 'old_hub' | 'refused'
  | 'not_linked' | 'not_a_document' | 'too_large' | 'not_found' | 'unreadable' | 'failed' | 'open_failed'
export type HubFileResult = { ok: true } | { ok: false; reason: HubFileReason }
export interface HubFileRequest { kind: 'item' | 'row'; id: string; path: string }

/** The hub's list of document extensions (src/remote-file.ts), lowercase with the dot. */
export const DOCUMENT_EXTENSIONS: readonly string[]
/** The hub's allowed roots besides `~/` (src/remote-file.ts ALLOWED_ROOTS). */
export const ALLOWED_ROOTS: readonly string[]
/** The first version whose hub serves GET /api/remote/file: a 403 from an older hub is `old_hub`. */
export const FILES_FROM: string
/** The largest file fetched, in bytes (25 MB). */
export const FILE_MAX: number
/** How long a copy is kept before an open sweeps it. */
export const KEEP_MS: number
export const REASONS: readonly HubFileReason[]
/** An entity as the All view names it, `<hub8>_<ENTITY_ID>`: the hub's id in group 1, its own entity id in group 2. */
export const ALL_ENTITY_ID: RegExp

/** A name ending in a listed extension, compared without case. */
export function documentName(name: unknown): boolean
/** The hub's path rule: absolute or `~/`, no control character, no empty, `.` or `..` segment, at most 4,096 characters. */
export function linkedPathForm(value: unknown): boolean
/** The cleaned last segment a copy is saved under, or null when it has no listed extension. */
export function copyName(filePath: unknown): string | null
/** Whether any segment starts with `.` (a hidden file or folder). */
export function hiddenPath(filePath: string): boolean
/** The hub's servablePath: the form rule, `~/` or an allowed root, a listed name, no hidden segment. */
export function servablePath(filePath: string): boolean
/** `{ kind, id, path }` from exactly `[{ kind, id, path }]` with a path by the hub's form rule, or null. */
export function fileRequest(args: unknown): HubFileRequest | null
/** Removes copies older than a day under `root` (ours only, never through a link) and the folders left empty. */
export function sweepCopies(root: string, nowMs: number): void

export const SWEEP_FIRST_MS: number
export const SWEEP_EVERY_MS: number
/**
 * #645: sweeps `dir` soon after start and hourly (macOS only), without a hub, a connection or a key, creating
 * nothing; the timers are unref'd and a sweep never throws. Returns a stop function, or null where it does not run.
 */
export function scheduleCopySweep(options: {
  platform: string
  dir: string
  now?: () => number
  sweep?: (root: string, nowMs: number) => void
  setTimeout?: (fn: () => void, ms: number) => unknown
  setInterval?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  clearInterval?: (handle: unknown) => void
}): (() => void) | null

export interface HubFiles {
  available(event: unknown, args: unknown[]): Promise<{ files: boolean }>
  open(event: unknown, args: unknown[]): Promise<HubFileResult>
  /** All view: `{ files: true }` only for the owned window showing All, for the owner's pairing, its hub online. */
  availableFromAll(event: unknown, args: unknown[]): Promise<{ files: boolean }>
  /** All view: a copy of a studio card's file from `[{ kind, id: '<hub8>_<id>', path }]`, checked in order, on the same rate limit as `open`. */
  openFromAll(event: unknown, args: unknown[]): Promise<HubFileResult>
}

export function createHubFiles(options: {
  platform: string
  hubView: () => { trusts(event: unknown): 'hub' | 'offline' | null; takeGesture(event: unknown): string | null } | null
  /** All view: the laptop's own window, its mode and its fresh press (main's allPressFrom); null or left out refuses every All request. */
  allWindow?: () => { owns(event: unknown): boolean; showsAll(): boolean; takePress(event: unknown): boolean } | null
  connect: () => {
    connection(): Record<string, unknown>
    /** All view: the stored pairing, read for its `guest` flag; left out, every All request is refused. */
    storedHub?(): Promise<{ guest?: boolean } | null>
    hubBase(id: string): string | null
    hubFetch(): (url: string, init?: { method?: string; timeoutMs?: number }) => Promise<Response>
  } | null
  /** the hub-files folder beside the local database */
  dir: string
  /** electron/link-open.cjs openHubCopy for this folder: `{ ok: true }` when the copy opened */
  openCopy: (file: string) => Promise<{ ok: boolean; reason?: string }>
  now?: () => number
  randomBytes?: (size: number) => Uint8Array
  log?: (line: string) => void
}): HubFiles
