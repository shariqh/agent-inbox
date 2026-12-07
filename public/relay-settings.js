// Settings → Macs, its last block: remote access through a relay (docs/relay.md).
//
// On this Mac's own page only: drawn where window.agentInboxRelay exists and agentInboxDesk.connection()
// answers `{ mode: 'local' }`, never on another Mac's Inbox page. Electron main owns everything
// (electron/relay-client.cjs behind the bridge in electron/setup-preload.cjs): the relay key, the
// socket, the connector keys. This block asks it through `view()` and its `onChange`, and shows:
//
// - not available: one sentence (no Keychain, a build that can't, a window the app does not own);
// - off: the relay's address and Turn on;
// - on: where, what state it is in and the relay's own status (plain text), and Turn off;
// - always: this Inbox's key with Copy, which the relay's owner adds;
// - the connections, each with its number of keys and Remove (asked once more);
// - while connected: Create connector key with a label, which shows the address `<relay>/mcp`, the new key
//   and its header value `Bearer <key>` once, each with Copy, until Done or until Settings opens again.
//
// Turn on, Create connector key and Remove need a fresh press: main takes the click itself. Every
// string reaches the DOM as textContent; the relay's status and a connection's label are its text.

const PLACEHOLDER = 'https://relay.example.com'
const DEFAULT_LABEL = 'Claude'
const HINT = 'Lets an assistant on the web, such as Claude, ask you questions here and read your answers, through a relay you choose. Nothing on this Mac accepts a connection.'
const KEY_HINT = 'The relay’s owner adds this key, so the relay knows this Inbox.'
const MADE_HINT = 'This is the only time Agent Inbox shows this key. In claude.ai: Customize → Connectors → Add → Add custom connector, then paste the address.'
// claude.ai's dialog takes the key one of two ways (claude.com/docs/connectors/custom/add-unlisted): as an API key it sends as
// Authorization: Bearer, or as a request header it sends exactly as typed, so that value carries the Bearer prefix
const MADE_HOW = 'If it asks for an API key sent as Authorization: Bearer, paste the key. If it shows Request headers instead (under Advanced), add one named authorization and paste the header value.'

const UNAVAILABLE = {
  no_keychain: 'Agent Inbox can’t use this Mac’s Keychain, so it can’t keep a relay key safe. Unlock this Mac, choose Allow if macOS asks, then open Settings again.',
  store: 'Remote access through a relay isn’t available in this build of Agent Inbox.',
  failed: 'Agent Inbox couldn’t read the relay’s state. Open Settings again to try again.',
}
const UNOWNED = 'Another Agent Inbox viewer is running on this Mac, so this window can’t set up a relay. Quit it, then reopen Agent Inbox.'

const STATES = {
  connecting: 'Connecting…',
  online: 'Connected.',
  retrying: 'Can’t reach the relay. Trying again…',
  not_added: 'The relay hasn’t added this Inbox yet. Give its owner this Inbox’s key.',
  not_active: 'Remote access isn’t active for this Inbox on this relay.',
  replaced: 'Another connection replaced this one.',
  key_unreadable: 'Agent Inbox can’t read its relay key. Unlock this Mac, then open Settings again.',
}

// the relay's own words for its two refusals (docs/relay.md): the block's sentence already says each
const RELAY_SAYS = {
  not_added: 'This Inbox isn’t added to the relay yet.',
  not_active: 'Remote access isn’t active for this Inbox.',
}
const REMOVED_MS = 5_000
const sameWords = (a, b) => typeof a === 'string' && typeof b === 'string' && a.replace(/[‘’]/g, '\'').trim().toLowerCase() === b.replace(/[‘’]/g, '\'').trim().toLowerCase()

