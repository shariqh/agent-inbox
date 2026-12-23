// Types for public/all-view.js (#787): the page's mode, gate secret and URL rewrite while All is chosen.
export interface AllViewMac {
  id: string
  label: string
  state: 'online' | 'checking' | 'offline' | 'refused' | 'needs_update'
  records: 'live' | 'stale' | 'gone'
  since: string | null
  version: string | null
  /** The Mac's clock less this one's, in milliseconds, or null while not known. */
  clockOffsetMs?: number | null
}

export interface AllViewStatus {
  available: boolean
  reason: string | null
  macs: AllViewMac[]
}

/** The merged reads (release 1's 14 and release 2's chats and usage), by their This Mac path. */
export const ALL_READS: readonly string[]
/** The release-1 write routes, `:param` patterns. */
export const ALL_WRITES: readonly string[]

/** The words `#status` shows for a write refused in All, by the viewer's reason, given the other Mac's label. */
export const ALL_WRITE_WORDS: Readonly<Record<'offline' | 'checking' | 'busy' | 'not_sent', (label: string) => string>>

/** Why All cannot be chosen, by the status route's reason, given the hub's label. */
export const ALL_OFFER_WORDS: Readonly<Record<'guest' | 'not_in_process' | 'needs_update' | 'refused', (label: string) => string>>
/** The words for `reason` about the hub named `label`, or null when there are none. */
export function allOfferWords(reason: unknown, label: string): string | null

export interface AllView {
  ready(): Promise<void>
  on(): boolean
  url(path: string): string
  init(url: string, init?: RequestInit): RequestInit
  readStatus(signal?: AbortSignal): Promise<AllViewStatus | null>
  /** All's status read now, whatever the view; null when it could not be read. */
  offer(): Promise<AllViewStatus | null>
  status(): AllViewStatus | null
  label(mac: string): string | null
  live(mac: string): boolean
  /** Whether that Mac's records are still shown: This Mac's, and a Mac listed as live or greyed. */
  present(mac: string): boolean
  writeRefusal(target: string, reason: unknown): string | null
  countable<T extends { mac?: string }>(records: T[]): T[]
}

export function installAllView(opts?: {
  /** agentInboxConnect: only `view` and `onChange` are used */
  connect?: () => { view(): Promise<unknown>; onChange?(callback: () => void): unknown } | null | undefined
  shared?: () => { gate?: () => Promise<unknown> } | null | undefined
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>
  setTimeout?: (fn: () => void, ms: number) => unknown
  onChange?: () => void
  /** Told each status read while All is on. */
  onStatus?: (status: AllViewStatus) => void
}): AllView
