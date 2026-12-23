const { contextBridge, ipcRenderer } = require('electron')

const THEME_SOURCE_VALUES = new Set(['light', 'dark', 'system'])
const UPDATE_STATE_VALUES = new Set([
  'idle',
  'checking',
  'current',
  'available',
  'stale',
  'unverified',
  'unsupported',
  'downloading',
  'verified',
  'download-failed',
  'installing',
  'install-failed',
])
// `stale` carries no offer: it stays out of both sets below.
const OFFERED_UPDATE_STATES = new Set(['available', 'downloading', 'verified', 'download-failed', 'installing', 'install-failed'])
const DOWNLOAD_STATES = new Set(['downloading', 'verified', 'download-failed'])
// An install exists only for an installable offer and carries no byte progress.
const INSTALL_STATES = new Set(['installing', 'install-failed'])
const HELP_TARGETS = new Set(['guide', 'keyboard', 'told', 'logs'])
const updatesAvailable = process.argv.includes('--agent-inbox-updates=1')

contextBridge.exposeInMainWorld('agentInboxSetup', {
  available() {
    return ipcRenderer.invoke('agent-inbox:install-available')
  },
  install(target) {
    return ipcRenderer.invoke('agent-inbox:install', target)
  },
  // The callback hears whether Settings… was chosen while another Mac's Inbox was on top (#617):
  // exactly `true` from main says so, anything else is false.
  onToggleSettings(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, fromHub) => callback(fromHub === true)
    ipcRenderer.on('agent-inbox:toggle-settings', listener)
    return () => ipcRenderer.removeListener('agent-inbox:toggle-settings', listener)
  },
  // A Help item was chosen: exactly one of the four targets, anything else is dropped.
  onOpenHelp(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, what) => {
      if (HELP_TARGETS.has(what)) callback(what)
    }
    ipcRenderer.on('agent-inbox:open-help', listener)
    return () => ipcRenderer.removeListener('agent-inbox:open-help', listener)
  },
})

contextBridge.exposeInMainWorld('agentInboxTheme', {
  setPreference(preference) {
    if (!THEME_SOURCE_VALUES.has(preference)) return false
    return ipcRenderer.invoke('agent-inbox:set-theme-preference', preference)
  },
})

// The shared location's gate secret (public/shared-settings.js): main answers it only to this window's
// main frame on the owned viewer's origin; anything but 64 lowercase hex characters is null. The sign-in
// methods have the same guard in main.
const SHARED_GATE = /^[0-9a-f]{64}$/
// The shared location's browser sign-in (electron/sign-in.cjs): the page passes on only a
// string of at most 2,048 characters, and gets back only a fresh object of the known shapes; anything
// else is false from begin and { problem: 'bad_url' } from open.
const SIGN_IN_URL_MAX = 2048
const SIGN_IN_STATE = /^[A-Za-z0-9_-]{43,128}$/
const SIGN_IN_CODE = /^[\x21-\x7e]{1,512}$/
const SIGN_IN_PROBLEMS = new Set(['bad_url', 'no_wait', 'browser', 'timeout', 'cancelled'])
const SIGN_IN_BAD_URL = Object.freeze({ problem: 'bad_url' })
function signInAnswer(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ...SIGN_IN_BAD_URL }
  if (typeof value.code === 'string' && typeof value.state === 'string' && SIGN_IN_CODE.test(value.code) && SIGN_IN_STATE.test(value.state)) {
    return { code: value.code, state: value.state }
  }
  if (value.error === 'access_denied' || value.error === 'other') return { error: value.error }
  if (SIGN_IN_PROBLEMS.has(value.problem)) return { problem: value.problem }
  return { ...SIGN_IN_BAD_URL }
}
contextBridge.exposeInMainWorld('agentInboxShared', {
  gate() {
    return ipcRenderer.invoke('agent-inbox:shared-gate').then((value) => (typeof value === 'string' && SHARED_GATE.test(value) ? value : null), () => null)
  },
  signInBegin(...args) {
    if (args.length !== 0) return Promise.resolve(false)
    return ipcRenderer.invoke('agent-inbox:shared-sign-in-begin').then((value) => value === true, () => false)
  },
  signInOpen(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > SIGN_IN_URL_MAX) return Promise.resolve({ ...SIGN_IN_BAD_URL })
    return ipcRenderer.invoke('agent-inbox:shared-sign-in-open', args[0]).then(signInAnswer, () => ({ ...SIGN_IN_BAD_URL }))
  },
  signInCancel(...args) {
    if (args.length !== 0) return Promise.resolve(null)
    return ipcRenderer.invoke('agent-inbox:shared-sign-in-cancel').then(() => null, () => null)
  },
})

// Issue #300: the one method the viewer opens links through. It passes on a
// fresh copy of a well-formed request and a checked copy of the answer; main
// re-validates the sender and everything in the request, and alone decides
// what may open (electron/link-open.cjs). filesAvailable() only reads whether
// this page may open local files: main says yes only while the window shows the
// viewer this app started and proved it owns, and refuses file requests
// otherwise, whatever the page asks. A repo-relative file (#324) also names the
// folder its card recorded, which main joins it to.
const LINK_REASONS = new Set([
  'folder', 'app', 'blocked', 'executable', 'special', 'type', 'requested', 'rule',
  'invalid', 'missing', 'outside', 'inaccessible', 'failed', 'unavailable', 'unowned', 'app-missing', 'app-refused',
])

const MAX_FOLDER_NAME = 255

// #787: the Mac a file link's record is on, as the page names it: This Mac, or a hub's 8-hex id
const LINK_MAC = /^(?:this|[0-9a-f]{8})$/

function linkRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return null
  if (request.kind === 'web' && typeof request.url === 'string') return { kind: 'web', url: request.url }
  if (request.kind === 'file' && typeof request.path === 'string' && typeof request.reveal === 'boolean') {
    // a file request that names a Mac passes it on, so main can refuse another Mac's path; any other value drops it
    if (request.mac !== undefined && (typeof request.mac !== 'string' || !LINK_MAC.test(request.mac))) return null
    const mac = request.mac === undefined ? {} : { mac: request.mac }
    if (request.root === undefined) return { kind: 'file', path: request.path, reveal: request.reveal, ...mac }
    if (typeof request.root === 'string') return { kind: 'file', path: request.path, root: request.root, reveal: request.reveal, ...mac }
  }
  return null
}

function linkResult(value) {
  if (value && typeof value === 'object') {
    if (value.ok === true && value.action === 'opened') return { ok: true, action: 'opened' }
    // a missing file's nearest folder was shown instead: its name, never a path
    if (value.ok === true && value.action === 'revealed' && value.reason === 'missing') {
      const folder = typeof value.folder === 'string' && value.folder.length <= MAX_FOLDER_NAME ? value.folder : ''
      return { ok: true, action: 'revealed', reason: 'missing', folder }
    }
    if (value.ok === true && value.action === 'revealed' && LINK_REASONS.has(value.reason)) {
      return { ok: true, action: 'revealed', reason: value.reason }
    }
    if (value.ok === false && LINK_REASONS.has(value.reason)) return { ok: false, reason: value.reason }
  }
  return { ok: false, reason: 'failed' }
}

contextBridge.exposeInMainWorld('agentInboxLinks', {
  open(...args) {
    const request = args.length === 1 ? linkRequest(args[0]) : null
    if (!request) return Promise.resolve({ ok: false, reason: 'invalid' })
    return ipcRenderer.invoke('agent-inbox:open-link', request).then(linkResult, () => ({ ok: false, reason: 'failed' }))
  },
  filesAvailable(...args) {
    if (args.length !== 0) return Promise.resolve(false)
    return ipcRenderer.invoke('agent-inbox:link-files-available').then((value) => value === true, () => false)
  },
})

// Issue #300 part 2: Settings → Links. Main keeps the rules; the renderer names
// a rule and a handler, never an app path, because an app comes only from
// main's own native picker. Each call answers with a checked copy of the view.
const SETTINGS_HANDLERS = new Set(['default', 'quicklook', 'reveal', 'app'])
const SETTINGS_ERRORS = new Set(['invalid', 'covered', 'blocked', 'exists', 'full', 'not-an-app', 'runs-code', 'newer', 'failed', 'unowned'])

function settingsView(value) {
  if (!value || typeof value !== 'object' || typeof value.available !== 'boolean' || !Array.isArray(value.rules)) return null
  const rules = []
  for (const rule of value.rules) {
    if (
      !rule || typeof rule !== 'object' ||
      typeof rule.id !== 'string' || typeof rule.label !== 'string' ||
      (rule.kind !== 'web' && rule.kind !== 'file') || !SETTINGS_HANDLERS.has(rule.handler) ||
      !(rule.appName === null || typeof rule.appName === 'string') || typeof rule.removable !== 'boolean' ||
      typeof rule.systemDefault !== 'boolean'
    ) return null
    rules.push({
      id: rule.id, label: rule.label, kind: rule.kind, handler: rule.handler, appName: rule.appName,
      removable: rule.removable, systemDefault: rule.systemDefault,
    })
  }
  const view = { available: value.available, rules }
  if (SETTINGS_ERRORS.has(value.error)) view.error = value.error
  return view
}

const failedSettings = (error) => ({ available: false, rules: [], error })

function settingsCall(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then(
    (value) => settingsView(value) ?? failedSettings('failed'),
    () => failedSettings('failed'),
  )
}

const isText = (value) => typeof value === 'string' && value.length <= 64

// #586: the terminal setting. Main answers with its own view; only these fields get through.
const TERMINAL_IDS = new Set(['terminal', 'iterm2'])

