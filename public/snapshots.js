const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const strings = (value, keys) => record(value) && keys.every((key) => typeof value[key] === 'string')
const counts = (value, keys) => record(value) && keys.every((key) => Number.isInteger(value[key]) && value[key] >= 0)
const item = (value) => strings(value, ['id', 'title', 'project', 'agent', 'kind', 'status'])
const group = (value) => strings(value, ['project']) && Array.isArray(value.items) && value.items.every(item)
// Issue #184: what a page omitted from closed history. Absent means complete.
const closedHistory = (value) => value === undefined || (counts(value, ['total', 'loaded'])
  && (value.before === null || typeof value.before === 'string')
  && Array.isArray(value.older)
  && value.older.every((older) => strings(older, ['project', 'agent']) && counts(older, ['items', 'outcomes'])
    && (older.latest === undefined || older.latest === null || typeof older.latest === 'string')))
const items = (value) => record(value)
  && Array.isArray(value.needsYou) && value.needsYou.every(group)
  && Array.isArray(value.notes) && value.notes.every(group)
  && Array.isArray(value.done) && value.done.every(item)
  && closedHistory(value.history)
const history = (value) => record(value) && Array.isArray(value.done) && value.done.every(item)
const boards = (value) => Array.isArray(value) && value.every((board) =>
  strings(board, ['id', 'title', 'project', 'agent'])
  && Array.isArray(board.rows) && board.rows.every((row) => strings(row, ['id', 'label', 'status']))
  && record(board.progress) && ['done', 'countable', 'fraction'].every((key) => Number.isFinite(board.progress[key])))
// Slow links, step 2: each active plan's id and tag, and the plans a page asked for by id, each
// with the tag of its bytes.
const planTags = (value) => record(value) && Array.isArray(value.plans) && value.plans.every((entry) => strings(entry, ['id', 'tag']))
const taggedPlans = (value) => record(value) && Array.isArray(value.plans)
  && value.plans.every((entry) => strings(entry, ['tag'])) && boards(value.plans.map((entry) => entry.plan))
// Issue #299: every archived plan in brief, each with the outcomes it omits and,
// when it omits any, the newest stamp among them.
const archivedSummary = (value) => record(value) && boards(value.plans)
  && value.plans.every((plan) => counts(plan.omitted, ['outcomes'])
    && (typeof plan.omitted.latest === 'string' || (plan.omitted.latest === null && plan.omitted.outcomes === 0)))
const spans = (value) => Array.isArray(value) && value.every(record)
// Issue #288: the cached PR state, one record per (repo, branch, head).
const links = (value) => Array.isArray(value) && value.every((link) => strings(link, ['repo', 'branch']))
// Issue #103: the sub-issue graph, version 1. Only its shape is checked here;
// public/issues.js validates each node and edge again before drawing it. A
// root's `hierarchy` status is additive within version 1: absent, or one of
// three known values.
const HIERARCHY = new Set([undefined, null, 'ok', 'unavailable'])
const issueGraph = (value) => record(value) && value.version === 1
  && Array.isArray(value.nodes) && value.nodes.every((node) => strings(node, ['key']))
  && Array.isArray(value.edges) && value.edges.every((edge) => strings(edge, ['from', 'to']))
  && Array.isArray(value.roots) && value.roots.every((root) => strings(root, ['key']) && HIERARCHY.has(root.hierarchy))
  && record(value.aliases)
// Issue #411: the human's messages to MCP sessions, open and recently closed.
const message = (value) => strings(value, ['id', 'session', 'text', 'status', 'created_at'])
  && Number.isInteger(value.revision)
const messages = (value) => record(value) && Array.isArray(value.open) && value.open.every(message)
  && Array.isArray(value.closed) && value.closed.every(message)
// Issue #412 step 3: driven-session launches, facts only.
const launches = (value) => Array.isArray(value) && value.every((launch) =>
  strings(launch, ['id', 'status', 'project', 'mode', 'created_at']) && Array.isArray(launch.sessions))
// The agent cards view (design 2026-11-09-agent-cards-view-design.md §4.7): the
// configured mesh agents, built fresh per read and tagged by its bytes.
const meshAgents = (value) => record(value) && typeof value.on === 'boolean' && Array.isArray(value.agents)
  && value.agents.every((agent) => strings(agent, ['key', 'name', 'state']))
