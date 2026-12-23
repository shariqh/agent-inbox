// Opening the links a card shows (issue #300). One delegated listener per
// document, in the capture phase so a surface that stops a click's propagation
// (the inspector card does) cannot swallow it; it never stops propagation
// itself, and only prevents the default of a link it handles.
//
// In the desktop app every detected link goes to Electron main through the one
// preload method, window.agentInboxLinks.open(), and main decides what may
// open: a web link only after its own http(s) check, a common document type
// with its default app (or the app or Quick Look a Settings → Links rule
// names), and a folder, an app, an alias, anything that could run code or any
// other type is only shown in Finder. A missing file shows its nearest existing
// folder instead, so a click on a file link always shows something. A modified
// click (⌘, ⇧, …) on a web link keeps its native behaviour, which main's
// window-open handler checks the same way.
//
// Local files open only in the viewer the app itself started and proved it
// owns. agentInboxLinks.filesAvailable() says whether this page is that viewer,
// asked once per page load and again when Settings opens (and before copying
// instead, since a reload's re-proof can finish late); main refuses file
// requests from any other page whatever this module thinks. A browser has no
// bridge at all. In both, web links keep their ordinary behaviour and a file
// link copies its path instead, saying why, and its title says "Copy path"
// (fileLinksCopy(), read when cards are drawn). Only in that viewer does a file
// chip also get Reveal and Copy path (part 2, linkFileActions()); copying is
// never a click's default there. Nothing here reaches attention, a badge or a
// count.
//
// In another Mac's Inbox (#645) the click handler asks `hubFiles` (public/hub-files.js) first: a file
// link that names its owner and a listed document opens a copy on this Mac, and what the person is
// told, from "Getting the file from the other Mac…" to the refusal's sentence, is said in the same
// status region. Any other file link copies its path as before, and says why it stays on the other Mac
// (hubFileWords' copyReason: hidden, a system location, no owner, or not a document).
//
// In the All view (#787) a file element names the Mac its record is on (`data-link-mac`). One whose Mac is not
// This Mac never reaches `agentInboxLinks`: it opens a studio copy when it carries the copy attributes, and
// otherwise copies its path and says why; its Reveal does nothing. What it says names that Mac
// (hubFileWords, the label from `labelOf`), where the hub view says "the other Mac".
//
// A repo-relative file (#324) carries the folder its card recorded
// (data-link-root): main joins the two, and refuses one whose symlinks lead
// outside that folder. Copying one copies the full path. One that folder does
// not have (a doc only on a PR branch or in another worktree) shows its nearest
// folder inside the repository, never one above it.
import { HUB_FILE_FALLBACK, hubFileWords } from './hub-files.js'
import { repoFilePath } from './source.js'
import { writeClipboard } from './structured-copy.js'

const BINDING = Symbol.for('agent-inbox.link-open')
const STATUS_MS = 2600
// a refusal from the other Mac is read more slowly than a copied path
const REFUSAL_MS = 6000
const NEVER_OPENED = new Set(['blocked', 'executable', 'special'])
// Why a file link copies instead, the same wherever it does: a browser or a
// viewer this app did not start (main's boundary, never this module's).
const COPY_NOTE = 'Files open only in Agent Inbox’s own window.'

const finderName = (platform) => (/^Mac/i.test(platform) ? 'Finder' : 'your file manager')
const usableBridge = (found) => (found && typeof found.open === 'function' ? found : null)
// A file control's path and, for a repo-relative one, its folder; in the All view (#787) also the Mac
// its record is on, which main refuses unless it is This Mac.
const fileTarget = (el) => ({ path: el.dataset.linkPath, root: el.dataset.linkRoot || null, mac: el.dataset.linkMac || null })
// a file control of another Mac's record, which only that Mac's own files reach
const elsewhere = (target) => target.mac !== null && target.mac !== 'this'
const fullPath = ({ path, root }) => (root ? repoFilePath(root, path) : path)
const folderName = (root) => String(root).split(/[\\/]+/).filter(Boolean).pop() || String(root)

// The secondary actions a file chip gets, or null where files do not open: in
// a browser, which can neither reveal a file nor needs a second way to copy
// its path, and in a viewer main has not said is its own.
export function linkFileActions({
  bridge = () => globalThis.agentInboxLinks,
  platform = globalThis.navigator?.platform ?? '',
  documentRef = globalThis.document,
} = {}) {
  if (!usableBridge(bridge()) || documentRef?.[BINDING]?.permission !== true) return null
  return { reveal: /^Mac/i.test(platform) ? 'Reveal in Finder' : 'Show in folder' }
}

