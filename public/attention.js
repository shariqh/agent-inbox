// The attention set, liveness classification and Needs-you ordering — one
// predicate, used by the dock badge, the rail badges, the tab count and the
// triage deck (design §6, §7, §3). Pure: no DOM, no fetch, clock injected as
// `nowMs`, live sessions injected as `liveSessionIds` and closed projects
// injected as `closedProjects`.
//
// THREE things sit outside the attention set on purpose: the §6 stale fold
// (nobody is listening any more), since issue #32 a project the human has
// explicitly CLOSED, and an ask the human deferred, by a snooze or since #247 a
// pin for later. All are demotions, never deletions — the stale fold, the
// rail's closed fold and the deferred folds each still show what they hold.
// #787: in All a record is closed by its own Mac's set only (public/mac.js isClosedFor).

import { isClosedFor } from './mac.js'

export const STALE_MS = 72 * 60 * 60 * 1000     // no live session + older than this → stale fold
export const ESCALATE_MS = 60 * 60 * 1000       // a *waiting* item older than this turns the rail badge red
export const NOTE_AGE_MS = 7 * 24 * 60 * 60 * 1000 // notes auto-age into Done (§8)

// accepts a Set (browser) or a plain array (tests / JSON) without copying a Set
function asSet(sessions) {
  return sessions instanceof Set ? sessions : new Set(sessions ?? [])
}

// unparseable timestamps sort as maximally old rather than throwing NaN into a
// comparator — fail-open, never drop an item
function createdMs(entity) {
  const t = Date.parse(entity.created_at)
  return Number.isFinite(t) ? t : 0
}

function isSnoozed(entity, nowMs) {
  if (!entity?.snoozed_until) return false
  const until = Date.parse(entity.snoozed_until)
  return Number.isFinite(until) && until > nowMs
}

// Issue #247: the human set this ask aside with no return time. It comes back
// when they say so, or when the ask ends or a new action starts (the store's
// triggers clear `pinned_at`), never on a clock.
function isPinnedForLater(entity) {
  return Boolean(entity?.pinned_at)
}

// Why an unanswered ask sits in Later rather than in attention, or null. A pin
// wins over a snooze when an older server's snooze left both set. The predicates
// below and laterEntries all read this one function, so an ask can never be
// dropped by one and missed by the other.
export function laterReason(entity, nowMs = Date.now()) {
  if (isPinnedForLater(entity)) return 'pinned'
  return isSnoozed(entity, nowMs) ? 'snoozed' : null
}

// Shared project (#701): whose asks this Inbox counts, for the one reading it. `viewer` is
// public/people.js's peopleOf with `agents`: `{ guest, self, agents }`, where `self` is a guest's
// own person and `agents` the projects where its agents are on. A `person` of null is the owner.
// The owner counts the asks with no person. A guest counts its own person's, and the owner's where
// its agents are off: there it reads and answers for the owner, as before shared projects. Nobody
// counts an approval that is not their person's, because only the asker's person may give it (the
// server's rule). Every accessor below takes the reader last; omitted (null or undefined), every
// ask counts, exactly as before.
export function isViewerPerson(viewer, person) {
  const id = person ?? null
  return viewer?.guest ? id !== null && id === viewer.self : id === null
}

/** An approval only another person may give. */
export function isOthersApproval(viewer, ask) {
  return ask?.action_owner === 'approval' && !isViewerPerson(viewer, ask.person)
}

/**
 * Whether this ask (a card or a step of `project`) counts for the reader: in its counts and Needs
 * you, with the reader's own set-aside controls. With no reader, every ask does.
 */
export function countsForReader(viewer, ask, project) {
  return countsFor(viewer, ask, project)
}

function countsFor(viewer, ask, project) {
  if (viewer === null || viewer === undefined || isViewerPerson(viewer, ask?.person)) return true
  if (!viewer.guest || (ask?.person ?? null) !== null || ask?.action_owner === 'approval') return false
  return !(Array.isArray(viewer.agents) && viewer.agents.includes(project))
}

// An open question nobody has answered, deferred or not. Absent status
// (hand-built fixtures, legacy rows) is treated as open.
function isUnansweredQuestion(item) {
  if (!item || item.kind !== 'question' || item.reply || item.reply_kind) return false
  if (item.onHold) return false
  return item.status === undefined || item.status === null || item.status === 'open'
}

