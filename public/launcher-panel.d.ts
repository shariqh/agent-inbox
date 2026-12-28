// public/launcher-panel.d.ts: the launcher's dialog (release 4).
import type { Entry, Group, Tile } from './launcher.js'

/** The row that ends a typed list, "All N results in Find". */
export interface FindRow { id: 'find', kind: 'Find', action: { type: 'find', query: string } }

/** What `choose` is handed: a listed or recent entry, a tile, or the Find row. */
export type LauncherChoice = Entry | Tile | FindRow

/** The group `open` can ask for: the Archived projects alone, before a key is typed. */
export type LauncherGroup = 'archived' | null | undefined

/** What the panel draws for a query. `tiles` and `recent` are empty once text is typed. */
export interface LauncherModel {
  groups: readonly Group[]
  findCount: number
  /** True while older history is still being read: the old list stays, inert. */
  busy: boolean
  /** Written to the `#searchStatus` live region. */
  status: string
  /** The four Do next tiles, each with its picture's markup (launcher.js `tilePictures`; '' for none). */
  tiles: ReadonlyArray<{ tile: Tile, picture: string }>
  recent: readonly Entry[]
}

export interface LauncherPanel {
  /** Builds `dialog#launcher`, appends it last to body, opens it modal and paints the empty state. Nothing when open. */
  open(options?: { group?: LauncherGroup }): void
  /** Removes the dialog; with `restoreFocus` (the default) focuses where focus was, or `#search`. Nothing when closed. */
  close(options?: { restoreFocus?: boolean }): void
  isOpen(): boolean
  /** The field's text ('' when closed). */
  query(): string
  /** Repaints for a poll: the nodes and the choice stay when nothing changed. Waits while a debounce is pending. */
  refresh(): void
  /** Asks in the foot before leaving a launch dialog: Stay (or Escape) closes the panel; Leave resolves 'go' and leaves closing to the caller. */
  askLeave(options: { words: string, starting?: boolean }): Promise<'stay' | 'go'>
  /** One keydown aimed inside the dialog; true when the panel acted on it. The caller stops the event. */
  onKey(event: KeyboardEvent): boolean
}

export function createLauncherPanel(options: {
  documentRef: Document
  model: (query: string, group: LauncherGroup) => LauncherModel
  choose: (choice: LauncherChoice, how: 'enter' | 'alt') => void
  requestHistory: () => void
  /** Told after every close, the caller's or the panel's own (Escape, Stay, a backdrop press, a browser's close). */
  onClose?: ((close: { restoreFocus: boolean }) => void) | null
}): LauncherPanel
