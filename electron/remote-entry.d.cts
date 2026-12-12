// Type declarations for electron/remote-entry.cjs (#617, PR 2c): the hub's remote-entry
// controller for the desktop app's main process. Runtime lives in the .cjs (and its read-only
// Tailscale half in electron/remote-tailscale.cjs, which remote-entry.cjs re-exports).
import type { UpdatePreferencesFs } from './update-preferences.cjs'
import type { RemoteEntryStateStore } from './remote-entry-state.cjs'

/** The removal command the panel shows (from Tailscale's documentation, not yet seen in real output). */
export const REMOVAL_HINT: 'tailscale serve --https=443 off'
/** Shared project: a guest's agents may work in a project only while no live session there reports an older `server_version`; a fixed floor, never the running build. */
export const SHARED_MIN_SERVER_VERSION: string
/** The only places the Tailscale command line is looked for, in order. */
export const TAILSCALE_PATHS: readonly string[]
/** The only two argument lists this module ever runs. */
/** The only three argument lists ever run: this node without its peers, Serve, and the full peer list. */
export const TAILSCALE_ARGS: { readonly self: readonly string[]; readonly serve: readonly string[]; readonly peers: readonly string[] }

/** `remote.json` beside the hub database: the folder of AGENT_INBOX_DB, else ~/.agent-inbox. */
export function remoteFile(env?: Record<string, string | undefined>, home?: string): string
/** The entry's port: 4320 packaged; 4393 for a checkout build, or AGENT_INBOX_REMOTE_PORT there when it is 1024 to 65535 (#617, PR 2d). */
export function entryPort(options: { isPackaged: boolean; env?: Record<string, string | undefined> }): number
/** The first fixed path that exists, else null. Never PATH. */
export function tailscaleCli(exists?: (path: string) => boolean): string | null

export type SelfReason = 'no_cli' | 'failed' | 'not_json' | 'not_running' | 'no_dns_name' | 'bad_host' | 'tagged' | 'no_login'
export type TailnetSelf = { ok: true; host: string; login: string } | { ok: false; reason: SelfReason }
export function parseTailnetSelf(text: string): TailnetSelf

export type ServeReason =
  | 'unreadable' | 'bad_request' | 'unknown_shape' | 'foreground' | 'services' | 'funnel' | 'tcp_forward'
  | 'other_proxy' | 'duplicate_host' | 'no_handler' | 'other_path' | 'handler_fields' | 'wrong_target' | 'not_https'
export type ServeAnswer = { ok: true } | { ok: false; reason: ServeReason; present: boolean }
export function parseServeStatus(text: string, host: string, port: number): ServeAnswer

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; encoding: 'utf8'; shell: false; windowsHide: true },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown

export interface RemoteDeviceView { id: string; label: string; pairedAt: string | null }

export type RemoteProblem =
  | 'unsupported' | 'unreadable' | 'not_regular' | 'not_owner' | 'open_to_others' | 'too_large' | 'not_json'
  | 'not_object' | 'no_schema' | 'newer_schema' | 'bad_host' | 'bad_logins' | 'bad_port' | 'bad_devices' | 'other_viewer'

export interface RemoteView {
  available: boolean
  enabled: boolean
  host: string | null
  port: number
  viewerPort: number
  logins: string[]
  devices: RemoteDeviceView[]
  /** #701: the guests the reader keeps, each with its login and projects; shared project: the name the owner gave it and the projects its agents may work in */
  guests: Array<RemoteDeviceView & { login: string; projects: string[]; name: string | null; agents: string[] }>
  /** shared project: the owner's own display name */
  ownerName: string | null
  /** device entries the viewer's reader drops (they still count toward its limit of 16) */
  unreadableDevices: number
  problem: RemoteProblem | null
}

export type WriteReason =
  | RemoteProblem | 'missing' | 'bad_id' | 'bad_file' | 'too_large_to_write' | 'not_serialisable' | 'port_clash' | 'write_failed' | 'not_needed' | 'failed'
