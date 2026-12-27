// The working-session lanes (#304, Dashboard 2.0 phase 2) and the session
// helpers the Agents home reads (#454). The Now strip they once fed is gone: the
// Dashboard's lane chips count its lanes (dashboard lanes design §3.1).
// Pure: no DOM, the clock injected as `nowMs`. One lane per WORKING session,
// from /api/activity, /api/boards and the attention set the caller already
// built; no new reads.
//
// Working is the claim and `last_call_at` alone (#45): a row whose claim is not
// idle and whose last real call (or, before its first, its start) is within the
// 30-minute claim window, or whose `claim_until` (#724: its last status call
// listed a running child) has not passed. `updated_at` is the liveness
// heartbeat and is never read here, so a session that only heartbeats folds
// into the idle count.
import { currentAskAt } from './rowview.js'
import { countsForReader, isBlockedRowAttention } from './attention.js'
import { macOf } from './mac.js'

const CLAIM_COLD_MS = 30 * 60_000 // src/store.ts CLAIM_COLD_MS
// A working lane with no call for this long says "quiet 12m" until its claim
// decays. The proposal leaves N open; 5 minutes is where freshnessTone
// (rowview.js AGING_MS) already calls a session quiet.
export const QUIET_MS = 5 * 60_000

const callAt = (row) => Date.parse(row?.last_call_at ?? row?.started_at ?? '')

export function isWorking(row, nowMs) {
  if (!row || row.idle) return false
  const at = callAt(row)
  if (Number.isFinite(at) && nowMs - at < CLAIM_COLD_MS) return true
  return nowMs < Date.parse(row.claim_until ?? '')
}

// #466: what the host's hooks say. A turn stamp newer than its idle stamp is a
// running turn while the newest host stamp is inside the hour (an interrupted
// turn fires no Stop); an idle stamp at or after the turn is a turn that ended.
// A tool stamp well after the idle stamp also means a turn runs: one a hook
// started (a third-party Stop hook that blocked, an asyncRewake) fires no
// UserPromptSubmit. The margin keeps the last tool's async PostToolUse, which
// can land just after its Stop, from reopening a turn that ended; the next tool
// stamp, at most 30 s later, still does.
const HOST_TURN_MS = 60 * 60_000
const HOST_TOOL_MARGIN_MS = 5_000
const stampAt = (iso) => {
  const at = Date.parse(iso ?? '')
  return Number.isFinite(at) ? at : null
}

/** 'busy', 'waiting' or 'unknown' (no hook stamps, or a turn gone stale). */
export function hostState(row, nowMs) {
  const idle = stampAt(row?.host_idle_at)
  const tool = stampAt(row?.host_tool_at)
  // a tool counts as a turn's start only past the margin after an idle stamp
  const toolTurn = tool !== null && (idle === null || tool - idle > HOST_TOOL_MARGIN_MS) ? tool : null
  const turn = Math.max(stampAt(row?.host_turn_at) ?? -Infinity, toolTurn ?? -Infinity)
  if (turn === -Infinity) return idle === null ? 'unknown' : 'waiting'
  if (idle !== null && idle >= turn) return 'waiting'
  return nowMs - Math.max(turn, tool ?? 0) < HOST_TURN_MS ? 'busy' : 'unknown'
}

/** Working by its claim, or by a running host turn with no claim (#466). Plan joins keep `isWorking`. */
export function isBusy(row, nowMs) {
  return isWorking(row, nowMs) || hostState(row, nowMs) === 'busy'
}

const doingText = (value) => typeof value === 'string' && value.trim() && value.trim() !== 'open' ? value.trim() : ''

// #306: a plan stamped with this session (`boards.session`, the MCP session
// that last wrote it) is its plan, the most recently updated one when several
// are. Otherwise D4's join: the most recently updated active plan with the same
// project, branch (`stream`) and agent, leaving out any plan stamped with
// another session that is still WORKING, which is that session's own lane's
// plan. A stamp naming a session that is idle or gone (or none, from an older
// server) joins, so an idle session's plan never drops off every lane.
export function linkedPlan(row, boards, working = new Set()) {
  let stamped = null
  let joined = null
  const newer = (board, best) => !best || String(board.updated_at ?? '') > String(best.updated_at ?? '')
  for (const board of boards ?? []) {
    if (board.session && board.session === row.session) {
      if (newer(board, stamped)) stamped = board
      continue
    }
    if (board.session && working.has(board.session)) continue
    if (board.project !== row.project || board.stream !== row.stream || board.agent !== row.agent) continue
    // #787: in All a session never picks up the other Mac's plan of the same name
    if (macOf(board) !== macOf(row)) continue
    if (newer(board, joined)) joined = board
  }
  return stamped ?? joined
}

// #306: the session's MCP calls over the last 30 minutes, oldest first, one
// count a minute ending at the current one. /api/activity carries the stored
// buckets (`calls`, the last counting minute `calls_at`); the clock rolls them
// here, so the bytes change only with a call. A `calls_at` ahead of the clock
// counts as now, as the store does.
export const TRACE_MINUTES = 30

