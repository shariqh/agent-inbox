// Pure tab model for the content tabs, the places at the top of the rail.
// Dependency-free (Node-testable): the attention count is INJECTED rather than
// imported, so the filter-blindness rule is stated here instead of hiding inside
// a call site.

// Home (`dashboard`) holds the asks and the lanes on one page: there is no separate Inbox tab
// `find` (UX pass, slice 4) replaces Notes and History, and (step B) Chats: its Chats chip
// `cards` (Agent cards step 1) is shown only while the mesh is on, and never counted
export const TAB_IDS = ['dashboard', 'boards', 'agents', 'find', 'cards']

// the active tab is never persisted — the app always opens at the live desk
export const DEFAULT_TAB = 'dashboard'

// `globalAttention` is the §7 predicate over UNFILTERED data; `scoped` is the
// project/agent-narrowed view; `unreadNotes` is an ALREADY-COMPUTED number (the
// caller decides what "unread" means). Home's count (the asks that need you) is
// filter-blind by construction: selecting a project narrows the list, never the
// global signal. Agents (release 5) sits after Plans and carries no count: the
// bottom slot's strip counts the sessions on every page. Find (UX pass,
// slice 4) counts the unread notes; History's total went with its page.
export function tabCounts({ globalAttention, unreadNotes, scoped }) {
  return {
    dashboard: globalAttention,
    boards: scoped.boards.length,
    find: unreadNotes ?? 0,
  }
}

// (A `livePresence(activity)` helper used to live here, commented "still used by
// the footer strip". It was not: livebar.js's liveSummary re-derives `!a.idle`
// itself, and nothing else ever imported this. Deleted with issue #31.4 —
// test/dead-exports.test.ts now fails the moment an export goes quiet like that.)
