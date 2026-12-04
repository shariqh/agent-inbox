// Types for public/view-preferences.js (Settings slice 2): This Mac's six view preferences, set once per Mac.

export interface ViewPreferences {
  theme: 'light' | 'dark' | 'system'
  motion: 'full' | 'calm'
  sort: 'priority' | 'newest' | 'oldest'
  later: boolean
  groupPlans: boolean
  copy: boolean
}

export interface ViewPreferencesBridges {
  /** This Mac's own page: `agentInboxConnect` (electron/setup-preload.cjs). */
  connect?: () => { setViewPreferences?(values: ViewPreferences): Promise<unknown> } | null | undefined
  /** The page another Mac shows: `agentInboxDesk` (electron/remote-preload.cjs), read only. */
  desk?: () => { preferences?(): Promise<unknown>; onPreferences?(callback: (value: unknown) => void): () => void } | null | undefined
}

export interface ViewPreferencesHandle {
  /** Tells main this page's six (This Mac's own page only; elsewhere it does nothing). */
  report(): void
}

export function installViewPreferences(opts: ViewPreferencesBridges & {
  read: () => ViewPreferences
  apply: (values: ViewPreferences) => void
}): ViewPreferencesHandle
