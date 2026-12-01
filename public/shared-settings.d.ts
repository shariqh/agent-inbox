// Types for public/shared-settings.js: Settings → Shared location.

/** What the sitting Mac's signInOpen answers: the code Google sent back, Google's error, or why there is neither. */
export type SignInBack =
  | { code: string; state: string }
  | { error: 'access_denied' | 'other' }
  | { problem: 'bad_url' | 'no_listener' | 'browser' | 'timeout' | 'cancelled' | 'interrupted' }

/**
 * The window preload's bridge: agentInboxShared in the hub's own window (electron/setup-preload.cjs), with
 * the gate secret; agentInboxDesk in a paired Mac's window (electron/remote-preload.cjs), with no gate. The
 * sign-in methods are missing in an app older than the browser sign-in.
 */
export interface SharedBridge {
  gate?(): Promise<string | null>
  signInListen?(): Promise<{ port: number } | null>
  signInOpen?(url: string): Promise<SignInBack>
  signInCancel?(): Promise<null>
}

/** Why a copy failed, by the failure word, said after "N not copied: ". */
export const SHARED_REASONS: Readonly<Record<string, string>>

/**
 * Draws the section and reads the status. `hubName` names the Mac that holds this Inbox when the page is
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
  },
): HTMLElement

/** Reads the status again (Settings opening); null when nothing is shown. */
export function refreshSharedSettings(): Promise<unknown>
