// public/timeline.js
// The lane function behind the launcher's agents picture (release 4, ruling T2). Pure: no DOM, clock or fetch.
// Release 5 extends this module with the timeline's drawing; quiet stretches are returned on purpose for it.
// Release 5: the one solid rule (`claimEnds`) behind pills, the session header and charts, and the sweep that makes a lane's pills.
import { toolOf } from './dash-tokens.js'

const MINUTE = 60_000

// The timeline's window: the last 30 minutes (release 5, L2).
export const WINDOW_MS = 1_800_000

// A silence shorter than this stays solid: Claude Code and Copilot report often, any other agent less so.
// Release 5, L2: the grace of the one solid rule.
export function graceMs(agent) {
  const tool = toolOf(agent)
  return tool === 'claude-code' || tool === 'copilot' ? 3 * MINUTE : 10 * MINUTE
}

// release 5: the same words as src/store.ts's CHILD_OVER, so a helper counts as the server counts it
const CHILD_OVER = /^(done|finished|complete|completed|failed|failure|error|errored|stopped|cancelled|canceled|killed|aborted|exited|ended|succeeded|success|merged|passed|shipped|resolved|closed|skipped)\b/i

// Release 5: a helper is running unless its free-text state starts with an ending word, as the server reads it.
export function childIsRunning(child) {
  return !CHILD_OVER.test((child?.state ?? '').trim())
}

const ms = (value) => {
  if (value == null) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

const TAIL_MIN_MS = 60_000

// Release 5, L2 and L12: the one solid rule. Solid from the start to the last sign of life (raised to the own row's
// host_tool_at on a live claim), solid to the end under the grace or while the row's claim_until holds, then a tail.
// Returns epoch ms, or null when the start does not parse.
export function claimEnds(span, { nowMs, row = null, listed = true }) {
  const startMs = ms(span?.started_at)
  if (startMs == null) return null
  const endedAt = ms(span.ended_at ?? span.effective_ended_at)
  // a session no longer listed cannot be live: its open claim ends where a cold claim does (CLAIM_COLD_MS, 30 minutes)
  const open = endedAt == null && listed
  const coldEnd = Math.min(nowMs, (ms(span.last_active_at) ?? startMs) + 30 * MINUTE)
  const tailEndMs = endedAt != null ? endedAt : open ? nowMs : coldEnd
  const own = row != null && row.session === span.session
  let lastSign = ms(span.last_active_at) ?? startMs
  const hostTool = own && open ? ms(row.host_tool_at) : null
  if (hostTool != null && hostTool > lastSign) lastSign = hostTool
  lastSign = Math.min(Math.max(lastSign, startMs), tailEndMs)
  const held = own && open && (ms(row.claim_until) ?? -Infinity) > nowMs
  const solidEndMs = held || tailEndMs - lastSign < graceMs(span.agent) ? tailEndMs : lastSign
  return { startMs, solidEndMs, tailEndMs, live: open, held }
}

// Release 5, L2: a claim's solid piece for the charts, unclipped, or nothing.
export function solidSegments(span, ctx) {
  const ends = claimEnds(span, ctx)
  if (!ends || ends.solidEndMs <= ends.startMs) return []
  return [{ from: ends.startMs, to: ends.solidEndMs }]
}

// Release 5, L2: one lane's pills in the window. Solid beats a tail and the later claim wins; a claim that comes back
// after another gets a second pill; a tail under 60 s is dropped.
export function buildLane(spans, { nowMs, windowMs = WINDOW_MS, rows = [], listed = () => true }) {
  if (!Array.isArray(spans)) return []
  const windowStart = nowMs - windowMs
  const pieces = []
  for (const span of spans) {
    if (!span) continue
    const row = (rows ?? []).find((r) => r?.session === span.session) ?? null
    const ends = claimEnds(span, { nowMs, row, listed: listed(span.session) })
    if (!ends) continue
    const claim = `${span.session}@${span.started_at}`
    const owner = { claim, span, ends }
    if (ends.solidEndMs > ends.startMs) pieces.push({ kind: 'solid', from: ends.startMs, to: ends.solidEndMs, owner })
    if (ends.tailEndMs > ends.solidEndMs) pieces.push({ kind: 'tail', from: ends.solidEndMs, to: ends.tailEndMs, owner })
  }
  const cuts = new Set([windowStart, nowMs])
  for (const piece of pieces) {
    for (const edge of [piece.from, piece.to]) if (edge > windowStart && edge < nowMs) cuts.add(edge)
  }
  const edges = [...cuts].sort((a, b) => a - b)
  const pills = []
  let current = null
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const from = edges[i]
    const to = edges[i + 1]
    let winner = null
    for (const piece of pieces) {
      if (piece.from > from || piece.to < to) continue
      if (
        winner == null ||
        (piece.kind === 'solid' && winner.kind === 'tail') ||
        (piece.kind === winner.kind && piece.owner.ends.startMs > winner.owner.ends.startMs)
      ) winner = piece
    }
    if (winner == null) {
      current = null
      continue
    }
    const joins = current != null && current.owner === winner.owner && current.to === from &&
      !(winner.kind === 'solid' && current.to > current.solidTo)
    if (joins) {
      if (winner.kind === 'solid') current.solidTo = to
      current.to = to
    } else {
      current = { owner: winner.owner, from, solidTo: winner.kind === 'solid' ? to : from, to }
      pills.push(current)
    }
  }
  const kept = []
  for (const pill of pills) {
    if (pill.to - pill.solidTo < TAIL_MIN_MS) {
      if (pill.solidTo === pill.from) continue
      pill.to = pill.solidTo
    }
    kept.push(pill)
  }
  const counts = new Map()
  return kept.map((pill) => {
    const { claim, span, ends } = pill.owner
    const n = counts.get(claim) ?? 0
    counts.set(claim, n + 1)
    return {
      key: `${claim}:${n}`,
      claim,
      session: span.session,
      agent: span.agent,
      doing: span.doing,
      from: pill.from,
      solidTo: pill.solidTo,
      to: pill.to,
      claimStart: ends.startMs,
      claimEnd: ends.tailEndMs,
      claimSolidEnd: ends.solidEndMs,
      live: ends.live && pill.to === nowMs,
      held: ends.held,
      cut: pill.from === windowStart && ends.startMs < pill.from,
    }
  })
}

