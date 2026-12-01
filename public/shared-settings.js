// Settings → Shared location: the person connects their own Google Drive, and the hub copies the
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
// (agentInboxShared here, agentInboxDesk on a paired Mac) listens on a loopback port and opens
// Google's sign-in page; the hub makes that page's address and exchanges the code that comes back.
// The four calls, in order: signInListen(), POST connect, signInOpen(auth_url), POST finish.
import { isReservedProject } from '/reserved-projects.js'
import { safeHttpUrl } from '/source.js'

const ROUTE = '/api/shared-location'
const GATE_HEADER = 'X-Agent-Inbox-Shared'
const POLL_MS = 3000
const MB = 1024 * 1024
// the problems about what was typed: they go when a field is edited
const TYPED = new Set(['no_client', 'bad_client_id', 'bad_client_secret'])
// what the sitting Mac's signInOpen answers when no code came back, as a problem word
const OPEN_PROBLEMS = { browser: 'browser', bad_url: 'browser', no_listener: 'listen', timeout: 'expired', interrupted: 'interrupted', cancelled: null }
const STATES = new Set(['unavailable', 'unreadable', 'disconnected', 'waiting', 'connected', 'needs_reconnect'])

const WORDS = {
  intro: 'Copies the documents and pictures your cards name to your own Google Drive, so they open on any device.',
  paired: 'Set up once for this Inbox. It works from every Mac that opens it.',
  what: 'What is copied',
  whatText: 'Only files that an open card of a ticked project names, in that project’s folder, in Downloads, Desktop or Documents, or in a temp folder. Documents and pictures up to 25 MB. They go to a folder named Agent Inbox in your Drive, one folder per project. Agent Inbox can only see the folders and files it makes.',
  unavailable: 'The shared location is set up in the Agent Inbox app, on the Mac that holds this Inbox.',
  unreadable: 'Agent Inbox can’t read its saved Google sign-in. Connect again to replace it.',
  help: 'Make a Google client of the type “Desktop app” and paste its two values here. The steps are in Agent Inbox’s guide “A shared location for a card’s files”, under “Your own Google client”.',
  noBuiltIn: 'This build has no Google client of its own.',
  ownClient: 'Use my own Google client',
  notConnected: 'Not connected.',
  finish: 'Finish in your browser: choose your Google account, then Allow.',
  confirm: 'Disconnect stops new copies and removes their links from cards. Copies already in your Drive stay.',
  reconnect: 'Google needs you to connect again. Copies wait until you do. If this happens every week, your Google setup is still in Testing: see the guide.',
  reconnectBuiltIn: 'Google needs you to connect again. Copies wait until you do.',
  copyFrom: 'Copy files from:',
  noProjects: 'No projects yet: nothing is copied.',
  usedUp: 'Today’s copies are used up (300 files or 500 MB); the rest wait for tomorrow.',
}
const PROBLEMS = {
  bad_client: 'Google didn’t accept the client. Check that its type is “Desktop app” and that the ID and secret are copied whole.',
  denied: 'Sign-in was refused on Google’s page.',
  expired: 'The sign-in ran out before it was finished. Connect again.',
  no_bridge: 'Update Agent Inbox on this Mac to connect from here.',
  listen: 'Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.',
  browser: 'The browser couldn’t be opened for the sign-in. Try again.',
  interrupted: 'The sign-in was interrupted on this Mac. Connect again.',
  stale: 'That sign-in was replaced by a newer one. Connect again.',
  blocked: 'Your Google account’s admin doesn’t allow this sign-in.',
  no_lasting_signin: 'Google didn’t give a lasting sign-in. Try again.',
  offline: 'Google couldn’t be reached. Check the internet connection, then try again.',
  busy: 'Google asked to wait a little. Try again in a minute.',
  no_client: 'Paste the client ID and secret first.',
  bad_client_id: 'That client ID doesn’t look right: it ends in .apps.googleusercontent.com.',
  bad_client_secret: 'That client secret doesn’t look right. Copy it again from Google Cloud.',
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
const isPort = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535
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
  const section = make('section', 'setup-block shared-settings')
  section.id = 'shared-settings'
  section.append(make('h3', '', hubName === null ? 'Shared location' : `Shared location for ${hubName}`), make('p', 'setup-hint', WORDS.intro))
  if (hubName !== null) section.append(make('p', 'setup-hint', WORDS.paired))
  const what = make('details', 'shared-what')
  what.append(make('summary', '', WORDS.what), make('p', 'setup-hint', WORDS.whatText))
  const body = make('div', 'shared-body')
  section.append(what, body)
  host.appendChild(section)

  let status = null
  let note = null
  let busy = false
  let confirming = false
  let replacing = false
  let typedId = ''
  // "Use my own Google client" stays open or closed as the person left it, across draws
  let ownOpen = false
  // the Connect in flight: a newer one, or Cancel, ends what an older one would still do
  let attempts = 0
  let reads = 0
  // the problem line drawn now, and the word of one the person has edited away since the last Connect
  let problemLine = null
  let problemWord = null
  let dismissed = null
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
    // Replace the client keeps its fields until the sign-in moves on, a refusal included
    if (status?.state !== 'disconnected') replacing = false
    paint()
    // while a sign-in waits, the status every 3 s, and only while Settings is open
    if (status?.state === 'waiting' && open() && section.isConnected) {
      const poll = ++polls
      schedule(() => { if (poll === polls && open() && section.isConnected) void read() }, POLL_MS)
    }
  }

  async function post(action, payload) {
    held = section.contains(documentRef.activeElement) ? documentRef.activeElement.dataset?.sharedFocus ?? null : null
    dismissed = null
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

  // Connect: listen on the sitting Mac, ask the hub for the sign-in address, open it in the browser, and
  // hand the hub what came back. signInListen is called first, in the press itself: on a paired Mac it
  // spends that press. Each failure closes the listener, cancels the hub's sign-in of this attempt if it
  // still holds it, and leaves one problem word.
  async function signIn(payload) {
    held = section.contains(documentRef.activeElement) ? documentRef.activeElement.dataset?.sharedFocus ?? null : null
    const mine = ++attempts
    const api = bridge()
    const listening = api && typeof api.signInListen === 'function' ? api.signInListen() : null
    dismissed = null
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
    if (listening === null) return end('no_bridge')
    let listened = null
    try {
      listened = await listening
    } catch {
      listened = null
    }
    if (!isRecord(listened) || !isPort(listened.port)) return end('listen')
    const answer = await answerOf(call('POST', `${ROUTE}/connect`, { redirect_port: listened.port, ...payload }))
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
      // the listener gives no state with an error: it is the one the hub's address carried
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
  // Connect, with the person's own client from the fields; both empty send what the screen gives
  // (the built-in client by name, or no choice: the client the sealed file names)
  const connectButton = (fields) => button('Connect Google Drive', 'connect', () => void signIn(fields ? fields.connect() : {}))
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
    const row = make('div', 'shared-check')
    const input = make('input')
    input.type = 'checkbox'
    input.id = id
    input.checked = checked
    input.disabled = disabled || busy
    input.dataset.sharedFocus = id
    input.addEventListener('change', onChange)
    const text = make('label', '', label)
    text.htmlFor = id
    row.append(input, text)
    return { row, input }
  }

  // editing a field answers the sentence about what was typed, in place: nothing else is drawn again
  function edited() {
    if (problemLine === null || !TYPED.has(problemWord)) return
    dismissed = problemWord
    problemLine.remove()
    problemLine = null
  }

  function clientFields(empty = {}) {
    const id = make('input')
    id.type = 'text'
    id.id = 'shared-client-id'
    id.autocomplete = 'off'
    id.spellcheck = false
    id.value = typedId
    id.dataset.sharedFocus = 'client-id'
    id.addEventListener('input', () => { typedId = id.value; edited() })
    const secret = make('input')
    secret.type = 'password'
    secret.id = 'shared-client-secret'
    secret.autocomplete = 'off'
    secret.dataset.sharedFocus = 'client-secret'
    secret.addEventListener('input', edited)
    const field = (input, label) => {
      const row = make('div', 'shared-field')
      const text = make('label', '', label)
      text.htmlFor = input.id
      row.append(text, input)
      return row
    }
    const connect = () => {
      const clientId = id.value.trim()
      const clientSecret = secret.value.trim()
      secret.value = ''
      return clientId === '' && clientSecret === '' ? empty : { client_id: clientId, client_secret: clientSecret }
    }
    return { els: [field(id, 'Client ID'), field(secret, 'Client secret'), make('p', 'setup-hint', WORDS.help)], connect }
  }

  // not connected: with a built-in client, Connect (the built-in client by name) and the own client
  // behind a disclosure; without one, a line saying so, then the fields and Connect
  function notConnected(s) {
    if (s.built_in !== true) {
      const fields = clientFields()
      return [make('p', '', WORDS.noBuiltIn), ...fields.els, actions(connectButton(fields))]
    }
    const fields = clientFields({ client: 'built_in' })
    const own = make('details', 'shared-own')
    own.open = ownOpen
    own.append(make('summary', '', WORDS.ownClient), ...fields.els)
    return [actions(connectButton(fields)), own]
  }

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
    const all = checkbox('shared-all', 'All projects', s.projects.all === true, false, change)
    wrap.append(make('p', '', WORDS.copyFrom), all.row)
    names.forEach((name, i) => {
      const box = checkbox(`shared-project-${i}`, name, chosen.has(name), s.projects.all === true, change)
      boxes.push({ ...box, name })
      wrap.append(box.row)
    })
    if (s.projects.all !== true && chosen.size === 0) wrap.append(make('p', 'setup-hint', WORDS.noProjects))
    return wrap
  }

  function countsBlock(s) {
    const wrap = make('div', 'shared-counts')
    if (isRecord(s.paused) && Object.hasOwn(PAUSES, s.paused.reason)) {
      const retry = Number.isNaN(Date.parse(s.paused.until)) ? '' : ` Trying again ${when(s.paused.until)}.`
      wrap.append(make('p', '', `Copies are paused: ${PAUSES[s.paused.reason]}.${retry}`))
    }
    wrap.append(make('p', '', `${count(s.counts.shared)} shared · ${count(s.counts.waiting)} waiting · ${count(s.counts.failed)} not copied`))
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
    const own = body.querySelector('details.shared-own')
    if (own) ownOpen = own.open
    body.replaceChildren()
    problemLine = null
    problemWord = null
    const s = status
    const state = s === null ? 'unavailable' : s.state
    if (state === 'unavailable') {
      body.append(make('p', '', WORDS.unavailable))
      return
    }
    // this page's own attempt says why it ended first; the hub's word after it
    const word = [note, s.problem].find((w) => typeof w === 'string' && w !== dismissed)
    if (word !== undefined) {
      const problem = make('p', 'shared-problem', Object.hasOwn(PROBLEMS, word) ? PROBLEMS[word] : PROBLEMS.refused)
      problem.setAttribute('role', 'status')
      body.append(problem)
      problemLine = problem
      problemWord = word
    }
    // the person's own client on file: Connect uses it again, or the fields replace it (a build with a
    // built-in client shows its own screen instead, whatever was saved)
    const ownClient = isRecord(s.client) && s.client.kind === 'own' && typeof s.client.id === 'string' ? s.client.id : null
    const ownOnFile = ownClient !== null && s.built_in !== true
    // signed in with a built-in client this build does not have
    const builtInGone = isRecord(s.client) && s.client.kind === 'built_in' && s.built_in !== true
    if (state === 'unreadable') {
      body.append(make('p', '', WORDS.unreadable), ...notConnected(s))
    } else if (state === 'disconnected' && ownOnFile && replacing) {
      const fields = clientFields()
      body.append(make('p', '', WORDS.notConnected), ...fields.els, actions(connectButton(fields)))
    } else if (state === 'disconnected' && ownOnFile) {
      body.append(make('p', '', WORDS.notConnected), make('p', '', `Client ID: ${ownClient}`), actions(
        connectButton(null),
        button('Replace the client', 'replace', () => { replacing = true; paint() }),
      ))
    } else if (state === 'disconnected') {
      body.append(...notConnected(s))
    } else if (state === 'waiting' && !signingIn(s)) {
      body.append(make('p', '', WORDS.notConnected))
    } else if (state === 'waiting') {
      body.append(make('p', '', WORDS.finish), make('p', '', `Waiting until ${clock(s.sign_in.expires_at)}.`), actions(button('Cancel', 'cancel', cancel)))
    } else if (state === 'connected' || state === 'needs_reconnect') {
      if (state === 'connected') {
        const email = isRecord(s.account) && typeof s.account.email === 'string' && s.account.email !== '' ? s.account.email : null
        body.append(make('p', 'shared-account', email === null ? 'Connected' : `Connected as ${email}`))
        if (confirming) body.append(...disconnectButtons())
        else body.append(actions(link('Open the folder', s.folder), ...disconnectButtons()))
      } else if (builtInGone) {
        const fields = clientFields()
        body.append(make('p', '', WORDS.noBuiltIn), ...fields.els)
        if (confirming) body.append(...disconnectButtons())
        else body.append(actions(connectButton(fields), ...disconnectButtons()))
      } else {
        body.append(make('p', '', ownClient === null ? WORDS.reconnectBuiltIn : WORDS.reconnect))
        if (confirming) body.append(...disconnectButtons())
        else body.append(actions(button('Connect again', 'connect', () => void signIn({})), ...disconnectButtons()))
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
