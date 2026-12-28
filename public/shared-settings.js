// Settings → Google Drive (the shared location): the person connects their own Google Drive, and the hub copies the
// documents and pictures that ticked projects' open cards name to it (src/shared-location.ts).
//
// It calls only the status route and its four POSTs. On this Mac's own page each carries the gate
// secret that main hands this window's main frame alone (electron/setup-preload.cjs,
// agentInboxShared.gate()); it lives in this instance's memory and is sent on those five routes and
// nowhere else, never put in the DOM, storage, a URL or a log. A browser has no bridge, so the status
// route answers 403 and the section says where the setup is. On a paired Mac (`hubName`) the page
// asks no secret: the hub's remote entry takes the pairing as the key. Text from the hub, Google or a
// card is set with textContent; a link only through safeHttpUrl.
//
// Settings slice 2: a Mac that shows another Mac's Inbox draws two instances in its one Google Drive group, each with
// its own id, state and reads: the hub's (`hubName`, whose `fetchRef` is public/hub-shared-fetch.js, which asks This
// Mac's main for it) and This Mac's own (`heading`, and `compact` while the hub is the one in use). The sign-in wait
// is this window's one, so the instances share who holds it.
//
// Connect signs in through the browser on the Mac the person sits at. Its app's bridge
// (agentInboxShared here, agentInboxDesk on a paired Mac) begins a wait and opens Google's sign-in
// page; Google's answer comes back as a link the browser opens in the app. The hub makes the page's
// address and exchanges the code that comes back. The four calls, in order: signInBegin(), POST
// connect, signInOpen(auth_url), POST finish. Only an app that has its client and receives the link
// (the released Mac app) can connect; any other build says so.
import { isReservedProject } from '/reserved-projects.js'
import { safeHttpUrl } from '/source.js'
import { switchRow } from '/settings-rows.js'

const ROUTE = '/api/shared-location'
const GATE_HEADER = 'X-Agent-Inbox-Shared'
const POLL_MS = 3000
const MB = 1024 * 1024
// what the sitting Mac's signInOpen answers when no code came back, as a problem word
const OPEN_PROBLEMS = { browser: 'browser', bad_url: 'browser', no_wait: 'no_wait', timeout: 'expired', cancelled: null }
const STATES = new Set(['unavailable', 'unreadable', 'disconnected', 'waiting', 'connected', 'needs_reconnect'])

