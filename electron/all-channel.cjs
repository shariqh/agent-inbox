'use strict'
// #787 All view: main's channel to the hub for the in-process viewer. The viewer names a route from the
// fixed table below (method and path with `:param` segments) and its parameters; main fills the path,
// checks every value, and sends the request through the connection's hub fetch only. The viewer never
// names an address, a header or a raw path, and never sees the device secret.
//
// Release 1 reads Home, Plans and Find's history: 14 reads and the 19 writes their cards make. Each route
// carries the first hub release that serves it as the viewer needs it (its floor); a hub below a route's
// floor is `needs_update` for that route. Every route is on the hub's own REMOTE_ROUTES
// (src/viewer-remote.ts), checked in test/all-channel-table.test.ts.

const FLOOR = '2.12.0'
// GET /api/boards/tags and /api/boards/plans arrived in 2.25.2
const PLANS_FLOOR = '2.25.2'
const RELEASE_FLOOR = PLANS_FLOOR

const PARAM = /^[A-Za-z0-9._:-]{1,200}$/
const QUERY_RULES = Object.freeze({
  ids: (value) => /^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,49}$/.test(value),
  since_ms: (value) => /^\d{1,15}$/.test(value),
  project: (value) => value.length >= 1 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value),
})

const route = (method, path, floor = FLOOR, query = []) => Object.freeze({ key: `${method} ${path}`, method, path, floor, query: Object.freeze(query) })

const ALL_ROUTES = Object.freeze([
  route('GET', '/api/items'),
  route('GET', '/api/items/history'),
  route('GET', '/api/boards'),
  route('GET', '/api/boards/tags', PLANS_FLOOR),
  route('GET', '/api/boards/plans', PLANS_FLOOR, ['ids']),
  route('GET', '/api/boards/archived'),
  route('GET', '/api/boards/archived/summary'),
  route('GET', '/api/boards/archived/plans', FLOOR, ['ids']),
  route('GET', '/api/activity'),
  route('GET', '/api/activity/history', FLOOR, ['since_ms', 'project']),
  route('GET', '/api/links'),
  route('GET', '/api/issues'),
  route('GET', '/api/messages'),
  route('GET', '/api/projects/closed'),
  ...['resolve', 'acknowledge', 'dismiss', 'annotate', 'reply', 'snooze', 'stop-waiting', 'later'].map((action) => route('POST', `/api/items/:id/${action}`)),
  route('POST', '/api/boards/:id/archive'),
  route('POST', '/api/boards/:id/unarchive'),
  ...['annotate', 'snooze', 'stop-waiting', 'later', 'handled'].map((action) => route('POST', `/api/boards/:id/rows/:rowId/${action}`)),
  route('POST', '/api/projects/close'),
  route('POST', '/api/projects/reopen'),
  route('POST', '/api/sessions/:session/messages'),
  route('POST', '/api/messages/:id/withdraw'),
])
const BY_KEY = new Map(ALL_ROUTES.map((entry) => [entry.key, entry]))

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownKeys = (value) => (value === undefined ? [] : isPlainObject(value) ? Object.keys(value) : null)
// a value safe in a query string; the comma between ids stays as the hub's own page sends it
const queryValue = (value) => encodeURIComponent(value).replace(/%2C/g, ',')

/** The table's entry for `key`, or null. */
function entryFor(key) {
  return typeof key === 'string' ? BY_KEY.get(key) ?? null : null
}

/**
 * The hub-relative path for route `key` with its `:params` filled and its query appended, or null when
 * the key is not in the table, a parameter is missing, extra or not PARAM, or a query is not the route's
 * or breaks its rule.
 */
function routeFor(key, params, query) {
  const entry = entryFor(key)
  if (entry === null) return null
  const paramKeys = ownKeys(params)
  const queryKeys = ownKeys(query)
  if (paramKeys === null || queryKeys === null) return null
  const names = entry.path.split('/').filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1))
  if (paramKeys.length !== names.length || !paramKeys.every((name) => names.includes(name))) return null
  let path = entry.path
  for (const name of names) {
    const value = params[name]
    if (typeof value !== 'string' || !PARAM.test(value)) return null
    path = path.replace(`:${name}`, value)
  }
  if (!queryKeys.every((name) => entry.query.includes(name))) return null
  const parts = []
  for (const name of entry.query) {
    if (!queryKeys.includes(name)) continue
    const value = query[name]
    if (typeof value !== 'string' || !QUERY_RULES[name](value)) return null
    parts.push(`${name}=${queryValue(value)}`)
  }
  return { path: parts.length === 0 ? path : `${path}?${parts.join('&')}` }
}

module.exports = {
  ALL_ROUTES,
  RELEASE_FLOOR,
  routeFor,
}
