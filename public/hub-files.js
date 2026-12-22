// A card's files from the Mac that shows another Mac's Inbox (#634; architecture notes in
// docs/architecture/remote-inbox.md, "Opening a card's files from another Mac").
//
// The same page runs on This Mac and inside the view that shows another Mac's Inbox (the hub). A
// card's file link names a path on the hub, so there it can only be copied, unless main says files
// open here: `window.agentInboxDesk.filesAvailable()` answers `{ files: true }` only for the hub's own
// page, in a connecting app that has this feature (electron/hub-files.cjs). This Mac's own bridge has
// no such member, and a browser has no bridge, so neither ever shows the button. The answer is asked
// once when the page loads and again on each `onConnection`; a change repaints through `onChange`.
//
// Where it is on, a click on a listed document's file link (a chip in a card's Links strip, or the link
// inline in a card's text) opens a copy on this Mac: the link carries the entity it belongs to
// (`data-hub-file-kind`, `data-hub-file-id`) and says "Open a copy on this Mac: <path>" in its title. Any
// other file keeps Copy path, and its chip reads as plain text; a press on it copies the path and says why
// it stays on the other Mac (hubFileCopyReason), in link-open.js's status region. A
// repo-relative link is judged, and asked for, by the path it names in its card's recorded folder
// (source.js repoFilePath, the hub's own join), while its attributes keep the path as written. The
// click itself is handled by public/link-open.js, the one handler for a file link, which asks `request(el)`
// and `open(request)` here and says what happened in its own status region. `open` sends `{ kind, id,
// path }` and nothing else: main fetches the file from the hub itself, which answers only for a path that
// card links. Every word reaches the DOM as textContent, or escaped in static markup.
import { esc } from './esc.js'
import { repoFilePath } from './source.js'

