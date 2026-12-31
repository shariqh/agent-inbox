// Settings → Projects (release 7): one row for each of This Mac's open projects, in rail order: its picture or
// letters, its name, where the picture comes from, and the buttons that change it. Choose picture… takes a PNG,
// JPEG, SVG or ICO file, draws it into a square canvas and sends the PNG (at most 64 KiB) to This Mac; Use letters
// shows while a picture does; Find again searches the project's folder again, for letters and a found picture.
// Drawn on this Mac's page only (public/settings-groups.js): another Mac's page and a guest's read pictures and
// change none. Every write and the source lines go to This Mac's own routes, never through All. Every string reaches
// the page as text.
import { paintPicture } from '/project-pictures.js'

/** The most bytes a picked PNG may have: the route refuses more. */
export const PICK_MAX = 64 * 1024
// the squares a picked picture is drawn into, largest first, until its PNG fits PICK_MAX; 64 px always does
const PICK_SIZES = [128, 96, 64]
const ACCEPT = 'image/png,image/jpeg,image/svg+xml,image/x-icon,.ico'

const NO_FOLDER = 'Letters: no folder known yet'
const RESULT_WORDS = {
  none: 'Letters: no picture in its folder',
  too_large: 'Letters: the picture in its folder is over 64 KB',
  skipped: 'Letters: its folder is in Documents or another place it skips',
  no_folder: NO_FOLDER,
}
const UNREADABLE = 'That picture couldn’t be read. Choose a PNG, JPEG, SVG or ICO file.'
const NOT_SAVED = 'Agent Inbox couldn’t save that. Try again.'

/** Where a project's picture comes from, or why it shows letters, from its detail row (none: no search yet). */
export function sourceLine(detail) {
  if (detail?.from === 'picked') return 'Your picture'
  if (detail?.from === 'found' && detail.found_file) return `Found in ${detail.found_file}`
  if (detail?.from === 'letters') return 'Letters'
  return RESULT_WORDS[detail?.search_result] ?? NO_FOLDER
}

function loadImage(file, documentRef) {
  const url = URL.createObjectURL(file)
  const image = new (documentRef.defaultView ?? globalThis).Image()
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('not a picture'))
    image.src = url
  }).finally(() => URL.revokeObjectURL(url))
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

/**
 * The picture in `file` drawn centred into a 128 px square (96, then 64, while its PNG would be over PICK_MAX), as
 * base64 PNG; null for a file that is not a picture the page can draw.
 */
export async function pictureToPng(file, { load, canvas } = {}) {
  const documentRef = globalThis.document
  let image
  try {
    image = await (load ?? ((f) => loadImage(f, documentRef)))(file)
  } catch {
    return null
  }
  const width = image.naturalWidth ?? image.width
  const height = image.naturalHeight ?? image.height
  if (!(width > 0 && height > 0)) return null
  const make = canvas ?? ((size) => Object.assign(documentRef.createElement('canvas'), { width: size, height: size }))
  for (const size of PICK_SIZES) {
    const surface = make(size)
    const context = surface.getContext('2d')
    if (!context) return null
    const scale = Math.min(size / width, size / height)
    const [w, h] = [width * scale, height * scale]
    context.clearRect(0, 0, size, size)
    context.drawImage(image, (size - w) / 2, (size - h) / 2, w, h)
    const blob = await new Promise((resolve) => surface.toBlob(resolve, 'image/png'))
    if (blob && blob.size <= PICK_MAX) return base64(await blob.arrayBuffer())
  }
  return null
}

/**
 * Draws the group into `host` and returns `update()`, which redraws the rows when the projects or their pictures
 * changed, and `refresh()`, which reads the source lines and redraws: Settings calls it as it opens, so the page reads
 * them only while it shows them.
 */
