// public/timeline.js
// The lane function behind the launcher's agents picture (release 4, ruling T2). Pure above the painter: no DOM, clock or fetch.
// Release 5 extends this module with the timeline's drawing; quiet stretches are returned on purpose for it.
// Release 5: the one solid rule (`claimEnds`) behind pills, the session header and charts, and the sweep that makes a lane's pills.
// Release 5: the timeline painter and its hover card follow the model's words; they touch only the host they are given (L1, K6).
import { agentTimeSeries, formatDuration, toolOf } from './dash-tokens.js'
import { HOME_ONE_LINE_MAX, homeAskRoom } from './layout.js'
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
// The time from `from` to now, never below zero: a clock set back leaves stamps after now.
const upTo = (nowMs, from) => Math.max(0, nowMs - from)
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
      turn: running ? `turn running ${formatDuration(upTo(nowMs, turnAt))}` : 'no turn running',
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
    rails.push({ ask: askIdOf(entry), title, askedAt, from: Math.min(Math.max(askedAt, startMs), nowMs), to: nowMs })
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
        messages.push({ id: message.id, at: created, deliveredAt: ms(message.delivered_at), open: message.status === 'open', text: message.text ?? '' })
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
  return { text, since: formatDuration(upTo(nowMs, askedAt)) }
}

// Agents' spans that can still draw or word something: a claim open or ending in the window, or ending in the minute of
// an open ask's start (the waiting line's "Stopped"), and each session's newest claim (its lane's place and last task).
// The rest of the 30 days of history draws nothing, so it is not read on each paint.
function drawable(spans, cards, startMs) {
  let cutoff = startMs
  for (const card of cards) {
    for (const entry of card.asks ?? []) {
      const askedAt = ms(currentAskAt(entry))
      if (askedAt != null) cutoff = Math.min(cutoff, Math.floor(askedAt / MINUTE) * MINUTE)
    }
  }
  const newest = new Map()
  for (const span of spans) {
    if (!span) continue
    const known = newest.get(span.session)
    if (!known || (ms(span.started_at) ?? -Infinity) > (ms(known.started_at) ?? -Infinity)) newest.set(span.session, span)
  }
  return spans.filter((span) => {
    if (!span) return false
    const end = ms(span.ended_at ?? span.effective_ended_at)
    return end == null || end >= cutoff || newest.get(span.session) === span
  })
}

const latestMoment = (lane) => Math.max(-Infinity, ...lane.pills.map((p) => p.from), ...lane.rails.map((r) => r.askedAt), ...lane.marks.map((m) => m.at))
const STATE_ORDER = ['working', 'waiting', 'quiet']
// Home's active band: working, waiting, and a quiet lane that holds an answer its agent has not picked up
const isActive = (lane) => lane.state !== 'quiet' || lane.held === true

