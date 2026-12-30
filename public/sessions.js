// The Dashboard's session cards (#454, design
// docs/superpowers/specs/2026-11-04-agents-home-design.md §2), split into the
// Working and Quiet lanes and the folds (dashboard lanes design §3.3, §3.4). Pure: no DOM,
// the clock injected as `nowMs`. One card per session, built from what the
// frame already read: /api/activity, the attention entries, the plans and
// (with the app's switch on only) /api/launches. Nothing is fed back: the
// asks are READ from the attention set, never counted anew. A card's state is
// its own; its asks show in the Dashboard's Needs you lane, and the card only
// counts them (dashboard lanes design §3.3, §3.4).
//
// A launch is one card, joined with its live driven presence rows, whatever
// its state, so a parked or ended launch keeps its card. Every other presence
// row (a terminal Claude Code or Copilot session, another driver's session) is
// a card of its own.
import { callTrace, hostState, isWorking, linkedPlan, planBar, planStepStates } from './lanes.js'
import { DORMANT_MS, activitySynopsis, isDormant } from './livebar.js'
import { launchSessions, launchStatus } from './launches.js'
import { relMs, rowPickup } from './rowview.js'
import { sortRail } from './attention.js'
import { deliveryState } from './messages.js'
import { isClosedFor, macOf } from './mac.js'

// The drawer's rule (#412 step 5): the newest five ended launches, and every
// one whose worktree is still on disk (#432); the rest are "Earlier sessions".
const ENDED_SHOWN = 5

const STATES = Object.freeze({
  failed: { label: 'Didn’t start', rank: 1 },
  lost: { label: 'Not responding', rank: 1 },
  starting: { label: 'Starting…', rank: 2 },
  stopping: { label: 'Stopping…', rank: 2 },
  working: { label: 'Working', rank: 3 },
  idle: { label: 'Idle', rank: 4 },
  // #466: an idle card with no evidence either way. A terminal session reports
  // only through Agent Inbox calls, so no call says nothing about whether it is
  // busy with other tools; only a driver that reports no running turn (no
  // `driven_turn`) knows its session idles.
  quiet: { label: 'Quiet', rank: 4 },
  parked: { label: 'Parked', rank: 5 },
  terminal: { label: 'In Terminal', rank: 6 },
  ended: { label: 'Ended', rank: 7 },
  dormant: { label: 'Dormant', rank: 8 },
})

const HOSTS = { copilot: 'Copilot', 'claude-code': 'Claude Code', opencode: 'OpenCode' }
export const hostLabel = (agent) => HOSTS[agent] ?? agent

const time = (iso) => {
  const at = Date.parse(iso ?? '')
  return Number.isFinite(at) ? at : null
}
const ago = (nowMs, at) => (at === null ? null : Math.max(0, nowMs - at))
const since = (ms) => (relMs(ms) === 'moments' ? '<1m' : relMs(ms))
const NO_TASK = 'No task reported yet'

// #466: what a quiet card can truthfully say about time: when it last called
// Agent Inbox, never that it has been idle that long.
function quietRecency(row, nowMs) {
  const call = time(row.last_call_at)
  if (call !== null) {
    const ms = ago(nowMs, call)
    return relMs(ms) === 'moments' ? 'last Agent Inbox call just now' : `no Agent Inbox call for ${relMs(ms)}`
  }
  const start = ago(nowMs, time(row.started_at))
  return start === null ? 'no Agent Inbox call yet' : `connected ${since(start)} · no Agent Inbox call yet`
}

// #466: the newest host hook stamp, or 0
const hostAt = (row) => Math.max(time(row?.host_turn_at) ?? 0, time(row?.host_idle_at) ?? 0, time(row?.host_tool_at) ?? 0)
const agoText = (ms) => (relMs(ms) === 'moments' ? 'just now' : `${relMs(ms)} ago`)

