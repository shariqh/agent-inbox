// Settings → Macs, its second half: using another Mac's Inbox (#617 PR 3c; design
// docs/superpowers/specs/2026-11-17-remote-inbox-design.md §3.3, architecture notes in
// docs/architecture/remote-inbox.md, "The connecting Mac's screens").
//
// On this Mac's own page only: drawn where window.agentInboxConnect exists and
// agentInboxDesk.connection() answers `{ mode: 'local' }`, never on the hub's page. Main owns
// everything (electron/remote-connect.cjs behind the bridge in electron/setup-preload.cjs); this
// section asks it, through `view()` and its `onChange`, and shows one state at a time:
//
// - not available: one sentence (not macOS, a viewer the app does not own, no Keychain);
// - no Mac connected: Connect to another Mac, which shows Address, Code and Connect with one line of help;
// - connecting or disconnecting: every control disabled, and a line saying so;
// - a refusal: one sentence per reason, saying what to do next, with Replace it where that helps;
// - connected: "<label>", its status, Show its Inbox and Disconnect, then (#637) one line about its
//   update ("<label> runs 3.3.0 · Update" when its own update controller has verified a newer
//   release); then (#617 PR 4b), behind "Open desk command", the command: one text field, Save and
//   Remove. Save only proposes it: main shows the command in a native dialog and stores it only when
//   the owner presses Save there.
//
// The label comes from the other Mac: text it chose, set with textContent, never proof of
// anything. Every string reaches the DOM as textContent.

// The hub's pairing-code rule, mirrored (src/remote-pair.ts, electron/remote-connect-rules.cjs);
// test/dom/settings-connect.test.ts compares the two over many inputs. A malformed code is never
// sent: on the hub it would use up one of the code's five tries.
import { allOfferWords } from '/all-view.js'

const CODE_TYPED = /^[0-9A-Za-z -]{1,64}$/
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{10}$/

export function normaliseCode(text) {
  if (typeof text !== 'string' || !CODE_TYPED.test(text)) return null
  const plain = text.replace(/[ -]/g, '').toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0')
  return CODE_PATTERN.test(plain) ? plain : null
}

const HELP = 'On the other Mac, Settings → Macs → Add a Mac shows both.'
// the hub panel's sentence for the same situation (public/remote-settings.js) is the model
const UNOWNED = 'Another Agent Inbox viewer is running on this Mac, so this window can’t use another Mac’s Inbox. Quit it, then reopen Agent Inbox.'
const NOT_MAC = 'Using another Mac’s Inbox works only on macOS.'
const NO_KEYCHAIN = 'Agent Inbox can’t use this Mac’s Keychain, so it can’t keep the other Mac’s key safe. Unlock this Mac, choose Allow if macOS asks, then open Settings again.'
const BAD_CODE = 'The code is 10 letters and digits. Check it on the other Mac and try again.'
const FALLBACK = 'Agent Inbox couldn’t connect. Try again.'
const PAIRED_ON_HUB = 'The other Mac now lists this Mac, but this Mac couldn’t save the connection. On the other Mac, remove this Mac under Settings → Macs, then try again with a new code.'
const OWN_ACCOUNT = 'Use a Mac signed in to Tailscale with your own account.'
const SHARING_SWITCH = 'Settings → Macs → Let my other Macs use this Inbox'
// forget() could not write the file: main answers no hub and the problem `forget_not_saved`
const UNSAVED = 'This Mac has stopped using the other Mac’s Inbox, but couldn’t save that. Connecting a Mac will try again.'
const STILL_UNSAVED = 'This Mac still couldn’t save that it stopped using the other Mac’s Inbox. Try again in a moment.'
// #617 PR 4b: the Open desk command (electron/remote-connect-rules.cjs validDeskCommand is the rule)
const DESK_EXAMPLE = 'ssh -t my-mac {attach}'
const BAD_DESK_COMMAND = 'Use one line of plain characters that contains {desk} or {attach}, and no other braces.'
const BUSY_DESK_COMMAND = 'Answer the question that is already open first.'

// One sentence for every word connect() can answer (electron/remote-connect.d.cts, ConnectAnswer).
// `failed` is also what the preload answers for any failed call, so it blames nothing in particular.
const REFUSALS = {
  unsupported: NOT_MAC,
  no_keychain: 'Agent Inbox couldn’t use this Mac’s Keychain to keep the other Mac’s key safe. Unlock this Mac, choose Allow if macOS asks, then try again.',
  bad_address: 'That address isn’t right. Copy it from the other Mac: it looks like mac-name.tail1234.ts.net.',
  bad_code: BAD_CODE,
  newer_schema: 'A newer Agent Inbox saved this Mac’s connection. Update Agent Inbox on this Mac, then try again.',
  bad_file: 'This Mac’s saved connection can’t be used.',
  hub_exists: 'A Mac is already connected.',
  no_cli: 'Tailscale isn’t installed on this Mac. Install it, sign in, and try again.',
  failed: 'Something went wrong while connecting. Try again. If it keeps happening, check that Tailscale is running on this Mac.',
  not_running: 'Tailscale isn’t running on this Mac, or it’s signed out. Open Tailscale, sign in, and try again.',
  tagged_self: 'In Tailscale, this Mac belongs to a tag, not to your account. Sign this Mac in to Tailscale with your own account, then try again.',
  not_in_tailnet: 'That address isn’t in your Tailscale network. Copy the address the other Mac shows.',
  not_found: 'None of the devices in your Tailscale network has that address. Is the other Mac on and signed in to Tailscale?',
  duplicate_name: 'More than one device in your Tailscale network has that name. Rename one in Tailscale, then try again.',
  not_your_device: 'That Mac isn’t signed in to Tailscale with your account. Use a Mac signed in with your own account.',
  tagged_device: `In Tailscale, that Mac belongs to a tag, not to your account. ${OWN_ACCOUNT}`,
  unreachable: 'Couldn’t reach that Mac. Is it awake, with Agent Inbox open?',
  bad_certificate: 'That Mac’s HTTPS certificate isn’t valid, so nothing was sent. Check this Mac’s date and time, and press Test on the other Mac (Settings → Macs), then try again.',
  not_agent_inbox: `That address doesn’t answer as an Agent Inbox. On the other Mac, check ${SHARING_SWITCH}.`,
  refused: 'The other Mac said no. The code may be wrong or used up, or its sharing may not allow your Tailscale account. Make a new code there and try again.',
  write_failed: 'This Mac couldn’t save the connection. Try again.',
  too_large: 'This Mac couldn’t save the connection: its saved file is too large.',
  forgotten: 'You disconnected while it was connecting, so nothing is connected.',
  changed: 'The connection changed while it was connecting. Check what is connected, then try again.',
}
// the refusals a replace can get past: a stored Mac, or a saved file that can't be used
const REPLACEABLE = new Set(['hub_exists', 'bad_file'])

