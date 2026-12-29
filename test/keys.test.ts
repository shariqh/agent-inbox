import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { keyAction, rovingIndex, deckEntryAt, KEYBOARD_COMMANDS } from '../public/keys.js'

describe('keyAction — list keys', () => {
  it('j/ArrowDown move down, k/ArrowUp move up', () => {
    expect(keyAction('j', {})).toEqual({ type: 'move', delta: 1 })
    expect(keyAction('ArrowDown', {})).toEqual({ type: 'move', delta: 1 })
    expect(keyAction('k', {})).toEqual({ type: 'move', delta: -1 })
    expect(keyAction('ArrowUp', {})).toEqual({ type: 'move', delta: -1 })
  })
  it('Enter does nothing; x dismisses, e resolves, s snoozes, p pins, / focuses search (K1, K5)', () => {
    expect(keyAction('Enter', {})).toBeNull()
    expect(keyAction('x', {})).toEqual({ type: 'dismiss' })
    expect(keyAction('e', {})).toEqual({ type: 'resolve' })
    expect(keyAction('s', {})).toEqual({ type: 'snooze' })
    expect(keyAction('p', {})).toEqual({ type: 'pin' })
    expect(keyAction('/', {})).toEqual({ type: 'search' })
  })
  it('Space shows Details, m opens More, n adds a note (K5)', () => {
    expect(keyAction(' ', {})).toEqual({ type: 'details' })
    expect(keyAction('m', {})).toEqual({ type: 'more' })
    expect(keyAction('n', {})).toEqual({ type: 'note' })
  })
  it('1-4 pick option N — but only options that exist', () => {
    expect(keyAction('1', { optionCount: 3 })).toEqual({ type: 'option', index: 0 })
    expect(keyAction('3', { optionCount: 3 })).toEqual({ type: 'option', index: 2 })
    expect(keyAction('4', { optionCount: 3 })).toBeNull()
    expect(keyAction('1', { optionCount: 0 })).toBeNull()
  })
  it('returns null for unmapped keys', () => {
    expect(keyAction('q', {})).toBeNull()
    expect(keyAction('5', { optionCount: 9 })).toBeNull()
  })
})

describe('keyAction — never steal a keystroke from an input', () => {
  it('is inert while typing, except Escape which blurs', () => {
    expect(keyAction('j', { typing: true })).toBeNull()
    expect(keyAction('x', { typing: true })).toBeNull()
    expect(keyAction('1', { typing: true, optionCount: 3 })).toBeNull()
    expect(keyAction('Escape', { typing: true })).toEqual({ type: 'blur' })
    for (const key of ['t', 's', 'p', ' ', 'm', 'n', 'Enter']) expect(keyAction(key, { typing: true })).toBeNull()
  })
})

describe("keyAction: 't' goes to the first ask (K4)", () => {
  it('is the first intent', () => {
    expect(keyAction('t', {})).toEqual({ type: 'first' })
  })
  it('is inert while the deck is open, as every Home key is', () => {
    for (const key of ['t', 's', 'p', ' ', 'm', 'n']) expect(keyAction(key, { deckOpen: true })).toBeNull()
  })
})

describe('keyAction: the Escape ladder (K7)', () => {
  it('closes the deck, then Priority, then More, then Details, then an archived peek, then clears the selection', () => {
    const all = { deckOpen: true, priorityOpen: true, moreOpen: true, detailsOpen: true, peeking: true }
    expect(keyAction('Escape', { ...all, typing: true })).toEqual({ type: 'blur' })
    expect(keyAction('Escape', all)).toEqual({ type: 'closeDeck' })
    expect(keyAction('Escape', { ...all, deckOpen: false })).toEqual({ type: 'closePriority' })
    expect(keyAction('Escape', { moreOpen: true, detailsOpen: true, peeking: true })).toEqual({ type: 'closeMore' })
    expect(keyAction('Escape', { detailsOpen: true, peeking: true })).toEqual({ type: 'closeDetails' })
    expect(keyAction('Escape', { peeking: true })).toEqual({ type: 'exitPeek' })
    expect(keyAction('Escape', {})).toEqual({ type: 'clearSelection' })
  })
  it('never closes the ask in front: no collapse intent is left', () => {
    expect(keyAction('Escape', { expanded: true } as never)).toEqual({ type: 'clearSelection' })
  })
})