// Issue #612: an open hand-off — a `done` item whose next_step asked the human
// to act (the server marks it, `handoff`). It is an ask in Needs you until they
// Acknowledge it, with the same later and stale rules as a question. No answer
// exists to wait for, so only an open status ends it.
export function isOpenHandoff(item) {
  if (!item || item.kind !== 'done' || !item.handoff) return false
  if (item.onHold) return false
  return item.status === undefined || item.status === null || item.status === 'open'
}

// One reading of "still asking" for both nouns, so the three accessors below and
// the triage deck's re-validation can never disagree about a hand-off.
export function isAskingItem(item, nowMs = Date.now()) {
  return isAskingQuestion(item, nowMs) || (isOpenHandoff(item) && !laterReason(item, nowMs))
}

// A question is still asking only while it is OPEN and unanswered. `resolve`
// closes an item without ever writing a reply, so keying on `reply` alone
// counts a resolved question forever and the badge can never reach zero.
// EXPORTED because the triage deck re-validates its entries against the live
// data: it used to re-implement this as a bare `!i.reply`, which is the second
// predicate spec §7 tenet 3 exists to forbid.
export function isAskingQuestion(item, nowMs = Date.now()) {
  return isUnansweredQuestion(item) && !laterReason(item, nowMs)
}

// waiting = an agent is blocked on you *right now*; parked = answer whenever;
// stale = nobody is listening and it has been >72h (demoted to the fold, §6)
//
// A hand-off is never waiting (#612): no agent is blocked on it, so a live
// session does not make it urgent, escalate its project or lift it in the order.
export function classifyLiveness(item, nowMs, liveSessionIds) {
  // a live session keeps its hand-off parked, never stale: the ageing is for an ask nobody is around for
  if (item.session && asSet(liveSessionIds).has(item.session)) return isOpenHandoff(item) ? 'parked' : 'waiting'
  return nowMs - createdMs(item) > STALE_MS ? 'stale' : 'parked'
}

// THE ONE PLACE that knows a blocked row can be answered in TWO shapes (#36).
// Decision choices and free-text direction land in `annotation`; task-shaped
// blockers can instead be answered by "I went and did it": `handled_at`.
// Either shape ends the human's part, and nothing downstream should have to
// know which one arrived, so the disjunction lives here rather than each caller.
//
// Empty string is no answer, for both halves: `''` is what a blanked annotation
// leaves behind, and a caller that tested `!== null` would keep a row in the
// badge forever with nothing to show for it.
export function humanActedOnRow(row) {
  return Boolean(row.annotation_kind) || Boolean(row.annotation) || Boolean(row.handled_at)
}

function isUnansweredBlockedRow(row) {
  return row.status === 'blocked' && !row.onHold && !humanActedOnRow(row)
}

// U1: whether a record still waits on the person, whatever its hold or Later state says. The hold
// starts only on a waiting ask, and a held one that stops waiting (answered from elsewhere) is sent
// at once (app.js applyHeldAsks).
export function isWaitingAsk(entity, kind) {
  if (!entity) return false
  const record = entity.onHold ? { ...entity, onHold: false } : entity
  if (kind === 'row') return isUnansweredBlockedRow(record)
  return isUnansweredQuestion(record) || isOpenHandoff(record)
}

// A blocked row stops asking the moment the HUMAN answers it — in words, or by
// doing it. Whether an agent has picked that answer up is the agent's state, not
// a reason to keep nagging the human, and this is precisely what items already
// do: isAskingQuestion goes false as soon as `reply` is non-empty, pickup
// irrelevant.
//
// Issues #36 + #37 removed the old `annotation_unseen` dependency deliberately.
// Two things were wrong with it. (1) Annotating was the ONLY lever the viewer
// offered on a blocked row, and it did not move the badge — if the agent's
// session was over, nothing ever would, so the row was literally unclearable
// (#36). (2) It made board-level mark-seen state, written by a different OS
// process, an input to the badge: one `board_get` silently cleared rows nobody
// had read, which is how a real "merge it" note stopped escalating a day later
// with the merge still not done. Nothing here reads delivery state any more.
//
// The signal is NOT removed, it is relabeled: see awaitingAgentRows below.
export function isBlockedRowAttention(row, nowMs = Date.now()) {
  return isUnansweredBlockedRow(row) && !laterReason(row, nowMs)
}