function terminalView(value) {
  if (!value || typeof value !== 'object' || typeof value.available !== 'boolean') return null
  const view = { available: value.available }
  if (value.available) {
    if (!TERMINAL_IDS.has(value.terminal)) return null
    view.terminal = value.terminal
  }
  if (SETTINGS_ERRORS.has(value.error)) view.error = value.error
  return view
}

function terminalSettingCall(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then(
    (value) => terminalView(value) ?? { available: false, error: 'failed' },
    () => ({ available: false, error: 'failed' }),
  )
}

contextBridge.exposeInMainWorld('agentInboxLinkSettings', {
  get(...args) {
    if (args.length !== 0) return Promise.resolve(failedSettings('invalid'))
    return settingsCall('agent-inbox:link-settings')
  },
  setHandler(...args) {
    if (args.length !== 2 || !isText(args[0]) || !isText(args[1])) return Promise.resolve(failedSettings('invalid'))
    return settingsCall('agent-inbox:link-settings-set', args[0], args[1])
  },
  chooseApp(...args) {
    if (args.length !== 1 || !isText(args[0])) return Promise.resolve(failedSettings('invalid'))
    return settingsCall('agent-inbox:link-settings-choose-app', args[0])
  },
  addType(...args) {
    if (args.length !== 1 || !isText(args[0])) return Promise.resolve(failedSettings('invalid'))
    return settingsCall('agent-inbox:link-settings-add-type', args[0])
  },
  removeType(...args) {
    if (args.length !== 1 || !isText(args[0])) return Promise.resolve(failedSettings('invalid'))
    return settingsCall('agent-inbox:link-settings-remove-type', args[0])
  },
  getTerminal(...args) {
    if (args.length !== 0) return Promise.resolve({ available: false, error: 'invalid' })
    return terminalSettingCall('agent-inbox:terminal-setting')
  },
  setTerminal(...args) {
    if (args.length !== 1 || !isText(args[0])) return Promise.resolve({ available: false, error: 'invalid' })
    return terminalSettingCall('agent-inbox:terminal-setting-set', args[0])
  },
})

// Issue #412 step 3: driven sessions. Each method takes exactly its arguments,
// passes them on as plain data, and hands back a checked answer. Main decides
// everything: the switch, the grant, the folder, the native confirmation. The
// renderer names a known repository folder (or none, for main's own dialog),
// never a path of its own, an executable, argv or env.
const LAUNCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function launchResult(value) {
  if (!value || typeof value !== 'object' || typeof value.ok !== 'boolean') return { ok: false, error: 'Agent Inbox did not answer.' }
  const out = { ok: value.ok }
  if (typeof value.error === 'string') out.error = value.error.slice(0, 500)
  // #586: a launch that worked in Terminal because the chosen app could not be opened
  if (typeof value.notice === 'string') out.notice = value.notice.slice(0, 500)
  if (typeof value.launch === 'string' && LAUNCH_ID.test(value.launch)) out.launch = value.launch
  if (value.cancelled === true) out.cancelled = true
  if (typeof value.status === 'string') out.status = value.status
  if (typeof value.enabled === 'boolean') out.enabled = value.enabled
  if (typeof value.killed === 'boolean') out.killed = value.killed
  if (value.reason === 'environment') out.reason = 'environment'
  const root = worktreeRootOf(value.worktreeRoot)
  if (root) out.worktreeRoot = root
  if (isSessionCap(value.maxSessions)) out.maxSessions = value.maxSessions
  // #432: the folder main's own dialog chose, and whether it is a repository's top
  if (typeof value.folder === 'string' && value.folder.startsWith('/') && value.folder.length <= 4096) out.folder = value.folder
  if (typeof value.project === 'string') out.project = value.project.slice(0, 256)
  if (typeof value.repository === 'boolean') out.repository = value.repository
  return out
}

function launchAvailability(value) {
  const off = { owned: false, enabled: false, available: false, canEnable: false }
  if (!value || typeof value !== 'object') return off
  const out = {
    owned: value.owned === true,
    enabled: value.enabled === true,
    available: value.available === true && value.enabled === true && value.owned === true,
    canEnable: value.canEnable === true,
  }
  if (typeof value.error === 'string') out.error = value.error.slice(0, 500)
  const root = worktreeRootOf(value.worktreeRoot)
  if (out.available && root) out.worktreeRoot = root
  if (out.available && isSessionCap(value.maxSessions)) out.maxSessions = value.maxSessions
  // #586: which terminal the Terminal buttons open, for their titles
  if (out.available && TERMINAL_IDS.has(value.terminal)) out.terminal = value.terminal
  return out
}

// #432 §5: the cap on sessions at once
function isSessionCap(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 8
}

// #432: the folder session worktrees go under, as main reports it
function worktreeRootOf(value) {
  if (!value || typeof value !== 'object' || typeof value.path !== 'string' || !value.path.startsWith('/') || value.path.length > 4096) return null
  return { path: value.path, isDefault: value.isDefault === true }
}

// #432 PR 5: the start phases main reports, and the one listener the page has for them
const START_PHASES = new Set(['environment', 'runtime', 'worktree', 'copilot'])
const isStartId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value)
let startProgress = null

const failedLaunch = () => ({ ok: false, error: 'Agent Inbox did not answer.' })
const launchCall = (channel, arg) => ipcRenderer.invoke(channel, arg).then(launchResult, failedLaunch)
const isLaunchId = (value) => typeof value === 'string' && LAUNCH_ID.test(value)
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// #586 phase 2: Continue here…'s request, exactly the tool, the chat id, a mode, the message and an
// optional start tag, rebuilt as a fresh object; anything else is refused before main is asked
const CONTINUE_KEYS = new Set(['tool', 'id', 'mode', 'prompt', 'startId'])
const CONTINUE_MODES = new Set(['ask', 'read-only'])
const CONTINUE_REASONS = new Set([
  'invalid', 'busy', 'index', 'missing', 'driven', 'live', 'kind', 'folder', 'sessions', 'worktree', 'environment', 'copilot_home', 'outdated',
])

function continueRequest(value) {
  if (!isPlainObject(value) || Object.keys(value).some((key) => !CONTINUE_KEYS.has(key))) return null
  const { tool, id, mode, prompt, startId } = value
  if (tool !== 'claude' && tool !== 'copilot') return null
  if (typeof id !== 'string' || !LAUNCH_ID.test(id) || !CONTINUE_MODES.has(mode)) return null
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 65536) return null
  if (startId !== undefined && !isStartId(startId)) return null
  return { tool, id, mode, prompt, ...(startId === undefined ? {} : { startId }) }
}

// the checked answer: whether it started, its launch, a cancel, and a refusal's text and reason,
// so the page knows when to read the list again; nothing else main might send
function continueResult(value) {
  if (!isPlainObject(value) || typeof value.ok !== 'boolean') return failedLaunch()
  const out = { ok: value.ok }
  if (typeof value.error === 'string') out.error = value.error.slice(0, 500)
  if (typeof value.launch === 'string' && LAUNCH_ID.test(value.launch)) out.launch = value.launch
  if (value.cancelled === true) out.cancelled = true
  if (CONTINUE_REASONS.has(value.reason)) out.reason = value.reason
  return out
}

