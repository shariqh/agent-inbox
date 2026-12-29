// public/chats-view.js
// The chats in Find (#586; UX pass, slice 4, step B: the Chats page folded into Find's Chats chip,
// docs/architecture/chats.md). It reads /api/chats only when Find is entered (and the list is
// missing or over a minute old), on Refresh or Retry, when Show all changes, and after a refusal
// that may have changed a row: never from the poll. It paints nothing on its own: Find's frame
// (app.js renderFind) draws the rows, keyed `chat:<tool>:<id>`, and asks this view to paint a chat
// row's one action slot and its open body, the line under the chips and the failure line at the
// list's foot. Every change here asks app.js for that frame (`changed`), which goes through the
// page's gated render. Every open, busy and confirmed state lives here, so a frame redraws it.
// Chat text (title, project, branch, folder) is untrusted: textContent and attributes only. The
// one markup write is the PR link, from textLinkHtml.
// PR 3: in the desktop app's own window on macOS (the preload's agentInboxChats says so), a row's
// slot holds Resume, which asks main to open the chat in the chosen terminal; main reads the folder
// from the index itself. The slot is chosen by whether that bridge exists, never by main's answer,
// so it never swaps under a press: Resume is drawn off with "Checking…" until main answers, and
// with main's reason when this window cannot resume. Without the bridge the slot holds Copy resume.
// #586 phase 2: in the window main grants launches, with the driven-sessions switch on, each
// Copilot row's body also gets Continue here…, which opens launch-ui.js's dialog; a chat one of this
// app's launches holds gets Show session in its slot, Live "· here" while that launch runs, and
// Resume and Copy resume off. The link is the launches the page already reads with the switch on
// (each launch's chat_id); with the switch off none of this is drawn or read.
// #787 All: a chat of another Mac (its id carries that Mac's prefix) is listed and opened here, but nothing is run
// for it: its slot holds Copy resume with the command to run there, Resume and Continue here… are never drawn or
// sent (the preload refuses its prefixed id as well), and its body names its Mac and says its folder is there.
// A Mac whose records have left (public/all-view.js `present`) takes its chats off the list on the next frame.
// Jump to session (#586): in any window, a live chat the list names a session for gets Jump to
// session in its body, which asks the app to open that session's card.
// Token counts (#693): a read counts only while Settings' "Count tokens in chats" is on and the chats
// are on screen (Find shown, its chip Chats or All): it asks for each Claude Code chat's tokens
// (?usage=1) and reads GET /api/usage for the panel at the top of the Chats line. Any other read is
// the plain /api/chats. Changing the setting or the chip, or leaving Find, drops a read in flight.
// While a count is unfinished the list is read again after RECOUNT_MS, after a failed read later and
// later (at most RETRY_MAX_MS), and only while the chats are on screen.

import {
  allSwitchText, chatLaunch, chatsUrl, CHECKING_TEXT, CONTINUE_LABEL, continueControl, continueOutcome, displayFolder, drivenView, emptyText,
  HERE_TEXT, hiddenLabel, inferHomes, JUMP_GONE_TEXT, JUMP_LABEL, jumpControl, lastActiveView, readChatsBody, RESUME_BUSY_LABEL, RESUME_CHECKING,
  RESUME_LABEL, RESUME_UNAVAILABLE, resumeControl, resumeOutcome, resumeTerminalControl, retentionText, SESSIONS_UNREAD_TEXT, SHOW_SESSION_LABEL,
  shouldFetchOnOpen, studioResumeControl, toolLabel, TRUNCATED_TEXT,
} from './chats.js'
import { isThis, macOf } from '/mac.js'
import { githubRef } from './links.js'
import {
  chatTokensView, OFF_LINK, OFF_TEXT, panelTitle, panelView, PLAN_LIMITS_TEXT, readUsageBody, readUsageHubs, UNCOUNTED_TEXT,
} from './usage.js'
import { textLinkHtml } from './source.js'
import { writeClipboard } from './structured-copy.js'

const COPY_LABEL = 'Copy resume'
const CONFIRM_MS = 1500
// "All tools", not "All": the line sits right under Find's chips, whose first one is All
const TOOL_FILTERS = [['all', 'All tools'], ['claude', 'Claude Code'], ['copilot', 'Copilot']]
// how soon an unfinished count is read again while the chats are on screen; after a failed read, twice as long
// each time, up to RETRY_MAX_MS
const RECOUNT_MS = 2000
const RETRY_MAX_MS = 30_000
// #787 All: tries at a read of the usage alone for one change of a Mac's state
const USAGE_TRIES = 3

/**
 * @param {import('./chats-view.js').ChatsViewDeps} deps
 */