// The rows isBlockedRowAttention just dropped: blocked, and carrying whatever the
// human left — words (#37) or their "I did my part" mark (#36). They render in the
// Needs-you foot beside repliedEntries — "delivered 3m ago" vs "waiting for agent
// pickup" — so an answer nobody collected stays visible, as the AGENT's failure
// rather than the human's to-do. It lives in THIS module, next to the predicate
// whose complement it is, and reuses humanActedOnRow so the two can never
// disagree about what "answered" means and let a row fall through BOTH sets
// (tenet 3). Complement, exactly: attention ∪ foot = every blocked row.
// `viewer` (#701, PR 4): the same reader as the counts; another person's answered step leaves the
// reader's foot. Omitted, every one is kept, as before.
export function awaitingAgentRows(boards, closedProjects = [], viewer = null) {
  const closed = asSet(closedProjects)
  const out = []
  for (const b of boards ?? []) {
    if (isClosedFor(closed, b)) continue
    for (const r of b.rows ?? []) {
      if (r.status === 'blocked' && humanActedOnRow(r) && countsFor(viewer, r, b.project)) out.push({ kind: 'row', row: r, board: b })
    }
  }
  return out
}

// attention = open unanswered questions (minus the stale fold) ∪ escalating
// blocked rows. Nothing else: not notes, not milestones, not resolved, not
// answered-awaiting-pickup.
//
// `closedProjects` (issue #32) is the SECOND thing outside the set, alongside
// the §6 stale fold: a project the human explicitly retired. Tenet 2 —
// "when in doubt, a thing does not enter the attention set" — and §6 already
// drops questions on a mere 72h heuristic, so an explicit close is stronger
// evidence, not weaker. The suppression lives HERE, in the one predicate, so
// the dock badge, the title badge, the Needs-you count and the triage deck can
// never disagree about it (tenet 3). Optional and defaulting to empty: every
// existing 4-argument call site keeps its exact behaviour.
export function attentionEntries(items, boards, nowMs, liveSessionIds, closedProjects = [], viewer = null) {
  const live = asSet(liveSessionIds)
  const closed = asSet(closedProjects)
  const out = []
  for (const it of items ?? []) {
    if (isClosedFor(closed, it)) continue
    if (!isAskingItem(it, nowMs) || !countsFor(viewer, it, it.project)) continue
    const liveness = classifyLiveness(it, nowMs, live)
    if (liveness === 'stale') continue
    out.push({ kind: 'item', item: it, liveness })
  }
  for (const b of boards ?? []) {
    if (isClosedFor(closed, b)) continue
    for (const r of b.rows ?? []) if (isBlockedRowAttention(r, nowMs) && countsFor(viewer, r, b.project)) out.push({ kind: 'row', row: r, board: b })
  }
  return out
}

// The other half of the split: questions the attention set drops because nobody
// is listening any more. §6 DEMOTES these into a collapsed fold — it does not
// delete them, so the fold needs its own accessor.
export function staleEntries(items, nowMs, liveSessionIds, viewer = null) {
  const live = asSet(liveSessionIds)
  const out = []
  for (const it of items ?? []) {
    if (!isAskingItem(it, nowMs) || !countsFor(viewer, it, it.project)) continue
    if (classifyLiveness(it, nowMs, live) === 'stale') out.push({ kind: 'item', item: it, liveness: 'stale' })
  }
  return out
}

// The third half of the split (#247): unanswered asks the human deferred, by a
// snooze that ends on its own or a pin that waits for them. Out of every count,
// never out of sight: each entry carries `later: 'snoozed' | 'pinned'` so the
// renderer can draw one fold per reason. Complement, exactly: every blocked row
// is in attention, here or awaitingAgentRows; every open question in attention,
// the stale fold, here or the replied foot.
export function laterEntries(items, boards, nowMs, closedProjects = [], viewer = null) {
  const closed = asSet(closedProjects)
  const out = []
  for (const item of items ?? []) {
    if (isClosedFor(closed, item) || !(isUnansweredQuestion(item) || isOpenHandoff(item))) continue
    if (!countsFor(viewer, item, item.project)) continue
    const later = laterReason(item, nowMs)
    if (later) out.push({ kind: 'item', item, liveness: 'later', later })
  }
  for (const board of boards ?? []) {
    if (isClosedFor(closed, board)) continue
    for (const row of board.rows ?? []) {
      if (!isUnansweredBlockedRow(row) || !countsFor(viewer, row, board.project)) continue
      const later = laterReason(row, nowMs)
      if (later) out.push({ kind: 'row', row, board, liveness: 'later', later })
    }
  }
  return out
}

