// Types for public/shared-settings.js: Settings → Shared location.

/** What the sitting Mac's signInOpen answers: the code Google sent back, Google's error, or why there is neither. */
export type SignInBack =
  | { code: string; state: string }
  | { error: 'access_denied' | 'other' }
  | { problem: 'bad_url' | 'no_wait' | 'browser' | 'timeout' | 'cancelled' }

/**
 * The window preload's bridge: agentInboxShared in the hub's own window (electron/setup-preload.cjs), with
 * the gate secret; agentInboxDesk in a paired Mac's window (electron/remote-preload.cjs), with no gate. The
 * sign-in methods are missing in an app older than the browser sign-in.
 */
export interface SharedBridge {
  gate?(): Promise<string | null>
  signInBegin?(): Promise<boolean>
  signInOpen?(url: string): Promise<SignInBack>
  signInCancel?(): Promise<null>
}

/** Why a copy failed, by the failure word, said after "N not copied: ". */
export const SHARED_REASONS: Readonly<Record<string, string>>

/**
 * Draws the section and reads the status; any number of sections may be on a page, each with its own id and state, sharing the one sign-in wait. `hubName` names the Mac that holds this Inbox when the page is
 * shown on a paired Mac (no gate secret is asked there); `bridge` defaults to agentInboxShared, or to
 * agentInboxDesk when `hubName` is set; `projects` gives the projects the page holds; `open` says whether
 * Settings is open, which the poll while a sign-in waits needs.
 */
export function renderSharedSettings(
  host: Element,
  opts?: {
    fetchRef?: (url: string, init: RequestInit) => Promise<Response>
    documentRef?: Document
    schedule?: (fn: () => void, ms: number) => unknown
    hubName?: string | null
    bridge?: () => SharedBridge | null | undefined
    projects?: () => string[]
    open?: () => boolean
    /** Settings slice 2: the section's id, one per instance (default `shared-settings`) */
    id?: string
    /** Settings slice 2: the heading above the block; by default the hub's name, or none */
    heading?: string | null
    /** Settings slice 2: This Mac's own Drive beside a hub: one line and a small Connect until it is in use; `empty()` says whether this Mac's page holds no cards and no plans */
    compact?: { empty: () => boolean } | null
  },
): HTMLElement

/** Reads the status of every block still on the page again (Settings opening); null when nothing is shown. */
export function refreshSharedSettings(): Promise<unknown>
