// public/dash-tokens.js
// Home's activity card, #693: agent time per project and tool, and the token figures beside it. Pure: no DOM, clock
// or fetch. public/app.js paints these words; the reply they read is GET /api/usage?range= (src/chat-usage.ts).
// Release 2 counts Copilot and OpenCode too. OpenCode's tokens sit at each message's time, like Claude Code's.
// Copilot writes a chat's tokens only when it ends (each resume leg's end), so its part sits at that moment: a lane and
// the totals count it, and a block never does (a block's tooltip says Copilot's tokens are counted per chat).
import { formatTokens, formatTokensSplit, inOutText } from './usage.js'
import { displayProject } from './project-label.js'
// release 5 (R3): a function-only cycle with timeline.js, which imports toolOf; nothing here reads timeline.js at load
import { solidSegments } from './timeline.js'

export const RANGE_KEYS = new Map([[86_400_000, '24h'], [604_800_000, '7d'], [2_592_000_000, '30d']])
export const TOOL_LABELS = { 'claude-code': 'Claude Code', copilot: 'Copilot', opencode: 'OpenCode', other: 'Other' }
const TOOL_ORDER = ['claude-code', 'copilot', 'opencode', 'other']
// the tools whose tokens are counted, in the card's order
const COUNTED_TOOLS = ['claude-code', 'copilot', 'opencode']
// what a tool with time and no tokens in view says: Copilot's come when its chats end, the others' are simply none
const NONE_WORDS = { 'claude-code': 'no tokens counted', copilot: 'counted when chats end', opencode: 'no tokens counted' }
const COPILOT_LANE_WORDS = 'counted when its chats end'
export const COPILOT_BLOCK_WORDS = 'Copilot tokens are counted per chat'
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
    const cut = clipSpan(span, startMs, endMs)
    if (!cut) continue
    const tool = toolOf(span.agent)
    const ms = cut.to - cut.from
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

// design 5 "Chart range": the three ranges the charts draw, each with the bucket it groups by and how many buckets that makes
export const CHART_RANGES = Object.freeze({
  '24h': Object.freeze({ ms: 86_400_000, bucketMs: 3_600_000, n: 24 }),
  '7d': Object.freeze({ ms: 604_800_000, bucketMs: 14_400_000, n: 42 }),
  '30d': Object.freeze({ ms: 2_592_000_000, bucketMs: 86_400_000, n: 30 }),
})

// L3: a span cut to [startMs, endMs], a live one to the end; null when either edge is not a time or nothing is left
export function clipSpan(span, startMs, endMs) {
  const from = Math.max(startMs, Date.parse(span?.started_at))
  const to = Math.min(endMs, isLive(span) ? endMs : spanEnd(span))
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null
  return { from, to }
}

