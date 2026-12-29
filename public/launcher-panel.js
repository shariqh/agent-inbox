// public/launcher-panel.js: the launcher's dialog (release 4). It builds `dialog#launcher` on open,
// appends it last to body and opens it modal (L1), paints the model the app hands it, runs the keys aimed
// inside it (the app's one capture listener calls `onKey`, L2), asks before leaving a launch dialog (L9),
// and removes itself on close. The results machine is today's search box's (L6): a 120 ms debounce, an
// inert stale list, a signature that keeps the nodes when nothing changed, `aria-activedescendant`, the
// IME guard and the older-history wait (the model's `busy`). It knows nothing of the page's data: `model`
// gives what to draw, `choose` runs it.

const DEBOUNCE_MS = 120

// The rail tabs' paths (public/index.html), drawn again wherever the launcher shows their place
const HOME_ICON = '<path d="M2 7.5 8 2.5l6 5M3.5 6.5V13.5h3.5V10h2v3.5h3.5V6.5"></path>'
const FIELD_ICON = '<circle cx="7" cy="7" r="4.5"></circle><path d="m10.5 10.5 3 3"></path>'
const PLANS_ICON = '<path d="M3 2h10v12H3zM5.5 5h5M5.5 8h5M5.5 11h3"></path>'
const CARDS_ICON = '<path d="M2.7 6l1.1-2.7h8.4L13.3 6M2.7 6h10.6M3.7 6v6.7h8.6V6M6.7 12.7v-3.4h2.6v3.4"></path>'
// a session's pulse: the rail has no Agents tab, so the agents tile takes it too
const PULSE_ICON = '<path d="M2 8h3l1.5-3.5 3 7L11 8h3"></path>'
const TICK_ICON = '<path d="M3 8.5l3 3 7-7"></path>'
// the Settings control's sliders (public/index.html, #gear): the place a Setting and a Settings group open
const SETTINGS_ICON = '<path d="M2 4.25h6.5M11.5 4.25H14M2 11.75h2.5M7.5 11.75H14"></path>' +
  '<circle cx="10" cy="4.25" r="1.5"></circle><circle cx="6" cy="11.75" r="1.5"></circle>'

// A kind's 16 px line icon, for a row without a project disc (plan ruling 28). Plans, Agent cards and the
// Find row reuse their rail tabs' paths and the two Settings kinds the Settings control's; the rest are the mockup's
// shapes scaled from its 20 grid to 16 (the Guide's open book, the Action's bolt, the Mac's display).
const KIND_ICON = {
  'Go to': '<path d="M6 3.5 10.5 8 6 12.5"></path>',
  Plan: PLANS_ICON,
  'Archived plan': PLANS_ICON,
  'Agent card': CARDS_ICON,
  Session: PULSE_ICON,
  Chat: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"></path>',
  Guide: '<path d="M2.8 4c1.6-.8 3.36-.8 5.2.24v8.8c-1.84-1.04-3.6-1.04-5.2-.24zM13.2 4c-1.6-.8-3.36-.8-5.2.24v8.8c1.84-1.04 3.6-1.04 5.2-.24z"></path>',
  Note: '<path d="M3 13l1-3.5 7-7 2.5 2.5-7 7z"></path>',
  Answer: TICK_ICON,
  Finished: TICK_ICON,
  Find: FIELD_ICON,
  Setting: SETTINGS_ICON,
  'Settings group': SETTINGS_ICON,
  Action: '<path d="M8.8 2.24L4 8.8h3.68l-.64 4.96L12 7.2h-3.68z"></path>',
  Mac: '<path d="M2.8 3.6h10.4v7.2h-10.4zM6 13.2h4M8 10.8v2.4"></path>',
}

// A Do next tile's icon, top left: the icon of the place it opens (C53)
const TILE_ICON = { answer: HOME_ICON, agents: PULSE_ICON, plan: PLANS_ICON, find: FIELD_ICON }