function statusRegion(documentRef) {
  const existing = documentRef.getElementById('linkOpenStatus')
  if (existing) return existing
  const region = documentRef.createElement('div')
  region.id = 'linkOpenStatus'
  region.className = 'link-open-status'
  region.setAttribute('role', 'status')
  region.setAttribute('aria-live', 'polite')
  region.setAttribute('aria-atomic', 'true')
  documentRef.body?.appendChild(region)
  return region
}

// What to say once main has answered; '' when the app that opened speaks for
// itself.
export function linkOpenMessage(result, request, { finder = 'Finder' } = {}) {
  const name = request && request.kind === 'file' ? request.path : 'this link'
  if (result && result.ok === true) {
    if (result.action !== 'revealed') return ''
    if (result.reason === 'missing') {
      const where = result.folder ? `showing ${result.folder}` : 'showing its nearest folder'
      return `${folderName(name)} isn’t there; ${where} in ${finder}.`
    }
    if (result.reason === 'type') return `Shown in ${finder}: this type isn’t opened automatically.`
    return NEVER_OPENED.has(result.reason)
      ? `Shown in ${finder}. Agent Inbox never opens apps, scripts, installers or aliases.`
      : `Shown in ${finder}.`
  }
  const reason = result && typeof result.reason === 'string' ? result.reason : 'failed'
  if (reason === 'missing') return request && request.root ? `Not found in ${folderName(request.root)}: ${name}` : `${folderName(name)} isn’t there.`
  if (reason === 'outside') return `Not opened: ${name} points outside its repository.`
  if (reason === 'app-missing') return 'The app chosen in Settings → Opening files is gone. Choose another there.'
  if (reason === 'app-refused') return 'Agent Inbox won’t open links with the app chosen in Settings → Opening files. Choose another there.'
  if (reason === 'inaccessible') return `Agent Inbox can’t read ${name}`
  if (reason === 'invalid') return `Agent Inbox can’t open ${name}`
  if (reason === 'unavailable') return 'Links can’t be opened from this window.'
  return `Couldn’t open ${name}`
}

// One set of listeners per document; a later viewer boot in the same document
// replaces the handlers they forward to instead of stacking another set.
function binding(documentRef) {
  const existing = documentRef[BINDING]
  if (existing) return existing
  const created = { handlers: null, permission: null, refresh: () => Promise.resolve(false) }
  documentRef.addEventListener('click', (event) => created.handlers?.click(event), true)
  documentRef.addEventListener('keydown', (event) => created.handlers?.keydown(event), true)
  documentRef[BINDING] = created
  return created
}

// Whether a file link copies its path here instead of opening: always in a
// browser, and in the app once main has said this page is not its own viewer.
export function fileLinksCopy({ documentRef = globalThis.document, bridge = () => globalThis.agentInboxLinks } = {}) {
  if (!usableBridge(bridge())) return true
  return documentRef?.[BINDING]?.permission === false
}

// Asks main again whether this page may open local files (Settings opening,
// as Setup does). Resolves with the answer.
export function refreshLinkPermission(documentRef = globalThis.document) {
  const bound = documentRef?.[BINDING]
  return bound ? bound.refresh() : Promise.resolve(false)
}

const linkElement = (event) => {
  const target = event.target
  return target && typeof target.closest === 'function' ? target.closest('[data-link-kind]') : null
}

