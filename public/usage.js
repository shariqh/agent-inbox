// public/usage.js
// Token counts (#693, release 1): the pure model behind a chat's Tokens fact and the usage panel at the top of
// Find's Chats list. It reads a chat's `usage` from GET /api/chats?usage=1 and the panel's GET /api/usage body,
// formats token counts (1.2M, 48k) and says how long ago a source was read. No DOM, clock or fetch;
// public/chats-view.js paints it. Every word here is the approved design's
// (docs/superpowers/specs/2026-12-14-token-usage-design.md, "What you would see").

export const COUNT_TOKENS_KEY = 'agent-inbox-count-tokens'
export const COUNT_TOKENS_LABEL = 'Count tokens in chats'
export const PANEL_TITLE = 'Usage on this Mac'
/** #787 All: a block's title, for This Mac (null) or the Mac named `label`. */
export function panelTitle(label) {
  return label === null ? PANEL_TITLE : `Usage on ${label}`
}
export const COUNTING_TEXT = 'calculating…'
export const UNCOUNTED_TEXT = 'not counted'
// #693 release 2: Copilot writes a chat's tokens only when it ends (each resume leg's end)
export const PENDING_TEXT = 'counted when the chat ends'
export const PLAN_LIMITS_TEXT = 'Plan limits: see /usage in Claude Code'
export const OFF_TEXT = 'Token counting is off'
export const OFF_LINK = 'Settings'

/** Counting is on unless the person turned it off in Settings (on by default). */
export function countTokensOn(storage) {
  try {
    return storage?.getItem(COUNT_TOKENS_KEY) !== 'false'
  } catch {
    return true
  }
}

const tokens = (v) => Number.isFinite(v) && v >= 0

/** A token count the way the design writes it: 940, 3.1k, 48k, 1.2M, 14M, 1.2B. */
export function formatTokens(n) {
  if (!tokens(n)) return '—'
  const short = (value, unit) => `${value < 10 ? (Math.floor(value * 10) / 10).toString() : Math.floor(value).toString()}${unit}`
  if (n < 1000) return String(Math.round(n))
  if (n < 1e6) return short(n / 1e3, 'k')
  if (n < 1e9) return short(n / 1e6, 'M')
  return short(n / 1e9, 'B')
}

/**
 * #787 All: `formatTokens` with two decimals under ten of a unit, rounded down, so the sum's hover text splits
 * "3.9M" into "This Mac 1.92M · studio 1.98M". Used for that text alone: the card's own figures keep `formatTokens`.
 */
export function formatTokensSplit(n) {
  if (!tokens(n)) return '—'
  // whole hundredths of the unit, counted on the integers so 4_100 is 4.1k and never 4.09k
  const short = (size, unit) => `${n < size * 10 ? (Math.floor((n * 100) / size) / 100).toString() : Math.floor(n / size).toString()}${unit}`
  if (n < 1000) return String(Math.round(n))
  if (n < 1e6) return short(1e3, 'k')
  if (n < 1e9) return short(1e6, 'M')
  return short(1e9, 'B')
}

/** "1.2M in · 48k out". */
export function inOutText(span) {
  return `${formatTokens(span.in)} in · ${formatTokens(span.out)} out`
}