// A busy card with no claim: how long its turn has run, and its last tool.
// A turn a hook started (no UserPromptSubmit) has no start of its own: only its last tool.
function turnRecency(row, nowMs) {
  const turn = time(row.host_turn_at)
  const idle = time(row.host_idle_at)
  const tool = time(row.host_tool_at)
  const parts = []
  if (turn !== null && (idle === null || turn > idle)) parts.push(`turn running ${since(ago(nowMs, turn))}`)
  if (tool !== null && (turn === null || tool >= turn)) parts.push(`last tool ${agoText(ago(nowMs, tool))}`)
  return parts.join(' · ')
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const isCount = (n) => Number.isSafeInteger(n) && n >= 0

/** "worktree · 2 ahead · 5 files · 1 uncommitted", or null for a launch in its folder. */
function worktreeShort(launch) {
  if (typeof launch?.worktree_path !== 'string' || !launch.worktree_path) return null
  if (launch.worktree_removed_at) return 'worktree removed'
  const s = launch.worktree_summary
  if (!s || typeof s !== 'object' || ![s.ahead, s.behind, s.files, s.dirty].every(isCount)) return 'worktree'
  return ['worktree', `${s.ahead} ahead`, ...(s.behind ? [`${s.behind} behind`] : []), plural(s.files, 'file'), `${s.dirty} uncommitted`].join(' · ')
}

// The newest live session of a launch: the one a Message goes to.
function newest(rows) {
  let best = null
  for (const row of rows) if (!best || String(row.started_at ?? '') >= String(best.started_at ?? '')) best = row
  return best
}

// What the card says about time, from its own state.
function recency(state, { row, launch, nowMs, quiet = false }) {
  if (row && quiet) return quietRecency(row, nowMs)
  if (state === 'working') {
    const call = time(row?.last_call_at)
    if (call === null) return 'no call yet'
    const ms = ago(nowMs, call)
    return relMs(ms) === 'moments' ? 'last call just now' : `last call ${relMs(ms)} ago`
  }
  if (row && (state === 'idle' || state === 'dormant')) {
    const ms = ago(nowMs, time(row.last_call_at) ?? time(row.started_at))
    return ms === null ? '' : `idle ${since(ms)}`
  }
  if (!launch) return ''
  const at = (iso) => ago(nowMs, time(iso))
  const say = (word, ms) => (ms === null ? word : `${word} ${since(ms)}`)
  if (state === 'parked') {
    if (launch.status === 'parked') return say('parked', at(launch.parked_at))
    return say(String(launch.end_reason).startsWith('budget:') ? 'out of budget' : 'stopped', at(launch.ended_at))
  }
  if (state === 'starting') return say('started', at(launch.created_at))
  if (state === 'stopping') return say('stopping', at(launch.stop_requested_at))
  if (state === 'lost') return say('no word for', at(launch.updated_at))
  if (state === 'idle') return say('idle', at(launch.updated_at))
  return say('ended', at(launch.ended_at ?? launch.updated_at))
}

// A launch's own state, before any ask: launchStatus decides, and a running
// one is working or idle by its presence row, as a terminal session is.
function launchState(status, launch, row, nowMs) {
  switch (status.state) {
    case 'running': return row && isWorking(row, nowMs) ? 'working' : 'idle'
    case 'ended': return status.actions.includes('resume') ? 'parked' : 'ended'
    case 'handed_off': return 'terminal'
    default: return status.state
  }
}

/**
 * Every session as one card. Pure: the clock is `nowMs`.
 * @param {{activity: any[], launches?: any[] | null, boards?: any[], attention?: any[], closed?: Iterable<string>, nowMs: number}} input
 *   `activity` is the lens's /api/activity rows; `launches` is /api/launches, or null when the
 *   app's switch is off (§9: then no launch card exists); `boards` are the plans the lanes read;
 *   `attention` is the frame's attention entries.
 */
export function sessionCards({ activity, launches = null, boards = [], attention = [], answered = [], closed = [], nowMs, viewer = null }) {
  const shut = new Set(closed)
  const rows = (activity ?? []).filter((row) => row?.project)
  const working = new Set(rows.filter((row) => isWorking(row, nowMs)).map((row) => row.session))
  const asks = sortRail(attention ?? [], nowMs)
  const all = launches ?? []
  const endedLaunches = all.filter((launch) => launch.status === 'ended')
  const recent = new Set(endedLaunches.slice(0, ENDED_SHOWN))
  const kept = (launch) => recent.has(launch) || Boolean(launch.worktree_path && !launch.worktree_removed_at)
  const claimed = new Set()
  const cards = []

  // Each card first, from its own session or launch; its asks are attributed after, once every card exists.
  const finish = (card, row) => {
    if (card.base === 'working') {
      card.children = (Array.isArray(row?.children) ? row.children : [])
        .map((child) => ({
          name: String(child?.name ?? ''),
          doing: typeof child?.doing === 'string' ? child.doing : '',
          // status()'s optional per-subagent state (#454: once shown only in the Live drawer)
          state: typeof child?.state === 'string' ? child.state : '',
        }))
      card.trace = callTrace(row, nowMs)
    }
    card.activeAt = Math.max(time(row?.last_call_at) ?? 0, time(row?.started_at) ?? 0, time(card.launch?.updated_at) ?? 0, hostAt(row))
    cards.push(card)
  }

  for (const launch of all) {
    const live = launchSessions(launch, rows)
    for (const row of live) claimed.add(row.session)
    const row = newest(live)
    const status = launchStatus(launch, rows, nowMs)
    const base = launchState(status, launch, row, nowMs)
    const synopsis = row ? activitySynopsis(row) : null
    // #466: running with no live claim is Idle only while its driver reports no turn
    const quiet = base === 'idle' && Boolean(row?.driven_turn)
    // #479: "41 of 500 tool calls", or "41 tool calls" with no limit
    const calls = Number.isSafeInteger(launch.tool_calls) && launch.tool_calls > 0
      ? ` · ${launch.tool_calls}${launch.budget_tool_calls ? ` of ${launch.budget_tool_calls}` : ''} tool calls` : ''
    finish({
      id: `launch:${launch.id}`,
      session: row?.session ?? null,
      sessions: [...new Set([...(Array.isArray(launch.sessions) ? launch.sessions : []), ...live.map((r) => r.session)])],
      row,
      launch,
      status,
      project: String(launch.project ?? row?.project ?? ''),
      branch: String(launch.branch || launch.stream || row?.stream || ''),
      agent: 'copilot',
      host: 'Copilot',
      origin: 'started here',
      base,
      text: synopsis && (base === 'working' || base === 'idle') ? synopsis.text : `${status.text}${base === 'starting' || base === 'stopping' ? '' : calls}`,
      claim: Boolean(synopsis && (base === 'working' || base === 'idle')),
      quiet,
      historical: synopsis && (base === 'working' || base === 'idle') ? synopsis.historical || base !== 'working' : base !== 'starting' && base !== 'stopping',
      recency: recency(base, { row, launch, nowMs, quiet }),
      lastCallAt: row?.last_call_at ?? null,
      worktree: worktreeShort(launch),
      plan: null, children: [], trace: null,
    }, row)
  }

  // #709: an opencode subagent session's row (`parent_session`, from the viewer's read of
  // opencode's own sessions table) is a line on its parent's card, never a card of its own;
  // one whose parent has no card here is its own card, so a session is never hidden
  const listed = new Map(rows.map((row) => [row.session, row]))
  const under = new Map()
  for (const row of rows) {
    const parent = typeof row.parent_session === 'string' ? listed.get(row.parent_session) : null
    if (!parent || parent === row || claimed.has(row.session) || claimed.has(parent.session) || parent.parent_session) continue
    under.set(row.session, parent.session)
  }

  for (const row of rows) {
    if (claimed.has(row.session) || under.has(row.session)) continue
    // #466: the host's hooks can say a turn runs (Working, its task not reported) or ended (Idle)
    const host = hostState(row, nowMs)
    const unreported = !isWorking(row, nowMs) && host === 'busy'
    const base = isWorking(row, nowMs) || unreported ? 'working'
      : isDormant(row, nowMs) && nowMs - hostAt(row) >= DORMANT_MS ? 'dormant' : 'idle'
    // a terminal row has only its calls; a driven row is known idle only while its driver reports no turn
    const quiet = base !== 'working' && host !== 'waiting' && !(row.driven === true && !row.driven_turn)
    const synopsis = activitySynopsis(row)
    const agent = typeof row.agent === 'string' && row.agent ? row.agent : 'unknown'
    finish({
      id: `session:${row.session}`,
      session: String(row.session ?? ''),
      sessions: [String(row.session ?? '')],
      row,
      launch: null,
      status: null,
      project: String(row.project),
      branch: typeof row.stream === 'string' ? row.stream : '',
      agent,
      host: hostLabel(agent),
      origin: row.driven === true ? 'driven' : 'terminal',
      base,
      text: synopsis.text,
      claim: true,
      quiet,
      unreported,
      historical: synopsis.historical || base !== 'working' || unreported,
      recency: unreported ? turnRecency(row, nowMs)
        : base === 'idle' && host === 'waiting' && time(row.host_idle_at) !== null ? `turn ended ${agoText(ago(nowMs, time(row.host_idle_at)))}`
          : recency(base, { row, launch: null, nowMs, quiet }),
      lastCallAt: row.last_call_at ?? null,
      worktree: null,
      plan: null, children: [], trace: null,
    }, row)
  }
  const bySubSession = new Map()
  for (const card of cards) {
    card.subsessions = []
    if (card.session && !card.launch) bySubSession.set(card.session, card)
  }
  for (const [session, parent] of under) {
    const card = bySubSession.get(parent)
    const row = listed.get(session)
    // its asks and plans belong to the parent's card too
    card.sessions.push(session)
    card.subsessions.push({
      session,
      line: activitySynopsis(row).text,
      working: working.has(session),
      startedAt: String(row.started_at ?? ''),
    })
  }
  for (const card of cards) card.subsessions.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.session < b.session ? -1 : 1))
  // this session's answers the agent has not picked up yet: shown in its panel, never counted
  const unread = (answered ?? []).filter((entry) => !(entry.kind === 'item' ? entry.item?.reply_seen_at : rowPickup(entry.row ?? {}).pickedUp))
  // an ask no card holds (its session ended, or it names none) shows only in Needs you
  const owners = attributeAsks(cards, { asks, unread, boards, working, nowMs, viewer })
  for (const entry of unread) {
    const session = entry.kind === 'item' ? entry.item?.session : null
    const owner = entry.kind === 'item' ? owners.bySession.get(session) : owners.planOwner.get(entry.board?.id)
    owner?.answered.push(entry)
  }
  for (const card of cards) {
    // asks never change a card's state or place: they rise in Needs you (§3.3)
    card.state = card.base
    // #478: one stopped (or out of budget) with its session kept is listed with
    // Parked, for its Resume…, but says Stopped: it has ended, so there is nothing to End
    card.label = card.state === 'parked' && card.launch?.status === 'ended' ? 'Stopped'
      : STATES[card.state === 'idle' && card.quiet ? 'quiet' : card.state].label
    card.line = doingLine(card, nowMs)
    card.stripLine = doingLine(card, nowMs, false)
    if (isClosedFor(shut, card)) card.place = 'closed'
    else if (card.state === 'dormant') card.place = 'dormant'
    else if (card.base === 'ended' || card.base === 'terminal' || card.base === 'failed') card.place = kept(card.launch) ? 'ended' : 'earlier'
    else card.place = 'main'
  }
  return cards.sort((a, b) => STATES[a.state].rank - STATES[b.state].rank || b.activeAt - a.activeAt || (a.id < b.id ? -1 : 1))
}

