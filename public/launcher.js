// public/launcher.js
// The launcher's pure model (release 4): ranking (K1, K2), groups (K3), the Go to rows (C1), the empty state's tiles
// (T1, C7), the recent places (C8) and the tile pictures' markup (T3). No DOM, storage or clock of its own: the
// caller passes the entries, a storage and now. An entry's action is data, never a function.
import { laneStretches } from './timeline.js'
import { planSegments } from './lanes.js'

// Ties between groups of equal best score go in this order (pull request 2's kinds are already in place).
export const KIND_ORDER = Object.freeze(['Archived project', 'Project', 'Go to', 'Ask', 'Plan', 'Session', 'Setting',
  'Settings group', 'Action', 'Mac', 'Guide', 'Agent card', 'Chat', 'Note', 'Answer', 'Finished', 'Archived plan'])
export const GROUP_SIZE = 6
export const RESULT_LIMIT = 40
export const RECENT_KEY = 'agent-inbox-launcher-recent'
export const TILE_DISCS = 8
export const TILE_LANES = 3
export const TILE_BAR_STEPS = 16

const RECENT_KEEP = 8
const RECENT_SHOWN = 4
const LANE_WINDOW_MS = 30 * 60_000
const WORD_SPLIT = /[\s›·:,/()-]+/
// The project boost goes to the kinds that belong to a project and are listed under it (K1).
const PROJECT_BOOSTED = new Set(['Ask', 'Plan', 'Session'])
const LABELS = { Answer: 'Answered before', 'Archived plan': 'Archived plans' }

const norm = (query) => String(query ?? '').trim().toLowerCase()
const wordsOf = (text) => text.split(WORD_SPLIT).filter(Boolean)

// Letters in order inside one word, not necessarily next to each other.
function inOrder(query, word) {
  let i = 0
  for (const c of word) if (c === query[i]) i += 1
  return i === query.length
}

// Damerau-Levenshtein (optimal string alignment): a swap of two neighbours counts as one edit.
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

// One edit from a whole title word of about the same length (four letters up), or from the start of a longer word
// (five letters up).
function oneEdit(query, words) {
  if (query.length < 4) return false
  return words.some((w) => Math.abs(w.length - query.length) <= 1 && editDistance(query, w) <= 1)
    || (query.length >= 5 && words.some((w) => w.length > query.length && editDistance(query, w.slice(0, query.length)) <= 1))
}

// The ladder (K1), first that holds. `extra` is the keywords and the sub-line; without it, only the title counts.
function ladder(query, title, extra) {
  const t = title.toLowerCase()
  const words = wordsOf(t)
  if (t === query) return 120
  if (t.startsWith(query)) return 100
  if (words.some((w) => w.startsWith(query))) return 85
  if (t.includes(query)) return 70
  if (/\s/.test(query) && query.split(/\s+/).every((part) => t.includes(part) || (extra != null && extra.includes(part)))) return 62
  if (query.length >= 2 && words.map((w) => w[0]).join('').startsWith(query)) return 60
  if (oneEdit(query, words)) return 55
  if (extra != null && query.length >= 3 && wordsOf(extra).some((w) => w.startsWith(query))) return 45
  if (query.length >= 3 && words.some((w) => inOrder(query, w))) return 30
  return 0
}

// WC-1: a query holding '-' or '_' is also read with them as spaces, as the rail's narrow label writes a name (an
// archived row's title) and as a field's words are split, so a name typed whole still finds its rows
const folded = (query) => query.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
function bestLadder(query, title, extra) {
  const base = ladder(query, title, extra)
  const other = folded(query)
  return other && other !== query ? Math.max(base, ladder(other, title, extra)) : base
}

const extraOf = (entry) => [...(entry.keywords ?? []), entry.sub ?? ''].join(' ').toLowerCase()

// C65: an Action row matched only through its target's title, which its sub-line names, is listed at most twice a
// target, the first given; one its own name or keywords match is always listed
const THROUGH_TARGET = 2
const throughTarget = (query, entry) => entry.via != null
  && !bestLadder(query, String(entry.title ?? ''), [...(entry.keywords ?? []), String(entry.sub ?? '').replace(entry.via.title, '')].join(' ').toLowerCase())

// The kind and project modifiers on a base score above zero.
function adjust(base, entry, projectQuery) {
  if (!base) return 0
  let score = base
  if (entry.weak) score -= 30
  if (entry.kind === 'Project' || entry.kind === 'Go to') score += 8
  if (entry.kind === 'Setting' || entry.kind === 'Settings group') score += 3
  if (entry.kind === 'Answer' || entry.kind === 'Finished') score -= 6
  if (projectQuery != null && entry.project === projectQuery) {
    if (entry.kind === 'Project') score += 80
    else if (PROJECT_BOOSTED.has(entry.kind)) score += 70
  }
  return score
}

