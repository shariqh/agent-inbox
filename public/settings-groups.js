// Settings as one page: every group is drawn at once in the window's scroll, and an index of the
// groups sits on the left. Each group is a section holding its heading with a Guide link (public/
// guide-sheet.js), the card its rows go in (what `pane(id)` returns), and a fold that names, as
// text, the controls it draws only in other states (public/settings-rows.js `paintFold`).
// The index is one Tab stop of real buttons, with no tab roles: a press, Enter, Space or Tab scrolls
// a group to the top and focuses its heading; the arrows, J, K, Home and End move along the index
// and scroll as they go. It follows the window's scroll by one listener read once per frame (P8).
// Nothing is kept between openings: Settings opens at the top, on the first group.
import { guideLink } from './guide-sheet.js'
import { rovingIndex } from './keys.js'

export const SETTINGS_GROUPS = Object.freeze([
  { id: 'general', label: 'General', guide: 'general' },
  { id: 'inbox', label: 'Inbox', guide: 'inbox' },
  // release 7: each of This Mac's projects with its picture or letters; this Mac's page only
  { id: 'projects', label: 'Projects', guide: 'projects' },
  { id: 'drive', label: 'Google Drive', guide: 'google-drive' },
  { id: 'files', label: 'Opening files', guide: 'opening-files' },
  { id: 'macs', label: 'Macs', guide: 'macs' },
  { id: 'agents', label: 'Agents', guide: 'agents' },
  { id: 'updates', label: 'Updates', guide: 'updates' },
].map((group) => Object.freeze(group)))

// What another Mac's page sets: its look, its Inbox and its Google Drive; a guest's has no Drive
const OTHER_MAC = new Set(['general', 'inbox', 'drive'])
const GUEST = new Set(['general', 'inbox'])

/** Eight on this Mac; General, Inbox and Google Drive on another Mac's page; General and Inbox on a guest's. */
export function groupsForView({ local, guest }) {
  if (local) return [...SETTINGS_GROUPS]
  const shown = guest ? GUEST : OTHER_MAC
  return SETTINGS_GROUPS.filter((group) => shown.has(group.id))
}

// The end of the page: within this many pixels of the bottom
const END_SLACK = 2
// The band a section must cross to be current ends this far down the window
const BAND_END = 0.3

export function renderSettingsGroups(host, { groups, documentRef = globalThis.document } = {}) {
  const win = documentRef.defaultView ?? globalThis
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const layout = make('div', 'settings-layout')
  const side = make('div', 'settings-side')
  const nav = make('nav', 'settings-nav')
  nav.setAttribute('aria-label', 'Settings groups')
  nav.append(make('p', 'settings-index-title', 'Settings'))
  side.append(nav)
  const panes = make('div', 'settings-panes')
  layout.append(side, panes)
  host.append(layout)

  const ids = []
  const entries = new Map()
  const sections = new Map()
  const headings = new Map()
  const cards = new Map()
  const folds = new Map()
  for (const { id, label, guide } of groups) {
    ids.push(id)
    const entry = make('button', 'settings-tab', label)
    entry.type = 'button'
    entry.dataset.group = id
    nav.append(entry)
    entries.set(id, entry)

    const section = make('section', 'settings-group')
    section.id = `settings-section-${id}`
    section.dataset.group = id
    section.setAttribute('aria-labelledby', `settings-heading-${id}`)
    const head = make('div', 'settings-head')
    const heading = make('h2', 'settings-heading', label)
    heading.id = `settings-heading-${id}`
    heading.tabIndex = -1
    head.append(heading, guideLink(documentRef, guide, 'Guide', label))
    const card = make('div', 'settings-list')
    card.id = `settings-group-${id}`
    const fold = make('details', 'settings-fold')
    fold.hidden = true
    section.append(head, card, fold)
    panes.append(section)
    sections.set(id, section)
    headings.set(id, heading)
    cards.set(id, card)
    folds.set(id, fold)
  }

  let current = null
  // the group last chosen by a press, a key or select(); the end of the page names it while in view
  let chosen = null
  function mark(id) {
    current = id
    for (const [key, entry] of entries) {
      const on = key === id
      if (on) entry.setAttribute('aria-current', 'true')
      else entry.removeAttribute('aria-current')
      entry.tabIndex = on ? 0 : -1
    }
  }

  function select(id, { focus = false } = {}) {
    if (!sections.has(id)) return false
    chosen = id
    mark(id)
    sections.get(id).scrollIntoView({ block: 'start' })
    if (focus) headings.get(id).focus({ preventScroll: true })
    return true
  }

  const entryOf = (event) => {
    const entry = event.target instanceof Element ? event.target.closest('.settings-tab') : null
    return entry && nav.contains(entry) ? entry : null
  }
  nav.addEventListener('click', (event) => {
    const entry = entryOf(event)
    if (entry) select(entry.dataset.group, { focus: true })
  })
  nav.addEventListener('keydown', (event) => {
    const entry = entryOf(event)
    if (!entry || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Enter' || event.key === ' ' || (event.key === 'Tab' && !event.shiftKey)) {
      // after a wheel scroll the focused entry can differ from the current group: the focused one wins
      event.preventDefault()
      select(entry.dataset.group, { focus: true })
      return
    }
    const move = event.key === 'j' ? 'ArrowDown' : event.key === 'k' ? 'ArrowUp' : event.key
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(move)) return
    event.preventDefault()
    const next = ids[rovingIndex(ids.indexOf(entry.dataset.group), move, ids.length)]
    // under 900 px the index is a static row that scrolls away: a plain focus would pull the page back to it
    entries.get(next).focus({ preventScroll: true })
    select(next)
  })

  // P8: which group is current follows the window's scroll, one pass per frame
  let asked = false
  function pass() {
    asked = false
    if (!layout.isConnected) {
      win.removeEventListener('scroll', onScroll)
      return
    }
    if (layout.closest('[hidden]')) return
    const top = parseFloat(win.getComputedStyle(documentRef.documentElement).scrollPaddingTop)
    const bandTop = Number.isFinite(top) ? top : 0
    const height = win.innerHeight
    const boxes = new Map(ids.map((id) => [id, sections.get(id).getBoundingClientRect()]))
    const crosses = (box, from, to) => box.bottom > from && box.top < to
    const scrollHeight = documentRef.documentElement.scrollHeight
    let next = null
    if (scrollHeight > height && win.scrollY + height >= scrollHeight - END_SLACK) {
      next = chosen !== null && crosses(boxes.get(chosen), bandTop, height) ? chosen : ids[ids.length - 1]
    } else if (scrollHeight > height && win.scrollY <= END_SLACK) {
      // at the top the first group is current, though under 900 px it starts below the band, under the index row
      chosen = null
      next = ids[0] ?? null
    } else {
      next = ids.find((id) => crosses(boxes.get(id), bandTop, height * BAND_END)) ?? null
    }
    if (next !== null && next !== current) mark(next)
  }
  function onScroll() {
    if (asked) return
    asked = true
    win.requestAnimationFrame(pass)
  }
  win.addEventListener('scroll', onScroll, { passive: true })

  if (ids.length > 0) mark(ids[0])

  return {
    pane: (id) => cards.get(id) ?? null,
    section: (id) => sections.get(id) ?? null,
    fold: (id) => folds.get(id) ?? null,
    select,
    current: () => current,
    reset() {
      chosen = null
      if (ids.length > 0) mark(ids[0])
      for (const fold of folds.values()) fold.open = false
    },
    side,
  }
}
