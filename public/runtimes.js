// Issue #294, part B — Settings → Agents' Old runtimes row. Pure: no DOM, no fetch.
//
// The viewer lists each folder under the runtime root (/api/setup `runtimes`,
// from src/runtime-inventory.ts) with its size and what uses it, by the rule
// prune-runtimes.sh applies before it removes one. This names the ONE action
// that removes the unused ones, and says why there is none. The
// action is Setup's fixed `prune-runtimes` target, which takes no list: the
// script decides again under the setup lock, and also keeps a runtime that a
// running process uses.

/** The note when this build cannot remove old runtimes; the Agents guide page says what to do instead. */
export const RELEASED_ONLY = 'Only the released app removes old runtimes.'

/** A size as Settings says it: 171 MB, 850 KB. */
export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(bytes >= 10_000_000 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(bytes / 1000))} KB`
}

function entriesOf(runtimes) {
  return runtimes && typeof runtimes === 'object' && Array.isArray(runtimes.entries)
    ? runtimes.entries.filter((e) => e && typeof e.runtimeId === 'string')
    : []
}

/**
 * The ONE action that removes every unused runtime, or null: only when the
 * viewer could tell what uses each one and Setup can run its prune here. `ids`
 * is what it names, for the check just before it runs; it is never sent.
 * `label` is the row Settings shows beside Remove: "2 old runtimes, 310 MB".
 * @returns {{ids: string[], label: string} | null}
 */
export function runtimesAction(runtimes) {
  // never from a list that may be short: the prune decides for itself, but the label would count only what was read (#708)
  if (!runtimes || runtimes.state !== 'ok' || runtimes.removable !== true || runtimes.incomplete) return null
  const entries = entriesOf(runtimes)
  const unused = entries.filter((e) => e.status === 'unused')
  if (!unused.length) return null
  const size = formatBytes(unused.reduce((sum, e) => sum + (typeof e.bytes === 'number' ? e.bytes : 0), 0))
  return {
    ids: unused.map((e) => e.runtimeId),
    label: `${unused.length} old ${unused.length === 1 ? 'runtime' : 'runtimes'}, ${size}`,
  }
}

// The runtime folder, or a folder in it, that Setup could not read (#708): a list that may be short is
// never shown as a healthy empty one. The path and the words come from the viewer (its fixed phrases).
function incompleteNote(runtimes) {
  const { incomplete } = runtimes
  if (!incomplete || typeof incomplete !== 'object' || Array.isArray(incomplete)) return null
  const { file, reason, count } = incomplete
  const lead = "Setup couldn't read all of the runtimes folder, so this list may be missing some."
  const rest = Number.isInteger(count) && count > 1 ? ` (and ${count - 1} more)` : ''
  return typeof file === 'string' && file && typeof reason === 'string' && reason ? `${lead} ${file} ${reason}${rest}.` : lead
}

/**
 * What the block says when it offers no button for unused runtimes, or null:
 * a host config that proves nothing (and why), a window that may not run
 * Setup, or a build whose Setup cannot run the prune. Whatever Setup could not
 * read in the runtimes folder is said beside it, button or not.
 */
export function runtimesNote(runtimes, canRun) {
  if (!runtimes || typeof runtimes !== 'object') return null
  const incomplete = incompleteNote(runtimes)
  const join = (note) => (incomplete ? [note, incomplete].filter(Boolean).join(' ') : note)
  if (runtimes.state === 'unknown') {
    const lead = "Setup can't tell which runtimes are in use, so it removes none."
    const { unreadable: file, reason } = runtimes
    return join(typeof file === 'string' && file && typeof reason === 'string' && reason ? `${lead} ${file} ${reason}.` : lead)
  }
  if (!entriesOf(runtimes).some((e) => e.status === 'unused')) return join(null)
  if (runtimes.removable !== true) {
    return join(RELEASED_ONLY)
  }
  return join(canRun ? null : 'Remove them in the Agent Inbox app.')
}