export function renderProjectSettings(host, { projects, icon, markOf, onFail, onChange, fetchRef = (...args) => fetch(...args), documentRef = globalThis.document, picture }) {
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const list = make('div', 'project-settings')
  list.id = 'project-settings'
  host.append(list)
  // read only while Settings shows (refresh()); until the first read a row has no source line
  let details = null
  let drawn = null
  // a row's line under its buttons, by project, kept across a redraw until its next write
  const messages = new Map()

  async function readDetails() {
    try {
      const response = await fetchRef('/api/projects/icons/detail', { cache: 'no-store' })
      const rows = response.ok ? await response.json() : null
      if (Array.isArray(rows)) details = new Map(rows.filter((row) => typeof row?.project === 'string').map((row) => [row.project, row]))
    } catch {
      // the last lines stand
    }
  }

  async function write(project, path, body) {
    messages.delete(project)
    let ok = false
    try {
      const response = await fetchRef(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      ok = response.ok && (await response.json().catch(() => null))?.ok === true
    } catch {
      // not saved: said below
    }
    if (!ok) messages.set(project, NOT_SAVED)
    await readDetails()
    draw(true)
    if (ok) onChange?.()
  }

  function button(className, text, label, run) {
    const b = make('button', className, text)
    b.type = 'button'
    b.setAttribute('aria-label', label)
    b.addEventListener('click', run)
    return b
  }

  function rowOf(project) {
    const detail = details?.get(project)
    const v = icon(project)
    const row = make('div', 'settings-row project-row')
    row.dataset.project = project
    const mark = make('span', 'project-mark')
    if (v) paintPicture(mark, 'project-mark', project, v, { documentRef, onFail: () => onFail(project, v) })
    else {
      const { slot, letter } = markOf(project)
      mark.className = 'project-mark project-disc'
      mark.dataset.slot = slot
      mark.setAttribute('aria-hidden', 'true')
      mark.textContent = letter
    }
    const text = make('span', 'settings-row-text project-row-text')
    text.append(make('span', 'settings-row-label project-row-name', project), make('small', 'settings-row-hint project-source', details ? sourceLine(detail) : ''))
    const input = make('input', 'project-file')
    input.type = 'file'
    input.accept = ACCEPT
    input.hidden = true
    input.tabIndex = -1
    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      input.value = ''
      if (!file) return
      const png = await pictureToPng(file, picture)
      if (!png) {
        messages.set(project, UNREADABLE)
        draw(true)
        return
      }
      await write(project, '/api/projects/icon', { project, png })
    })
    const actions = make('div', 'project-row-actions')
    actions.append(button('project-choose', 'Choose picture…', `Choose picture for ${project}`, () => input.click()))
    if (v) actions.append(button('project-letters', 'Use letters', `Use letters for ${project}`, () => write(project, '/api/projects/icon/letters', { project })))
    if (!v || detail?.from === 'found') actions.append(button('project-find', 'Find again', `Find again for ${project}`, () => write(project, '/api/projects/icon/find-again', { project })))
    actions.append(input)
    const said = messages.get(project)
    if (said) {
      const line = make('small', 'project-message', said)
      line.setAttribute('role', 'status')
      text.append(line)
    }
    row.append(mark, text, actions)
    return row
  }

  // what the rows are drawn from; a redraw keeps focus on the same button of the same row
  function draw(force = false) {
    const names = projects()
    const key = JSON.stringify([names, names.map((name) => icon(name))])
    if (!force && key === drawn) return
    drawn = key
    const active = documentRef.activeElement
    const held = list.contains(active) ? [active.closest('.project-row')?.dataset.project, [...active.classList].find((c) => c.startsWith('project-'))] : null
    if (names.length === 0) list.replaceChildren(make('p', 'setup-hint project-settings-empty', 'Projects show here once an agent works in one.'))
    else list.replaceChildren(...names.map(rowOf))
    if (held?.[0] && held[1]) list.querySelector(`.project-row[data-project="${CSS.escape(held[0])}"] .${held[1]}`)?.focus({ preventScroll: true })
  }

  draw(true)
  return {
    update: () => draw(false),
    refresh: async () => {
      await readDetails()
      draw(true)
    },
  }
}