export function callTrace(row, nowMs) {
  const trace = new Array(TRACE_MINUTES).fill(0)
  const counts = Array.isArray(row?.calls) ? row.calls : []
  if (!Number.isInteger(row?.calls_at) || !counts.length) return trace
  const shift = Math.max(0, Math.floor(nowMs / 60_000) - row.calls_at)
  counts.forEach((count, index) => {
    const at = TRACE_MINUTES - 1 - shift - (counts.length - 1 - index)
    if (at >= 0 && at < TRACE_MINUTES && Number.isFinite(count) && count > 0) trace[at] = count
  })
  return trace
}

// The trace drawn as one SVG path of bars on a 60 × 12 box, scaled to its
// busiest minute: static, so it redraws by attribute and never animates.
export function tracePath(trace) {
  const peak = Math.max(0, ...trace)
  if (!peak) return ''
  return trace.map((count, index) => {
    if (!count) return ''
    const height = Math.max(1, Math.round((count / peak) * 120) / 10)
    return `M${index * 2} 12v-${height}h1.5v${height}z`
  }).join('')
}

// The plan's bar: done, in progress, waiting on you (the attention predicate's
// own rows) and to do, over the same `countable` the Plans tab shows. #701: for
// a reader (public/attention.js), a step another person sees to is `others`, a
// key that is there only when one is.
export function planBar(board, nowMs, viewer = null) {
  const progress = board.progress ?? { done: 0, partial: 0, countable: 0 }
  let waiting = 0
  let others = 0
  for (const row of board.rows ?? []) {
    if (!isBlockedRowAttention(row, nowMs)) continue
    if (countsForReader(viewer, row, board.project)) waiting += 1
    else others += 1
  }
  const done = progress.done ?? 0
  const partial = progress.partial ?? 0
  const countable = progress.countable ?? 0
  const todo = Math.max(0, countable - done - partial - waiting - others)
  return {
    id: board.id,
    title: board.title,
    done,
    countable,
    segments: others ? { done, partial, waiting, others, todo } : { done, partial, waiting, todo },
  }
}

// UX pass, slice 3: a plan's steps in their own order, as the segmented bar
// draws them. One vocabulary everywhere, seven states: done, in progress
// (`progress`), needs you (`needs`), to do (`todo`), another's ask (`others`),
// not needed (`na`) and missing. Every step is in `states`; a not-needed step
// stays in place but does not count toward the total (`counts.na`). A blocked
// step needs you only while the attention predicate says so and the plan is
// not archived (an answered, snoozed or pinned step, and any blocked step of an
// archived plan, is to do). #701: for a reader, such a step another person sees
// to is `others`, waiting on them, outside Needs you; `counts.others` and
// `waitingOn` (their persons, null the owner) are there only when one is.
export function planStepStates(plan, nowMs, viewer = null) {
  const archived = plan?.status === 'archived'
  const states = []
  const counts = { done: 0, progress: 0, needs: 0, todo: 0, na: 0, missing: 0 }
  const waitingOn = []
  for (const row of plan?.rows ?? []) {
    const settled = row.status === 'done' || row.status === 'partial' || row.status === 'na' || row.status === 'missing'
    const asking = !archived && !settled && isBlockedRowAttention(row, nowMs)
    const theirs = asking && !countsForReader(viewer, row, plan.project)
    const state = row.status === 'done' ? 'done'
      : row.status === 'partial' ? 'progress'
        : row.status === 'na' ? 'na'
          : row.status === 'missing' ? 'missing'
            : theirs ? 'others'
              : asking ? 'needs'
                : 'todo'
    states.push(state)
    counts[state] = (counts[state] ?? 0) + 1
    if (theirs && !waitingOn.includes(row.person ?? null)) waitingOn.push(row.person ?? null)
  }
  return waitingOn.length ? { states, counts, waitingOn } : { states, counts }
}

// The bar's segments for one place, always in step order. Only counted steps
// (every state but `na`) are compared with `maxPerStep` (M14):
// - no counted step: nothing is drawn;
// - more counted steps than `maxPerStep`: one gapless run per stretch of equal
//   states, not-needed steps included, each growing by its length;
// - every step fits: one segment per step, not-needed steps in place;
// - the counted steps fit but not every step: one segment per counted step,
//   and the not-needed steps are not drawn. A ringed segment cannot be
//   narrower than its two borders, so a bar in step mode never draws more
//   than `maxPerStep` segments.
export function planSegments(states, maxPerStep) {
  const counted = states.filter((state) => state !== 'na')
  if (!counted.length) return { runs: false, segments: [] }
  if (counted.length > maxPerStep) {
    const segments = []
    for (const state of states) {
      const last = segments[segments.length - 1]
      if (last?.state === state) last.grow += 1
      else segments.push({ state, grow: 1 })
    }
    return { runs: true, segments }
  }
  const drawn = states.length <= maxPerStep ? states : counted
  return { runs: false, segments: drawn.map((state) => ({ state, grow: 1 })) }
}

