// Types for public/all-view.js (#787): the page's mode, gate secret and URL rewrite while All is chosen.
export interface AllViewMac {
  id: string
  label: string
  state: 'online' | 'checking' | 'offline' | 'refused' | 'needs_update'
  records: 'live' | 'stale' | 'gone'
  since: string | null
  version: string | null
}

export interface AllViewStatus {
  available: boolean
  reason: string | null
  macs: AllViewMac[]
}

/** The 14 release-1 reads, by their This Mac path. */
export const ALL_READS: readonly string[]
/** The release-1 write routes, `:param` patterns. */
export const ALL_WRITES: readonly string[]

/** The words `#status` shows for a write refused in All, by the viewer's reason, given the other Mac's label. */
export const ALL_WRITE_WORDS: Readonly<Record<'offline' | 'checking' | 'busy' | 'not_sent', (label: string) => string>>

export interface AllView {
  ready(): Promise<void>
  on(): boolean
  url(path: string): string
  init(url: string, init?: RequestInit): RequestInit
  readStatus(signal?: AbortSignal): Promise<AllViewStatus | null>
  status(): AllViewStatus | null
  label(mac: string): string | null
  live(mac: string): boolean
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
}): AllView