const WORDS = {
  intro: 'Copies the documents and pictures your cards name into a folder in your Google Drive.',
  paired: 'It works from every Mac that opens this Inbox.',
  what: 'What is copied',
  whatText: 'Only files that an open card of a ticked project names, in that project’s folder, in Downloads, Desktop or Documents, or in a temp folder. Documents and pictures up to 25 MB. They go to a folder named Agent Inbox in your Drive, one folder per project. Agent Inbox can only see the folders and files it makes.',
  unavailable: 'Set this up in the Agent Inbox app on the Mac that holds this Inbox.',
  hubUnavailable: (hub) => `Google Drive isn’t available on ${hub} right now.`,
  unreadable: 'Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.',
  cant: 'This build can’t connect to Google Drive. The released Mac app can.',
  notConnected: 'Not connected.',
  finish: 'Finish in your browser: choose your Google account, press Allow, then let the browser open Agent Inbox.',
  confirm: 'Disconnect stops new copies and removes their links from cards. Copies already in your Drive stay.',
  reconnect: 'Google needs you to connect again. Copies wait until you do.',
  projects: 'Projects',
  projectsHint: 'Nothing is copied until one is on.',
  usedUp: 'Today’s copies are used up (300 files or 500 MB); the rest wait for tomorrow.',
  // This Mac's own Drive while another Mac's Inbox is the one in use, when it is not in use itself
  ownEmpty: 'This Mac’s own Inbox is empty. Connect it only if you use it.',
  ownNot: 'This Mac’s own Inbox isn’t connected.',
}
const PROBLEMS = {
  bad_client: 'Google didn’t accept Agent Inbox’s sign-in. Update the app, then try again.',
  denied: 'Sign-in was refused on Google’s page.',
  expired: 'The sign-in ran out before it was finished. Connect again.',
  no_bridge: 'Update Agent Inbox on this Mac to connect from here.',
  no_wait: 'Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.',
  browser: 'The browser couldn’t be opened for the sign-in. Try again.',
  stale: 'That sign-in was replaced by a newer one. Connect again.',
  blocked: 'Your Google account’s admin doesn’t allow this sign-in.',
  no_lasting_signin: 'Google didn’t give a lasting sign-in. Try again.',
  offline: 'Google couldn’t be reached. Check the internet connection, then try again.',
  busy: 'Google asked to wait a little. Try again in a minute.',
  no_client: WORDS.cant,
  no_keychain: 'Agent Inbox can’t use this Mac’s Keychain to keep the sign-in safe. Unlock this Mac, choose Allow if macOS asks, then try again.',
  newer_file: 'A newer Agent Inbox saved this sign-in. Update this app to use it.',
  other_account: 'That’s a different Google account. Disconnect first, then connect the new one.',
  revoke_failed: 'Disconnected here, but Google couldn’t be told. Remove Agent Inbox at myaccount.google.com → Security → Third-party access.',
  refused: 'Google refused the sign-in. Try again.',
  // a paired Mac's main speaking about the hub (electron/hub-shared.cjs)
  old_hub: 'That Mac needs a newer Agent Inbox before Google Drive can be set up from here.',
  not_paired: 'That Mac doesn’t accept this one now. Check Settings → Macs.',
  unreachable: 'That Mac can’t be reached right now. Try again.',
  too_many: 'Too many requests in a row. Try again in a moment.',
  not_found: 'Agent Inbox lost the connection to that Mac. Try again.',
  failed: 'That didn’t work. Try again.',
}
/** What a status that main could not read says, by main's word and the hub's name. */
const UNREADABLE = {
  old_hub: (hub) => `${hub} needs a newer Agent Inbox before Google Drive can be set up from here.`,
  not_paired: (hub) => `${hub} doesn’t accept this Mac now. Check Settings → Macs.`,
  unreachable: (hub) => `${hub} can’t be reached right now.`,
  too_many: () => PROBLEMS.too_many,
  not_found: (hub) => `Agent Inbox lost the connection to ${hub}. Try again.`,
  failed: (hub) => `Google Drive on ${hub} can’t be read right now.`,
}
const PAUSES = {
  offline: 'Google Drive couldn’t be reached',
  busy: 'Google Drive asked to wait',
  storage_full: 'your Google Drive is full',
  upload_host: 'Google Drive answered from an unexpected address, and Agent Inbox needs an update',
}
/** Why a copy failed, said after "N not copied: ". */
export const SHARED_REASONS = Object.freeze({
  offline: 'Google Drive couldn’t be reached; trying again.',
  drive_busy: 'Google Drive asked to wait; trying again.',
  storage_full: 'your Google Drive is full; trying again in 6 hours.',
  refused: 'Google Drive refused the file; trying again in 6 hours.',
  upload_host: 'Google Drive answered from an unexpected address; Agent Inbox needs an update.',
  changed: 'the file changed while it was read; trying again.',
  mismatch: 'the copy didn’t match the file; trying again.',
  not_found: 'the file isn’t there any more.',
  too_large: 'the file is larger than 25 MB.',
  unreadable: 'the file can’t be read.',
  not_a_document: 'only documents and pictures are copied.',
  gave_up: 'it could not be copied after 8 tries; Agent Inbox tries again once a day.',
  link: 'the copy is in your Drive, but Google gave no link for it; trying again in 6 hours.',
})

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
/** "at 6:40 PM" today, "tomorrow at 12:29 AM" the next calendar day, "on Wednesday at 12:29 AM" after that. */
const when = (iso) => {
  const at = new Date(iso)
  const midnight = (day) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const days = Math.round((midnight(at) - midnight(new Date())) / 86_400_000)
  if (days <= 0) return `at ${clock(iso)}`
  return `${days === 1 ? 'tomorrow' : `on ${at.toLocaleDateString([], { weekday: 'long' })}`} at ${clock(iso)}`
}
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const signingIn = (s) => isRecord(s.sign_in) && typeof s.sign_in.expires_at === 'string' && !Number.isNaN(Date.parse(s.sign_in.expires_at))
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0)
const validStatus = (body) => isRecord(body) && STATES.has(body.state) && isRecord(body.projects) && Array.isArray(body.projects.names)
  && isRecord(body.counts) && Array.isArray(body.failures) && isRecord(body.today)

