// public/timeline.js
// The lane function behind the launcher's agents picture (release 4, ruling T2). Pure: no DOM, clock or fetch.
// Release 5 extends this module with the timeline's drawing; quiet stretches are returned on purpose for it.
// Release 5: the one solid rule (`claimEnds`) behind pills, the session header and charts, and the sweep that makes a lane's pills.
import { formatDuration, toolOf } from './dash-tokens.js'
import { pinLaneOrder } from './lanes.js'
import { sessionMessages } from './messages.js'
import { displayProject } from './project-label.js'
import { currentAskAt } from './rowview.js'
import { laneOf } from './sessions.js'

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

// Release 5, L6: one clock for the timeline, the Mac's own hour and minute, as the 24-hour ribbon reads it.
export function clockTime(value) {
  return new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

const HOST_STAMPS = ['host_tool_at', 'host_turn_at', 'host_idle_at']
const ago = (gap) => (gap < MINUTE ? 'just now' : `${formatDuration(gap)} ago`)
const quote = (text) => `“${text}”`

// Release 5, design 5 and L15: the live line's words. Claude Code and Copilot say their turn and last tool use from
// the hook stamps; any other row says its last Agent Inbox call.
export function liveWords(row, nowMs) {
  const tool = toolOf(row?.agent)
  const turnAt = ms(row?.host_turn_at)
  const idleAt = ms(row?.host_idle_at)
  const toolAt = ms(row?.host_tool_at)
  if ((tool === 'claude-code' || tool === 'copilot') && (turnAt != null || toolAt != null || idleAt != null)) {
    const running = turnAt != null && (idleAt == null || turnAt > idleAt)
    return {
      turn: running ? `turn running ${formatDuration(nowMs - turnAt)}` : 'no turn running',
      last: toolAt != null ? `last tool use ${ago(nowMs - toolAt)}` : null,
    }
  }
  const callAt = ms(row?.last_call_at)
  return { turn: null, last: callAt != null ? `last Agent Inbox call ${ago(nowMs - callAt)}` : null }
}

// The start of a pill's solid part at full length: a pill cut by the window began with its claim.
const pillStart = (pill) => (pill.cut ? pill.claimStart : pill.from)
// The end of a pill's solid part at full length: a pill that is all tail in the window had its solid part before it.
const pillSolidEnd = (pill) => (pill.cut && pill.solidTo === pill.from ? pill.claimSolidEnd : pill.solidTo)

const askIdOf = (entry) => (entry?.kind === 'row' ? `row:${entry.row?.id}` : entry?.item?.id)
const whoOf = (project, branch) => [displayProject(project), branch].filter(Boolean).join(' · ')

// Release 5, R23: "Task not reported" wins from its start; earlier pills end there, and the 60 s tail rule runs again.
function cutAt(pills, u) {
  const kept = []
  for (const source of pills) {
    if (source.from >= u) continue
    const pill = { ...source }
    if (pill.to > u) {
      pill.to = u
      pill.solidTo = Math.min(pill.solidTo, u)
      pill.live = false
    }
    if (pill.to - pill.solidTo < TAIL_MIN_MS) {
      if (pill.solidTo === pill.from) continue
      pill.to = pill.solidTo
    }
    kept.push(pill)
  }
  return kept
}

// Release 5, L2, L4, L5, L7, L12, L13 and R23: one lane's pills, rails, marks and messages, before its words.
function laneParts({ sessions, card, laneRow, ctx }) {
  const { nowMs, startMs, spans, rows, items, guest, newest } = ctx
  const rowFor = (session) => rows.find((r) => r?.session === session) ?? (laneRow?.session === session ? laneRow : null)
  const laneSpans = spans.filter((span) => span && sessions.has(span.session))
  const laneRows = laneRow && !rows.includes(laneRow) ? [...rows, laneRow] : rows
  const listed = (session) => card != null && sessions.has(session)
  const mine = items.filter((item) => item && sessions.has(item.session))
  let pills = buildLane(laneSpans, { nowMs, rows: laneRows, listed }).map((pill) => {
    const row = rowFor(pill.session)
    const isNewest = pill.claimStart === newest.get(pill.session)
    let ending = null
    if (!pill.live) {
      let gap = Infinity
      for (const item of mine) {
        if (item.kind !== 'done' && item.kind !== 'question') continue
        const createdMs = ms(item.created_at)
        if (createdMs == null || Math.abs(createdMs - pill.claimEnd) > MINUTE || Math.abs(createdMs - pill.claimEnd) >= gap) continue
        gap = Math.abs(createdMs - pill.claimEnd)
        ending = { kind: item.kind, title: item.title ?? '', at: createdMs }
      }
    }
    return {
      ...pill,
      label: pill.doing ?? '',
      ending,
      newest: isNewest,
      orToolUse: isNewest && HOST_STAMPS.some((k) => row?.[k]),
    }
  })
  if (card?.unreported) {
    const turnAt = ms(laneRow?.host_turn_at)
    const idleAt = ms(laneRow?.host_idle_at)
    const turnStart = turnAt != null && (idleAt == null || turnAt > idleAt) ? turnAt : ms(laneRow?.host_tool_at)
    const from = Math.max(startMs, turnStart ?? startMs)
    if (from < nowMs) {
      const key = `unreported:${card.session ?? card.id}`
      pills = cutAt(pills, from)
      pills.push({
        key, claim: key, session: card.session ?? null, agent: card.agent ?? null, doing: 'Task not reported',
        from, solidTo: nowMs, to: nowMs, claimStart: turnStart ?? from, claimEnd: nowMs, claimSolidEnd: nowMs,
        live: true, held: false, cut: turnStart != null && turnStart < startMs,
        label: 'Task not reported', ending: null, newest: false, orToolUse: false, unreported: true,
      })
    }
  }
  pills.sort((a, b) => a.from - b.from)

  const rails = []
  for (const entry of card?.asks ?? []) {
    if (entry?.kind !== 'row' && (!entry?.item || entry.item.agent === 'hook')) continue
    const askedAt = ms(currentAskAt(entry))
    if (askedAt == null) continue
    const title = entry.kind === 'row' ? entry.row?.label ?? '' : entry.item.title ?? ''
    rails.push({ ask: askIdOf(entry), title, askedAt, from: Math.max(askedAt, startMs), to: nowMs })
  }

  const marks = []
  for (const item of mine) {
    if (item.kind !== 'done' || item.handoff === 1) continue
    const doneAt = ms(item.created_at)
    if (doneAt != null && doneAt >= startMs) marks.push({ mark: 'done', id: item.id, at: doneAt, title: item.title ?? '' })
  }
  const answers = new Map()
  for (const item of mine) if (item.reply && item.replied_at && item.agent !== 'hook') answers.set(item.id, item)
  for (const entry of card?.answered ?? []) {
    const item = entry?.kind === 'item' ? entry.item : null
    if (item?.reply && item.replied_at && item.agent !== 'hook' && !answers.has(item.id)) answers.set(item.id, item)
  }
  const solids = pills.filter((p) => p.solidTo > p.from)
  for (const item of answers.values()) {
    const from = ms(currentAskAt({ kind: 'item', item }))
    const repliedAt = ms(item.replied_at)
    if (from == null || repliedAt == null || repliedAt < startMs) continue
    let covered = 0
    for (const p of solids) covered += Math.max(0, Math.min(p.solidTo, repliedAt) - Math.max(p.from, from))
    const place = repliedAt > from && covered > (repliedAt - from) / 2 ? 'under' : 'gap'
    marks.push({ mark: 'answer', id: item.id, from, at: repliedAt, title: item.title ?? '', reply: item.reply, place })
  }
  const messages = []
  if (!guest) {
    for (const session of sessions) {
      const { shown, earlier } = sessionMessages(ctx.snapshot, session)
      for (const message of [...shown, ...earlier]) {
        const created = ms(message.created_at)
        if (created == null || created < startMs) continue
        messages.push({ id: message.id, at: created, deliveredAt: ms(message.delivered_at), text: message.text ?? '' })
        if (message.status === 'open' && !message.delivered_at) marks.push({ mark: 'message', id: message.id, at: created, text: message.text ?? '' })
      }
    }
    messages.sort((a, b) => a.at - b.at)
  }
  marks.sort((a, b) => a.at - b.at)
  return { pills, rails, marks, messages, laneSpans }
}

// Release 5, L7: the waiting line under a waiting lane, from its oldest rail.
function waitLine(rails, laneSpans, nowMs) {
  if (!rails.length) return null
  const askedAt = Math.min(...rails.map((rail) => rail.askedAt))
  const minute = Math.floor(askedAt / MINUTE)
  const stopped = laneSpans.some((span) => {
    const e = ms(span.ended_at ?? span.effective_ended_at)
    return e != null && Math.floor(e / MINUTE) === minute
  })
  const text = stopped ? `Stopped ${clockTime(askedAt)} to ask you` : `Waiting on you since ${clockTime(askedAt)}`
  return { text, since: formatDuration(nowMs - askedAt) }
}

const latestMoment = (lane) => Math.max(-Infinity, ...lane.pills.map((p) => p.from), ...lane.rails.map((r) => r.askedAt), ...lane.marks.map((m) => m.at))
const STATE_ORDER = ['working', 'waiting', 'quiet']

// Release 5, design 5, L7, L8, L11, L13, L14, L15, V2 and K6: the timeline's model, pure and keyed by its records and
// the minute. Lanes are working, then waiting, then quiet, and keep the last paint's order inside a group.
export function buildTimeline(input) {
  const view = input.view === 'session' ? 'session' : 'agents'
  const nowMs = input.nowMs
  const startMs = nowMs - WINDOW_MS
  const guest = Boolean(input.guest)
  const all = Boolean(input.all)
  const frontSession = input.frontSession ?? null
  const spansRead = Array.isArray(input.spans)
  const error = !spansRead && Boolean(input.historyError)
  const spans = spansRead ? input.spans : []
  const cards = (input.cards ?? []).filter(Boolean)
  const rows = (input.rows ?? []).filter(Boolean)
  const items = (input.items ?? []).filter(Boolean)
  const snapshot = guest ? null : input.messages ?? null
  const countable = cards.map((card) => input.countable?.(card) !== false)

  const keyOf = (lanes) => {
    const digest = {
      view, guest, all, frontSession, error, unread: !spansRead,
      spans: spans.map((s) => [s?.id, s?.session, s?.started_at, s?.last_active_at, s?.ended_at, s?.effective_ended_at]),
      cards: cards.map((c, i) => [
        c.id, c.base, c.place, Boolean(c.unreported), (c.asks ?? []).map(askIdOf), (c.answered ?? []).map(askIdOf),
        (c.children ?? []).map((child) => child?.state ?? null), countable[i],
      ]),
      rows: rows.map((r) => [r.session, r.claim_until, r.host_tool_at, r.host_turn_at, r.host_idle_at, r.last_call_at, r.detail, r.doing]),
      items: items.map((it) => [it.id, it.status, it.reply, it.replied_at]),
      messages: [...(input.messages?.open ?? []), ...(input.messages?.closed ?? [])].map((m) => [m?.id, m?.status, m?.delivered_at]),
      lanes: lanes.map((lane) => [lane.key, lane.mac, lane.grey]),
    }
    return `${Math.floor(nowMs / MINUTE)}|${JSON.stringify(digest)}`
  }
  if (error) {
    return { view, startMs, endMs: nowMs, all, error: true, empty: true, lanes: [], quiet: [], quietWord: '', key: keyOf([]) }
  }

  const newest = new Map()
  for (const span of spans) {
    const started = ms(span?.started_at)
    if (started != null && started > (newest.get(span.session) ?? -Infinity)) newest.set(span.session, started)
  }
  const ctx = { nowMs, startMs, spans, rows, items, guest, newest, snapshot }
  const rowFor = (session) => (session == null ? null : rows.find((r) => r.session === session) ?? null)
  const macOf = (record) => {
    const mac = input.macName?.(record)
    return typeof mac === 'string' ? mac : null
  }

  const makeLane = ({ key, session, sessions, card, project, branch, laneRow, record, greyRecord }) => {
    const parts = laneParts({ sessions, card, laneRow, ctx })
    const mac = macOf(record)
    const state = parts.rails.length ? 'waiting' : card && laneOf(card) === 'working' ? 'working' : 'quiet'
    let latest = null
    for (const span of parts.laneSpans) if (latest == null || (ms(span.started_at) ?? -Infinity) > (ms(latest.started_at) ?? -Infinity)) latest = span
    return {
      key,
      session,
      sessions: [...sessions],
      project,
      branch,
      state,
      who: mac ? `${whoOf(project, branch)} · ${mac}` : whoOf(project, branch),
      mac,
      machine: laneRow?.machine ?? null,
      grey: greyRecord == null ? false : Boolean(input.grey?.(greyRecord)),
      front: frontSession != null && session === frontSession,
      helpers: card ? (card.children ?? []).filter(childIsRunning).length : 0,
      turn: state === 'working' ? liveWords(laneRow, nowMs).turn : null,
      live: null,
      wait: state === 'waiting' ? waitLine(parts.rails, parts.laneSpans, nowMs) : null,
      lastTask: latest?.doing ?? laneRow?.doing ?? '',
      row: laneRow,
      pills: parts.pills,
      rails: parts.rails,
      marks: parts.marks,
      messages: parts.messages,
    }
  }
  const drawn = (lane) => lane.pills.length > 0 || lane.rails.length > 0 || lane.marks.length > 0

  const lanes = []
  const laneCards = new Set()
  const covered = new Set()
  for (const card of cards) for (const session of card.sessions ?? []) covered.add(session)
  const pageCards = view === 'session' ? cards.slice(0, 1) : cards.filter((card) => card.place !== 'closed')
  for (const card of pageCards) {
    const sessions = new Set(card.sessions ?? (card.session ? [card.session] : []))
    const laneRow = rowFor(card.session ?? card.row?.session) ?? card.row ?? null
    const lane = makeLane({
      key: card.id, session: card.session ?? null, sessions, card, project: card.project, branch: card.branch ?? '',
      laneRow, record: card, greyRecord: card.row ?? null,
    })
    if (view === 'session' || drawn(lane)) {
      lanes.push(lane)
      laneCards.add(card)
    }
  }
  if (view === 'agents') {
    const lapsed = new Map()
    for (const span of spans) {
      if (!span || covered.has(span.session)) continue
      const known = lapsed.get(span.session)
      if (!known || (ms(span.started_at) ?? -Infinity) > (ms(known.started_at) ?? -Infinity)) lapsed.set(span.session, span)
    }
    for (const [session, span] of lapsed) {
      const lane = makeLane({
        key: `span:${session}`, session, sessions: new Set([session]), card: null, project: span.project ?? '',
        branch: span.stream ?? '', laneRow: rowFor(session), record: span, greyRecord: span,
      })
      if (drawn(lane)) lanes.push(lane)
    }
  }

  const ordered = []
  for (const state of STATE_ORDER) {
    const group = lanes.filter((lane) => lane.state === state)
      .sort((a, b) => latestMoment(b) - latestMoment(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const byKey = new Map(group.map((lane) => [lane.key, lane]))
    for (const key of pinLaneOrder(input.order ?? [], group.map((lane) => ({ session: lane.key })))) ordered.push(byKey.get(key))
  }
  const first = ordered.find((lane) => lane.state === 'working')
  if (first) {
    const { turn, last } = liveWords(first.row, nowMs)
    const sentence = first.row?.detail ?? ''
    const words = [turn, last].filter(Boolean).join(' · ')
    first.live = sentence || words ? { sentence, words } : null
  }

  const quiet = []
  if (view === 'agents') {
    cards.forEach((card, i) => {
      if (!laneCards.has(card) && laneOf(card) === 'quiet' && countable[i]) quiet.push({ session: card.session ?? null, project: card.project })
    })
  }
  const n = quiet.length
  const quietWord = !ordered.length || !n ? ''
    : ordered.some((lane) => lane.state === 'quiet') ? `${n} more quiet`
      : n === 1 ? '1 quiet session' : `${n} quiet sessions`
  return { view, startMs, endMs: nowMs, all, error: false, empty: ordered.length === 0, lanes: ordered, quiet, quietWord, key: keyOf(ordered) }
}

// Release 5, L15: the solid time of a lane in the window, for the session header; "Task not reported" is not counted.
export function solidMs(lane) {
  let total = 0
  for (const pill of lane?.pills ?? []) if (!pill.unreported) total += pill.solidTo - pill.from
  return total
}

// Release 5, LP "Session page": the lane's log, newest first; each pill and tail at full length.
export function sessionLog(lane, { nowMs, guest = false }) {
  const t = clockTime
  const d = formatDuration
  const rows = []
  for (const rail of lane.rails) rows.push({ kind: 'ask', label: rail.title, time: t(rail.askedAt), length: 'still open', at: rail.askedAt })
  for (const pill of lane.pills) {
    const start = pillStart(pill)
    const solidEnd = pillSolidEnd(pill)
    if (solidEnd > start) {
      const length = pill.live && pill.solidTo === nowMs ? 'still open' : d(solidEnd - start)
      rows.push({ kind: 'solid', label: pill.doing ?? '', time: t(start), length, at: start })
    }
    if (pill.to > pill.solidTo) {
      rows.push({ kind: 'tail', label: 'No sign of life', time: t(solidEnd), length: pill.live ? 'still open' : d(pill.to - solidEnd), at: solidEnd })
    }
  }
  for (const mark of lane.marks) {
    if (mark.mark === 'answer') {
      const label = guest ? `Answered ${quote(mark.reply)}` : `You answered ${quote(mark.reply)}`
      rows.push({ kind: 'answer', label, time: t(mark.at), length: '', at: mark.at })
    } else if (mark.mark === 'done') {
      rows.push({ kind: 'done', label: `Handed over ${quote(mark.title)}`, time: t(mark.at), length: '', at: mark.at })
    }
  }
  if (!guest) {
    for (const message of lane.messages) {
      const label = message.deliveredAt != null ? `Your message, picked up ${t(message.deliveredAt)}` : 'Your message, not picked up yet'
      rows.push({ kind: 'message', label, time: t(message.at), length: '', at: message.at })
    }
  }
  if (!rows.length) {
    const label = lane.lastTask ? `Nothing in the last 30 minutes. Its last task: ${quote(lane.lastTask)}` : 'Nothing in the last 30 minutes.'
    return [{ kind: 'empty', label, time: '', length: '', at: nowMs }]
  }
  return rows.sort((a, b) => b.at - a.at)
}

// L5: how long after its last sign a claim ended, in words.
const claimGap = (gap) => {
  const m = Math.round(gap / MINUTE)
  if (m === 1) return '1 minute'
  return m < 60 ? `${m} minutes` : formatDuration(gap)
}

// Release 5, LP "Hover card", L4, L5, L13: the card for a pill, its tail, a rail or a mark; null when the key is gone.
export function hoverCard(target, lane, { nowMs, guest = false, macLabel = 'This Mac' }) {
  const t = clockTime
  const d = formatDuration
  const place = `${whoOf(lane.project, lane.branch)} · ${lane.machine ?? lane.mac ?? macLabel}`
  const key = target?.key
  if (target?.kind === 'pill' || target?.kind === 'tail') {
    const pill = lane.pills.find((p) => p.key === key)
    if (!pill) return null
    if (target.kind === 'pill') {
      const from = pillStart(pill)
      const solidEnd = pillSolidEnd(pill)
      const time = pill.live ? `since ${t(from)} · ${d(nowMs - from)} so far` : `${t(from)} to ${t(solidEnd)} · ${d(solidEnd - from)}`
      if (pill.unreported) return { dot: 'working', title: 'Task not reported', kind: 'Working', lines: [], time, place }
      let lines = []
      if (pill.live) {
        const { turn, last } = liveWords(lane.row, nowMs)
        const helpers = lane.helpers > 0 ? `${lane.helpers} helper${lane.helpers === 1 ? '' : 's'}` : null
        lines = [lane.row?.detail, [turn, last].filter(Boolean).join(' · '), helpers].filter(Boolean)
      } else if (pill.ending) {
        lines = [pill.ending.kind === 'done'
          ? `Handed over ${quote(pill.ending.title)} at ${t(pill.ending.at)}.`
          : `Asked ${quote(pill.ending.title)} at ${t(pill.ending.at)}.`]
      }
      return { dot: 'working', title: pill.doing ?? '', kind: 'Working', lines, time, place }
    }
    const since = t(pill.claimSolidEnd)
    const lines = [pill.orToolUse ? `No Agent Inbox call or tool use since ${since}.` : `No Agent Inbox call since ${since}.`]
    if (!pill.live && pill.claimEnd < nowMs) lines.push(`The claim ended ${claimGap(pill.claimEnd - pill.claimSolidEnd)} after that.`)
    const waiting = guest ? null : lane.messages.find((m) => m.deliveredAt == null)
    if (waiting) lines.push(`Your message from ${t(waiting.at)} is not picked up yet.`)
    const time = pill.live
      ? `${since} to now · ${d(nowMs - pill.claimSolidEnd)}`
      : `${since} to ${t(pill.claimEnd)} · ${d(pill.claimEnd - pill.claimSolidEnd)}`
    return { dot: 'quiet', title: pill.doing ?? '', kind: 'Quiet', lines, time, place }
  }
  if (target?.kind === 'rail') {
    const rail = lane.rails.find((r) => r.ask === key)
    if (!rail) return null
    return {
      dot: 'waits', title: rail.title, kind: 'Waits on you', lines: [`Asked ${t(rail.askedAt)}, ${d(nowMs - rail.askedAt)} ago.`],
      time: `open since ${t(rail.askedAt)} · ${d(nowMs - rail.askedAt)}`, place,
    }
  }
  if (target?.kind === 'mark') {
    const mark = lane.marks.find((m) => `${m.mark}@${m.at}` === key)
    if (!mark) return null
    if (mark.mark === 'done') return { dot: 'done', title: mark.title, kind: 'Handed over', lines: [], time: t(mark.at), place }
    if (mark.mark === 'answer') {
      const line = guest ? `Answered ${quote(mark.reply)}.` : `Asked you at ${t(mark.from)}. You answered at ${t(mark.at)}.`
      return { dot: 'answer', title: mark.title, kind: 'Answered', lines: [line], time: `${t(mark.from)} to ${t(mark.at)} · ${d(mark.at - mark.from)}`, place }
    }
    if (guest) return null
    return { dot: 'message', title: 'Your message', kind: 'Not picked up', lines: [mark.text], time: t(mark.at), place }
  }
  return null
}

// Release 5, K6 and L15: the one description the timeline's role="img" carries.
export function describeTimeline(model) {
  if (model.error) return 'History unavailable'
  if (model.view === 'session') return `Last 30 minutes. Working ${formatDuration(solidMs(model.lanes[0]))} of the last 30m.`
  if (!model.lanes.length) return 'No agent work in the last 30 minutes'
  const count = (state) => model.lanes.filter((lane) => lane.state === state).length
  return `Last 30 minutes: ${count('working')} working, ${count('waiting')} waiting on you, ${count('quiet')} quiet.`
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