/** `voidedCode`: a code main asked for in the last 10 minutes was pending, and this write voided it. */
/** `unknownFieldsDropped`: only turnOff, when the document could not be written back (an unknown field nested too deep). */
export type WriteResult = { ok: true; view: RemoteView; voidedCode: boolean; unknownFieldsDropped?: true } | { ok: false; reason: WriteReason }
export type RepairResult = { ok: true; view: RemoteView; voidedCode: boolean; devicesRemoved: number } | { ok: false; reason: WriteReason }
export type RemoveResult = { ok: true; view: RemoteView; voidedCode: boolean; droppedEntries: number } | { ok: false; reason: WriteReason }
/** clearUnreadable (#617, PR 2d): `removed` is how many entries the reader drops were dropped. */
export type ClearResult = { ok: true; view: RemoteView; voidedCode: boolean; removed: number } | { ok: false; reason: WriteReason }
export type TurnOnResult =
  /** `listening` (#617, PR 2d): the viewer said it listens on this port within 6 seconds of the write */
  | { ok: true; view: RemoteView; voidedCode: boolean; devicesRemoved: number; droppedEntries: number; listening: boolean }
  | { ok: false; reason: WriteReason | SelfReason | ServeReason; step: 'file' | 'self' | 'serve' }
  /** review round 1, item 8: the stored account or address is not this node's and `devices` entries would go; turnOn({ removeDevices: true }) agrees */
  | { ok: false; reason: 'would_remove_devices'; step: 'file'; devices: number }

export interface EntryStatus {
  on: boolean
  listening: boolean
  port: number | null
  host: string | null
  error: string | null
  codePending: boolean
  /** the last 16 pairings: the device's id and the id of the code it used */
  paired: Array<{ device: string; codeId: string }>
  refused: Record<'host' | 'funnel' | 'login' | 'path' | 'origin' | 'device' | 'route' | 'pair', number>
}

export type CodeResult =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; reason: 'off' | 'no_owner_token' | 'not_listening' | 'refused' | 'unreachable' | 'bad_answer' | 'failed' }

export type SelfTestResult =
  | { ok: true }
  | { ok: false; reason: 'off' | 'not_listening' | 'port_in_use' | 'cannot_listen' | 'no_status' | 'unreachable' | 'no_backend' | 'not_refused' | 'no_device_count'; rose: string | null }

export interface RemoteWatchState {
  view: RemoteView
  serve: { answer: ServeAnswer; at: number } | null
  /** never the login: only whether it is one the file allows */
  self: { ok: true; host: string; loginAllowed: boolean; at: number } | { ok: false; reason: SelfReason; at: number } | null
  flag: boolean
  /** the digest of the flagged state; pass it to acknowledge() */
  flagDigest: string | null
  stopped: { reason: StopReason; at: number; off: boolean; willResume: boolean } | null
  removalHint: string | null
  /** whether the viewer's last status said it listens on this port (#617, PR 2d); null before any read */
  listening: boolean | null
  /** the viewer's bind failure for this port in the last status read (review round 1, item 3) */
  listenError: ListenError | null
  /** the owner's intent, kept across restarts (always false with no state store) */
  wanted: boolean
  /** whether the last write to the state store landed; null with no state store */
  stateSaved: boolean | null
  /** why the watch has not switched the entry back on yet, and when it tries next (ms); null when it is not waiting */
  resume: { waiting: ResumeWaiting; nextAt: number | null } | null
  /** set when only the owner's switch can turn the entry on again */
  needsOwner: 'identity_changed' | null
}

/** Every reason onStopped and state().stopped can give: a reading of this node or of Serve, a changed identity, or the owner's Off kept (PR 2e). */
export type StopReason = SelfReason | ServeReason | 'identity_changed' | 'not_wanted'

export type ListenError = 'port_in_use' | 'cannot_listen'

/** What changed since the owner last accepted the settings: facts with no values, only labels, counts and guests' grants (review round 1, item 7). */
export interface RemoteChanges {
  /** nothing to compare with: the change was found at the first look after a start */
  unknown: boolean
  missing: boolean
  /** the file cannot be read now */
  unreadable: boolean
  switched: 'on' | 'off' | null
  address: boolean
  account: boolean
  port: boolean
  added: string[]
  removed: string[]
  keyChanged: string[]
  unreadableAdded: number
  unreadableRemoved: number
  /** #701: someone else's Mac, by its label, the account it pairs from and what it sees */
  guestsAdded: GuestFact[]
  guestsRemoved: GuestFact[]
  /** its account, projects or key changed */
  guestsChanged: GuestFact[]
}

export interface GuestFact {
  label: string
  account: string
  projects: string[]
  /** the projects the guest's agents may work in */
  agents: string[]
}