// the blocks on the page, to read again when Settings opens; and who holds the sign-in wait, which this window has one of
const blocks = new Set()
let signing = null
// a block that leaves the page while it holds the sign-in lets go of it and cancels its attempt: it can never finish, and nothing else could Connect
const forget = () => {
  for (const block of blocks) if (!block.section.isConnected) blocks.delete(block)
  if (signing !== null && !signing.section.isConnected) {
    const gone = signing
    signing = null
    gone.abandon?.()
  }
}
/** Reads the status of every block still on the page again, as Settings does each time it opens. */
export function refreshSharedSettings() {
  forget()
  return blocks.size === 0 ? Promise.resolve(null) : Promise.all([...blocks].map((block) => block.read()))
}

export function renderSharedSettings(host, {
  fetchRef = (url, init) => globalThis.fetch(url, init),
  documentRef = globalThis.document,
  schedule = (fn, ms) => globalThis.setTimeout(fn, ms),
  hubName = null,
  // this window's preload: the hub's own window has agentInboxShared, a paired Mac's has agentInboxDesk
  bridge = () => (hubName === null ? globalThis.agentInboxShared : globalThis.agentInboxDesk),
  projects = () => [],
  open = () => true,
  // Settings slice 2: the section's id (one per instance), its heading, and the one-line form for This Mac's own Drive
  // while a hub is the Inbox in use: `empty()` says whether this Mac's own page holds no cards and no plans
  id = 'shared-settings',
  heading = hubName === null ? null : `${hubName}’s Inbox`,
  compact = null,
} = {}) {
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const section = make('section', 'shared-settings')
  section.id = id
  // this instance, as the page's other instances see it (who holds the sign-in, what to read and draw again)
  const me = { section, read: null, paint: null, abandon: null }
  const ids = id === 'shared-settings' ? 'shared' : id
  // on the other Mac's page the group is that Mac's Inbox's, and says so
  if (heading !== null) section.append(make('h3', '', heading))
  if (hubName !== null) section.append(make('p', 'setup-hint', WORDS.paired))
  // shown while nothing is connected: what Connect does above the body, and What is copied under it
  const intro = make('p', 'shared-intro', WORDS.intro)
  const what = make('details', 'shared-what')
  what.append(make('summary', '', WORDS.what), make('p', 'setup-hint', WORDS.whatText))
  const body = make('div', 'shared-body')
  section.append(intro, body, what)
  host.appendChild(section)

  // The gate secret, in memory only, for this instance
  let gateSecret = null
  let status = null
  // the word a refused status read came back with (a paired Mac's main answers one when it cannot reach the hub)
  let refusal = null
  let note = null
  let busy = false
  let confirming = false
  // the Connect in flight: a newer one, or Cancel, ends what an older one would still do
  let attempts = 0
  let reads = 0
  let polls = 0
  // the control a press came from, focused again once the section is drawn after its answer
  let held = null

  async function askGate() {
    try {
      const api = bridge()
      const given = api && typeof api.gate === 'function' ? await api.gate() : null
      if (typeof given === 'string' && /^[0-9a-f]{64}$/.test(given)) gateSecret = given
    } catch {
      // no secret: the status route answers 403, and the section says where the setup is
    }
  }
  const call = (method, path, payload) => {
    const headers = {}
    if (hubName === null && gateSecret !== null) headers[GATE_HEADER] = gateSecret
    if (payload !== undefined) headers['Content-Type'] = 'application/json'
    return fetchRef(path, { method, headers, cache: 'no-store', ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) })
  }

  async function read() {
    const mine = ++reads
    let next = null
    let refused = null
    try {
      if (hubName === null && gateSecret === null) await askGate()
      const res = await call('GET', ROUTE)
      let answer = null
      try {
        answer = res.ok || hubName !== null ? await res.json() : null
      } catch {
        answer = null
      }
      next = res.ok && validStatus(answer) ? answer : null
      refused = next === null && !res.ok && isRecord(answer) && answer.ok === false && typeof answer.reason === 'string' ? answer.reason : null
    } catch {
      next = null
    }
    if (mine !== reads) return
    status = next
    refusal = refused
    // a sign-in that is done replaces the sentence of an attempt that failed before it
    if (status?.state === 'connected') note = null
    paint()
    // while a sign-in waits, the status every 3 s, and only while Settings is open
    if (status?.state === 'waiting' && open() && section.isConnected) {
      const poll = ++polls
      schedule(() => { if (poll === polls && open() && section.isConnected) void read() }, POLL_MS)
    }
  }

  async function post(action, payload) {
    held = section.contains(documentRef.activeElement) ? documentRef.activeElement.dataset?.sharedFocus ?? null : null
    busy = true
    paint()
    let answer = null
    try {
      answer = await (await call('POST', `${ROUTE}/${action}`, payload)).json()
    } catch {
      answer = null
    }
    busy = false
    note = isRecord(answer) && answer.ok === false && Object.hasOwn(PROBLEMS, answer.reason) ? answer.reason : null
    await read()
    held = null
  }

  const answerOf = async (res) => {
    try {
      return await (await res).json()
    } catch {
      return null
    }
  }

  // Connect: begin the wait on the sitting Mac, ask the hub for the sign-in address, open it in the
  // browser, and hand the hub what the link brought back. signInBegin is called first, in the press
  // itself, before any network call: on a paired Mac it spends that press. Each failure ends the wait,
  // cancels the hub's sign-in of this attempt if it still holds it, and leaves one problem word.
  async function signInRun() {
    held = section.contains(documentRef.activeElement) ? documentRef.activeElement.dataset?.sharedFocus ?? null : null
    const mine = ++attempts
    const api = bridge()
    const beginning = api && typeof api.signInBegin === 'function' ? api.signInBegin() : null
    note = null
    busy = true
    paint()
    let started = null
    const end = async (word) => {
      if (api && typeof api.signInCancel === 'function') await Promise.resolve().then(() => api.signInCancel()).catch(() => null)
      if (started !== null) {
        // the hub's sign-in is this attempt's while it runs out at the time Connect was given
        let now = null
        try {
          now = await (await call('GET', ROUTE)).json()
        } catch {
          now = null
        }
        if (isRecord(now) && isRecord(now.sign_in) && now.sign_in.expires_at === started.expires_at) await answerOf(call('POST', `${ROUTE}/disconnect`, {}))
      }
      if (mine !== attempts) return
      busy = false
      note = word
      await read()
      held = null
    }
    if (beginning === null) return end('no_bridge')
    let began = false
    try {
      began = await beginning
    } catch {
      began = false
    }
    if (began !== true) return end('no_wait')
    const answer = await answerOf(call('POST', `${ROUTE}/connect`, {}))
    if (!isRecord(answer) || answer.ok !== true || typeof answer.auth_url !== 'string' || typeof answer.expires_at !== 'string') {
      return end(isRecord(answer) && Object.hasOwn(PROBLEMS, answer.reason) ? answer.reason : null)
    }
    started = answer
    // the signing-in screen, with Cancel, while the person is in the browser
    busy = false
    await read()
    held = null
    if (mine !== attempts) return
    let back = null
    try {
      back = await api.signInOpen(started.auth_url)
    } catch {
      back = null
    }
    if (mine !== attempts) return
    let finish = null
    if (isRecord(back) && typeof back.code === 'string' && typeof back.state === 'string') finish = { state: back.state, code: back.code }
    else if (isRecord(back) && (back.error === 'access_denied' || back.error === 'other')) {
      // the app gives no state with an error: it is the one the hub's address carried
      let state = null
      try {
        state = new URL(started.auth_url).searchParams.get('state')
      } catch {
        state = null
      }
      finish = { state, error: back.error }
    } else {
      const word = isRecord(back) && Object.hasOwn(OPEN_PROBLEMS, back.problem) ? OPEN_PROBLEMS[back.problem] : 'browser'
      // Cancel was pressed: it has told the hub already
      if (word === null) return
      return end(word)
    }
    busy = true
    paint()
    const done = await answerOf(call('POST', `${ROUTE}/finish`, finish))
    if (mine !== attempts) return
    if (validStatus(done) && done.state === 'connected') {
      busy = false
      await read()
      return
    }
    // the hub ended the sign-in and its status says why; a refusal of the finish itself is said here
    if (validStatus(done)) return end(null)
    return end(isRecord(done) && Object.hasOwn(PROBLEMS, done.reason) ? done.reason : 'refused')
  }

  // This window has one sign-in wait: while another block holds it this one cannot start one, and what this one cancels is the hub's
  async function signIn() {
    if (signing !== null && signing !== me) return
    signing = me
    forget()
    for (const block of blocks) block.paint()
    try {
      await signInRun()
    } finally {
      if (signing === me) signing = null
      forget()
      for (const block of blocks) block.paint()
    }
  }

  // this block left the page during its sign-in: what its attempt would still do is ignored, and the wait on this Mac ends
  function abandon() {
    attempts++
    const api = bridge()
    if (api && typeof api.signInCancel === 'function') void Promise.resolve().then(() => api.signInCancel()).catch(() => null)
  }

  function cancel() {
    attempts++
    const api = bridge()
    const mayEnd = signing === null || signing === me
    void post('disconnect', {}).then(() => {
      if (mayEnd && api && typeof api.signInCancel === 'function') return Promise.resolve().then(() => api.signInCancel()).catch(() => null)
      return null
    })
  }

  const button = (label, key, onPress) => {
    const el = make('button', '', label)
    el.type = 'button'
    el.dataset.sharedFocus = key
    el.disabled = busy || (key === 'connect' && signing !== null && signing !== me)
    el.addEventListener('click', onPress)
    return el
  }
  const link = (label, url) => {
    const safe = safeHttpUrl(url)
    if (!safe) return null
    const a = make('a', 'shared-link', label)
    a.href = safe
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.dataset.linkKind = 'web'
    return a
  }
  const actions = (...els) => {
    const row = make('div', 'shared-actions')
    row.append(...els.filter(Boolean))
    return row
  }
  const checkbox = (id, label, checked, disabled, onChange) => {
    const input = make('input')
    input.id = id
    const row = switchRow(documentRef, { label, input })
    row.classList.add('shared-check')
    input.checked = checked
    input.disabled = disabled || busy
    input.dataset.sharedFocus = id
    input.addEventListener('change', onChange)
    return { row, input }
  }

  // not connected: Connect Google Drive, or in a build that can't sign in one sentence and no control
  const notConnected = (s) => (s.built_in === true
    ? [actions(button('Connect Google Drive', 'connect', () => void signIn()))]
    : [make('p', '', WORDS.cant)])

  function disconnectButtons() {
    if (confirming) {
      return [make('p', '', WORDS.confirm), actions(
        button('Disconnect', 'disconnect-confirm', () => { confirming = false; void post('disconnect', {}) }),
        button('Keep connected', 'keep', () => { confirming = false; paint() }),
      )]
    }
    return [button('Disconnect', 'disconnect', () => { confirming = true; paint() })]
  }

  function projectsBlock(s) {
    const wrap = make('div', 'shared-projects')
    const chosen = new Set(s.projects.names)
    // the projects this page holds, the ones chosen, and the ones the hub says are open (its status has them from 3.4; this page's own Mac's too)
    const offered = Array.isArray(s.projects.open) ? s.projects.open : []
    const names = [...new Set([...projects(), ...s.projects.names, ...offered])]
      .filter((name) => typeof name === 'string' && name !== '' && !isReservedProject(name))
      .sort((a, b) => a.localeCompare(b))
    const boxes = []
    const change = () => void post('projects', { all: all.input.checked, names: boxes.filter((b) => b.input.checked).map((b) => b.name) })
    const all = checkbox(`${ids}-all`, 'All', s.projects.all === true, false, change)
    const list = make('div', 'shared-project-list')
    list.append(all.row)
    names.forEach((name, i) => {
      const box = checkbox(`${ids}-project-${i}`, name, chosen.has(name), s.projects.all === true, change)
      boxes.push({ ...box, name })
      list.append(box.row)
    })
    wrap.append(make('h4', '', WORDS.projects))
    // only while it is true: with a project on, the counts below say what is copied
    if (s.projects.all !== true && chosen.size === 0) wrap.append(make('p', 'setup-hint', WORDS.projectsHint))
    wrap.append(list)
    return wrap
  }

  function countsBlock(s) {
    const wrap = make('div', 'shared-counts')
    if (isRecord(s.paused) && Object.hasOwn(PAUSES, s.paused.reason)) {
      const retry = Number.isNaN(Date.parse(s.paused.until)) ? '' : ` Trying again ${when(s.paused.until)}.`
      wrap.append(make('p', '', `Copies are paused: ${PAUSES[s.paused.reason]}.${retry}`))
    }
    const failed = count(s.counts.failed)
    wrap.append(make('p', 'shared-count', `${count(s.counts.shared)} copied · ${count(s.counts.waiting)} waiting${failed ? ` · ${failed} not copied` : ''}`))
    for (const failure of s.failures) {
      if (!isRecord(failure)) continue
      const why = Object.hasOwn(SHARED_REASONS, failure.reason) ? SHARED_REASONS[failure.reason] : SHARED_REASONS.refused
      wrap.append(make('p', 'setup-hint', `${count(failure.count)} not copied: ${why}`))
    }
    const t = s.today
    if (count(t.files) >= count(t.files_limit) || count(t.bytes) >= count(t.bytes_limit) - 25 * MB) wrap.append(make('p', '', WORDS.usedUp))
    return wrap
  }

  function paint() {
    const focused = (section.contains(documentRef.activeElement) ? documentRef.activeElement.dataset?.sharedFocus : undefined) ?? held ?? undefined
    body.replaceChildren()
    const s = status
    const state = s === null ? 'unavailable' : s.state
    // F7: the state on the section, so the settings index can tell an unavailable Drive from another state
    section.dataset.state = state
    // This Mac's own Drive beside the hub's: in use (connected, to connect again, or signing in) it is drawn in full, else one line
    if (compact !== null && !(state === 'connected' || state === 'needs_reconnect' || (state === 'waiting' && signingIn(s)))) {
      intro.hidden = true
      what.hidden = true
      const text = [note, s?.problem].find((w) => typeof w === 'string' && !(w === 'no_client' && s?.built_in !== true))
      if (text !== undefined) body.append(problemLine(text))
      body.append(make('p', '', compact.empty() ? WORDS.ownEmpty : WORDS.ownNot))
      if (s !== null && s.built_in === true && state !== 'unavailable') body.append(actions(button('Connect', 'connect', () => void signIn())))
      return restoreFocus(focused)
    }
    intro.hidden = state !== 'disconnected' && state !== 'unreadable'
    what.hidden = intro.hidden
    if (state === 'unavailable') {
      // the hub itself answered that its Drive is not available (a status, not a refusal of main's)
      if (hubName !== null && s !== null) {
        body.append(make('p', '', WORDS.hubUnavailable(hubName)))
        return
      }
      body.append(make('p', '', hubName !== null && refusal === 'no_bridge' ? PROBLEMS.no_bridge : hubName !== null && Object.hasOwn(UNREADABLE, refusal ?? '') ? UNREADABLE[refusal](hubName) : WORDS.unavailable))
      return
    }
    // this page's own attempt says why it ended first; the hub's word after it
    // a build that can't sign in says so once, under the section's lines, whatever was refused
    const word = [note, s.problem].find((w) => typeof w === 'string' && !(w === 'no_client' && s.built_in !== true))
    if (word !== undefined) body.append(problemLine(word))
    if (state === 'unreadable') {
      body.append(make('p', '', WORDS.unreadable), ...notConnected(s))
    } else if (state === 'disconnected') {
      body.append(...notConnected(s))
    } else if (state === 'waiting' && !signingIn(s)) {
      body.append(make('p', '', WORDS.notConnected))
    } else if (state === 'waiting') {
      body.append(make('p', '', WORDS.finish), make('p', '', `Waiting until ${clock(s.sign_in.expires_at)}.`), actions(button('Cancel', 'cancel', cancel)))
    } else if (state === 'connected' || state === 'needs_reconnect') {
      if (state === 'connected') {
        const email = isRecord(s.account) && typeof s.account.email === 'string' && s.account.email !== '' ? s.account.email : null
        const account = make('div', 'settings-row shared-account-row')
        account.append(make('p', 'settings-row-label shared-account', email === null ? 'Connected' : `Connected as ${email}`))
        if (!confirming) account.append(actions(link('Open the folder', s.folder), ...disconnectButtons()))
        body.append(account)
        if (confirming) body.append(...disconnectButtons())
      } else {
        // a build that can't sign in says so in place of Connect again, and keeps Disconnect
        const canConnect = s.built_in === true
        body.append(make('p', '', canConnect ? WORDS.reconnect : WORDS.cant))
        if (confirming) body.append(...disconnectButtons())
        else body.append(actions(canConnect ? button('Connect again', 'connect', () => void signIn()) : null, ...disconnectButtons()))
      }
      body.append(projectsBlock(s), countsBlock(s))
    }
    restoreFocus(focused)
  }

  function restoreFocus(focused) {
    const again = focused === undefined ? null : body.querySelector(`[data-shared-focus="${focused}"]`)
    if (again && !again.disabled) again.focus()
  }

  function problemLine(word) {
    const problem = make('p', 'shared-problem', Object.hasOwn(PROBLEMS, word) ? PROBLEMS[word] : PROBLEMS.refused)
    problem.setAttribute('role', 'status')
    return problem
  }

  Object.assign(me, { read, paint, abandon })
  // a block of an earlier drawing that is gone no longer holds the sign-in this one would wait for
  forget()
  blocks.add(me)
  paint()
  void read()
  return section
}
