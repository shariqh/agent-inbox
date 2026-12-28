// public/keys.js
// Pure keyboard mapping and accessible-name helpers (spec §13). No DOM: the
// caller hands in the key plus what is on screen and gets back an intent.

export const KEYS = {
  next: ['j', 'ArrowDown'],
  prev: ['k', 'ArrowUp'],
}

export const KEYBOARD_COMMANDS = [
  { id: 'hints', key: 'f', display: 'F', label: 'Show keys for the controls on screen', group: 'Start here' },
  { id: 'help', key: '?', display: '?', label: 'Open keyboard shortcuts', group: 'Start here', selector: '#keyboardHelp' },
  { id: 'search', key: 'mod+k', display: 'Mod K', label: 'Go to or do anything (or press /)', group: 'Start here', legacy: true },
  // release 4: the launcher's own keys, handled inside it
  { id: 'launcherReopen', key: 'mod+Enter', display: 'Mod ↵', label: 'Reopen an archived project', group: 'Start here', legacy: true },
  { id: 'launcherMove', key: 'ArrowDown', display: '↑↓ ← →', label: 'Move between tiles and results', group: 'Start here', legacy: true },
  { id: 'dashboard', key: 'd', prefix: 'g', display: 'G D', label: 'Home', group: 'Go to', selector: '#tabs [data-tab="dashboard"]' },
  // Home's list of asks (no tab of its own): its tile sits on the list's heading
  { id: 'needsYou', key: 'i', prefix: 'g', display: 'G I', label: 'Needs you', group: 'Go to', selector: '#needsYouTitle' },
  { id: 'boards', key: 'p', prefix: 'g', display: 'G P', label: 'Plans', group: 'Go to', selector: '#tabs [data-tab="boards"]' },
  // UX pass, slice 4: Find in place of Notes and History. Only G F carries the tab's tile;
  // G N and G H open Find with a chip and focus its list
  { id: 'find', key: 'f', prefix: 'g', display: 'G F', label: 'Find', group: 'Go to', selector: '#tabs [data-tab="find"]' },
  { id: 'findNotes', key: 'n', prefix: 'g', display: 'G N', label: 'Find: Notes', group: 'Go to' },
  { id: 'findAll', key: 'h', prefix: 'g', display: 'G H', label: 'Find: All', group: 'Go to' },
  // step B: the Chats page folded into Find; G C opens Find with the Chats chip and focuses the field
  { id: 'findChats', key: 'c', prefix: 'g', display: 'G C', label: 'Find: Chats', group: 'Go to' },
  // Agent cards step 1: the tab exists only while the mesh is on; with it off, G M does nothing
  { id: 'cards', key: 'm', prefix: 'g', display: 'G M', label: 'Agent cards', group: 'Go to', selector: '#tabs [data-tab="cards"]' },
  { id: 'setup', key: 's', prefix: 'g', display: 'G S', label: 'Settings', group: 'Go to', selector: '#gear' },
  { id: 'agents', key: 'a', prefix: 'g', display: 'G A', label: 'Agent filter', group: 'Go to', selector: '.agent-pick' },
  { id: 'projects', key: 'o', prefix: 'g', display: 'G O', label: 'Projects, then the arrows between them', group: 'Go to', selector: '#railSep' },
  { id: 'sessions', key: 'l', prefix: 'g', display: 'G L', label: 'Agents', group: 'Go to', selector: '#tabs [data-tab="agents"], #sessionsIndicator .si-k' },
  { id: 'next', key: 'j', display: 'J / K', label: 'Move between items (arrow keys also work)', group: 'Work through items', legacy: true },
  { id: 'open', key: 'Enter', display: 'Enter', label: 'Bring a line’s ask to the front, or press the focused tile or control', group: 'Work through items', legacy: true },
  { id: 'reply', key: 'r', display: 'R', label: 'Focus the open reply box', group: 'Work through items' },
  { id: 'options', key: '1-4', display: '1-4', label: 'Choose an option in the active card', group: 'Work through items', legacy: true },
  { id: 'send', key: 'Enter', display: 'Enter', label: 'Send the ask’s answer; Shift Enter makes a new line', group: 'Work through items', legacy: true },
  { id: 'submit', key: 'mod+Enter', display: 'Mod Enter', label: 'Send from Plans, Find and other editors; plain Enter keeps a new line', group: 'Work through items', legacy: true },
  { id: 'resolve', key: 'e', display: 'E', label: 'Resolve the current item', group: 'Work through items', legacy: true },
  { id: 'dismiss', key: 'x', display: 'X', label: 'Dismiss the current item', group: 'Work through items', legacy: true },
  { id: 'first', key: 't', display: 'T', label: 'Go back to the first ask', group: 'Work through items', legacy: true },
  { id: 'snooze', key: 's', display: 'S', label: 'Snooze the ask in front for 4 hours', group: 'Work through items', legacy: true },
  { id: 'pin', key: 'p', display: 'P', label: 'Pin the ask in front for later', group: 'Work through items', legacy: true },
  { id: 'details', key: ' ', display: 'Space', label: 'Show or hide the ask’s details', group: 'Work through items', legacy: true },
  { id: 'more', key: 'm', display: 'M', label: 'Open More for the ask in front', group: 'Work through items', legacy: true },
  { id: 'note', key: 'n', display: 'N', label: 'Add a note to the ask in front', group: 'Work through items', legacy: true },
  // #307, #454 A.2: the keys of Home's lanes, listed here only (legacy: the
  // lanes (Plans in progress too) and the session page handle them where
  // focus is, so they never collide with the list of asks').
  { id: 'cardMove', key: 'j', display: 'J / K', label: 'Move between the cards in a lane on Home and Agents (the arrows too)', group: 'Sessions', legacy: true },
  { id: 'cardOpen', key: 'Enter', display: 'Enter', label: 'Open a card: a session as its page, a plan in Plans', group: 'Sessions', legacy: true },
  { id: 'askOption', key: '1-4', display: '1-4', label: "Choose an option of the session page's ask", group: 'Sessions', legacy: true },
  { id: 'askSnooze', key: 's', display: 'S', label: "Snooze the session page's ask for 4 hours", group: 'Sessions', legacy: true },
  { id: 'askPin', key: 'p', display: 'P', label: "Pin the session page's ask for later", group: 'Sessions', legacy: true },
  { id: 'askReply', key: 'r', display: 'R', label: "Write an answer to the session page's ask", group: 'Sessions', legacy: true },
  { id: 'focusClose', key: 'Escape', display: 'Esc', label: 'Close the session page and go back to where you opened it', group: 'Sessions', legacy: true },
  // #411: the message composer's keys, handled by the composer itself
  { id: 'messageSend', key: 'mod+Enter', display: 'Mod Enter', label: 'Send a message from its composer', group: 'Messages', legacy: true },
  { id: 'messageClose', key: 'Escape', display: 'Esc', label: 'Close the session page from its composer: the text is kept', group: 'Messages', legacy: true },
  // release 2: Delete or Backspace on a focused project in the rail archives it (handled by the rail itself)
  { id: 'archiveProject', key: 'Delete', display: 'Delete / ⌫', label: 'Archive the focused project', group: 'Every control', legacy: true },
  // release 3: the Settings index moves between groups (handled by the index itself)
  { id: 'settingsGroups', key: 'j', display: 'Arrows or J K', label: 'Move between Settings groups', group: 'Every control', legacy: true },
  { id: 'focus', key: 'Tab', display: 'Tab / Shift Tab', label: 'Move through controls; use arrows for pickers and the divider', group: 'Every control', legacy: true },
  { id: 'escape', key: 'Escape', display: 'Esc', label: 'Leave hints, cancel a shortcut, or close the current surface', group: 'Every control', legacy: true, selector: '.keyboard-close, .lb-close, .relay-close, .mission-close, .mission-detail-close, .sp-back' },
]

