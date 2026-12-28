// Pure rail helpers: which projects get a mark, in what order, what count and
// what letters each carries. No DOM, and only pure imports, so this is
// unit-testable in Node.
import { projectColor } from './colors.js'
import { displayProject } from './project-label.js'

// Every project the user can filter by. `activity` matters: a project whose only
// trace is a LIVE session still deserves a rail tab — the old pill strip dropped
// it, which is a bug once the rail is the primary navigation. `older` carries the
// closed-history groups the paged item snapshot omitted (issue #184), so a
// project with only old history keeps its tab too.
// 'unknown' always sorts last so the viewer can pin it to the foot.
export function railProjects({ items = [], boards = [], archived = [], activity = [], older = [] } = {}) {
  const names = new Set()
  for (const x of [...items, ...boards, ...archived, ...activity, ...older]) if (x && x.project) names.add(x.project)
  const rest = [...names].filter((n) => n !== 'unknown').sort()
  return names.has('unknown') ? [...rest, 'unknown'] : rest
}

// Rail rows, one mark per project in railProjects order. `counts` is the Map
// from countsByProject().
//
// issue #32: feed this the OPEN projects only; the launcher's Archived rows draw
// the closed ones from closedRailEntries.
export function railEntries(projects, counts) {
  return projects.map((p) => {
    const c = counts.get(p) ?? { total: 0, escalated: 0 }
    return { key: p, label: displayProject(p), total: c.total, escalated: c.escalated, unknown: p === 'unknown', mark: markText(p, projects) }
  })
}

// R19 ("Second letter only when shared"): a mark shows release 1's disc letter;
// when another of `keys` has the same letter, it shows that letter and the next
// letter or digit of its displayed name, in lower case as letterOf in colors.js
// draws letters. The unknown project draws "?" and shares nothing.
export function markText(key, keys) {
  if (key === 'unknown') return '?'
  const letter = projectColor(displayProject(key)).letter
  const shared = (keys ?? []).some((other) => other !== key && other !== 'unknown'
    && projectColor(displayProject(other)).letter === letter)
  if (!shared) return letter
  const second = [...String(displayProject(key)).matchAll(/[\p{L}\p{N}]/gu)][1]
  return second ? letter + second[0].toLocaleLowerCase('en') : letter
}

// ── issue #32: closed projects ──────────────────────────────────────────────

// accepts a Set (browser) or a plain array (tests / JSON from /api/projects/closed)
function asSet(names) {
  return names instanceof Set ? names : new Set(names ?? [])
}

// Partition railProjects' output. Order is preserved from railProjects on BOTH
// sides, so 'unknown' stays last whichever side it lands on. A closed name with
// no remaining trace in the rail simply produces no row.
export function splitClosed(projects, closed = []) {
  const set = asSet(closed)
  const list = projects ?? []
  return { open: list.filter((p) => !set.has(p)), closed: list.filter((p) => set.has(p)) }
}

// Archived rows: the same shape as railEntries' project rows less the mark (the
// launcher's Archived rows keep one letter), and NEVER escalated:
// red is an alarm, and a project the badge is deliberately ignoring must not
// alarm. `total` is kept on purpose: the number is RELOCATED here, never
// destroyed, which is what makes the badge suppression honest instead of silent.
export function closedRailEntries(closed, counts) {
  return (closed ?? []).map((p) => {
    const c = counts?.get(p) ?? { total: 0, escalated: 0 }
    return { key: p, label: displayProject(p), total: c.total, escalated: 0, unknown: p === 'unknown' }
  })
}

export function suppressedTotal(entries) {
  return (entries ?? []).reduce((n, e) => n + e.total, 0)
}