describe('keyAction — the triage deck keeps the same keys as the list', () => {
  it('maps j/k and the arrows onto deck navigation', () => {
    expect(keyAction('j', { deckOpen: true })).toEqual({ type: 'deckNext' })
    expect(keyAction('ArrowRight', { deckOpen: true })).toEqual({ type: 'deckNext' })
    expect(keyAction('k', { deckOpen: true })).toEqual({ type: 'deckPrev' })
    expect(keyAction('ArrowLeft', { deckOpen: true })).toEqual({ type: 'deckPrev' })
  })
  it('still accepts an option by number inside the deck', () => {
    expect(keyAction('2', { deckOpen: true, optionCount: 2 })).toEqual({ type: 'option', index: 1 })
  })
})

describe('rovingIndex — tablist roving focus', () => {
  it('wraps forward and back', () => {
    expect(rovingIndex(0, 'ArrowDown', 3)).toBe(1)
    expect(rovingIndex(2, 'ArrowDown', 3)).toBe(0)
    expect(rovingIndex(0, 'ArrowUp', 3)).toBe(2)
    expect(rovingIndex(1, 'ArrowRight', 3)).toBe(2)
    expect(rovingIndex(1, 'ArrowLeft', 3)).toBe(0)
  })
  it('Home/End jump to the ends and unmapped keys hold', () => {
    expect(rovingIndex(2, 'Home', 4)).toBe(0)
    expect(rovingIndex(0, 'End', 4)).toBe(3)
    expect(rovingIndex(2, 'a', 4)).toBe(2)
  })
  it('is safe on an empty tablist', () => {
    expect(rovingIndex(0, 'ArrowDown', 0)).toBe(0)
  })
})

// fix round 1: `keyTargetItem`'s deck-index lookup used to be a raw
// `triageDeck.entries[triageDeck.index]`, pinned only by a source-string test
// that also matched the brief's original UNSAFE reference (it never asserted
// the out-of-range/empty-deck guard, so reintroducing the crash would have
// passed it). Extracted into a pure, unit-tested helper instead — this is the
// executable guarantee; the empty/out-of-range cases are real test cases
// below, not just a source-string pin.
describe('deckEntryAt — the triage deck index is not always in range', () => {
  it('returns the entry at a valid index', () => {
    expect(deckEntryAt(['a', 'b', 'c'], 1)).toBe('b')
  })
  it('returns null on an empty deck (the "all clear" state) — this used to throw downstream', () => {
    expect(deckEntryAt([], 0)).toBeNull()
  })
  it('returns null for an out-of-range index', () => {
    expect(deckEntryAt(['a'], 3)).toBeNull()
    expect(deckEntryAt(['a'], -1)).toBeNull()
  })
  it('is safe with no entries array at all', () => {
    expect(deckEntryAt(undefined, 0)).toBeNull()
    expect(deckEntryAt(null, 0)).toBeNull()
  })
})

