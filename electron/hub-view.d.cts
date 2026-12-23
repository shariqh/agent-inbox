// Type declarations for electron/hub-view.cjs (#617, PR 3b): the hub's page in its own sealed-off
// view on the connecting Mac, and the IPC that view and the local page may use. Runtime lives in
// the .cjs.
import type { SignIn } from './sign-in.cjs'
import type { Connection, RemoteConnect } from './remote-connect.cjs'
import type { DeskOpen } from './desk-open.cjs'
import type { HubFiles } from './hub-files.cjs'
import type { HubUpdate } from './hub-update.cjs'
import type { HubShared } from './hub-shared.cjs'

export const INPUT_WINDOW_MS: 5000
/** How long after `restore(id)` the hub may still be put on top by itself (#635). */
export const RESTORE_WINDOW_MS: 60000
/** #617 PR 3c: the strip's height in the local page's CSS pixels; the view starts insetFor(zoom) window pixels below the top. */
export const HUB_STRIP_HEIGHT: 36
/** The view's top inset in window pixels: HUB_STRIP_HEIGHT times the local page's zoom factor, rounded (1 for a bad factor). */
export function insetFor(zoom: unknown): number
/** #787: `#item/<hubId>_<rest>` for one item link `#item/<rest>` and an 8-hex hub id, else null: where a hub notification lands in the All view. */
export function allLandHash(hubId: unknown, hash: unknown): string | null
export interface ZoomMenuItem { label: string; accelerator: string; click: () => void }
/** Actual Size, Zoom In and Zoom Out for the focused contents, each then calling `after`. */
export function zoomMenuItems(input: {
  focused: () => { getZoomLevel(): number; setZoomLevel(level: number): void; isDestroyed?(): boolean } | null
  after: () => void
}): ZoomMenuItem[]
export const DESK_CHANNELS: Readonly<{
  connection: 'agent-inbox:desk-connection'; retry: 'agent-inbox:desk-retry'
  /** #617 PR 4b */
  available: 'agent-inbox:desk-available'; open: 'agent-inbox:desk-open'
  filesAvailable: 'agent-inbox:desk-files-available'; openFile: 'agent-inbox:desk-open-file'
  /** the shared location's browser sign-in */
  signInBegin: 'agent-inbox:desk-sign-in-begin'; signInOpen: 'agent-inbox:desk-sign-in-open'; signInCancel: 'agent-inbox:desk-sign-in-cancel'
  /** Settings slice 2: This Mac's Settings, and this Mac's view preferences (read, seeded synchronously, change notice) */
  openSettings: 'agent-inbox:desk-open-settings'
  preferences: 'agent-inbox:desk-preferences'; preferencesSeed: 'agent-inbox:desk-preferences-seed'
  changed: 'agent-inbox:desk-changed'
  preferencesChanged: 'agent-inbox:desk-preferences-changed'
}>
/** All view, release 2: Open desk and a card's file from the laptop's own window, apart from DESK_CHANNELS. */
export const ALL_DESK_CHANNELS: Readonly<{
  available: 'agent-inbox:all-desk-available'; open: 'agent-inbox:all-desk-open'
  filesAvailable: 'agent-inbox:all-files-available'; openFile: 'agent-inbox:all-open-file'
}>
export const CONNECT_CHANNELS: Readonly<{
  view: 'agent-inbox:connect-view'; connect: 'agent-inbox:connect-connect'; forget: 'agent-inbox:connect-forget'; show: 'agent-inbox:connect-show'
  /** #617 PR 4b */
  deskCommand: 'agent-inbox:connect-desk-command'
  /** #637 */
  hubUpdate: 'agent-inbox:connect-hub-update'; hubUpdateStart: 'agent-inbox:connect-hub-update-start'
  /** Settings slice 2: the hub's Google Drive in This Mac's Settings */
  hubShared: 'agent-inbox:connect-hub-shared'
  /** Settings slice 2: the owned local page's six view preferences */
  viewPreferences: 'agent-inbox:connect-view-preferences'
  /** Task 4.2: the friend's join choice and leave */
  joinProject: 'agent-inbox:connect-join-project'; leaveProject: 'agent-inbox:connect-leave-project'
  changed: 'agent-inbox:connect-changed'
}>