// ctx: { typing, deckOpen, optionCount, priorityOpen, moreOpen, detailsOpen, peeking }
// Release 6 (K1, K4, K5, K7): Enter does nothing here (a line's own listener brings its ask forward, a
// focused tile is a button); T goes to the first ask; S, P, Space, M and N act on the ask in front; Esc
// closes one layer and never the ask. The deck's keys stay until pull request 3 deletes the deck.
export function keyAction(key, ctx = {}) {
  const {
    typing = false,
    deckOpen = false,
    optionCount = 0,
    priorityOpen = false,
    moreOpen = false,
    detailsOpen = false,
    peeking = false,
  } = ctx
  if (key === 'Escape') {
    if (typing) return { type: 'blur' }
    if (deckOpen) return { type: 'closeDeck' }
    if (priorityOpen) return { type: 'closePriority' }
    if (moreOpen) return { type: 'closeMore' }
    if (detailsOpen) return { type: 'closeDetails' }
    if (peeking) return { type: 'exitPeek' }
    return { type: 'clearSelection' }
  }
  if (typing) return null // an input owns every other keystroke
  if (deckOpen) {
    if (key === 'ArrowRight' || KEYS.next.includes(key)) return { type: 'deckNext' }
    if (key === 'ArrowLeft' || KEYS.prev.includes(key)) return { type: 'deckPrev' }
  } else {
    if (KEYS.next.includes(key)) return { type: 'move', delta: 1 }
    if (KEYS.prev.includes(key)) return { type: 'move', delta: -1 }
    const home = { t: 'first', s: 'snooze', p: 'pin', ' ': 'details', m: 'more', n: 'note' }[key]
    if (home) return { type: home }
  }
  // accepting a recommendation by keyboard costs the same as reading it
  if (/^[1-4]$/.test(key)) {
    const index = Number(key) - 1
    return index < optionCount ? { type: 'option', index } : null
  }
  if (key === 'x') return { type: 'dismiss' }
  if (key === 'e') return { type: 'resolve' }
  if (key === '/') return { type: 'search' }
  return null
}

// Roving focus for a tablist (rail + top tabs): exactly one tab is tabbable and
// the arrows move between them.
export function rovingIndex(current, key, count) {
  if (count <= 0) return 0
  const wrap = (i) => ((i % count) + count) % count
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return wrap(current + 1)
    case 'ArrowUp':
    case 'ArrowLeft':
      return wrap(current - 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return current
  }
}

// The star's accessible name must say what one tap sends.
export function ariaAnswerLabel(option) {
  return option && option.label ? `Answer: ${option.label}` : null
}

// Every colour-coded state also carries a glyph AND text.
const LIVENESS = {
  waiting: { glyph: '◉', text: 'waiting' },
  parked: { glyph: '◌', text: 'parked' },
  stale: { glyph: '·', text: 'stale' },
}

export function livenessGlyph(liveness) {
  return LIVENESS[liveness] ?? { glyph: '·', text: String(liveness ?? '') }
}

// The triage deck's "current" entry. `index` is not always in range: the deck
// can narrow to nothing ("all clear" — entries: []) while still open, or an
// entry can age out from under a stale index. Centralizing the out-of-range
// guard here (fix round 1) turns it into an executable, unit-tested
// guarantee instead of a source-string pin on the app.js call site.
export function deckEntryAt(entries, index) {
  return (entries ?? [])[index] ?? null
}