// spec §13 regression: keyboard '1'-'4' must answer whatever the triage deck is
// SHOWING, not whatever the list still has selected underneath it. app.js has no
// DOM test harness in this repo (see test/shell.test.ts), so this is source-level.
describe('app.js wiring — deck-open keyboard options target the deck entry, not the list selection', () => {
  const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')

  it('defines keyTargetItem, deriving from the deck entry (via deckEntryAt) while triageDeck is open', () => {
    const start = js.indexOf('function keyTargetItem')
    expect(start, 'keyTargetItem is missing').toBeGreaterThan(-1)
    const fn = js.slice(start, start + 500)
    expect(fn).toContain('triageDeck')
    expect(fn).toContain('deckEntryAt(triageDeck.entries, triageDeck.index)')
    expect(fn).toContain('findEntryData(')
    expect(fn).toMatch(/entry\s*\?/) // explicit null-guard around findEntryData — belt-and-suspenders with deckEntryAt itself
  })

  it('runIntent resolves its target through keyTargetItem(), not a bare selectedItem()', () => {
    const start = js.indexOf('function runIntent')
    const body = js.slice(start, js.indexOf('function initKeys'))
    expect(body).toContain('keyTargetItem()')
    expect(body).not.toContain('const it = selectedItem()')
  })

  it("initKeys computes optionCount from the same target — 1-4 can't validate against one item and answer another", () => {
    const start = js.indexOf('function initKeys')
    const body = js.slice(start, js.indexOf('function wireTablist'))
    expect(body).toContain('optionCount: optionOrder(keyTargetItem()?.options).length')
  })

  it("dismiss and resolve also resolve through keyTargetItem(), not a bare selectedId", () => {
    const start = js.indexOf('function runIntent')
    const body = js.slice(start, js.indexOf('function initKeys'))
    const dismiss = body.slice(body.indexOf("case 'dismiss'"), body.indexOf("case 'resolve'"))
    const resolve = body.slice(body.indexOf("case 'resolve'"), body.indexOf("case 'search'"))
    expect(dismiss).toContain("act(it.id, 'dismiss')")
    expect(dismiss).toContain('guestHub()')
    expect(resolve).toContain('act(it.id')
  })

  it('has no staged dismiss and no star any more (U10)', () => {
    for (const gone of ['function stageDismiss', 'stagedDismiss', 'starStage', 'stagedStars', 'rowStarOption', 'stagedLabel', 'cancelStagedItemIntent']) {
      expect(js, gone).not.toContain(gone)
    }
  })

  it('T brings the first queue ask forward on Home and never opens the deck (K4)', () => {
    const body = js.slice(js.indexOf('function runIntent'), js.indexOf('function initKeys'))
    const first = body.slice(body.indexOf("case 'first'"), body.indexOf('case', body.indexOf("case 'first'") + 5))
    expect(first).toContain('queueIds()[0]')
    expect(body).not.toContain("case 'openDeck'")
    expect(body).not.toContain("case 'expand'")
    expect(body).not.toContain("case 'collapse'")
  })

  it('leaves E and X inert on a launch ask and on a plan row, and Home-only keys off Home (K6, K8)', () => {
    const keys = js.slice(js.indexOf('function homeKeyInert'), js.indexOf('function initKeys'))
    expect(keys).toContain('isLaunchAskItem')
    expect(keys).toContain("kind === 'row'")
    expect(keys).toContain('guestHub()')
    const init = js.slice(js.indexOf('function initKeys'))
    expect(init.indexOf('HOME_ONLY_INTENTS.has(')).toBeGreaterThan(-1)
    // the keys' own keyAction call, not K9's Z branch above it
    expect(init.indexOf('homeKeyInert(')).toBeLessThan(init.indexOf('e.preventDefault()', init.indexOf('keyAction(e.key')))
  })
})

// fix round 1 (Important #1): renderNeedsYou rebuilds every `.nrow` from
// scratch on EVERY render() — including the 3s poll — and, before this fix,
// had no idea a row was keyboard-selected. `selectedId` kept working in the
// closure (j/k never broke), but the VISIBLE `.selected` class and the row's
// real DOM focus were destroyed every ~3s and only self-healed on the next
// keypress: for a screen-reader user that reads as random flakiness, not a
// clean failure. This source pin complements the behavioral DOM coverage by
// failing at the ordering mistake itself.
describe('app.js wiring — keyboard row selection survives the poll rebuild (spec §13, fix round 1)', () => {
  const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')

  it('captures whether focus was already in the list BEFORE clearing it, and restores selection after rebuilding', () => {
    const start = js.indexOf('function renderNeedsYou')
    expect(start, 'renderNeedsYou is missing').toBeGreaterThan(-1)
    const body = js.slice(start, js.indexOf('function staleFoldEl'))
    const captureAt = body.indexOf('hadListFocus =')
    // release 6: the queue column keeps its head and rebuilds the rest; the age is no tab stop any more (L6)
    // a poll under the pointer keeps its list in the page (L10): the call names it as a third argument
    const clearAt = body.indexOf('replaceNeedsYouBody(queue, head')
    const restoreAt = body.lastIndexOf('restoreRowSelection(hadListFocus && !restoredCardFocus, ')
    expect(captureAt, 'hadListFocus is not captured').toBeGreaterThan(-1)
    expect(clearAt, 'replaceNeedsYouBody(queue, head, …) not found').toBeGreaterThan(-1)
    expect(restoreAt, 'row focus is not restored after giving card controls first refusal').toBeGreaterThan(-1)
    // captured BEFORE the list is cleared — clearing a focused element's
    // subtree moves document.activeElement immediately, so capturing after
    // would always read false
    expect(captureAt).toBeLessThan(clearAt)
    // restored AFTER the rebuild, not before it (the new rows don't exist yet)
    expect(restoreAt).toBeGreaterThan(clearAt)
  })

  it('restoreRowSelection is NOT gated behind the poll-suspend check — selection must survive an ordinary, non-suspended poll too', () => {
    const start = js.indexOf('function restoreRowSelection')
    expect(start, 'restoreRowSelection is missing').toBeGreaterThan(-1)
    const body = js.slice(start, start + 400)
    expect(body).toContain('markSelectedRow(selectedId)')
    expect(body).not.toContain('shouldSuspendRender')
    expect(body).not.toContain('suspendState')
  })

  it('only steals DOM focus back when focus was already in the list — never the search box or a draft input', () => {
    const start = js.indexOf('function restoreRowSelection')
    const body = js.slice(start, start + 400)
    expect(body).toContain('if (focusIt)')
  })

  it('selectRow and restoreRowSelection share one class/attr/tabIndex helper, so the two paths cannot drift', () => {
    const selectStart = js.indexOf('function selectRow')
    const selectBody = js.slice(selectStart, js.indexOf('function selectedItem'))
    expect(selectBody).toContain('markSelectedRow(id)')
    const restoreStart = js.indexOf('function restoreRowSelection')
    const restoreBody = js.slice(restoreStart, restoreStart + 400)
    expect(restoreBody).toContain('markSelectedRow(selectedId)')
  })
})