// The fourth half (#701): unanswered asks that are another person's to see to, for this reader.
// Out of every count, never out of sight: Home lists them apart, whatever their snooze or age, so
// the complement stays exact for each reader: every open unanswered question is in attention, the
// stale fold, Later or here; every unanswered blocked row in attention, Later or here. Answered and
// not yet resolved, another person's ask stays here too, after the unanswered ones (PR 4), so an
// answer given from the fold does not seem lost: every answered ask is in the replied foot,
// awaitingAgentRows or here. With no reader, nothing is apart.
export function othersEntries(items, boards, nowMs, liveSessionIds, closedProjects = [], viewer = null) {
  if (viewer === null || viewer === undefined) return []
  const live = asSet(liveSessionIds)
  const closed = asSet(closedProjects)
  const open = []
  const answered = []
  for (const item of items ?? []) {
    if (isClosedFor(closed, item) || countsFor(viewer, item, item.project)) continue
    const entry = { kind: 'item', item, liveness: classifyLiveness(item, nowMs, live) }
    if (isUnansweredQuestion(item) || isOpenHandoff(item)) open.push(entry)
    else if (item.kind === 'question' && (item.status ?? 'open') === 'open' && (item.reply || item.reply_kind)) answered.push(entry)
  }
  for (const board of boards ?? []) {
    if (isClosedFor(closed, board)) continue
    for (const row of board.rows ?? []) {
      if (countsFor(viewer, row, board.project)) continue
      if (isUnansweredBlockedRow(row)) open.push({ kind: 'row', row, board })
      else if (row.status === 'blocked' && humanActedOnRow(row)) answered.push({ kind: 'row', row, board })
    }
  }
  return [...open, ...answered]
}

export function attentionCount(items, boards, nowMs, liveSessionIds, closedProjects = [], viewer = null) {
  return attentionEntries(items, boards, nowMs, liveSessionIds, closedProjects, viewer).length
}

// per-project totals for the rail. `escalated` is the red subset: blocked rows,
// or waiting items (live agent blocked) older than an hour. A rail of all-red
// badges is a rail of no information.
//
// It deliberately never takes the closed set (issue #32): the rail is where a
// suppressed count is RELOCATED, not destroyed. Suppressing here would make the
// closed fold read 0 and turn an honest mute into a silent one — the number the
// fold shows is the whole reason suppression is acceptable at all. The call
// below therefore passes an empty closed set on purpose, beside the reader
// (#701); do not "fix" it.
export function countsByProject(items, boards, nowMs, liveSessionIds, viewer = null) {
  const map = new Map()
  for (const e of attentionEntries(items, boards, nowMs, liveSessionIds, [], viewer)) {
    const project = e.kind === 'row' ? e.board.project : e.item.project
    const cur = map.get(project) ?? { total: 0, escalated: 0 }
    cur.total += 1
    if (e.kind === 'row') cur.escalated += 1
    else if (e.liveness === 'waiting' && nowMs - createdMs(e.item) > ESCALATE_MS) cur.escalated += 1
    map.set(project, cur)
  }
  return map
}

// 0 blocked rows · 1 waiting · 2 parked · 3 answered-awaiting-pickup (dimmed foot)
//
// Bucket 3 covers BOTH nouns: an answered question and an answered blocked row
// are the same state — the human is done, the agent has not closed it out — so
// they share one ordering rule rather than growing a second one for rows (#37).
// Through humanActedOnRow (#36) a row the human MARKED sinks into that same foot
// beside an annotated one, instead of staying at the top reading like a to-do.
function bucket(e) {
  if (e.kind === 'row') return humanActedOnRow(e.row) ? 3 : 0
  if (e.item.reply || e.item.reply_kind) return 3
  return e.liveness === 'waiting' ? 1 : 2
}

// Stable: equal keys keep input order, so a poll rebuild does not reshuffle the
// list under the pointer.
export function sortNeedsYou(entries, nowMs) {
  return entries
    .map((e, i) => ({ e, i, b: bucket(e) }))
    .sort((a, b) => {
      if (a.b !== b.b) return a.b - b.b
      if (a.b === 1 || a.b === 2) {
        const age = (nowMs - createdMs(a.e.item)) - (nowMs - createdMs(b.e.item))
        if (age !== 0) return -age // oldest (largest age) first
      }
      return a.i - b.i
    })
    .map((k) => k.e)
}

// Issue #303: the Dashboard's Needs you rail. Its entries ARE the attention set
// (the caller hands in attentionEntries' result and gets the same entries
// back); this only orders them. An ask whose agent is waiting on you right now
// (classifyLiveness → waiting) comes first, oldest first; everything else
// keeps Needs-you order. Ordering only, never membership.
export function sortRail(entries, nowMs) {
  const sorted = sortNeedsYou(entries, nowMs)
  const waiting = (e) => e.kind === 'item' && e.liveness === 'waiting'
  return [...sorted.filter(waiting), ...sorted.filter((e) => !waiting(e))]
}
