// Types for public/hub-mode.js (#617 PR 3c): the page when another Mac shows it.
import type { DeskBridge } from './connect-settings.js'

export interface HubMode {
  ready(): Promise<void>
  local(): boolean
  name(): string
  renderSettingsNote(host: Element): HTMLElement
}
/** `onOnline`: called on each hub answer that says the connection is online (#701: the page reads its scope again). */
export function installHubMode(opts?: { desk?: () => DeskBridge | null | undefined; documentRef?: Document; onOnline?: () => void }): HubMode
