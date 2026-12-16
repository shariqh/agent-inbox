// public/usage.js
// Token counts (#693, release 1): the pure model behind a chat's Tokens fact and the usage panel at the top of
// Find's Chats list. It reads a chat's `usage` from GET /api/chats?usage=1 and the panel's GET /api/usage body,
// formats token counts (1.2M, 48k) and says how long ago a source was read. No DOM, clock or fetch;
// public/chats-view.js paints it. Every word here is the approved design's
// (docs/superpowers/specs/2026-12-14-token-usage-design.md, "What you would see").

export const COUNT_TOKENS_KEY = 'agent-inbox-count-tokens'
export const COUNT_TOKENS_LABEL = 'Count tokens in chats'
export const PANEL_TITLE = 'Usage on this Mac'
export const COUNTING_TEXT = 'calculating…'
export const UNCOUNTED_TEXT = 'not counted'
export const PLAN_LIMITS_TEXT = 'Plan limits: see /usage in Claude Code'
export const OFF_TEXT = 'Token counting is off'
export const OFF_LINK = 'Settings'
// Whether a transcript's output_tokens is the final count is not confirmed on a real transcript yet (the design's
// question 9, check 1), so "out" says it may be low until the check shows it is final.
export const OUT_MAY_BE_LOW = true
const MAY_BE_LOW = 'may be low'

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

/** "1.2M in · 48k out", with "may be low" after "out" while that is not confirmed. */
export function inOutText(span) {
  return `${formatTokens(span.in)} in · ${formatTokens(span.out)} out${OUT_MAY_BE_LOW ? ` (${MAY_BE_LOW})` : ''}`
}

/** "170k in · 12k out, may be low": inOutText without the parentheses, for a sentence that has its own. */
export function splitText(span) {
  return `${formatTokens(span.in)} in · ${formatTokens(span.out)} out${OUT_MAY_BE_LOW ? `, ${MAY_BE_LOW}` : ''}`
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
  if (value.state !== 'counted') return null
  const keys = ['in', 'out', 'input', 'cacheWrite', 'cacheRead', 'subagentsIn', 'subagentsOut']
  if (!keys.every((k) => tokens(value[k])) || typeof value.readAt !== 'string') return { state: 'uncounted' }
  return { state: 'counted', ...Object.fromEntries(keys.map((k) => [k, value[k]])), readAt: value.readAt }
}

/** The Tokens fact: its line, and for a counted chat the split, the subagents' part and the source. */
export function chatTokensView(usage, nowMs) {
  if (!usage) return null
  if (usage.state === 'counting') return { text: COUNTING_TEXT, details: [] }
  if (usage.state === 'uncounted') return { text: UNCOUNTED_TEXT, details: [] }
  return {
    text: inOutText(usage),
    details: [
      ['input', formatTokens(usage.input)],
      ['cache write', formatTokens(usage.cacheWrite)],
      ['cache read', formatTokens(usage.cacheRead)],
      ...(usage.subagentsIn || usage.subagentsOut ? [['of which subagents', `${formatTokens(usage.subagentsIn)} in · ${formatTokens(usage.subagentsOut)} out`]] : []),
      ['Source', `Claude Code transcript, ${readAgoText(usage.readAt, nowMs)}`],
    ],
  }
}

const span = (v) => (v && tokens(v.in) && tokens(v.out) ? { in: v.in, out: v.out } : null)

/** The GET /api/usage body, or null when it is not one. */
export function readUsageBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const c = body.claude
  if (!c || typeof c !== 'object') return null
  const today = span(c.today)
  const week = span(c.week)
  if (!today || !week) return null
  const m = body.models && typeof body.models === 'object' ? body.models : {}
  const agents = m.on === true && Array.isArray(m.agents)
    ? m.agents.filter((a) => a && typeof a.name === 'string' && /^[a-z0-9-]{1,40}$/.test(a.name) && tokens(a.runs) && tokens(a.tokens))
    : []
  return {
    claude: {
      today, week,
      chats: tokens(c.chats) ? c.chats : 0,
      counting: c.counting === true,
      uncounted: tokens(c.uncounted) ? c.uncounted : 0,
      readAt: typeof c.readAt === 'string' ? c.readAt : null,
    },
    models: agents.map((a) => ({ name: a.name, runs: a.runs, tokens: a.tokens })),
  }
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
  return { readAgo: readAgoText(c.readAt, nowMs), claude, models: models.length ? models : null }
}
