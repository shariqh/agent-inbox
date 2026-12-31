// test/important-fixes.test.ts
// Fix round 2 (final whole-branch review): the five IMPORTANT findings in
// public/app.js, pinned as SOURCE TEXT — this file asserts STRUCTURE no runtime
// test can see: WHICH shared predicate each call site feeds, and that there is
// exactly one of them (tenet 3).
// The BEHAVIOURAL half now runs for real against jsdom in
// test/dom/render-agreement.test.ts (I1–I4) and test/dom/toggle-row.test.ts (I5).
// That is five FINDINGS but SIX tests — I2 has two, one per empty state — so a
// count of "five" over there is a count of tests that does not exist.
//
// DISCRIMINATION, re-verified by reverting each hunk on THIS tree one at a time
// (the older "all five verified to fail on 4f12144^" was a claim about a tree six
// commits behind, which is not the same statement):
//   I2  the `!rest.length` guard removed          → 1 red, "claimed 'no boards' above
//                                                  the fold holding the match"
//       the `!stale.length` guard removed        → 1 red, "denied a match the stale
//                                                  fold is holding"
//   I3  markNotesSeen back to an unconditional now() → 4 red across
//       render-agreement + issue-31, incl. the watermark stamp itself
//   I4  repliedEntries narrowed back to the strict awaiting-pickup subset → 1 red,
//       "expected [] to deeply equal [ 'ship it?' ]"
//   I5  `keepalive: true` removed                → 1 red, "expected undefined to be true"
// Keep both files; they cover different things.
// The parts that could be lifted into pure functions were: reconcileOpenRow
// (test/poll.test.ts), seenWatermark (test/notes.test.ts), repliedEntries
// (test/rowview.test.ts) and isAskingQuestion (test/attention.test.ts) carry real
// behavioural coverage; this file pins that app.js actually calls them.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')

const fn = (name: string, endMarker: string) => {
  const start = js.indexOf(name)
  expect(start, `${name} not found in public/app.js`).toBeGreaterThan(-1)
  const end = js.indexOf(endMarker, start)
  expect(end, `end marker ${endMarker} not found after ${name}`).toBeGreaterThan(-1)
  return js.slice(start, end)
}

// ── I5: a staged ★ flushed on close used a non-keepalive fetch ───────────────
// Spec §5 promises the POST fires "immediately on tab blur/close", but a plain
// fetch started in beforeunload is routinely cancelled on teardown: the row said
// "Sent: <label>" and nothing was written, leaving the agent blocked.
describe('I5 · postJSON survives page teardown', () => {
  it('sets keepalive on the write fetch', () => {
    expect(fn('async function postJSON(', '\nfunction allItems')).toMatch(/keepalive:\s*true/)
  })
})

// ── I1: an entry resolved its own SECOND attention predicate ─────────────────
// Spec §7 tenet 3: the dock badge, the rail badges and the Needs-you tab count
// derive from one predicate, and findEntryData re-validates an entry through it.
describe('I1 · findEntryData re-validates through THE attention predicate', () => {
  const find = fn('function findEntryData(', '\n// rows the user expanded in the matrix')

  it('findEntryData re-validates through the same shared predicates', () => {
    // isAskingItem is isAskingQuestion plus the open hand-off (#612), so a hand-off stays an ask
    expect(find).toMatch(/isAskingItem\(/)
    expect(find).toMatch(/isBlockedRowAttention\(/)
    expect(find).not.toMatch(/!it\.reply/)
    expect(find).not.toMatch(/status === 'blocked'/)
  })
})

// ── I3: notes chip vs Notes tab count, and read-marking ──────────────────────
describe('I3 · one scope for both note numbers, and only rendered notes get marked read', () => {
  it('the foot chip is fed the SAME scoped notes the tab count is computed from', () => {
    const extras = fn('function renderNeedsYouExtras(', '\n// the calm state')
    expect(extras, 'the chip still reads the global lastData.g.notes').not.toMatch(/lastData\.g\.notes/)
    expect(extras).toMatch(/function renderNeedsYouExtras\(host,\s*notes\)/)
    expect(fn('function renderNeedsYou(', '\n// the stale fold')).toMatch(/renderNeedsYouExtras\(footer,\s*g\.notes/)
  })

  it('markNotesSeen advances the unit-tested watermark instead of stamping now()', () => {
    const mark = fn('function markNotesSeen(', '\n}')
    expect(mark).toMatch(/seenWatermark\(/)
    expect(mark).not.toMatch(/new Date\(\)/)
  })

  it('Find marks only viewed notes and keeps the global hidden set (UX pass, slice 4: Notes\' renderGroups became Find\'s)', () => {
    const body = fn('function markFindNotesSeen(', '\nfunction pressFindRow')
    expect(body).toMatch(/markNotesSeen\(viewed,/)
    expect(body).toMatch(/const shownIds = new Set\(viewed\./)
    // the hidden set is the GLOBAL one — a note behind the rail filter was never
    // shown either, and one watermark covers every scope
    expect(body).toMatch(/lastData\.g\.notes/)
  })
})

// ── I4: answered-and-picked-up open questions rendered nowhere ───────────────
describe('I4 · the dimmed foot group keeps picked-up-but-open questions', () => {
  it('renderNeedsYou feeds the list repliedEntries, not the strict awaiting-pickup subset', () => {
    const body = fn('function renderNeedsYou(', '\n// the stale fold')
    expect(body).toMatch(/repliedEntries\(items,/)
    // `awaitingPickupEntries` was the strict subset this call site used to use. It has
    // since been deleted outright (issue #31.4 — nothing called it any more), so this
    // is a never-come-back guard rather than a live either/or.
    expect(body).not.toMatch(/awaitingPickupEntries\(items,/)
  })
})