// spec 4.4: whole percentages that add to 100 by largest remainder (ties to the lower index); none for no time at all
export function shares(values) {
  const sum = values.reduce((total, v) => total + v, 0)
  if (!(sum > 0)) return []
  const out = values.map((v) => Math.floor((v * 100) / sum))
  const order = values.map((v, i) => [(v * 100) % sum, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (let left = 100 - out.reduce((total, n) => total + n, 0), k = 0; left > 0 && k < order.length; left--, k++) out[order[k][1]]++
  return out
}

// F1: the by-project panel's blocks, biggest first: six by name, a lone seventh by name, two or more folded into "others"
export function projectBlocks(byProject, { max = 6 } = {}) {
  const all = [...(byProject ?? [])]
    .map(([project, lane]) => ({ project, ms: [...(lane.tools?.values() ?? [])].reduce((total, ms) => total + ms, 0) }))
    .filter((b) => b.ms > 0)
    .sort((a, b) => b.ms - a.ms || (a.project < b.project ? -1 : a.project > b.project ? 1 : 0))
  const named = all.slice(0, all.length === max + 1 ? max + 1 : max)
  const rest = all.slice(named.length)
  const blocks = rest.length ? [...named, { others: rest.length, ms: rest.reduce((total, b) => total + b.ms, 0) }] : named
  const percent = shares(blocks.map((b) => b.ms))
  return blocks.map((b, i) => ({ ...b, share: percent[i] }))
}

// the solid pieces of each span, clipped to [startMs, endMs], for the series below; the same spans agentTime counts (a span with no project is skipped)
function solidPieces(spans, startMs, endMs, project, ctx) {
  const rows = ctx?.rows ?? []
  const listed = ctx?.listed ?? null
  const pieces = []
  for (const span of spans ?? []) {
    if (!span?.project || (project != null && span.project !== project)) continue
    const row = rows.find((r) => r?.session === span.session) ?? null
    const segments = solidSegments(span, { nowMs: endMs, row, listed: listed ? listed.has(span.session) : true })
    for (const seg of segments) {
      const from = Math.max(startMs, seg.from)
      const to = Math.min(endMs, seg.to)
      if (to > from) pieces.push({ session: span.session ?? span, from, to })
    }
  }
  return pieces
}

const bucketCount = (startMs, endMs, bucketMs) => {
  const n = Math.round((endMs - startMs) / bucketMs)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * L3: solid time per bucket, in ms; bucket k is [startMs + k * bucketMs, startMs + (k + 1) * bucketMs). `project` keeps one
 * project's spans. `ctx` is { rows, listed }: the activity rows (a held claim stays solid) and the set of listed sessions.
 */
export function agentTimeSeries(spans, startMs, endMs, bucketMs, project = null, ctx = {}) {
  const out = new Array(bucketCount(startMs, endMs, bucketMs)).fill(0)
  if (!out.length) return out
  for (const piece of solidPieces(spans, startMs, endMs, project, ctx)) {
    const first = Math.max(0, Math.floor((piece.from - startMs) / bucketMs))
    const last = Math.min(out.length - 1, Math.ceil((piece.to - startMs) / bucketMs) - 1)
    for (let k = first; k <= last; k++) {
      const lo = Math.max(piece.from, startMs + k * bucketMs)
      const hi = Math.min(piece.to, startMs + (k + 1) * bucketMs)
      if (hi > lo) out[k] += hi - lo
    }
  }
  return out
}

/**
 * Design 5 "Tiles": per bucket, the most sessions with solid claim time at one moment inside it; two claims of one
 * session count once. `ctx` is as in agentTimeSeries.
 */
export function sessionsSeries(spans, startMs, endMs, bucketMs, ctx = {}) {
  const out = new Array(bucketCount(startMs, endMs, bucketMs)).fill(0)
  if (!out.length) return out
  const perBucket = out.map(() => new Map())
  for (const piece of solidPieces(spans, startMs, endMs, null, ctx)) {
    const first = Math.max(0, Math.floor((piece.from - startMs) / bucketMs))
    const last = Math.min(out.length - 1, Math.ceil((piece.to - startMs) / bucketMs) - 1)
    for (let k = first; k <= last; k++) {
      const lo = Math.max(piece.from, startMs + k * bucketMs)
      const hi = Math.min(piece.to, startMs + (k + 1) * bucketMs)
      if (hi <= lo) continue
      const list = perBucket[k].get(piece.session) ?? []
      list.push([lo, hi])
      perBucket[k].set(piece.session, list)
    }
  }
  perBucket.forEach((sessions, k) => {
    const edges = []
    for (const list of sessions.values()) {
      list.sort((a, b) => a[0] - b[0])
      let [from, to] = list[0]
      for (const [lo, hi] of list.slice(1)) {
        if (lo <= to) to = Math.max(to, hi)
        else {
          edges.push([from, 1], [to, -1])
          from = lo
          to = hi
        }
      }
      edges.push([from, 1], [to, -1])
    }
    // an end at the moment another starts frees its place first: pieces are half open
    edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let open = 0
    for (const [, step] of edges) {
      open += step
      if (open > out[k]) out[k] = open
    }
  })
  return out
}

const count = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const countList = (v) => Array.isArray(v) && v.length <= TIMELINE_MAX_BUCKETS && v.every(count)

/** One tool's projects, counts and flags, or null when they are not ones this page can trust. `buckets` is the length every list must have, or null while unknown. */
function readPart(t, buckets) {
  if (!t || typeof t !== 'object') return null
  if (typeof t.counting !== 'boolean' || !count(t.chats) || !count(t.uncounted)) return null
  if (!t.projects || typeof t.projects !== 'object' || Array.isArray(t.projects)) return null
  const projects = new Map()
  for (const [name, p] of Object.entries(t.projects)) {
    if (!p || typeof p !== 'object' || !countList(p.in) || !countList(p.out) || !count(p.uncounted)) return null
    if (p.in.length !== p.out.length || (buckets !== null && p.in.length !== buckets)) return null
    buckets = p.in.length
    projects.set(name, { in: p.in, out: p.out, uncounted: p.uncounted })
  }
  return { projects, buckets, chats: t.chats, counting: t.counting, uncounted: t.uncounted }
}

/**
 * The reply's `timeline` as the card reads it, or null when it is not a timeline this page can trust. Its own fields are
 * Claude Code's; `parts` holds Copilot's and OpenCode's in the same shape (release 2), each null when the reply has none
 * or one this page cannot trust, so a bad part never costs Claude Code's figures.
 */
export function readTimelineBody(body) {
  const t = body?.timeline
  if (!t || typeof t !== 'object') return null
  if (!Number.isFinite(t.startMs) || !Number.isFinite(t.bucketMs) || t.bucketMs <= 0) return null
  const claude = readPart(t, null)
  if (!claude) return null
  let buckets = claude.buckets
  const parts = {}
  for (const tool of ['copilot', 'opencode']) {
    const part = readPart(t[tool], buckets)
    if (part?.buckets != null) buckets = part.buckets
    parts[tool] = part
  }
  const whole = (part) => ({ startMs: t.startMs, bucketMs: t.bucketMs, buckets: buckets ?? 0, projects: part.projects, chats: part.chats, counting: part.counting, uncounted: part.uncounted })
  return { ...whole(claude), parts: { copilot: parts.copilot && whole(parts.copilot), opencode: parts.opencode && whole(parts.opencode) } }
}

const MAC_ID = /^(this|[0-9a-f]{8})$/
const MAC_WHY = new Set(['update', 'not_counted', 'away'])

/**
 * #787 All: what the merged reply says of each Mac's tokens (`usage_macs`, src/all-usage.ts `UsageMac`), This Mac first:
 * its id, whether its tokens are in the reply's timeline, why not (`update`, `not_counted`, or `away` for a Mac not asked),
 * and its own tokens per project. Null when the reply has none (outside All) or one the page cannot trust.
 */
export function readUsageMacs(body) {
  const list = body?.usage_macs
  if (!Array.isArray(list)) return null
  const macs = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || typeof entry.mac !== 'string' || !MAC_ID.test(entry.mac) || typeof entry.added !== 'boolean') return null
    if (entry.why !== null && !MAC_WHY.has(entry.why)) return null
    let tokens = null
    if (entry.tokens !== null) {
      if (!entry.tokens || typeof entry.tokens !== 'object' || Array.isArray(entry.tokens)) return null
      if (!Object.values(entry.tokens).every(count)) return null
      tokens = { ...entry.tokens }
    }
    macs.push({ mac: entry.mac, added: entry.added, why: entry.why, tokens })
  }
  return macs
}

/**
 * The sum's hover text in All: each Mac's tokens, "This Mac 1.92M · studio 1.98M", over the projects `include` keeps (the card's
 * lens). A Mac with no figures of its own is left out.
 */
export function splitTitle(macs, include, labelOf) {
  return macs
    .filter((entry) => entry.tokens !== null)
    .map((entry) => {
      const sum = Object.entries(entry.tokens).reduce((total, [project, tokens]) => (include(project) ? total + tokens : total), 0)
      return `${labelOf(entry.mac)} ${formatTokensSplit(sum)}`
    })
    .join(' · ')
}

const STUDIO_WORDS = { update: 'update to add its figures', not_counted: 'not counted' }

/**
 * The tools-line entry that says why a Mac's tokens are not in the card's sum ("studio: update to add its figures"), or null
 * for a Mac that is added or was not asked (`away`).
 */
export function studioToolLine(entry, label) {
  if (entry.added || !Object.hasOwn(STUDIO_WORDS, entry.why)) return null
  return { name: label, rest: STUDIO_WORDS[entry.why], joiner: ': ' }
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
const hasTime = (tools, tool) => (tools?.get(tool) ?? 0) > 0

/** A tool's own part of the timeline: Claude Code's is the timeline itself. */
const partOf = (timeline, tool) => (tool === 'claude-code' ? timeline : timeline?.parts?.[tool] ?? null)

/**
 * What the card says about one tool's tokens. Claude Code's is `mode` (tokenMode). Copilot's and OpenCode's follow their
 * own part; a reply with no part for them (a timeline that stalled, a counter thread that failed, an older viewer)
 * words them as Claude Code's while that is calculating or not counted, and otherwise gives them no figure (shown).
 */
export function toolMode(tool, mode, timeline) {
  if (tool === 'claude-code' || mode === 'hidden' || mode === 'off') return mode
  const part = partOf(timeline, tool)
  if (!part) return mode
  if (part.counting) return 'counting'
  if (part.chats === 0 && part.uncounted > 0) return 'uncounted'
  return 'ready'
}

/** One tool's figure for a project over [fromMs, toMs): its tokens, or why there are none. */
function toolFigure({ tool, mode, timeline, project, fromMs, toMs }) {
  const own = toolMode(tool, mode, timeline)
  if (own === 'hidden' || own === 'off' || own === 'counting' || own === 'uncounted') return { kind: own }
  const part = partOf(timeline, tool)
  const sum = bucketSum(part, project, fromMs, toMs)
  if (sum && sum.in + sum.out > 0) return { kind: 'tokens', in: sum.in, out: sum.out }
  if ((part?.projects.get(project)?.uncounted ?? 0) > 0) {
    const whole = bucketSum(part, project)
    if (!whole || whole.in + whole.out === 0) return { kind: 'uncounted' }
  }
  return { kind: 'none' }
}

/** Several tools' figures as one: their tokens added, else calculating, else not counted, else none. */
function combine(figures) {
  let tokensIn = 0
  let tokensOut = 0
  let any = false
  for (const f of figures) {
    if (f.kind !== 'tokens') continue
    any = true
    tokensIn += f.in
    tokensOut += f.out
  }
  if (any) return { kind: 'tokens', in: tokensIn, out: tokensOut }
  for (const kind of ['counting', 'uncounted']) if (figures.some((f) => f.kind === kind)) return { kind }
  return { kind: 'none' }
}

// a tool the reply has nothing to say about: no part, and Claude Code's mode is ready
const unknown = (tool, mode, timeline) => tool !== 'claude-code' && mode === 'ready' && !partOf(timeline, tool)

/**
 * Each counted tool with time in `tools`: its own figure for the project over [fromMs, toMs). A block (`block`) leaves
 * Copilot out: its tokens sit where its chat ended, never spread over the work.
 */
export function figuresFor({ mode, timeline, project, tools, fromMs, toMs, block = false }) {
  const out = new Map()
  for (const tool of COUNTED_TOOLS) {
    if (!hasTime(tools, tool) || (block && tool === 'copilot') || unknown(tool, mode, timeline)) continue
    out.set(tool, toolFigure({ tool, mode, timeline, project, fromMs, toMs }))
  }
  return out
}

/** A lane's or a block's figure: every counted tool with time in it, added (figuresFor says which). */
export function figureFor(input) {
  const { mode } = input
  if (mode === 'hidden' || mode === 'off') return { kind: mode }
  return combine([...figuresFor(input).values()])
}

// whether a tool's part holds tokens or a chat it could not count for a project, anywhere in the reply's range
const holds = (part, project) => {
  const p = part?.projects.get(project)
  return Boolean(p) && (p.uncounted > 0 || p.in.some((n) => n > 0) || p.out.some((n) => n > 0))
}

/**
 * The projects a tool's total covers: those it has time in, then every other project of its part that holds tokens or
 * an uncounted chat and that `include` lets in (the card's lens; every project by default). Each project once.
 */
function totalProjects({ tool, timeline, byProject, include = () => true }) {
  const timed = [...(byProject ?? [])].filter(([, lane]) => hasTime(lane.tools, tool)).map(([project]) => project)
  const seen = new Set(timed)
  const part = partOf(timeline, tool)
  const rest = [...(part?.projects.keys() ?? [])].filter((project) => !seen.has(project) && include(project) && holds(part, project))
  return { timed, all: [...timed, ...rest] }
}

/**
 * Each counted tool's figure for the tools line: over every project in its part of the reply, with agent time or without
 * (Copilot's review runs in throwaway folders, a chat in a folder no agent session names), and over the projects it has
 * time in. `include` narrows the projects without time to the card's lens. A tool with neither has no entry.
 */
export function toolFigures({ mode, timeline, byProject, include }) {
  const out = new Map()
  for (const tool of COUNTED_TOOLS) {
    if (unknown(tool, mode, timeline)) continue
    const { timed, all } = totalProjects({ tool, timeline, byProject, include })
    if (!all.length) continue
    if (mode === 'hidden' || mode === 'off') {
      if (timed.length) out.set(tool, { kind: mode })
      continue
    }
    out.set(tool, combine(all.map((project) => toolFigure({ tool, mode, timeline, project }))))
  }
  return out
}

/** The total's figure: every counted tool's figure (toolFigures) added, and how many Claude Code chats of those projects could not be counted. */
export function totalFigure({ mode, timeline, byProject, include }) {
  let uncounted = 0
  for (const project of totalProjects({ tool: 'claude-code', timeline, byProject, include }).all) uncounted += timeline?.projects.get(project)?.uncounted ?? 0
  const figures = toolFigures({ mode, timeline, byProject, include })
  if (!figures.size) return { figure: null, uncounted: 0 }
  if (mode === 'hidden' || mode === 'off') return { figure: { kind: mode }, uncounted: 0 }
  // while Claude Code is still calculating, or could count nothing, the total says so rather than a part of it
  if (figures.has('claude-code') && (mode === 'counting' || mode === 'uncounted')) return { figure: { kind: mode }, uncounted }
  return { figure: combine([...figures.values()]), uncounted }
}

// F3: the tokens chart, one number per chart bucket, from the parts the total adds; null unless tokens are ready and the buckets divide
export function tokenSeries({ mode, timeline, byProject, include, chartBucketMs }) {
  if (mode !== 'ready' || !timeline) return null
  const k = chartBucketMs / timeline.bucketMs
  if (!Number.isInteger(k) || k < 1) return null
  const series = new Array(Math.ceil(timeline.buckets / k)).fill(0)
  for (const tool of COUNTED_TOOLS) {
    if (unknown(tool, mode, timeline) || toolMode(tool, mode, timeline) !== 'ready') continue
    const part = partOf(timeline, tool)
    for (const project of totalProjects({ tool, timeline, byProject, include }).all) {
      const p = part?.projects.get(project)
      if (!p) continue
      for (let i = 0; i < timeline.buckets; i++) series[Math.floor(i / k)] += (p.in[i] ?? 0) + (p.out[i] ?? 0)
    }
  }
  return series
}

const tokenTotal = (figure) => formatTokens(figure.in + figure.out)

// `mac` (#787, All): the Mac whose tokens the figure counts, named before them
export function sumText(figure, { mac = null } = {}) {
  const head = ' of agent time'
  const on = mac ? ` · ${mac}:` : ' ·'
  switch (figure?.kind) {
    case 'tokens': return `${head}${on} ${tokenTotal(figure)} tokens`
    case 'counting': return `${head}${on} calculating…`
    case 'uncounted': return `${head}${on} not counted`
    case 'none': return `${head}${on} no tokens counted`
    default: return head
  }
}

const tokenWords = (figure) => {
  switch (figure?.kind) {
    case 'tokens': return `${tokenTotal(figure)} tokens`
    case 'counting': return 'calculating…'
    case 'uncounted': return 'not counted'
    case 'none': return 'no tokens counted'
    default: return ''
  }
}

const showsTokens = (figure) => figure != null && figure.kind !== 'off' && figure.kind !== 'hidden'

// a tool's own words: its tokens, or why it has none
const toolWords = (tool, figure) => (figure?.kind === 'none' ? NONE_WORDS[tool] : tokenWords(figure))

/**
 * One entry per tool with time, in the card's order: its name and the rest of the line ("5h 47m · 2.2M tokens").
 * `figure` is Claude Code's; `figures` (toolFigures) has Copilot's and OpenCode's, and a tool it lacks shows its time only.
 * A counted tool with no time but tokens in the range (or a figure on its way) shows its tokens alone ("190k tokens").
 */
export function toolsLine({ byTool, figure, uncounted, mode, figures }) {
  const lines = []
  const tokensOn = mode !== 'off' && mode !== 'hidden'
  for (const tool of TOOL_ORDER) {
    const ms = byTool?.get(tool) ?? 0
    const own = tool === 'claude-code' ? figure : tool === 'other' ? null : figures?.get(tool)
    const timed = ms > 0
    // without time, a tool is on the line only for tokens, or for why the ones it holds are not in yet
    if (!timed && !(tokensOn && showsTokens(own) && own.kind !== 'none')) continue
    const parts = timed ? [formatDuration(ms)] : []
    if (tokensOn && tool !== 'other') {
      if (tool === 'claude-code') {
        if (showsTokens(own)) parts.push(tokenWords(own))
        if (mode === 'ready' && uncounted > 0 && own?.kind !== 'uncounted') parts.push(`${plural(uncounted, 'chat')} not counted`)
      } else if (showsTokens(own)) parts.push(toolWords(tool, own))
    }
    lines.push({ name: TOOL_LABELS[tool], rest: parts.join(' · '), tool, time: timed ? formatDuration(ms) : '' })
  }
  return lines
}

export function laneTail(workMs, figure) {
  const time = formatDuration(workMs)
  switch (figure?.kind) {
    case 'tokens': return `${time} · ${tokenTotal(figure)}`
    case 'counting': return `${time} · calculating…`
    case 'uncounted': return `${time} · not counted`
    case 'none': return `${time} · —`
    default: return time
  }
}

/**
 * What a lane with tokens says about its tools that have none to show: "Copilot's 1h 5m counted when its chats end",
 * "OpenCode's 20m not counted", "Claude Code's 1h still calculating". A tool with no tokens and nothing wrong (none)
 * adds nothing, except Copilot, whose tokens come later.
 */
const lagSuffix = (tools, figures) => {
  const groups = { pending: [], uncounted: [], counting: [] }
  for (const tool of COUNTED_TOOLS) {
    const f = figures?.get(tool)
    if (!f || !hasTime(tools, tool)) continue
    const name = `${TOOL_LABELS[tool]}'s ${formatDuration(tools.get(tool))}`
    if (f.kind === 'none' && tool === 'copilot') groups.pending.push(name)
    else if (f.kind === 'uncounted') groups.uncounted.push(name)
    else if (f.kind === 'counting') groups.counting.push(name)
  }
  const parts = [
    ...(groups.pending.length ? [`${groups.pending.join(' and ')} ${COPILOT_LANE_WORDS}`] : []),
    ...(groups.uncounted.length ? [`${groups.uncounted.join(' and ')} not counted`] : []),
    ...(groups.counting.length ? [`${groups.counting.join(' and ')} still calculating`] : []),
  ]
  return parts.length ? `; ${parts.join('; ')}` : ''
}

/**
 * The lane's title and the start of its aria-label. `figure` is the lane's (figureFor); `figures` its tools' own
 * (figuresFor), which say what a tool without tokens is waiting for.
 */
export function laneSentence({ project, workMs, chats, tools, figure, figures }) {
  const head = `${displayProject(project)}: ${formatDuration(workMs)} of agent time over ${plural(chats, 'chat')}`
  if (!showsTokens(figure)) return head
  const counted = figures ? [...figures.keys()] : COUNTED_TOOLS.filter((tool) => hasTime(tools, tool))
  if (!counted.length) return head
  if (figure.kind === 'tokens') return `${head} · ${tokenWords(figure)} (${inOutText(figure)})${lagSuffix(tools, figures)}`
  // a Copilot-only lane says when its tokens come
  if (figure.kind === 'none' && counted.length === 1 && counted[0] === 'copilot') return `${head} · Copilot: ${COPILOT_LANE_WORDS}`
  return `${head} · ${tokenWords(figure)}${figure.kind === 'none' ? lagSuffix(tools, figures) : ''}`
}

/** A block's tooltip: its times, length and tokens. Copilot's tokens are never in a block, and its tip says so. */
export function blockTip({ from, to, ms, figure, tools, figures }) {
  const head = `${from}–${to} · ${formatDuration(ms)}`
  if (!showsTokens(figure)) return head
  const copilot = hasTime(tools, 'copilot') ? ` · ${COPILOT_BLOCK_WORDS}` : ''
  if (figure.kind === 'tokens') return `${head} · ${tokenWords(figure)} (${inOutText(figure)})${copilot}`
  const others = figures ? figures.size > 0 : hasTime(tools, 'claude-code') || hasTime(tools, 'opencode')
  if (figure.kind === 'none' && !others) return `${head}${copilot}`
  return `${head} · ${tokenWords(figure)}${copilot}`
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
