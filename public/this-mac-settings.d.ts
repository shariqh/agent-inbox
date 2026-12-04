// Types for public/this-mac-settings.js (Settings slice 2): This Mac's Settings, asked for from the page another Mac shows.

/** The hub view's Settings member of `agentInboxDesk` (electron/remote-preload.cjs). */
export interface ThisMacSettingsBridge {
  openSettings?(): Promise<unknown>
}

export interface ThisMacSettings {
  /** True when This Mac's main was asked instead; `fallback` runs if it says no. False: open this page's own Settings now. */
  take(fallback: () => void): boolean
}

export function createThisMacSettings(opts: {
  desk?: () => ThisMacSettingsBridge | null | undefined
  /** True on This Mac's own page and in a browser: Settings open in place. */
  local: () => boolean
}): ThisMacSettings