// Release 2 (Y8): the sheet names the rail's keys in plain words, and lists Delete on a focused project.
describe('KEYBOARD_COMMANDS: the sheet rows of release 2', () => {
  it('names the release 2 sheet rows', () => {
    const by = (id: string) => KEYBOARD_COMMANDS.find((c) => c.id === id)!
    expect(by('projects').label).toBe('Projects, then the arrows between them')
    expect(by('focus').label).toBe('Move through controls; use arrows for pickers and the divider')
    expect(by('archiveProject')).toMatchObject({ key: 'Delete', display: 'Delete / ⌫', legacy: true, group: 'Every control' })
    expect(by('archiveProject').selector).toBeUndefined()
  })
})

// Release 3 (P6): the Settings index's keys, one row after release 2's.
describe('KEYBOARD_COMMANDS: the sheet row of release 3', () => {
  it('names the Settings index keys in the sheet', () => {
    const ids = KEYBOARD_COMMANDS.map((c) => c.id)
    const row = KEYBOARD_COMMANDS.find((c) => c.id === 'settingsGroups')!
    expect(row).toMatchObject({ key: 'j', display: 'Arrows or J K', label: 'Move between Settings groups', group: 'Every control', legacy: true })
    expect(row.selector).toBeUndefined()
    expect(ids.indexOf('settingsGroups')).toBe(ids.indexOf('archiveProject') + 1)
  })
})

// Release 4: the launcher's own keys, help-only rows after the search row.
describe('KEYBOARD_COMMANDS: the launcher rows of release 4', () => {
  it('names the launcher and its keys in the sheet', () => {
    const by = (id: string) => KEYBOARD_COMMANDS.find((c) => c.id === id)!
    const ids = KEYBOARD_COMMANDS.map((c) => c.id)
    expect(by('search').label).toBe('Go to or do anything (or press /)')
    expect(by('launcherReopen')).toMatchObject({ key: 'mod+Enter', display: 'Mod ↵', label: 'Reopen an archived project', legacy: true, group: 'Start here' })
    expect(by('launcherMove')).toMatchObject({ key: 'ArrowDown', display: '↑↓ ← →', label: 'Move between tiles and results', legacy: true, group: 'Start here' })
    expect(ids.indexOf('launcherReopen')).toBe(ids.indexOf('search') + 1)
    expect(ids.indexOf('launcherMove')).toBe(ids.indexOf('search') + 2)
  })
})

