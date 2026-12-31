// A project's picture (release 7): the page reads `/api/projects/icons`, `{ project: v }` for each project that draws
// one (src/viewer.ts), and draws `/api/projects/icon?p=<name as base64url>&v=<v>` in a tile where the project's
// letters would be. The name travels as base64url because the remote gate refuses `%`. A picture that fails to load,
// or loads with no width, is kept as failed for its `v`, so its project draws letters until the picture changes.

const ICON_PATH = '/api/projects/icon'

/** The UTF-8 bytes of `text` as base64url with no padding, as the route reads a name. */
export function base64url(text) {
  let binary = ''
  for (const byte of new TextEncoder().encode(String(text))) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Where a project's picture of revision `v` is read. */
export function iconSrc(project, v) {
  return `${ICON_PATH}?p=${base64url(project)}&v=${encodeURIComponent(v)}`
}

const EMPTY = Object.freeze({})

/** The list of pictures last read, and the ones that failed to load. */
export function createProjectIcons() {
  let list = EMPTY
  const failed = new Set()
  return {
    /** The list a read gave; anything that is not one reads as no pictures. */
    set(next) {
      list = next !== null && typeof next === 'object' && !Array.isArray(next) ? next : EMPTY
    },
    list: () => list,
    /** The `v` drawn for `project`, or null when it draws letters. */
    revision(project) {
      const v = typeof project === 'string' && Object.hasOwn(list, project) ? list[project] : null
      return typeof v === 'string' && v !== '' && !failed.has(`${project}\u0000${v}`) ? v : null
    },
    fail(project, v) {
      failed.add(`${project}\u0000${v}`)
    },
  }
}

/**
 * Draws `project`'s picture of revision `v` in `el`, a tile of class `className project-tile`: one image with no words
 * of its own, since the name beside it or the control's label says the project. An element already drawing that
 * picture is left alone. `data-icon="drawn"` marks a picture that loaded with a width; `onFail` runs for one that did
 * not, while the element still shows it.
 */
export function paintPicture(el, className, project, v, { onFail, documentRef = globalThis.document }) {
  const src = iconSrc(project, v)
  const tile = `${className} project-tile`
  if (el.className !== tile) el.className = tile
  el.removeAttribute('data-slot')
  el.removeAttribute('data-chars')
  el.style.removeProperty('background')
  if (el.getAttribute('aria-hidden') !== 'true') el.setAttribute('aria-hidden', 'true')
  const shown = el.firstElementChild
  if (el.childNodes.length === 1 && shown?.tagName === 'IMG' && shown.getAttribute('src') === src) return
  delete el.dataset.icon
  const img = documentRef.createElement('img')
  img.alt = ''
  img.decoding = 'async'
  img.draggable = false
  const current = () => img.parentNode === el
  img.addEventListener('load', () => {
    if (!current()) return
    if (img.naturalWidth > 0) el.dataset.icon = 'drawn'
    else onFail()
  })
  img.addEventListener('error', () => {
    if (current()) onFail()
  })
  img.setAttribute('src', src)
  el.replaceChildren(img)
}
