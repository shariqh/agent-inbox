// Types for public/shared-files.js: the links of the shared location's copies, for a card's file chips.

/** GET /api/shared-location/files */
export interface SharedFilesBody {
  files: Array<{ kind: 'item' | 'row'; id: string; path: string; state: string; reason?: string; link?: string }>
  more: number
}

export interface SharedFiles {
  /** The last files body, or null when the read failed. */
  set(body: SharedFilesBody | null): void
  /** The link of the copy of `link`'s file (a repo-relative one joined to its folder), named in `entity`'s text, or null. */
  linkFor(entity: unknown, link: { path?: string; root?: string | null }): string | null
}

export function installSharedFiles(): SharedFiles