// Release 6, pull request 2 (K10): the rows of the ask in front.
describe('KEYBOARD_COMMANDS: the rows of release 6, pull request 2', () => {
  const by = (id: string) => KEYBOARD_COMMANDS.find((c) => c.id === id)
  const ids = () => KEYBOARD_COMMANDS.map((c) => c.id)
  it('rewords open, submit and dismiss', () => {
    expect(by('open')).toMatchObject({ key: 'Enter', display: 'Enter', label: 'Bring a line’s ask to the front, or press the focused tile or control', legacy: true })
    expect(by('submit')).toMatchObject({ key: 'mod+Enter', display: 'Mod Enter', label: 'Send from Plans, Find and other editors; plain Enter keeps a new line', legacy: true })
    expect(by('dismiss')).toMatchObject({ key: 'x', display: 'X', label: 'Dismiss the current item with its undo window', legacy: true })
  })
  it('adds send, first, snooze, pin, details, more and note, and drops review', () => {
    expect(by('review')).toBeUndefined()
    expect(by('send')).toMatchObject({ key: 'Enter', display: 'Enter', label: 'Send the ask’s answer; Shift Enter makes a new line', group: 'Work through items', legacy: true })
    expect(by('first')).toMatchObject({ key: 't', display: 'T', label: 'Go back to the first ask', group: 'Work through items', legacy: true })
    expect(by('snooze')).toMatchObject({ key: 's', display: 'S', label: 'Snooze the ask in front for 4 hours', group: 'Work through items', legacy: true })
    expect(by('pin')).toMatchObject({ key: 'p', display: 'P', label: 'Pin the ask in front for later', group: 'Work through items', legacy: true })
    expect(by('details')).toMatchObject({ key: ' ', display: 'Space', label: 'Show or hide the ask’s details', group: 'Work through items', legacy: true })
    expect(by('more')).toMatchObject({ key: 'm', display: 'M', label: 'Open More for the ask in front', group: 'Work through items', legacy: true })
    expect(by('note')).toMatchObject({ key: 'n', display: 'N', label: 'Add a note to the ask in front', group: 'Work through items', legacy: true })
  })
  it('puts send before submit and the new rows after dismiss, in this order', () => {
    expect(ids().indexOf('send')).toBe(ids().indexOf('submit') - 1)
    const at = ids().indexOf('dismiss')
    expect(ids().slice(at + 1, at + 7)).toEqual(['first', 'snooze', 'pin', 'details', 'more', 'note'])
  })
  it('leaves release 5’s session-page rows alone', () => {
    expect(by('askSnooze')?.key).toBe('s')
    expect(by('askPin')?.key).toBe('p')
  })
})

// Release 5 (K1, K5): G L goes to Agents, and the session page's keys are one group.
describe('KEYBOARD_COMMANDS: release 5', () => {
  const by = (id: string) => KEYBOARD_COMMANDS.find((c) => c.id === id)!
  it('G L goes to Agents, its hint on the rail place and the strip', () => {
    expect(by('sessions')).toMatchObject({ key: 'l', prefix: 'g', display: 'G L', label: 'Agents', group: 'Go to', selector: '#tabs [data-tab="agents"], #sessionsIndicator .si-k' })
  })
  it('names the session page in a Sessions group', () => {
    expect(by('cardMove')).toMatchObject({ label: 'Move between the cards in a lane on Home and Agents (the arrows too)', group: 'Sessions' })
    expect(by('cardOpen')).toMatchObject({ label: 'Open a card: a session as its page, a plan in Plans', group: 'Sessions' })
    expect(by('askOption')).toMatchObject({ label: "Choose an option of the session page's ask", group: 'Sessions' })
    expect(by('askSnooze')).toMatchObject({ label: "Snooze the session page's ask for 4 hours", group: 'Sessions' })
    expect(by('askPin')).toMatchObject({ label: "Pin the session page's ask for later", group: 'Sessions' })
    expect(by('askReply')).toMatchObject({ label: "Write an answer to the session page's ask", group: 'Sessions' })
    expect(by('focusClose')).toMatchObject({ label: 'Close the session page and go back to where you opened it', group: 'Sessions' })
    expect(by('messageClose')).toMatchObject({ label: 'Close the session page from its composer: the text is kept', group: 'Messages' })
    expect(KEYBOARD_COMMANDS.filter((c) => c.group === 'Home')).toEqual([])
  })
  it('hangs Esc on the session page’s back button', () => {
    expect(by('escape').selector).toBe('.keyboard-close, .lb-close, .relay-close, .mission-close, .mission-detail-close, .sp-back')
  })
})

describe('Z undoes the newest hold (K9, K10)', () => {
  it('maps z to undo, but never while typing', () => {
    expect(keyAction('z', { typing: false })).toEqual({ type: 'undo' })
    expect(keyAction('z', { typing: true })).toBeNull()
    expect(keyAction('Z', { typing: false })?.type).not.toBe('undo')
  })
  it('lists Undo in the sheet as Z, with the other ways to work through items', () => {
    const undo = KEYBOARD_COMMANDS.find((c) => c.id === 'undo')
    expect(undo).toEqual({ id: 'undo', key: 'z', display: 'Z', label: 'Undo the newest held action', group: 'Work through items', legacy: true })
    const ids = KEYBOARD_COMMANDS.filter((c) => c.group === 'Work through items').map((c) => c.id)
    expect(ids.indexOf('undo')).toBe(ids.indexOf('note') + 1)
  })
  it('promises the undo window on X again (W30)', () => {
    expect(KEYBOARD_COMMANDS.find((c) => c.id === 'dismiss')?.label).toBe('Dismiss the current item with its undo window')
  })
})
