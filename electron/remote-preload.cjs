'use strict'
// The ONLY preload of the hub view (#617, PR 3b): the page there comes from another Mac, so it
// gets one object, `agentInboxDesk`, and nothing else of this app. #634: `filesAvailable` and
// `openFile`, for a card's file opened as a copy on this Mac. The shared location's browser sign-in:
// `signInBegin`, `signInOpen` and `signInCancel`, so the browser opens on this Mac. Settings slice 2:
// `openSettings`, for This Mac's Settings, and `preferences` / `onPreferences`, this Mac's six view
// preferences, read only; they are also seeded into the page's storage before its scripts run. It runs sandboxed and requires
// nothing but `electron`. Every answer is rebuilt field by field from what main sends, so an
// unexpected field never crosses. Main answers only this view's top frame on the hub's origin (or
// the offline file), checked on every call (electron/hub-view.cjs, registerHubIpc).
const { contextBridge, ipcRenderer } = require('electron')

const STATES = new Set(['online', 'retrying', 'refused'])
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
// #617 PR 4b: Open desk. The session ids a page may name (electron/desk-open.cjs SESSION), and the
// fixed words a refusal may carry back; anything else main answers reads as `failed`.
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
const DESK_REASONS = new Set([
  'unavailable', 'bad_request', 'no_gesture', 'busy', 'no_command', 'unreachable', 'not_found', 'no_desk', 'not_on_hub', 'failed', 'terminal_failed',
])
const BAD_REQUEST = Object.freeze({ ok: false, reason: 'bad_request' })
// #634: a card's file. The entity ids a page may name (electron/hub-files.cjs ENTITY_ID), and the
// fixed words main may answer; main checks the path itself
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const FILE_REASONS = new Set([
  'unavailable', 'bad_request', 'no_gesture', 'busy', 'unreachable', 'old_hub', 'refused',
  'not_linked', 'not_a_document', 'too_large', 'not_found', 'unreadable', 'failed', 'open_failed',
])

// The shared location's browser sign-in (electron/sign-in.cjs), as on This Mac's window: the page passes on only a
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

const text = (value, max) => typeof value === 'string' && value.length >= 1 && Array.from(value).length <= max && !CONTROL.test(value)

// Settings slice 2: This Mac's Settings, asked for from the hub's page. The fixed words main may answer.
const SETTINGS_REASONS = new Set(['unavailable', 'bad_request', 'no_gesture', 'failed'])
function settingsOf(value) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (value.ok === true) return { ok: true }
    if (value.ok === false && SETTINGS_REASONS.has(value.reason)) return { ok: false, reason: value.reason }
  }
  return { ok: false, reason: 'failed' }
}

// Settings slice 2: this Mac's six view preferences, each with the only values the page has for it, and the key
// the page keeps each under (public/theme.js, public/motion.js, public/app.js, public/copy-on-select.js)
const VIEW_PREFERENCES = Object.freeze({
  theme: Object.freeze(['light', 'dark', 'system']),
  motion: Object.freeze(['full', 'calm']),
  sort: Object.freeze(['priority', 'newest', 'oldest']),
  later: Object.freeze([true, false]),
  groupPlans: Object.freeze([true, false]),
  copy: Object.freeze([true, false]),
})
const PREFERENCE_KEYS = Object.freeze({
  theme: 'agent-inbox-theme',
  motion: 'agent-inbox-motion',
  sort: 'agent-inbox-default-sort',
  later: 'agent-inbox-later-section',
  groupPlans: 'agent-inbox-group-plans',
  copy: 'agent-inbox-copy-on-select',
})
/** The six rebuilt from main's answer, each on its list; null if any is not. */
function preferencesOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const out = {}
  for (const [key, allowed] of Object.entries(VIEW_PREFERENCES)) {
    if (!allowed.includes(value[key])) return null
    out[key] = value[key]
  }
  return out
}
const askPreferences = () => ipcRenderer.invoke('agent-inbox:desk-preferences').then(preferencesOf, () => null)

// Before the page's own scripts run, so its first paint already has this Mac's appearance: main answers only the
// hub's own page, and only once the local page has reported. The values are written in the page's own formats.
try {
  const seed = preferencesOf(ipcRenderer.sendSync('agent-inbox:desk-preferences-seed'))
  const storage = seed !== null && typeof window === 'object' && window !== null ? window.localStorage : null
  if (storage) {
    for (const [key, name] of Object.entries(PREFERENCE_KEYS)) storage.setItem(name, String(seed[key]))
  }
} catch {
  // the page reads its own storage, and asks again through `preferences`
}

/** `{ mode: 'hub', label, state, version }` from main's answer, or null. */
function connectionOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.mode !== 'hub' || !STATES.has(value.state)) return null
  return {
    mode: 'hub',
    label: text(value.label, 40) ? value.label : '',
    state: value.state,
    version: text(value.version, 64) ? value.version : null,
  }
}

const ask = () => ipcRenderer.invoke('agent-inbox:desk-connection').then(connectionOf, () => null)

/** The session from exactly one plain object with exactly the key `session`, a session id; else null. */
function deskSession(args) {
  if (args.length !== 1) return null
  const given = args[0]
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return null
  const keys = Object.keys(given)
  if (keys.length !== 1 || keys[0] !== 'session') return null
  return typeof given.session === 'string' && SESSION.test(given.session) ? given.session : null
}