/** Why a resume is not done yet: fixed words, or `serve_not_ok:<ServeReason>`. `write_failed`: every check passed, the write did not land. */
export type ResumeWaiting =
  | 'tailscale_not_running' | 'tailscale_unreadable' | `serve_not_ok:${ServeReason}` | 'flagged' | 'changed_outside' | 'needs_owner' | 'write_failed'

export interface RemoteEntryController {
  readonly file: string
  readonly port: number
  readonly viewerPort: number
  tailnetSelf(): Promise<TailnetSelf>
  serveState(host: string, port: number): Promise<ServeAnswer>
  view(): Promise<RemoteView>
  turnOn(options?: { removeDevices?: boolean }): Promise<TurnOnResult>
  turnOff(): Promise<WriteResult>
  removeDevice(id: unknown): Promise<RemoveResult>
  /** drops the device entries the reader drops, only on a file the reader reads (#617, PR 2d) */
  clearUnreadable(): Promise<ClearResult>
  /** the one explicit repair: a file with group or other bits is rewritten 0600, off, with no devices */
  repairPermissions(): Promise<RepairResult>
  /** #701: with `guest`, a guest code for that account and those projects (at least one); `bad_guest` otherwise */
  requestCode(guest?: unknown): Promise<CodeResult | { ok: false; reason: 'bad_guest' | 'too_many_guests' }>
  /** #701: what one guest sees: its list only (empty sees nothing) */
  setGuestProjects(id: unknown, projects: unknown): Promise<WriteResult | { ok: false; reason: 'bad_projects' | 'not_found' }>
  /** shared project: a guest's display name, written to every entry with its login; '' clears it and the guest's agents with it */
  setGuestName(id: unknown, name: unknown): Promise<WriteResult | { ok: false; reason: 'bad_name' | 'not_found' }>
  /** shared project: the owner's own display name; '' clears it */
  setOwnerName(name: unknown): Promise<WriteResult | { ok: false; reason: 'bad_name' | 'not_found' }>
  /** shared project: the per-project switch for a guest's agents; `old_sessions` says how many live sessions there are too old, `unreachable` that they could not be asked */
  setGuestAgents(id: unknown, project: unknown, on: unknown): Promise<
    WriteResult | { ok: false; reason: 'bad_project' | 'bad_agents' | 'not_found' | 'not_shared' | 'no_name' | 'other_guest' | 'unreachable' } | { ok: false; reason: 'old_sessions'; count: number }
  >
  entryStatus(): Promise<{ ok: true; status: EntryStatus } | { ok: false; reason: 'unreachable' | 'bad_status' | 'bad_shape' }>
  selfTest(): Promise<SelfTestResult>
  start(): void
  stop(): void
  tick(): Promise<void>
  refresh(): Promise<void>
  state(): Promise<RemoteWatchState>
  /** accepts the flagged state only when the file still has this digest */
  acknowledge(digest: unknown): Promise<{ ok: true } | { ok: false; reason: 'bad_digest' | 'changed' | 'failed' }>
  /** one read: the view and the digest of that same file, for the panel's Review (pass `digest` to acknowledge) */
  review(): Promise<{ view: RemoteView; digest: string | null; flag: boolean; changes: RemoteChanges | null }>
  /** while off with the removal hint shown: Serve read now, at most every 5 seconds (review round 1, item 6) */
  recheckHint(): Promise<void>
  /** resolves once the state store has every write queued so far (each waited for at most 5 seconds); call it before quitting */
  settled(): Promise<void>
}

export function createRemoteEntry(options: {
  isPackaged: boolean
  env?: Record<string, string | undefined>
  home?: string
  /** override the computed ports (tests; main passes neither) */
  port?: number
  viewerPort?: number
  ownerToken?: string
  fsImpl?: UpdatePreferencesFs & { open: (...args: never[]) => Promise<unknown> }
  uid?: number
  execFile?: ExecFileLike
  exists?: (path: string) => boolean
  fetch?: (url: string, init: Record<string, unknown>) => Promise<Response>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  /** the state kept across restarts (createRemoteEntryState); without it, no baseline is kept and nothing resumes */
  stateStore?: RemoteEntryStateStore
  /** `willResume`: the watch will try to switch the entry back on by itself (a pause, not a stop) */
  onStopped?: (reason: StopReason, detail: { off: boolean; willResume: boolean }) => void
  onPaired?: (label: string) => void
  onOutsideChange?: () => void
  /** the watch switched the entry back on by itself */
  onResumed?: () => void
}): RemoteEntryController