/**
 * The solid and quiet stretches of each span whose session is in `sessions`, clipped to the last `windowMs` before
 * `nowMs`, in epoch ms, sorted by `from` with solid first on a tie. `row` is the activity row of one session: its
 * `host_tool_at` raises an open span's last sign of life and a `claim_until` after now keeps an open span solid.
 */
export function laneStretches({ spans, sessions, row = null, nowMs, windowMs = 1800000 }) {
  if (!Array.isArray(spans) || !sessions) return []
  const wanted = new Set(sessions)
  const windowStart = nowMs - windowMs
  const out = []
  for (const span of spans) {
    if (!span || !wanted.has(span.session)) continue
    // Release 5, L9: the same stretches as release 4, now from the one solid rule (listed, so open means live).
    const ends = claimEnds(span, { nowMs, row })
    if (!ends) continue
    const started = ends.startMs
    const open = ends.live
    const parts = ends.solidEndMs === ends.tailEndMs
      ? [{ kind: 'solid', from: started, to: ends.tailEndMs }]
      : [{ kind: 'solid', from: started, to: ends.solidEndMs }, { kind: 'quiet', from: ends.solidEndMs, to: ends.tailEndMs }]
    const claim = `${span.session}@${span.started_at}`
    const cut = started < windowStart
    for (const part of parts) {
      const from = Math.max(part.from, windowStart)
      const to = Math.min(part.to, nowMs)
      if (to <= from) continue
      out.push({ claim, session: span.session, kind: part.kind, from, to, cut, live: open && to === nowMs, span })
    }
  }
  return out.sort((a, b) => a.from - b.from || (a.kind === b.kind ? 0 : a.kind === 'solid' ? -1 : 1))
}

/**
 * T4: a task cut at a whole word to fit `widthPx` as `measure` reads it; no CSS ellipsis (design 9 build notes).
 * A text of `minWords` words or fewer is never cut; below that floor the first `minWords` words and "…" are kept
 * even when they are wider.
 * @param {string} text
 * @param {number} widthPx
 * @param {(text: string) => number} measure
 * @param {{ minWords?: number }} [options]
 */
export function fitLabel(text, widthPx, measure, { minWords = 2 } = {}) {
  if (measure(text) <= widthPx) return text
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length <= minWords) return text
  for (let count = words.length - 1; count > minWords; count -= 1) {
    const cut = `${words.slice(0, count).join(' ')}…`
    if (measure(cut) <= widthPx) return cut
  }
  return `${words.slice(0, minWords).join(' ')}…`
}
