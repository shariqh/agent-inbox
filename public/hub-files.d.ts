// Types for public/hub-files.js (#634): a card's file opened as a copy on the Mac that shows another Mac's Inbox.

/** The hub view's file members of `agentInboxDesk` (electron/remote-preload.cjs). */
export interface HubFilesBridge {
  filesAvailable(): Promise<unknown>
  openFile(request: { kind: 'item' | 'row'; id: string; path: string }): Promise<unknown>
  onConnection?(callback: (value: unknown) => void): () => void
}

/** The hub's document extensions (src/remote-file.ts), lowercase with the dot. */
export const HUB_FILE_EXTENSIONS: readonly string[]
/** The hub's allowed roots besides `~/` (src/remote-file.ts ALLOWED_ROOTS). */
export const HUB_FILE_ROOTS: readonly string[]
export const OPEN_COPY: 'Open a copy on this Mac'
export const ONLY_THERE: string
/** One sentence per refusal word main can answer. */
export const HUB_FILE_REFUSALS: Readonly<Record<string, string>>
export const HUB_FILE_FALLBACK: string
/** The sentence for a refusal word, HUB_FILE_FALLBACK for any other. */
export function hubFileRefusal(reason: unknown): string
/**
 * Why a file link that does not open as a copy stays on the other Mac (said after "Copied the path."): a hidden
 * segment, then a path outside `~/` and the allowed roots, then one the rule takes but with no owner (ONLY_THERE),
 * else the not_a_document sentence (a repo-relative link whose joined path does not start with `/` among them).
 * `path` is the link's path; `root`, a repo-relative link's folder, which it is judged joined to.
 */
export function hubFileCopyReason(path: unknown, root?: string | null): string
/** Whether a path may open as a copy: the hub's rule (`~/` or an allowed root, a listed extension, nothing hidden). */
export function hubFileListed(path: unknown): boolean
/** #787: a studio item's or row's merged id `<hub8>_<id>` (electron/hub-files.cjs ALL_ENTITY_ID). */
export const ALL_ENTITY_ID: RegExp
/**
 * #787: what the person is told about another Mac's file: with a label (the All view) each sentence names that Mac;
 * with null they are the hub view's words.
 */
export function hubFileWords(label: string | null): {
  getting: string
  opened: string
  refusal(reason: unknown): string
  copyReason(path: unknown, root?: string | null): string
}
/** `{ kind, id }` for an item or a plan row, else null; in All (`all`) only for a merged id. */
export function hubFileEntity(entity: unknown, opts?: { all?: boolean }): { kind: 'item' | 'row'; id: string } | null
/** The attributes (escaped markup) and the title a file link carries when a click opens its copy, or null (an unlisted path, no owner). */
export function hubFileLinkAttrs(path: unknown, entity: unknown): { attrs: string; title: string } | null
/**
 * A file chip's group in another Mac's Inbox: the chip and Copy path; a listed file's chip opens its copy on a click,
 * any other file's chip carries the class `hub-file-plain` and reads as plain text.
 */
export function hubFileGroupHtml(parts: {
  chip: (attrs?: string, title?: string | null, extraClass?: string) => string
  copy: string
  /** `root` (#324): a repo-relative path's folder; the link is judged by the path it names there */
  link: { path: string; label: string; root?: string }
  entity: { kind: string; id: string }
}): string

export interface HubFileRequest { kind: 'item' | 'row'; id: string; path: string }

export interface HubFiles {
  /** Whether a card's files open here as copies (the last `filesAvailable()` answer). */
  available(): boolean
  /** Resolves once the last ask has its answer. */
  ready(): Promise<void>
  /** The request a file link opens with a click (it carries an entity and a listed path; a repo-relative one's joined to its folder), or null while files do not open here. */
  request(el: HTMLElement | null): HubFileRequest | null
  /** One open: `{ ok: true }`, or `{ ok: false, message }` with the sentence to say. Never throws. */
  open(request: HubFileRequest, label?: string | null): Promise<{ ok: true } | { ok: false; message: string }>
}

export function installHubFiles(opts?: {
  desk?: () => HubFilesBridge | null | undefined
  onChange?: () => void
  /** #787: whether the page shows All, where an item or row is named by its merged id */
  all?: () => boolean
}): HubFiles
