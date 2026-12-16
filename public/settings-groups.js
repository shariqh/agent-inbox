// Settings in groups: a list of the groups on the left of Settings and the chosen group's rows on
// the right, one group at a time. The list is one tablist of real buttons: the arrow keys, Home and
// End move to a group and show it (a group draws at once), and Enter, Space or a click chooses one,
// which carries aria-selected as the page's own tabs do. The choice is kept in this page's own storage, and Settings opens on it.
// The caller fills each group's pane; `side` is the place under the list for a closing line. Above the
// panes sits the shown group's heading with the ? that opens its guide page (public/guide-sheet.js).
import { guideButton } from './guide-sheet.js'

const KEY = 'agent-inbox-settings-group'

export function renderSettingsGroups(host, {
  groups,
  storage = globalThis.localStorage,
  documentRef = globalThis.document,
} = {}) {
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const layout = make('div', 'settings-layout')
  const side = make('div', 'settings-side')
  const list = make('div', 'settings-nav')
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-label', 'Settings')
  list.setAttribute('aria-orientation', 'vertical')
  side.append(list)
  const panes = make('div', 'settings-panes')
  const head = make('div', 'settings-head')
  const heading = make('h2', 'settings-heading')
  const guide = guideButton(documentRef, groups[0].guide, groups[0].label)
  head.append(heading, guide)
  panes.append(head)
  layout.append(side, panes)
  host.append(layout)

  const tabs = new Map()
  const sections = new Map()
  const named = new Map()
  for (const { id, label, guide: page } of groups) {
    named.set(id, { label, page })
    const tab = make('button', 'settings-tab', label)
    tab.type = 'button'
    tab.id = `settings-tab-${id}`
    tab.dataset.group = id
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', `settings-group-${id}`)
    list.append(tab)
    const pane = make('section', 'settings-group')
    pane.id = `settings-group-${id}`
    pane.dataset.group = id
    pane.setAttribute('role', 'tabpanel')
    pane.setAttribute('aria-labelledby', tab.id)
    panes.append(pane)
    tabs.set(id, tab)
    sections.set(id, pane)
  }

  let current = null
  function select(id, { focus = false, keep = true } = {}) {
    if (!tabs.has(id)) return false
    current = id
    const { label, page } = named.get(id)
    heading.textContent = label
    guide.dataset.guide = page
    guide.setAttribute('aria-label', `Guide: ${label}`)
    for (const [key, tab] of tabs) {
      const on = key === id
      tab.setAttribute('aria-selected', String(on))
      tab.tabIndex = on ? 0 : -1
      sections.get(key).hidden = !on
    }
    if (keep) {
      try {
        storage?.setItem(KEY, id)
      } catch {
        // not kept: Settings opens on General next time
      }
    }
    if (focus) tabs.get(id).focus({ preventScroll: true })
    return true
  }

  list.addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('.settings-tab') : null
    if (tab && list.contains(tab)) select(tab.dataset.group)
  })
  list.addEventListener('keydown', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('.settings-tab') : null
    if (!tab || event.metaKey || event.ctrlKey || event.altKey) return
    const order = [...tabs.values()]
    const at = order.indexOf(tab)
    let next = null
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = order[(at + 1) % order.length]
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = order[(at - 1 + order.length) % order.length]
    else if (event.key === 'Home') next = order[0]
    else if (event.key === 'End') next = order[order.length - 1]
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      select(tab.dataset.group)
      return
    }
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    select(next.dataset.group, { focus: true })
  })

  let saved = null
  try {
    saved = storage?.getItem(KEY) ?? null
  } catch {
    saved = null
  }
  select(tabs.has(saved) ? saved : groups[0].id, { keep: false })

  return {
    pane: (id) => sections.get(id) ?? null,
    select,
    current: () => current,
    side,
  }
}