contextBridge.exposeInMainWorld('agentInboxLaunch', {
  available(...args) {
    if (args.length !== 0) return Promise.resolve(launchAvailability(null))
    return ipcRenderer.invoke('agent-inbox:launch-available').then(launchAvailability, () => launchAvailability(null))
  },
  setEnabled(...args) {
    if (args.length !== 1 || typeof args[0] !== 'boolean') return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-set-enabled', args[0])
  },
  start(...args) {
    if (args.length !== 1 || !isPlainObject(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-start', args[0])
  },
  stop(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-stop', args[0])
  },
  close(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-close', args[0])
  },
  resume(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-resume', args[0])
  },
  // #451: Resume with more budget…; main confirms the allowance in its own dialog
  resumeWithBudget(...args) {
    if (args.length !== 1 || !isPlainObject(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-resume-with-budget', args[0])
  },
  approve(...args) {
    if (args.length !== 1 || !isPlainObject(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-approve', args[0])
  },
  setMaxSessions(...args) {
    if (args.length !== 1 || !isSessionCap(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-set-max-sessions', args[0])
  },
  // #432 PR 5: what a start is doing now, for the New session dialog; one listener at a time, null removes it
  onStartProgress(...args) {
    if (args.length !== 1 || (args[0] !== null && typeof args[0] !== 'function')) return false
    if (startProgress) ipcRenderer.removeListener('agent-inbox:launch-progress', startProgress)
    startProgress = null
    const listener = args[0]
    if (listener) {
      // the phase, and the launch id main made for this start (its row exists from 'copilot' on)
      // and the tag the page gave that start, so a page reloaded mid-start can tell its own phases
      startProgress = (_event, phase, launch, startId) => {
        if (START_PHASES.has(phase)) listener(phase, isLaunchId(launch) ? launch : undefined, isStartId(startId) ? startId : undefined)
      }
      ipcRenderer.on('agent-inbox:launch-progress', startProgress)
    }
    return true
  },
  // #432: a launch id only; main reads the worktree's path from the hub
  removeWorktree(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-remove-worktree', args[0])
  },
  openWorktree(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-open-worktree', args[0])
  },
  // step 5: Take over in Terminal; a launch id only
  takeOver(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-take-over', args[0])
  },
  // #478: Forget an ended session; a launch id only
  forget(...args) {
    if (args.length !== 1 || !isLaunchId(args[0])) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-forget', args[0])
  },
  // #586 phase 2: Continue here… on a chat; a fresh object of the five allowed keys, which main checks again
  continueChat(...args) {
    const request = args.length === 1 ? continueRequest(args[0]) : null
    if (!request) return Promise.resolve({ ok: false, reason: 'invalid', error: 'This chat can’t be continued here.' })
    return ipcRenderer.invoke('agent-inbox:launch-continue-chat', request).then(continueResult, failedLaunch)
  },
  // #432: main's own folder dialogs choose these; the page names no folder
  chooseFolder(...args) {
    if (args.length !== 0) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-choose-folder')
  },
  chooseWorktreeRoot(...args) {
    if (args.length !== 0) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-choose-worktree-root')
  },
  resetWorktreeRoot(...args) {
    if (args.length !== 0) return Promise.resolve({ ok: false, error: 'invalid' })
    return launchCall('agent-inbox:launch-reset-worktree-root')
  },
})

// #586 PR 3: Resume a chat in Terminal. The page sends a fresh { tool, id } and nothing
// else; main reads the folder from the index, and alone decides whether anything opens.
const CHAT_TOOLS = new Set(['claude', 'copilot'])
// the index's id rule: a lowercase UUID
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CHAT_RESUME_REASONS = new Set(['unavailable', 'invalid', 'quitting', 'busy', 'index', 'missing', 'driven', 'live', 'opened', 'folder', 'write', 'open'])
const chatNoAnswer = () => ({ ok: false, reason: 'unavailable', error: 'Agent Inbox did not answer.' })
const chatResumeOff = () => ({ available: false, terminal: 'terminal' })

function chatResumeResult(value) {
  if (!isPlainObject(value)) return chatNoAnswer()
  if (value.ok === true && TERMINAL_IDS.has(value.terminal)) {
    const out = { ok: true, terminal: value.terminal }
    if (typeof value.notice === 'string') out.notice = value.notice.slice(0, 500)
    return out
  }
  if (value.ok === false && CHAT_RESUME_REASONS.has(value.reason) && typeof value.error === 'string') {
    return { ok: false, reason: value.reason, error: value.error.slice(0, 500) }
  }
  return chatNoAnswer()
}

contextBridge.exposeInMainWorld('agentInboxChats', {
  resumeAvailable(...args) {
    if (args.length !== 0) return Promise.resolve(chatResumeOff())
    return ipcRenderer.invoke('agent-inbox:chat-resume-available').then(
      (value) => (isPlainObject(value) && value.available === true && TERMINAL_IDS.has(value.terminal)
        ? { available: true, terminal: value.terminal } : chatResumeOff()),
      chatResumeOff,
    )
  },
  resume(...args) {
    const request = args[0]
    if (args.length !== 1 || !isPlainObject(request) || !CHAT_TOOLS.has(request.tool) ||
        typeof request.id !== 'string' || !CHAT_ID.test(request.id)) {
      return Promise.resolve({ ok: false, reason: 'invalid', error: 'This chat can’t be resumed.' })
    }
    return ipcRenderer.invoke('agent-inbox:chat-resume', { tool: request.tool, id: request.id }).then(chatResumeResult, chatNoAnswer)
  },
})

// Agent setup in the app, step 2a: a fixed list of operations main runs with the person's own
// command line, as a dry run unless `apply` is true. The page names an operation and its values,
// never a command, a path or a secret: a key or token file is chosen in main's own picker and
// named here only by a handle and its base name. Main checks everything again; every answer is
// rebuilt here field by field, and anything else is the fixed failure `failed`.
const MESH_OPERATIONS = Object.freeze({
  servers: [],
  'check-server': ['name'],
  'add-server': ['name', 'baseUrl', 'key', 'apply'],
  'add-claude-server': ['name', 'apply'],
  'add-copilot-server': ['name', 'apply'],
  'adopt-server': ['name', 'from', 'apply'],
  'set-server': ['name', 'baseUrl', 'key', 'apply'],
  'remove-server': ['name', 'apply'],
  'enable-model-agent': ['agent', 'server', 'model', 'apply'],
  'enable-request-post': ['endpoint', 'token', 'apply'],
  disable: ['agent', 'apply'],
  'check-agent': ['address', 'token'],
  'add-agent': ['address', 'id', 'pin', 'apply', 'token'],
  'remove-agent': ['id', 'apply'],
  'change-agent': ['id', 'server', 'model', 'apply'],
})
const MESH_REASONS = new Set([
  'unavailable', 'invalid', 'handle', 'busy', 'setup', 'updating', 'quitting',
  'unsupported', 'environment', 'not-installed', 'unsafe', 'unrecognized', 'stale',
  'outdated', 'output', 'timeout', 'failed', 'cancelled',
])
const MESH_KEYS = new Set(['file', 'command', 'env', 'none'])
const MESH_SERVER_KINDS = new Set(['http', 'claude-code', 'copilot'])
const MESH_CHECK_FAILURES = new Set(['unreachable', 'unauthorized', 'not-a-model-server', 'timeout', 'key', 'no-program', 'signed-out'])
const MESH_REACHES = new Set(['loopback', 'tailnet', 'public'])
const MESH_AGENT_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
const MESH_PIN = /^[0-9a-f]{64}$/
// card text holds no control or format character (Unicode Cf), as main requires
const MESH_CARD_UNSAFE = /[\x00-\x1f\x7f-\x9f\p{Cf}]/u
const MESH_HANDLE = /^[0-9a-f]{32}$/
const MESH_VALUE_MAX = 2048
const meshFailed = (reason = 'failed') => ({ ok: false, reason })
const meshCut = (text, max) => (text.length <= max ? text : text.slice(0, max).replace(/[\ud800-\udbff]$/, ''))
const meshStrings = (value, count, max) => (Array.isArray(value) && value.every((item) => typeof item === 'string')
  ? value.slice(0, count).map((item) => meshCut(item, max)) : null)

// a fresh object of exactly the operation's keys, each a short string or (apply) a boolean
function meshValues(operation, values) {
  if (typeof operation !== 'string' || !Object.hasOwn(MESH_OPERATIONS, operation) || !isPlainObject(values)) return null
  const allowed = MESH_OPERATIONS[operation]
  const out = {}
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) return null
    const value = values[key]
    if (key === 'apply' ? typeof value !== 'boolean' : typeof value !== 'string' || value.length > MESH_VALUE_MAX) return null
    out[key] = value
  }
  return out
}

function meshPlan(value) {
  const steps = meshStrings(value.steps, 32, 4096)
  if (typeof value.ok !== 'boolean' || typeof value.applied !== 'boolean' || steps === null) return null
  const out = { ok: value.ok, applied: value.applied, steps }
  if (typeof value.refused === 'string') out.refused = meshCut(value.refused, 4096)
  const notes = meshStrings(value.notes, 32, 4096)
  if (notes !== null) out.notes = notes
  return out
}

function meshServer(row) {
  const agents = isPlainObject(row) ? meshStrings(row.agents, 8, 40) : null
  if (agents === null || typeof row.name !== 'string' || typeof row.baseUrl !== 'string' || !MESH_KEYS.has(row.key)) return null
  // no kind is an address server, as main says; any other kind fails the list
  if (row.kind !== undefined && !MESH_SERVER_KINDS.has(row.kind)) return null
  return { name: meshCut(row.name, 40), kind: row.kind ?? 'http', baseUrl: meshCut(row.baseUrl, 2048), key: row.key, agents }
}

function meshServers(value) {
  const inline = meshStrings(value.inline, 8, 40)
  if (typeof value.ok !== 'boolean' || !Array.isArray(value.servers) || inline === null) return null
  const servers = value.servers.slice(0, 32).map(meshServer)
  if (servers.includes(null)) return null
  const out = { ok: value.ok, servers, inline }
  if (typeof value.refused === 'string') out.refused = meshCut(value.refused, 4096)
  return out
}

function meshCheck(value) {
  const models = meshStrings(value.models, 50, 64)
  if (typeof value.ok !== 'boolean' || typeof value.reachable !== 'boolean' || models === null) return null
  const out = { ok: value.ok, reachable: value.reachable, models, skipped: Number.isSafeInteger(value.skipped) && value.skipped >= 0 ? value.skipped : 0 }
  if (MESH_CHECK_FAILURES.has(value.failure)) out.failure = value.failure
  if (typeof value.refused === 'string') out.refused = meshCut(value.refused, 4096)
  // kept only when main named one; any other kind fails the answer, as it does in main
  if (value.kind !== undefined) {
    if (!MESH_SERVER_KINDS.has(value.kind)) return null
    out.kind = value.kind
  }
  // a Copilot check's version, as main keeps it: a string, cut to 40, and only for that kind
  if (value.kind === 'copilot' && typeof value.version === 'string') out.version = meshCut(value.version, 40)
  return out
}

// card text: a string cut to its cap; an absent field stays absent, anything else fails the card
function meshCardText(out, raw, key, max) {
  if (raw[key] === undefined) return true
  if (typeof raw[key] !== 'string' || MESH_CARD_UNSAFE.test(raw[key])) return false
  out[key] = meshCut(raw[key], max)
  return true
}

function meshSkill(raw) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || MESH_CARD_UNSAFE.test(raw.id)) return null
  const out = { id: meshCut(raw.id, 162) }
  return meshCardText(out, raw, 'name', 162) && meshCardText(out, raw, 'description', 402) ? out : null
}

function meshCard(raw) {
  if (!isPlainObject(raw)) return null
  const out = {}
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string' || !MESH_AGENT_ID.test(raw.id)) return null
    out.id = raw.id
  }
  for (const [key, max] of [['name', 162], ['description', 602], ['version', 162], ['publisher', 162]]) if (!meshCardText(out, raw, key, max)) return null
  if (!MESH_REACHES.has(raw.reach) || typeof raw.endpoint !== 'string' || raw.endpoint.length > MESH_VALUE_MAX) return null
  if (typeof raw.signed !== 'boolean' || (raw.keysNew !== undefined && typeof raw.keysNew !== 'boolean')) return null
  if (!Array.isArray(raw.skills) || typeof raw.pin !== 'string' || !MESH_PIN.test(raw.pin)) return null
  const skills = raw.skills.slice(0, 16).map(meshSkill)
  if (skills.includes(null)) return null
  Object.assign(out, { reach: raw.reach, endpoint: raw.endpoint, signed: raw.signed })
  if (raw.keysNew !== undefined) out.keysNew = raw.keysNew
  return Object.assign(out, { skills, pin: raw.pin })
}

// an add's plan and its card: a plan with no refusal carries a card with an id
function meshAdd(value) {
  const plan = meshPlan(value)
  if (plan === null) return null
  if (value.card === undefined) return plan.refused === undefined ? null : plan
  const card = meshCard(value.card)
  if (card === null || (plan.refused === undefined && card.id === undefined)) return null
  plan.card = card
  return plan
}

const MESH_ANSWERS = { servers: meshServers, 'check-server': meshCheck, 'check-agent': meshAdd, 'add-agent': meshAdd }

function meshAnswer(operation, value) {
  if (!isPlainObject(value)) return meshFailed()
  if (value.ok === false && typeof value.reason === 'string') return meshFailed(MESH_REASONS.has(value.reason) ? value.reason : 'failed')
  const rebuilt = (Object.hasOwn(MESH_ANSWERS, operation) ? MESH_ANSWERS[operation] : meshPlan)(value)
  return rebuilt ?? meshFailed()
}

function meshChosen(value) {
  if (!isPlainObject(value)) return meshFailed()
  if (value.ok === true && typeof value.handle === 'string' && MESH_HANDLE.test(value.handle) && typeof value.name === 'string') {
    return { ok: true, handle: value.handle, name: meshCut(value.name, 80) }
  }
  return meshFailed(value.ok === false && MESH_REASONS.has(value.reason) ? value.reason : 'failed')
}

function meshAvailability(value) {
  if (isPlainObject(value) && value.available === true) return { available: true }
  return { available: false, reason: isPlainObject(value) && MESH_REASONS.has(value.reason) ? value.reason : 'failed' }
}

contextBridge.exposeInMainWorld('agentInboxMesh', {
  available(...args) {
    if (args.length !== 0) return Promise.resolve({ available: false, reason: 'invalid' })
    return ipcRenderer.invoke('agent-inbox:mesh-available').then(meshAvailability, () => meshAvailability(null))
  },
  run(...args) {
    const values = args.length === 2 ? meshValues(args[0], args[1]) : null
    if (!values) return Promise.resolve(meshFailed('invalid'))
    const operation = args[0]
    return ipcRenderer.invoke('agent-inbox:mesh-run', operation, values).then((value) => meshAnswer(operation, value), () => meshFailed())
  },
  chooseFile(...args) {
    if (args.length !== 1 || (args[0] !== 'key' && args[0] !== 'token')) return Promise.resolve(meshFailed('invalid'))
    return ipcRenderer.invoke('agent-inbox:mesh-choose-file', args[0]).then(meshChosen, () => meshFailed())
  },
})

// #617 PR 3b: the same `agentInboxDesk` the hub view has, answering for This Mac; `connection()` needs no IPC.
// #787 All view, release 2: Open desk and a studio card's file, asked of main on the All window's own channels
// (electron/hub-view.cjs ALL_DESK_CHANNELS); main says yes only while this window shows All, and checks every
// request again. Each request is a fresh copy of exactly its fields, each answer rebuilt field by field.
// A merged id is `<hub8>_` and an id of at most 128 characters: at most 137 in all.
const ALL_ID_MAX = 137
const ALL_DESK_REASONS = new Set([
  'unavailable', 'bad_request', 'no_gesture', 'busy', 'no_command', 'unreachable', 'not_found', 'no_desk', 'not_on_hub', 'failed', 'terminal_failed',
])
const ALL_FILE_REASONS = new Set([
  'unavailable', 'bad_request', 'no_gesture', 'busy', 'unreachable', 'old_hub', 'refused',
  'not_linked', 'not_a_document', 'too_large', 'not_found', 'unreadable', 'failed', 'open_failed',
])
const ALL_CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const allBadRequest = () => Promise.resolve({ ok: false, reason: 'bad_request' })
const allIdOf = (value) => (typeof value === 'string' && value.length >= 1 && value.length <= ALL_ID_MAX ? value : null)
const onlyKeys = (value, keys) => isPlainObject(value) && Object.keys(value).sort().join(',') === keys
function allDeskAnswer(value) {
  if (isPlainObject(value) && value.ok === true) {
    return typeof value.notice === 'string' && value.notice.length <= 200 && !ALL_CONTROL.test(value.notice) ? { ok: true, notice: value.notice } : { ok: true }
  }
  return isPlainObject(value) && value.ok === false && ALL_DESK_REASONS.has(value.reason) ? { ok: false, reason: value.reason } : { ok: false, reason: 'failed' }
}
function allFileAnswer(value) {
  if (isPlainObject(value) && value.ok === true) return { ok: true }
  return isPlainObject(value) && value.ok === false && ALL_FILE_REASONS.has(value.reason) ? { ok: false, reason: value.reason } : { ok: false, reason: 'failed' }
}
contextBridge.exposeInMainWorld('agentInboxDesk', {
  available(...args) {
    if (args.length !== 0) return Promise.resolve({ open: false })
    return ipcRenderer.invoke('agent-inbox:all-desk-available').then((value) => ({ open: value?.open === true }), () => ({ open: false }))
  },
  // { session } and nothing else; main derives the Mac from the id's prefix and reads the desk from that Mac itself
  open(...args) {
    const session = args.length === 1 && onlyKeys(args[0], 'session') ? allIdOf(args[0].session) : null
    if (session === null) return allBadRequest()
    return ipcRenderer.invoke('agent-inbox:all-desk-open', { session }).then(allDeskAnswer, () => ({ ok: false, reason: 'failed' }))
  },
  filesAvailable(...args) {
    if (args.length !== 0) return Promise.resolve({ files: false })
    return ipcRenderer.invoke('agent-inbox:all-files-available').then((value) => ({ files: value?.files === true }), () => ({ files: false }))
  },
  // { kind, id, path } and nothing else; main fetches the file from that Mac, which serves only a path its card links
  openFile(...args) {
    if (args.length !== 1 || !onlyKeys(args[0], 'id,kind,path')) return allBadRequest()
    const { kind, id, path } = args[0]
    if ((kind !== 'item' && kind !== 'row') || allIdOf(id) === null) return allBadRequest()
    if (typeof path !== 'string' || path.length < 1 || path.length > 4096 || ALL_CONTROL.test(path)) return allBadRequest()
    return ipcRenderer.invoke('agent-inbox:all-open-file', { kind, id, path }).then(allFileAnswer, () => ({ ok: false, reason: 'failed' }))
  },
  connection() {
    return Promise.resolve({ mode: 'local' })
  },
  // main's connect change message carries nothing: the page asks available() and filesAvailable() again
  onConnection(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on('agent-inbox:connect-changed', listener)
    return () => ipcRenderer.removeListener('agent-inbox:connect-changed', listener)
  },
})

// #617 PR 3b: another Mac's Inbox, for the Settings form a later PR adds. Main answers only the
// viewer this app started and owns, and checks every argument again; each answer is rebuilt here
// field by field. The connection's secret, its encrypted copy, the device id and the node id are
// never in an answer.
const CONNECT_STATES = new Set(['online', 'retrying', 'refused'])
const CONNECT_WORD = /^[a-z_]{1,40}$/
const HUB_ID_TEXT = /^[0-9a-f]{8}$/
const connectOff = () => ({ available: false })
const wordOf = (value) => (typeof value === 'string' && CONNECT_WORD.test(value) ? value : null)
const hubIdOf = (value) => (typeof value === 'string' && HUB_ID_TEXT.test(value) ? value : null)
const shortTextOf = (value, max) => (typeof value === 'string' && value.length >= 1 && value.length <= max ? value : null)

function connectHub(value) {
  if (!isPlainObject(value) || hubIdOf(value.id) === null || shortTextOf(value.label, 40) === null) return null
  if (typeof value.origin !== 'string' || !value.origin.startsWith('https://') || value.origin.length > 300) return null
  return {
    id: value.id,
    label: value.label,
    origin: value.origin,
    machine: shortTextOf(value.machine, 64),
    state: CONNECT_STATES.has(value.state) ? value.state : null,
    reason: wordOf(value.reason),
    // #617 PR 4b: the saved Open desk command, shown in Settings on this Mac
    deskCommand: shortTextOf(value.deskCommand, 512),
    // #701: the projects a hub shares with this Mac as its guest; null for a full-access connection
    scope: Array.isArray(value.scope) && value.scope.length <= 256
      && value.scope.every((name) => shortTextOf(name, 254) !== null && !name.startsWith('@')) ? [...value.scope] : null,
    // Task 4.2: the projects where this Mac's agents may work there (null: the hub has not said), and its owner's name
    agents: connectNames(value.agents),
    ownerName: personNameOf(value.ownerName),
    // #701: the stored pairing is a guest's, before the hub has said what it shares
    guest: value.guest === true,
  }
}

// Task 4.2: a person's name as main keeps one (electron/remote-connect.cjs): trimmed, 1 to 40 code points (not UTF-16
// units), no control character
const personNameOf = (value) => (typeof value === 'string' && value !== '' && value === value.trim() && Array.from(value).length <= 40
  && !/[\u0000-\u001f\u007f]/.test(value) ? value : null)
// Task 4.2: a project name as main takes one (electron/hub-view.cjs joinName)
const joinNameOf = (value) => (typeof value === 'string' && value.length >= 1 && value.length <= 254 && !/[\u0000-\u001f\u007f]/.test(value) && !value.startsWith('@') ? value : null)
const connectNames = (value) => (Array.isArray(value) && value.length <= 256 && value.every((name) => joinNameOf(name) !== null) ? [...value] : null)
// Task 4.2: this Mac's projects joined to the stored hub, `{ project, hubProject }` only; a list it cannot read is none
function connectJoins(value) {
  if (!Array.isArray(value) || value.length > 256) return []
  const joins = value.map((join) => (isPlainObject(join) && joinNameOf(join.project) !== null && joinNameOf(join.hubProject) !== null ? { project: join.project, hubProject: join.hubProject } : null))
  return joins.includes(null) ? [] : joins
}

// #787: This Mac, the hub's view or the All view
const CONNECT_MODES = new Set(['this', 'hub', 'all'])

function connectView(value) {
  if (!isPlainObject(value) || value.available !== true) return connectOff()
  const view = {
    available: true, keychain: value.keychain === true, hub: connectHub(value.hub), problem: wordOf(value.problem), showing: hubIdOf(value.showing),
    joins: connectJoins(value.joins),
  }
  if (CONNECT_MODES.has(value.mode)) view.mode = value.mode
  return view
}

// Task 4.2: a join's or a leave's answer: ok, a refusal word, and whether the hub was told
function joinResult(value) {
  if (!isPlainObject(value)) return { ok: false, reason: 'failed' }
  if (value.available === false) return connectOff()
  if (typeof value.ok !== 'boolean') return { ok: false, reason: 'failed' }
  const out = value.ok ? { ok: true } : { ok: false, reason: wordOf(value.reason) ?? 'failed' }
  if (typeof value.posted === 'boolean') out.posted = value.posted
  return out
}

function connectResult(value) {
  if (!isPlainObject(value)) return { ok: false, reason: 'failed' }
  if (value.ok === true) {
    const out = { ok: true }
    if (hubIdOf(value.id) !== null) out.id = value.id
    if (shortTextOf(value.label, 40) !== null) out.label = value.label
    if (CONNECT_STATES.has(value.state)) out.state = value.state
    if ('reason' in value) out.reason = wordOf(value.reason)
    if ('showing' in value) out.showing = hubIdOf(value.showing)
    if (value.replacedHub === true) out.replacedHub = true
    return out
  }
  if (value.ok === false) {
    const out = { ok: false, reason: wordOf(value.reason) ?? 'failed' }
    if (value.pairedOnHub === true) out.pairedOnHub = true
    return out
  }
  return value.available === false ? connectOff() : { ok: false, reason: 'failed' }
}

const connectCall = (rebuild, channel, ...args) => ipcRenderer.invoke(channel, ...args).then(rebuild, () => rebuild(undefined))

// #637: the hub's update as Settings shows it (electron/hub-update.cjs), rebuilt field by field
const HUB_UPDATE_PHASES = new Set(['idle', 'updating', 'restarting', 'done', 'failed', 'not_back', 'offline', 'old_hub', 'refused', 'unreadable'])
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const releaseOf = (value) => (typeof value === 'string' && RELEASE_VERSION.test(value) ? value : null)

function hubUpdateView(value) {
  if (isPlainObject(value) && value.available === false) return connectOff()
  if (!isPlainObject(value) || value.ok !== true || !HUB_UPDATE_PHASES.has(value.phase)) return { ok: false, reason: isPlainObject(value) ? wordOf(value.reason) ?? 'failed' : 'failed' }
  return {
    ok: true,
    phase: value.phase,
    version: releaseOf(value.version),
    status: wordOf(value.status),
    newer: releaseOf(value.newer),
    canStart: value.canStart === true,
    reason: wordOf(value.reason),
  }
}
const hubIdArgument = (args) => args.length === 1 && hubIdOf(args[0]) !== null

// Settings slice 2, decision 4: the hub's Google Drive in This Mac's Settings (electron/hub-shared.cjs). The page names a hub id,
// one of five action words and the hub's own body for it; this sends a fresh copy of exactly that, and main checks it all again.
// Each answer is rebuilt here: a status field by field, the sign-in address as https only, a refusal as a word the page has a
// sentence for. No path, header or address is ever taken from the page, and no secret is ever in an answer.
const SHARED_STATE_ID = /^[A-Za-z0-9_-]{1,128}$/
const SHARED_CODE = /^[\x21-\x7e]{1,512}$/
const SHARED_ERROR = /^[\x21-\x7e]{1,200}$/
const SHARED_CONTROL = /[\u0000-\u001f\u007f]/
const SHARED_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const SHARED_STATES = new Set(['unavailable', 'unreadable', 'disconnected', 'waiting', 'connected', 'needs_reconnect'])
const SHARED_REASONS = new Set([
  'bad_client', 'blocked', 'browser', 'busy', 'denied', 'expired', 'newer_file', 'no_bridge', 'no_client', 'no_keychain', 'no_lasting_signin',
  'no_wait', 'offline', 'other_account', 'refused', 'revoke_failed', 'stale', 'bad_request', 'connected', 'unavailable',
  'failed', 'not_found', 'not_paired', 'old_hub', 'too_many', 'unreachable',
])
const SHARED_FAILURES = new Set(['offline', 'drive_busy', 'storage_full', 'refused', 'upload_host', 'changed', 'mismatch', 'not_found', 'too_large', 'unreadable', 'not_a_document', 'gave_up', 'link'])
const SHARED_PAUSES = new Set(['offline', 'busy', 'storage_full', 'upload_host'])
const SHARED_PROJECTS_MAX = 200
const SHARED_ACTIONS = new Set(['status', 'connect', 'finish', 'disconnect', 'projects'])
const sharedName = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 200 && !SHARED_CONTROL.test(value) && value !== '@sessions' && value !== '@mesh' && value !== '@relay'
const sharedCount = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const sharedTime = (value) => typeof value === 'string' && SHARED_TIME.test(value)
const sharedLink = (value) => typeof value === 'string' && value.length <= 2048 && value.startsWith('https://') && !/[\u0000-\u0020\u007f]/.test(value)
const sharedFail = () => ({ ok: false, reason: 'failed' })

/** `[body]` (or `[]` for status) as the hub's own shape for `action`, copied; null for anything else. */
function sharedBody(action, rest) {
  if (action === 'status') return rest.length === 0 ? [] : null
  if (rest.length !== 1 || !isPlainObject(rest[0])) return null
  const given = rest[0]
  const keys = Object.keys(given).sort().join(',')
  if (action === 'connect' || action === 'disconnect') return keys === '' ? [{}] : null
  if (action === 'finish') {
    if (typeof given.state !== 'string' || !SHARED_STATE_ID.test(given.state)) return null
    if (keys === 'code,state') return typeof given.code === 'string' && SHARED_CODE.test(given.code) ? [{ state: given.state, code: given.code }] : null
    if (keys === 'error,state') return typeof given.error === 'string' && SHARED_ERROR.test(given.error) ? [{ state: given.state, error: given.error }] : null
    return null
  }
  if (action !== 'projects' || keys !== 'all,names' || typeof given.all !== 'boolean' || !Array.isArray(given.names) || given.names.length > SHARED_PROJECTS_MAX) return null
  const names = Array.from(given.names)
  return names.every(sharedName) ? [{ all: given.all, names }] : null
}

function sharedNames(value) {
  return Array.isArray(value) ? value.filter(sharedName).slice(0, SHARED_PROJECTS_MAX) : []
}

function sharedStatus(value) {
  const projects = isPlainObject(value.projects) ? value.projects : {}
  const counts = isPlainObject(value.counts) ? value.counts : {}
  const today = isPlainObject(value.today) ? value.today : {}
  const email = isPlainObject(value.account) && typeof value.account.email === 'string' && value.account.email.length >= 1 && value.account.email.length <= 320 && !SHARED_CONTROL.test(value.account.email) ? value.account.email : null
  const shown = { all: projects.all === true, names: sharedNames(projects.names) }
  if (Array.isArray(projects.open)) shown.open = sharedNames(projects.open)
  return {
    available: value.available === true,
    kind: 'google-drive',
    label: 'Google Drive',
    state: value.state,
    built_in: value.built_in === true,
    account: isPlainObject(value.account) ? { email } : null,
    folder: sharedLink(value.folder) ? value.folder : null,
    sign_in: isPlainObject(value.sign_in) && sharedTime(value.sign_in.expires_at) ? { expires_at: value.sign_in.expires_at } : null,
    problem: typeof value.problem === 'string' && SHARED_REASONS.has(value.problem) ? value.problem : (value.problem === null ? null : 'refused'),
    projects: shown,
    counts: { shared: sharedCount(counts.shared), waiting: sharedCount(counts.waiting), failed: sharedCount(counts.failed) },
    failures: Array.isArray(value.failures)
      ? value.failures.filter(isPlainObject).slice(0, 32).map((f) => ({ reason: SHARED_FAILURES.has(f.reason) ? f.reason : 'refused', count: sharedCount(f.count) }))
      : [],
    today: { files: sharedCount(today.files), bytes: sharedCount(today.bytes), files_limit: sharedCount(today.files_limit), bytes_limit: sharedCount(today.bytes_limit) },
    paused: isPlainObject(value.paused) && SHARED_PAUSES.has(value.paused.reason) && sharedTime(value.paused.until) ? { reason: value.paused.reason, until: value.paused.until } : null,
  }
}

function hubSharedAnswer(value) {
  if (!isPlainObject(value)) return sharedFail()
  // main saying it is not there carries no state; a hub's status that says its Drive is unavailable does
  if (value.available === false && typeof value.state !== 'string') return connectOff()
  if (value.ok === false) return { ok: false, reason: typeof value.reason === 'string' && SHARED_REASONS.has(value.reason) ? value.reason : 'failed' }
  if (value.ok === undefined) return typeof value.state === 'string' && SHARED_STATES.has(value.state) ? sharedStatus(value) : sharedFail()
  if (value.ok !== true) return sharedFail()
  if ('auth_url' in value || 'expires_at' in value) {
    return sharedLink(value.auth_url) && sharedTime(value.expires_at) ? { ok: true, auth_url: value.auth_url, expires_at: value.expires_at } : sharedFail()
  }
  if ('told_google' in value) {
    const told = { ok: true, told_google: value.told_google === true }
    return value.problem === 'revoke_failed' ? { ...told, problem: 'revoke_failed' } : told
  }
  return { ok: true }
}

// Settings slice 2: the six view preferences, each with the only values the page has for it; main checks them again
const VIEW_PREFERENCES = Object.freeze({
  theme: Object.freeze(['light', 'dark', 'system']),
  motion: Object.freeze(['full', 'calm']),
  sort: Object.freeze(['priority', 'newest', 'oldest']),
  later: Object.freeze([true, false]),
  groupPlans: Object.freeze([true, false]),
  copy: Object.freeze([true, false]),
})
/** A fresh copy of exactly the six, from exactly one plain object with exactly those keys, each on its list; else null. */
function viewPreferencesOf(args) {
  if (args.length !== 1 || !isPlainObject(args[0])) return null
  const given = args[0]
  const keys = Object.keys(given)
  if (keys.length !== Object.keys(VIEW_PREFERENCES).length || !keys.every((key) => Object.hasOwn(VIEW_PREFERENCES, key))) return null
  const out = {}
  for (const [key, allowed] of Object.entries(VIEW_PREFERENCES)) {
    if (!allowed.includes(given[key])) return null
    out[key] = given[key]
  }
  return out
}

contextBridge.exposeInMainWorld('agentInboxConnect', {
  view(...args) {
    if (args.length !== 0) return Promise.resolve(connectOff())
    return connectCall(connectView, 'agent-inbox:connect-view')
  },
  // { address, code, replace? }: a fresh object of exactly those, which main checks again
  connect(...args) {
    const given = args[0]
    if (args.length !== 1 || !isPlainObject(given) || typeof given.address !== 'string' || typeof given.code !== 'string' ||
        (given.replace !== undefined && typeof given.replace !== 'boolean')) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-connect', { address: given.address, code: given.code, replace: given.replace === true })
  },
  forget(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 64) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-forget', args[0])
  },
  // #617 PR 4b: { id, command }, exactly, as a fresh copy. '' removes the command; any other text
  // main checks, then shows in a native dialog, and saves only when the owner presses Save there.
  setDeskCommand(...args) {
    const given = args[0]
    if (args.length !== 1 || !isPlainObject(given)) return Promise.resolve(connectOff())
    const keys = Object.keys(given)
    if (keys.length !== 2 || !keys.includes('id') || !keys.includes('command') ||
        typeof given.id !== 'string' || given.id.length > 64 || typeof given.command !== 'string' || given.command.length > 4096) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-desk-command', { id: given.id, command: given.command })
  },
  // which view is on top: a hub's id, null for This Mac, or 'all' for the All view (#787; main checks the word)
  show(...args) {
    if (args.length !== 1 || (args[0] !== null && (typeof args[0] !== 'string' || args[0].length > 64))) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-show', args[0])
  },
  // #637: the connected hub's update, by its id: what it would be, and the one request that starts it.
  // The request names nothing else: the hub installs only the release its own controller verified.
  hubUpdate(...args) {
    if (!hubIdArgument(args)) return Promise.resolve(connectOff())
    return connectCall(hubUpdateView, 'agent-inbox:connect-hub-update', args[0])
  },
  updateHub(...args) {
    if (!hubIdArgument(args)) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-hub-update-start', args[0])
  },
  // Settings slice 2: the hub's Google Drive, by the hub's id: `(id, 'status')`, or `(id, action, body)` for the four POSTs
  hubShared(...args) {
    if (args.length < 2 || args.length > 3 || hubIdOf(args[0]) === null || typeof args[1] !== 'string' || !SHARED_ACTIONS.has(args[1])) return Promise.resolve(connectOff())
    const body = sharedBody(args[1], args.slice(2))
    if (body === null) return Promise.resolve(connectOff())
    return connectCall(hubSharedAnswer, 'agent-inbox:connect-hub-shared', args[0], args[1], ...body)
  },
  // Settings slice 2: this Mac's six view preferences, told to main so the hub's page can follow them
  setViewPreferences(...args) {
    const values = viewPreferencesOf(args)
    if (values === null) return Promise.resolve(connectOff())
    return connectCall(connectResult, 'agent-inbox:connect-view-preferences', values)
  },
  // Task 4.2: the friend's join choice: the connected hub's id, one of this Mac's projects and the hub's project;
  // main checks the hub and writes the join. Leave names one of this Mac's projects
  joinProject(...args) {
    if (args.length !== 3 || hubIdOf(args[0]) === null || joinNameOf(args[1]) === null || joinNameOf(args[2]) === null) return Promise.resolve(connectOff())
    return connectCall(joinResult, 'agent-inbox:connect-join-project', args[0], args[1], args[2])
  },
  leaveProject(...args) {
    if (args.length !== 1 || joinNameOf(args[0]) === null) return Promise.resolve(connectOff())
    return connectCall(joinResult, 'agent-inbox:connect-leave-project', args[0])
  },
  // the change message carries nothing: the page asks view() again
  onChange(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on('agent-inbox:connect-changed', listener)
    return () => ipcRenderer.removeListener('agent-inbox:connect-changed', listener)
  },
})

// Remote access through a relay (electron/relay-client.cjs, docs/relay.md). Main answers only this Mac's own
// page; each call sends its one channel with checked arguments, and each answer is rebuilt field by field.
// A connector key comes back once, from Create; nothing else ever carries one.
const RELAY_STATES = new Set(['off', 'connecting', 'online', 'retrying', 'not_added', 'not_active', 'replaced', 'key_unreadable'])
const RELAY_CONN = /^c_[0-9a-f]{32}$/
const RELAY_PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/
const RELAY_CONNECTOR_KEY = /^irk_[A-Za-z0-9_-]{43}$/
const RELAY_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u
const relayText = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max && !RELAY_UNSAFE.test(value)
const relayBad = () => ({ ok: false, reason: 'bad_request' })
const relayFailed = () => ({ ok: false, reason: 'failed' })

function relayOrigin(value) {
  if (typeof value !== 'string' || value.length > 300) return false
  try {
    const url = new URL(value)
    const loopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    return (url.protocol === 'https:' || loopback) && url.origin === value
  } catch {
    return false
  }
}

function relayView(value) {
  // a view that cannot be shown still says whether the relay is on, and where, so the page keeps Turn off
  const off = (reason) => ({
    available: false, reason, enabled: isPlainObject(value) && value.enabled === true, address: isPlainObject(value) && relayOrigin(value.address) ? value.address : null,
  })
  if (!isPlainObject(value)) return off('failed')
  if (value.available !== true) return off(wordOf(value.reason) ?? 'unavailable')
  const connections = Array.isArray(value.connections) && value.connections.length <= 10 ? value.connections : null
  const list = connections?.map((c) => (isPlainObject(c) && typeof c.id === 'string' && RELAY_CONN.test(c.id) && relayText(c.label, 1, 60) &&
    Number.isSafeInteger(c.keys) && c.keys >= 0 && c.keys <= 3 ? { id: c.id, label: c.label, keys: c.keys } : null))
  if (!list || list.includes(null) || !RELAY_STATES.has(value.state) || typeof value.enabled !== 'boolean' || !relayText(value.status, 0, 200) ||
      (value.address !== null && !relayOrigin(value.address)) || (value.key !== null && (typeof value.key !== 'string' || !RELAY_PUBLIC_KEY.test(value.key)))) {
    return off('failed')
  }
  return { available: true, address: value.address, enabled: value.enabled, state: value.state, status: value.status, key: value.key, added: value.added === true, connections: list }
}

function relayResult(value) {
  if (!isPlainObject(value)) return relayFailed()
  if (value.ok === true) return { ok: true }
  if (value.ok === false) return { ok: false, reason: wordOf(value.reason) ?? 'failed' }
  return value.available === false ? { ok: false, reason: 'unavailable' } : relayFailed()
}

function relayKeyResult(value) {
  if (!isPlainObject(value) || value.ok !== true) return relayResult(value)
  if (typeof value.key !== 'string' || !RELAY_CONNECTOR_KEY.test(value.key) || !relayText(value.label, 1, 60) || typeof value.url !== 'string' ||
      !value.url.endsWith('/mcp') || !relayOrigin(value.url.slice(0, -4))) return relayFailed()
  return { ok: true, key: value.key, url: value.url, label: value.label }
}

const relayCall = (rebuild, channel, ...args) => ipcRenderer.invoke(channel, ...args).then(rebuild, () => rebuild(undefined))

contextBridge.exposeInMainWorld('agentInboxRelay', {
  view(...args) {
    if (args.length !== 0) return Promise.resolve(relayView(null))
    return relayCall(relayView, 'agent-inbox:relay-view')
  },
  turnOn(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 300) return Promise.resolve(relayBad())
    return relayCall(relayResult, 'agent-inbox:relay-turn-on', args[0])
  },
  turnOff(...args) {
    return args.length === 0 ? relayCall(relayResult, 'agent-inbox:relay-turn-off') : Promise.resolve(relayBad())
  },
  createKey(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 200) return Promise.resolve(relayBad())
    return relayCall(relayKeyResult, 'agent-inbox:relay-create-key', args[0])
  },
  remove(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || !RELAY_CONN.test(args[0])) return Promise.resolve(relayBad())
    return relayCall(relayResult, 'agent-inbox:relay-remove', args[0])
  },
  // the change message carries nothing: the page asks view() again
  onChange(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on('agent-inbox:relay-changed', listener)
    return () => ipcRenderer.removeListener('agent-inbox:relay-changed', listener)
  },
})

function isByteCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

// installable implies downloadable, and installPermitted (#216) implies installable;
// a reason explains only a notify-only offer. A release this Mac can't run (#343) is
// only ever such an offer, still on `available`, with its reason. installWithheld
// (#465) explains only a download no installer was registered for.
const MAX_INSTALL_NOTICE_LENGTH = 400
const BLOCKED_REASONS = new Set(['apple-silicon', 'rosetta'])
const INSTALL_WITHHELD_REASONS = new Set(['unowned-viewer'])

function isOffer(available, status) {
  return (
    typeof available === 'object' &&
    available !== null &&
    typeof available.version === 'string' &&
    typeof available.tag === 'string' &&
    typeof available.releaseUrl === 'string' &&
    typeof available.downloadable === 'boolean' &&
    typeof available.installable === 'boolean' &&
    typeof available.installPermitted === 'boolean' &&
    (!available.installable || available.downloadable) &&
    (!available.installPermitted || available.installable) &&
    (available.reason === undefined || (
      typeof available.reason === 'string' &&
      !available.installable &&
      !available.downloadable
    )) &&
    (available.blocked === undefined || (
      BLOCKED_REASONS.has(available.blocked) &&
      status === 'available' &&
      typeof available.reason === 'string'
    )) &&
    (available.installWithheld === undefined || (
      INSTALL_WITHHELD_REASONS.has(available.installWithheld) &&
      available.downloadable &&
      !available.installable
    )) &&
    (!INSTALL_STATES.has(status) || available.installable) &&
    typeof available.target === 'object' &&
    available.target !== null &&
    typeof available.target.packageType === 'string' &&
    typeof available.target.installStrategy === 'string'
  )
}

