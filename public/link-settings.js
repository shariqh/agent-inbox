// Settings → Opening files (issue #300 part 2): which app opens web links and each
// type of file when they are opened from the Inbox, instead of the Mac's own
// defaults.
//
// Electron main owns the rules. This section only asks it, through the
// window.agentInboxLinkSettings bridge, and names a rule and a handler: an app
// comes only from main's own native picker ("Choose app…"), and what comes back
// names the app, never its path. Main's safety policy still runs before any
// rule, so apps, installers, aliases and anything executable are only ever
// revealed, and "System default" is offered only for the common document types
// main opens with the system's app (a rule's `systemDefault`). Per-type apps
// are macOS-only; elsewhere, and in a browser, the section says so. Every
// string reaches the DOM as textContent.
//
// #586: Settings → Opening files → Terminal for sessions, drawn by
// renderTerminalSettings through the same bridge: which terminal Open in Terminal
// and Take over / Resume in Terminal open. Desktop only; a browser draws
// nothing, as it cannot open a terminal.
import { TERMINAL_CHOICES } from '/launches.js'
import { segmentedRow } from '/settings-rows.js'

const FILE_HANDLERS = [['default', 'System default'], ['quicklook', 'Quick Look'], ['reveal', 'Show in Finder']]
const WEB_HANDLERS = [['default', 'Default browser']]
const ERRORS = {
  invalid: 'That setting couldn’t be changed.',
  covered: 'Markdown already covers .md and .markdown.',
  blocked: 'Agent Inbox never opens that type of file, so it can’t have a rule.',
  exists: 'That file type already has a rule.',
  full: 'You can add up to 20 file types.',
  'not-an-app': 'That isn’t an app. Choose one from Applications.',
  'runs-code': 'That app can run what it opens, so Agent Inbox won’t open links with it.',
  newer: 'A newer version of Agent Inbox saved these settings. Update it to change them.',
  failed: 'Agent Inbox couldn’t save that. Try again.',
}

function option(documentRef, value, text) {
  const el = documentRef.createElement('option')
  el.value = value
  el.textContent = text
  return el
}

// Main answers a page that is not the viewer this app started and owns with
// an empty view saying so ('unowned'), as it refuses that page's file links.
// With rules to show, the group says nothing more than its rows and its last line.
const HINTS = {
  browser: 'Choose the apps that open links in the Agent Inbox app on macOS.',
  unowned: 'Only Agent Inbox’s own window can change these, not a viewer it found already running.',
  elsewhere: 'Links open with your system’s apps. Choosing an app per file type needs macOS.',
}
// What a rule is called on its row: main's label, the Markdown rule by its name, an added type by its extension.
const ruleName = (rule) => (rule.id === 'markdown' ? 'Markdown' : typeof rule.id === 'string' && rule.id.startsWith('ext:') ? rule.id.slice(4) : rule.label)

// Asks main for the section again, as Settings does each time it opens: a
// reload's re-proof may have finished since the section was drawn.
let refreshShown = null
let refreshTerminalShown = null
export function refreshLinkSettings() {
  void refreshTerminalShown?.()
  return refreshShown ? refreshShown() : Promise.resolve(null)
}