// The card's and the panel's "doing" line. A claim that is no longer live is
// what the session last reported (#466), dated by its last Agent Inbox call:
// the claim was live then, and nothing since says what it is doing now. The strip leaves the
// age out: its item says it beside the project.
function doingLine(card, nowMs, withAge = true) {
  if (card.unreported) {
    if (card.text === NO_TASK) return 'Task not reported'
    const ms = ago(nowMs, time(card.row.last_call_at) ?? time(card.row.started_at))
    return `Task not reported · last reported: ${card.text}${ms === null || !withAge ? '' : ` · ${agoText(ms)}`}`
  }
  if (!(card.historical && card.base !== 'working' && card.row && card.text !== NO_TASK)) return card.text
  if (!card.claim) return `was: ${card.text}`
  const ms = ago(nowMs, time(card.row.last_call_at) ?? time(card.row.started_at))
  if (ms === null || !withAge) return `Last reported: ${card.text}`
  return `Last reported: ${card.text} · ${agoText(ms)}`
}

// Every ask belongs to at most ONE card, so the cards never count an ask twice
// (#458 review). An item goes to the card whose live session it names, else to
// the card that remembers that session (a launch whose session has gone). A plan
// row goes to the card of the session that stamped its plan (`boards.session`),
// else to the newest WORKING card the lanes' join links it to (`linkedPlan`),
// else (step 2, #454 A.1) to the newest idle or dormant card the same join
// matches, so an idle session never looks ended. What is left no card holds.
function attributeAsks(cards, { asks, unread, boards, working, nowMs, viewer = null }) {
  const bySession = new Map()
  for (const card of cards) if (card.session && !bySession.has(card.session)) bySession.set(card.session, card)
  for (const card of cards) for (const session of card.sessions) if (session && !bySession.has(session)) bySession.set(session, card)
  const planOwner = new Map()
  const byActivity = [...cards].sort((a, b) => b.activeAt - a.activeAt || (a.id < b.id ? -1 : 1))
  // a plan row held under the Undo line, or answered and not picked up yet, has left `asks` but is still its card's
  // (`held`): the join gives its plan to the same card, and the timeline counts it as it counts a held ask
  const heldRows = [
    ...boards.flatMap((board) => (board.rows ?? []).filter((row) => row?.onHold === true).map((row) => ({ kind: 'row', row, board }))),
    ...unread.filter((entry) => entry.kind === 'row' && entry.board),
  ]
  for (const card of byActivity) {
    card.asks = []
    card.answered = []
    card.held = []
    const stamped = boards.filter((board) => board.session && card.sessions.includes(board.session))
    for (const board of stamped) if (!planOwner.has(board.id)) planOwner.set(board.id, card)
  }
  for (const card of byActivity) {
    if (card.base !== 'working' || !card.row || card.unreported) continue
    const board = linkedPlan(card.row, boards, working)
    if (board && !planOwner.has(board.id)) planOwner.set(board.id, card)
  }
  const joins = (row, board) => board.project === row.project && board.stream === row.stream && board.agent === row.agent
    && macOf(board) === macOf(row)
    && !(board.session && working.has(board.session))
  for (const entry of [...asks, ...heldRows]) {
    if (entry.kind !== 'row' || !entry.board || planOwner.has(entry.board.id)) continue
    const quiet = byActivity.find((card) => (card.base === 'idle' || card.base === 'dormant' || card.unreported) && card.row && joins(card.row, entry.board))
    if (quiet) planOwner.set(entry.board.id, quiet)
  }
  for (const card of byActivity) {
    const own = [...planOwner].filter(([, owner]) => owner === card).map(([id]) => boards.find((board) => board.id === id))
    // the plan its card shows: a working card's lane plan, else the newest plan it owns
    const shown = card.base === 'working' && card.row && !card.unreported ? linkedPlan(card.row, boards, working) : null
    const plan = shown && planOwner.get(shown.id) === card ? shown
      : own.reduce((best, board) => (!best || String(board.updated_at ?? '') > String(best.updated_at ?? '') ? board : best), null)
    // M16: the bar draws the plan's steps in step order (`states`), and its words
    // come from the same `counts`, so a missing step is named missing in both
    const steps = plan ? planStepStates(plan, nowMs, viewer) : null
    card.plan = plan ? { ...planBar(plan, nowMs, viewer), states: steps.states, counts: steps.counts } : null
  }
  for (const entry of asks) {
    const owner = entry.kind === 'item' ? bySession.get(entry.item?.session) : planOwner.get(entry.board?.id)
    owner?.asks.push(entry)
  }
  for (const entry of heldRows) planOwner.get(entry.board.id)?.held.push(entry)
  return { bySession, planOwner }
}