// the hub's list (src/remote-file.ts), compared in a test
export const HUB_FILE_EXTENSIONS = Object.freeze([
  '.md', '.markdown', '.txt', '.log', '.json', '.yaml', '.yml', '.csv', '.tsv', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp',
])
const LISTED = new Set(HUB_FILE_EXTENSIONS)
// the hub's allowed roots besides `~/` (src/remote-file.ts ALLOWED_ROOTS), compared in a test:
// system locations stay on the other Mac
export const HUB_FILE_ROOTS = Object.freeze(['/Users/', '/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/'])
// item and row ids main accepts (electron/hub-files.cjs)
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
// #787 All view: a studio item's or row's merged id, `<hub8>_<id>`, the only form main takes from the laptop's
// window while it shows All (electron/hub-files.cjs ALL_ENTITY_ID)
export const ALL_ENTITY_ID = /^([0-9a-f]{8})_([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/
const idForm = (all) => (all ? ALL_ENTITY_ID : ENTITY_ID)
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const PATH_MAX = 4096
export const OPEN_COPY = 'Open a copy on this Mac'
export const ONLY_THERE = 'This file opens only on the other Mac.'
// the class of a file chip that only copies its path: it reads as plain text, not as a link
const PLAIN = 'hub-file-plain'

/** One sentence per refusal main can answer, said beside the link; anything else is HUB_FILE_FALLBACK. */
export const HUB_FILE_REFUSALS = Object.freeze({
  no_gesture: 'Click the file again.',
  busy: 'One moment: a file was just opened.',
  unreachable: 'The other Mac’s Inbox could not be reached. Try again.',
  old_hub: 'The other Mac runs an older Agent Inbox that can’t send files. Update it once on that Mac: Agent Inbox → Check for Updates…',
  refused: 'The other Mac didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs there.',
  not_linked: 'This card no longer links that file.',
  not_a_document: 'Only documents and images open from the other Mac.',
  too_large: 'The file is larger than 25 MB.',
  not_found: 'The file isn’t there on the other Mac.',
  unreadable: 'The other Mac couldn’t read the file.',
  open_failed: 'The copy was saved, but no app opened it.',
})
export const HUB_FILE_FALLBACK = 'The file could not be opened.'

/** The sentence for a refusal word. */
export function hubFileRefusal(reason) {
  return typeof reason === 'string' && Object.hasOwn(HUB_FILE_REFUSALS, reason) ? HUB_FILE_REFUSALS[reason] : HUB_FILE_FALLBACK
}

// the hub's appDataPath (src/remote-file.ts) on a card's path: under a home's Library (`~/` or
// `/Users/<name>/`), apart from the cloud folders a sync app keeps there, are apps' settings
const appData = (path) => /^(?:~|\/Users\/[^/]+)\/Library\/(?!(?:CloudStorage|Mobile Documents)\/)/i.test(path)

/**
 * Whether a link's path may open as a copy: the hub's own rule (src/remote-file.ts linkedPathForm and
 * servablePath), so the button shows for exactly what the hub serves. Under `~/` or an allowed root but not
 * in a home's Library other than its cloud folders, at most
 * 4,096 characters, no control character, no empty segment and none that starts with `.` (so no `.`,
 * no `..` and no hidden file or folder), its name ending in a listed extension. Main checks again.
 */
export function hubFileListed(path) {
  if (typeof path !== 'string' || path.length < 2 || path.length > PATH_MAX || CONTROL.test(path) || appData(path)) return false
  let body
  if (path.startsWith('~/')) body = path.slice(2)
  else if (HUB_FILE_ROOTS.some((root) => path.startsWith(root))) body = path.slice(1)
  else return false
  if (body.split('/').some((segment) => segment === '' || segment.startsWith('.'))) return false
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 && LISTED.has(name.slice(dot).toLowerCase())
}

const rooted = (root) => typeof root === 'string' && root !== ''
// The path a link's open asks for: a repo-relative one joined to its folder, as the hub joins it. The hub
// serves a joined path only when it starts with `/` (src/remote-file.ts cardFilePaths), so for any other
// (a `~/` folder) there is none, and the link only copies.
const sentPath = (path, root) => {
  if (!rooted(root)) return path
  const joined = repoFilePath(root, path)
  return joined.startsWith('/') ? joined : null
}

/**
 * Why a file link that does not open as a copy stays on the other Mac, said after "Copied the path.":
 * a hidden segment (any that starts with `.`), then a path outside `~/` and the allowed roots or in a home's
 * Library other than its cloud folders, then a path
 * the rule takes but whose link names no owner (ONLY_THERE), and anything else (an unlisted type, a folder, a
 * malformed path, a repo-relative link whose joined path the hub does not serve) as the hub's not_a_document.
 * `path` is the link's path; `root`, a repo-relative one's folder, joined to it as the open would.
 */
export function hubFileCopyReason(path, root = null) {
  return copyReasonIn(path, root, {
    hidden: 'Hidden files stay on the other Mac.', system: 'Apps and system files stay on the other Mac.', only: ONLY_THERE, other: HUB_FILE_REFUSALS.not_a_document,
  })
}

function copyReasonIn(path, root, words) {
  if (typeof path !== 'string') return words.other
  const full = rooted(root) ? repoFilePath(root, path) : path
  if (full.split('/').some((segment) => segment.startsWith('.'))) return words.hidden
  if ((!full.startsWith('~/') && !HUB_FILE_ROOTS.some((allowed) => full.startsWith(allowed))) || appData(full)) return words.system
  return hubFileListed(sentPath(path, root)) ? words.only : words.other
}

// #787 All view: the hub view's notes and refusals with "the other Mac" replaced by a Mac's label
const labelled = (label) => ({
  unreachable: `${label}’s Inbox could not be reached. Try again.`,
  old_hub: `${label} runs an older Agent Inbox that can’t send files. Update it once on ${label}: Agent Inbox → Check for Updates…`,
  refused: `${label} didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on ${label}.`,
  not_a_document: `Only documents and images open from ${label}.`,
  not_found: `The file isn’t there on ${label}.`,
  unreadable: `${label} couldn’t read the file.`,
})

/**
 * What the person is told about a file of another Mac: `getting` while its copy is fetched, `opened` once it
 * opens, `refusal(reason)` for main's refusal word and `copyReason(path, root)` after "Copied the path.". With a
 * Mac's label (the All view) each names that Mac; with null they are the hub view's words, unchanged.
 */
export function hubFileWords(label) {
  if (typeof label !== 'string' || label === '') {
    return { getting: 'Getting the file from the other Mac…', opened: 'Opened a copy on this Mac.', refusal: hubFileRefusal, copyReason: hubFileCopyReason }
  }
  const refusals = { ...HUB_FILE_REFUSALS, ...labelled(label) }
  return {
    getting: `Getting the file from ${label}…`,
    opened: `Opened a copy from ${label}.`,
    refusal: (reason) => (typeof reason === 'string' && Object.hasOwn(refusals, reason) ? refusals[reason] : HUB_FILE_FALLBACK),
    copyReason: (path, root = null) => copyReasonIn(path, root, {
      hidden: `Hidden files stay on ${label}.`, system: `Apps and system files stay on ${label}.`, only: `This file opens only on ${label}.`, other: refusals.not_a_document,
    }),
  }
}

/** `{ kind, id }` for an item or a plan row (the entities whose text the hub reads), else null; in All (`all`) only for a merged id. */
export function hubFileEntity(entity, { all = false } = {}) {
  if (entity === null || typeof entity !== 'object' || typeof entity.id !== 'string' || !idForm(all).test(entity.id)) return null
  if (typeof entity.label === 'string') return { kind: 'row', id: entity.id }
  if (Array.isArray(entity.rows)) return null
  return typeof entity.title === 'string' && typeof entity.kind === 'string' ? { kind: 'item', id: entity.id } : null
}

/**
 * The attributes and the title a file link carries when a click opens its copy, or null: for a path
 * `hubFileListed` accepts and an entity `hubFileEntity` named. The title is `Open a copy on this Mac: <path>`.
 * `attrs` is escaped markup to put beside the link's own attributes.
 */
export function hubFileLinkAttrs(path, entity) {
  if (!hubFileListed(path) || entity === null || typeof entity !== 'object') return null
  if ((entity.kind !== 'item' && entity.kind !== 'row') || typeof entity.id !== 'string' || !(ENTITY_ID.test(entity.id) || ALL_ENTITY_ID.test(entity.id))) return null
  return { attrs: ` data-hub-file-kind="${esc(entity.kind)}" data-hub-file-id="${esc(entity.id)}"`, title: `${OPEN_COPY}: ${path}` }
}

/**
 * A file chip in another Mac's Inbox: the chip and its Copy path button as one group. A listed file's
 * chip opens its copy on a click (see hubFileLinkAttrs); any other file's chip carries PLAIN and keeps its
 * title, and a press on it says why (hubFileCopyReason). `chip(attrs, title, extraClass)` and `copy` are
 * source.js's own escaped markup; the rest is escaped here.
 */
export function hubFileGroupHtml({ chip, copy, link, entity }) {
  const open = hubFileLinkAttrs(sentPath(link.path, link.root), entity)
  return `<span class="link-file" role="group" aria-label="${esc(`File ${link.label}`)}">${open ? chip(open.attrs, open.title) : chip('', null, PLAIN)}${copy}</span>`
}

export function installHubFiles({
  desk = () => globalThis.agentInboxDesk,
  onChange = () => {},
  // #787: whether the page shows All, where an item or row is named by its merged id
  all = () => false,
} = {}) {
  let files = false
  let asks = 0
  let ready = Promise.resolve()
  const bridge = () => {
    try {
      const api = desk()
      return api && typeof api.filesAvailable === 'function' && typeof api.openFile === 'function' ? api : null
    } catch {
      return null
    }
  }

  async function ask() {
    const mine = ++asks
    const api = bridge()
    let next = false
    try {
      const answer = api ? await api.filesAvailable() : null
      next = answer !== null && typeof answer === 'object' && answer.files === true
    } catch {
      next = false
    }
    // a later ask decides; an unchanged answer repaints nothing
    if (mine !== asks || next === files) return
    files = next
    try {
      onChange()
    } catch {
      // the page's own error
    }
  }

  const first = bridge()
  if (first) {
    ready = ask()
    if (typeof first.onConnection === 'function') {
      try {
        first.onConnection(() => { ready = ask() })
      } catch {
        // no change messages: the first answer stands
      }
    }
  }

  const valid = (request) => {
    const { kind, id, path } = request ?? {}
    return (kind === 'item' || kind === 'row') && typeof id === 'string' && idForm(all()).test(id) && hubFileListed(path)
  }

  return {
    /** Whether a card's files open here as copies, from the last answer. */
    available: () => files,
    /** Resolves once the last ask has its answer. */
    ready: () => ready,
    /**
     * `{ kind, id, path }` for a file link that opens its copy on a click, else null: files open here, the
     * link carries an entity (hubFileLinkAttrs) and a listed path; a repo-relative link's path is the one
     * it names in its folder.
     */
    request(el) {
      if (!files || !el || !el.dataset) return null
      const { hubFileKind: kind, hubFileId: id, linkPath, linkRoot: root } = el.dataset
      if (typeof linkPath !== 'string') return null
      const request = { kind, id, path: sentPath(linkPath, root) }
      return valid(request) ? request : null
    },
    /**
     * One open: sends `{ kind, id, path }` through the bridge and answers `{ ok: true }`, or
     * `{ ok: false, message }` with the sentence to say (the fallback for a request that is not valid, a
     * missing bridge, a bridge that throws or an answer it does not understand). Never throws. `label`
     * (#787): the Mac the file is on, named in a refusal (hubFileWords).
     */
    async open(request, label = null) {
      const api = bridge()
      if (!files || !api || !valid(request)) return { ok: false, message: HUB_FILE_FALLBACK }
      const { kind, id, path } = request
      let answer = null
      try {
        answer = await api.openFile({ kind, id, path })
      } catch {
        answer = null
      }
      if (answer !== null && typeof answer === 'object' && answer.ok === true) return { ok: true }
      return { ok: false, message: hubFileWords(label).refusal(answer?.reason) }
    },
  }
}