function isUpdateState(value) {
  const available = value?.available
  const download = value?.download
  return Boolean(
    value &&
    typeof value === 'object' &&
    UPDATE_STATE_VALUES.has(value.status) &&
    typeof value.currentVersion === 'string' &&
    typeof value.automaticChecks === 'boolean' &&
    (value.checkedAt === null || typeof value.checkedAt === 'string') &&
    typeof value.message === 'string' &&
    (value.installNotice === undefined || (
      typeof value.installNotice === 'string' &&
      value.installNotice.length <= MAX_INSTALL_NOTICE_LENGTH
    )) &&
    (OFFERED_UPDATE_STATES.has(value.status)
      ? isOffer(available, value.status)
      : available === undefined) &&
    (DOWNLOAD_STATES.has(value.status)
      ? (
          typeof download === 'object' &&
          download !== null &&
          isByteCount(download.receivedBytes) &&
          isByteCount(download.totalBytes) &&
          download.totalBytes > 0 &&
          download.receivedBytes <= download.totalBytes
        )
      : download === undefined)
  )
}

async function invokeUpdateState(channel, ...args) {
  const state = await ipcRenderer.invoke(channel, ...args)
  if (!isUpdateState(state)) throw new TypeError('Invalid update state')
  return state
}

if (updatesAvailable) {
  contextBridge.exposeInMainWorld('agentInboxUpdates', {
    available: true,
    getState(...args) {
      if (args.length !== 0) return false
      return invokeUpdateState('agent-inbox:update-state')
    },
    check(...args) {
      if (args.length !== 0) return false
      return invokeUpdateState('agent-inbox:update-check')
    },
    setAutomatic(enabled) {
      if (typeof enabled !== 'boolean') return false
      return invokeUpdateState('agent-inbox:update-automatic', enabled)
    },
    download(...args) {
      if (args.length !== 0) return false
      return invokeUpdateState('agent-inbox:update-download')
    },
    cancelDownload(...args) {
      if (args.length !== 0) return false
      return invokeUpdateState('agent-inbox:update-download-cancel')
    },
    install(...args) {
      if (args.length !== 0) return false
      return invokeUpdateState('agent-inbox:update-install')
    },
    // Quits and reopens the app so a fresh window can install (#216); macOS only.
    restart(...args) {
      if (args.length !== 0) return false
      return ipcRenderer.invoke('agent-inbox:update-restart').then((restarting) => restarting === true)
    },
    openRelease(...args) {
      if (args.length !== 0) return false
      return ipcRenderer.invoke('agent-inbox:update-open-release').then((opened) => opened === true)
    },
    onState(callback) {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, state) => {
        if (isUpdateState(state)) callback(state)
      }
      ipcRenderer.on('agent-inbox:update-state-changed', listener)
      return () => ipcRenderer.removeListener('agent-inbox:update-state-changed', listener)
    },
    // as onToggleSettings: the callback hears whether another Mac's Inbox was on top (#617)
    onOpenUpdates(callback) {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, fromHub) => callback(fromHub === true)
      ipcRenderer.on('agent-inbox:open-updates', listener)
      return () => ipcRenderer.removeListener('agent-inbox:open-updates', listener)
    },
  })
}