/**
 * The lane a card is in (dashboard lanes design §3.3, §3.4, §8): Working for a
 * main card whose base state is working (a running host turn included), Quiet
 * for every other main card, and null for a card in a fold.
 */
export function laneOf(card) {
  if (card.place !== 'main') return null
  return card.base === 'working' ? 'working' : 'quiet'
}

/** The main cards, split into the two lanes, each in the order the cards come in. */
export function splitLanes(cards) {
  const lanes = { working: [], quiet: [] }
  for (const card of cards) {
    const lane = laneOf(card)
    if (lane) lanes[lane].push(card)
  }
  return lanes
}

/** The page head's Working and Quiet chips (§3.1): what each lane shows, by construction. */
export function laneCounts(cards) {
  const { working, quiet } = splitLanes(cards)
  return { working: working.length, quiet: quiet.length }
}

/**
 * Release 5 (T3): the strip's model. Its items are the Working cards and the
 * Quiet cards with an open ask, in the cards' order; `working` counts the
 * Working cards and `quiet` the Quiet cards without an ask.
 * @param {any[]} cards
 */
export function stripModel(cards) {
  const items = []
  let working = 0
  let quiet = 0
  for (const card of cards) {
    const lane = laneOf(card)
    if (!lane) continue
    const asking = card.asks.length > 0
    if (lane === 'working') working += 1
    else if (!asking) {
      quiet += 1
      continue
    }
    items.push({
      key: card.launch ? card.id : card.session,
      project: card.project,
      doing: card.stripLine,
      mac: card.row ? macOf(card.row) : 'this',
      lastCallAt: card.lastCallAt,
      asking,
      working: lane === 'working',
    })
  }
  return { items, working, quiet }
}