// The saved file's problems (StoreProblem), said above the form while no Mac is connected.
const DAMAGED = 'This Mac’s saved connection is damaged. Connecting a Mac replaces it.'
const PROBLEMS = {
  unreadable: 'This Mac’s saved connection can’t be read. Connecting a Mac replaces it.',
  bad_file: 'This Mac’s saved connection file isn’t safe to use. Connecting a Mac replaces it.',
  too_large: DAMAGED,
  not_json: DAMAGED,
  bad_schema: DAMAGED,
  bad_entry: DAMAGED,
  newer_schema: 'A newer Agent Inbox saved this Mac’s connection. Update Agent Inbox on this Mac to change it.',
  forget_not_saved: UNSAVED,
}

/**
 * One word per connection state, the same in the strip (public/hub-strip.js), in this section and,
 * for `retrying`, on the other Mac's page ("Reconnecting to <label>…", public/hub-mode.js).
 */
/** #701: a guest hub's list (hub.scope, set by main for a guest pairing only), or null for a full-access one. */
export const sharedOf = (hub) => (hub && Array.isArray(hub.scope) ? hub.scope : null)

/** #701: a guest's connection, by the stored pairing or by the hub's own answer */
const guestOf = (hub) => hub?.guest === true || sharedOf(hub) !== null

/** #701: what the strip adds after "Showing <label>’s Inbox" for a hub that shares some projects with this Mac. */
export function sharedNote(hub) {
  const scope = sharedOf(hub)
  if (scope === null) return ''
  if (scope.length === 0) return ': nothing shared with you right now'
  return `: shared with you, ${scope.length === 1 ? scope[0] : `${scope.length} projects`}`
}

/** #701: the sentence under a guest hub in Settings → Macs. */
function sharedSentence(hub, scope) {
  if (scope.length === 0) return `${hub.label} shares nothing with you right now.`
  const names = scope.length === 1 ? scope[0] : `${scope.slice(0, -1).join(', ')} and ${scope[scope.length - 1]}`
  return scope.length === 1
    ? `${hub.label} shares ${names} with you. You can read it and answer its asks.`
    : `${hub.label} shares ${names} with you. You can read them and answer their asks.`
}

export function stateWord(hub) {
  if (hub?.state === 'online') return 'Online'
  if (hub?.state === 'retrying') return hub.reason === 'connecting' ? 'Connecting…' : 'Reconnecting…'
  if (hub?.state === 'refused') return 'Not connected'
  return 'Checking…'
}

// What this section adds to the word: why, from view().hub.reason.
const RETRYING = {
  unreachable: (name) => `Can’t reach ${name}.`,
  bad_certificate: (name) => `${name}’s HTTPS certificate isn’t valid.`,
  not_agent_inbox: (name) => `${name} isn’t sharing its Inbox. On ${name}, check ${SHARING_SWITCH}.`,
  no_cli: () => 'Tailscale isn’t installed on this Mac.',
  failed: () => 'Tailscale on this Mac can’t be read.',
  not_running: () => 'Tailscale isn’t running on this Mac, or it’s signed out.',
  no_keychain: () => 'This Mac’s Keychain isn’t available yet.',
}
const REFUSED = {
  refused: (name) => `${name} no longer accepts this Mac.`,
  node_changed: (name) => `${name}’s address now belongs to another device.`,
  secret_unreadable: (name) => `This Mac can’t read its key for ${name}.`,
  not_found: (name) => `${name} is no longer in your Tailscale network.`,
  not_in_tailnet: (name) => `${name} is no longer in your Tailscale network.`,
  duplicate_name: (name) => `More than one device now has ${name}’s name.`,
  not_your_device: (name) => `${name} is no longer signed in to Tailscale with your account.`,
  tagged_device: (name) => `In Tailscale, ${name} now belongs to a tag, not to your account.`,
  tagged_self: () => 'In Tailscale, this Mac now belongs to a tag, not to your account.',
}

function hubStatus(hub) {
  const word = stateWord(hub)
  const name = hub.label
  const reason = typeof hub.reason === 'string' ? hub.reason : null
  if (hub.state === 'retrying' && reason !== null && Object.hasOwn(RETRYING, reason)) return `${word} ${RETRYING[reason](name)}`
  if (hub.state === 'refused') return `${word}. ${(reason !== null && Object.hasOwn(REFUSED, reason) ? REFUSED[reason] : REFUSED.refused)(name)}`
  return word
}

const SHOW_REFUSALS = {
  busy: (name) => `${name}’s Inbox closed itself several times. Try again in a minute.`,
  not_found: () => 'That Mac isn’t connected any more.',
  not_ready: (name) => `${name}’s Inbox isn’t ready yet. Try again in a moment.`,
  not_owned: () => UNOWNED,
}

const hostOf = (origin) => {
  try {
    return new URL(origin).host
  } catch {
    return ''
  }
}

// #637: the other Mac's update (electron/hub-update.cjs): one sentence per refusal word it answers
const UPDATE_REFUSALS = {
  setup_running: (name) => `${name} is setting up agents. Try again when that is done.`,
  installing: (name) => `${name} is already installing an update.`,
  not_here: (name) => `Agent Inbox on ${name} can’t install updates by itself. Update it on ${name}.`,
  nothing_newer: (name) => `${name} has no newer version to install.`,
  busy: (name) => `${name} is busy with an update step. Try again in a moment.`,
  not_ready: (name) => `${name} isn’t ready yet. Try again in a moment.`,
}
// the other Mac has the update routes and still answered 403 (this Mac was removed from its list, or its login or host changed)
const NOT_ACCEPTED = (name) => `${name} didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on ${name}.`
// what a start can answer besides those words
const START_REFUSALS = {
  ...UPDATE_REFUSALS,
  offline: (name) => `${name} isn’t online.`,
  refused: NOT_ACCEPTED,
}
// while one of these lasts, the section asks again every few seconds
const FOLLOWED = new Set(['updating', 'restarting'])
const UPDATE_EVERY_MS = 5_000

