// The strip that says whose Inbox is on screen (#617 PR 3c; design
// docs/superpowers/specs/2026-11-17-remote-inbox-design.md §3.3), and since #787 the switch between
// This Mac, the hub and All (docs/superpowers/specs/2026-12-17-both-macs-design.md).
//
// While another Mac's Inbox is shown, its page fills a view laid over this window, and that page
// controls every pixel of it and chooses its own label. So what says whose Inbox is on screen is
// drawn by this Mac's own page, which keeps running underneath, in the inset electron/hub-view.cjs
// leaves free above the view: the switch This Mac · <label> · All with the one on screen pressed, and
// the hub's status in a word while it is not online. In the All view, and with This Mac on screen,
// the page on screen is this one: the strip is a bar above it, and the page moves down by its height
// (`body.hub-strip-bar`). The page keeps that space under the hub's view too, so switching back
// moves nothing.
//
// Drawn only on this Mac's own page (agentInboxConnect exists and agentInboxDesk says `local`), and
// only while `agentInboxConnect.view()` names a stored Mac, in three modes: 'hub' (the stored Mac's
// view shows), 'all' (the All view) and 'this' (This Mac shows, so the switch stays at the top
// whenever another Mac is connected). With no stored Mac it is not in the document at all, and with
// This Mac on screen it is not drawn either once the stored Mac has refused this one (hub.state is
// `refused`: the other Mac is not connected). Main shows the hub only while this page is the one the
// app owns (hub-view.cjs, mayShow), the only page that hears agentInboxConnect.
//
// While the hub's view shows, this Mac's page is hidden under it, so it acts only through the
// strip: everything else on the page is `inert`, and every key aimed outside the strip is stopped
// before any of the page's own handlers (Tab moves to This Mac). Both end the moment it goes. One key
// is stopped but not cancelled: Cmd+, pressed once, which the app menu's Settings… then acts on. In
// the All view and on This Mac the page is live and nothing is stopped.
//
// An answer that is not `available: true` (the preload turns every failed call into one) says
// nothing about what is on top: the strip stays as it is and reads again, backing off, until main
// answers. This Mac is never disabled: it asks main, over this Mac's own IPC, which works whether or
// not the other Mac can be reached. All is enabled only while All's status says it is available. The
// label is set with textContent. The state word carries `data-state`, named for the state it says,
// while it says anything, for the stylesheet's mark before it.
import { allOfferWords } from '/all-view.js'
import { sharedNote, sharedOf, stateWord } from '/connect-settings.js'
import { macClock } from '/mac.js'

/** CSS pixels; electron/hub-view.cjs's HUB_STRIP_HEIGHT, pinned equal by test/dom/hub-strip.test.ts. */
export const HUB_STRIP_HEIGHT = 36

// the waits before reading again after an answer that did not answer, in milliseconds
const BACK_OFF = [1000, 2000, 4000, 8000, 15000, 30000]
// the wait between reads of All's status while This Mac is on screen, the page's own poll interval: no one else
// reads it then (the page reads it each round only in All), and the state word beside the switch follows it
const STATUS_EVERY = 3000
const KEY_EVENTS = ['keydown', 'keypress', 'keyup']

/**
 * The Settings… menu item's key, pressed once: Cmd+, going down with no other modifier. The strip is
 * drawn on a Mac only, where the menu item answers to Cmd and not to Ctrl, and a held key must not
 * reach the menu again and again.
 */
const settingsShortcut = (event) =>
  event.type === 'keydown' && event.key === ',' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat

export function installHubStrip({
  connect = () => globalThis.agentInboxConnect,
  desk = () => globalThis.agentInboxDesk,
  documentRef = globalThis.document,
  setTimeout: later = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: cancel = (handle) => globalThis.clearTimeout(handle),
  // told at each answer from main which Inbox is on top, after the page was covered or uncovered
  // for it: the stored Mac's id, or null for This Mac (and for the All view)
  onShowing = null,
  // #787: All's status read now ({ available, reason, macs }, or null), public/all-view.js offer()
  allStatus = null,
} = {}) {
  const api = connect()
  if (!api || typeof api.view !== 'function' || typeof api.show !== 'function') return null
  const win = documentRef.defaultView
  let strip = null
  let word = null
  let note = null
  let back = null
  let hubChoice = null
  let allChoice = null
  // what the strip shows: 'hub' (the hub's view covers this page), 'all' or 'this'; null while it is not drawn
  let drawn = null
  // main's last answer that drew the strip, and All's last status
  let held = null
  let status = null
  let statusReads = 0
  let reads = 0
  let retry = null
  let statusTimer = null
  let misses = 0
  let stopped = false
  // the elements this strip made inert, and only those, so what was inert before stays inert
  const madeInert = new Set()
  let watcher = null

  const shown = () => strip !== null && strip.isConnected
  // the hub's view is on top, so this page is hidden under it
  const covering = () => shown() && drawn === 'hub'

  // ── this Mac's hidden page acts only through the strip ─────────────────
  function guardKey(event) {
    if (!covering()) return
    // wherever the key is aimed: with the triage deck open the page's handler acts on a digit even
    // when a button has focus, so `1` pressed on This Mac answered a hidden question
    event.stopImmediatePropagation()
    // inside the strip the browser's own action stays: Enter and Space press This Mac
    if (strip.contains(event.target)) return
    // Cmd+, is the app menu's (Settings…): not cancelled, so the menu acts on it wherever the
    // keyboard is, as main does when it is pressed in the other Mac's view (electron/hub-view.cjs)
    if (settingsShortcut(event)) return
    event.preventDefault()
    if (event.type === 'keydown' && event.key === 'Tab') back.focus({ preventScroll: true })
  }

  function makeInert(element) {
    if (element === strip || element.nodeType !== 1 || element.hasAttribute('inert')) return
    element.setAttribute('inert', '')
    madeInert.add(element)
  }

  function cover() {
    for (const child of [...documentRef.body.children]) makeInert(child)
    if (watcher === null && typeof win?.MutationObserver === 'function') {
      watcher = new win.MutationObserver((records) => {
        if (!covering()) return
        for (const record of records) for (const node of record.addedNodes) makeInert(node)
      })
      watcher.observe(documentRef.body, { childList: true })
    }
  }

  function uncover() {
    watcher?.disconnect()
    watcher = null
    for (const element of madeInert) element.removeAttribute('inert')
    madeInert.clear()
  }

  // ── the strip ──────────────────────────────────────────────────────────
  // what a press on a button does: main shows that Inbox, then the strip reads the view again
  function showTo(to) {
    return Promise.resolve()
      .then(() => api.show(to))
      .catch(() => null)
      .then(() => refresh())
  }

  function choice(className, text, target) {
    const button = documentRef.createElement('button')
    button.type = 'button'
    button.className = className
    button.textContent = text
    button.addEventListener('click', () => {
      const to = target()
      if (to === undefined) return
      void showTo(to)
    })
    return button
  }

  // the buttons the strip draws now, as plain data for the launcher's Mac rows (release 4)
  function listChoices() {
    if (!shown() || held === null) return []
    const out = []
    for (const [button, to] of [
      [back, null],
      [hubChoice, typeof held.hub?.id === 'string' ? held.hub.id : undefined],
      [allChoice, 'all'],
    ]) {
      if (to === undefined || button.hidden) continue
      out.push({
        to,
        label: button.textContent ?? '',
        disabled: button.disabled,
        current: button.getAttribute('aria-pressed') === 'true',
      })
    }
    return out
  }

  function build() {
    strip = documentRef.createElement('div')
    strip.id = 'hubStrip'
    strip.className = 'hub-strip'
    strip.setAttribute('role', 'region')
    strip.setAttribute('aria-label', 'Whose Inbox is on screen')
    strip.style.height = `${HUB_STRIP_HEIGHT}px`
    word = documentRef.createElement('span')
    word.className = 'hub-strip-state'
    note = documentRef.createElement('span')
    note.className = 'hub-strip-note'
    // the hub's id as main named it in the view, never one from a record
    back = choice('hub-strip-back', 'This Mac', () => null)
    hubChoice = choice('hub-strip-hub', '', () => (typeof held?.hub?.id === 'string' ? held.hub.id : undefined))
    allChoice = choice('hub-strip-all', 'All', () => 'all')
    const choices = documentRef.createElement('span')
    choices.className = 'hub-strip-switch'
    choices.append(back, hubChoice, allChoice)
    strip.append(word, note, choices)
  }

  // the hub's state word in the All view and on This Mac: only while it is not online
  function allWord(entry, label) {
    if (entry?.state === 'checking') return 'checking'
    if (entry?.state === 'offline') {
      const since = macClock(entry.since)
      return since === null ? `${label} offline` : `${label} offline since ${since}`
    }
    if (entry?.state === 'needs_update') return `${label} needs update`
    return ''
  }

  // the name of the state the word shows, for the stylesheet: the view on screen decides which table
  function stateName(entry, hub) {
    if (drawn !== 'hub') {
      if (entry?.state === 'checking') return 'checking'
      if (entry?.state === 'offline') return 'offline'
      if (entry?.state === 'needs_update') return 'needs-update'
      return null
    }
    if (hub.state === 'online') return null
    if (hub.state === 'refused') return 'refused'
    if (hub.state === 'retrying') return hub.reason === 'connecting' ? 'connecting' : 'retrying'
    return 'checking'
  }

  function paintChoices() {
    const hub = held.hub
    const guest = hub.guest === true || sharedOf(hub) !== null
    const entry = status?.macs.find((mac) => mac.id === hub.id) ?? null
    hubChoice.textContent = hub.label
    back.setAttribute('aria-pressed', String(drawn === 'this'))
    hubChoice.setAttribute('aria-pressed', String(drawn === 'hub'))
    allChoice.setAttribute('aria-pressed', String(drawn === 'all'))
    const available = !guest && status?.available === true
    allChoice.disabled = !available
    const why = available ? null : allOfferWords(guest ? 'guest' : status?.reason, hub.label)
    if (why === null) allChoice.removeAttribute('title')
    else allChoice.title = why
    // a hub that removed this Mac has nothing to show in All: the strip offers This Mac only
    const removed = drawn === 'all' && entry?.state === 'refused'
    hubChoice.hidden = removed
    allChoice.hidden = removed
    note.textContent = guest ? sharedNote(hub).replace(/^: /, '') : ''
    word.textContent = drawn !== 'hub' ? allWord(entry, hub.label) : hub.state === 'online' ? '' : stateWord(hub)
    // keyed on the text, so the mark and the word can never disagree
    if (word.textContent === '') word.removeAttribute('data-state')
    else word.setAttribute('data-state', stateName(entry, hub) ?? 'checking')
  }

  function paint(view) {
    const hub = view.hub !== null && typeof view.hub === 'object' && typeof view.hub.id === 'string' ? view.hub : null
    const showing = hub !== null && typeof view.showing === 'string' && view.showing === hub.id ? hub : null
    // the other Mac has refused this one: with This Mac on screen there is nothing connected to switch to
    const next = showing !== null ? 'hub' : hub === null ? null : view.mode === 'all' ? 'all' : hub.state === 'refused' ? null : 'this'
    if (next === null) {
      drawn = null
      held = null
      if (strip !== null) strip.remove()
      uncover()
      documentRef.body.classList.remove('hub-strip-bar')
    } else {
      if (strip === null) build()
      drawn = next
      held = view
      paintChoices()
      if (documentRef.body.firstElementChild !== strip) documentRef.body.prepend(strip)
      // the page keeps its 36 px under the other Mac's view too, so coming back to it moves nothing
      documentRef.body.classList.add('hub-strip-bar')
      if (next === 'hub') cover()
      else uncover()
      void readStatus()
    }
    watchStatus()
    // told last: for This Mac the page is no longer inert by now, so the listener may give it the keyboard
    try {
      if (typeof onShowing === 'function') onShowing(showing === null ? null : showing.id)
    } catch {
      // the strip is drawn whatever the listener does
    }
  }

  // All's status, read once per answer from main and every STATUS_EVERY while This Mac is on screen
  // (watchStatus); a read that fails keeps the last one
  async function readStatus() {
    if (typeof allStatus !== 'function') return
    const mine = ++statusReads
    let next = null
    try {
      next = await allStatus()
    } catch {
      next = null
    }
    if (mine !== statusReads || stopped) return
    setStatus(next)
  }

  function watchStatus() {
    if (drawn !== 'this' || typeof allStatus !== 'function' || stopped) {
      if (statusTimer !== null) cancel(statusTimer)
      statusTimer = null
      return
    }
    if (statusTimer !== null) return
    statusTimer = later(() => {
      statusTimer = null
      if (drawn === 'this') void readStatus().finally(watchStatus)
      else watchStatus()
    }, STATUS_EVERY)
  }

  function setStatus(next) {
    if (next === null || typeof next !== 'object' || !Array.isArray(next.macs)) return
    status = next
    if (shown() && held !== null) paintChoices()
  }

  function readAgain() {
    if (retry !== null || stopped) return
    const wait = BACK_OFF[Math.min(misses, BACK_OFF.length - 1)]
    misses += 1
    retry = later(() => {
      retry = null
      void refresh()
    }, wait)
  }

  async function refresh() {
    const mine = ++reads
    let view = null
    try {
      view = await api.view()
    } catch {
      view = null
    }
    if (mine !== reads || stopped) return
    // not main's answer: nothing on screen changes, and the strip asks again
    if (view === null || typeof view !== 'object' || view.available !== true) {
      readAgain()
      return
    }
    misses = 0
    if (retry !== null) {
      cancel(retry)
      retry = null
    }
    paint(view)
  }

  function stop() {
    stopped = true
    watchStatus()
    for (const type of KEY_EVENTS) win?.removeEventListener(type, guardKey, true)
    if (retry !== null) cancel(retry)
    retry = null
    uncover()
    strip?.remove()
    documentRef.body.classList.remove('hub-strip-bar')
  }

  void (async () => {
    const deskApi = desk()
    let local = false
    try {
      const answer = deskApi && typeof deskApi.connection === 'function' ? await deskApi.connection() : null
      local = answer !== null && typeof answer === 'object' && answer.mode === 'local'
    } catch {
      local = false
    }
    if (!local || stopped) return
    // on the window, in the capture phase: before every handler the page has on its document
    for (const type of KEY_EVENTS) win?.addEventListener(type, guardKey, true)
    if (typeof api.onChange === 'function') api.onChange(() => { void refresh() })
    await refresh()
  })()
  return {
    refresh,
    stop,
    /** The strip's buttons now, in its order, those not hidden; empty while no strip is drawn. */
    choices: listChoices,
    /** The press of that button, when the strip offers it and it is not disabled; nothing otherwise. */
    show(to) {
      return listChoices().some((c) => c.to === to && !c.disabled) ? showTo(to) : Promise.resolve()
    },
    /** The page read All's status on its own round: newer than any read of the strip's still in flight. */
    status(next) {
      statusReads += 1
      setStatus(next)
    },
  }
}