/** `persist:hub-<id>` for an 8-hex id; throws for anything else. */
export function partitionFor(id: unknown): string
/** The headers to send: every device header the page set removed, then the one `deviceHeaderFor(details.url)` answers, if any. */
export function sendHeaders(
  details: { url?: unknown; requestHeaders?: Record<string, string | string[]> } | null | undefined,
  deviceHeaderFor: (url: unknown) => string | null,
): Record<string, string | string[]>
/** An `https` URL on the hub's exact origin, or the shipped offline file's exact `file:` URL. */
export function allowNavigation(url: unknown, origin: unknown, offlineUrl: unknown): boolean
/** Only `clipboard-sanitized-write`, only for the hub origin's top frame. */
export function allowPermission(permission: unknown, requestingUrl: unknown, origin: unknown, isMainFrame: unknown): boolean
/** Whether `input` (a before-input-event Input or an input-event InputEvent) starts a press: a mouseDown, a rawKeyDown or a keyDown that is not an auto-repeat. */
export function pressStart(input: unknown): boolean
/** The view has focus and its last press started under 5 seconds ago. */
export function mayOpenExternally(input: { focused: unknown; lastInputAt: unknown; now: unknown }): boolean
/** Whether an IPC event comes from the hub view's top frame on the hub origin (`hub`) or on the offline file (`offline`). */
export function trustedDeskSender(event: unknown, view: unknown, origin: unknown, offlineUrl: unknown): 'hub' | 'offline' | null

export interface DeskConnection { mode: 'hub'; label: string; state: 'online' | 'retrying' | 'refused'; version: string | null }
/** What the hub view may learn of the connection: label, state and version, nothing else. */
export function deskConnection(connection: unknown): DeskConnection | null
/** `Agent Inbox`, or `Agent Inbox — <label>` while the hub view is on top. */
export function windowTitle(connection: Connection | null | undefined, showing: string | null): string
export interface HubMenuItem { label: string; type: 'radio'; checked: boolean; enabled?: boolean; click: () => void }
/** #787: which Inbox is on screen: This Mac's alone, the hub's view, or the All view. */
export type HubMode = 'this' | 'hub' | 'all'
/**
 * The View menu's This Mac and <label> pair, or none with no hub. #787: with `offerAll` exactly
 * true, a third radio, All (checked in `mode` 'all', enabled only while `allAvailable`).
 */
export function hubMenuItems(input: {
  connection: Connection | null | undefined
  showing: string | null
  mode?: HubMode
  allAvailable?: boolean
  show: (id: string | null) => unknown
  showAll?: () => unknown
  offerAll?: boolean
}): HubMenuItem[]

/**
 * What Settings… does, from the menu or from the shortcut pressed in the hub view: This Mac comes
 * forward, and `send` hears whether the hub was on top before it did.
 */
export function openSettings(
  hubView: { current(): string | null; show(id: string | null): unknown } | null | undefined,
  send: (fromHub: boolean) => void,
): void
/** Calls `onBack` when `isOnline()` turns from false to true, read every `intervalMs` (10 s by default). */
export function watchOnline(input: {
  isOnline: () => boolean
  onBack: () => void
  setInterval?: (fn: () => void, ms: number) => unknown
  intervalMs?: number
}): unknown

export interface HubView {
  /** Puts the hub view (its id) or This Mac (null) on top. */
  /**
   * `busy`: the hub's page closed its own view more than 3 times in a minute. `not_owned`: this
   * window's page is not the one the app owns, so it could not draw the strip. `not_ready`: no view
   * exists or is being built for it (one is started).
   */
  show(id: unknown, chosen?: boolean): { ok: true; showing: string | null } | { ok: false; reason: 'bad_id' | 'not_found' | 'destroyed' | 'busy' | 'not_owned' | 'not_ready' }
  /**
   * #787: the All view, the hub's view hidden. Ended only by a chosen This Mac (`show(null, true)`),
   * the hub put on top, the owned page lost, or the hub forgotten or replaced; Settings… and a notification keep it.
   * Reported through onChosen as `'all'` only when `chosen`.
   */
  showAll(chosen?: boolean): { ok: true } | { ok: false; reason: 'destroyed' | 'not_found' | 'not_owned' }
  /**
   * #635: puts this hub's Inbox on top by itself once its view exists and may be shown, within
   * RESTORE_WINDOW_MS. For the start of the app: after any show() in this run it does nothing.
   * #787: `shown` `'all'` turns the All view on instead.
   */
  restore(id: unknown, shown?: true | 'all'): void
  /** The id of the hub whose view is really on top, or null: never one being built. */
  current(): string | null
  /** #787: which of the three is on screen; `'hub'` only while current() names the hub. */
  mode(): HubMode
  /** Whether the hub may be shown now: `mayShow()`. */
  canShow(): boolean
  /** Call when the local page gains or loses the binding; This Mac comes forward when it is lost. */
  ownerChanged(): void
  /** Reloads the hub page when one is loaded. */
  reload(): void
  /** Closes the view; its partition's storage stays (a forget clears it). */
  destroy(): void
  /** Sizes the view to the window's content area below insetFor(the local page's zoom factor). */
  layout(): void
  /** Writes the partition's storage to disk (before quit). */
  flush(): void
  /** Resolves when the partitions being cleared (after a forget or a replace, or at start) are cleared, or after 5 seconds. */
  cleared(): Promise<void>
  /** Checks the node and probes now; loads the hub page when it is online. */
  retry(): Promise<{ ok: boolean }>
  /**
   * #617 PR 4a: sets `location.hash` in the hub's page, only when `id` is the active hub, its view is
   * alive, the hub's own page (not the offline file) is loaded, and `hash` is one item link
   * (`#item/<1–200 of A-Z a-z 0-9 % . _ ~ ->`). Anything else does nothing.
   */
  land(id: unknown, hash: unknown): { ok: boolean }
  /** `trustedDeskSender` for the active view. */
  trusts(event: unknown): 'hub' | 'offline' | null
  /**
   * #617 PR 4b: the active hub's id when `event` is from its view's top frame on the hub's page, the
   * view is focused and its last key press or click is under 5 seconds old; that input is used up.
   * Else null, and nothing is used up.
   */
  takeGesture(event: unknown): string | null
  /** #617 PR 4b: sends the hub's page the empty change message, so it asks again (after the Open desk command changed). */
  pageChanged(): void
  /** Settings slice 2: sends the hub's page the empty preferences notice, so it asks for this Mac's view preferences again. */
  preferencesChanged(): void
}