const BAD_ADDRESS = 'Use the relay’s https:// address, like https://relay.example.com.'
const SHARED = {
  no_keychain: UNAVAILABLE.no_keychain,
  store: UNAVAILABLE.store,
  not_saved: 'Agent Inbox couldn’t save the relay settings. Try again.',
  offline: 'The relay isn’t connected, so nothing was changed.',
  no_answer: 'The relay didn’t answer. Try again.',
  unavailable: UNOWNED,
}
const TURN_ON = { ...SHARED, no_press: 'Agent Inbox didn’t see your press. Press Turn on again.', bad_address: BAD_ADDRESS }
const CREATE = {
  ...SHARED,
  no_press: 'Agent Inbox didn’t see your press. Press Create connector key again.',
  offline: 'The relay isn’t connected, so no key was made.',
  too_many: 'This Inbox has ten connections, the most a relay keeps. Remove one first.',
  bad_label: 'Use a label of 1 to 60 characters on one line.',
  no_answer: 'The relay didn’t answer, so no key was made. Try again.',
}
const REMOVE = { ...SHARED, no_press: 'Agent Inbox didn’t see your press. Press Remove again.', not_found: 'That connection is already gone.' }
const FAILED = { turnOn: 'Agent Inbox couldn’t turn it on. Try again.', turnOff: 'Agent Inbox couldn’t turn it off. Try again.', create: 'The relay didn’t make the key. Try again.', remove: 'The relay didn’t remove it. Try again.' }

/** The relay's origin as main takes it (electron/relay-client.cjs relayAddress); else null. */
function addressOf(text) {
  try {
    const url = new URL(text)
    const loopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '' && (url.pathname === '/' || url.pathname === '')
    return plain && (url.protocol === 'https:' || loopback) ? url.origin : null
  } catch {
    return null
  }
}

let refreshShown = null

/** Asks main again, as Settings does each time it opens; a key shown once goes. */
export function refreshRelaySettings() {
  return refreshShown ? refreshShown() : Promise.resolve(null)
}