// What the bar says in words: "3 of 7 steps done, 1 needs you, 1 in progress,
// 1 missing", leaving out a part that is zero. A not-needed step is not in the
// total (M15).
// #701: steps another person sees to "wait on" them, by `names` (whoLabel's).
export function planBarLabel(counts, names = []) {
  const others = counts.others ?? 0
  const missing = counts.missing ?? 0
  const total = counts.done + counts.progress + counts.needs + counts.todo + missing + others
  if (!total) return 'No steps to count'
  return [
    `${counts.done} of ${total} steps done`,
    counts.needs ? `${counts.needs} ${counts.needs === 1 ? 'needs' : 'need'} you` : '',
    others ? `${others} waiting on ${names.length ? names.join(', ') : 'someone else'}` : '',
    counts.progress ? `${counts.progress} in progress` : '',
    missing ? `${missing} missing` : '',
  ].filter(Boolean).join(', ')
}

const askMs = (entry) => {
  const at = Date.parse(currentAskAt(entry) ?? '')
  return Number.isFinite(at) ? at : Infinity
}

/**
 * @param {{activity: any[], boards: any[], asks: any[], nowMs: number}} input
 *   `asks` is the attention set in rail order (sortRail(attentionEntries(...))).
 */
export function buildLanes({ activity, boards, asks, nowMs, viewer = null }) {
  const lanes = []
  let idle = 0
  const working = new Set((activity ?? []).filter((row) => isWorking(row, nowMs)).map((row) => row.session))
  for (const row of activity ?? []) {
    if (!isWorking(row, nowMs)) {
      // #466: a running host turn with no claim has no lane, and is not idle either
      if (!isBusy(row, nowMs)) idle += 1
      continue
    }
    const at = callAt(row)
    const sinceMs = Math.max(0, nowMs - at)
    const board = linkedPlan(row, boards, working)
    const laneAsks = (asks ?? []).filter((entry) => entry.kind === 'item'
      ? entry.item.session === row.session
      : Boolean(board) && entry.board.id === board.id)
    // The lane is blocked on you while any of its asks waits: "waiting on you 2h".
    const oldest = laneAsks.reduce((best, entry) => (best && askMs(best) <= askMs(entry) ? best : entry), null)
    lanes.push({
      session: row.session,
      project: row.project,
      branch: row.stream ?? '',
      agent: row.agent,
      doing: doingText(row.doing) || 'No task reported yet',
      detail: typeof row.detail === 'string' ? row.detail : '',
      lastCallAt: new Date(at).toISOString(),
      sinceMs,
      quiet: sinceMs >= QUIET_MS,
      children: (Array.isArray(row.children) ? row.children : [])
        .map((child) => ({ name: String(child?.name ?? ''), doing: doingText(child?.doing) })),
      plan: board ? planBar(board, nowMs, viewer) : null,
      trace: callTrace(row, nowMs),
      asks: laneAsks,
      waiting: oldest ? { entry: oldest, ms: Number.isFinite(askMs(oldest)) ? Math.max(0, nowMs - askMs(oldest)) : 0 } : null,
    })
  }
  lanes.sort((a, b) => a.sinceMs - b.sinceMs || (a.session < b.session ? -1 : 1))
  return { lanes, idle }
}

// §10 rule 5: lane order is pinned between forced paints. Sessions still
// working keep their place, new ones append in model order, and a forced paint
// (`previous` empty) takes the model's order: newest call first.
export function pinLaneOrder(previous, lanes) {
  const present = new Set(lanes.map((lane) => lane.session))
  const kept = (previous ?? []).filter((session) => present.has(session))
  const known = new Set(kept)
  return [...kept, ...lanes.map((lane) => lane.session).filter((session) => !known.has(session))]
}

// #307: the session focus panel reads a lane and the data the Dashboard
// already has: the lane's plan, the newest item the session wrote (the source
// of its ambient PR and CI chips when it has no plan) and its recent outcomes,
// newest first as `outcomes` (relay order) has them. Its asks are the lane's
// own, from the attention set.
const FOCUS_OUTCOMES = 3

export function sessionFocus(lane, { items = [], boards = [], outcomes = [] } = {}) {
  const board = lane.plan ? boards.find((candidate) => candidate.id === lane.plan.id) ?? null : null
  let newest = null
  for (const item of items) {
    if (item.session === lane.session && (!newest || String(item.created_at ?? '') > String(newest.created_at ?? ''))) newest = item
  }
  return {
    board,
    source: board ?? newest,
    outcomes: outcomes.filter((entry) => (entry.kind === 'item'
      ? entry.item.session === lane.session
      : Boolean(board) && entry.board.id === board.id)).slice(0, FOCUS_OUTCOMES),
  }
}
