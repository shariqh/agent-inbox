// Types for public/shared-settings.js: Settings → Shared location.

/** The window preload's bridge (electron/setup-preload.cjs): the gate secret, or null. */
export interface SharedBridge {
  gate(): Promise<string | null>
}

/** Why a copy failed, by the failure word, said after "N not copied: ". */
export const SHARED_REASONS: Readonly<Record<string, string>>

/**
 * Draws the section and reads the status. `hubName` names the Mac that holds this Inbox when the page is
 * shown on a paired Mac (no gate secret is asked there); `projects` gives the projects the page holds;
 * `open` says whether Settings is open, which the poll while a code waits needs.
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