/** The one line about the other Mac's update, from hubUpdate()'s answer; '' when there is nothing to say. */
function updateSentence(update, name) {
  if (update === null) return ''
  const refusal = typeof update.reason === 'string' && Object.hasOwn(UPDATE_REFUSALS, update.reason) ? UPDATE_REFUSALS[update.reason](name) : ''
  switch (update.phase) {
    case 'idle':
      if (update.status === 'checking') return `${name} is checking for updates…`
      if (update.status === 'downloading') return `${name} is downloading an update.`
      if (update.canStart && update.status === 'failed') return `The last try to install version ${update.newer} on ${name} didn’t finish. You can try again.`
      if (update.canStart) return `${name} can update to ${update.newer}. Its Agent Inbox restarts when done.`
      // with nothing newer there, the update line says nothing at all
      return typeof update.newer === 'string' ? refusal : ''
    case 'updating':
      if (update.status === 'downloading') return `${name} is downloading the update…`
      return `${name} is installing the update. Its Agent Inbox restarts when it is done…`
    case 'restarting': return `Agent Inbox on ${name} is restarting…`
    case 'done': return `${name} now runs Agent Inbox ${update.version}.`
    case 'failed': return `The update didn’t finish: ${name} still runs ${update.version ?? 'its old version'}. Open Settings → Updates on ${name} to see why.`
    case 'not_back': return `${name} hasn’t come back since the update started. Check that Mac: Agent Inbox may need to be opened there.`
    case 'old_hub': return `${name} runs an older Agent Inbox that can’t be updated from here. Update it once on ${name} itself, with Check for Updates… in its Agent Inbox menu.`
    case 'refused': return NOT_ACCEPTED(name)
    case 'unreadable': return `Agent Inbox couldn’t read ${name}’s updates.`
    default: return ''
  }
}

// Task 4.2 (shared project): the friend's join choices. `owner` is the hub's owner's name, or null
const ownerOf = (hub) => (typeof hub.ownerName === 'string' && hub.ownerName !== '' ? hub.ownerName : null)
const JOIN_NOTE = (owner) => `Your agents’ questions and plans in this project go to ${owner ?? 'the owner'}’s Mac. It must be on, and this app open.`
// PR 4 pictures: before joining, the note says what a join does, not what happened
const JOIN_NOTE_BEFORE = (owner) => { const said = JOIN_NOTE(owner); return `Once you join, ${said[0].toLowerCase()}${said.slice(1)}` }
const LEFT_UNTOLD = (owner) => `Left here. ${owner ?? 'The owner'}’s Mac wasn’t told; its open questions stay until it’s back.`
const JOIN_UPDATE = (name) => `Update Agent Inbox on ${name} to let your agents join.`
// PR 4: after a join, board calls go to the hub, so this Mac's own plans in `local` are out of its agents' reach
const JOIN_PLANS = (local) => `Plans already in ${local} stay on this Mac, and your agents can’t update them after you join.`
const JOINED_PLANS = (local) => `Plans made in ${local} before you joined stay on this Mac, and your agents can’t update them.`
// PR 4: leaving closes that person's open questions in the hub's project, so it is asked first
const LEAVE_ASK = (hubProject) => `Leave ${hubProject}? Your agents’ open questions there close.`
// `project` is the hub's project, `chosen` this Mac's; joined, taken and changed are not helped by trying again
const JOIN_REFUSALS = {
  offline: (hub) => `${hub.label} isn’t online. Try again when it is.`,
  not_shared: (hub, project) => `${ownerOf(hub) ?? 'The owner'} hasn’t let your agents work in ${project}.`,
  joined: (_hub, _project, chosen) => `${chosen} already joins a shared project.`,
  taken: () => 'Another of your projects already joins this one.',
  changed: () => 'The connection changed. Pick again.',
}
const JOIN_FAILED = 'Couldn’t join. Try again.'
const LEAVE_FAILED = 'Couldn’t leave. Try again.'
// this Mac's own projects as main takes one (electron/hub-view.cjs joinName): never an `@` one, nor the rail's `unknown`
const localProject = (name) => typeof name === 'string' && name !== '' && name !== 'unknown' && name.length <= 254 && !name.startsWith('@') && !/[\u0000-\u001f\u007f]/.test(name)

let refreshShown = null
let stopShown = null

/** Asks main for the section again, as Settings does each time it opens. */
export function refreshConnectSettings() {
  return refreshShown ? refreshShown() : Promise.resolve(null)
}