const PLACEHOLDER = 'Type a project, an ask, a setting, an action…'
const FOOT = '<span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>↵</kbd> open or do</span><span><kbd>esc</kbd> close</span>'
const STARTING = 'New session is starting. Stop it in its dialog first.'

const nothingFound = (query) => `Nothing is called “${query}”. Try part of a name, or a word from a setting.`
const findWords = (n) => `All ${n} result${n === 1 ? '' : 's'} in Find`

/** The sub-line's first word (before the first " · ") and the rest, separator included. */
function splitSub(sub) {
  const text = String(sub ?? '')
  const at = text.indexOf(' · ')
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at)]
}

export function createLauncherPanel({ documentRef, model, choose, requestHistory, onClose = null }) {
  const doc = documentRef
  let dialog = null
  let input = null
  let results = null
  let status = null
  let foot = null
  let back = null
  let group
  let timer = null
  let busy = false
  // the query the drawn list belongs to, and the one typed (they differ while a paint waits)
  let listQuery = ''
  let wantedQuery = ''
  let signature = ''
  // what can be chosen, in order: { key, el, value } where value is what `choose` gets
  let choices = []
  let tileCount = 0
  let chosen = -1
  let leave = null
  let downOnDialog = false

  const el = (tag, className, text) => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  const svg = (inner) => {
    const span = doc.createElement('span')
    span.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${inner}</svg>`
    return span.firstElementChild
  }

  const inert = () => Boolean(timer) || busy

  function appendMarked(target, text, ranges) {
    let cursor = 0
    for (let index = 0; index < ranges.length; index += 2) {
      const start = Math.max(cursor, Math.min(text.length, ranges[index] ?? 0))
      const end = Math.max(start, Math.min(text.length, ranges[index + 1] ?? start))
      if (start > cursor) target.append(doc.createTextNode(text.slice(cursor, start)))
      if (end > start) target.append(el('mark', '', text.slice(start, end)))
      cursor = end
    }
    if (cursor < text.length) target.append(doc.createTextNode(text.slice(cursor)))
  }

  /** A record's title marks its `titleRanges`; any other title the first occurrence of the query. */
  function titleRanges(entry, query) {
    if (Array.isArray(entry.titleRanges)) return entry.titleRanges
    const q = query.trim().toLowerCase()
    if (!q) return []
    const at = String(entry.title).toLowerCase().indexOf(q)
    return at < 0 ? [] : [at, at + q.length]
  }

  function keysEl(keys, withReopen) {
    const words = String(keys ?? '').split(' ').filter(Boolean)
    if (!words.length && !withReopen) return null
    const span = el('span', 'search-result-keys')
    for (const word of words) span.append(el('kbd', '', word))
    if (withReopen) {
      const reopen = el('button', 'search-result-reopen', 'Reopen')
      reopen.type = 'button'
      reopen.setAttribute('aria-hidden', 'true')
      reopen.tabIndex = -1
      span.append(reopen)
    }
    return span
  }

  function iconEl(entry) {
    const icon = el('span', 'search-result-icon')
    if (entry.disc !== undefined) {
      const disc = el('span', 'project-disc')
      disc.setAttribute('aria-hidden', 'true')
      if (entry.disc) {
        disc.dataset.slot = String(entry.disc.slot)
        disc.textContent = String(entry.disc.letter)
      }
      icon.append(disc)
    } else if (KIND_ICON[entry.kind]) {
      icon.append(svg(KIND_ICON[entry.kind]))
    }
    return icon
  }

  function optionEl(entry, query) {
    const option = el('div', 'search-result')
    option.setAttribute('role', 'option')
    option.setAttribute('aria-selected', 'false')
    option.tabIndex = -1
    option.dataset.entry = entry.id
    if (entry.targetId) option.dataset.searchTarget = entry.targetId
    if (entry.alt) option.setAttribute('aria-keyshortcuts', 'Meta+Enter')
    const main = el('span', 'search-result-main')
    appendMarked(main, String(entry.title), titleRanges(entry, query))
    option.append(iconEl(entry), main)
    if (entry.later) {
      const tags = el('span', 'search-result-tags')
      tags.append(el('span', 'search-result-later', 'Later'))
      option.append(tags)
    }
    const [kind, rest] = splitSub(entry.sub)
    const context = el('span', 'search-result-context')
    context.append(el('span', 'search-result-kind', kind))
    if (rest) context.append(doc.createTextNode(rest))
    option.append(context)
    if (entry.match) {
      const match = el('span', 'search-result-match')
      const value = el('span', 'search-result-match-value')
      appendMarked(value, String(entry.match.text), entry.match.ranges ?? [])
      match.append(el('span', 'search-result-match-source', entry.match.label), doc.createTextNode(' · '), value)
      option.append(match)
    }
    const keys = keysEl(entry.keys, Boolean(entry.alt))
    if (keys) option.append(keys)
    return option
  }

  function tileEl({ tile, picture }) {
    const node = el('div', 'launcher-tile')
    node.setAttribute('role', 'option')
    node.setAttribute('aria-selected', 'false')
    node.tabIndex = -1
    node.dataset.tile = tile.id
    if (TILE_ICON[tile.id]) {
      const icon = svg(TILE_ICON[tile.id])
      icon.setAttribute('class', 'launcher-tile-icon')
      node.append(icon)
    }
    node.append(el('span', 'launcher-tile-title', tile.title), el('span', 'launcher-tile-sub', tile.sub))
    // the picture is launcher.js's markup, every value in it escaped there
    if (picture) node.insertAdjacentHTML('beforeend', picture)
    const keys = keysEl(tile.keys, false)
    if (keys) node.append(keys)
    return node
  }

  function groupEl(kind, label, index) {
    const node = el('div', 'search-result-group')
    node.setAttribute('role', 'group')
    node.dataset.launcherKind = kind
    const id = `search-result-group-${index}`
    node.setAttribute('aria-labelledby', id)
    const head = el('span', 'search-result-group-label', label)
    head.id = id
    node.append(head)
    return node
  }

  /** What the model gives, as the list's choices and a signature of everything drawn. */
  function layout(view, query) {
    const next = []
    const drawn = []
    for (const shown of view.tiles ?? []) {
      next.push({ key: `tile:${shown.tile.id}`, value: shown.tile, shown })
      drawn.push(['tile', shown.tile.id, shown.tile.title, shown.tile.sub, shown.tile.keys, shown.picture])
    }
    const recent = view.recent ?? []
    for (const entry of recent) next.push({ key: `recent:${entry.id}`, value: entry, entry })
    const groups = view.groups ?? []
    for (const g of groups) for (const entry of g.items) next.push({ key: entry.id, value: entry, entry })
    for (const { entry } of next.filter((c) => c.entry)) {
      drawn.push([entry.id, entry.kind, entry.title, entry.sub, entry.keys, entry.match ?? null, Boolean(entry.later),
        entry.titleRanges ?? null, entry.targetId ?? null, entry.disc === undefined ? 'icon' : entry.disc, Boolean(entry.alt)])
    }
    const findCount = Number(view.findCount) || 0
    if (findCount > 0 && query.trim()) {
      next.push({ key: 'find', value: { id: 'find', kind: 'Find', action: { type: 'find', query: query.trim() } }, find: findCount })
    }
    const sig = JSON.stringify([query, drawn, recent.length, groups.map((g) => [g.kind, g.label, g.items.length]), findCount])
    return { next, sig, tiles: (view.tiles ?? []).length, recent, groups, findCount }
  }

  function draw(plan, query) {
    results.replaceChildren()
    let n = 0
    const nodes = []
    const stamp = (node) => {
      node.id = `search-result-${n++}`
      nodes.push(node)
      return node
    }
    if (plan.tiles) {
      const wrap = el('div', 'launcher-empty')
      const row = el('div', 'launcher-tiles')
      row.setAttribute('role', 'group')
      row.setAttribute('aria-label', 'Do next')
      for (const choice of plan.next.slice(0, plan.tiles)) row.append(stamp(tileEl(choice.shown)))
      wrap.append(row)
      results.append(wrap)
    }
    let groupIndex = 0
    if (plan.recent.length) {
      const node = groupEl('Recent', 'Recent', groupIndex++)
      for (const entry of plan.recent) node.append(stamp(optionEl(entry, '')))
      results.append(node)
    }
    for (const g of plan.groups) {
      const node = groupEl(g.kind, g.label, groupIndex++)
      for (const entry of g.items) node.append(stamp(optionEl(entry, query)))
      results.append(node)
    }
    const last = plan.next.at(-1)
    if (last?.find) {
      const find = el('div', 'search-result search-result-find')
      find.setAttribute('role', 'option')
      find.setAttribute('aria-selected', 'false')
      find.tabIndex = -1
      const icon = el('span', 'search-result-icon')
      icon.append(svg(KIND_ICON.Find))
      find.append(icon, el('span', 'search-result-main', findWords(last.find)))
      results.append(stamp(find))
    }
    if (!nodes.length && query.trim()) results.append(el('div', 'launcher-empty', nothingFound(query.trim())))
    return nodes
  }

  function setChosen(index) {
    chosen = choices.length ? Math.max(-1, Math.min(index, choices.length - 1)) : -1
    for (const [i, choice] of choices.entries()) {
      choice.el.setAttribute('aria-selected', String(i === chosen))
    }
    const node = choices[chosen]?.el
    if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
    syncActive()
  }

  function syncActive() {
    if (!input) return
    const node = choices[chosen]?.el
    if (node && !inert()) input.setAttribute('aria-activedescendant', node.id)
    else input.removeAttribute('aria-activedescendant')
  }

  function markStale() {
    if (!results) return
    if (inert()) {
      results.setAttribute('aria-busy', 'true')
      results.dataset.updating = 'true'
      results.setAttribute('inert', '')
    } else {
      results.removeAttribute('aria-busy')
      delete results.dataset.updating
      results.removeAttribute('inert')
    }
    syncActive()
  }

  /** Paints `model(query, group)`: kept stale while busy, rewritten only when the signature changed. */
  function paint() {
    if (!dialog) return
    const query = wantedQuery
    const view = model(query, group)
    busy = Boolean(view?.busy)
    status.textContent = view?.status ?? ''
    if (busy) {
      markStale()
      return
    }
    const plan = layout(view, query)
    const keep = listQuery === query
    const before = choices[chosen]
    const beforeIndex = chosen
    if (plan.sig !== signature) {
      const nodes = draw(plan, query)
      choices = plan.next.map((choice, i) => ({ ...choice, el: nodes[i] }))
      signature = plan.sig
    } else {
      choices = plan.next.map((choice, i) => ({ ...choice, el: choices[i].el }))
    }
    tileCount = plan.tiles
    listQuery = query
    markStale()
    if (!keep) {
      setChosen(choices.length ? 0 : -1)
      return
    }
    const same = before ? choices.findIndex((c) => c.key === before.key) : -1
    if (same >= 0) setChosen(same)
    else if (beforeIndex >= 0) setChosen(Math.min(beforeIndex, choices.length - 1))
    else setChosen(choices.length ? 0 : -1)
  }

  function run(index, how) {
    const choice = choices[index]
    if (!choice || inert()) return
    if (how === 'alt' && !choice.value.alt) return
    choose(choice.value, how)
  }

  function indexOf(node) {
    const option = node instanceof Element ? node.closest('[role="option"]') : null
    if (!option || !results?.contains(option)) return -1
    return choices.findIndex((c) => c.el === option)
  }

  function onInput() {
    if (leave) endLeave('stay')
    if (timer) clearTimeout(timer)
    group = undefined
    wantedQuery = input.value
    timer = setTimeout(() => {
      timer = null
      paint()
    }, DEBOUNCE_MS)
    markStale()
    requestHistory()
  }

  function build() {
    dialog = el('dialog', 'launcher')
    dialog.id = 'launcher'
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', 'Go to or do anything')
    const fieldRow = el('div', 'launcher-field')
    fieldRow.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${FIELD_ICON}</svg>`
    input = el('input')
    input.id = 'launcherInput'
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-controls', 'searchResults')
    input.setAttribute('aria-expanded', 'true')
    input.setAttribute('aria-autocomplete', 'list')
    input.setAttribute('autocomplete', 'off')
    input.setAttribute('spellcheck', 'false')
    input.setAttribute('placeholder', PLACEHOLDER)
    const cap = el('kbd', '', 'esc')
    cap.setAttribute('aria-hidden', 'true')
    fieldRow.append(input, cap)
    const body = el('div', 'launcher-body')
    results = el('div')
    results.id = 'searchResults'
    results.setAttribute('role', 'listbox')
    results.setAttribute('aria-label', 'Results')
    body.append(results)
    status = el('span', 'visually-hidden')
    status.id = 'searchStatus'
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    foot = el('div', 'launcher-foot')
    foot.id = 'launcherFoot'
    foot.innerHTML = FOOT
    dialog.append(fieldRow, body, status, foot)

    input.addEventListener('input', onInput)
    results.addEventListener('pointerdown', (event) => {
      if (indexOf(event.target) >= 0) event.preventDefault()
    })
    results.addEventListener('pointermove', (event) => {
      const index = indexOf(event.target)
      if (index >= 0 && index !== chosen && !inert()) setChosen(index)
    })
    results.addEventListener('click', (event) => {
      const index = indexOf(event.target)
      if (index < 0 || inert()) return
      const reopen = event.target instanceof Element && event.target.closest('.search-result-reopen')
      setChosen(index)
      run(index, reopen ? 'alt' : 'enter')
    })
    foot.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button[data-leave]') : null
      if (!button) return
      if (button.dataset.leave !== 'go') {
        stayNow()
        return
      }
      // the foot comes back and the field keeps the keys; closing is the caller's
      input?.focus()
      endLeave('go')
    })
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault()
      close()
    })
    // L1: a close by the browser that skipped cancel (a close watcher) leaves no closed aria-modal node in body; the
    // panel's own close() queues this event after the node is gone, so it runs nothing then
    const node = dialog
    node.addEventListener('close', () => {
      if (dialog === node) close()
    })
    dialog.addEventListener('pointerdown', (event) => {
      downOnDialog = event.target === dialog
      // L2: a press on no control (a group label, the status, the field row's icon, the foot's words, the padding)
      // keeps focus in the field, so keys stay aimed inside the launcher; the field and the foot's buttons take it
      const target = event.target instanceof Element ? event.target : null
      if (!target?.closest('input, button')) event.preventDefault()
    })
    dialog.addEventListener('click', (event) => {
      const fromBackdrop = downOnDialog && event.target === dialog
      downOnDialog = false
      if (!fromBackdrop) return
      const box = dialog.getBoundingClientRect()
      const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
      if (outside) close()
    })
  }

  function open({ group: wanted } = {}) {
    if (dialog) return
    const active = doc.activeElement
    back = active && active !== doc.body && active !== doc.documentElement ? active : null
    group = wanted
    busy = false
    listQuery = ''
    wantedQuery = ''
    signature = ''
    choices = []
    chosen = -1
    tileCount = 0
    build()
    doc.body.append(dialog)
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    input.focus()
    paint()
    requestHistory()
  }

  function close({ restoreFocus = true } = {}) {
    if (!dialog) return
    if (timer) clearTimeout(timer)
    timer = null
    if (leave) endLeave('stay')
    const node = dialog
    // removal alone takes the dialog out of the top layer; close() would first move focus back to where it was
    // at showModal, before the landing moves it
    if (restoreFocus && typeof node.close === 'function' && node.open) node.close()
    node.remove()
    dialog = input = results = status = foot = null
    choices = []
    chosen = -1
    busy = false
    const way = back
    back = null
    if (restoreFocus) {
      const target = way && way.isConnected && !way.closest('[inert]') ? way : doc.getElementById('search')
      target?.focus({ preventScroll: true })
      // a way back that is connected but not drawn (a [hidden] section, display none) refuses focus: #search takes it
      if (target === way && doc.activeElement !== way) doc.getElementById('search')?.focus({ preventScroll: true })
    }
    // WC-3: every close, the caller's or the panel's own (Escape, Stay, a backdrop press, a browser's close), is told
    onClose?.({ restoreFocus })
  }

  /** The foot's own content again, and the question's promise settled. */
  function endLeave(answer) {
    const pending = leave
    leave = null
    if (foot) foot.innerHTML = FOOT
    pending?.resolve(answer)
  }

  function stayNow() {
    close()
  }

  function askLeave({ words, starting = false }) {
    if (!dialog) return Promise.resolve('stay')
    if (leave) endLeave('stay')
    const wrap = el('div', 'launcher-leave')
    const text = el('p', '', starting ? STARTING : words)
    text.id = 'launcherLeaveText'
    const stay = el('button', '', 'Stay')
    stay.type = 'button'
    stay.dataset.leave = 'stay'
    stay.setAttribute('aria-describedby', 'launcherLeaveText')
    wrap.append(text, stay)
    if (!starting) {
      const go = el('button', '', 'Leave')
      go.type = 'button'
      go.dataset.leave = 'go'
      wrap.append(go)
    }
    foot.replaceChildren(wrap)
    stay.focus()
    return new Promise((resolve) => {
      leave = { resolve }
    })
  }

  /** Tab and Shift Tab: the field and the foot's buttons in a ring while asked, else nothing. */
  function tab(event) {
    event.preventDefault()
    if (!leave) return true
    const ring = [input, ...foot.querySelectorAll('button[data-leave]')]
    const at = ring.indexOf(doc.activeElement)
    const step = event.shiftKey ? -1 : 1
    ring[(at + step + ring.length) % ring.length]?.focus()
    return true
  }

  function onKey(event) {
    if (!dialog || event.isComposing || event.keyCode === 229) return false
    const onFoot = event.target instanceof Element && Boolean(event.target.closest('#launcherFoot button'))
    if (event.key === 'Tab') return tab(event)
    if (event.key === 'Escape') {
      event.preventDefault()
      if (onFoot) stayNow()
      else close()
      return true
    }
    if (onFoot) return false
    const down = event.key === 'ArrowDown'
    if (down || event.key === 'ArrowUp') {
      event.preventDefault()
      if (inert() || !choices.length) return true
      const n = choices.length
      const start = chosen < 0 ? (down ? -1 : 0) : chosen
      setChosen((start + (down ? 1 : -1) + n) % n)
      return true
    }
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !inert() && chosen >= 0 && chosen < tileCount) {
      event.preventDefault()
      const next = chosen + (event.key === 'ArrowRight' ? 1 : -1)
      if (next >= 0 && next < tileCount) setChosen(next)
      return true
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      run(chosen, event.metaKey || event.ctrlKey ? 'alt' : 'enter')
      return true
    }
    return false
  }

  return {
    open,
    close,
    isOpen: () => Boolean(dialog),
    query: () => input?.value ?? '',
    refresh: () => {
      if (dialog && !timer) paint()
    },
    askLeave,
    onKey,
  }
}
