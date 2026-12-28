// public/timeline.js
// The lane function behind the launcher's agents picture (release 4, ruling T2). Pure: no DOM, clock or fetch.
// Release 5 extends this module with the timeline's drawing; quiet stretches are returned on purpose for it.
import { toolOf } from './dash-tokens.js'

const MINUTE = 60_000
// A silence shorter than this stays solid: Claude Code and Copilot report often, any other agent less so.
const quietAfterMs = (agent) => {
  const tool = toolOf(agent)
  return tool === 'claude-code' || tool === 'copilot' ? 3 * MINUTE : 10 * MINUTE
}

const ms = (value) => {
  if (value == null) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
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
    const started = ms(span.started_at)
    if (started == null) continue
    const endedAt = ms(span.ended_at ?? span.effective_ended_at)
    const open = endedAt == null
    const end = open ? nowMs : endedAt
    const own = row != null && row.session === span.session
    let lastSign = ms(span.last_active_at) ?? started
    const hostTool = own && open ? ms(row.host_tool_at) : null
    if (hostTool != null && hostTool > lastSign) lastSign = hostTool
    lastSign = Math.min(Math.max(lastSign, started), end)
    const claimHeld = own && open && (ms(row.claim_until) ?? -Infinity) > nowMs
    const solidToEnd = claimHeld || end - lastSign < quietAfterMs(span.agent)
    const parts = solidToEnd
      ? [{ kind: 'solid', from: started, to: end }]
      : [{ kind: 'solid', from: started, to: lastSign }, { kind: 'quiet', from: lastSign, to: end }]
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
