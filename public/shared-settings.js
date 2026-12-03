// Settings → Google Drive (the shared location): the person connects their own Google Drive, and the hub copies the
// documents and pictures that ticked projects' open cards name to it (src/shared-location.ts).
//
// It calls only the status route and its four POSTs. On this Mac's own page each carries the gate
// secret that main hands this window's main frame alone (electron/setup-preload.cjs,
// agentInboxShared.gate()); it lives in this module's memory and is sent on those five routes and
// nowhere else, never put in the DOM, storage, a URL or a log. A browser has no bridge, so the status
// route answers 403 and the section says where the setup is. On a paired Mac (`hubName`) the page
// asks no secret: the hub's remote entry takes the pairing as the key. Text from the hub, Google or a
// card is set with textContent; a link only through safeHttpUrl.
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
  unreadable: 'Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.',
  cant: 'This build can’t connect to Google Drive. The released Mac app can.',
  notConnected: 'Not connected.',
  finish: 'Finish in your browser: choose your Google account, press Allow, then let the browser open Agent Inbox.',
  confirm: 'Disconnect stops new copies and removes their links from cards. Copies already in your Drive stay.',
  reconnect: 'Google needs you to connect again. Copies wait until you do.',
  projects: 'Projects',
  projectsHint: 'Nothing is copied until one is on.',
  usedUp: 'Today’s copies are used up (300 files or 500 MB); the rest wait for tomorrow.',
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

// The gate secret, in memory only, for this page's life
let gateSecret = null
let refreshShown = null
/** Reads the status again, as Settings does each time it opens. */
export function refreshSharedSettings() {
  return refreshShown ? refreshShown() : Promise.resolve(null)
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
} = {}) {
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const section = make('section', 'shared-settings')
  section.id = 'shared-settings'
  // on the other Mac's page the group is that Mac's Inbox's, and says so
  if (hubName !== null) section.append(make('h3', '', `${hubName}’s Inbox`), make('p', 'setup-hint', WORDS.paired))
  // shown while nothing is connected: what Connect does above the body, and What is copied under it
  const intro = make('p', 'shared-intro', WORDS.intro)
  const what = make('details', 'shared-what')
  what.append(make('summary', '', WORDS.what), make('p', 'setup-hint', WORDS.whatText))
  const body = make('div', 'shared-body')
  section.append(intro, body, what)
  host.appendChild(section)

  let status = null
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
    try {
      if (hubName === null && gateSecret === null) await askGate()
      const res = await call('GET', ROUTE)
      const answer = res.ok ? await res.json() : null
      next = validStatus(answer) ? answer : null
    } catch {
      next = null
    }
    if (mine !== reads) return
    status = next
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
  async function signIn() {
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

  function cancel() {
    attempts++
    const api = bridge()
    void post('disconnect', {}).then(() => {
      if (api && typeof api.signInCancel === 'function') return Promise.resolve().then(() => api.signInCancel()).catch(() => null)
      return null
    })
  }

  const button = (label, key, onPress) => {
    const el = make('button', '', label)
    el.type = 'button'
    el.dataset.sharedFocus = key
    el.disabled = busy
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
    const names = [...new Set([...projects(), ...s.projects.names])]
      .filter((name) => typeof name === 'string' && name !== '' && !isReservedProject(name))
      .sort((a, b) => a.localeCompare(b))
    const boxes = []
    const change = () => void post('projects', { all: all.input.checked, names: boxes.filter((b) => b.input.checked).map((b) => b.name) })
    const all = checkbox('shared-all', 'All', s.projects.all === true, false, change)
    const list = make('div', 'shared-project-list')
    list.append(all.row)
    names.forEach((name, i) => {
      const box = checkbox(`shared-project-${i}`, name, chosen.has(name), s.projects.all === true, change)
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
    intro.hidden = state !== 'disconnected' && state !== 'unreadable'
    what.hidden = intro.hidden
    if (state === 'unavailable') {
      body.append(make('p', '', WORDS.unavailable))
      return
    }
    // this page's own attempt says why it ended first; the hub's word after it
    // a build that can't sign in says so once, under the section's lines, whatever was refused
    const word = [note, s.problem].find((w) => typeof w === 'string' && !(w === 'no_client' && s.built_in !== true))
    if (word !== undefined) {
      const problem = make('p', 'shared-problem', Object.hasOwn(PROBLEMS, word) ? PROBLEMS[word] : PROBLEMS.refused)
      problem.setAttribute('role', 'status')
      body.append(problem)
    }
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
    const again = focused === undefined ? null : body.querySelector(`[data-shared-focus="${focused}"]`)
    if (again && !again.disabled) again.focus()
  }

  refreshShown = read
  paint()
  void read()
  return section
}