/** `{ kind, id, path }` from exactly one plain object with exactly those keys: item or row, an entity id, a path of 1 to 4,096 characters with no control character; else null. */
function fileRequest(args) {
  if (args.length !== 1) return null
  const given = args[0]
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return null
  if (Object.keys(given).sort().join(',') !== 'id,kind,path') return null
  const { kind, id, path } = given
  if ((kind !== 'item' && kind !== 'row') || typeof id !== 'string' || !ENTITY_ID.test(id)) return null
  return typeof path === 'string' && path.length >= 1 && path.length <= 4096 && !CONTROL.test(path) ? { kind, id, path } : null
}

/** `{ ok: true, notice? }` or `{ ok: false, reason }` with a fixed word, from main's answer; nothing else crosses. */
function openOf(value) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (value.ok === true) return text(value.notice, 200) ? { ok: true, notice: value.notice } : { ok: true }
    if (value.ok === false && DESK_REASONS.has(value.reason)) return { ok: false, reason: value.reason }
  }
  return { ok: false, reason: 'failed' }
}

contextBridge.exposeInMainWorld('agentInboxDesk', {
  // #617 PR 4b: whether Open desk may show here; main says yes only on the hub's own page, on macOS,
  // with an Open desk command saved on this Mac
  available(...args) {
    if (args.length !== 0) return Promise.resolve({ open: false })
    return ipcRenderer.invoke('agent-inbox:desk-available').then(
      (value) => ({ open: value !== null && typeof value === 'object' && value.open === true }),
      () => ({ open: false }),
    )
  },
  // #617 PR 4b: { session } and nothing else, sent as a fresh copy; main finds the desk itself
  open(...args) {
    const session = deskSession(args)
    if (session === null) return Promise.resolve({ ...BAD_REQUEST })
    return ipcRenderer.invoke('agent-inbox:desk-open', { session }).then(openOf, () => ({ ok: false, reason: 'failed' }))
  },
  // #634: whether a card's file may open here as a copy; main says yes only on the hub's own page, on macOS
  filesAvailable(...args) {
    if (args.length !== 0) return Promise.resolve({ files: false })
    return ipcRenderer.invoke('agent-inbox:desk-files-available').then(
      (value) => ({ files: value !== null && typeof value === 'object' && value.files === true }),
      () => ({ files: false }),
    )
  },
  // #634: { kind, id, path } and nothing else, sent as a fresh copy; main fetches the file from the hub itself
  openFile(...args) {
    const request = fileRequest(args)
    if (request === null) return Promise.resolve({ ...BAD_REQUEST })
    return ipcRenderer.invoke('agent-inbox:desk-open-file', request).then(
      (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) && value.ok === true ? { ok: true }
        : value !== null && typeof value === 'object' && value.ok === false && FILE_REASONS.has(value.reason) ? { ok: false, reason: value.reason }
          : { ok: false, reason: 'failed' }),
      () => ({ ok: false, reason: 'failed' }),
    )
  },
  // the shared location's browser sign-in: begin needs a fresh press on this page, as Open desk does
  signInBegin(...args) {
    if (args.length !== 0) return Promise.resolve(false)
    return ipcRenderer.invoke('agent-inbox:desk-sign-in-begin').then((value) => value === true, () => false)
  },
  signInOpen(...args) {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > SIGN_IN_URL_MAX) return Promise.resolve({ ...SIGN_IN_BAD_URL })
    return ipcRenderer.invoke('agent-inbox:desk-sign-in-open', args[0]).then(signInAnswer, () => ({ ...SIGN_IN_BAD_URL }))
  },
  signInCancel(...args) {
    if (args.length !== 0) return Promise.resolve(null)
    return ipcRenderer.invoke('agent-inbox:desk-sign-in-cancel').then(() => null, () => null)
  },
  connection(...args) {
    if (args.length !== 0) return Promise.resolve(null)
    return ask()
  },
  // the change message carries nothing: each change asks main again, through the checked channel
  onConnection(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => {
      ask().then((value) => {
        if (value === null) return
        try {
          callback(value)
        } catch {
          // the page's own error
        }
      })
    }
    ipcRenderer.on('agent-inbox:desk-changed', listener)
    return () => ipcRenderer.removeListener('agent-inbox:desk-changed', listener)
  },
  // Settings slice 2: This Mac's Settings come forward; main takes it only from the hub's own page, on top, after a press
  openSettings(...args) {
    if (args.length !== 0) return Promise.resolve({ ...BAD_REQUEST })
    return ipcRenderer.invoke('agent-inbox:desk-open-settings').then(settingsOf, () => ({ ok: false, reason: 'failed' }))
  },
  // Settings slice 2: this Mac's six view preferences, or null; read only, there is no way to set them from here
  preferences(...args) {
    if (args.length !== 0) return Promise.resolve(null)
    return askPreferences()
  },
  // the change message carries nothing: each change asks main again
  onPreferences(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = () => {
      askPreferences().then((value) => {
        if (value === null) return
        try {
          callback(value)
        } catch {
          // the page's own error
        }
      })
    }
    ipcRenderer.on('agent-inbox:desk-preferences-changed', listener)
    return () => ipcRenderer.removeListener('agent-inbox:desk-preferences-changed', listener)
  },
  // main takes it only from the offline file
  retry(...args) {
    if (args.length !== 0) return Promise.resolve({ ok: false })
    return ipcRenderer.invoke('agent-inbox:desk-retry').then((value) => ({ ok: value !== null && typeof value === 'object' && value.ok === true }), () => ({ ok: false }))
  },
})