// Run history (cards view V5 §5.7): one agent's run records, newest end first.
const meshRuns = (value) => record(value) && typeof value.on === 'boolean' && Array.isArray(value.runs)
  && value.runs.every((run) => strings(run, ['id', 'agent', 'op', 'at', 'outcome']))
// The shared location's copies: each card path's copy state, with its link once copied.
const sharedFiles = (value) => record(value) && Number.isInteger(value.more) && Array.isArray(value.files)
  && value.files.every((file) => strings(file, ['kind', 'id', 'path', 'state']))
// Release 7: the projects' pictures, `{ project: v }`, revisions only.
const projectIcons = (value) => record(value) && Object.values(value).every((v) => typeof v === 'string')
const validators = new Map([
  ['/api/items', items],
  ['/api/items/history', history],
  ['/api/boards', boards],
  ['/api/boards/tags', planTags],
  ['/api/boards/plans', taggedPlans],
  ['/api/boards/archived', boards],
  ['/api/boards/archived/summary', archivedSummary],
  // Issue #373: the lingering archived plans, whole, named by `?ids=`
  ['/api/boards/archived/plans', boards],
  ['/api/activity/history', spans],
  ['/api/issues', issueGraph],
  ['/api/links', links],
  ['/api/messages', messages],
  ['/api/launches', launches],
  ['/api/mesh/agents', meshAgents],
  ['/api/mesh/agents/runs', meshRuns],
  ['/api/shared-location/files', sharedFiles],
  ['/api/projects/icons', projectIcons],
])
// The only routes whose query string selects one of their own representations:
// the activity history window (#185), the lingering archived plans (#373), the
// active plans named by id (slow links, step 2) and one agent's run history
// (`?name=`, cards view V5 §5.7).
// Anywhere else a query names a different representation, such as the dock
// watcher's `/api/items?scope=attention`, which must never enter (and so never
// share or evict) the slot of the route it shares a path with.
const QUERY_ROUTES = new Set(['/api/activity/history', '/api/boards/archived/plans', '/api/boards/plans', '/api/mesh/agents/runs'])

const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const HISTORY_STEP_MS = 60 * 60 * 1000

// The poll's 30-day history window (issue #185). Its start is floored to the
// hour, so successive ticks name the same representation and can revalidate it.
// The extra hour is clipped by the dashboard's own range.
export function activityHistoryUrl(nowMs) {
  const sinceMs = Math.floor((nowMs - HISTORY_WINDOW_MS) / HISTORY_STEP_MS) * HISTORY_STEP_MS
  return `/api/activity/history?since_ms=${sinceMs}`
}

function freezeSnapshot(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }
  return value
}

// Window-local authoritative snapshots. Consumers derive views without mutating
// these frozen values; optimistic state (such as closed projects) stays separate.
// A query string selects one representation of its route. Each route retains only
// its newest representation, reused only for the exact URL that fetched it.
export function createSnapshotReader(fetcher) {
  const cache = new Map()
  const latest = new Map()
  let generation = 0
  return async (url) => {
    const route = url.split('?')[0]
    const validate = validators.get(route)
    if (!validate || (url !== route && !QUERY_ROUTES.has(route))) throw new Error(`Unsupported snapshot route: ${url}`)
    const held = cache.get(route)
    const requested = held?.url === url ? held : undefined
    const requestGeneration = ++generation
    latest.set(route, requestGeneration)
    const response = await fetcher(url, {
      cache: 'no-store',
      ...(requested ? { headers: { 'If-None-Match': requested.etag } } : {}),
    })
    const etag = response.headers.get('etag')?.trim()
    let parsed
    return {
      headers: response.headers,
      status: response.status,
      json() {
        parsed ??= (async () => {
          if (response.status === 304) {
            if (!requested) throw new Error(`Invalid snapshot 304 without a representation: ${url}`)
            // Pin to what this request revalidated, not a later overlapping read.
            return requested.value
          }
          if (response.status !== 200) throw new Error(`Snapshot ${url} failed (HTTP ${response.status})`)
          let value
          try { value = await response.json() } catch { throw new Error(`Invalid snapshot JSON: ${url}`) }
          if (!validate(value)) throw new Error(`Invalid snapshot payload: ${url}`)
          freezeSnapshot(value)
          if (latest.get(route) === requestGeneration) {
            if (etag) cache.set(route, { url, etag, value })
            else cache.delete(route)
          }
          return value
        })()
        return parsed
      },
    }
  }
}
