// Pure poll-suspension decisions for the viewer (spec §10). No DOM, no timers:
// the caller hands in the current UI state and gets back what the 3s poll is
// allowed to do. Unit-tested from test/poll.test.ts.

// Only a non-empty draft suspends the re-render. Expanded cards keep their state
// across settled rebuilds, existing row order is pinned, and bounded press/scroll
// guards protect active interactions. Treating "open for reading" as a pause hid
// new work indefinitely whenever the human left a card expanded.
export function suspendReason(state) {
  const drafts = (state && state.drafts) || {}
  for (const v of Object.values(drafts)) {
    if (String(v ?? '').trim() !== '') return 'draft'
  }
  return null
}

export function shouldSuspendRender(state) {
  return suspendReason(state) !== null
}

// The quiet hint a paused viewer shows; null when nothing is suspended.
export function suspendHint(state) {
  return shouldSuspendRender(state) ? "paused — updating when you're done" : null
}

// ── the press guard (issue #38 / D2) ─────────────────────────────────────────
// Measured in real Chrome over CDP, not theorised: the 3s rebuild destroys and
// recreates the node the human is pressing on, so `pointerdown` and `pointerup`
// share no ancestor and the browser dispatches NO CLICK AT ALL — roughly
// `hold / 3000` of every click, on every surface (rail pills, tabs, Answer, Send,
// the ★, the pager), not merely the one that got instrumented.
//
// So the gate is on the PRESS, not on hover, focus or expansion: it is the press
// interval that must not be interrupted, and it is the only interval that has to
// be. Three properties earn it its place beside suspendReason:
//
//  · It is NOT a suspension, and must never be routed through suspendReason() /
//    suspendHint(). A press is bounded by the human's own button-up — tens of ms
//    — and loses nothing (input values are rebuilt from module state, focus is
//    restored, and clicks now survive), so "paused — updating when you're done"
//    would be a NEW lie rather than a repair of the old one.
//  · It CANNOT STRAND. This is a timestamp comparison, not a flag: if the release
//    is never seen (button let go outside the window, no pointercancel) it heals
//    itself within PRESS_GRACE_MS. `reconcileOpenRow` below is the same lesson
//    learned the expensive way — one wasted click, never a frozen viewer.
//  · A press held longer than the grace degrades to today's behaviour exactly.
//    It can never do worse than the code it replaces.
export const PRESS_GRACE_MS = 1000

export function pressHeld(pressedAt, nowMs) {
  return pressedAt != null && nowMs - pressedAt < PRESS_GRACE_MS
}

// Replacing a scrolling element preserves its coordinates but cancels Chromium's
// in-flight wheel/trackpad momentum. Treat scroll activity as another bounded
// interaction interval: each event moves the deadline, so it cannot strand the
// viewer and the held frame can paint as soon as movement settles.
export const SCROLL_IDLE_MS = 200

export function scrollActive(scrolledAt, nowMs) {
  return scrolledAt != null && nowMs - scrolledAt < SCROLL_IDLE_MS
}

// Issue #563: a draft suspends the rebuild while it is in use, not for as long
// as it exists. A draft left half-typed (or restored at boot) and never touched
// again used to freeze every list for hours: an agent advanced the rows the
// human had answered, and the window kept showing the old steps as current.
// In use means the human gave this window input within DRAFT_IDLE_MS, a draft
// editor has focus in a focused window, or a dialog holding one is open. An
// idle draft keeps its text: every editor is rebuilt from module state, and one
// whose target moved goes to the unsent responses without navigating.
const DRAFT_IDLE_MS = 2 * 60_000

// `inputAt` is the human's last input in this window, or null. A clock moved
// back lapses the hold rather than stretching it.
export function recentInput(inputAt, nowMs) {
  return inputAt != null && nowMs >= inputAt && nowMs - inputAt < DRAFT_IDLE_MS
}

export function draftInUse({ inputAt = null, editorFocused = false, dialogOpen = false } = {}, nowMs) {
  return editorFocused || dialogOpen || recentInput(inputAt, nowMs)
}

// What the 3s poll may do RIGHT NOW: the §10 suspension, plus bounded press and
// scroll-interaction intervals.
export function shouldDeferRender(state, nowMs) {
  return pressHeld(state?.pressedAt ?? null, nowMs)
    || scrollActive(state?.scrolledAt ?? null, nowMs)
    || shouldSuspendRender(state)
}

// Sort order pins per render session: ids already on screen keep their relative
// order however the server re-sorts them; genuinely new ids append at the foot.
export function pinOrder(current, incoming) {
  const next = new Set(incoming)
  const kept = current.filter((id) => next.has(id))
  const seen = new Set(kept)
  return [...kept, ...incoming.filter((id) => !seen.has(id))]
}

// `openRowId` still needs render-time reconciliation even though expansion no
// longer pauses polling: a deep link can target a board or a filtered-out item,
// and stale open state must not leak into later renders.
export function reconcileOpenRow(openId, renderedIds) {
  if (openId == null) return null
  const ids = renderedIds instanceof Set ? renderedIds : new Set(renderedIds ?? [])
  return ids.has(openId) ? openId : null
}

// ── the idle frame (issue #298) ──────────────────────────────────────────────
// A poll tick that changed nothing used to rebuild the whole page every 3 s. The
// poll may skip its paint only when the frame on screen was painted from exactly
// the inputs this tick produced (each snapshot read reused its representation,
// the fresh reads returned the same bytes, the same boot marker, history window
// and lens) and nothing is waiting to paint. Time still moves every label that
// reads the clock (ages, staleness, snooze expiry, follow-up due, dormancy), so
// a frame older than CLOCK_REPAINT_MS repaints however idle the data is.
// Relative ages are minute-granular (relMs), and every clock threshold is
// minutes or longer, so a 30 s clock keeps each one within half a minute.
const CLOCK_REPAINT_MS = 30_000

/** Whether two frames' inputs are the same values, compared by identity. */
export function sameInputs(a, b) {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
}

// `painted` is { inputs, at } of the last complete frame, or null when none
// is on screen (or the last one threw before finishing).
export function pollMaySkipPaint({ inputs, painted, renderDirty, nowMs }) {
  return painted != null && !renderDirty
    // a clock that moved back repaints rather than holding the frame
    && nowMs >= painted.at && nowMs - painted.at < CLOCK_REPAINT_MS
    && sameInputs(painted.inputs, inputs)
}