// ── #617 PR 2d: Settings → Other devices (sharing this Inbox with your other Macs) ──
// Main owns the hub's remote-entry controller; the page names a device id, a digest it was shown
// or a boolean, nothing else. Every answer is rebuilt here field by field, and an answer with a
// field of the wrong shape is refused whole: a login, a secret hash, the owner token or a code's
// id never reaches the page, whatever main sends. The pairing code does: the owner reads it off
// the screen.
const REMOTE_WORD = /^[a-z_]{1,40}(:[a-z_]{1,40})?$/
const REMOTE_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const REMOTE_DEVICE_ID = /^[0-9a-f]{16}$/
const REMOTE_DIGEST = /^[0-9a-f]{64}$/
const REMOTE_CODE = /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/
const REMOTE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
const REMOTE_REMOVAL_HINT = 'tailscale serve --https=443 off'
const REMOTE_UNAVAILABLE = new Set(['unsupported', 'unowned'])
const REMOTE_STEPS = new Set(['file', 'self', 'serve'])
const REMOTE_COUNTS = ['devicesRemoved', 'droppedEntries', 'removed']
const isRemoteWord = (value) => typeof value === 'string' && REMOTE_WORD.test(value)
const isRemoteCount = (value) => Number.isSafeInteger(value) && value >= 0
const isRemotePort = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535
const isRemoteTime = (value) => typeof value === 'string' && REMOTE_TIME.test(value) && !Number.isNaN(Date.parse(value))
const remoteOr = (value, check) => (value === null ? true : check(value))