/** How well `entry` matches `query` (K1); 0 when it does not. */
export function scoreEntry(query, entry, projectQuery) {
  const q = norm(query)
  if (!q) return 0
  return adjust(bestLadder(q, String(entry.title ?? ''), extraOf(entry)), entry, projectQuery)
}

/** The first project name that starts with the query, when the query has two letters or more. */
export function projectQueryOf(query, projectNames) {
  const q = norm(query)
  if (q.length < 2) return null
  return (projectNames ?? []).find((name) => String(name).toLowerCase().startsWith(q)) ?? null
}

/** One Go to row per G command but G A and G O (Agent cards only while shown), then Keyboard shortcuts (C1). */
export function goToEntries(commands, { cardsShown = false } = {}) {
  const rows = (commands ?? [])
    .filter((c) => c.prefix === 'g' && c.id !== 'agents' && c.id !== 'projects' && (c.id !== 'cards' || cardsShown))
    .map((c) => goEntry(`go:${c.id}`, c.label, c.display, { type: 'go', id: c.id }))
  rows.push(goEntry('go:help', 'Keyboard shortcuts', '?', { type: 'help' }))
  return rows
}

const goEntry = (id, title, keys, action) => ({
  id, kind: 'Go to', title, sub: 'Go to', keywords: [], project: null, weak: false, keys, guest: true, action,
})

const kindRank = (kind) => {
  const i = KIND_ORDER.indexOf(kind)
  return i < 0 ? KIND_ORDER.length : i
}

const labelFor = (kind, archivedCount) => kind === 'Archived project'
  ? `Archived projects (${archivedCount})`
  : LABELS[kind] ?? kind

/**
 * The typed list (K2, K3, C9): entries and records scored, grouped by kind, groups by their best score (ties by
 * KIND_ORDER), 6 a group and 40 in all. With no query, only the Archived group the trigger asks for.
 */
export function launcherGroups(query, { entries = [], records = [], findCount = 0, group = null } = {}) {
  const all = entries ?? []
  const archivedGiven = all.filter((e) => e.kind === 'Archived project')
  const archivedCount = archivedGiven.length
  const q = norm(query)
  if (!q) {
    if (group !== 'archived') return { groups: [], findCount: 0 }
    return {
      groups: [{ kind: 'Archived project', label: labelFor('Archived project', archivedCount), items: archivedGiven.slice() }],
      findCount: 0,
    }
  }
  const projectQuery = projectQueryOf(q, all.filter((e) => e.kind === 'Project').map((e) => e.project ?? e.title))
  // kind -> { best, scored: [{ entry, score, order }], kept: entries in the order given (records) }
  const byKind = new Map()
  const viaCount = new Map()
  const slot = (kind) => {
    let g = byKind.get(kind)
    if (!g) byKind.set(kind, (g = { kind, best: 0, scored: [], records: [] }))
    return g
  }
  all.forEach((entry, order) => {
    // C9: an archived project is listed only when its title (its name) matches.
    if (entry.kind === 'Archived project' && !bestLadder(q, String(entry.title ?? ''), null)) return
    const score = scoreEntry(q, entry, projectQuery)
    if (score <= 0) return
    if (throughTarget(q, entry)) {
      const n = viaCount.get(entry.via.target) ?? 0
      if (n >= THROUGH_TARGET) return
      viaCount.set(entry.via.target, n + 1)
    }
    const g = slot(entry.kind)
    g.best = Math.max(g.best, score)
    g.scored.push({ entry, score, order })
  })
  for (const record of records ?? []) {
    // A record is passed only when the search matched it: on a hidden field when its own words score nothing.
    const score = scoreEntry(q, record, projectQuery) || adjust(45, record, projectQuery)
    if (score <= 0) continue
    const g = slot(record.kind)
    // LA-5: a group is placed by the rows it shows; a record past the group's six cannot lift it.
    if (g.scored.length + g.records.length < GROUP_SIZE) g.best = Math.max(g.best, score)
    g.records.push(record)
  }
  const ordered = [...byKind.values()]
    .sort((a, b) => b.best - a.best || kindRank(a.kind) - kindRank(b.kind))
  const groups = []
  let left = RESULT_LIMIT
  for (const g of ordered) {
    if (left <= 0) break
    const items = [
      ...g.scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.entry),
      ...g.records,
    ].slice(0, Math.min(GROUP_SIZE, left))
    if (!items.length) continue
    left -= items.length
    groups.push({ kind: g.kind, label: labelFor(g.kind, archivedCount), items })
  }
  return { groups, findCount }
}

