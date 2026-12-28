// public/launch-ui.d.ts: the page's half of driven sessions, as far as typed code reads it (release 4).
// Only what the launcher and its tests use is spelled out; the rest of the object stays open.

/** What an approval held by another Mac says when it is answered here. */
export const HUB_APPROVAL: string

export interface LaunchUiDeps {
  /** the desktop app's launch bridge (`window.agentInboxLaunch` by default) */
  bridge?: () => unknown
  documentRef?: Document
  [dep: string]: unknown
}

export interface LaunchUi {
  /** Asks the bridge whether this window may start sessions; true when that changed. */
  refresh(): Promise<boolean>
  /** The open dialog's typed text as `[draft key, text]`, or none when no dialog is open. */
  drafts(): [string, string][]
  openNewSession(...args: unknown[]): unknown
  openContinueChat(...args: unknown[]): unknown
  /** Closes and removes the open New session or Continue dialog; its typed text is kept for the next one. */
  closeDialog(): void
  /** True while a start is in flight. */
  starting(): boolean
  [member: string]: unknown
}

export function createLaunchUi(deps: LaunchUiDeps): LaunchUi