// Release 5, design 5, L7, L8, L11, L13, L14, L15, V2 and K6: the timeline's model, pure and keyed by its records and
// the minute. Lanes are working, then waiting, then quiet, and keep the last paint's order inside a group.
export function buildTimeline(input) {
  // release 6: 'home' is Agents' model with a tall flag on each lane and no waiting line
  const view = input.view === 'session' ? 'session' : input.view === 'home' ? 'home' : 'agents'
  const nowMs = input.nowMs
  const startMs = nowMs - WINDOW_MS
  const guest = Boolean(input.guest)
  const all = Boolean(input.all)
  const frontSession = input.frontSession ?? null
  const spansRead = Array.isArray(input.spans)
  const error = !spansRead && Boolean(input.historyError)
  const cards = (input.cards ?? []).filter(Boolean)
  const spans = view !== 'session' && spansRead ? drawable(input.spans, cards, startMs) : spansRead ? input.spans : []
  // Agents keys and reads only the records of its lanes' sessions, so a record the lens hides never redraws it
  const sessionsOf = new Set([...cards.flatMap((card) => [...(card.sessions ?? []), card.session, card.row?.session]), ...spans.map((span) => span?.session)])
  const ours = (record) => view === 'session' || sessionsOf.has(record?.session)
  const rows = (input.rows ?? []).filter((row) => row && ours(row))
  const items = (input.items ?? []).filter((item) => item && ours(item))
  const snapshot = guest ? null : input.messages ?? null
  const countable = cards.map((card) => input.countable?.(card) !== false)

  const keyOf = (lanes) => {
    const digest = {
      view, guest, all, frontSession, error, unread: !spansRead,
      spans: spans.map((s) => [s?.id, s?.session, s?.started_at, s?.last_active_at, s?.ended_at, s?.effective_ended_at]),
      cards: cards.map((c, i) => [
        c.id, c.base, c.place, Boolean(c.unreported), (c.asks ?? []).map(askIdOf), (c.answered ?? []).map(askIdOf), (c.held ?? []).map(askIdOf),
        (c.children ?? []).map((child) => child?.state ?? null), countable[i],
      ]),
      rows: rows.map((r) => [r.session, r.claim_until, r.host_tool_at, r.host_turn_at, r.host_idle_at, r.last_call_at, r.detail, r.doing]),
      items: items.map((it) => [it.id, it.status, it.reply, it.replied_at, it.onHold === true]),
      messages: [...(input.messages?.open ?? []), ...(input.messages?.closed ?? [])].filter(ours).map((m) => [m?.id, m?.status, m?.delivered_at]),
      lanes: lanes.map((lane) => [lane.key, lane.mac, lane.grey, lane.live != null]),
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
    // an ask held under the Undo line (an item or its card's plan row) has left the rails, but is still the lane's
    const holding = (card?.held ?? []).length > 0 || items.some((item) => item.onHold === true && sessions.has(item.session))
    let latest = null
    for (const span of parts.laneSpans) if (latest == null || (ms(span.started_at) ?? -Infinity) > (ms(latest.started_at) ?? -Infinity)) latest = span
    return {
      key,
      session,
      sessions: [...sessions],
      project,
      branch,
      state,
      // Home: a held answer, or one not picked up yet, keeps a lane that would go quiet in the active band
      held: view === 'home' && state === 'quiet' && ((card?.answered ?? []).length > 0 || holding),
      holding,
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
  // Home keeps a lane whose ask is held, so its box does not leave during the hold
  const drawn = (lane) => lane.pills.length > 0 || lane.rails.length > 0 || lane.marks.length > 0 || (view === 'home' && lane.holding)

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
  if (view !== 'session') {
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
  // Home draws two bands: working and waiting together, then quiet. An answer (waiting to working) or a new ask moves
  // no lane, so the active band keeps the last paint's order across its two states; a lane new to it joins at its end
  const bandOf = (lane) => (view === 'home' ? (isActive(lane) ? 0 : 1) : STATE_ORDER.indexOf(lane.state))
  for (let band = 0; band < (view === 'home' ? 2 : STATE_ORDER.length); band++) {
    const group = lanes.filter((lane) => bandOf(lane) === band)
      .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || latestMoment(b) - latestMoment(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const byKey = new Map(group.map((lane) => [lane.key, lane]))
    for (const key of pinLaneOrder(input.order ?? [], group.map((lane) => ({ session: lane.key })))) ordered.push(byKey.get(key))
  }
  // the live line stays on the lane that carries it while that lane works, so an answer shifts no lane below it
  const first = (view === 'home' && ordered.find((lane) => lane.key === input.live && lane.state === 'working')) || ordered.find((lane) => lane.state === 'working')
  if (first) {
    const { turn, last } = liveWords(first.row, nowMs)
    const sentence = first.row?.detail ?? ''
    const words = [turn, last].filter(Boolean).join(' · ')
    first.live = sentence || words ? { sentence, words } : null
  }
  if (view === 'home') {
    // H3: 6 px taller while the session has an open (a rail), answered (an answer mark) or held ask, so nothing jumps on an answer
    // a plan row has no answer mark: its card's answered entry (not picked up yet) keeps the lane tall instead
    const rowAnswered = new Set(cards.filter((card) => (card.answered ?? []).some((entry) => entry?.kind === 'row')).map((card) => card.id))
    for (const lane of ordered) {
      lane.tall = lane.rails.length > 0 || lane.marks.some((mark) => mark.mark === 'answer') || rowAnswered.has(lane.key) || lane.holding
      lane.wait = null
    }
  }

  const quiet = []
  if (view !== 'session') {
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
      // a message closed before pickup (withdrawn) waits on nothing and has no words of its own
      if (message.deliveredAt == null && !message.open) continue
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
  // in All the lane's own Mac name ("studio") first, as the lane's name says it; else the row's machine, else the page's Mac
  const place = `${whoOf(lane.project, lane.branch)} · ${lane.mac ?? lane.machine ?? macLabel}`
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
    const waiting = guest ? null : lane.messages.find((m) => m.deliveredAt == null && m.open)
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
      dot: 'waits', title: rail.title, kind: 'Waits on you', lines: [`Asked ${t(rail.askedAt)}, ${d(upTo(nowMs, rail.askedAt))} ago.`],
      time: `open since ${t(rail.askedAt)} · ${d(upTo(nowMs, rail.askedAt))}`, place,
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

// LP "Pill label": words dropped from the end of a cut label before its ellipsis.
const SMALL_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'from', 'by', 'with', 'then', 'into', 'at', 'on', 'in', 'each', 'its', 'their'])

// A pill's side padding in px: style.css's .tl-pill, 12 px left and 8 px right.
const PILL_PAD = 20

// Release 5, LP "Pill label": a pill's label cut at a whole word inside its padding and cap, or none.
export function pillLabel(text, widthPx, measure) {
  if (!(widthPx >= 52)) return null
  const room = widthPx - PILL_PAD
  if (measure(text) <= room) return text
  const words = fitLabel(text, room, measure, { minWords: 2 }).replace(/…$/, '').split(/\s+/).filter(Boolean)
  for (;;) {
    const last = words[words.length - 1]
    if (last == null) break
    if (SMALL_WORDS.has(last.toLowerCase())) {
      words.pop()
      continue
    }
    const bare = last.replace(/[,;:.]+$/, '')
    if (bare === last) break
    if (bare) words[words.length - 1] = bare
    else words.pop()
  }
  if (words.length < 2) return null
  const cut = `${words.join(' ')}…`
  return measure(cut) <= room ? cut : null
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const TICK = 'M4.5 7.8 6.6 9.9 10.6 5.6'
const BUBBLE = 'M3 4.5h9v5.5H7l-2.5 2v-2H3z'
const pct = (value) => `${value.toFixed(3)}%`

// The painter's state per host: the last key, the elements by key, and what the hover card reads (L1, L11).
const painted = new WeakMap()
// The hover card's state per host (spec 4.3).
const hovers = new WeakMap()

function make(doc, tag, attrs = {}, parent = null) {
  const node = doc.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  if (parent) parent.appendChild(node)
  return node
}

function makeSvg(doc, viewBox, attrs, parent) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value)
  parent.appendChild(svg)
  return svg
}

// L1: every write below happens only when the value changed.
function setAttr(node, name, value) {
  if (value == null) {
    if (node.hasAttribute(name)) node.removeAttribute(name)
  } else if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text
}
function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden
}
// The style last written per element: a browser reads "60.000%" back as "60%", so the written text is compared.
const written = new WeakMap()
function setStyle(node, prop, value) {
  let styles = written.get(node)
  if (!styles) written.set(node, (styles = {}))
  if (styles[prop] === value && node.style[prop] !== '') return
  styles[prop] = value
  node.style[prop] = value
}

// Puts `children` first inside `parent`, in this order, moving only what is out of place (L1).
function order(parent, children) {
  let cursor = parent.firstChild
  for (const child of children) {
    if (cursor === child) cursor = cursor.nextSibling
    else parent.insertBefore(child, cursor)
  }
}

function capitalise(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text
}

// The picture's fixed parts: the grid lines and the axis (spec 4.1, 4.4).
function buildFrame(doc, view, quietOutside) {
  const tl = make(doc, 'div', { class: 'tl', 'data-view': view, 'data-win': String(WINDOW_MS), role: 'img' })
  const grid = make(doc, 'div', { class: 'tl-grid', 'aria-hidden': 'true' }, tl)
  for (let i = 1; i <= 5; i += 1) {
    const line = make(doc, 'i', i % 2 === 0 ? { 'data-solid': '' } : {}, grid)
    line.style.left = pct((i / 6) * 100)
  }
  const axis = make(doc, 'div', { class: 'tl-axis', 'aria-hidden': 'true' })
  // release 6 (H9): Home's quiet words are a button to Agents, built outside the picture by buildHost (the picture is
  // role="img" and its axis aria-hidden, so a control in them has no name for a reader); everywhere else a span
  const quiet = view === 'session' || quietOutside ? null : make(doc, 'span', { class: 'tl-quiet' }, axis)
  if (quiet) quiet.hidden = true
  const ticks = make(doc, 'div', { class: 'tl-ticks' }, axis)
  // the sketch's last word: "now" in bold under the now line, its right edge on the line (the ticks' right edge)
  for (const [left, word] of [[0, '30m ago'], [100 / 3, '20m'], [200 / 3, '10m'], [100, 'now']]) {
    const tick = make(doc, 'span', left === 100 ? { class: 'tl-tick-now' } : {}, ticks)
    tick.style.left = left === 0 ? '0%' : pct(left)
    tick.textContent = word
  }
  tl.appendChild(axis)
  const now = make(doc, 'span', { class: 'tl-now', 'aria-hidden': 'true' }, tl)
  return { tl, grid, axis, quiet, now }
}

function buildHost(host, view, deps) {
  const doc = host.ownerDocument
  host.replaceChildren()
  const parts = { view, rows: new Map() }
  if (view !== 'session') {
    const head = make(doc, 'div', { class: 'tl-head' }, host)
    make(doc, 'h3', {}, head).textContent = deps.title ?? 'Last 30 minutes'
    if (deps.headExtra) head.appendChild(deps.headExtra)
    const legend = make(doc, 'ul', { class: 'tl-legend', 'aria-hidden': 'true' }, head)
    const working = make(doc, 'li', { 'data-key': 'working' }, legend)
    parts.swatches = make(doc, 'span', { class: 'tl-swatches' }, working)
    working.appendChild(doc.createTextNode('Working'))
    make(doc, 'li', { 'data-key': 'quiet' }, legend).textContent = 'Quiet'
    make(doc, 'li', { 'data-key': 'waits' }, legend).textContent = 'Waits on you'
    parts.slots = null
  } else {
    parts.laneHead = make(doc, 'h3', { class: 'sp-lane-head' }, host)
    parts.laneHeadText = doc.createTextNode('')
    parts.laneHead.appendChild(parts.laneHeadText)
    parts.laneHeadGap = make(doc, 'span', { class: 'visually-hidden' }, parts.laneHead)
    parts.laneHeadTurn = make(doc, 'span', { class: 'sp-turn' }, parts.laneHead)
  }
  Object.assign(parts, buildFrame(doc, view, Boolean(deps.onQuiet)))
  host.appendChild(parts.tl)
  if (view !== 'session' && deps.onQuiet) {
    // H9: the button follows the picture in the host, so it is a real control; the CSS puts it in the axis row's name column
    parts.quiet = make(doc, 'button', { class: 'tl-quiet', type: 'button' }, host)
    parts.quiet.hidden = true
    parts.quiet.addEventListener('click', () => deps.onQuiet())
  }
  if (view === 'session') {
    // Part 3: the log sits outside `.tl`, so the picture keeps no tab stop (K6) while Tab reaches the log.
    parts.log = make(doc, 'ol', { class: 'tl-log', tabindex: '0', 'aria-label': 'Last 30 minutes' }, host)
  }
  parts.empty = make(doc, 'p', { class: 'tl-empty' }, host)
  parts.empty.hidden = true
  // The host's own `hidden` (pull request 1's mount) goes on the first paint.
  host.hidden = false
  return parts
}

// K6: a lane's parts are hidden from the reader; the role="img" description speaks for them.
function buildRow(doc, view) {
  const row = make(doc, 'div', { class: 'tl-row' })
  const parts = { row, pills: new Map(), rails: new Map(), marks: new Map(), words: new Map(), live: null, wait: null }
  if (view !== 'session') {
    parts.who = make(doc, 'span', { class: 'tl-who', 'aria-hidden': 'true' }, row)
    parts.whoText = doc.createTextNode('')
    parts.who.appendChild(parts.whoText)
    parts.svg = makeSvg(doc, '0 0 12 12', {}, parts.who)
    parts.shape = null
  }
  parts.track = make(doc, 'div', { class: 'tl-track', 'aria-hidden': 'true' }, row)
  return parts
}

function paintWho(doc, parts, lane, deps) {
  setText(parts.whoText, lane.who)
  const tool = toolOf(lane.row?.agent ?? lane.pills[0]?.agent ?? null)
  setAttr(parts.svg, 'data-tool', tool)
  const d = deps.toolShape(tool)
  // F3: a tool with no shape draws a circle.
  const want = d ? 'path' : 'circle'
  if (!parts.shape || parts.shape.localName !== want) {
    parts.shape?.remove()
    parts.shape = doc.createElementNS(SVG_NS, want)
    if (want === 'circle') {
      parts.shape.setAttribute('cx', '6')
      parts.shape.setAttribute('cy', '6')
      parts.shape.setAttribute('r', '4.5')
    }
    parts.svg.appendChild(parts.shape)
  }
  if (d) setAttr(parts.shape, 'd', d)
}

function paintPill(doc, el, pill, model, slot, lane) {
  let node = el
  if (!node) {
    node = make(doc, 'div', { class: 'tl-pill' })
    make(doc, 'span', { class: 'tl-label' }, node)
    make(doc, 'span', { class: 'tl-helpers' }, node).hidden = true
    make(doc, 'span', { class: 'tl-tail' }, node).hidden = true
  }
  setAttr(node, 'data-slot', slot)
  setAttr(node, 'data-span', pill.key)
  setAttr(node, 'data-from', String(pill.from))
  setAttr(node, 'data-solid-to', String(pill.solidTo))
  setAttr(node, 'data-to', String(pill.to))
  setStyle(node, 'left', pct(((pill.from - model.startMs) / WINDOW_MS) * 100))
  setStyle(node, 'width', pct(((pill.to - pill.from) / WINDOW_MS) * 100))
  const helpers = node.querySelector('.tl-helpers')
  const word = pill.live && lane.helpers > 0 ? `${lane.helpers} helper${lane.helpers === 1 ? '' : 's'}` : ''
  setText(helpers, word)
  setHidden(helpers, !word)
  const tail = node.querySelector('.tl-tail')
  if (pill.to === pill.solidTo) setHidden(tail, true)
  else {
    setStyle(tail, 'width', pct(((pill.to - pill.solidTo) / (pill.to - pill.from)) * 100))
    setHidden(tail, false)
  }
  return node
}

function paintRail(doc, el, rail, model) {
  const node = el ?? make(doc, 'div', { class: 'tl-rail' })
  setAttr(node, 'data-ask', rail.ask)
  setAttr(node, 'data-from', String(rail.from))
  setStyle(node, 'left', pct(((rail.from - model.startMs) / WINDOW_MS) * 100))
  setStyle(node, 'width', pct(((rail.to - rail.from) / WINDOW_MS) * 100))
  return node
}

function paintMark(doc, el, mark, model) {
  let node = el
  if (!node) {
    node = make(doc, 'span', { class: 'tl-mark', 'data-mark': mark.mark })
    // LP Marks: a tick for a done note, a bubble for a message; an answer is drawn by its styles, its words beside it.
    if (mark.mark !== 'answer') {
      const svg = makeSvg(doc, '0 0 15 15', { fill: 'none', stroke: 'currentColor', 'stroke-width': mark.mark === 'done' ? '1.5' : '1.3' }, node)
      const path = doc.createElementNS(SVG_NS, 'path')
      path.setAttribute('d', mark.mark === 'done' ? TICK : BUBBLE)
      svg.appendChild(path)
    }
  }
  setAttr(node, 'data-at', String(mark.at))
  // a clock set back leaves stamps after now: they are drawn at the now line, never past it
  const at = Math.min(mark.at, model.endMs)
  if (mark.mark === 'answer') {
    const from = Math.min(Math.max(mark.from, model.startMs), model.endMs)
    setAttr(node, 'data-from', String(from))
    setAttr(node, 'data-place', mark.place)
    setStyle(node, 'left', pct(((from - model.startMs) / WINDOW_MS) * 100))
    setStyle(node, 'width', pct((Math.max(0, at - from) / WINDOW_MS) * 100))
  } else setStyle(node, 'left', pct(((at - model.startMs) / WINDOW_MS) * 100))
  return node
}

// An answer's words: their own node after the answer's 1 px line, from where it starts (proof finding A: inside the
// line they had its colour for their ground and spilled out of its box).
function paintWords(doc, el, mark, model) {
  let node = el
  if (!node) {
    node = make(doc, 'span', { class: 'tl-mark-words' })
    node.hidden = true
  }
  setAttr(node, 'data-for', markKey(mark))
  const from = Math.min(Math.max(mark.from, model.startMs), model.endMs)
  setStyle(node, 'left', pct(((from - model.startMs) / WINDOW_MS) * 100))
  return node
}

const markKey = (mark) => `${mark.mark}@${mark.at}`

// Patches one keyed group of a track: creates what is new, removes what left, keeps the rest (L1).
function patchGroup(map, list, keyOf, paint) {
  const seen = new Set()
  const nodes = []
  for (const entry of list) {
    const key = keyOf(entry)
    if (seen.has(key)) continue
    seen.add(key)
    const node = paint(map.get(key) ?? null, entry)
    map.set(key, node)
    nodes.push(node)
  }
  for (const [key, node] of map) {
    if (!seen.has(key)) {
      node.remove()
      map.delete(key)
    }
  }
  return nodes
}

function paintRow(doc, parts, lane, model, state) {
  const { row, track } = parts
  setAttr(row, 'data-lane', lane.key)
  setAttr(row, 'data-state', lane.state)
  setAttr(row, 'data-tall', lane.tall ? 'true' : null)
  setAttr(row, 'data-held', lane.held ? 'true' : null)
  // V2: an offline Mac's lane takes today's grey.
  if (row.classList.contains('mac-stale') !== lane.grey) row.classList.toggle('mac-stale', lane.grey)
  if (parts.who) paintWho(doc, parts, lane, state.deps)
  const slot = String(state.deps.slotOf(lane.project))
  const pills = patchGroup(parts.pills, lane.pills, (p) => p.key, (el, pill) => paintPill(doc, el, pill, model, slot, lane))
  const rails = patchGroup(parts.rails, lane.rails, (r) => r.ask, (el, rail) => paintRail(doc, el, rail, model))
  const marks = patchGroup(parts.marks, lane.marks, markKey, (el, mark) => paintMark(doc, el, mark, model))
  patchGroup(parts.words, lane.marks.filter((m) => m.mark === 'answer'), markKey, (el, mark) => paintWords(doc, el, mark, model))
  // C106 item 3: the track holds what the readbacks measure against its box; the marks sit in the row's plot column
  // beside it, so a mark on the now line reaches into the row's room past now and never widens the track.
  order(track, [...pills, ...rails])
  const marked = marks.flatMap((node) => {
    const words = parts.words.get(`${node.getAttribute('data-mark')}@${node.getAttribute('data-at')}`)
    return words ? [node, words] : [node]
  })

  // Design 5: the live line under the first working lane (Agents only).
  const wantLive = model.view !== 'session' && lane.live != null
  if (wantLive && !parts.live) {
    parts.live = make(doc, 'div', { class: 'tl-live' })
    parts.liveText = doc.createTextNode('')
    parts.live.appendChild(parts.liveText)
    parts.liveWords = make(doc, 'span', { class: 'tl-live-words' }, parts.live)
  } else if (!wantLive && parts.live) {
    parts.live.remove()
    parts.live = null
  }
  if (parts.live) setText(parts.liveWords, lane.live.sentence && lane.live.words ? ` · ${lane.live.words}` : lane.live.words)
  // L7: the waiting line under a waiting lane, on Agents and the session page.
  if (lane.wait && !parts.wait) {
    parts.wait = make(doc, 'div', { class: 'tl-wait' })
    parts.waitText = doc.createTextNode('')
    parts.wait.appendChild(parts.waitText)
    parts.waitSince = make(doc, 'span', { class: 'tl-wait-since' }, parts.wait)
  } else if (!lane.wait && parts.wait) {
    parts.wait.remove()
    parts.wait = null
  }
  if (parts.wait) {
    setText(parts.waitText, lane.wait.text)
    setText(parts.waitSince, ` · ${lane.wait.since}`)
  }
  order(row, [parts.who, track, ...marked, parts.live, parts.wait].filter(Boolean))
}

function paintLog(doc, log, lane, model, state) {
  const rows = lane ? sessionLog(lane, { nowMs: model.endMs, guest: state.guest }) : []
  const items = [...log.children]
  rows.forEach((entry, i) => {
    let li = items[i]
    if (!li) {
      li = make(doc, 'li', { class: 'tl-log-row' }, log)
      make(doc, 'i', {}, li)
      make(doc, 'span', { class: 'tl-log-label' }, li)
      make(doc, 'span', { class: 'tl-log-time' }, li)
      make(doc, 'span', { class: 'tl-log-length' }, li)
    }
    setAttr(li, 'data-kind', entry.kind)
    const [swatch, label, time, length] = li.children
    setAttr(swatch, 'data-slot', entry.kind === 'solid' ? String(state.deps.slotOf(lane.project)) : null)
    setText(label, entry.label)
    setText(time, entry.time)
    setText(length, entry.length)
  })
  for (const li of items.slice(rows.length)) li.remove()
}

// LP's label rule, the live line and the answers' words: what depends on the track's width. Writes only these.
function fit(state) {
  const { parts, model } = state
  if (!model || model.error || model.empty) return
  const measure = state.measure
  for (const lane of model.lanes) {
    const rowParts = parts.rows.get(lane.key)
    if (!rowParts) continue
    const trackW = rowParts.track.getBoundingClientRect().width
    const pxOf = (ms) => (trackW * ms) / WINDOW_MS
    for (const pill of lane.pills) {
      const node = rowParts.pills.get(pill.key)
      if (!node) continue
      // a bar narrower than its padding would draw wider than its time, past the now line: it drops the padding
      setAttr(node, 'data-narrow', pxOf(pill.to - pill.from) < PILL_PAD ? '' : null)
      const label = node.querySelector('.tl-label')
      // LP Quiet tail: the tail has no label, so the label sits on the solid part only.
      let px = pill.solidTo > pill.from ? pxOf(pill.solidTo - pill.from) : 0
      const helpers = node.querySelector('.tl-helpers')
      if (px > 0 && !helpers.hidden) px -= measure(helpers.textContent) + 13
      // a done or message mark drawn on the labelled part: the label (its pill's 12 px left and 8 px right padding
      // inside px) ends before the mark's 15 px box and its 2 px ring
      for (const mark of lane.marks) {
        const at = Math.min(mark.at, model.endMs)
        if (mark.mark !== 'answer' && at > pill.from && at < pill.solidTo) px = Math.min(px, pxOf(at - pill.from) - 4)
      }
      const text = px > 0 ? pillLabel(pill.label, px, measure) : null
      if (text) setText(label, text)
      setHidden(label, !text)
    }
    if (rowParts.live && lane.live) {
      const { sentence, words } = lane.live
      const suffix = sentence && words ? ` · ${words}` : words
      const running = lane.pills.find((p) => p.live && !p.unreported) ?? lane.pills.find((p) => p.live)
      let start = running ? Math.min(((running.from - model.startMs) / WINDOW_MS) * 100, 40) : 0
      let room = (trackW * (100 - start)) / 100
      if (room - measure(suffix) < 150) {
        start = 0
        room = trackW
      }
      // a margin, not a padding: the line's box, and the ground behind it, hold only its letters
      setStyle(rowParts.live, 'marginLeft', pct(Math.max(0, start)))
      setStyle(rowParts.live, 'maxWidth', pct(100 - Math.max(0, start)))
      setText(rowParts.liveText, sentence ? fitLabel(sentence, room - measure(suffix), measure) : '')
    }
    for (const mark of lane.marks) {
      if (mark.mark !== 'answer') continue
      const wordsEl = rowParts.words.get(markKey(mark))
      if (!wordsEl) continue
      // under a pill the pill holds the place above the line, and the lane is only 6 px taller: no words there
      if (mark.place === 'under') {
        setHidden(wordsEl, true)
        continue
      }
      const gap = pxOf(Math.max(0, Math.min(mark.at, model.endMs) - Math.min(Math.max(mark.from, model.startMs), model.endMs)))
      // LP Answered ask: the words show only when the gap leaves 22 px to spare after them and the two 7 px ends.
      const fits = (text) => gap - 14 - measure(text) >= 22
      const long = `asked you · ${formatDuration(mark.at - mark.from)}`
      const text = fits(long) ? long : fits('asked you') ? 'asked you' : null
      if (text) setText(wordsEl, text)
      setHidden(wordsEl, !text)
    }
  }
}

function measurer(host, state) {
  if (state.deps.measure) return state.deps.measure
  return (text) => {
    let span = state.measureEl
    if (!span || !span.isConnected) {
      span = make(host.ownerDocument, 'span', { class: 'tl-measure', 'aria-hidden': 'true' }, host)
      state.measureEl = span
    }
    if (span.textContent !== text) span.textContent = text
    return span.getBoundingClientRect().width
  }
}

/**
 * Release 5, L1, L11, K6, L7, L8, L14, L15 and V2: paints a timeline model into its host (Agents' `#agentsTimeline` or
 * a session page's `.sp-lane`), patched in place by key. The same model key writes nothing.
 */
export function paintTimeline(host, model, deps) {
  let state = painted.get(host)
  if (state && state.key === model.key && state.parts.view === model.view) {
    state.deps = deps
    state.guest = Boolean(deps.guest)
    state.macLabel = deps.macLabel ?? 'This Mac'
    return
  }
  const doc = host.ownerDocument
  if (!state || state.parts.view !== model.view) {
    state?.observer?.disconnect()
    state = { key: null, model: null, parts: buildHost(host, model.view, deps), observer: null, measureEl: null }
    painted.set(host, state)
  }
  state.deps = deps
  state.guest = Boolean(deps.guest)
  state.macLabel = deps.macLabel ?? 'This Mac'
  state.measure = measurer(host, state)
  state.key = model.key
  state.model = model
  const { parts } = state
  const { tl } = parts

  setAttr(tl, 'data-now', String(model.endMs))
  setAttr(tl, 'data-all', model.all ? 'true' : 'false')
  // K6: the one description of the picture.
  setAttr(tl, 'aria-label', describeTimeline(model))

  if (parts.swatches) {
    // LP Legend: one swatch per project slot of the lanes, in lane order, at most six; stone with no lane.
    const slots = []
    for (const lane of model.lanes) {
      const slot = deps.slotOf(lane.project)
      if (!slots.includes(slot) && slots.length < 6) slots.push(slot)
    }
    const sig = JSON.stringify(slots)
    if (parts.slots !== sig) {
      parts.slots = sig
      parts.swatches.replaceChildren(...(slots.length ? slots : [null]).map((slot) => make(doc, 'i', slot == null ? {} : { 'data-slot': String(slot) })))
    }
  }

  const blank = model.error || model.empty
  setHidden(tl, blank)
  setText(parts.empty, blank ? (model.error ? 'History unavailable' : 'No agent work in the last 30 minutes') : '')
  setHidden(parts.empty, !blank)
  if (parts.quiet) {
    setText(parts.quiet, model.quietWord)
    // a button outside the picture stays shown while the picture is hidden, so it hides with it
    setHidden(parts.quiet, !model.quietWord || blank)
  }

  const lanes = model.lanes
  const seen = new Set()
  const rowNodes = []
  for (const lane of lanes) {
    if (seen.has(lane.key)) continue
    seen.add(lane.key)
    let rowParts = parts.rows.get(lane.key)
    if (!rowParts) {
      rowParts = buildRow(doc, model.view)
      parts.rows.set(lane.key, rowParts)
    }
    paintRow(doc, rowParts, lane, model, state)
    rowNodes.push(rowParts.row)
  }
  for (const [key, rowParts] of parts.rows) {
    if (!seen.has(key)) {
      rowParts.row.remove()
      parts.rows.delete(key)
    }
  }
  order(tl, [parts.grid, ...rowNodes, parts.axis, parts.now])

  if (model.view === 'session') {
    const lane = lanes[0] ?? null
    setText(parts.laneHeadText, `Working ${formatDuration(solidMs(lane))} of the last 30m`)
    const turn = lane?.state === 'working' && lane.turn ? capitalise(lane.turn) : ''
    setText(parts.laneHeadGap, turn ? '. ' : '')
    setText(parts.laneHeadTurn, turn)
    setHidden(parts.laneHeadGap, !turn)
    setHidden(parts.laneHeadTurn, !turn)
    setHidden(parts.laneHead, model.error)
    setHidden(parts.log, model.error)
    paintLog(doc, parts.log, model.error ? null : lane, model, state)
  }

  fit(state)
  if (!state.observer && typeof globalThis.ResizeObserver === 'function') {
    // L1: a resize re-fits the labels, the live line and the answers' words, and writes nothing else.
    state.observer = new globalThis.ResizeObserver(() => fit(state))
    state.observer.observe(tl)
  }
  const hover = hovers.get(host)
  if (hover?.current && !hover.current.isConnected) hover.hide()
}

/**
 * Release 5, spec 4.3: one hover card per host for a pill, its tail, a rail or a mark, from a mouse only ("never on
 * touch or keyboard"). `avoid()` is the bottom of what the card must not cover above its target; `floor()` the top of
 * the strip, which the card stays 8 px above.
 */
export function installTimelineHover(host, deps) {
  if (hovers.has(host)) return
  const doc = host.ownerDocument
  const card = make(doc, 'div', { class: 'tl-hover', 'aria-hidden': 'true' }, doc.body)
  card.hidden = true
  const head = make(doc, 'div', { class: 'tl-hover-head' }, card)
  const dot = make(doc, 'i', { class: 'tl-hover-dot' }, head)
  const title = make(doc, 'strong', { class: 'tl-hover-title' }, head)
  const kind = make(doc, 'span', { class: 'tl-hover-kind' }, head)
  const hover = { card, current: null, pill: null, hide: null }
  hover.hide = () => {
    card.hidden = true
    hover.pill?.removeAttribute('data-hover')
    hover.current = null
    hover.pill = null
  }
  hovers.set(host, hover)

  host.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return
    const target = event.target instanceof Element ? event.target.closest('.tl-tail, .tl-pill, .tl-rail, .tl-mark, .tl-mark-words') : null
    if (!target || !host.contains(target)) return
    if (target === hover.current) return
    const state = painted.get(host)
    const laneKey = target.closest('.tl-row')?.getAttribute('data-lane')
    const lane = state?.model?.lanes.find((l) => l.key === laneKey)
    const pill = target.closest('.tl-pill')
    let ref = null
    if (target.classList.contains('tl-tail')) ref = { kind: 'tail', key: pill?.getAttribute('data-span') ?? '' }
    else if (target.classList.contains('tl-pill')) ref = { kind: 'pill', key: target.getAttribute('data-span') ?? '' }
    else if (target.classList.contains('tl-rail')) ref = { kind: 'rail', key: target.getAttribute('data-ask') ?? '' }
    else if (target.classList.contains('tl-mark-words')) ref = { kind: 'mark', key: target.getAttribute('data-for') ?? '' }
    else ref = { kind: 'mark', key: `${target.getAttribute('data-mark')}@${target.getAttribute('data-at')}` }
    const info = lane ? hoverCard(ref, lane, { nowMs: state.model.endMs, guest: state.guest, macLabel: state.macLabel }) : null
    hover.hide()
    if (!info) return
    dot.setAttribute('data-dot', info.dot)
    if (info.dot === 'working' || info.dot === 'done') dot.setAttribute('data-slot', String(state.deps.slotOf(lane.project)))
    else dot.removeAttribute('data-slot')
    title.textContent = info.title
    kind.textContent = info.kind
    const lines = [...info.lines.map((text) => ['tl-hover-line', text]), ['tl-hover-meta', info.time], ['tl-hover-meta', info.place]]
    card.replaceChildren(head, ...lines.map(([cls, text]) => {
      const p = make(doc, 'p', { class: cls })
      p.textContent = text
      return p
    }))
    card.hidden = false
    hover.current = target
    if (pill) {
      pill.setAttribute('data-hover', 'true')
      hover.pill = pill
    }
    const r = target.getBoundingClientRect()
    const h = card.getBoundingClientRect().height
    let top = r.top - 10 - h
    if (top < deps.avoid()) top = r.bottom + 10
    top = Math.min(top, deps.floor() - 8 - h)
    const left = Math.max(8, Math.min(r.left + Math.min(r.width / 2, 80) - 24, window.innerWidth - 280 - 12))
    card.style.top = `${top}px`
    card.style.left = `${left}px`
  })
  host.addEventListener('pointerout', (event) => {
    if (!hover.current) return
    const to = event.relatedTarget
    if (to instanceof Node && hover.current.contains(to)) return
    hover.hide()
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

// ── Release 6: Home's timeline (H2-H4)
// The stage under the ask is arithmetic on these heights (px), never a measurement of the drawn box.
export const BAND_H = 74
export const HOME_ROWS = Object.freeze({ full: 26, tight: 24, tall: 6, live: 20, head: 36, headTight: 30, line: 24, empty: 26, axis: 20, lineNarrow: 36 })
// the gap above #homeTimeline: --sp-6 beside the queue, --sp-3 at 1180 or narrower
export const HOME_GAP = Object.freeze({ wide: 32, narrow: 12 })
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** H3: Tight folds the lanes that neither work nor wait. */
export function foldTight(lanes) {
  const shown = []
  const folded = []
  for (const lane of lanes) (isActive(lane) ? shown : folded).push(lane)
  return { shown, folded }
}

const rowsHeight = (lanes, row) => lanes.reduce((sum, lane) => sum + row + (lane.tall ? HOME_ROWS.tall : 0), 0)

/** H2-H4: the height a stage takes. `narrow` is the window at HOME_ONE_LINE_MAX or narrower (the line's rule above). */
export function homeTimelineHeight({ lanes, stage, band, live, narrow = false }) {
  if (stage === 'gone') return 0
  if (stage === 'line') return narrow ? HOME_ROWS.lineNarrow : HOME_ROWS.line
  const bandH = band ? BAND_H : 0
  if (!lanes.length) return HOME_ROWS.head + HOME_ROWS.empty + bandH
  if (stage === 'tight') return HOME_ROWS.headTight + rowsHeight(foldTight(lanes).shown, HOME_ROWS.tight) + HOME_ROWS.axis
  return HOME_ROWS.head + rowsHeight(lanes, HOME_ROWS.full) + (live ? HOME_ROWS.live : 0) + HOME_ROWS.axis + bandH
}

// each Full form ranks apart: band and live line 0, band 1, live line 2, Full 3; then Tight 4, one-line 5, Gone 6
const stageRank = ({ stage, band, live }) => (stage === 'full' ? (band ? (live ? 0 : 1) : live ? 2 : 3) : stage === 'tight' ? 4 : stage === 'line' ? 5 : 6)

/** H2: the first stage that fits `room` wins; a paint (loosen false: every poll and every forced frame, T24) never picks a looser stage than `previous`. */
export function pickHomeStage({ room, lanes, width, calm, canBand, previous = null, loosen = true }) {
  const anyLive = lanes.some((lane) => Boolean(lane.live))
  // H6: calm Home shows the timeline Full with band at any width, and may scroll
  if (calm) return { stage: 'full', band: Boolean(canBand), live: anyLive }
  const poll = Boolean(previous) && !loosen
  // H2, T24: a paint may tighten, never loosen, so it never adds the band or the live line the last pick left out
  const live = anyLive && (!poll || previous.live)
  const band = Boolean(canBand) && (!poll || previous.band)
  const narrow = width <= HOME_ONE_LINE_MAX
  const list = narrow
    ? [{ stage: 'line', band: false, live: false }]
    : [
        ...(band ? [{ stage: 'full', band: true, live }] : []),
        ...(live ? [{ stage: 'full', band: false, live: true }] : []),
        { stage: 'full', band: false, live: false },
        ...(lanes.length ? [{ stage: 'tight', band: false, live: false }] : []),
        { stage: 'line', band: false, live: false },
      ]
  const floor = poll ? stageRank(previous) : 0
  for (const candidate of list) {
    if (stageRank(candidate) < floor) continue
    if (homeTimelineHeight({ lanes, ...candidate, narrow }) <= room) return candidate
  }
  return { stage: 'gone', band: false, live: false }
}

/** LP: the one-line form; lanes that don't fit give way, the last working lane first and waiting lanes last. */
export function lineForm(lanes, budget) {
  const active = lanes.filter(isActive)
  const keep = new Set(active)
  const giveWay = [...active.filter((lane) => lane.state !== 'waiting').reverse(), ...active.filter((lane) => lane.state === 'waiting').reverse()]
  for (const lane of giveWay) {
    if (keep.size <= Math.max(0, budget)) break
    keep.delete(lane)
  }
  const shown = active.filter((lane) => keep.has(lane))
  return { shown, moreWorking: active.length - shown.length, quiet: lanes.length - active.length }
}

/**
 * LP: the last 24 hours, one column an hour, each project's share stacked; `sum` is the band's figure (P5). With no
 * `project` each column is the whole lens's solid time, agentTimeSeries(…, null, ctx), and a span with no project is
 * the column's last part, `project: null`. `ctx` is agentTimeSeries' ({ rows }), so a held claim counts as on Agents.
 */
export function hourBand(spans, nowMs, project = null, ctx = {}) {
  const startMs = nowMs - DAY_MS
  const list = Array.isArray(spans) ? spans : []
  const projects = project ? [project] : [...new Set(list.map((span) => span.project ?? null))].filter((p) => p !== null)
  const series = projects.map((p) => ({ project: p, ms: agentTimeSeries(list, startMs, nowMs, HOUR_MS, p, ctx) }))
  const whole = project ? null : agentTimeSeries(list, startMs, nowMs, HOUR_MS, null, ctx)
  const hours = Array.from({ length: 24 }, (_, i) => {
    const parts = series.filter((s) => (s.ms[i] ?? 0) > 0).map((s) => ({ project: s.project, ms: s.ms[i] }))
    const named = parts.reduce((sum, part) => sum + part.ms, 0)
    const rest = whole ? (whole[i] ?? 0) - named : 0
    if (rest > 0) parts.push({ project: null, ms: rest })
    return { ms: named + Math.max(0, rest), parts }
  })
  const sum = hours.reduce((total, hour) => total + hour.ms, 0)
  return { startMs, endMs: nowMs, hours, sum, max: Math.max(0, ...hours.map((hour) => hour.ms)) }
}

/** H2, U9: the room under the ask for the timeline: Home's room (homeAskRoom) less row 1 and the gap. */
export function homeTimelineRoom(viewportHeight, { askHeight, gap, ...parts }) {
  return Math.max(0, homeAskRoom(viewportHeight, parts) - askHeight - gap)
}

const HOME_TITLE = 'Agents, last 30 minutes'
// the one-line form: an item is an 8 px dot, its name (at most 88 px), a 120 px lane and 6 px gaps between, 22 px apart; the head and the tail keep 260 px
const LINE_ITEM_W = 250
const LINE_ENDS_W = 260
const HOUR_PX = 40

/**
 * T18: the lanes the one-line form has room for, from the window's width: Home's column is the window less the 64 px
 * rail, at most main's 1460 px, less main's side padding (--sp-6 each side, --sp-4 at 1279 px or narrower), and no wider
 * than the section the CSS gives it.
 */
export function homeLineBudget(windowWidth) {
  const column = Math.min(windowWidth - 64, 1460) - (windowWidth <= 1279 ? 32 : 64)
  // the section sits under the ask and the queue only (CSS .home-timeline): 760 px at 1180 or narrower, else 720 + 48 + 280
  const cap = windowWidth <= HOME_ONE_LINE_MAX ? 760 : 1048
  return Math.max(0, Math.floor((Math.min(column, cap) - LINE_ENDS_W) / LINE_ITEM_W))
}

// the nodes each Home part holds, by key (the parts are patched in place and never rebuilt)
const homeNodes = new WeakMap()
const homeMap = (el) => {
  let map = homeNodes.get(el)
  if (!map) homeNodes.set(el, (map = new Map()))
  return map
}

// Patches one keyed list of children: makes what is new, removes what left, orders the rest, writes only a change.
function patchKeyed(parent, entries, keyOf, build, paint) {
  const map = homeMap(parent)
  const seen = new Set()
  const nodes = []
  for (const entry of entries) {
    const key = keyOf(entry)
    if (seen.has(key)) continue
    seen.add(key)
    let node = map.get(key)
    if (!node) {
      node = build(entry)
      map.set(key, node)
    }
    paint(node, entry)
    nodes.push(node)
  }
  for (const [key, node] of map) {
    if (!seen.has(key)) {
      node.remove()
      map.delete(key)
    }
  }
  order(parent, nodes)
}

const lastPillEnd = (lane, fallback) => Math.max(fallback, ...lane.pills.map((p) => p.to), ...lane.marks.map((m) => m.at))

// Tight: the lanes that neither work nor wait, one line beside the title ("cellar · main quiet 19m").
function paintFold(fold, model, slotOf) {
  const doc = fold.ownerDocument
  const { folded } = foldTight(model.lanes)
  patchKeyed(fold, folded, (lane) => lane.key, () => {
    const item = make(doc, 'span', { class: 'ht-fold-item' })
    make(doc, 'i', { class: 'ht-fold-dot' }, item)
    item.appendChild(doc.createTextNode(''))
    return item
  }, (item, lane) => {
    const minutes = Math.max(1, Math.round((model.endMs - lastPillEnd(lane, model.startMs)) / 60_000))
    setAttr(item, 'data-lane', lane.key)
    setAttr(item.firstChild, 'data-slot', String(slotOf(lane.project)))
    if (item.lastChild.data !== `${lane.who} quiet ${minutes}m`) item.lastChild.data = `${lane.who} quiet ${minutes}m`
  })
}

// The one-line form: "Last 30 min", a small lane per session that works or waits, then the counts.
function paintLine(parts, model, { budget, slotOf }) {
  const { items, more, quietLine, empty, line } = parts
  const doc = line.ownerDocument
  const { shown, moreWorking, quiet } = lineForm(model.lanes, budget)
  patchKeyed(items, shown, (lane) => lane.key, () => {
    const item = make(doc, 'span', { class: 'ht-item' })
    make(doc, 'i', { class: 'ht-dot' }, item)
    make(doc, 'span', { class: 'ht-name' }, item)
    make(doc, 'span', { class: 'ht-lane' }, item)
    return item
  }, (item, lane) => {
    const slot = String(slotOf(lane.project))
    setAttr(item, 'data-lane', lane.key)
    setAttr(item, 'data-state', lane.state)
    setAttr(item.firstChild, 'data-slot', slot)
    setText(item.children[1], lane.who)
    const track = item.lastChild
    const at = (ms) => pct(Math.max(0, Math.min(100, ((ms - model.startMs) / WINDOW_MS) * 100)))
    // the pills, then the one rail of a waiting lane (from its oldest ask to now), patched as one keyed list
    const parts = lane.pills.map((pill) => ({ key: `pill:${pill.key}`, from: pill.from, to: pill.to }))
    if (lane.state === 'waiting' && lane.rails.length) parts.push({ key: 'rail', from: Math.min(...lane.rails.map((rail) => rail.from)), to: model.endMs })
    patchKeyed(track, parts, (part) => part.key, (part) => make(doc, 'i', { class: part.key === 'rail' ? 'ht-rail' : 'ht-pill' }), (el, part) => {
      if (part.key !== 'rail') setAttr(el, 'data-slot', slot)
      setStyle(el, 'left', at(part.from))
      setStyle(el, 'width', pct(Math.max(part.key === 'rail' ? 0 : 0.5, ((part.to - part.from) / WINDOW_MS) * 100)))
    })
  })
  // a waiting lane gives way last; when one has, the count is "more", not "working"
  const giveWay = model.lanes.filter((lane) => lane.state === 'waiting' && !shown.includes(lane)).length > 0
  setText(more, moreWorking > 0 ? `+${moreWorking} ${giveWay ? 'more' : 'working'}` : '')
  setHidden(more, moreWorking <= 0)
  const quietCount = quiet + model.quiet.length
  setText(quietLine, quietCount > 0 ? `${quietCount} quiet` : '')
  setHidden(quietLine, quietCount <= 0)
  setText(empty, model.lanes.length === 0 ? 'No agent work in the last 30 minutes' : '')
  setHidden(empty, model.lanes.length > 0)
  setAttr(line, 'aria-label', describeTimeline(model))
}

function buildBand(bandEl) {
  const doc = bandEl.ownerDocument
  const cap = make(doc, 'p', { class: 'hb-cap' })
  make(doc, 'span', { class: 'hb-title' }, cap).textContent = 'Last 24 hours'
  const sum = make(doc, 'span', { class: 'hb-sum' }, cap)
  const cols = make(doc, 'div', { class: 'hb-cols', 'aria-hidden': 'true' })
  const hours = Array.from({ length: 24 }, (_, i) => make(doc, 'span', { class: 'hb-col', 'data-hour': String(i) }, cols))
  const axis = make(doc, 'div', { class: 'hb-axis', 'aria-hidden': 'true' })
  for (const word of ['24h ago', '12h', 'now']) make(doc, 'span', {}, axis).textContent = word
  bandEl.replaceChildren(cap, cols, axis)
  bandEl.dataset.sum = '0'
  return { sum, hours }
}

// The last 24 hours: one column an hour, each project's share stacked, heights summing to the column's.
function paintBand(bandEl, parts, data, slotOf) {
  const doc = bandEl.ownerDocument
  const total = data?.sum ?? 0
  setAttr(bandEl, 'data-sum', String(total))
  setText(parts.sum, total > 0 ? `${formatDuration(total)} agent time` : '')
  setHidden(parts.sum, total <= 0)
  setAttr(bandEl, 'role', 'img')
  setAttr(bandEl, 'aria-label', `Last 24 hours, ${formatDuration(total)} agent time`)
  parts.hours.forEach((col, i) => {
    const hour = data?.hours?.[i] ?? { ms: 0, parts: [] }
    setAttr(col, 'data-empty', hour.ms > 0 ? null : 'true')
    const colPx = hour.ms > 0 ? Math.max(2, Math.round((HOUR_PX * hour.ms) / data.max)) : 0
    let used = 0
    const sized = hour.parts.map((part, n) => {
      const px = n === hour.parts.length - 1 ? colPx - used : Math.round((colPx * part.ms) / hour.ms)
      used += px
      return { project: part.project, px }
    })
    patchKeyed(col, sized, (part) => part.project ?? '', () => make(doc, 'i', { class: 'hb-block' }), (block, part) => {
      setAttr(block, 'data-project', part.project ?? '')
      setAttr(block, 'data-slot', part.project == null ? null : String(slotOf(part.project)))
      setStyle(block, 'height', `${Math.max(0, part.px)}px`)
    })
  })
}

/** Release 6 (H1): Home's timeline, built once and painted in place; the stage is the arithmetic above. */
export function installHomeTimeline({ host, slotOf, toolShape, measure, band, laneOfAsk, onQuiet, room, width, calm, canBand, guest, macLabel }) {
  host.classList.add('home-timeline')
  host.setAttribute('aria-label', HOME_TITLE)
  const doc = host.ownerDocument
  const full = make(doc, 'div', { class: 'ht-full' })
  const fold = make(doc, 'p', { class: 'ht-fold' })
  const line = make(doc, 'div', { class: 'ht-line', role: 'img' })
  const lineHead = make(doc, 'span', { class: 'ht-line-head' }, line)
  lineHead.textContent = 'Last 30 min'
  const items = make(doc, 'span', { class: 'ht-items', 'aria-hidden': 'true' }, line)
  const more = make(doc, 'span', { class: 'ht-more' }, line)
  const quietLine = make(doc, 'span', { class: 'ht-quiet' }, line)
  const empty = make(doc, 'span', { class: 'ht-empty' }, line)
  more.hidden = true
  quietLine.hidden = true
  empty.hidden = true
  const bandEl = make(doc, 'div', { class: 'ht-band' })
  const bandParts = buildBand(bandEl)
  host.replaceChildren(full, line, bandEl)
  let last = null
  let previous = null
  let front = null
  let bandData = null

  function fit(loosen) {
    if (!last) return
    const next = pickHomeStage({ room: room(), lanes: last.lanes, width: width(), calm: calm(), canBand: canBand() && bandData !== null, previous, loosen })
    previous = next
    setAttr(host, 'data-stage', next.stage)
    setAttr(host, 'data-band', String(next.band))
    setAttr(host, 'data-live', String(next.live))
  }

  function applyFront() {
    const key = front && last ? laneOfAsk(front, last) : null
    for (const el of host.querySelectorAll('.tl-row')) {
      const on = key !== null && el.dataset.lane === key
      if (el.classList.contains('tl-front') !== on) el.classList.toggle('tl-front', on)
    }
  }

  return {
    element: () => host,
    paint(model) {
      last = model
      // the band moves by the minute, as the lanes' key does, so a poll inside a minute writes nothing
      bandData = canBand() ? band(Math.floor(model.endMs / 60_000) * 60_000) : null
      paintTimeline(full, model, { slotOf, toolShape, measure, title: HOME_TITLE, headExtra: fold, onQuiet, guest: Boolean(guest?.()), macLabel: macLabel?.() })
      paintFold(fold, model, slotOf)
      // the budget comes from the window, never from .ht-line, which is display: none until fit() picks 'line'
      paintLine({ items, more, quietLine, empty, line }, model, { budget: homeLineBudget(width()), slotOf })
      paintBand(bandEl, bandParts, bandData, slotOf)
      applyFront()
      // T24: a paint never loosens, a poll's or a forced frame's (an answer's, a press's, an Undo's); only refit() does
      fit(false)
    },
    setFront(askId) {
      front = askId ?? null
      applyFront()
    },
    refit: () => fit(true),
  }
}
