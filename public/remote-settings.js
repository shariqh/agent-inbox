// Settings → Macs, its first half (#617, PR 2d): whether the owner's other Macs may use this Mac's Inbox
// through Tailscale, the Macs paired with it, and a code to pair another.
//
// Electron main owns the hub's controller. This section only asks it, through the
// window.agentInboxRemoteEntry bridge, and names a paired Mac's id, a digest it was shown or a
// boolean. Every string reaches the DOM as textContent: a Mac's label is text that Mac chose. A
// paired Mac can read everything here and message sessions that may act without asking, so the
// section says so beside the switch, and shows one thing to do at a time: the owner is usually not
// at this Mac, so whatever needs him is the first thing he sees here. Without the bridge (a
// browser, or this page shown on another Mac) nothing is drawn. The words, including those of
// main's notifications, are in /remote-words.js.
//
// What is drawn comes from main's get() alone (review round 1, item 4). The status line is always
// the present; a refused switch-on comes back in get() and is a message under it, in the past tense
// (review round 2, item 1), gone when main drops it and after 2 minutes at the latest. While an operation runs every control is disabled and
// the status line says what is happening; the switch shows what the file says, never what was
// clicked (item 5). A message lasts until what it speaks of changes, and 2 minutes at most (item 10).
import { agentsWords, codeWords, familyWords, nameWords, reasonFamily, testWords } from '/remote-words.js'
import { switchRow } from '/settings-rows.js'
import { guideLink } from '/guide-sheet.js'

