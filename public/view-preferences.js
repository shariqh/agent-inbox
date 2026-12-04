// This Mac's six view preferences, set once per Mac (Settings slice 2, decision 3).
//
// Appearance, Motion, Order, the Later section, plan grouping and copy-on-select are set in This Mac's Settings.
// This Mac's own page reports them to main (`agentInboxConnect.setViewPreferences`, electron/setup-preload.cjs)
// when it starts and after each change; main keeps them in memory. The page another Mac shows reads them
// (`agentInboxDesk.preferences`, and `onPreferences` when one changes; electron/remote-preload.cjs) and applies
// them as the Settings handlers do. It never writes them back: that page has no bridge to set them. A page with
// neither bridge (a browser, an older app) keeps its own. Every value is checked against its list here again.
import { THEME_PREFERENCES } from './theme.js'
import { ASK_SORT_OPTIONS } from './rowview.js'

const LISTS = Object.freeze({
  theme: THEME_PREFERENCES,
  motion: Object.freeze(['full', 'calm']),
  sort: Object.freeze(ASK_SORT_OPTIONS.map((option) => option.value)),
  later: Object.freeze([true, false]),
  groupPlans: Object.freeze([true, false]),
  copy: Object.freeze([true, false]),
})

/** The six, rebuilt, each on its list; null if any is not. */
function checked(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const out = {}
  for (const [key, allowed] of Object.entries(LISTS)) {
    if (!allowed.includes(value[key])) return null
    out[key] = value[key]
  }
  return out
}

function member(get, name) {
  try {
    const api = get()
    return api && typeof api[name] === 'function' ? api : null
  } catch {
    return null
  }
}

/**
 * `read()` answers this page's six; `apply(values)` makes this page follow This Mac's. Reports once now on This
 * Mac's page, and reads once now and on each change on the page another Mac shows.
 */
export function installViewPreferences({
  connect = () => globalThis.agentInboxConnect,
  desk = () => globalThis.agentInboxDesk,
  read,
  apply,
}) {
  function report() {
    const api = member(connect, 'setViewPreferences')
    if (api === null) return
    let values = null
    try {
      values = checked(read())
    } catch {
      values = null
    }
    if (values === null) return
    try {
      Promise.resolve(api.setViewPreferences(values)).catch(() => {})
    } catch {
      // main hears at the next change
    }
  }

  function follow(value) {
    const values = checked(value)
    if (values === null) return
    try {
      apply(values)
    } catch {
      // this page keeps what it had
    }
  }

  const reader = member(desk, 'preferences')
  if (reader !== null) {
    try {
      Promise.resolve(reader.preferences()).then(follow, () => {})
    } catch {
      // this page keeps its own
    }
    if (typeof reader.onPreferences === 'function') {
      try {
        reader.onPreferences(follow)
      } catch {
        // no change messages: the first answer stands
      }
    }
  }
  report()
  return { report }
}