export function initLinkOpening({
  documentRef = globalThis.document,
  bridge = () => globalThis.agentInboxLinks,
  finder = finderName(globalThis.navigator?.platform ?? ''),
  // #645: in another Mac's Inbox, the object installHubFiles returned: `available()`, `request(el)`, `open(request)`
  hubFiles = null,
  // #787: the label of a Mac a file element names in `data-link-mac` (the All view's), or null
  labelOf = () => null,
} = {}) {
  if (!documentRef) return
  const region = statusRegion(documentRef)
  let timer = null
  // `ms` is how long the message stays; null keeps it until the next one
  const show = (message, state, ms = STATUS_MS) => {
    clearTimeout(timer)
    region.textContent = message
    if (!message) {
      delete region.dataset.state
      return
    }
    region.dataset.state = state
    if (ms === null) return
    timer = setTimeout(() => {
      region.textContent = ''
      delete region.dataset.state
    }, ms)
  }
  const hubOn = () => {
    try {
      return Boolean(hubFiles) && hubFiles.available() === true
    } catch {
      return false
    }
  }
  // the Mac a file element's words name: another Mac's label in All, else null for the hub view's words
  const labelFor = (target) => {
    try {
      const label = elsewhere(target) ? labelOf(target.mac) : null
      return typeof label === 'string' && label !== '' ? label : null
    } catch {
      return null
    }
  }
  // links whose copy is being fetched: another click on one does nothing until it answers
  const running = new WeakSet()
  const openCopy = async (el, request, label) => {
    const words = hubFileWords(label)
    running.add(el)
    el.setAttribute('aria-busy', 'true')
    show(words.getting, 'pending', null)
    try {
      const answer = await hubFiles.open(request, label)
      if (answer && answer.ok === true) show(words.opened, 'success')
      else show(answer && typeof answer.message === 'string' ? answer.message : HUB_FILE_FALLBACK, 'error', REFUSAL_MS)
    } catch {
      show(HUB_FILE_FALLBACK, 'error', REFUSAL_MS)
    } finally {
      running.delete(el)
      try {
        el.removeAttribute('aria-busy')
      } catch {
        // a link a repaint replaced
      }
    }
  }
  const api = () => usableBridge(bridge())
  const bound = binding(documentRef)
  // what this page may do is asked anew on every boot
  bound.permission = null
  let asking = null
  const readPermission = (links) => {
    if (!links || typeof links.filesAvailable !== 'function') {
      bound.permission = false
      return Promise.resolve(false)
    }
    const ask = Promise.resolve().then(() => links.filesAvailable()).then((value) => value === true, () => false)
    asking = ask
    return ask.then((permitted) => {
      if (asking === ask) bound.permission = permitted
      return permitted
    })
  }
  bound.refresh = () => readPermission(api())
  const send = async (links, request) => {
    try {
      return await links.open(request)
    } catch {
      return { ok: false, reason: 'failed' }
    }
  }
  const report = (result, request) => {
    show(linkOpenMessage(result, request, { finder }), result && result.ok === true ? 'success' : 'error')
  }
  const copyPath = async (path, note) => {
    const copied = await writeClipboard(documentRef, path).catch(() => false)
    show(copied ? `Copied the path.${note ? ` ${note}` : ''}` : 'Couldn’t copy the path.', copied ? 'success' : 'error')
  }
  // Opens (or, from a chip's Reveal, only reveals) a local file through main,
  // which shows it, or its nearest folder, in Finder whenever it does not open
  // it; copies its path only where files do not open at all.
  const openFile = async (links, target, reveal) => {
    // a page told no asks again first: its reload's re-proof may have finished
    const permitted = bound.permission === true || await readPermission(links)
    if (!permitted) return copyPath(fullPath(target), COPY_NOTE)
    const request = {
      kind: 'file', path: target.path, ...(target.root ? { root: target.root } : {}), reveal, ...(target.mac ? { mac: target.mac } : {}),
    }
    const result = await send(links, request)
    if (result && result.ok === false && result.reason === 'unowned') {
      bound.permission = false
      return copyPath(fullPath(target), COPY_NOTE)
    }
    return report(result, request)
  }

  bound.handlers = {
    click(event) {
      const links = api()
      const action = event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-link-action]') : null
      if (action) {
        event.preventDefault()
        const target = fileTarget(action)
        if (!target.path) return
        if (action.dataset.linkAction === 'copy') void copyPath(fullPath(target), '')
        else if (action.dataset.linkAction === 'reveal' && links && !elsewhere(target)) void openFile(links, target, true)
        return
      }
      const el = linkElement(event)
      if (!el) return
      if (el.dataset.linkKind === 'file') {
        event.preventDefault()
        const target = fileTarget(el)
        if (!target.path) return
        // in another Mac's Inbox, or on another Mac's record in All, a listed file that names its owner opens its
        // copy; nothing else is copied. This Mac's own file in All is never asked for as a copy.
        const request = hubOn() && target.mac !== 'this' ? hubFiles.request(el) : null
        if (request) {
          if (!running.has(el)) void openCopy(el, request, labelFor(target))
          return
        }
        if (links && !elsewhere(target)) void openFile(links, target, false)
        else void copyPath(fullPath(target), hubOn() || elsewhere(target) ? hubFileWords(labelFor(target)).copyReason(target.path, target.root) : COPY_NOTE)
        return
      }
      if (!links || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const url = el.getAttribute('href')
      if (!url) return
      event.preventDefault()
      const request = { kind: 'web', url }
      void send(links, request).then((result) => report(result, request))
    },
    // An inline file link is a role="button" anchor with no href, so Enter and
    // Space do not click it natively.
    keydown(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      const el = linkElement(event)
      if (!el || el !== event.target || el.tagName === 'BUTTON' || el.dataset.linkKind !== 'file') return
      event.preventDefault()
      el.click()
    },
  }
  void bound.refresh()
}