export interface HubViewOptions {
  window: unknown
  session: unknown
  WebContentsView: unknown
  connect: Pick<RemoteConnect, 'connection' | 'onConnection' | 'view' | 'deviceHeaderFor' | 'kick'>
  openWebLink: (url: string) => unknown
  offlineFile: string
  preload: string
  now?: () => number
  onChange?: () => void
  /** A packaged app closes developer tools as soon as they open on the hub view; true by default. */
  isPackaged?: boolean
  /** The names in the profile's Partitions folder; every hub-<8 hex> one but the stored hub's is cleared at start. */
  readPartitions?: () => string[]
  setTimeout?: (fn: () => void, ms: number) => unknown
  /** #669: clears a timer setTimeout gave (the retry after a failed hub page). */
  clearTimeout?: (timer: never) => void
  /** The one guard for showing the hub: true only while this window's page is the one the app owns. False when absent. */
  mayShow?: () => boolean
  /** The view's opaque background, set before it is added (this window's own). */
  backgroundColor?: () => string
  /** The Settings shortcut (Cmd+, or Ctrl+,) pressed in the hub view: it reaches neither the hub's page nor the menu. */
  onSettingsKey?: () => void
  /** #635: whose Inbox the person has chosen, once per change: the hub on top (true), This Mac picked over it (false), or the All view ('all', #787). */
  onChosen?: (hubId: string, shown: boolean | 'all') => void
}
export function createHubView(options: HubViewOptions): HubView

export interface HubIpcOptions {
  ipcMain: {
    handle(channel: string, listener: (event: never, ...args: never[]) => unknown): void
    /** Settings slice 2: the one synchronous channel, the view preferences the hub view's preload seeds */
    on(channel: string, listener: (event: never, ...args: never[]) => void): void
  }
  settled: () => Promise<unknown>
  isOwned: (event: never) => boolean
  connect: () => RemoteConnect | null
  hubView: () => HubView | null
  /** #617 PR 4b: Open desk's handler (electron/desk-open.cjs), or null; null when left out. */
  deskOpen?: () => DeskOpen | null
  /** #637: the hub's update (electron/hub-update.cjs), or null; null when left out. */
  hubUpdate?: () => HubUpdate | null
  /** Settings slice 2: the hub's Google Drive (electron/hub-shared.cjs), or null; null when left out. */
  hubShared?: () => HubShared | null
  /** #634: a card's files, opened as copies here (electron/hub-files.cjs), or null; null when left out. */
  hubFiles?: () => HubFiles | null
  /** The shared location's browser sign-in (electron/sign-in.cjs), or null; null when left out. */
  signIn?: () => SignIn | null
  /** Settings slice 2: Settings… on This Mac's page; false when there is no window to bring forward. Unavailable when left out. */
  openSettings?: (() => boolean) | null
  /** Shared project, task 3.3: told the hub id once the controller has forgotten it, or a connect replaced it (main leaves its joins). */
  onForget?: (id: string) => void
  /**
   * Task 4.2: this Mac's joins (electron/shared-asks-watch.cjs): `join` writes one, `leave` closes it (posting to the hub when
   * it can), `joins(id)` lists those to hub `id` for view(). Null, or left out, answers the two channels unavailable.
   */
  shared?: () => {
    join(id: string, project: string, hubProject: string): unknown
    leave(project: string): Promise<unknown>
    joins(id: string): Array<{ project: string; hubProject: string }>
  } | null
  /** All view: told after a saved or removed Open desk command, so the laptop's own page asks again. */
  onDeskCommand?: () => void
}
export function registerHubIpc(options: HubIpcOptions): void