const RISK = 'A paired Mac can read everything here and send messages to your sessions, which may act without asking.'
// #701: someone else's Mac (a guest) sees only the projects the owner picks, and can read and answer there
const GUEST_RISK = 'Someone else’s Mac sees only the projects you pick. Their answers reach your agents in those projects, and those agents can still do anything on this Mac.'
const ACCOUNT = /^[^\s@]+@[^\s@]+$/
const sees = (projects) => (projects.length === 0 ? 'nothing right now' : projects.join(', '))
const UNAVAILABLE = {
  unowned: 'Another Agent Inbox viewer is running on this Mac, so this window can’t change sharing. Quit it, then reopen Agent Inbox.',
  unsupported: 'Sharing this Inbox with your other Macs works on macOS.',
  failed: 'Agent Inbox couldn’t read the sharing settings. Open Settings again to try again.',
}
const CANCELLED = 'That code was cancelled. Make a new one.'
const EXPIRED = 'That code ran out. Make a new one.'
const CHANGED_AGAIN = 'It changed again; check the list.'
const NOT_SAVED = 'Agent Inbox couldn’t save its record of these settings; the next start will ask you to review them.'
const IF_NOT_YOU = 'If you didn’t make this change, switch sharing off and remove the paired Macs.'
const BUSY = {
  turnOn: 'Switching on…', turnOff: 'Switching off…', remove: 'Removing…', addDevice: 'Making a code…', test: 'Testing…', other: 'Saving…',
}
const MESSAGE_MS = 2 * 60_000
// shared project (task 4.2): the longest name main keeps (electron/remote-entry.cjs displayName)
const NAME_MAX = 40

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const unreadable = (n) => `${plural(n, 'paired Mac', 'paired Macs')} that can’t be read (${n === 1 ? 'it' : 'they'} can no longer connect)`
const clockTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const pairedDay = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' })
const timeLeft = (ms) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `Time left: ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
/** What a message is about: when any of this changes, the message goes. */
const keyOf = (v) => (v.available
  ? `${v.enabled}|${v.listening}|${v.digest}|${v.problem}|${v.flag}|${v.devices.map((device) => device.id).join(',')}`
  : 'unavailable')

// Asks main again, as Settings does each time it opens.
let refreshShown = null
export function refreshRemoteSettings() {
  return refreshShown ? refreshShown() : Promise.resolve(null)
}

export function renderRemoteSettings(host, {
  bridge = () => globalThis.agentInboxRemoteEntry,
  documentRef = globalThis.document,
  // #701: this Inbox's project names, for a guest's checklist; `@` ones are never offered
  projects = () => [],
  // shared project (PR 4): after main has saved a name, so the page reads the names again
  onNameSaved = () => {},
} = {}) {
  refreshShown = null
  const api = bridge()
  if (!api || typeof api.get !== 'function') return null
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const section = make('section', 'remote-settings')
  section.id = 'remote-settings'
  host.appendChild(section)

  let view = null
  // the operation running now (a BUSY key), or null
  let busy = null
  let confirmId = null
  // a refusal to remove paired Macs the owner cancelled: its time, from get()
  let dismissed = null
  // the code on screen, with the digest and paired Macs it was made under
  let code = null
  let codeTimer = null
  // messages: { text, key, at }; `key` is the state it speaks of, set from the next get()
  const notes = { general: null, add: null, flag: null }
  let testResult = null
  let focusKey = null
  // #701: Add someone else's Mac ({ step, account, picked }) or Change projects ({ id, label, picked }), or null
  let guest = null
  // shared project (task 4.2): what is typed in a name field and not yet saved, by field ('owner' or a guest's id),
  // so a repaint never replaces it; and the last refusal of a name or an agents switch ({ id, text, at })
  const drafts = new Map()
  let shareSaid = null
  // the guest whose emptied name waits on Clear or Keep: clearing it turns its agents off everywhere
  let clearing = null

  const note = (slot, text) => {
    notes[slot] = text ? { text, key: null, at: Date.now() } : null
    if (text) setTimeout(paint, MESSAGE_MS + 1)
  }
  const noteText = (slot) => {
    const n = notes[slot]
    return n && Date.now() - n.at <= MESSAGE_MS ? n.text : ''
  }
  const button = (label, key, onClick) => {
    const el = make('button', '', label)
    el.type = 'button'
    if (key) el.dataset.remoteFocus = key
    el.addEventListener('click', onClick)
    return el
  }
  const copyButton = (label, value, key) => {
    const el = button(label, key, async () => {
      try {
        await globalThis.navigator.clipboard.writeText(value)
        el.textContent = 'Copied ✓'
        setTimeout(() => { el.textContent = label }, 1500)
      } catch {
        // nothing copied; the text is on screen
      }
    })
    el.classList.add('copy-btn')
    return el
  }
  const checkbox = (id, label, checked, onChange, hint = '') => {
    const input = make('input')
    input.id = id
    const row = switchRow(documentRef, { label, hint, input })
    row.classList.add('remote-check')
    input.checked = checked
    input.dataset.remoteFocus = id
    input.addEventListener('change', () => onChange(input.checked))
    return { row, input }
  }
  const words = (family, v, count = 0, label = null) => familyWords(family, { port: v.port, count, label })

  function clearCode() {
    code = null
    if (codeTimer !== null) clearInterval(codeTimer)
    codeTimer = null
  }

  /** The status line's kind (on, paused, needs, off), its words, and the family of what to do. */
  function statusOf(v) {
    const needs = (family, count = 0) => ({ kind: 'needs', family, count, text: `Needs you: ${words(family, v, count).why}` })
    if (v.enabled && v.listenError) return needs(reasonFamily('listen', v.listenError))
    // three status reads in a row failed: not "starting", the app can't reach its own Inbox
    if (v.enabled && !v.listening && v.inboxUnreachable) return needs('self_unreachable')
    // the file is on, but the viewer has not opened the listener yet
    if (v.enabled && !v.listening) return { kind: 'on', starting: true, text: 'On, starting…' }
    if (v.enabled) return { kind: 'on', text: `On, at https://${v.host}` }
    if (v.problem) return needs(reasonFamily('problem', v.problem))
    const stop = v.stopped && !v.stopped.willResume && v.stopped.reason !== 'not_wanted' ? reasonFamily('stop', v.stopped.reason) : null
    if (v.resume) {
      const waiting = v.resume.waiting
      // a stop that will not resume while he still wants sharing: its real reason
      if (waiting === 'needs_owner') return needs(v.needsOwner ? 'identity' : stop ?? 'switch_again')
      if (waiting === 'flagged') return needs('changed')
      const family = reasonFamily('waiting', waiting)
      const next = v.resume.nextAt === null ? '' : `, next try at ${clockTime(v.resume.nextAt)}`
      return { kind: 'paused', family, text: `Paused: ${words(family, v).why}${next}` }
    }
    // a stop made to keep sharing off is not news: the flag shows the change
    if (stop) return needs(stop)
    if (v.needsOwner) return needs('identity')
    return { kind: 'off', text: 'Off' }
  }

  async function read() {
    try {
      const next = await api.get()
      return next && typeof next === 'object' ? next : { available: false, reason: 'failed' }
    } catch {
      return { available: false, reason: 'failed' }
    }
  }

  /** What a Test result is about: on, starting, paused or off, and at which address. */
  function stateKey(v) {
    if (!v.available) return 'unavailable'
    const status = statusOf(v)
    return `${status.kind}:${status.starting === true}:${v.host}`
  }

  function show(next) {
    if (next.available) {
      if (code) {
        const added = [...next.devices, ...next.guests].filter((device) => !code.ids.has(device.id))
        if (added.length > 0) {
          clearCode()
          // #701: a guest code's Mac says what it sees, and the steps are done
          const said = (device) => (device.projects ? `${device.label} can now see ${sees(device.projects)}.` : `${device.label} can now use this Inbox.`)
          if (added.every((device) => device.projects)) guest = null
          note('add', added.every((device) => device.projects) ? added.map(said).join(' ') : `${added.map((device) => device.label).join(', ')} can now use this Inbox.`)
        } else if (!next.enabled || next.digest !== code.digest) {
          clearCode()
          if (guest?.step === 3) guest = null
          note('add', CANCELLED)
        }
      }
      if (confirmId && ![...next.devices, ...next.guests].some((device) => device.id === confirmId)) confirmId = null
      if (clearing && !next.guests.some((each) => each.id === clearing)) clearing = null
      if (guest?.id && !next.guests.some((each) => each.id === guest.id)) guest = null
    }
    // each message lasts while what it speaks of stays as it was
    const key = keyOf(next)
    for (const slot of Object.keys(notes)) {
      const n = notes[slot]
      if (n === null) continue
      if (n.key === null) n.key = key
      else if (n.key !== key) notes[slot] = null
    }
    if (testResult && stateKey(next) !== testResult.key) testResult = null
    // a refused switch-on goes after 2 minutes even when nothing else is drawn again
    if (next.available && next.refusal && next.refusal.at !== view?.refusal?.at) {
      setTimeout(paint, Math.max(0, next.refusal.at + MESSAGE_MS - Date.now()) + 1)
    }
    view = next
    paint()
  }

  async function refresh() {
    show(await read())
    return view
  }

  async function act(kind, call, after = () => {}) {
    if (busy !== null) return
    const active = documentRef.activeElement
    if (focusKey === null && active && section.contains(active)) focusKey = active.dataset?.remoteFocus ?? null
    busy = kind
    section.setAttribute('aria-busy', 'true')
    note('general', '')
    shareSaid = null
    clearing = null
    paint()
    let result
    try {
      result = await call()
    } catch {
      result = null
    }
    if (!result || typeof result !== 'object') result = { ok: false, reason: 'failed' }
    if (result.voidedCode === true && code) {
      clearCode()
      note('add', CANCELLED)
    }
    after(result)
    busy = null
    section.removeAttribute('aria-busy')
    await refresh()
  }

  const failedWords = (reason) => familyWords(reasonFamily('turnOn', reason, 'file')).refused
  const switchedOn = (r) => {
    if (r.ok === true && r.devicesRemoved > 0) {
      note('general', `Switching on removed ${plural(r.devicesRemoved, 'paired Mac', 'paired Macs')}. Pair them again with Add a Mac.`)
    }
  }
  const turnOn = () => {
    testResult = null
    return act('turnOn', () => api.turnOn(), switchedOn)
  }
  const turnOff = () => {
    testResult = null
    return act('turnOff', () => api.turnOff(), (r) => { if (r.ok === false) note('general', failedWords(r.reason)) })
  }

  function addDevice() {
    clearCode()
    note('add', '')
    return act('addDevice', () => api.addDevice(), (result) => {
      if (result.ok === true && typeof result.code === 'string' && view.available && view.enabled) {
        // the digest and the Macs it was made under, from the view on screen when it was asked for
        code = { code: result.code, expiresAt: Date.parse(result.expiresAt), digest: view.digest, ids: new Set([...view.devices, ...view.guests].map((device) => device.id)) }
        codeTimer = setInterval(tickCode, 1000)
      } else if (result.ok === false) {
        note('add', codeWords(result.reason))
      }
    })
  }

  function tickCode() {
    if (!code) return
    const left = code.expiresAt - Date.now()
    if (!(left > 0)) {
      clearCode()
      note('add', EXPIRED)
      notes.add.key = keyOf(view)
      paint()
      return
    }
    const line = section.querySelector('.remote-code-time')
    if (line) line.textContent = timeLeft(left)
  }

  // ── the parts, top to bottom; only those that apply ─────────────────────

  function nowLines(v, box) {
    const labels = v.devices.map((device) => device.label)
    box.append(
      make('p', '', v.enabled ? `Sharing is on, at https://${v.host}.` : 'Sharing is off.'),
      make('p', '', labels.length > 0 ? `Paired Macs: ${labels.join(', ')}.` : 'No paired Macs.'),
    )
    if (v.unreadableDevices > 0) box.append(make('p', '', `${unreadable(v.unreadableDevices)}.`))
    for (const guest of v.guests) box.append(make('p', '', `Someone else’s Mac: ${guest.label}, for ${guest.account}. It sees ${sees(guest.projects)}.`))
  }

  /** What changed, as facts with no values: labels, counts and guests' grants only (review round 1, item 7). */
  function factLines(changes) {
    const facts = []
    if (changes.switched === 'on') facts.push('Sharing was switched on.')
    if (changes.switched === 'off') facts.push('Sharing was switched off.')
    if (changes.address) facts.push('The address changed.')
    if (changes.account) facts.push('The allowed Tailscale account changed.')
    if (changes.port) facts.push('The port changed.')
    for (const label of changes.added) facts.push(`Mac added: ${label}.`)
    for (const label of changes.removed) facts.push(`Mac removed: ${label}.`)
    for (const label of changes.keyChanged) facts.push(`The key of ${label} changed.`)
    const was = (n) => (n === 1 ? 'was' : 'were')
    if (changes.unreadableAdded > 0) facts.push(`${plural(changes.unreadableAdded, 'paired Mac', 'paired Macs')} that can’t be read ${was(changes.unreadableAdded)} added.`)
    if (changes.unreadableRemoved > 0) facts.push(`${plural(changes.unreadableRemoved, 'paired Mac', 'paired Macs')} that can’t be read ${was(changes.unreadableRemoved)} removed.`)
    // #701: someone else's Mac, with the account and what it can now see
    for (const g of changes.guestsAdded) facts.push(`Someone else’s Mac added: ${g.label}, for ${g.account}. It sees ${sees(g.projects)}.`)
    for (const g of changes.guestsRemoved) facts.push(`Someone else’s Mac removed: ${g.label}, for ${g.account}.`)
    for (const g of changes.guestsChanged) facts.push(`Someone else’s Mac changed: ${g.label}, for ${g.account}. It sees ${sees(g.projects)}.`)
    return facts
  }

  function flagPart(v) {
    const box = make('div', 'remote-flag')
    box.setAttribute('role', 'alert')
    box.append(make('p', 'remote-flag-title', 'The sharing settings were changed outside Agent Inbox.'))
    const changes = v.changes
    // a file it can't read: no view of it, so nothing to accept
    const cannotRead = changes?.unreadable === true || (v.problem !== null && v.problem !== 'other_viewer')
    if (cannotRead) {
      box.append(make('p', '', 'Agent Inbox can’t read the sharing settings file, so it can’t show what is in it.'), make('p', '', IF_NOT_YOU))
      if (noteText('flag')) box.append(make('p', 'remote-flag-message', noteText('flag')))
      return box
    }
    if (!changes || changes.unknown) {
      box.append(make('p', '', 'Agent Inbox can’t tell what changed, because it happened while the app was closed. This is how the settings are now:'))
    } else {
      if (changes.missing) box.append(make('p', '', 'The sharing settings file was removed.'))
      const facts = factLines(changes)
      if (facts.length > 0) {
        const list = make('ul', 'remote-flag-facts')
        for (const fact of facts) list.append(make('li', '', fact))
        box.append(list)
      }
      box.append(make('p', '', 'This is how the settings are now:'))
    }
    nowLines(v, box)
    box.append(make('p', '', IF_NOT_YOU))
    // exactly what is shown: the digest get() gave with this view
    const shown = v.digest
    const ok = button('Looks right', 'flag-ok', () => act('other', () => api.acknowledge(shown), (r) => {
      if (r.ok === true) note('flag', '')
      else note('flag', r.reason === 'changed' ? CHANGED_AGAIN : familyWords('failed').refused)
    }))
    ok.disabled = typeof shown !== 'string'
    box.append(ok)
    if (noteText('flag')) box.append(make('p', 'remote-flag-message', noteText('flag')))
    return box
  }

  function switchPart(v, status) {
    // what the file says, never what was clicked; the risk is said beside it, on or off
    const { row, input } = checkbox('remote-switch', 'Let my other Macs use this Inbox', v.enabled || status.kind === 'paused', (on) => {
      void (on ? turnOn() : turnOff())
    }, RISK)
    row.classList.add('remote-switch-row')
    row.querySelector('.settings-row-hint')?.classList.add('remote-risk')
    input.setAttribute('role', 'switch')
    return row
  }

  /**
   * The status line, shown only while it says more than the switch does: an operation running,
   * starting, paused or needing you. Plain on and off stay in it, out of sight.
   */
  function statusPart(status) {
    const line = make('p', 'remote-status', busy ? BUSY[busy] : status.text)
    line.id = 'remote-status'
    line.setAttribute('role', 'status')
    line.hidden = !busy && status.kind !== 'needs' && status.kind !== 'paused' && !status.starting
    return line
  }

  function instructionPart(v, status) {
    if ((status.kind !== 'needs' && status.kind !== 'paused') || status.family === 'not_wanted') return null
    const said = words(status.family, v, status.count)
    const box = make('div', 'remote-instruction')
    const line = make('p', '', status.kind === 'paused' ? said.paused ?? said.refused : said.refused)
    if (said.guide) line.append(' ', guideLink(documentRef, said.guide))
    box.append(line)
    if (said.command) {
      const command = said.command === true ? v.command : said.command
      box.append(make('pre', '', command), copyButton('Copy', command, 'copy-command'))
    }
    if (said.repair) box.append(repairButton())
    return box
  }

  function repairButton() {
    return button('Make it private', 'repair', () => act('other', () => api.repairPermissions(), (r) => {
      if (r.ok !== true) {
        note('general', failedWords(r.reason))
        return
      }
      const removed = r.devicesRemoved > 0 ? `, and ${plural(r.devicesRemoved, 'paired Mac was', 'paired Macs were')} removed` : ''
      note('general', `The sharing settings file is private again. Sharing is off${removed}.`)
    }))
  }

  /**
   * A refused switch-on, as a message: what happened, in the past tense, and what to do. Not drawn
   * when the status line already says the same, once the owner cancelled it, or after 2 minutes.
   */
  function refusalPart(v, status) {
    const refused = v.refusal
    if (!refused || refused.at === dismissed || Date.now() - refused.at > MESSAGE_MS) return null
    const family = reasonFamily('turnOn', refused.reason, refused.step)
    if (status.family === family) return null
    const box = make('div', 'remote-refusal')
    box.setAttribute('role', 'status')
    if (family === 'would_remove') {
      const count = refused.devices ?? 0
      const label = count === 1 && v.devices.length === 1 ? v.devices[0].label : null
      box.append(
        make('p', '', words(family, v, count, label).refused),
        button(count === 1 ? 'Switch on and remove it' : 'Switch on and remove them', 'remove-all', () => act('turnOn', () => api.turnOnRemovingDevices(), switchedOn)),
        button('Cancel', 'cancel-remove', () => {
          dismissed = refused.at
          focusKey = 'remote-switch'
          paint()
        }),
      )
      return box
    }
    const said = words(family, v)
    const line = make('p', '', `Switching on didn’t work: ${said.was}. ${said.refused}`)
    if (said.guide) line.append(' ', guideLink(documentRef, said.guide))
    box.append(line)
    if (said.command) {
      const command = said.command === true ? v.command : said.command
      box.append(make('pre', '', command), copyButton('Copy', command, 'copy-refused-command'))
    }
    if (said.repair) box.append(repairButton())
    return box
  }

  // ── shared project (task 4.2): names, and a guest's agents ───────────────

  const shareText = (id) => (shareSaid && shareSaid.id === id && Date.now() - shareSaid.at <= MESSAGE_MS ? shareSaid.text : '')
  const shareMessage = (id) => {
    const said = shareText(id)
    if (!said) return null
    const line = make('p', 'remote-share-message', said)
    line.setAttribute('role', 'status')
    return line
  }
  const refused = (id, text) => {
    shareSaid = { id, text, at: Date.now() }
    setTimeout(paint, MESSAGE_MS + 1)
  }

  /** Saves a name field's text (`key` is 'owner' or a guest's id); once main has it, the page reads the names again. */
  function saveName(key, call) {
    let saved = false
    void act('other', call, (r) => {
      saved = r.ok === true
      if (saved) drafts.delete(key)
      else refused(key, nameWords(r.reason))
    }).then(() => {
      if (saved) onNameSaved()
    })
  }

  /**
   * A name field: `saved` is what main holds; it saves on Enter or its Save button, only when the text changed, and
   * never when the field is left (a stray blur must not send a half-typed or emptied name). What is typed stays
   * across a repaint until main has it. `askToClear`, when it answers true, holds an emptied name for Clear or Keep.
   */
  function nameRow(id, label, key, saved, save, askToClear = () => false) {
    const row = make('form', 'settings-row remote-name-row')
    row.noValidate = true
    const name = make('label', 'settings-row-label', label)
    const input = make('input')
    input.id = id
    input.type = 'text'
    input.maxLength = NAME_MAX
    input.autocomplete = 'off'
    input.spellcheck = false
    input.dataset.remoteFocus = id
    name.htmlFor = id
    input.value = drafts.has(key) ? drafts.get(key) : saved ?? ''
    input.addEventListener('input', () => { drafts.set(key, input.value) })
    const typed = () => {
      const text = drafts.has(key) ? drafts.get(key) : null
      if (text === null || text.trim() === (saved ?? '')) {
        drafts.delete(key)
        return null
      }
      return text
    }
    const send = () => {
      const text = busy === null ? typed() : null
      if (text === null) return
      if (text.trim() === '' && askToClear()) {
        clearing = key
        focusKey = `name-clear-keep-${key}`
        paint()
        return
      }
      saveName(key, () => save(text))
    }
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      send()
    })
    const saveButton = make('button', 'remote-name-save', 'Save')
    saveButton.type = 'submit'
    saveButton.id = `${id}-save`
    saveButton.dataset.remoteFocus = saveButton.id
    row.addEventListener('submit', (event) => {
      event.preventDefault()
      send()
    })
    // the field and its Save button sit together on the right of the label
    const field = make('span', 'remote-name-field')
    field.append(input, saveButton)
    row.append(name, field)
    return row
  }

  /** A guest's name, then one switch per project it sees: "Let <name>’s agents work in <project>", off until named. */
  function sharePart(device) {
    const box = make('div', 'remote-guest-share')
    const agents = Array.isArray(device.agents) ? device.agents : []
    const save = (typed) => api.setGuestName(device.id, typed)
    box.append(nameRow(`remote-guest-name-${device.id}`, 'Name', device.id, device.name, save, () => agents.length > 0))
    if (clearing === device.id) {
      const confirm = make('div', 'remote-confirm')
      confirm.append(
        make('p', '', `Clear ${device.name ?? device.label}’s name? Their agents stop working in your projects.`),
        button('Clear', `name-clear-${device.id}`, () => {
          const typed = drafts.get(device.id) ?? ''
          clearing = null
          focusKey = `remote-guest-name-${device.id}`
          saveName(device.id, () => save(typed))
        }),
        button('Keep', `name-clear-keep-${device.id}`, () => {
          clearing = null
          drafts.delete(device.id)
          focusKey = `remote-guest-name-${device.id}`
          paint()
        }),
      )
      box.append(confirm)
    }
    const who = device.name ?? device.label
    const projects = [...device.projects].sort()
    for (const project of projects) {
      const on = agents.includes(project)
      // turning off is never refused, so a switch that is on stays enabled
      const named = typeof device.name === 'string' && device.name !== ''
      const { row, input } = checkbox(`remote-agents-${device.id}-${projects.indexOf(project)}`, `Let ${who}’s agents work in ${project}`, on, (next) => {
        void act('other', () => api.setGuestAgents(device.id, project, next), (r) => {
          if (r.ok !== true) refused(device.id, agentsWords(r.reason, { guest: who, project, count: r.count }))
        })
      }, named || on ? '' : `Give ${who} a name first.`)
      row.classList.add('remote-agents')
      // PR 4: the spec's "Keeping it safe" line, right under the switch's label, on or off
      const risk = make('small', 'settings-row-hint remote-risk', `Your agents read ${who}’s steps and questions here. Only permission checks stop a command your agents run.`)
      risk.id = `${input.id}-risk`
      row.querySelector('.settings-row-label')?.after(risk)
      input.setAttribute('aria-describedby', [risk.id, input.getAttribute('aria-describedby')].filter(Boolean).join(' '))
      input.setAttribute('role', 'switch')
      input.disabled = !named && !on
      box.append(row)
    }
    const said = shareMessage(device.id)
    if (said) box.append(said)
    return box
  }

  /** Paired Macs, with Add a Mac and Test beside the heading while sharing is on, the list, and a code being shown. */
  function devicesPart(v) {
    if (!v.enabled && v.devices.length === 0 && v.unreadableDevices === 0) return null
    const box = make('div', 'remote-devices')
    const head = make('div', 'settings-row remote-devices-head')
    const tools = make('div', 'remote-tools')
    head.append(make('h4', 'settings-row-label', 'Paired Macs'), tools)
    box.append(head)
    if (v.enabled) {
      const add = button('Add a Mac', 'add', () => { void addDevice() })
      add.id = 'remote-add'
      // a code needs a listener: the viewer refuses one until it listens
      add.disabled = !v.listening
      const run = button('Test', 'test', () => {
        // a new test: the last result is gone while it runs
        testResult = null
        void act('test', () => api.test(), (r) => {
          testResult = { text: testWords(r, v.host, v.port), key: stateKey(view) }
        })
      })
      run.id = 'remote-test'
      // a port another program holds: Test says so
      run.disabled = !v.listening && !v.listenError
      const other = button('Add someone else’s Mac', 'add-guest', () => {
        clearCode()
        note('add', '')
        guest = { step: 1, account: '', picked: new Set(), message: '' }
        focusKey = 'guest-account'
        paint()
      })
      other.disabled = !v.listening
      tools.append(add, other, run)
    }
    const list = make('ul', 'remote-device-list')
    for (const device of [...v.devices, ...v.guests]) {
      const item = make('li', 'remote-device')
      item.dataset.device = device.id
      // #701: what it sees; a guest's account beside when it paired
      item.append(make('span', 'remote-device-label', device.label), make('span', 'remote-device-scope', device.projects ? `Sees ${sees(device.projects)}` : 'Sees everything'))
      const when = [device.account, device.pairedAt ? `paired ${pairedDay(device.pairedAt)}` : null].filter(Boolean).join(' · ')
      if (when) item.append(make('span', 'remote-device-when', when))
      if (confirmId === device.id) {
        const confirm = make('div', 'remote-confirm')
        confirm.append(
          make('p', '', `Remove ${device.label}?`),
          button('Remove', 'confirm-remove', () => {
            confirmId = null
            focusKey = 'add'
            void act('remove', () => api.removeDevice(device.id), (r) => { if (r.ok === false) note('general', failedWords(r.reason)) })
          }),
          button('Keep', 'confirm-keep', () => {
            confirmId = null
            focusKey = `remove-${device.id}`
            paint()
          }),
        )
        item.append(confirm)
      } else {
        const remove = button('Remove', `remove-${device.id}`, () => {
          confirmId = device.id
          focusKey = 'confirm-keep'
          paint()
        })
        remove.setAttribute('aria-label', `Remove ${device.label}`)
        if (device.projects) {
          item.append(button('Change projects', `change-${device.id}`, () => {
            guest = { id: device.id, label: device.label, picked: new Set(device.projects), message: '' }
            paint()
          }))
        }
        item.append(remove)
      }
      if (device.projects) item.append(sharePart(device))
      list.append(item)
    }
    if (v.devices.length + v.guests.length > 0) box.append(list)
    // shared project: the owner's own name, which his guests see, while one is paired
    if (v.guests.length > 0) {
      box.append(nameRow('remote-owner-name', 'Your name', 'owner', v.ownerName ?? null, (typed) => api.setOwnerName(typed)))
      const said = shareMessage('owner')
      if (said) box.append(said)
    }
    if (code && v.enabled) {
      box.append(
        make('p', 'remote-code', code.code),
        make('p', 'setup-hint remote-code-help', 'On the other Mac: Settings → Macs → Connect to another Mac, then enter this address and code. It works once, for 10 minutes.'),
        make('p', 'remote-code-address', `Address: https://${v.host}`),
        make('p', 'remote-code-time', timeLeft(code.expiresAt - Date.now())),
      )
    }
    if (testResult && v.enabled) box.append(make('p', 'remote-test-result', testResult.text))
    if (v.unreadableDevices > 0) {
      const line = make('p', 'remote-unreadable')
      line.append(make('span', '', unreadable(v.unreadableDevices)), button('Clear', 'clear', () => act('other', () => api.clearUnreadable(), (r) => {
        if (r.ok === false) note('general', failedWords(r.reason))
      })))
      box.append(line)
    }
    return box
  }

  /** #701: the guest steps, in place of the list: Add someone else's Mac (three steps) or Change projects. */
  function guestPart(v) {
    const g = guest
    const leave = () => {
      if (g.step === 3) clearCode()
      guest = null
      focusKey = g.id ? `change-${g.id}` : 'add-guest'
      paint()
    }
    const box = make('div', 'remote-guest')
    const head = make('div', 'remote-guest-head')
    head.append(make('h4', 'remote-guest-title', g.id ? `Change what ${g.label} sees` : 'Add someone else’s Mac'))
    if (!g.id) head.append(make('span', 'remote-guest-step', `Step ${g.step} of 3`))
    const back = button('← Paired Macs', 'guest-back', leave)
    back.classList.add('remote-guest-back')
    box.append(back, head)
    const said = () => (g.message ? make('p', 'remote-guest-message', g.message) : null)
    const actions = (...buttons) => {
      const row = make('div', 'remote-guest-actions')
      row.append(...buttons)
      buttons[0].classList.add('remote-primary')
      return row
    }
    const go = (step) => {
      g.step = step
      g.message = ''
      paint()
    }
    if (g.step === 1) {
      const input = make('input')
      input.id = 'remote-guest-account'
      input.type = 'email'
      input.value = g.account
      input.dataset.remoteFocus = 'guest-account'
      input.addEventListener('input', () => { g.account = input.value.trim() })
      const next = () => (ACCOUNT.test(g.account) ? go(2) : (g.message = 'Enter their Tailscale account, like name@example.com.', paint()))
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') next() })
      const label = make('label', 'remote-guest-label', 'Their Tailscale account')
      label.htmlFor = input.id
      box.append(label, input, make('p', 'remote-guest-note', `First, in Tailscale, share ${String(v.host).split('.')[0]} with this account.`), said() ?? '', actions(button('Next', 'guest-next', next), button('Cancel', 'guest-cancel', leave)))
      return box
    }
    if (g.step === 3 && code) {
      box.append(
        make('p', 'remote-guest-sees', `${g.account} will see ${sees([...g.picked].sort())}`),
        make('p', 'remote-code', code.code),
        make('p', 'remote-code-address', `Address: https://${v.host}`),
        make('p', 'remote-code-time', timeLeft(code.expiresAt - Date.now())),
        make('p', 'remote-code-help', `On their Mac: Settings → Macs → Connect to another Mac. The code works once, for 10 minutes, and only for ${g.account}.`),
        actions(button('Done', 'guest-done', leave), copyButton('Copy code', code.code, 'guest-copy')),
      )
      return box
    }
    if (!g.id) box.append(make('p', 'remote-guest-ask', `Which projects can ${g.account} see?`))
    const names = [...new Set([...projects().filter((name) => typeof name === 'string' && !name.startsWith('@')), ...g.picked])].sort()
    const list = make('div', 'remote-project-list')
    for (const name of names) {
      const { row } = checkbox(`remote-project-${names.indexOf(name)}`, name, g.picked.has(name), (on) => { if (on) g.picked.add(name); else g.picked.delete(name) })
      row.classList.add('remote-project')
      list.append(row)
    }
    box.append(list, make('p', 'remote-guest-note', GUEST_RISK), said() ?? '')
    if (g.id) {
      box.append(actions(button('Save', 'guest-save', () => act('other', () => api.setGuestProjects(g.id, [...g.picked].sort()), (r) => {
        if (r.ok === true) guest = null
        else g.message = failedWords(r.reason)
      })), button('Cancel', 'guest-cancel', leave)))
      return box
    }
    const next = () => {
      if (g.picked.size === 0) {
        g.message = 'Pick at least one project.'
        paint()
        return
      }
      void act('addDevice', () => api.addGuest(g.account, [...g.picked].sort()), (result) => {
        if (result.ok === true && typeof result.code === 'string' && view.available && view.enabled) {
          code = { code: result.code, expiresAt: Date.parse(result.expiresAt), digest: view.digest, ids: new Set([...view.devices, ...view.guests].map((device) => device.id)) }
          codeTimer = setInterval(tickCode, 1000)
          g.step = 3
          focusKey = 'guest-done'
        } else if (result.ok === false) g.message = codeWords(result.reason)
      })
    }
    box.append(actions(button('Next', 'guest-next', next), button('Back', 'guest-prev', () => go(1))))
    return box
  }

  function addMessagePart() {
    return noteText('add') ? make('p', 'remote-add-message', noteText('add')) : null
  }

  function removalPart(v) {
    if (v.enabled || !v.removalHint) return null
    const box = make('div', 'remote-removal')
    box.append(make('p', '', 'Tailscale is still forwarding to this Mac. To stop it:'), make('pre', '', v.removalHint), copyButton('Copy', v.removalHint, 'copy-removal'))
    return box
  }

  function loginPart(v) {
    if (!v.loginItem.available) return null
    const { row } = checkbox('remote-login', 'Open at login', v.loginItem.openAtLogin, (on) => {
      void act('other', () => api.setOpenAtLogin(on), (r) => { if (r.ok === false) note('general', familyWords('failed').refused) })
    }, 'So sharing comes back after this Mac restarts.')
    const box = make('div', 'remote-login')
    box.append(row)
    if (v.loginItem.needsApproval) box.append(make('p', 'remote-login-approval', 'Allow Agent Inbox in System Settings → General → Login Items.'))
    return box
  }

  function parts(v) {
    if (!v.available) return [make('p', 'setup-hint remote-unavailable', UNAVAILABLE[v.reason] ?? UNAVAILABLE.failed)]
    const status = statusOf(v)
    const general = noteText('general')
    // #701: while a guest's steps are open they are all this section shows, under any flag
    if (guest && v.enabled) return [v.flag ? flagPart(v) : null, guestPart(v)].filter(Boolean)
    return [
      v.flag ? flagPart(v) : null,
      switchPart(v, status),
      statusPart(status),
      instructionPart(v, status),
      refusalPart(v, status),
      devicesPart(v),
      addMessagePart(),
      removalPart(v),
      loginPart(v),
      v.stateSaved === false ? make('p', 'setup-hint remote-not-saved', NOT_SAVED) : null,
      general ? make('p', 'remote-message', general) : null,
    ].filter(Boolean)
  }

  function paint() {
    if (!view) return
    const active = documentRef.activeElement
    const kept = active && section.contains(active) ? active.dataset?.remoteFocus : undefined
    // a text field keeps its caret across the repaint
    const caret = active && kept && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null
    section.replaceChildren(...parts(view))
    section.querySelector('.remote-message')?.setAttribute('role', 'status')
    // while an operation runs, nothing can be pressed
    if (busy !== null) for (const control of section.querySelectorAll('button, input')) control.disabled = true
    const key = busy === null ? focusKey ?? kept : null
    if (busy === null) focusKey = null
    if (key) {
      const target = section.querySelector(`[data-remote-focus="${key}"]`)
      target?.focus({ preventScroll: true })
      if (caret && key === kept && target && typeof target.setSelectionRange === 'function' && target.type === 'text') {
        try {
          target.setSelectionRange(...caret)
        } catch {
          // a field that takes no selection keeps its own
        }
      }
    }
  }

  api.onChange?.(() => { void refresh() })
  // Settings opening: main reads Serve again for the removal hint, then the panel is asked for
  refreshShown = async () => {
    if (!section.isConnected) return null
    try {
      await api.recheck?.()
    } catch {
      // the hint stays as main last read it
    }
    return refresh()
  }
  void refresh()
  return section
}