export function renderRelaySettings(host, {
  relay = () => globalThis.agentInboxRelay,
  desk = () => globalThis.agentInboxDesk,
  documentRef = globalThis.document,
  copy = (text) => globalThis.navigator.clipboard.writeText(text),
  schedule = (fn, ms) => globalThis.setTimeout(fn, ms),
} = {}) {
  refreshShown = null
  const api = relay()
  if (!api || typeof api.view !== 'function') return null
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const button = (id, label, className = '') => {
    const el = make('button', className, label)
    el.type = 'button'
    el.id = id
    return el
  }
  const field = (id, label, input) => {
    const wrap = make('div', 'connect-field')
    const name = make('label', '', label)
    name.htmlFor = id
    input.id = id
    input.type = 'text'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('autocapitalize', 'off')
    wrap.append(name, input)
    return wrap
  }
  const copyButton = (id, value) => {
    const el = button(id, 'Copy', 'rs-copy')
    el.addEventListener('click', () => {
      const text = value()
      if (text) Promise.resolve(copy(text)).catch(() => {})
    })
    return el
  }

  const section = make('section', 'relay-settings')
  section.id = 'relay-settings'
  section.hidden = true
  const heading = make('h3', '', 'Remote access through a relay')
  const hint = make('p', 'setup-hint', HINT)
  const unavailable = make('p', 'setup-hint')
  unavailable.id = 'relay-unavailable'

  const address = make('input')
  address.placeholder = PLACEHOLDER
  address.maxLength = 300
  const turnOn = make('button', 'connect-primary', 'Turn on')
  turnOn.type = 'submit'
  turnOn.id = 'relay-turn-on'
  const form = make('form', 'connect-form')
  form.id = 'relay-form'
  form.noValidate = true
  form.append(field('relay-address', 'Relay address', address), turnOn)

  const onBlock = make('div', 'rs-on')
  const where = make('p', 'rs-where')
  where.id = 'relay-where'
  const turnOff = button('relay-turn-off', 'Turn off')
  onBlock.append(where, turnOff)
  const state = make('p', 'rs-state')
  state.id = 'relay-state'
  state.setAttribute('role', 'status')
  state.setAttribute('aria-live', 'polite')
  const said = make('p', 'rs-said', 'The relay says: ')
  said.id = 'relay-said'
  const status = make('span', '')
  status.id = 'relay-status'
  said.append(status)

  const keyBlock = make('div', 'rs-key-block')
  const keyRow = make('p', 'rs-line')
  const keyValue = make('code', 'rs-code')
  keyValue.id = 'relay-key'
  keyRow.append(make('span', 'rs-name', 'This Inbox’s key'), keyValue, copyButton('relay-key-copy', () => keyValue.textContent))
  keyBlock.append(keyRow, make('p', 'setup-hint', KEY_HINT))

  const listBlock = make('div', 'rs-list')
  const list = make('ul', 'rs-connections')
  list.id = 'relay-connections'
  listBlock.append(make('h4', '', 'Connections'), list)
  const confirmText = make('p', '')
  const confirmYes = button('relay-confirm-yes', 'Remove', 'connect-danger')
  const confirmNo = button('relay-confirm-no', 'Keep')
  const confirmBox = make('div', 'rs-confirm')
  confirmBox.id = 'relay-confirm'
  const confirmActions = make('div', 'connect-actions')
  confirmActions.append(confirmYes, confirmNo)
  confirmBox.append(confirmText, confirmActions)

  const label = make('input')
  label.maxLength = 60
  label.value = DEFAULT_LABEL
  const create = make('button', 'connect-primary', 'Create connector key')
  create.type = 'submit'
  create.id = 'relay-create'
  const createForm = make('form', 'connect-form')
  createForm.id = 'relay-create-form'
  createForm.noValidate = true
  createForm.append(field('relay-label', 'Label', label), create)

  const made = make('div', 'rs-made')
  made.id = 'relay-made'
  const madeKey = make('code', 'rs-code')
  madeKey.id = 'relay-made-key'
  const madeUrl = make('code', 'rs-code')
  madeUrl.id = 'relay-made-url'
  const madeHeader = make('code', 'rs-code')
  madeHeader.id = 'relay-made-header'
  const madeUrlRow = make('p', 'rs-line')
  madeUrlRow.append(make('span', 'rs-name', 'Address'), madeUrl, copyButton('relay-made-url-copy', () => madeUrl.textContent))
  const madeKeyRow = make('p', 'rs-line')
  madeKeyRow.append(make('span', 'rs-name', 'Key'), madeKey, copyButton('relay-made-key-copy', () => madeKey.textContent))
  const madeHeaderRow = make('p', 'rs-line')
  madeHeaderRow.append(make('span', 'rs-name', 'Header value'), madeHeader, copyButton('relay-made-header-copy', () => madeHeader.textContent))
  const done = button('relay-made-done', 'Done')
  made.append(make('p', '', MADE_HINT), madeUrlRow, madeKeyRow, madeHeaderRow, make('p', 'setup-hint', MADE_HOW), done)

  const message = make('p', 'connect-message')
  message.id = 'relay-message'
  message.setAttribute('role', 'status')
  message.setAttribute('aria-live', 'polite')

  section.append(heading, hint, unavailable, form, onBlock, state, said, keyBlock, listBlock, confirmBox, createForm, made, message)
  host.appendChild(section)

  let view = null
  let busy = false
  let sentence = ''
  let noted = false // the sentence is a note (a connection was removed), not a refusal
  let confirming = null // the connection asked about: { id, label }
  let shown = null // the key made, until Done: { key, url }
  let reads = 0
  let typedFor = undefined // the address last put in the field, so a repaint never replaces what is typed

  function paint() {
    const available = view?.available === true
    unavailable.textContent = available ? '' : UNAVAILABLE[view?.reason] ?? UNOWNED
    unavailable.hidden = available
    hint.hidden = !available
    // the settings say on: Turn off stays, whatever else could be read
    const on = view?.enabled === true
    form.hidden = !available || on
    if (available && !on && view.address !== typedFor) {
      address.value = view.address ?? ''
      typedFor = view.address
    }
    onBlock.hidden = !on
    where.textContent = !on ? '' : typeof view.address === 'string' ? `On, through ${view.address}` : 'On.'
    const word = available ? STATES[view.state] ?? '' : ''
    state.textContent = word
    state.hidden = word === ''
    // the relay's own line, only when it says something the state sentence does not
    const repeats = available && (sameWords(view.status, word) || sameWords(view.status, RELAY_SAYS[view.state]))
    status.textContent = available && !repeats ? view.status : ''
    said.hidden = status.textContent === ''
    // the key is for the relay's owner: shown while off, and until the relay has added this Inbox
    keyValue.textContent = available && typeof view.key === 'string' ? view.key : ''
    const keyWanted = available && (view.state === 'off' || view.state === 'not_added' || view.added !== true)
    keyBlock.hidden = keyValue.textContent === '' || !keyWanted
    const connections = available && Array.isArray(view.connections) ? view.connections : []
    list.replaceChildren(...connections.map((connection) => {
      const item = make('li', 'rs-connection')
      const remove = button(`relay-remove-${connection.id}`, 'Remove', 'rs-remove')
      // only a connected relay can remove a key: offline, Remove could only say nothing changed
      remove.hidden = view.state !== 'online'
      remove.addEventListener('click', () => {
        confirming = { id: connection.id, label: connection.label }
        sentence = ''
        paint()
        confirmNo.focus({ preventScroll: true })
      })
      item.append(make('span', 'rs-connection-label', connection.label), make('span', 'rs-connection-keys', `${connection.keys} ${connection.keys === 1 ? 'key' : 'keys'}`), remove)
      return item
    }))
    listBlock.hidden = connections.length === 0
    if (confirming !== null && !connections.some((c) => c.id === confirming.id)) confirming = null
    confirmBox.hidden = confirming === null
    confirmText.textContent = confirming === null ? '' : `Remove ${confirming.label}? Its connector keys stop working at once.`
    createForm.hidden = !(available && view.state === 'online')
    made.hidden = shown === null
    madeKey.textContent = shown?.key ?? ''
    madeUrl.textContent = shown?.url ?? ''
    madeHeader.textContent = shown ? `Bearer ${shown.key}` : ''
    message.textContent = sentence
    message.hidden = sentence === ''
    message.classList.toggle('connect-note', sentence !== '' && noted)
    for (const control of section.querySelectorAll('input, button')) control.disabled = busy
  }

  async function refresh(opened = false) {
    const mine = ++reads
    let next
    try {
      next = await api.view()
    } catch {
      next = { available: false, reason: 'failed' }
    }
    if (mine !== reads) return view
    view = next !== null && typeof next === 'object' ? next : { available: false, reason: 'failed' }
    // the key shown once goes when Settings opens again, or when the relay is no longer connected
    if (opened || view.available !== true || view.state !== 'online') shown = null
    paint()
    return view
  }

  async function run(kind, call, words, after) {
    if (busy) return
    busy = true
    sentence = ''
    noted = false
    paint()
    let answer
    try {
      answer = await call()
    } catch {
      answer = null
    }
    busy = false
    const ok = answer !== null && typeof answer === 'object' && answer.ok === true
    const reason = !ok && answer !== null && typeof answer === 'object' && typeof answer.reason === 'string' ? answer.reason : null
    sentence = ok ? '' : reason !== null && Object.hasOwn(words, reason) ? words[reason] : FAILED[kind]
    if (ok) after?.(answer)
    await refresh()
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const typed = address.value.trim()
    if (addressOf(typed) === null) {
      sentence = BAD_ADDRESS
      paint()
      return
    }
    void run('turnOn', () => api.turnOn(typed), TURN_ON)
  })
  turnOff.addEventListener('click', () => {
    void run('turnOff', () => api.turnOff(), SHARED)
  })
  createForm.addEventListener('submit', (event) => {
    event.preventDefault()
    void run('create', () => api.createKey(label.value.trim()), CREATE, (answer) => {
      shown = { key: answer.key, url: answer.url }
    }).then(() => { if (shown !== null) done.focus({ preventScroll: true }) })
  })
  confirmNo.addEventListener('click', () => {
    confirming = null
    paint()
  })
  confirmYes.addEventListener('click', () => {
    if (confirming === null) return
    const { id, label: removed } = confirming
    confirming = null
    void run('remove', () => api.remove(id), REMOVE, () => {
      const said = `Removed ${removed}.`
      sentence = said
      noted = true
      // the note lasts a few seconds, or until the next action
      schedule(() => {
        if (sentence !== said || !noted) return
        sentence = ''
        noted = false
        paint()
      }, REMOVED_MS)
    })
  })
  done.addEventListener('click', () => {
    shown = null
    paint()
    if (!createForm.hidden) create.focus({ preventScroll: true })
  })

  void (async () => {
    const deskApi = desk()
    let local = false
    try {
      const answer = deskApi && typeof deskApi.connection === 'function' ? await deskApi.connection() : null
      local = answer !== null && typeof answer === 'object' && answer.mode === 'local'
    } catch {
      local = false
    }
    // another Mac's page, or a missing desk: nothing is drawn and main is asked nothing
    if (!local) {
      section.remove()
      return
    }
    section.hidden = false
    if (typeof api.onChange === 'function') api.onChange(() => { void refresh() })
    refreshShown = () => {
      if (!section.isConnected) return Promise.resolve(null)
      if (!busy) {
        sentence = ''
        noted = false
        confirming = null
      }
      return refresh(true)
    }
    await refresh()
  })()
  return section
}