export function renderLinkSettings(host, {
  bridge = () => globalThis.agentInboxLinkSettings,
  documentRef = globalThis.document,
} = {}) {
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const section = make('section', 'link-settings')
  section.id = 'link-settings'
  const hint = make('p', 'setup-hint')
  hint.id = 'link-settings-hint'
  hint.hidden = true
  const rules = make('div', 'link-rules')
  const message = make('p', 'link-settings-message')
  message.setAttribute('role', 'status')
  message.setAttribute('aria-live', 'polite')
  section.append(hint, rules, message)
  host.appendChild(section)

  const api = bridge()
  if (!api || typeof api.get !== 'function') {
    refreshShown = null
    hint.textContent = HINTS.browser
    hint.hidden = false
    return section
  }

  // Other file types: a heading row with Add a type, which shows the field to name one
  const typesHead = make('div', 'settings-row link-types-head')
  const openAdd = make('button', 'link-add-open', 'Add a type')
  openAdd.type = 'button'
  openAdd.id = 'link-add-open'
  typesHead.append(make('span', 'settings-row-label', 'Other file types'), openAdd)
  const added = make('div', 'link-added')
  const form = make('form', 'link-add-type')
  form.hidden = true
  const input = make('input')
  input.id = 'link-add-type-input'
  input.type = 'text'
  input.placeholder = '.log'
  input.maxLength = 17
  input.autocomplete = 'off'
  input.spellcheck = false
  input.setAttribute('aria-label', 'File type')
  const add = make('button', '', 'Add')
  add.type = 'submit'
  form.append(input, add)
  openAdd.addEventListener('click', () => {
    form.hidden = false
    input.focus({ preventScroll: true })
  })

  let busy = false
  const paint = (view, focusRule) => {
    const available = Boolean(view && view.available)
    const unowned = Boolean(view && view.error === 'unowned')
    message.textContent = view && view.error && !unowned ? ERRORS[view.error] ?? ERRORS.failed : ''
    if (!available) {
      hint.textContent = unowned ? HINTS.unowned : HINTS.elsewhere
      hint.hidden = false
      rules.replaceChildren()
      return
    }
    hint.hidden = true
    const rows = view.rules.map((rule, index) => ruleRow(rule, index))
    const own = rows.filter((_, index) => !view.rules[index].removable)
    added.replaceChildren(...rows.filter((_, index) => view.rules[index].removable))
    rules.replaceChildren(...own, typesHead, form, added)
    if (focusRule) {
      const target = focusRule === 'add' ? (form.hidden ? openAdd : input) : rules.querySelector(`select[data-rule="${CSS.escape(focusRule)}"]`)
      target?.focus({ preventScroll: true })
    }
  }
  const run = async (call, focusRule) => {
    if (busy) return null
    busy = true
    section.setAttribute('aria-busy', 'true')
    let view
    try {
      view = await call()
    } catch {
      view = { available: true, rules: [], error: 'failed' }
    }
    busy = false
    section.removeAttribute('aria-busy')
    paint(view, focusRule)
    return view
  }
  const ruleRow = (rule, index) => {
    const row = make('div', `settings-row link-rule${rule.removable ? ' link-rule-added' : ''}`)
    const label = make('label', 'settings-row-label link-rule-label', ruleName(rule))
    const select = make('select')
    select.id = `link-rule-${index}`
    select.dataset.rule = rule.id
    label.htmlFor = select.id
    for (const [value, text] of rule.kind === 'web' ? WEB_HANDLERS : FILE_HANDLERS) {
      if (value === 'default' && rule.systemDefault === false) continue
      select.appendChild(option(documentRef, value, text))
    }
    if (rule.appName) select.appendChild(option(documentRef, 'app', rule.appName))
    select.appendChild(option(documentRef, 'choose', rule.appName ? 'Choose another app…' : 'Choose app…'))
    // an added type is removed from its own menu, so its row stays a label and one control
    if (rule.removable) select.appendChild(option(documentRef, 'remove', 'Remove this type'))
    select.value = rule.handler === 'app' && !rule.appName ? 'default' : rule.handler
    select.addEventListener('change', () => {
      const value = select.value
      if (value === 'choose') void run(() => api.chooseApp(rule.id), rule.id)
      else if (value === 'remove') void run(() => api.removeType(rule.id), 'add')
      else if (value !== 'app') void run(() => api.setHandler(rule.id, value), rule.id)
    })
    row.append(label, select)
    return row
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const view = await run(() => api.addType(input.value), 'add')
    if (view && !view.error) {
      input.value = ''
      form.hidden = true
      openAdd.focus({ preventScroll: true })
    }
  })

  refreshShown = () => (section.isConnected ? run(() => api.get()) : Promise.resolve(null))
  void run(() => api.get())
  return section
}

// Settings → Opening files → Terminal for sessions (#586): Terminal or iTerm2, as two choices.
// Null, and nothing drawn, without the desktop bridge; hidden until main says the choice is
// available (macOS, in the viewer the app owns). The id sent is one of TERMINAL_CHOICES, and main
// checks it again on every launch. `onChange` runs after a saved choice, so the Terminal buttons'
// titles name the new app at once.
export function renderTerminalSettings(host, {
  bridge = () => globalThis.agentInboxLinkSettings,
  documentRef = globalThis.document,
  onChange = () => {},
} = {}) {
  refreshTerminalShown = null
  const api = bridge()
  if (!api || typeof api.getTerminal !== 'function' || typeof api.setTerminal !== 'function') return null
  const make = (tag, className, text) => {
    const el = documentRef.createElement(tag)
    if (className) el.className = className
    if (text !== undefined) el.textContent = text
    return el
  }
  const section = make('section', 'terminal-settings')
  section.id = 'terminal-settings'
  section.hidden = true
  let busy = false
  const choice = segmentedRow(documentRef, {
    label: 'Terminal for sessions',
    name: 'terminal-preference',
    choices: TERMINAL_CHOICES.map(([value, text]) => [value, text]),
    value: TERMINAL_CHOICES[0][0],
    onChoose: async (value) => {
      const view = await run(() => api.setTerminal(value))
      if (view && view.available && !view.error) onChange()
    },
  })
  const message = make('p', 'link-settings-message')
  message.setAttribute('role', 'status')
  message.setAttribute('aria-live', 'polite')
  section.append(choice.row, message)
  host.appendChild(section)

  let shown = TERMINAL_CHOICES[0][0]
  const paint = (view) => {
    const available = Boolean(view && view.available)
    section.hidden = !available
    if (!available) return
    // main's word for what is stored; a refusal shows that value again, never the one that was refused
    shown = TERMINAL_CHOICES.some(([value]) => value === view.terminal) ? view.terminal : TERMINAL_CHOICES[0][0]
    choice.set(shown)
    message.textContent = view.error ? ERRORS[view.error] ?? ERRORS.failed : ''
  }
  const run = async (call) => {
    if (busy) return null
    busy = true
    section.setAttribute('aria-busy', 'true')
    for (const radio of choice.radios) radio.disabled = true
    let view
    try {
      view = await call()
    } catch {
      view = { available: true, terminal: shown, error: 'failed' }
    }
    busy = false
    section.removeAttribute('aria-busy')
    for (const radio of choice.radios) radio.disabled = false
    paint(view)
    return view
  }
  refreshTerminalShown = () => (section.isConnected ? run(() => api.getTerminal()) : Promise.resolve(null))
  void run(() => api.getTerminal())
  return section
}