export function renderConnectSettings(host, {
  connect = () => globalThis.agentInboxConnect,
  desk = () => globalThis.agentInboxDesk,
  documentRef = globalThis.document,
  platform = () => globalThis.navigator?.platform ?? '',
  schedule = (fn, ms) => globalThis.setTimeout(fn, ms),
  // Task 4.2: this Mac's own project names, for the join choices
  projects = () => [],
  // #787: All's status read now ({ available, reason, macs }, or null), public/all-view.js offer()
  allStatus = null,
} = {}) {
  refreshShown = null
  stopShown?.()
  stopShown = null
  const api = connect()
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

  // drawn hidden until the desk says this is this Mac's own page
  const section = make('section', 'connect-settings')
  section.id = 'connect-settings'
  section.hidden = true
  const hint = make('p', 'setup-hint')
  hint.id = 'connect-hint'

  const address = make('input')
  address.placeholder = 'mac-name.tail1234.ts.net'
  address.maxLength = 300
  const code = make('input')
  code.placeholder = '10 letters and digits'
  code.maxLength = 64
  const submit = make('button', 'connect-primary', 'Connect')
  submit.type = 'submit'
  submit.id = 'connect-submit'
  const form = make('form', 'connect-form')
  form.id = 'connect-form'
  form.noValidate = true
  form.append(field('connect-address', 'Address', address), field('connect-code', 'Code', code), submit)

  // with none connected: the one button that shows the address and code fields
  const open = button('connect-open', 'Connect to another Mac')
  let formOpen = false

  const hubBlock = make('div', 'connect-hub')
  hubBlock.id = 'connect-hub'
  const hubRow = make('div', 'settings-row connect-hub-row')
  const hubWho = make('p', 'settings-row-label connect-hub-who')
  const hubName = make('span', 'connect-hub-name')
  hubName.id = 'connect-hub-name'
  const hubStatusLine = make('span', 'connect-hub-status')
  hubStatusLine.id = 'connect-hub-status'
  hubWho.append(hubName, ' ', hubStatusLine)
  const pairAgain = make('p', 'setup-hint')
  pairAgain.id = 'connect-pair-again'
  const show = button('connect-show', 'Show its Inbox')
  // #787: the All view, both Macs' Inboxes in one page
  const showAll = button('connect-all', 'Show all Inboxes', 'connect-primary')
  const disconnect = button('connect-disconnect', 'Disconnect')
  // a section drawn with no way to read All's status does not offer it
  showAll.hidden = typeof allStatus !== 'function'
  const hubActions = make('div', 'connect-actions')
  hubActions.append(show, showAll, disconnect)
  hubRow.append(hubWho, hubActions)
  // #787: under the row, that All is on, or why it cannot be
  const allLine = make('p', 'setup-hint connect-all-line')
  allLine.id = 'connect-all-line'

  // #617 PR 4b: Open desk's command, under the connected Mac's controls
  const deskBlock = make('div', 'connect-desk')
  deskBlock.id = 'connect-desk'
  const deskHelp = make('p', 'setup-hint')
  deskHelp.id = 'connect-desk-help'
  const deskExample = make('p', 'setup-hint connect-desk-example', 'For example: ')
  deskExample.id = 'connect-desk-example'
  deskExample.append(make('code', '', DESK_EXAMPLE))
  const deskInput = make('input')
  deskInput.maxLength = 512
  deskInput.placeholder = DESK_EXAMPLE
  const deskSave = make('button', 'connect-primary', 'Save')
  deskSave.type = 'submit'
  deskSave.id = 'connect-desk-save'
  const deskRemove = button('connect-desk-remove', 'Remove')
  const deskForm = make('form', 'connect-form connect-desk-form')
  deskForm.id = 'connect-desk-form'
  deskForm.noValidate = true
  deskForm.append(field('connect-desk-command', 'Command', deskInput), deskSave, deskRemove)
  const deskSaved = make('p', 'setup-hint')
  deskSaved.id = 'connect-desk-saved'
  const deskMessage = make('p', 'connect-message')
  deskMessage.id = 'connect-desk-message'
  deskMessage.setAttribute('role', 'status')
  deskMessage.setAttribute('aria-live', 'polite')
  const deskOpen = make('details', 'connect-desk-open')
  deskOpen.append(make('summary', '', 'Open desk command'), deskHelp, deskExample, deskForm, deskSaved, deskMessage)
  deskBlock.append(deskOpen)

  // #637: one line about the other Mac's update: "<label> runs 3.3.0 · Update" when it may start
  const updateBlock = make('div', 'connect-update')
  updateBlock.id = 'connect-update'
  const updateLine = make('p', 'setup-hint connect-update-line')
  updateLine.id = 'connect-update-line'
  updateLine.setAttribute('role', 'status')
  updateLine.setAttribute('aria-live', 'polite')
  const updateVersion = make('span', 'connect-update-version')
  updateVersion.id = 'connect-update-version'
  const updateSaidLine = make('span', 'connect-update-status')
  updateSaidLine.id = 'connect-update-status'
  const updateStart = button('connect-update-start', 'Update', 'connect-link')
  updateLine.append(updateVersion, updateSaidLine, updateStart)
  updateBlock.append(updateLine)
  // #701: what a hub that shares some projects with this Mac lets it do
  const guestLine = make('p', 'setup-hint connect-guest')
  guestLine.id = 'connect-guest'
  // Task 4.2: which of this Mac's projects joins each project where the hub lets this Mac's agents work
  const joinBlock = make('div', 'connect-join')
  joinBlock.id = 'connect-join'
  hubBlock.append(hubRow, allLine, guestLine, joinBlock, pairAgain, updateBlock, deskBlock)

  const busyLine = make('p', 'connect-busy')
  busyLine.id = 'connect-busy'
  busyLine.setAttribute('role', 'status')
  busyLine.setAttribute('aria-live', 'polite')
  const message = make('p', 'connect-message')
  message.id = 'connect-message'
  message.setAttribute('role', 'status')
  message.setAttribute('aria-live', 'polite')
  const replace = button('connect-replace', 'Replace it')
  const offer = make('div', 'connect-actions')
  offer.id = 'connect-offer'
  offer.append(replace)
  const confirmText = make('p', 'connect-confirm-text')
  confirmText.id = 'connect-confirm-text'
  const confirmYes = button('connect-confirm-yes', 'Disconnect', 'connect-danger')
  const confirmNo = button('connect-confirm-no', 'Keep')
  const confirmBox = make('div', 'connect-confirm')
  confirmBox.id = 'connect-confirm'
  const confirmActions = make('div', 'connect-actions')
  confirmActions.append(confirmYes, confirmNo)
  confirmBox.append(confirmText, confirmActions)

  section.append(hubBlock, open, hint, form, busyLine, message, offer, confirmBox)
  host.appendChild(section)

  // what is on screen beyond view(): one of these at a time
  let view = null
  let busy = null // null | 'connect' | 'forget'
  let said = '' // the last answer's sentence
  let note = false // that sentence is a note, not an error
  let shownKey = null // what is shown (the hub, its state, what is on top): a sentence goes when it changes
  let offered = null // { reason, address, code, label } after a refusal Replace can get past
  let confirming = null // null | 'replace' | 'disconnect'
  let reads = 0
  // #617 PR 4b: the Open desk command's own state: a save or remove in flight, its sentence, and the
  // saved command last put in the field, so a repaint never replaces what the owner is typing
  let deskBusy = false
  let deskSaid = ''
  let deskShown // undefined until the field first shows a hub's command
  // #637: the other Mac's update as main last answered it, a start in flight, a start's refusal, the
  // newest read, and whether a follow-up read is scheduled
  let update = null
  let updateBusy = false
  let updateSaid = ''
  let updateReads = 0
  let updateFollowing = false
  // Task 4.2: a join or leave in flight, its sentence ({ hubProject, text }), and what the join choices were last drawn from
  let joinBusy = false
  let joinSaid = null
  let joinDrawn = null
  // PR 4: a choice away from a joined project, waiting on Leave or Stay ({ hub, hubProject, joined, chosen })
  let leaving = null
  // PR 4: the choice a leave-and-join in flight is making ({ hubProject, chosen }), shown until it ends
  let joinShowing = null
  // #787: All's status as last read, and the newest read
  let allOffer = null
  let allReads = 0

  const connected = () => Boolean(view && view.available === true && view.hub)

  function paint() {
    const available = Boolean(view && view.available === true)
    const keychain = available && view.keychain === true
    const hub = connected() ? view.hub : null
    const problem = available && typeof view.problem === 'string' ? view.problem : null
    // a refusal Replace can get past keeps the form, whatever main stores meanwhile
    const showHub = hub !== null && busy !== 'connect' && offered === null
    const formAllowed = available && !showHub && (keychain || busy === 'connect') && problem !== 'newer_schema'
    // the fields show once Connect to another Mac is pressed, and stay while an answer is about them
    const showForm = formAllowed && (formOpen || busy === 'connect' || offered !== null)
    // a question about something no longer on screen is no longer asked
    if ((confirming === 'disconnect' && !showHub) || (confirming === 'replace' && offered === null)) confirming = null

    if (!available) hint.textContent = /^Mac/.test(String(platform())) ? UNOWNED : NOT_MAC
    else if (!showHub && !keychain && busy !== 'connect') hint.textContent = NO_KEYCHAIN
    else hint.textContent = showForm ? HELP : ''
    hint.hidden = hint.textContent === ''
    open.hidden = !formAllowed || showForm

    hubBlock.hidden = !showHub
    guestLine.hidden = true
    let allOpen = false
    if (showHub) {
      hubName.textContent = hub.label
      hubStatusLine.textContent = hubStatus(hub)
      hubWho.title = hostOf(hub.origin)
      const refused = hub.state === 'refused'
      pairAgain.textContent = refused ? `To pair again: press Disconnect, then connect with a new code from ${hub.label}.` : ''
      pairAgain.hidden = !refused
      const saved = typeof hub.deskCommand === 'string' && hub.deskCommand !== '' ? hub.deskCommand : null
      deskHelp.textContent = `What this Mac runs in your terminal to open a session’s desk on ${hub.label}: {desk} stands for the desk’s name, {attach} for the whole tmux attach command.`
      if (saved !== deskShown) {
        deskInput.value = saved ?? ''
        deskShown = saved
      }
      deskRemove.hidden = saved === null
      deskSaved.textContent = saved === null ? '' : `Open desk appears on each session in ${hub.label}’s Inbox.`
      deskSaved.hidden = saved === null
      guestLine.hidden = sharedOf(hub) === null
      // #701: a guest neither updates the other Mac nor opens its desks
      const scope = sharedOf(hub)
      guestLine.textContent = scope === null ? '' : sharedSentence(hub, scope)
      deskBlock.hidden = guestOf(hub)
      // #787: a guest's pairing is not offered All whatever its status says
      allOpen = !guestOf(hub) && allOffer?.available === true
      // main keeps 'all' when studio later needs an update, refuses or is a guest: say why, not "On now"
      const why = allOpen ? null : allOfferWords(guestOf(hub) ? 'guest' : allOffer?.reason, hub.label)
      const allSaid = view.mode === 'all' && allOpen ? `On now: all Inboxes, This Mac’s and ${hub.label}’s together.` : why ?? ''
      allLine.textContent = showAll.hidden ? '' : allSaid
      allLine.hidden = allLine.textContent === ''
      if (why === null) showAll.removeAttribute('title')
      else showAll.title = why
    } else {
      deskShown = undefined
      deskSaid = ''
    }
    const updatable = showHub && typeof api.hubUpdate === 'function' && !guestOf(hub)
    updateBlock.hidden = !updatable
    if (updatable) {
      const known = update !== null && update.id === hub.id ? update.answer : null
      const startable = known?.canStart === true && typeof known.newer === 'string' && (known.phase === 'idle' || known.phase === 'failed')
      const said = updateBusy ? `Asking ${hub.label} to update…` : updateSaid !== '' ? updateSaid : updateSentence(known, hub.label)
      // behind and nothing else to say: "<label> runs 3.3.0 · Update"
      const plain = startable && !updateBusy && updateSaid === '' && known.phase === 'idle' && known.status !== 'failed'
      updateVersion.textContent = plain && known?.version ? `${hub.label} runs ${known.version} · ` : ''
      updateVersion.hidden = updateVersion.textContent === ''
      updateSaidLine.textContent = plain ? '' : said
      updateSaidLine.hidden = updateSaidLine.textContent === ''
      updateStart.textContent = 'Update'
      updateStart.setAttribute('aria-label', `Update ${hub.label}`)
      updateStart.hidden = !startable
      updateLine.hidden = updateVersion.hidden && updateSaidLine.hidden && updateStart.hidden
    }
    paintJoins(showHub ? hub : null)
    deskMessage.textContent = deskSaid
    deskMessage.hidden = deskSaid === ''
    form.hidden = !showForm

    busyLine.textContent = busy === 'connect' ? 'Connecting…' : busy === 'forget' ? 'Disconnecting…' : ''
    busyLine.hidden = busyLine.textContent === ''
    // a sentence from the last answer first; with none, the saved file's problem while no Mac is connected
    message.textContent = said !== '' ? said : !showHub && available && problem ? PROBLEMS[problem] ?? DAMAGED : ''
    message.hidden = message.textContent === ''
    message.classList.toggle('connect-note', said !== '' && note)
    offer.hidden = offered === null || confirming !== null
    confirmBox.hidden = confirming === null
    if (confirming === 'replace' && offered) {
      confirmText.textContent = offered.reason === 'hub_exists' && offered.label
        ? `This Mac stops using ${offered.label}’s Inbox and uses the new one. ${offered.label} keeps this Mac in its list until you remove it there.`
        : 'This replaces the saved connection on this Mac.'
      confirmYes.textContent = 'Replace'
    } else if (confirming === 'disconnect' && hub) {
      confirmText.textContent = `This Mac stops using ${hub.label}’s Inbox. ${hub.label} keeps this Mac in its list until you remove it there.`
      confirmYes.textContent = 'Disconnect'
    }
    for (const control of section.querySelectorAll('input, button')) control.disabled = busy !== null
    if (!allOpen) showAll.disabled = true
    for (const control of joinBlock.querySelectorAll('select, button')) control.disabled = busy !== null || joinBusy
    if (deskBusy) for (const control of deskBlock.querySelectorAll('input, button')) control.disabled = true
    if (updateBusy) updateStart.disabled = true
  }

  // ── Task 4.2: the join choices ──────────────────────────────────────────

  const joinsOf = () => (Array.isArray(view?.joins) ? view.joins : [])

  /**
   * For a guest's hub: one choice per project where it lets this Mac's agents work (and per project still joined
   * there), or, from a hub that says nothing of agents, one line to update it. Drawn again only when what it
   * shows changed, so a choice being used is never replaced under the pointer.
   */
  function paintJoins(hub) {
    const agents = hub && guestOf(hub) && sharedOf(hub) !== null ? hub.agents : undefined
    const joins = hub ? joinsOf() : []
    const hubProjects = [...new Set([...(Array.isArray(agents) ? agents : []), ...joins.map((join) => join.hubProject)])].sort()
    const older = agents === null && joins.length === 0
    let local = []
    try {
      const listed = projects()
      local = Array.isArray(listed) ? listed : []
    } catch {
      local = []
    }
    const mine = [...new Set([...local.filter(localProject), ...joins.map((join) => join.project)])].sort()
    // while the hub isn't online a join is refused, and a switch would leave first: only Don't join is on offer
    const online = hub?.state === 'online'
    // a question about a join that is no longer there (left elsewhere, another hub) is no longer asked
    if (leaving && (hub?.id !== leaving.hub || !hubProjects.includes(leaving.hubProject)
      || (joins.find((join) => join.hubProject === leaving.hubProject)?.project ?? null) !== leaving.joined)) leaving = null
    const key = JSON.stringify([hub?.id ?? null, hub?.label ?? null, hub ? ownerOf(hub) : null, online, older, hubProjects, joins, mine, joinSaid, leaving, joinShowing])
    joinBlock.hidden = !older && hubProjects.length === 0
    if (key === joinDrawn) return
    joinDrawn = key
    const active = documentRef.activeElement
    const kept = active && joinBlock.contains(active) ? active.id : null
    joinBlock.replaceChildren()
    if (older) joinBlock.append(make('p', 'setup-hint connect-join-update', JOIN_UPDATE(hub.label)))
    hubProjects.forEach((hubProject, index) => {
      const joined = joins.find((join) => join.hubProject === hubProject)?.project ?? null
      const taken = new Set(joins.filter((join) => join.hubProject !== hubProject).map((join) => join.project))
      // the same name is suggested while nothing is chosen; the page knows no repositories
      const suggested = joined === null && mine.includes(hubProject) && !taken.has(hubProject) ? hubProject : null
      const box = make('div', 'connect-join-project')
      box.dataset.hubProject = hubProject
      const row = make('div', 'settings-row')
      const words = make('span', 'settings-row-text')
      const label = make('label', 'settings-row-label', hubProject)
      const select = make('select')
      select.id = `connect-join-${index}`
      label.htmlFor = select.id
      select.setAttribute('aria-label', `Your project that joins ${hubProject}`)
      words.append(label, make('small', 'settings-row-hint', 'Your project that joins it'))
      const none = make('option', '', 'Don’t join')
      none.value = ''
      select.append(none)
      for (const project of mine) {
        const option = make('option', '', project === suggested ? `${project} (suggested)` : project)
        option.value = project
        option.disabled = !online || taken.has(project)
        select.append(option)
      }
      const asking = leaving && leaving.hubProject === hubProject ? leaving : null
      const showing = joinShowing && joinShowing.hubProject === hubProject ? joinShowing : null
      const shown = asking ? asking.chosen : showing ? showing.chosen : joined ?? ''
      select.value = shown
      select.addEventListener('change', () => { picked(hub, hubProject, joined, select.value, select.id) })
      row.append(words, select)
      box.append(row)
      if (asking) {
        const confirm = make('div', 'remote-confirm connect-join-confirm')
        const leave = button(`${select.id}-leave`, 'Leave')
        const stay = button(`${select.id}-stay`, 'Stay')
        leave.addEventListener('click', () => {
          leaving = null
          void choose(hub, hubProject, asking.joined, asking.chosen, select.id)
        })
        stay.addEventListener('click', () => {
          leaving = null
          joinDrawn = null
          paint()
          documentRef.getElementById(select.id)?.focus({ preventScroll: true })
        })
        confirm.append(make('p', '', LEAVE_ASK(hubProject)), leave, stay)
        box.append(confirm)
      }
      box.append(make('p', 'setup-hint connect-join-note', joined === null ? JOIN_NOTE_BEFORE(ownerOf(hub)) : JOIN_NOTE(ownerOf(hub))))
      // the project chosen, or suggested while nothing is; never under Don't join
      const local = shown !== '' ? shown : suggested
      if (local !== null) box.append(make('p', 'setup-hint connect-join-plans', local === joined ? JOINED_PLANS(local) : JOIN_PLANS(local)))
      if (joinSaid && joinSaid.hubProject === hubProject) {
        const said = make('p', 'connect-message connect-join-message', joinSaid.text)
        said.setAttribute('role', 'status')
        box.append(said)
      }
      joinBlock.append(box)
    })
    if (kept) documentRef.getElementById(kept)?.focus({ preventScroll: true })
  }

  /** A choice made: away from a joined project it asks first (Leave or Stay); from Don't join it joins at once. */
  function picked(hub, hubProject, joined, chosen, focus) {
    if (joined === null) {
      void choose(hub, hubProject, joined, chosen, focus)
      return
    }
    leaving = chosen === joined ? null : { hub: hub.id, hubProject, joined, chosen }
    joinDrawn = null
    paint()
    documentRef.getElementById(leaving ? `${focus}-stay` : focus)?.focus({ preventScroll: true })
  }

  /** Leaves what `hubProject` was joined from (when anything), then joins `chosen` to it (unless "Don't join"). */
  async function choose(hub, hubProject, joined, chosen, focus) {
    if (chosen === (joined ?? '')) return
    if (joinBusy || busy !== null || typeof api.joinProject !== 'function' || typeof api.leaveProject !== 'function') {
      // nothing was asked: the choice shows what main holds again
      joinDrawn = null
      paint()
      return
    }
    joinBusy = true
    joinSaid = null
    joinShowing = { hubProject, chosen }
    paint()
    const ask = async (call) => {
      try {
        const answer = await call()
        return answer !== null && typeof answer === 'object' ? answer : { ok: false, reason: 'failed' }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    }
    let text = ''
    let left = true
    if (joined !== null) {
      const answer = await ask(() => api.leaveProject(joined))
      // already gone here (another window left it) counts as left
      left = answer.ok === true || answer.reason === 'not_joined'
      if (!left && answer.available !== false) text = LEAVE_FAILED
      else if (answer.ok === true && answer.posted === false) text = LEFT_UNTOLD(ownerOf(hub))
    }
    if (left && chosen !== '') {
      const answer = await ask(() => api.joinProject(hub.id, chosen, hubProject))
      if (answer.ok !== true && answer.available !== false) {
        const reason = typeof answer.reason === 'string' && Object.hasOwn(JOIN_REFUSALS, answer.reason) ? answer.reason : null
        text = reason === null ? JOIN_FAILED : JOIN_REFUSALS[reason](hub, hubProject, chosen)
      }
    }
    joinBusy = false
    joinShowing = null
    joinSaid = text === '' ? null : { hubProject, text }
    joinDrawn = null
    await refresh()
    documentRef.getElementById(focus)?.focus({ preventScroll: true })
  }

  // #637: asks main for the other Mac's update; while one is followed, again every few seconds
  async function refreshUpdate() {
    const mine = ++updateReads
    const id = connected() && typeof api.hubUpdate === 'function' && !guestOf(view.hub) ? view.hub.id : null
    if (id === null) {
      update = null
      paint()
      return
    }
    let answer
    try {
      answer = await api.hubUpdate(id)
    } catch {
      answer = null
    }
    if (mine !== updateReads) return
    update = answer !== null && typeof answer === 'object' && answer.ok === true ? { id, answer } : null
    paint()
    const busyThere = update !== null && (FOLLOWED.has(update.answer.phase) || (update.answer.phase === 'idle' && ['checking', 'downloading', 'installing'].includes(update.answer.status)))
    if (busyThere && !updateFollowing && section.isConnected) {
      updateFollowing = true
      schedule(() => {
        updateFollowing = false
        if (section.isConnected) void refreshUpdate()
      }, UPDATE_EVERY_MS)
    }
  }

  // A focused control that the paint hid or disabled (focus may then fall to the body) leaves focus on
  // `fallback`; focus somewhere else on the page is left alone.
  // with no Mac connected, where the keyboard goes: the address field while it shows, else the button that shows it
  const entry = () => (form.hidden ? open : address)
  function keepFocus(fallback) {
    const active = documentRef.activeElement
    if (active && active !== documentRef.body && !section.contains(active)) return
    if (active && section.contains(active) && !active.hidden && !active.closest('[hidden]') && !active.disabled) return
    fallback?.focus({ preventScroll: true })
  }

  async function refresh() {
    const mine = ++reads
    let next
    try {
      next = await api.view()
    } catch {
      next = { available: false }
    }
    if (mine !== reads) return view
    view = next !== null && typeof next === 'object' ? next : { available: false }
    if (offered !== null && offered.reason === 'hub_exists' && view.hub) offered.label = view.hub.label
    // a sentence is about what was shown when it was said; an offer keeps its own until answered
    const key = JSON.stringify([view.available === true, view.showing ?? null, view.hub?.id ?? null, view.hub?.state ?? null])
    if (shownKey !== null && key !== shownKey && offered === null && busy === null) {
      said = ''
      note = false
      updateSaid = ''
      if (!joinBusy) joinSaid = null
    }
    shownKey = key
    paint()
    void refreshUpdate()
    void refreshAll()
    return view
  }

  // #787: whether All may be chosen, read again with each answer from main; a read that fails keeps it off
  async function refreshAll() {
    const mine = ++allReads
    let answer = null
    if (connected() && typeof allStatus === 'function') {
      try {
        answer = await allStatus()
      } catch {
        answer = null
      }
    }
    if (mine !== allReads) return
    allOffer = answer !== null && typeof answer === 'object' ? answer : null
    paint()
  }

  async function run(kind, call) {
    if (busy !== null) return null
    busy = kind
    said = ''
    note = false
    confirming = null
    paint()
    let answer
    try {
      answer = await call()
    } catch {
      answer = null
    }
    busy = null
    await refresh()
    return answer
  }

  async function sendConnect(input) {
    const label = offered?.label ?? null
    const answer = await run('connect', () => api.connect(input))
    offered = null
    if (answer !== null && typeof answer === 'object' && answer.available === false) {
      said = ''
    } else if (answer !== null && typeof answer === 'object' && answer.ok === true) {
      said = answer.replacedHub === true && label ? `${label} still lists this Mac until you remove it there.` : ''
      note = said !== ''
      address.value = ''
      code.value = ''
      formOpen = false
    } else {
      const reason = answer !== null && typeof answer === 'object' && typeof answer.reason === 'string' ? answer.reason : 'failed'
      if (answer?.pairedOnHub === true) said = PAIRED_ON_HUB
      else said = Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason] : FALLBACK
      if (answer === null) said = FALLBACK
      // the file still holds the Mac a disconnect could not save: that, not a stored Mac to replace
      const unsaved = reason === 'hub_exists' && !connected() && view?.problem === 'forget_not_saved'
      if (unsaved && answer?.pairedOnHub !== true) said = STILL_UNSAVED
      else if (answer?.pairedOnHub !== true && REPLACEABLE.has(reason)) {
        offered = { reason, address: input.address, code: input.code, label: reason === 'hub_exists' ? view?.hub?.label ?? null : null }
      }
    }
    paint()
    keepFocus(offered ? replace : connected() ? show : entry())
  }

  open.addEventListener('click', () => {
    formOpen = true
    paint()
    address.focus({ preventScroll: true })
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy !== null) return
    const typed = address.value.trim()
    const cleaned = normaliseCode(code.value)
    offered = null
    confirming = null
    if (typed === '') said = 'Enter the other Mac’s address.'
    else if (cleaned === null) said = BAD_CODE
    else {
      void sendConnect({ address: typed, code: cleaned, replace: false })
      return
    }
    paint()
  })

  // the offer and its question are about what was typed then: any change drops them
  for (const input of [address, code]) {
    input.addEventListener('input', () => {
      if (offered === null && confirming !== 'replace') return
      offered = null
      if (confirming === 'replace') confirming = null
      said = ''
      paint()
    })
  }

  replace.addEventListener('click', () => {
    if (offered === null) return
    confirming = 'replace'
    paint()
    confirmNo.focus({ preventScroll: true })
  })
  disconnect.addEventListener('click', () => {
    if (!connected()) return
    said = ''
    confirming = 'disconnect'
    paint()
    confirmNo.focus({ preventScroll: true })
  })
  confirmNo.addEventListener('click', () => {
    const was = confirming
    confirming = null
    if (was === 'replace') {
      offered = null
      said = ''
      // what is connected now, read again
      void refresh().then(() => keepFocus(connected() ? show : entry()))
    }
    paint()
    keepFocus(connected() ? (was === 'disconnect' ? disconnect : show) : entry())
  })
  confirmYes.addEventListener('click', () => {
    if (confirming === 'replace' && offered) {
      void sendConnect({ address: offered.address, code: offered.code, replace: true })
    } else if (confirming === 'disconnect' && connected()) {
      const id = view.hub.id
      void run('forget', () => api.forget(id)).then((answer) => {
        const done = answer !== null && typeof answer === 'object' && (answer.ok === true || answer.available === false)
        // stopped but not saved: the state's own sentence says so (PROBLEMS.forget_not_saved)
        const unsaved = !connected() && view?.problem === 'forget_not_saved'
        said = done || unsaved ? '' : 'Agent Inbox couldn’t disconnect. Try again.'
        paint()
        keepFocus(connected() ? disconnect : entry())
      })
    }
  })
  // #617 PR 4b: Save proposes the typed command and Remove sends ''; main answers after its dialog
  async function sendDeskCommand(command, fallback) {
    if (!connected() || busy !== null || deskBusy || typeof api.setDeskCommand !== 'function') return
    const id = view.hub.id
    deskBusy = true
    deskSaid = ''
    paint()
    let answer
    try {
      answer = await api.setDeskCommand({ id, command })
    } catch {
      answer = null
    }
    deskBusy = false
    const reason = answer !== null && typeof answer === 'object' && answer.ok === false ? answer.reason : null
    // cancelled in the dialog: nothing to say, and the field keeps what was typed
    if (answer !== null && typeof answer === 'object' && (answer.ok === true || answer.available === false)) deskSaid = ''
    else if (reason === 'cancelled') deskSaid = ''
    else deskSaid = reason === 'bad_command' ? BAD_DESK_COMMAND : reason === 'busy' ? BUSY_DESK_COMMAND : FALLBACK
    await refresh()
    keepFocus(fallback())
  }
  deskForm.addEventListener('submit', (event) => {
    event.preventDefault()
    void sendDeskCommand(deskInput.value, () => deskInput)
  })
  deskRemove.addEventListener('click', () => {
    void sendDeskCommand('', () => deskInput)
  })

  // #637: one request, naming only which connected Mac; that Mac decides what it installs
  updateStart.addEventListener('click', async () => {
    if (!connected() || busy !== null || updateBusy || typeof api.updateHub !== 'function') return
    const hub = view.hub
    updateBusy = true
    updateSaid = ''
    paint()
    let answer
    try {
      answer = await api.updateHub(hub.id)
    } catch {
      answer = null
    }
    updateBusy = false
    const reason = answer !== null && typeof answer === 'object' && answer.ok === false && typeof answer.reason === 'string' ? answer.reason : null
    if (answer !== null && typeof answer === 'object' && (answer.ok === true || answer.available === false)) updateSaid = ''
    else updateSaid = reason !== null && Object.hasOwn(START_REFUSALS, reason) ? START_REFUSALS[reason](hub.label) : `Agent Inbox couldn’t ask ${hub.label} to update. Try again.`
    await refreshUpdate()
    keepFocus(updateStart.hidden ? show : updateStart)
  })

  show.addEventListener('click', async () => {
    if (!connected() || busy !== null) return
    const hub = view.hub
    let answer
    try {
      answer = await api.show(hub.id)
    } catch {
      answer = null
    }
    const reason = answer !== null && typeof answer === 'object' && answer.ok === false ? answer.reason : null
    said = answer !== null && typeof answer === 'object' && (answer.ok === true || answer.available === false) ? ''
      : Object.hasOwn(SHOW_REFUSALS, reason) ? SHOW_REFUSALS[reason](hub.label) : 'Agent Inbox couldn’t show it. Try again.'
    paint()
  })

  showAll.addEventListener('click', async () => {
    if (!connected() || busy !== null) return
    const hub = view.hub
    let answer
    try {
      answer = await api.show('all')
    } catch {
      answer = null
    }
    const reason = answer !== null && typeof answer === 'object' && answer.ok === false ? answer.reason : null
    said = answer !== null && typeof answer === 'object' && (answer.ok === true || answer.available === false) ? ''
      : Object.hasOwn(SHOW_REFUSALS, reason) ? SHOW_REFUSALS[reason](hub.label) : 'Agent Inbox couldn’t show them. Try again.'
    paint()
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
    // the hub's page, a refusing or missing desk: nothing is drawn and main is asked nothing
    if (!local) {
      section.remove()
      return
    }
    section.hidden = false
    if (typeof api.onChange === 'function') {
      const stop = api.onChange(() => { void refresh() })
      stopShown = typeof stop === 'function' ? stop : null
    }
    // Settings opened again: what was said before is about a moment that has passed
    refreshShown = () => {
      if (!section.isConnected) return Promise.resolve(null)
      if (busy === null) {
        said = ''
        note = false
        offered = null
        confirming = null
      }
      if (!deskBusy) deskSaid = ''
      if (!updateBusy) updateSaid = ''
      if (!joinBusy) joinSaid = null
      return refresh()
    }
    await refresh()
  })()
  return section
}
