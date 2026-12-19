// Types for public/connect-settings.js (#617 PR 3c): Settings → Use another Mac's Inbox.
import type { AllViewStatus } from './all-view.js'
export interface ConnectBridge {
  view(): Promise<unknown>
  connect(input: { address: string; code: string; replace?: boolean }): Promise<unknown>
  forget(id: string): Promise<unknown>
  show(id: string | null): Promise<unknown>
  onChange(callback: () => void): () => void
  /** #617 PR 4b: proposes the Open desk command ('' removes it); main stores it only after its native dialog */
  setDeskCommand?(input: { id: string; command: string }): Promise<unknown>
  /** #637: the connected Mac's update, by its id (electron/hub-update.cjs) */
  hubUpdate?(id: string): Promise<unknown>
  /** #637: asks the connected Mac to install the release its own update controller verified */
  updateHub?(id: string): Promise<unknown>
  /** Settings slice 2: the hub's Google Drive, by the hub's id and one of five action words (electron/hub-shared.cjs); see public/hub-shared-fetch.js */
  hubShared?(id: string, action: 'status' | 'connect' | 'finish' | 'disconnect' | 'projects', body?: unknown): Promise<unknown>
  /** Task 4.2: joins one of this Mac's projects to a project of the connected hub, by the hub's id; main writes the join */
  joinProject?(id: string, project: string, hubProject: string): Promise<unknown>
  /** Task 4.2: leaves a joined project here, telling the hub when it can (`posted`) */
  leaveProject?(project: string): Promise<unknown>
}
export interface DeskBridge {
  connection(): Promise<unknown>
  onConnection?(callback: (value: unknown) => void): () => void
  available?(): Promise<unknown>
  /** #617 PR 4b: the hub view's Open desk (electron/remote-preload.cjs) */
  open?(request: { session: string }): Promise<unknown>
}

/** One word per connection state: Online, Connecting…, Reconnecting…, Not connected, Checking…; shared with the strip. */
export function sharedOf(hub: { scope?: unknown } | null | undefined): string[] | null
export function sharedNote(hub: { scope?: unknown } | null | undefined): string
export function stateWord(hub: { state?: unknown; reason?: unknown } | null | undefined): string

/** The hub's pairing-code rule (normaliseCode in src/remote-pair.ts and electron/remote-connect-rules.cjs). */
export function normaliseCode(text: unknown): string | null

/**
 * Draws the section only where `connect` exists and `desk().connection()` answers `{ mode: 'local' }`;
 * null, with nothing drawn, without the bridge.
 */
export function renderConnectSettings(
  host: Element,
  opts?: {
    connect?: () => ConnectBridge | null | undefined
    desk?: () => DeskBridge | null | undefined
    documentRef?: Document
    platform?: () => string
    /** #637: how a follow-up read of the other Mac's update is scheduled (setTimeout by default) */
    schedule?: (fn: () => void, ms: number) => unknown
    /** Task 4.2: this Mac's own project names, for the join choices */
    projects?: () => string[]
    /** #787: All's status read now, or null (public/all-view.js offer()); without it, All is not offered */
    allStatus?: (() => Promise<AllViewStatus | null>) | null
  },
): HTMLElement | null

/** Asks main for the section again (Settings opening). */
export function refreshConnectSettings(): Promise<unknown>