/**
 * Release 5: agents-home's lookups, moved so the session page can read every card.
 * The card a session page key names: a card id, a live session, or a session a launch remembers.
 * @param {any[]} cards
 * @param {string | null | undefined} key
 */
export function cardForKey(cards, key) {
  if (!key) return null
  return cards.find((card) => card.id === key) ?? cards.find((card) => card.session === key) ?? cards.find((card) => card.sessions.includes(key)) ?? null
}

/**
 * Release 5: agents-home's lookups, moved so the session page can read every card.
 * The card holding an ask, by its id: a row's `row.id`, else the item's `item.id`.
 * @param {any[]} cards
 * @param {string} id
 */
export function cardForAsk(cards, id) {
  const askId = (entry) => (entry?.kind === 'row' ? entry.row?.id : entry?.item?.id) ?? null
  return cards.find((card) => card.asks.some((entry) => askId(entry) === id)) ?? null
}

/**
 * The Working lane's project groups, keeping the order the cards come in: a
 * group sits where its first card does (the lane pins that order, §3.3).
 * @param {any[]} cards
 */
export function groupCards(cards) {
  const groups = new Map()
  for (const card of cards) {
    const group = groups.get(card.project) ?? { key: card.project, label: card.project, cards: [] }
    groups.set(card.project, group)
    group.cards.push(card)
  }
  return [...groups.values()]
}

// When a Message reaches the session, as briefly as a card can say it; the
// composer's delivery line (`deliveryState`) is the full rule.
const HINTS = {
  'next-check': 'It sees a message when it next checks',
  now: 'A message arrives now',
  queued: 'A message waits for its turn to end',
  cannot: 'It can’t receive messages until it restarts',
  none: 'Not a message target',
}

export function messageHint(row) {
  return row ? HINTS[deliveryState(row, () => '').state] ?? '' : ''
}