function remoteUnavailable(value) {
  return REMOTE_UNAVAILABLE.has(value.reason) ? { available: false, reason: value.reason } : { available: false }
}

const isRemoteLabel = (value) => typeof value === 'string' && Array.from(value).length >= 1 && Array.from(value).length <= 40

function remoteDevice(value) {
  if (!isPlainObject(value) || typeof value.id !== 'string' || !REMOTE_DEVICE_ID.test(value.id) || !isRemoteLabel(value.label)) return null
  // a date that is not a real one is no date: one bad field of one Mac never costs the panel
  return { id: value.id, label: value.label, pairedAt: isRemoteTime(value.pairedAt) ? value.pairedAt : null }
}

// #701: a guest, with the account the owner typed for it and its projects, never one starting `@`
// counted in characters, as main and the hub count a name, never in UTF-16 units
const isRemoteDisplayName = (value) => typeof value === 'string' && Array.from(value).length >= 1 && Array.from(value).length <= 40
const isRemoteName = (value) => typeof value === 'string' && value.length >= 1 && Array.from(value).length <= 254
function remoteGuest(value) {
  const device = remoteDevice(value)
  if (device === null || !isRemoteName(value.account) || !Array.isArray(value.projects) || value.projects.length > 256) return null
  if (!value.projects.every((name) => isRemoteName(name) && !name.startsWith('@'))) return null
  // shared project: the name the owner gave it (1 to 40 characters, or none) and the projects its agents may work in
  // one it cannot read is dropped, never the guest
  const name = isRemoteDisplayName(value.name) ? value.name : null
  const agents = Array.isArray(value.agents) && value.agents.length <= 256 && value.agents.every((entry) => isRemoteName(entry) && !entry.startsWith('@')) ? value.agents : []
  return { ...device, account: value.account, projects: [...value.projects], name, agents: [...agents] }
}

const isRemoteLabels = (value) => Array.isArray(value) && value.length <= 16 && value.every(isRemoteLabel)

// #701: a guest named in a change; one it cannot read is left out, never the view
function remoteGuestFacts(value) {
  return (Array.isArray(value) ? value.slice(0, 64) : []).flatMap((fact) => {
    if (!isPlainObject(fact) || !isRemoteLabel(fact.label) || !isRemoteName(fact.account) || !Array.isArray(fact.projects) || fact.projects.length > 256) return []
    if (!fact.projects.every((name) => isRemoteName(name) && !name.startsWith('@'))) return []
    const agents = Array.isArray(fact.agents) && fact.agents.length <= 256 && fact.agents.every((name) => isRemoteName(name) && !name.startsWith('@')) ? [...fact.agents] : []
    return [{ label: fact.label, account: fact.account, projects: [...fact.projects], agents }]
  })
}