export function installChatsView({
  doc, fetch, now, resume = () => null, drive = () => null, jump = null, rowEl = () => null, changed = () => {}, reveal = () => {},
  countTokens = () => false, openSettings = () => {}, visible = () => true,
  // #787 All: whether it is on, a Mac's label, the greying of a chat of a Mac that cannot be reached (null when none),
  // whether a Mac's records are still shown, and the hub Macs shown now
  mac = { on: () => false, label: () => null, grey: () => null, present: () => true, hubs: () => [] },
  // #787 All: the hub Macs' status entries (id, label, clock offset), for the read time of each Mac's usage block
  macs = () => [],
}) {
  const win = doc.defaultView
  // window-local and never persisted, like Show archived: they survive leaving Find and reads
  const filter = { tool: 'all' }
  let showAll = false
  let body = null      // the last list read, kept when a later read fails
  let loadedAt = null  // when that list was read
  let loading = false
  let error = null     // { status } of the last read when it failed
  let seq = 0          // only the newest read is applied, so Show all mid-read never shows the other set
  let version = 0
  let bar = null
  let foot = null
  const chatByKey = new Map()
  // Resume in Terminal (PR 3): asked again on every entry into Find, so a reload's re-proof and a
  // Settings → Terminal change both show; null until main first answers (the slot says Checking…)
  let resumeAnswer = null
  let askSeq = 0
  const resumeBusy = new Set()
  const resumeConfirm = new Map() // key → "Opened in iTerm2", for CONFIRM_MS
  const resumeTimers = new Map()
  const resumeNotes = new Map()   // key → the fallback notice or main's reason, until the next press
  // Jump to session: key → that the session was not found, until the row is pressed again or the
  // list is next read for another reason (the read a failed jump asks for keeps it)
  const jumpNotes = new Map()
  // key → the last chat object, for a chat that left the list in the read its own refused action
  // asked for (a folder gone, a chat removed): its row, open with the note, stays until the note is
  // cleared, so the reason is seen. Listed only while a note holds it (departedChats).
  const departed = new Map()
  let keepJumpNotes = false
  // #586 phase 2: Continue here… and Show session, asked again on every entry into Find like
  // Resume; each chat's link to a launch of this app, from the last frame
  let canDrive = false
  let driveSeq = 0
  const drivenByKey = new Map()
  // the last launch list read while this window may continue chats: a later failed read keeps it,
  // so a failed tick never turns Copy resume and Resume back on beside a chat a session here holds
  let lastLaunches = null
  // key → why Copy resume and Resume are off for a Copilot chat (driven here, or not known yet)
  const heldOff = new Map()
  // what this frame draws from: whether the launches are read, and whether a read of them failed
  let launchesRead = false
  let checking = false
  let sessionsUnread = false
  let homes = new Map() // each Mac's one home folder, shown as ~ (inferHomes)
  // the hub Macs shown when the list was read: one that has left since takes its chats and its share of the counts off
  let readHubs = new Set()
  // whether All was on when the list in `body`, and the read in flight, were asked for: the two views read different
  // lists, so the other view's list is never kept
  let bodyOn = false
  let flightOn = false
  // #693: the usage panel's last read (kept when a later read fails), whether the last read counted and left a
  // count unfinished, the failed counting reads in a row, and the timer that reads again
  let usage = null
  // #787 All: each hub's part of that read (public/usage.js readUsageHubs); [] outside All
  let usageHubs = []
  // #787 All: a Mac's records changed state (grey, back, gone) since the usage was read: the panel reads it again, once
  let macsMoved = false
  // how many reads of the usage alone failed for that change: a failed one is tried again on the next status poll, up to three
  let usageFailures = 0
  let counted = false
  let unfinished = false
  let failures = 0
  let recount = null
  let readCounts = false // whether the read in flight counts
  const countsNow = () => countTokens() && visible()
  const wantsCount = () => countsNow() && (!counted || unfinished)
  // the setting, the chip or Find's showing changed: a read in flight is dropped, and so is the timer
  function drop() {
    readCounts = counted
    seq += 1
    loading = false
    win.clearTimeout(recount)
    recount = null
  }
  // the view (All or This Mac) changed since the chats were read: that list is the other view's, so it is dropped with
  // the read in flight, and the chats are read again while they show
  function forgetOtherView() {
    body = null
    loadedAt = null
    error = null
    readHubs = new Set()
    departed.clear()
  }
  function followView() {
    const on = mac.on()
    if (!(body && bodyOn !== on) && !(loading && flightOn !== on)) return
    drop()
    forgetOtherView()
    if (visible()) read({ passive: true, quiet: true })
  }
  const NOT_DRIVEN = drivenView(null)
  const homeOf = (chat) => homes.get(macOf(chat)) ?? null
  const labelOf = (chat) => mac.label(macOf(chat)) ?? 'the other Mac'
  // a chat of a Mac whose records have left is no longer listed, counted or searched
  const present = (chat) => !mac.on() || mac.present(macOf(chat))
  const listed = () => (body ? [...body.chats, ...departedChats()].filter(present) : null)
  // the counts the read gave, less a Mac that has left since: the read's sums cannot be split by Mac, so what the
  // chats still listed say is all that is known (exact under Show all; the default list holds no hidden chat)
  function chatCounts() {
    if (!body) return null
    // only when the list holds a chat of a Mac that has left: otherwise the sums never held its share
    if (![...readHubs].some((id) => !mac.present(id)) || !body.chats.some((chat) => !present(chat))) return body.counts
    const kept = body.chats.filter(present)
    const of = (test) => kept.filter(test).length
    return { total: kept.length, hidden: of((c) => c.hidden.length > 0), claude: of((c) => c.tool === 'claude'), copilot: of((c) => c.tool === 'copilot'), live: of((c) => c.live) }
  }

  const make = (tag, className, text) => {
    const el = doc.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text }
  const setHidden = (el, hidden) => { if (el.hidden !== hidden) el.hidden = hidden }
  const setAttr = (el, name, value) => {
    if (value === null) { if (el.hasAttribute(name)) el.removeAttribute(name) } else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
  }
  // `passive`: nobody pressed for this (a read on entering Find, main's answer, a timer); `reset`: a
  // deliberate change of what the Chats chip lists (the tool toggle, Show all)
  const notify = ({ passive = false, reset = false } = {}) => {
    version += 1
    changed({ passive, reset })
  }

  function button(className, text, onClick) {
    const el = make('button', className, text)
    el.type = 'button'
    el.addEventListener('click', onClick)
    return el
  }

  const bridgeOf = () => {
    const bridge = resume()
    return bridge && typeof bridge.resumeAvailable === 'function' ? bridge : null
  }
  const canResume = () => resumeAnswer?.available === true
  const terminal = () => (resumeAnswer?.terminal === 'iterm2' ? 'iterm2' : 'terminal')

  // `keepNoted`: the read a refused Resume or a failed Jump asks for, which keeps a chat that left
  // the list for as long as its note is shown; any other read drops them. `count: false` never counts,
  // whatever the setting and Find's showing say (the launcher's one read, readOnce)
  async function read({ passive = false, reset = false, quiet = false, keepNoted = false, count = true } = {}) {
    const mine = ++seq
    const sentOn = mac.on()
    flightOn = sentOn
    if (body && bodyOn !== sentOn) forgetOtherView()
    if (keepJumpNotes) keepJumpNotes = false
    else jumpNotes.clear()
    loading = true
    // entering Find paints its own frame at once: the read's start then needs none of its own
    if (quiet) version += 1
    else notify({ passive, reset })
    let next = null
    let failed = null
    const counting = count && countsNow()
    readCounts = counting
    // this read's usage is asked for now, after any change of a Mac's state that came before
    if (counting) {
      macsMoved = false
      usageFailures = 0
    }
    win.clearTimeout(recount)
    recount = null
    const usageRead = counting
      ? Promise.resolve().then(() => fetch('/api/usage')).then((r) => (r.ok ? r.json() : null))
        .then((json) => { const read = readUsageBody(json); return read && { usage: read, hubs: readUsageHubs(json) } }, () => null)
      : Promise.resolve(null)
    try {
      const response = await fetch(chatsUrl(showAll, counting))
      if (!response.ok) failed = { status: response.status }
      else {
        next = readChatsBody(await response.json())
        if (!next) failed = { status: null }
      }
    } catch {
      failed = { status: null }
    }
    const panelRead = await usageRead
    const panel = panelRead?.usage ?? null
    if (mine !== seq) return
    // the view changed while this was read: it is the other view's list
    if (sentOn !== mac.on()) {
      followView()
      return
    }
    loading = false
    counted = counting
    if (!counting) {
      usage = null
      usageHubs = []
    } else if (panel) {
      usage = panel
      usageHubs = panelRead.hubs
    }
    if (next) {
      const there = new Set(next.chats.map((chat) => `${chat.tool}:${chat.id}`))
      const before = [...(body?.chats ?? []), ...departed.values()]
      departed.clear()
      for (const chat of before) {
        const key = `${chat.tool}:${chat.id}`
        if (there.has(key)) continue
        if (keepNoted && (resumeNotes.has(key) || jumpNotes.has(key))) departed.set(key, chat)
      }
      body = next
      bodyOn = sentOn
      readHubs = new Set(mac.on() ? mac.hubs() : [])
      loadedAt = now()
      error = null
    } else {
      error = failed
    }
    // a counting read that failed is tried again later and later; one that left a count unfinished, soon
    const ok = !failed && (!counting || panel !== null)
    const stillCounting = (read) => Boolean(read?.claude.counting || read?.copilot?.counting || read?.opencode?.counting)
    unfinished = counting && Boolean(stillCounting(usage) || (mac.on() && usageHubs.some((hub) => hub.state === 'live' && stillCounting(hub.usage))) || body?.chats.some((chat) => chat.usage?.state === 'counting'))
    failures = ok ? 0 : failures + 1
    const wait = !counting ? null : !ok ? Math.min(RECOUNT_MS * 2 ** (failures - 1), RETRY_MAX_MS) : unfinished ? RECOUNT_MS : null
    if (wait !== null) {
      recount = win.setTimeout(() => {
        recount = null
        if (!loading && countsNow()) read({ passive: true, quiet: true })
      }, wait)
    }
    notify({ passive })
    readUsageAgain()
  }

  // #787 All: one read of the usage alone, for a Mac's records that changed state since the last one: the panel's blocks then
  // grey, come back or leave in the same few seconds as the rows. Never on a timer; a change seen while Find is away or a
  // read is in flight waits for the end of it or for Find to show again.
  async function readUsageAgain() {
    if (!macsMoved) return
    if (!mac.on() || !countTokens()) {
      macsMoved = false
      return
    }
    if (!visible() || loading) return
    macsMoved = false
    const mine = seq
    let panelRead = null
    try {
      const response = await fetch('/api/usage')
      panelRead = response.ok ? await response.json() : null
    } catch {
      panelRead = null
    }
    const read = readUsageBody(panelRead)
    // a read of the chats, a change of view or of what counts, since, makes this one the other's
    if (mine !== seq || !mac.on() || !countsNow()) return
    if (!read) {
      // the panel still shows what it showed: the next status poll asks again (retryUsage), never on a timer, three times at most
      if (++usageFailures < USAGE_TRIES) macsMoved = true
      return
    }
    usageFailures = 0
    usage = read
    usageHubs = readUsageHubs(panelRead)
    notify({ passive: true })
  }

  async function copy(key, control) {
    const chat = chatByKey.get(key)
    if (!chat || control.getAttribute('aria-disabled') === 'true' || mac.grey(chat)) return
    const { command } = isThis(chat) ? resumeControl(chat) : studioResumeControl(chat, labelOf(chat))
    if (!command) return
    const copied = await writeClipboard(doc, command).catch(() => false)
    // a frame never writes this label, so a poll cannot cut "Copied" short
    control.textContent = copied ? 'Copied' : 'Copy failed'
    win.clearTimeout(Number(control.dataset.confirmTimer))
    control.dataset.confirmTimer = String(win.setTimeout(() => { control.textContent = COPY_LABEL }, CONFIRM_MS))
  }

  function askResume() {
    const mine = ++askSeq
    const bridge = bridgeOf()
    const settle = (answer) => {
      if (mine !== askSeq) return
      const next = { available: answer?.available === true, terminal: answer?.terminal === 'iterm2' ? 'iterm2' : 'terminal' }
      if (resumeAnswer && next.available === resumeAnswer.available && next.terminal === resumeAnswer.terminal) return
      resumeAnswer = next
      notify({ passive: true })
    }
    if (!bridge) {
      resumeAnswer = { available: false, terminal: 'terminal' }
      return
    }
    Promise.resolve().then(() => bridge.resumeAvailable()).then(settle, () => settle(null))
  }

  async function resumeChat(key) {
    const chat = chatByKey.get(key)
    const bridge = bridgeOf()
    if (!chat || !isThis(chat) || !bridge || !canResume() || resumeBusy.has(key) || !resumeTerminalControl(chat, terminal()).enabled) return
    // a chat driven here, or one not yet known not to be, is never opened in a terminal too (§3.5)
    if (heldOff.has(key)) return
    resumeBusy.add(key)
    win.clearTimeout(resumeTimers.get(key))
    resumeTimers.delete(key)
    resumeConfirm.delete(key)
    resumeNotes.delete(key)
    jumpNotes.delete(key)
    notify()
    let result = null
    try {
      result = await bridge.resume({ tool: chat.tool, id: chat.id })
    } catch {
      result = null
    }
    resumeBusy.delete(key)
    const outcome = resumeOutcome(result)
    if (outcome.note) {
      resumeNotes.set(key, outcome.note)
      // pressed on a collapsed row, the answer opens it so the note is seen
      reveal(key)
    }
    if (outcome.label) {
      resumeConfirm.set(key, outcome.label)
      resumeTimers.set(key, win.setTimeout(() => {
        resumeTimers.delete(key)
        resumeConfirm.delete(key)
        notify({ passive: true })
      }, CONFIRM_MS))
    }
    // after live, folder, missing or opened the list is read again, so the row's off state catches up
    if (outcome.refresh) read({ keepNoted: true })
    else notify()
  }

  function setDriveAvailable(available) {
    if (available === canDrive) return
    canDrive = available
    notify({ passive: true })
  }

  function askDrive() {
    const mine = ++driveSeq
    const bridge = drive()
    if (!bridge || typeof bridge.available !== 'function') {
      setDriveAvailable(false)
      return
    }
    Promise.resolve().then(() => bridge.available()).then(
      (answer) => { if (mine === driveSeq) setDriveAvailable(answer === true) },
      () => { if (mine === driveSeq) setDriveAvailable(false) },
    )
  }

  // the drive bridge while this window may continue chats now, else null
  const driving = () => {
    if (!canDrive) return null
    const bridge = drive()
    return bridge && typeof bridge.granted === 'function' && bridge.granted() === true ? bridge : null
  }

  // Continue here…: launch-ui.js's dialog; main's answer lands in the row's note, and after a
  // live, driven, folder or missing refusal the list is read again, as Resume does
  function continueChat(key) {
    const chat = chatByKey.get(key)
    const bridge = driving()
    if (!chat || !isThis(chat) || !bridge || drivenByKey.get(key)?.show || continueControl(chat)?.enabled !== true) return
    const opened = bridge.continueChat({ tool: chat.tool, id: chat.id, title: chat.title, folder: chat.cwd }, {
      returnFocus: () => rowEl(key)?.querySelector('.chats-continue, .chats-show') ?? null,
      answered: (result) => {
        const outcome = continueOutcome(result)
        if (outcome.note) {
          resumeNotes.set(key, outcome.note)
          reveal(key)
        } else resumeNotes.delete(key)
        if (outcome.refresh) read()
        else notify()
      },
    })
    if (opened && resumeNotes.delete(key)) notify()
  }

  function showSession(key) {
    const id = drivenByKey.get(key)?.show
    const bridge = driving()
    if (id && bridge) bridge.showSession(id)
  }

  // Jump to session (#586): the app opens the chat's session card. When it is no longer listed the
  // row's note says so and the list is read again, which drops the control with the session.
  function jumpChat(key) {
    const chat = chatByKey.get(key)
    const view = chat && jump && !drivenByKey.get(key)?.show ? jumpControl(chat) : null
    if (!view) return
    if (jumpNotes.delete(key)) notify()
    const gone = () => {
      jumpNotes.set(key, JUMP_GONE_TEXT)
      keepJumpNotes = true
      reveal(key)
      read({ keepNoted: true })
    }
    Promise.resolve().then(() => jump(view.session)).then((went) => { if (went !== true) gone() }, gone)
  }

  // ── what a frame draws ───────────────────────────────────────────────────

  /** Called once at the start of each Find frame: the chats and their launches, as of now. */
  const departedChats = () => [...departed].filter(([key]) => resumeNotes.has(key) || jumpNotes.has(key)).map(([, chat]) => chat)

  function beginPaint() {
    followView()
    const chats = listed() ?? []
    homes = inferHomes(chats)
    chatByKey.clear()
    drivenByKey.clear()
    heldOff.clear()
    // #586 phase 2: what Continue here… and Show session are drawn from, the last list read while
    // this window may continue chats. None yet (no grant, or the launches not read yet) draws
    // neither; with the grant, Copilot rows then keep Copy resume and Resume off until it lands.
    const bridge = driving()
    const held = bridge?.launches()
    if (!bridge) lastLaunches = null
    else if (Array.isArray(held)) lastLaunches = held
    launchesRead = lastLaunches !== null
    checking = Boolean(bridge) && !launchesRead
    // said once on the Chats line, only after the list's own read finished and a launches read failed
    sessionsUnread = checking && !loading && (body !== null || error !== null) && bridge.launchesFailed?.() === true
    for (const chat of chats) {
      const key = `${chat.tool}:${chat.id}`
      chatByKey.set(key, chat)
      // another Mac's chat is driven by no launch of this app
      const here = isThis(chat)
      const driven = here && launchesRead && chat.tool === 'copilot' ? drivenView(chatLaunch(lastLaunches, chat.id)) : NOT_DRIVEN
      drivenByKey.set(key, driven)
      // beside Show session nothing is copied or opened: a second Copilot would open on a chat
      // driven here; nor before the launches are first read, when that is not known yet
      const offTitle = driven.show ? driven.offTitle : here && checking && chat.tool === 'copilot' ? CHECKING_TEXT : null
      if (offTitle) heldOff.set(key, offTitle)
    }
  }

  // What the slot beside a row's main button holds: Show session for a chat a launch here holds;
  // else Resume wherever the desktop app's bridge exists; else Copy resume.
  const slotKind = (key) => {
    // another Mac's chat is never resumed here: its slot always holds the command to copy
    if (!isThis(chatByKey.get(key))) return 'copy'
    return drivenByKey.get(key)?.show ? 'show' : bridgeOf() ? 'resume' : 'copy'
  }

  function paintCopy(control, key) {
    const chat = chatByKey.get(key)
    const offTitle = heldOff.get(key) ?? null
    const view = isThis(chat) ? resumeControl(chat) : studioResumeControl(chat, labelOf(chat))
    // a chat of a Mac that cannot be reached is greyed, with the reason in place of the command's words
    const grey = mac.grey(chat)
    setAttr(control, 'title', grey ? grey.reason : offTitle ?? view.title)
    setAttr(control, 'aria-disabled', view.command && !offTitle && !grey ? null : 'true')
  }

  function paintResume(control, key) {
    const chat = chatByKey.get(key)
    const offTitle = heldOff.get(key) ?? null
    const view = !resumeAnswer ? { enabled: false, title: RESUME_CHECKING, ariaLabel: null }
      : !resumeAnswer.available ? { enabled: false, title: RESUME_UNAVAILABLE, ariaLabel: null }
        : offTitle ? { enabled: false, title: offTitle, ariaLabel: null }
          : resumeTerminalControl(chat, terminal())
    const busy = resumeBusy.has(key)
    const confirm = resumeConfirm.get(key) ?? null
    setText(control, busy ? RESUME_BUSY_LABEL : confirm ?? RESUME_LABEL)
    setAttr(control, 'title', view.title)
    // aria-disabled, not disabled: a focused control that becomes disabled drops focus to the page
    setAttr(control, 'aria-disabled', busy || !view.enabled ? 'true' : null)
    // off while the label says what happened, so "Opening…" and "Opened in …" are what is announced
    setAttr(control, 'aria-label', busy || confirm ? null : view.ariaLabel)
  }

  function slotControl(kind, key) {
    if (kind === 'show') return button('chats-show', SHOW_SESSION_LABEL, () => showSession(key))
    if (kind === 'resume') return button('chats-resume', RESUME_LABEL, () => resumeChat(key))
    // no aria-label: the visible text is the name, so "Copied" and "Copy failed" reach a screen reader
    const control = button('chats-copy', COPY_LABEL, () => copy(key, control))
    return control
  }

  /** Paints the one action slot beside a chat row's main button. Its width is the CSS's, fixed. */
  function paintSlot(slot, key) {
    if (!chatByKey.has(key)) {
      slot.replaceChildren()
      return
    }
    const kind = slotKind(key)
    let control = slot.firstElementChild
    if (!control || control.dataset.chatsSlot !== kind) {
      const focused = Boolean(control) && doc.activeElement === control
      control = slotControl(kind, key)
      control.dataset.chatsSlot = kind
      slot.replaceChildren(control)
      // a launch that starts or ends swaps Resume and Show session: a keyboard user stays in the slot
      if (focused) control.focus({ preventScroll: true })
    }
    if (kind === 'show') setAttr(control, 'title', drivenByKey.get(key).title)
    else if (kind === 'resume') paintResume(control, key)
    else paintCopy(control, key)
  }

  function fact(facts, label, className) {
    const dt = make('dt', '', label)
    const dd = make('dd', className)
    facts.append(dt, dd)
    return dd
  }

  function buildBody(el, key) {
    el.replaceChildren()
    el.dataset.chatKey = key
    const facts = make('dl', 'chats-facts')
    fact(facts, 'Tool', 'chats-tool')
    const branch = fact(facts, 'Branch', 'chats-branch')
    branch.append(make('span', 'chats-branch-text'), make('span', 'chats-pr'))
    fact(facts, 'Folder', 'chats-folder')
    fact(facts, 'Last active', 'chats-active')
    const tokens = fact(facts, 'Tokens', 'chats-tokens')
    tokens.append(make('span', 'chats-tokens-text'), make('dl', 'chats-tokens-split'))
    fact(facts, 'Live', 'chats-live')
    fact(facts, 'Hidden', 'chats-reasons')
    const actions = make('div', 'chats-actions')
    el.append(facts, actions)
  }

  const showFact = (dd, shown) => {
    setHidden(dd, !shown)
    setHidden(dd.previousElementSibling, !shown)
  }

  // Jump to session after Copy resume on a live chat whose process has a session card. A chat a
  // session here holds has Show session for that, and while this window does not yet know whether
  // one does (a Copilot chat before the launches are read) it draws neither. Returns the control.
  function paintJump(actions, key, chat, driven) {
    const unsure = checking && chat.tool === 'copilot' && isThis(chat)
    const view = jump && !driven.show && !unsure ? jumpControl(chat) : null
    let control = actions.querySelector('.chats-jump')
    if (!view) {
      if (control) {
        // focus never falls to the page when its control goes: it moves to the row's Copy resume
        const focused = doc.activeElement === control
        control.remove()
        if (focused) rowEl(key)?.querySelector('.chats-copy')?.focus({ preventScroll: true })
      }
      return null
    }
    if (!control) control = button('chats-jump', JUMP_LABEL, () => jumpChat(key))
    setAttr(control, 'title', view.title)
    return control
  }

  // #586 phase 2: Continue here… on a Copilot row; none unless this window may continue chats, and
  // none beside Show session (the slot holds that). Returns the control.
  function paintContinue(actions, key, chat, driven, allowed) {
    const view = allowed && !driven.show ? continueControl(chat) : null
    let control = actions.querySelector('.chats-continue')
    if (!view) {
      control?.remove()
      return null
    }
    if (!control) {
      control = button('chats-continue', CONTINUE_LABEL, () => continueChat(key))
      // the dialog it opens is modal
      control.setAttribute('aria-haspopup', 'dialog')
    }
    setAttr(control, 'title', view.title)
    setAttr(control, 'aria-disabled', view.enabled ? null : 'true')
    return control
  }

  // #693: "1.2M in · 48k out", then the split, the subagents' part and the source; or calculating… / not counted /
  // (Copilot, release 2) counted when the chat ends. Only a chat read with its tokens has the fact.
  function paintTokens(dd, chat, nowMs) {
    const view = counted ? chatTokensView(chat.usage, nowMs, chat.tool) : null
    showFact(dd, Boolean(view))
    if (!view) return
    setText(dd.querySelector('.chats-tokens-text'), view.text)
    const split = dd.querySelector('.chats-tokens-split')
    const key = JSON.stringify(view.details)
    if (split.dataset.says !== key) {
      split.dataset.says = key
      split.replaceChildren(...view.details.flatMap(([label, value]) => [make('dt', '', label), make('dd', '', value)]))
    }
    setHidden(split, view.details.length === 0)
  }

  /** Paints an open chat row's body: its facts, then the Chats page's controls the slot does not hold, then its note. */
  function paintBody(el, key, nowMs) {
    const chat = chatByKey.get(key)
    if (!chat) return
    if (el.dataset.chatKey !== key) buildBody(el, key)
    const facts = el.querySelector('.chats-facts')
    const cell = (name) => facts.querySelector(`:scope > .chats-${name}`)
    const [tool, branchCell, folder, active, tokens, live, reasons] = ['tool', 'branch', 'folder', 'active', 'tokens', 'live', 'reasons'].map(cell)
    const mine = isThis(chat)
    setText(tool, toolLabel(chat.tool))
    // only another Mac's chat names its Mac, right after Tool; This Mac's body is as it was before All
    let macCell = cell('mac')
    if (!mine && !macCell) {
      const dt = make('dt', '', 'Mac')
      macCell = make('dd', 'chats-mac')
      tool.after(dt, macCell)
    } else if (mine && macCell) {
      macCell.previousElementSibling.remove()
      macCell.remove()
      macCell = null
    }
    if (macCell) setText(macCell, labelOf(chat))
    setText(branchCell.querySelector('.chats-branch-text'), chat.branch ?? '')
    const pr = branchCell.querySelector('.chats-pr')
    const prUrl = chat.pr?.url ?? ''
    if (pr.dataset.prUrl !== prUrl) {
      pr.dataset.prUrl = prUrl
      const ref = prUrl ? githubRef(prUrl) : null
      // the product's one href builder, and only for a github.com pull request page
      pr.innerHTML = ref?.kind === 'pr' ? textLinkHtml(prUrl, `#${ref.number}`, 'pr') : ''
    }
    showFact(branchCell, Boolean(chat.branch) || pr.childElementCount > 0)
    // a folder of another Mac is said to be there: `~/garden (on studio)`
    const where = mine ? '' : ` (on ${labelOf(chat)})`
    const shown = displayFolder(chat.cwd, homeOf(chat))
    setText(folder, shown ? `${shown}${where}` : '—')
    setAttr(folder, 'title', chat.cwd ? `${chat.cwd}${where}` : chat.cwd ?? 'No folder recorded')
    // the exact local time ("No activity recorded" without one), with how long ago as its title
    const when = lastActiveView(chat.lastActiveAt, nowMs)
    setText(active, when.title)
    setAttr(active, 'title', when.text === '—' ? null : when.text)
    paintTokens(tokens, chat, nowMs)
    // Live from the index, or "Live · here" while a launch of this app runs the chat (§3.5)
    const driven = drivenByKey.get(key) ?? NOT_DRIVEN
    const showLive = chat.live || driven.here
    let chip = live.querySelector('.chats-live')
    if (showLive && !chip) live.prepend((chip = make('span', 'chip chats-live', 'Live')))
    if (!showLive && chip) chip.remove()
    let here = live.querySelector('.chats-here')
    if (driven.here && !here) {
      here = make('span', 'chats-here', HERE_TEXT)
      here.title = driven.hereTitle
      live.append(here)
    }
    if (!driven.here && here) here.remove()
    showFact(live, showLive)
    // Show all's reasons, as neutral chips
    const reasonKey = chat.hidden.join(' ')
    if (reasons.dataset.reasons !== reasonKey) {
      reasons.dataset.reasons = reasonKey
      reasons.replaceChildren(...chat.hidden.map((reason) => make('span', 'chip chip-neutral chats-reason', hiddenLabel(reason))))
    }
    showFact(reasons, chat.hidden.length > 0)

    const actions = el.querySelector('.chats-actions')
    // Copy resume, unless the slot holds it
    let copyControl = actions.querySelector('.chats-copy')
    if (slotKind(key) === 'copy') {
      copyControl?.remove()
      copyControl = null
    } else {
      if (!copyControl) copyControl = button('chats-copy', COPY_LABEL, () => copy(key, copyControl))
      paintCopy(copyControl, key)
    }
    const allowed = launchesRead && mine
    // a live Copilot chat's Continue here… could only be off: Jump to session takes its place
    const jumpButton = paintJump(actions, key, chat, driven)
    const continueButton = paintContinue(actions, key, chat, driven, allowed && !jumpButton)
    // the note: Resume's, Continue here…'s or a failed jump's. A row that can get one has it from the
    // start, empty, so a screen reader hears it when it is filled.
    let note = actions.querySelector('.chats-resume-note')
    if (!(mine && bridgeOf()) && !allowed && !jumpButton && !jumpNotes.has(key) && !resumeNotes.has(key)) {
      note?.remove()
      note = null
    } else {
      if (!note) {
        note = make('span', 'chats-resume-note')
        note.setAttribute('role', 'status')
      }
      setText(note, resumeNotes.get(key) ?? jumpNotes.get(key) ?? '')
    }
    // the Chats page's order: Copy resume, then Jump to session or Continue here…, then the note.
    // Only a new node is inserted: one already in place never moves, so focus stays on it.
    const order = [copyControl, jumpButton, continueButton, note].filter(Boolean)
    order.forEach((node, index) => {
      if (actions.children[index] !== node) actions.insertBefore(node, actions.children[index] ?? null)
    })
    setHidden(actions, order.length === 0)
  }

  // ── the Chats line under the chips, and the failure line at the list's foot ─────────────────

  function buildBar(root) {
    const tools = make('div', 'queue-filter-group chats-tools')
    tools.setAttribute('role', 'group')
    tools.setAttribute('aria-label', 'Tool')
    for (const [value, label] of TOOL_FILTERS) {
      const toggle = button('header-toggle', label, () => {
        if (filter.tool === value) return
        filter.tool = value
        notify({ reset: true })
      })
      toggle.dataset.chatsTool = value
      tools.append(toggle)
    }
    const all = make('label', 'header-switch chats-all')
    const allInput = make('input')
    allInput.type = 'checkbox'
    allInput.setAttribute('role', 'switch')
    allInput.addEventListener('change', () => {
      showAll = allInput.checked
      read({ reset: true })
    })
    all.append(allInput, make('span', 'chats-all-label', 'Show all'))
    const refresh = button('header-toggle chats-refresh', 'Refresh', () => {
      if (!loading) read()
    })
    const controls = make('div', 'chats-header')
    controls.append(tools, all, refresh)
    const truncated = make('p', 'chats-note chats-truncated', TRUNCATED_TEXT)
    truncated.hidden = true
    const errorBox = make('div', 'chats-error')
    errorBox.setAttribute('role', 'status')
    errorBox.hidden = true
    const errorText = make('span')
    errorBox.append(errorText, ' ', button('header-toggle chats-retry', 'Retry', () => {
      if (!loading) read()
    }))
    const state = make('p', 'empty chats-state')
    const panel = buildPanel()
    root.replaceChildren(panel.root, controls, truncated, errorBox, state)
    return { root, tools, allInput, allLabel: all.querySelector('.chats-all-label'), refresh, truncated, errorBox, errorText, state, panel }
  }

  // #693: the usage panel at the top of the Chats line: one block per Mac (#787 All), each with its head (title, when it was
  // read, and Refresh in the first block alone), Claude Code's day windows and plan-limits line, and the model servers' runs;
  // or, with counting off, the line that says so. This Mac's block is first and always there; a hub's block follows it.
  function buildBlock({ first }) {
    const root = make('div', 'chats-usage-block')
    root.setAttribute('role', 'group')
    const head = make('div', 'chats-usage-head')
    // a hub's block is titled when it is painted, with its Mac's label
    const title = make('h3', 'chats-usage-title', first ? panelTitle(null) : '')
    if (first) root.setAttribute('aria-label', panelTitle(null))
    const ago = make('span', 'chats-usage-ago')
    let refresh = null
    if (first) {
      refresh = button('header-toggle chats-usage-refresh', 'Refresh', () => {
        if (!loading) read()
      })
    } else {
      // no control, but its room: this block's read time lines up with the first block's
      refresh = make('span', 'header-toggle chats-usage-spacer', 'Refresh')
      refresh.setAttribute('aria-hidden', 'true')
    }
    head.append(title, ago, refresh)
    // the one line a hub's block holds when it has no figures: update to add them, or not counted
    const note = make('p', 'chats-usage-note')
    note.hidden = true
    const claudeRow = make('div', 'chats-usage-row chats-usage-claude')
    const claudeValues = make('span', 'chats-usage-values')
    claudeRow.append(make('span', 'chats-usage-label', 'Claude Code'), claudeValues)
    const plan = make('p', 'chats-usage-plan', PLAN_LIMITS_TEXT)
    // #693 release 2: Copilot CLI's and OpenCode's rows, under Claude Code's plan line
    const copilotRow = make('div', 'chats-usage-row chats-usage-copilot')
    const copilotValues = make('span', 'chats-usage-values')
    copilotRow.append(make('span', 'chats-usage-label', 'Copilot CLI'), copilotValues)
    const opencodeRow = make('div', 'chats-usage-row chats-usage-opencode')
    const opencodeValues = make('span', 'chats-usage-values')
    opencodeRow.append(make('span', 'chats-usage-label', 'OpenCode'), opencodeValues)
    const modelsRow = make('div', 'chats-usage-row chats-usage-models')
    const modelsValues = make('span', 'chats-usage-values')
    const modelsLabel = make('span', 'chats-usage-label', 'Model servers')
    modelsLabel.append(make('span', 'chats-usage-window', '7 days'))
    modelsRow.append(modelsLabel, modelsValues)
    const off = make('p', 'chats-usage-off')
    off.append(`${OFF_TEXT} · `, button('chats-usage-settings', OFF_LINK, () => openSettings()))
    root.append(head, note, claudeRow, plan, copilotRow, opencodeRow, modelsRow, ...(first ? [off] : []))
    return { root, head, title, ago, refresh, note, claudeRow, claudeValues, plan, copilotRow, copilotValues, opencodeRow, opencodeValues, modelsRow, modelsValues, off: first ? off : null }
  }

  function buildPanel() {
    const root = make('section', 'chats-usage')
    // the panel stays the named region it was; with a Mac's block beside This Mac's it is named for them all (paintPanel)
    root.setAttribute('aria-label', panelTitle(null))
    const first = buildBlock({ first: true })
    root.append(first.root)
    return { root, first, hubs: new Map() }
  }

  const fillValues = (el, parts) => {
    const key = JSON.stringify(parts)
    if (el.dataset.says === key) return
    el.dataset.says = key
    el.replaceChildren(...parts.map((part) => make('span', 'chats-usage-part', part)))
  }

  // the rows both kinds of block draw from a panel view
  function paintRows(block, view) {
    setHidden(block.modelsRow, !view?.models)
    setHidden(block.copilotRow, !view?.copilot)
    setHidden(block.opencodeRow, !view?.opencode)
    if (!view) return
    fillValues(block.claudeValues, view.claude)
    if (view.models) fillValues(block.modelsValues, view.models)
    if (view.copilot) fillValues(block.copilotValues, view.copilot)
    if (view.opencode) fillValues(block.opencodeValues, view.opencode)
  }

  // #787 All: one hub's block. Its read time is on its own clock, corrected by the offset the status route gives; greyed, it
  // says when it was last read instead; below 3.9.0 or unread it holds one line in place of its figures.
  function paintHubBlock(block, hub, nowMs) {
    const label = mac.label(hub.mac)
    const title = panelTitle(label)
    setText(block.title, title)
    setAttr(block.root, 'aria-label', title)
    const grey = hub.state === 'stale' ? mac.grey({ mac: hub.mac }) : null
    if (block.root.classList.contains('mac-stale') !== (hub.state === 'stale')) block.root.classList.toggle('mac-stale', hub.state === 'stale')
    const offset = macs().find((entry) => entry.id === hub.mac)?.clockOffsetMs ?? 0
    const view = hub.usage ? panelView(hub.usage, nowMs + offset) : null
    const words = hub.why === 'update' ? `${label}: update to add its figures` : hub.why === 'not_counted' ? UNCOUNTED_TEXT : ''
    setText(block.note, words)
    setHidden(block.note, words === '')
    for (const el of [block.claudeRow, block.plan]) setHidden(el, !view)
    setText(block.ago, hub.state === 'stale' ? grey?.lastRead ?? '' : view?.readAgo ?? '')
    paintRows(block, view)
  }

  function paintPanel(panel, nowMs) {
    const on = countTokens()
    // before the first read with counting on, and after a read that found no panel, there is nothing to show yet
    const view = on && counted ? panelView(usage, nowMs) : null
    const block = panel.first
    setHidden(panel.root, on && !view)
    setHidden(block.off, on)
    for (const el of [block.head, block.claudeRow, block.plan]) setHidden(el, !view)
    // the other Macs' blocks, in the order the answer gave them: only while All is on and the Mac is still shown
    const hubs = on && counted && view && mac.on() ? usageHubs.filter((hub) => mac.label(hub.mac) !== null && mac.present(hub.mac)) : []
    for (const [id, hubBlock] of panel.hubs) {
      if (hubs.some((hub) => hub.mac === id)) continue
      hubBlock.root.remove()
      panel.hubs.delete(id)
    }
    setAttr(panel.root, 'aria-label', hubs.length ? 'Usage on these Macs' : panelTitle(null))
    hubs.forEach((hub, index) => {
      let hubBlock = panel.hubs.get(hub.mac)
      if (!hubBlock) {
        hubBlock = buildBlock({ first: false })
        panel.hubs.set(hub.mac, hubBlock)
      }
      paintHubBlock(hubBlock, hub, nowMs)
      if (panel.root.children[index + 1] !== hubBlock.root) panel.root.insertBefore(hubBlock.root, panel.root.children[index + 1] ?? null)
    })
    paintRows(block, view)
    if (!view) return
    setText(block.ago, view.readAgo)
    setText(block.refresh, loading ? 'Refreshing…' : 'Refresh')
    setAttr(block.refresh, 'aria-disabled', loading ? 'true' : null)
  }

  const errorWords = () => {
    const status = error?.status ? ` (${error.status})` : ''
    return body ? `Couldn't refresh chats${status}. Showing the last list.` : `Couldn't load chats${status}.`
  }

  // made only when needed, so a window that may not continue chats draws none of it
  function paintSessionsNote(show) {
    let note = bar.root.querySelector('.chats-sessions')
    if (!show) {
      note?.remove()
      return
    }
    if (!note) {
      note = make('p', 'chats-note chats-sessions', SESSIONS_UNREAD_TEXT)
      note.setAttribute('role', 'status')
      bar.root.insertBefore(note, bar.state)
    }
  }

  /** Paints the line under the chips, drawn while the Chats chip is selected. `shown`: the chat rows listed. */
  function paintBar(root, { shown = 0 } = {}) {
    if (!bar || bar.root !== root) bar = buildBar(root)
    paintPanel(bar.panel, now())
    for (const toggle of bar.tools.children) {
      const on = toggle.dataset.chatsTool === filter.tool
      toggle.classList.toggle('active', on)
      setAttr(toggle, 'aria-pressed', String(on))
    }
    if (bar.allInput.checked !== showAll) bar.allInput.checked = showAll
    setText(bar.allLabel, allSwitchText(chatCounts()))
    setText(bar.refresh, loading ? 'Refreshing…' : 'Refresh')
    // aria-disabled, not disabled: a focused control that becomes disabled drops focus to the page
    setAttr(bar.refresh, 'aria-disabled', loading ? 'true' : null)
    setHidden(bar.truncated, !body?.truncated)
    setHidden(bar.errorBox, !error)
    if (error) setText(bar.errorText, errorWords())
    paintSessionsNote(sessionsUnread)
    const stateText = body
      ? emptyText({ loaded: body.chats.filter(present).length, shown, hidden: chatCounts().hidden, all: showAll })
      : loading ? 'Loading chats…' : null
    setText(bar.state, stateText ?? '')
    setHidden(bar.state, stateText === null)
  }

  /** Paints the failure line at the list's foot (All with a query), or empties it. */
  // The foot after the list. `show`: say a failed or unfinished chats read (All with a query).
  // `note`: say why an old chat is not listed (the Chats chip): once, after the list, where the
  // question comes up, so the page's head stays light.
  function paintFoot(root, show, { note = false } = {}) {
    if (!foot || foot.root !== root) {
      const line = make('div', 'chats-error find-chats-fail')
      line.setAttribute('role', 'status')
      const text = make('span')
      const retry = button('header-toggle chats-retry', 'Retry', () => {
        if (!loading) read()
      })
      line.append(text, ' ', retry)
      const retention = make('p', 'chats-note chats-retention')
      root.replaceChildren(line, retention)
      foot = { root, line, text, retry, retention }
    }
    // the first read still in flight is said here too: with no chats listed yet, an empty list
    // under a query is not "Nothing matches", and the foot is the line that speaks for them
    const reading = !body && !error && loading
    const visible = show && (Boolean(error) || reading)
    if (visible) setText(foot.text, error ? errorWords() : 'Loading chats…')
    setHidden(foot.retry, !error)
    foot.line.classList.toggle('chats-reading', !error)
    setHidden(foot.line, !visible)
    const noted = note && Boolean(body)
    if (noted) setText(foot.retention, retentionText(body.claudeDays ?? 30))
    setHidden(foot.retention, !noted)
    setHidden(root, !visible && !noted)
  }

  return {
    /** Find was entered from elsewhere (or from Settings): ask the bridges again, and read when nothing is loaded or the list is stale. */
    opened() {
      followView()
      askResume()
      askDrive()
      // the launcher's uncounted read (readOnce) still in flight does not cover a view that counts: it is dropped
      if (loading && !readCounts && countsNow()) drop()
      // an unfinished count, or chats last read without counting, are read at once whatever the 60-second rule says
      if (!loading && (shouldFetchOnOpen({ loadedAt, loading, nowMs: now() }) || wantsCount())) read({ passive: true, quiet: true })
      readUsageAgain()
    },
    /** #787 All: a hub's records changed state (greyed, live again, gone): the usage panel reads again, once. */
    macsChanged() {
      if (!mac.on()) return
      macsMoved = true
      usageFailures = 0
      readUsageAgain()
    },
    /** #787 All: a status poll's turn to try a failed read of the usage again; nothing to do when none failed. */
    retryUsage() {
      readUsageAgain()
    },
    /** #693: Find's chip changed: a read in flight that counts by the other rule is dropped, and the chats are read when they now count and did not. */
    chipChanged() {
      // between two chips with the same rule (Chats and All) the read in flight or the retry timer stays
      if (readCounts === countsNow()) return
      drop()
      if (wantsCount()) read({ passive: true, quiet: true })
    },
    /** #693: Find was left: a read in flight and the timer are dropped. */
    left: drop,
    /** The list as last read, plus a chat that left it while its refusal note shows; null before any read. */
    list: listed,
    /**
     * Release 4 (C4): the launcher's one read when nothing is listed and no read is in flight: passive, quiet and uncounted,
     * never from the poll. Returns that read, or undefined when it reads nothing.
     */
    readOnce() {
      if (listed() !== null || loading) return undefined
      return read({ passive: true, quiet: true, count: false })
    },
    /** The Chats line's tool toggle. */
    tool: () => filter.tool,
    /** Release 4 (WC-5): the toggle set to `tool`, as its press does; nothing when it is already. */
    showTool(tool) {
      if (filter.tool === tool || !TOOL_FILTERS.some(([value]) => value === tool)) return
      filter.tool = tool
      notify({ reset: true })
    },
    /** Whether the last read failed. */
    failed: () => error !== null,
    /** Whether a read is in flight. */
    loading: () => loading,
    /** Whether a chat (`<tool>:<id>`) is live: in the index, or run by a launch of this app (§3.5). */
    live: (key) => chatByKey.get(key)?.live === true || drivenByKey.get(key)?.here === true,
    beginPaint,
    paintSlot,
    paintBody,
    paintBar,
    paintFoot,
    /** Changes with every read, settle and control change, for the poll's frameInputs(). */
    state: () => String(version),
    /** #693: Settings' "Count tokens in chats" changed: the next entry into Find reads the list again by the new rule. */
    countingChanged() {
      drop()
      loadedAt = null
      if (visible()) read({ passive: true, quiet: true })
      notify({ passive: true })
    },
  }
}
