import type { Chat } from './chats.js'

export interface ChatsResumeBridge {
  resumeAvailable(): Promise<unknown>
  resume(request: { tool: string; id: string }): Promise<unknown>
}

export interface ChatsDriveBridge {
  available(): Promise<boolean>
  granted(): boolean
  launches(): unknown[] | null
  launchesFailed?(): boolean
  continueChat(chat: { tool: string; id: string; title: string | null; folder: string | null },
    hooks: { returnFocus: () => HTMLElement | null; answered: (result: unknown) => void }): boolean
  showSession(launchId: string): void
}

export interface ChatsViewDeps {
  doc: Document
  fetch: (url: string) => Promise<Response>
  now: () => number
  /** the desktop app's Resume bridge, or null; the slot holds Resume exactly while one exists */
  resume?: () => ChatsResumeBridge | null
  drive?: () => ChatsDriveBridge | null
  jump?: ((session: string) => boolean | Promise<boolean>) | null
  /** the chat's row on Find, by `<tool>:<id>`, for focus hand-offs */
  rowEl?: (key: string) => HTMLElement | null
  /** a change to draw: `passive` when nobody pressed for it, `reset` for a deliberate change of what is listed */
  changed?: (change: { passive: boolean; reset: boolean }) => void
  /** a note arrived for this chat (`<tool>:<id>`): its row opens so the note is seen */
  reveal?: (key: string) => void
  /** #693: Settings' "Count tokens in chats" */
  countTokens?: () => boolean
  /** #693: the panel's Settings link */
  openSettings?: () => void
  /** #693: whether Find shows chats now, so an unfinished count is read again only then */
  visible?: () => boolean
  /**
   * #787 All: whether it is on, a Mac's label, the greying of a chat whose Mac cannot be reached (null for none, with the
   * `reason` the Copy resume control shows), whether a Mac's records are still shown, and the hub Macs shown now
   */
  mac?: {
    on(): boolean
    label(mac: string): string | null
    grey(record: { mac?: string }): { reason: string; lastRead?: string | null } | null
    present(mac: string): boolean
    hubs(): string[]
  }
  /** #787 All: the hub Macs' status entries: their id, label and clock offset, for each usage block's read time */
  macs?: () => Array<{ id: string; label: string; clockOffsetMs: number | null }>
}

export interface ChatsView {
  opened(): void
  list(): Chat[] | null
  /** Release 4 (C4): one passive, quiet, uncounted read when nothing is listed and none is in flight; undefined otherwise. */
  readOnce(): Promise<void> | undefined
  tool(): 'all' | 'claude' | 'copilot'
  /** Release 4: the Chats line's tool toggle set to `tool`, as its press does; nothing when it is already. */
  showTool(tool: 'all' | 'claude' | 'copilot'): void
  failed(): boolean
  loading(): boolean
  live(key: string): boolean
  beginPaint(): void
  paintSlot(slot: HTMLElement, key: string): void
  paintBody(body: HTMLElement, key: string, nowMs: number): void
  paintBar(root: HTMLElement, options?: { shown?: number }): void
  /** The foot after the list: a failed or unfinished chats read when `show`; the retention note when `note`. */
  paintFoot(root: HTMLElement, show: boolean, opts?: { note?: boolean }): void
  state(): string
  countingChanged(): void
  chipChanged(): void
  left(): void
}

export function installChatsView(deps: ChatsViewDeps): ChatsView
