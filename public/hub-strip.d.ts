// Types for public/hub-strip.js (#617 PR 3c): the strip this Mac's page draws whenever another Mac is stored: over its Inbox, above All, or above This Mac.
import type { AllViewStatus } from './all-view.js'
import type { ConnectBridge, DeskBridge } from './connect-settings.js'

/** The strip's height in CSS pixels: electron/hub-view.cjs lays the hub's view out this far below the top. */
export const HUB_STRIP_HEIGHT: number

/** Null, with nothing drawn, without the bridge; draws only where `desk().connection()` answers `{ mode: 'local' }`. */
export function installHubStrip(opts?: {
  connect?: () => ConnectBridge | null | undefined
  desk?: () => DeskBridge | null | undefined
  documentRef?: Document
  /** For the back-off after an answer that is not main's (tests run them by hand). */
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  /** Told at each answer from main which Inbox is on top: the stored Mac's id, or null for This Mac and the All view. */
  onShowing?: ((id: string | null) => void) | null
  /** #787: All's status read now, or null (public/all-view.js offer()). */
  allStatus?: (() => Promise<AllViewStatus | null>) | null
}): {
  refresh(): Promise<unknown>
  stop(): void
  /** #787: All's status as the page read it on its own round; a read of the strip's still in flight is then ignored. */
  status(next: AllViewStatus | null): void
} | null