/** How long ago a source was read: "read just now", "read 2 min ago", "read 3 h ago", "read 2 d ago". */
export function readAgoText(iso, nowMs) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN
  if (!Number.isFinite(ms)) return ''
  const m = Math.floor(Math.max(0, nowMs - ms) / 60_000)
  if (m < 1) return 'read just now'
  if (m < 60) return `read ${m} min ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `read ${h} h ago` : `read ${Math.floor(h / 24)} d ago`
}

/** A chat's `usage` from /api/chats?usage=1: counted (with its numbers), counting, not counted, or null for none. */
export function readChatUsage(value) {
  if (!value || typeof value !== 'object') return null
  if (value.state === 'counting') return { state: 'counting' }
  if (value.state === 'uncounted') return { state: 'uncounted' }
  if (value.state === 'pending') return { state: 'pending' }
  if (value.state !== 'counted') return null
  const keys = ['in', 'out', 'input', 'cacheWrite', 'cacheRead', 'subagentsIn', 'subagentsOut']
  if (!keys.every((k) => tokens(value[k])) || typeof value.readAt !== 'string') return { state: 'uncounted' }
  return { state: 'counted', ...Object.fromEntries(keys.map((k) => [k, value[k]])), readAt: value.readAt }
}

const SOURCES = { claude: 'Claude Code transcript', copilot: 'Copilot CLI session log' }

/** The Tokens fact: its line, and for a counted chat the split, the subagents' part and the source. */
export function chatTokensView(usage, nowMs, tool = 'claude') {
  if (!usage) return null
  if (usage.state === 'counting') return { text: COUNTING_TEXT, details: [] }
  if (usage.state === 'uncounted') return { text: UNCOUNTED_TEXT, details: [] }
  if (usage.state === 'pending') return { text: PENDING_TEXT, details: [] }
  return {
    text: inOutText(usage),
    details: [
      ['input', formatTokens(usage.input)],
      ['cache write', formatTokens(usage.cacheWrite)],
      ['cache read', formatTokens(usage.cacheRead)],
      ...(usage.subagentsIn || usage.subagentsOut ? [['of which subagents', `${formatTokens(usage.subagentsIn)} in · ${formatTokens(usage.subagentsOut)} out`]] : []),
      ['Source', `${SOURCES[tool] ?? SOURCES.claude}, ${readAgoText(usage.readAt, nowMs)}`],
    ],
  }
}

const span = (v) => (v && tokens(v.in) && tokens(v.out) ? { in: v.in, out: v.out } : null)

/** One tool's day windows from the body, or null when it is not there or not one. */
function readWindows(c) {
  if (!c || typeof c !== 'object') return null
  const today = span(c.today)
  const week = span(c.week)
  if (!today || !week) return null
  return {
    today, week,
    chats: tokens(c.chats) ? c.chats : 0,
    counting: c.counting === true,
    uncounted: tokens(c.uncounted) ? c.uncounted : 0,
    readAt: typeof c.readAt === 'string' ? c.readAt : null,
  }
}

/** The GET /api/usage body, or null when it is not one. */
export function readUsageBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const claude = readWindows(body.claude)
  if (!claude) return null
  const m = body.models && typeof body.models === 'object' ? body.models : {}
  const agents = m.on === true && Array.isArray(m.agents)
    ? m.agents.filter((a) => a && typeof a.name === 'string' && /^[a-z0-9-]{1,40}$/.test(a.name) && tokens(a.runs) && tokens(a.tokens))
    : []
  return {
    claude,
    // #693 release 2: null when the body has none (an older viewer, or a counter without them)
    copilot: readWindows(body.copilot),
    opencode: readWindows(body.opencode),
    models: agents.map((a) => ({ name: a.name, runs: a.runs, tokens: a.tokens })),
  }
}

const HUB_ID = /^[0-9a-f]{8}$/
const HUB_WHY = new Set(['update', 'not_counted'])

/**
 * #787 All: the hubs of GET /api/all/usage's panel answer, one entry per Mac but this one: its id, whether its figures are
 * `live` or `stale` (greyed), why it has none (`update`: below 3.9.0, `not_counted`: its body could not be read), and its body
 * as the panel reads one. An entry that is not one is left out; a reply with none (outside All) gives [].
 */
export function readUsageHubs(body) {
  const hubs = body && typeof body === 'object' ? body.hubs : null
  if (!Array.isArray(hubs)) return []
  const out = []
  for (const hub of hubs) {
    if (!hub || typeof hub !== 'object' || Array.isArray(hub)) continue
    if (typeof hub.mac !== 'string' || !HUB_ID.test(hub.mac) || (hub.state !== 'live' && hub.state !== 'stale')) continue
    if (hub.why !== null && !HUB_WHY.has(hub.why)) continue
    const usage = hub.why === null ? readUsageBody(hub.body) : null
    out.push({ mac: hub.mac, state: hub.state, why: hub.why ?? (usage ? null : 'not_counted'), usage })
  }
  return out
}

const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** The panel's lines: its head, Claude Code's day windows, and the model servers' runs (none when the mesh is off or ran nothing). */
export function panelView(usage, nowMs) {
  if (!usage) return null
  const c = usage.claude
  const claude = [
    `today ${inOutText(c.today)}`,
    `7 days ${inOutText(c.week)}`,
    // "calculating…" rides on the chats figure, so it stays on the numbers' line rather than wrapping alone
    `${plural(c.chats, 'chat', 'chats')}${c.counting ? ` · ${COUNTING_TEXT}` : ''}`,
    ...(c.uncounted ? [`${c.uncounted.toLocaleString('en-US')} ${UNCOUNTED_TEXT}`] : []),
  ]
  // the row's window ("7 days") sits beside its label, as the Claude Code row's windows sit in its figures
  const models = usage.models.filter((a) => a.runs > 0).map((a) => `${a.name} ${plural(a.runs, 'run', 'runs')} · ${formatTokens(a.tokens)} tokens`)
  return { readAgo: readAgoText(c.readAt, nowMs), claude, copilot: toolLine(usage.copilot, 'that ended'), opencode: toolLine(usage.opencode), models: models.length ? models : null }
}

/**
 * #693 release 2: a Copilot or OpenCode row, as Claude Code's; undefined for a tool with nothing in the 7 days to show (not
 * installed, or unused). Copilot's chats are "that ended": a running chat's tokens come when it ends.
 */
function toolLine(w, chatsWord = '') {
  if (!w) return undefined
  if (!w.counting && !w.uncounted && !w.chats && w.week.in + w.week.out === 0) return undefined
  return [
    `today ${inOutText(w.today)}`,
    `7 days ${inOutText(w.week)}`,
    `${plural(w.chats, 'chat', 'chats')}${chatsWord ? ` ${chatsWord}` : ''}${w.counting ? ` · ${COUNTING_TEXT}` : ''}`,
    ...(w.uncounted ? [`${w.uncounted.toLocaleString('en-US')} ${UNCOUNTED_TEXT}`] : []),
  ]
}
