// Types for public/relay-settings.js: Settings → Macs → Remote access through a relay.

export interface RelayBridge {
  view(): Promise<unknown>
  turnOn(address: string): Promise<unknown>
  turnOff(): Promise<unknown>
  createKey(label: string): Promise<unknown>
  remove(conn: string): Promise<unknown>
  onChange?(callback: () => void): () => void
}

/** Asks main again, as Settings does each time it opens; a connector key shown once goes. */
export function refreshRelaySettings(): Promise<unknown>

/** Draws the block into `host` on this Mac's own page only; null without the bridge. */
export function renderRelaySettings(
  host: Element,
  opts?: {
    relay?: () => RelayBridge | null | undefined
    desk?: () => { connection(): Promise<unknown> } | null | undefined
    documentRef?: Document
    copy?: (text: string) => Promise<void> | void
    /** Runs `fn` after `ms`: the removed note goes by itself. */
    schedule?: (fn: () => void, ms: number) => unknown
  },
): HTMLElement | null