// what changed outside the app: labels, booleans, counts and guests' grants only
function remoteChanges(value) {
  if (!isPlainObject(value)) return null
  const flags = ['unknown', 'missing', 'unreadable', 'address', 'account', 'port']
  if (!flags.every((key) => typeof value[key] === 'boolean') || !remoteOr(value.switched, (w) => w === 'on' || w === 'off')) return null
  if (![value.added, value.removed, value.keyChanged].every(isRemoteLabels)) return null
  if (!isRemoteCount(value.unreadableAdded) || !isRemoteCount(value.unreadableRemoved)) return null
  const out = { switched: value.switched }
  for (const key of flags) out[key] = value[key]
  return {
    ...out, added: [...value.added], removed: [...value.removed], keyChanged: [...value.keyChanged],
    unreadableAdded: value.unreadableAdded, unreadableRemoved: value.unreadableRemoved,
    guestsAdded: remoteGuestFacts(value.guestsAdded), guestsRemoved: remoteGuestFacts(value.guestsRemoved), guestsChanged: remoteGuestFacts(value.guestsChanged),
  }
}

function remoteRefusal(value) {
  if (!isPlainObject(value) || !isRemoteWord(value.reason) || !remoteOr(value.step, (s) => REMOTE_STEPS.has(s))) return null
  if (!remoteOr(value.devices, isRemoteCount) || !Number.isSafeInteger(value.at)) return null
  return { reason: value.reason, step: value.step, devices: value.devices, at: value.at }
}

function remoteView(value) {
  if (!isPlainObject(value)) return null
  if (value.available === false) return remoteUnavailable(value)
  if (value.available !== true) return null
  const {
    enabled, host, port, devices, guests, ownerName, unreadableDevices, problem, flag, digest, wanted, stopped, resume, needsOwner, stateSaved, serve, removalHint, command, loginItem,
    listening, listenError, changes, refusal, inboxUnreachable,
  } = value
  if (typeof enabled !== 'boolean' || typeof flag !== 'boolean' || typeof wanted !== 'boolean' || typeof listening !== 'boolean') return null
  if (!remoteOr(host, (h) => typeof h === 'string' && h.length <= 253 && REMOTE_HOST.test(h)) || !isRemotePort(port)) return null
  if (!Array.isArray(devices) || devices.length > 16 || !isRemoteCount(unreadableDevices) || unreadableDevices > 16) return null
  const listed = devices.map(remoteDevice)
  if (listed.includes(null)) return null
  // a guest it cannot read is left out, never the whole view: the owner keeps the switch and Remove
  const guested = (Array.isArray(guests) ? guests.slice(0, 64) : []).map(remoteGuest).filter((guest) => guest !== null)
  if (!remoteOr(problem, isRemoteWord) || !remoteOr(digest, (d) => typeof d === 'string' && REMOTE_DIGEST.test(d))) return null
  if (!remoteOr(stopped, (s) => isPlainObject(s) && isRemoteWord(s.reason) && typeof s.willResume === 'boolean')) return null
  if (!remoteOr(resume, (r) => isPlainObject(r) && isRemoteWord(r.waiting) && remoteOr(r.nextAt, Number.isSafeInteger))) return null
  if (!remoteOr(needsOwner, (n) => n === 'identity_changed') || !remoteOr(stateSaved, (s) => typeof s === 'boolean')) return null
  if (!remoteOr(serve, (s) => isPlainObject(s) && (s.ok === true || (s.ok === false && remoteOr(s.reason, isRemoteWord))))) return null
  if (!remoteOr(removalHint, (h) => h === REMOTE_REMOVAL_HINT) || command !== `tailscale serve --bg ${port}`) return null
  if (!isPlainObject(loginItem) || typeof loginItem.available !== 'boolean' || typeof loginItem.openAtLogin !== 'boolean' || typeof loginItem.needsApproval !== 'boolean') return null
  if (!remoteOr(listenError, (w) => w === 'port_in_use' || w === 'cannot_listen') || typeof inboxUnreachable !== 'boolean') return null
  const changed = changes === null ? null : remoteChanges(changes)
  const refused = refusal === null ? null : remoteRefusal(refusal)
  if ((changes !== null && changed === null) || (refusal !== null && refused === null)) return null
  return {
    available: true, enabled, host, port, devices: listed, guests: guested, ownerName: isRemoteDisplayName(ownerName) ? ownerName : null, unreadableDevices, problem, flag, digest, wanted,
    stopped: stopped && { reason: stopped.reason, willResume: stopped.willResume },
    resume: resume && { waiting: resume.waiting, nextAt: resume.nextAt },
    needsOwner, stateSaved,
    serve: serve && (serve.ok ? { ok: true } : { ok: false, reason: serve.reason }),
    removalHint, command,
    loginItem: { available: loginItem.available, openAtLogin: loginItem.openAtLogin, needsApproval: loginItem.needsApproval },
    listening, listenError, changes: changed, refusal: refused, inboxUnreachable,
  }
}

const remoteFailed = () => ({ ok: false, reason: 'failed' })

function remoteResult(value) {
  if (!isPlainObject(value)) return remoteFailed()
  if (value.available === false) return remoteUnavailable(value)
  if (typeof value.ok !== 'boolean') return remoteFailed()
  if (!value.ok) {
    if (!isRemoteWord(value.reason)) return remoteFailed()
    const out = { ok: false, reason: value.reason }
    if (REMOTE_STEPS.has(value.step)) out.step = value.step
    if ('rose' in value && remoteOr(value.rose, isRemoteWord)) out.rose = value.rose
    if (isRemoteCount(value.devices)) out.devices = value.devices
    if (isRemoteCount(value.count)) out.count = value.count
    return out
  }
  const out = { ok: true }
  if (typeof value.voidedCode === 'boolean') out.voidedCode = value.voidedCode
  for (const field of REMOTE_COUNTS) if (isRemoteCount(value[field])) out[field] = value[field]
  if (typeof value.openAtLogin === 'boolean') out.openAtLogin = value.openAtLogin
  if (typeof value.listening === 'boolean') out.listening = value.listening
  if ('code' in value || 'expiresAt' in value) {
    if (typeof value.code !== 'string' || !REMOTE_CODE.test(value.code) || !isRemoteTime(value.expiresAt)) return remoteFailed()
    out.code = value.code
    out.expiresAt = value.expiresAt
  }
  return out
}

const remoteInvalid = () => Promise.resolve({ ok: false, reason: 'invalid' })
const remoteCall = (channel, ...args) => ipcRenderer.invoke(channel, ...args).then(remoteResult, remoteFailed)
let remoteChange = null

contextBridge.exposeInMainWorld('agentInboxRemoteEntry', {
  get(...args) {
    if (args.length !== 0) return Promise.resolve({ available: false, reason: 'invalid' })
    return ipcRenderer.invoke('agent-inbox:remote-entry').then(
      (value) => remoteView(value) ?? { available: false, reason: 'failed' },
      () => ({ available: false, reason: 'failed' }),
    )
  },
  turnOn(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-turn-on') : remoteInvalid()
  },
  turnOff(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-turn-off') : remoteInvalid()
  },
  removeDevice(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || !REMOTE_DEVICE_ID.test(args[0])) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-remove-device', args[0])
  },
  clearUnreadable(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-clear-unreadable') : remoteInvalid()
  },
  repairPermissions(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-repair') : remoteInvalid()
  },
  // the digest get() answered with, for exactly what the page showed
  acknowledge(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || !REMOTE_DIGEST.test(args[0])) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-acknowledge', args[0])
  },
  test(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-test') : remoteInvalid()
  },
  addDevice(...args) {
    if (args.length !== 0) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-add-device').then((result) => (result.ok && !result.code ? remoteFailed() : result))
  },
  setOpenAtLogin(...args) {
    if (args.length !== 1 || typeof args[0] !== 'boolean') return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-open-at-login', args[0])
  },
  // switching on that removes the paired Macs, after the owner agreed on the page
  turnOnRemovingDevices(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-turn-on-remove-devices') : remoteInvalid()
  },
  // Settings opened: main reads Serve again for the removal hint
  recheck(...args) {
    return args.length === 0 ? remoteCall('agent-inbox:remote-entry-recheck') : remoteInvalid()
  },
  // #701: a guest code for this account and these projects
  addGuest(...args) {
    if (args.length !== 2 || !isRemoteName(args[0]) || !Array.isArray(args[1]) || !args[1].every(isRemoteName)) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-add-guest', args[0], [...args[1]]).then((result) => (result.ok && !result.code ? remoteFailed() : result))
  },
  // #701: what one guest sees, a list (empty sees nothing)
  setGuestProjects(...args) {
    if (args.length !== 2 || typeof args[0] !== 'string' || !REMOTE_DEVICE_ID.test(args[0]) || !Array.isArray(args[1]) || !args[1].every(isRemoteName)) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-set-guest-projects', args[0], [...args[1]])
  },
  // shared project: the name the owner gives a guest ('' clears it), the owner's own, and a guest's per-project agent switch
  setGuestName(...args) {
    if (args.length !== 2 || typeof args[0] !== 'string' || !REMOTE_DEVICE_ID.test(args[0]) || typeof args[1] !== 'string' || Array.from(args[1]).length > 254) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-set-guest-name', args[0], args[1])
  },
  setOwnerName(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || Array.from(args[0]).length > 254) return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-set-owner-name', args[0])
  },
  setGuestAgents(...args) {
    if (args.length !== 3 || typeof args[0] !== 'string' || !REMOTE_DEVICE_ID.test(args[0]) || !isRemoteName(args[1]) || args[1].startsWith('@') || typeof args[2] !== 'boolean') return remoteInvalid()
    return remoteCall('agent-inbox:remote-entry-set-guest-agents', args[0], args[1], args[2])
  },
  // one listener at a time, called with nothing; null removes it
  onChange(...args) {
    if (args.length !== 1 || (args[0] !== null && typeof args[0] !== 'function')) return false
    if (remoteChange) ipcRenderer.removeListener('agent-inbox:remote-entry-changed', remoteChange)
    remoteChange = null
    const listener = args[0]
    if (listener) {
      remoteChange = () => listener()
      ipcRenderer.on('agent-inbox:remote-entry-changed', remoteChange)
    }
    return true
  },
})
