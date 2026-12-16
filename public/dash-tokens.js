// public/dash-tokens.js
// Home's activity card, #693: agent time per project and tool, and the token figures beside it. Pure: no DOM, clock
// or fetch. public/app.js paints these words; the reply they read is GET /api/usage?range= (src/chat-usage.ts).
import { formatTokens, splitText } from './usage.js'

export const RANGE_KEYS = new Map([[86_400_000, '24h'], [604_800_000, '7d'], [2_592_000_000, '30d']])
export const TOOL_LABELS = { 'claude-code': 'Claude Code', copilot: 'Copilot', opencode: 'OpenCode', other: 'Other' }
const TOOL_ORDER = ['claude-code', 'copilot', 'opencode', 'other']
const COPILOT_WORDS = 'tokens not counted yet'
const OPENCODE_WORDS = 'no token counts'
const TIMELINE_MAX_BUCKETS = 1000

export function formatDuration(ms) {
  const totalMinutes = Math.round(ms / 60000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (!hours) return `${minutes}m`
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

export function toolOf(agent) {
  if (agent === 'claude-code' || agent === 'claude') return 'claude-code'
  if (agent === 'copilot' || agent === 'opencode') return agent
  return 'other'
}

// A span is live while it has no end of either kind, as in public/ribbon.js.
const isLive = (span) => span?.ended_at == null && span?.effective_ended_at == null
const spanEnd = (span) => Date.parse(span?.effective_ended_at ?? span?.ended_at ?? '')

/** Time each tool and project spent in [startMs, endMs], clipped as the ribbon clips it; chats are distinct sessions. */
export function agentTime(spans, startMs, endMs) {
  const byTool = new Map()
  const byProject = new Map()
  const sessions = new Map()
  let totalMs = 0
  for (const span of spans ?? []) {
    if (!span?.project) continue
    const rawStart = Date.parse(span.started_at)
    const rawEnd = isLive(span) ? endMs : spanEnd(span)
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue
    const start = Math.max(startMs, rawStart)
    const end = Math.min(endMs, rawEnd)
    if (end <= start) continue
    const tool = toolOf(span.agent)
    const ms = end - start
    let lane = byProject.get(span.project)
    if (!lane) {
      byProject.set(span.project, lane = { tools: new Map(), chats: 0 })
      sessions.set(span.project, new Set())
    }
    const seen = sessions.get(span.project)
    const chat = span.session ?? span
    if (!seen.has(chat)) {
      seen.add(chat)
      lane.chats++
    }
    lane.tools.set(tool, (lane.tools.get(tool) ?? 0) + ms)
    byTool.set(tool, (byTool.get(tool) ?? 0) + ms)
    totalMs += ms
  }
  return { totalMs, byTool, byProject }
}

const count = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const countList = (v) => Array.isArray(v) && v.length <= TIMELINE_MAX_BUCKETS && v.every(count)

/** The reply's `timeline` as the card reads it, or null when it is not a timeline this page can trust. */
export function readTimelineBody(body) {
  const t = body?.timeline
  if (!t || typeof t !== 'object') return null
  if (!Number.isFinite(t.startMs) || !Number.isFinite(t.bucketMs) || t.bucketMs <= 0) return null
  if (typeof t.counting !== 'boolean' || !count(t.chats) || !count(t.uncounted)) return null
  if (!t.projects || typeof t.projects !== 'object' || Array.isArray(t.projects)) return null
  const projects = new Map()
  let buckets = null
  for (const [name, p] of Object.entries(t.projects)) {
    if (!p || typeof p !== 'object' || !countList(p.in) || !countList(p.out) || !count(p.uncounted)) return null
    if (p.in.length !== p.out.length || (buckets !== null && p.in.length !== buckets)) return null
    buckets = p.in.length
    projects.set(name, { in: p.in, out: p.out, uncounted: p.uncounted })
  }
  return { startMs: t.startMs, bucketMs: t.bucketMs, buckets: buckets ?? 0, projects, chats: t.chats, counting: t.counting, uncounted: t.uncounted }
}

/**
 * A project's tokens under the part of [fromMs, toMs) the timeline covers: each bucket counts whole when its midpoint
 * lies in the window; a window with no midpoint takes the bucket holding its own midpoint. Null for an unknown project.
 */
export function bucketSum(timeline, project, fromMs = -Infinity, toMs = Infinity) {
  const p = timeline?.projects.get(project)
  if (!p) return null
  const { startMs, bucketMs, buckets } = timeline
  const lo = Math.max(fromMs, startMs)
  const hi = Math.min(toMs, startMs + buckets * bucketMs)
  const sum = { in: 0, out: 0 }
  if (!(lo < hi)) return sum
  const add = (k) => {
    sum.in += p.in[k]
    sum.out += p.out[k]
  }
  let found = false
  for (let k = 0; k < buckets; k++) {
    const mid = startMs + (k + 0.5) * bucketMs
    if (mid >= lo && mid < hi) {
      add(k)
      found = true
    }
  }
  if (!found) add(Math.min(buckets - 1, Math.max(0, Math.floor(((lo + hi) / 2 - startMs) / bucketMs))))
  return sum
}

/** What the card says about tokens: hidden (guest), off, counting, uncounted (nothing could be counted) or ready. */
export function tokenMode({ owner, on, timeline, failed }) {
  if (!owner) return 'hidden'
  if (!on) return 'off'
  if (!timeline) return failed ? 'uncounted' : 'counting'
  if (timeline.counting) return 'counting'
  if (timeline.chats === 0 && timeline.uncounted > 0) return 'uncounted'
  return 'ready'
}

const claudeMs = (tools) => tools?.get('claude-code') ?? 0

export function figureFor({ mode, timeline, project, tools, fromMs, toMs }) {
  if (mode === 'hidden' || mode === 'off') return { kind: mode }
  if (!(claudeMs(tools) > 0)) return { kind: 'none' }
  if (mode === 'counting' || mode === 'uncounted') return { kind: mode }
  const sum = bucketSum(timeline, project, fromMs, toMs)
  if (sum && sum.in + sum.out > 0) return { kind: 'tokens', in: sum.in, out: sum.out }
  if ((timeline?.projects.get(project)?.uncounted ?? 0) > 0) {
    const whole = bucketSum(timeline, project)
    if (!whole || whole.in + whole.out === 0) return { kind: 'uncounted' }
  }
  return { kind: 'none' }
}

/** The total's figure over the projects with Claude Code time, and how many chats of theirs could not be counted. */
export function totalFigure({ mode, timeline, byProject }) {
  let any = false
  let tokensIn = 0
  let tokensOut = 0
  let uncounted = 0
  for (const [project, lane] of byProject ?? []) {
    if (!(claudeMs(lane.tools) > 0)) continue
    any = true
    const sum = bucketSum(timeline, project)
    if (sum) {
      tokensIn += sum.in
      tokensOut += sum.out
    }
    uncounted += timeline?.projects.get(project)?.uncounted ?? 0
  }
  if (!any) return { figure: null, uncounted: 0 }
  if (mode === 'hidden' || mode === 'off') return { figure: { kind: mode }, uncounted: 0 }
  if (mode === 'counting' || mode === 'uncounted') return { figure: { kind: mode }, uncounted }
  if (tokensIn + tokensOut > 0) return { figure: { kind: 'tokens', in: tokensIn, out: tokensOut }, uncounted }
  return { figure: { kind: uncounted > 0 ? 'uncounted' : 'none' }, uncounted }
}

const tokenTotal = (figure) => formatTokens(figure.in + figure.out)

export function sumText(figure) {
  const head = ' of agent time'
  switch (figure?.kind) {
    case 'tokens': return `${head} · ${tokenTotal(figure)} tokens`
    case 'counting': return `${head} · counting…`
    case 'uncounted': return `${head} · not counted`
    case 'none': return `${head} · no tokens counted`
    default: return head
  }
}

const tokenWords = (figure) => {
  switch (figure?.kind) {
    case 'tokens': return `${tokenTotal(figure)} tokens`
    case 'counting': return 'counting…'
    case 'uncounted': return 'not counted'
    case 'none': return 'no tokens counted'
    default: return ''
  }
}

const showsTokens = (figure) => figure != null && figure.kind !== 'off' && figure.kind !== 'hidden'

/** One entry per tool with time, in the card's order: its name and the rest of the line ("5h 47m · 2.2M tokens"). */
export function toolsLine({ byTool, figure, uncounted, mode }) {
  const lines = []
  for (const tool of TOOL_ORDER) {
    const ms = byTool?.get(tool) ?? 0
    if (!(ms > 0)) continue
    let rest = formatDuration(ms)
    if (mode !== 'off' && mode !== 'hidden') {
      if (tool === 'claude-code') {
        if (showsTokens(figure)) rest += ` · ${tokenWords(figure)}`
        if (mode === 'ready' && uncounted > 0 && figure?.kind !== 'uncounted') rest += ` · ${plural(uncounted, 'chat')} not counted`
      } else if (tool === 'copilot') rest += ` · ${COPILOT_WORDS}`
      else if (tool === 'opencode') rest += ` · ${OPENCODE_WORDS}`
    }
    lines.push({ name: TOOL_LABELS[tool], rest })
  }
  return lines
}

export function laneTail(workMs, figure) {
  const time = formatDuration(workMs)
  switch (figure?.kind) {
    case 'tokens': return `${time} · ${tokenTotal(figure)}`
    case 'counting': return `${time} · counting…`
    case 'uncounted': return `${time} · not counted`
    case 'none': return `${time} · —`
    default: return time
  }
}

// What a lane says about the tools whose tokens are not counted, from its tools' times.
const otherToolWords = (tools) => [
  ...((tools?.get('copilot') ?? 0) > 0 ? [`Copilot: ${COPILOT_WORDS}`] : []),
  ...((tools?.get('opencode') ?? 0) > 0 ? [`OpenCode: ${OPENCODE_WORDS}`] : []),
]

const notCountedSuffix = (tools) => {
  const named = [['Copilot', 'copilot'], ['OpenCode', 'opencode']]
    .filter(([, tool]) => (tools.get(tool) ?? 0) > 0)
    .map(([label, tool]) => `${label}'s ${formatDuration(tools.get(tool))}`)
  return named.length ? `; ${named.join(' and ')} not counted` : ''
}

export function laneSentence({ project, workMs, chats, tools, figure }) {
  const head = `${project}: ${formatDuration(workMs)} of agent time over ${plural(chats, 'chat')}`
  if (!showsTokens(figure)) return head
  if (claudeMs(tools) > 0) {
    const detail = figure.kind === 'tokens' ? `${tokenWords(figure)} (${splitText(figure)})` : tokenWords(figure)
    return `${head} · ${detail}${notCountedSuffix(tools)}`
  }
  const words = otherToolWords(tools)
  return words.length ? `${head} · ${words.join(', ')}` : head
}

export function blockTip({ from, to, ms, figure, tools }) {
  const head = `${from}–${to} · ${formatDuration(ms)}`
  if (!showsTokens(figure)) return head
  if (figure.kind === 'tokens') return `${head} · ${tokenWords(figure)} (${splitText(figure)})`
  if (figure.kind === 'none' && !(claudeMs(tools) > 0)) {
    const words = otherToolWords(tools)
    return words.length ? `${head} · ${words.join(', ')}` : head
  }
  return `${head} · ${tokenWords(figure)}`
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/**
 * Where a tooltip goes in the card's coordinates: centred on the pointer inside the card, above the bar or else below it.
 * `avoid` are rectangles (the lane's own name and tail, which sit over the track on a narrow card) the tip must not cover:
 * above would, so it goes below, and never past the card's bottom.
 */
export function tipPlacement({ bar, card, tip, pointerX, gap = 6, inset = 8, avoid = [] }) {
  const widest = card.width - tip.width - inset
  const left = Math.max(inset, Math.min(pointerX - card.left - tip.width / 2, widest))
  const above = bar.top - card.top - gap - tip.height
  const aboveRect = { left: card.left + left, right: card.left + left + tip.width, top: card.top + above, bottom: card.top + above + tip.height }
  const covers = avoid.some((rect) => rect.width > 0 && rect.height > 0 && overlaps(aboveRect, rect))
  if (above >= 0 && !covers) return { left, top: above }
  return { left, top: Math.min(bar.bottom - card.top + gap, Math.max(0, card.height - tip.height)) }
}