/** The empty launcher: four Do next tiles (T1) and up to four recent places (C7, C8). */
export function emptyState({ queue = [], working = 0, plans = [], recent = [] } = {}) {
  const waiting = queue?.length ?? 0
  const planList = plans ?? []
  const needing = planList.filter((p) => p.needs)
  const planPick = needing[0] ?? planList[0] ?? null
  const tiles = [
    waiting
      ? { id: 'answer', title: 'Answer the next ask', sub: `${waiting} waiting`, keys: '', action: { type: 'ask', id: queue[0].id } }
      : { id: 'answer', title: 'Nothing to answer', sub: 'All clear', keys: '', action: { type: 'go', id: 'dashboard' } },
    { id: 'agents', title: 'See what agents do', sub: `${working} working`, keys: '', action: { type: 'go', id: 'sessions' } },
    {
      id: 'plan',
      title: 'Open a plan',
      sub: needing.length === 1 ? '1 needs you' : needing.length ? `${needing.length} need you` : `${planList.length} active`,
      keys: 'G P',
      action: planPick ? { type: 'item', id: planPick.id } : { type: 'go', id: 'boards' },
    },
    { id: 'find', title: 'Find something old', sub: 'Answers, notes, chats', keys: 'G F', action: { type: 'go', id: 'find' } },
  ]
  return { tiles, recent: (recent ?? []).filter(Boolean).slice(0, RECENT_SHOWN) }
}

/** The stored recent places, newest first: unreadable entries are skipped, never written back (C8). */
export function readRecent(storage) {
  let parsed
  try {
    parsed = JSON.parse(storage?.getItem(RECENT_KEY) ?? 'null')
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((p) => p && typeof p === 'object' && typeof p.kind === 'string' && typeof p.id === 'string')
    .slice(0, RECENT_KEEP)
    .map((p) => ({ kind: p.kind, id: p.id }))
}

/** Puts a chosen place first, once, keeping 8. Whether a place is dead is the caller's to know. */
export function rememberRecent(storage, place) {
  const others = readRecent(storage).filter((p) => p.kind !== place.kind || p.id !== place.id)
  const next = [{ kind: place.kind, id: place.id }, ...others].slice(0, RECENT_KEEP)
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // a storage that refuses to write loses the place, never the choice
  }
}

const escapeAttr = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A percentage of the lane window with one decimal, no trailing ".0".
const pct = (value) => String(Number((value * 100).toFixed(1)))

/** The tiles' pictures as markup (T3), each '' when there is nothing to draw. */
export function tilePictures({ queue = [], cards = [], spans = null, plan = null, nowMs, slotOf, planStates }) {
  const asks = queue ?? []
  const queueMarkup = asks.length
    ? `<span class="tile-pic tile-pic-queue" aria-hidden="true">${asks.slice(0, TILE_DISCS)
      .map((a) => `<span class="tile-disc" data-slot="${escapeAttr(slotOf(a.project))}"></span>`).join('')}</span>`
    : ''

  let lanes = ''
  const drawn = (cards ?? []).slice(0, TILE_LANES)
  if (spans != null && drawn.length) {
    const start = nowMs - LANE_WINDOW_MS
    const laneMarkup = drawn.map((card) => {
      const stretches = laneStretches({ spans, sessions: [card.session], row: card.row ?? null, nowMs, windowMs: LANE_WINDOW_MS })
        .filter((s) => s.kind === 'solid')
        .map((s) => `<i style="left:${pct((s.from - start) / LANE_WINDOW_MS)}%;width:${pct((s.to - s.from) / LANE_WINDOW_MS)}%"></i>`)
      return `<span class="tile-lane" data-slot="${escapeAttr(slotOf(card.project))}">${stretches.join('')}</span>`
    })
    lanes = `<span class="tile-pic tile-pic-lanes" data-lanes="${drawn.length}" aria-hidden="true">${laneMarkup.join('')}</span>`
  }

  let steps = ''
  if (plan != null) {
    const { segments } = planSegments(planStates(plan) ?? [], TILE_BAR_STEPS)
    if (segments.length) {
      steps = `<span class="tile-pic tile-pic-steps" aria-hidden="true">${segments
        .map((s) => `<i data-state="${escapeAttr(s.state)}" style="flex-grow:${s.grow}"></i>`).join('')}</span>`
    }
  }
  return { queue: queueMarkup, lanes, steps }
}
