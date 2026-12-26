// test/look-proof-live.test.ts: the proof tool (scripts/look-proof/) against a real headless Chrome. One test per case in
// CASES and view its file runs (`proves <case> in <view>`) runs the command on that case in both themes and both sizes:
// This Mac, the owner's other Mac and a guest, the last two on studio's Inbox through its real remote entry
// (scripts/look-proof/views.mjs), and a page case in the other-mac view alone. `-t "<case>"` runs one case.
// The others prove, on small pages, that a press on a button rebuilt between the press and the release is reported
// as not landed, that one built again before the press is taken as landed on the fresh button only while it still
// matches the selector, and is recorded as rebuilt, that a press on a label is one press, and that two overlapping buttons are reported as a pair. Off unless AGENT_INBOX_LOOK_PROOF=1 (`npm run test:look-proof`) and Chrome
// is at its default path, so CI runs only the fast look-proof tests.
//
// The command runs with TMPDIR set to a scratch folder, so its run folder (stores, Chrome's profile,
// pids.json) lies inside it and afterEach removes it; the tool itself deletes nothing.
//
// Today's app fails some of each case's checks. TODAY lists each one exactly, by combination, with the state it
// shows in (the picture taken before its measure step), so this test passes on today's app and fails on any new,
// changed or fixed finding: when release 1 fixes one, it comes off the list (scripts/look-proof/README.md lists
// the same ones, and states how many lines each case has). No check is loosened and no case has an exception.
//
// A test that fails or times out first stops the proof command and waits for it, then every process recorded in
// its run folders, through the tool's own stopRecorded, then keeps its folders and prints where (stopAndKeep,
// test/look-proof-keep.ts).
// The `TODAY`, `runEveryStage` and `stopAndKeep` blocks at the end are fast tests that run without the switch.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openPage, type Page } from '../scripts/look-proof/cdp.mjs'
import { expandCase, loadCase, stepsFor, VIEWS, type Case, type SizeName, type Step, type View } from '../scripts/look-proof/cases.mjs'
import { commandOf, pickPort, portIsFree, recordPid, startChrome, startedOf, type Started } from '../scripts/look-proof/env.mjs'
import {
  boxesOf, clippedText, collectClips, collectColours, collectControls, collectMarks, collectTexts, contrastFailures, installRecorder, markFailures,
  offMeaning, overlappingPairs, paletteOf,
} from '../scripts/look-proof/measure.mjs'
import { hoverStep, pressStep, type Report } from '../scripts/look-proof/proof.mjs'
import { findingsOf, heldOf, macFolderOf, otherProblems, pressesOf, readmeCounts, statesOf } from './look-proof-findings.js'
import { runEveryStage, stopAndKeep } from './look-proof-keep.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
const README = readFileSync(join(REPO, 'scripts', 'look-proof', 'README.md'), 'utf8')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const COMBO_MS = 120_000

// the cases the live test runs, in run order
const CASES: readonly string[] = [
  'home-today', 'look-plans', 'look-find', 'look-agents', 'look-cards', 'look-sheets', 'look-dialogs', 'look-calm', 'look-empty', 'look-offline',
]
const caseFile = (name: string) => join(REPO, 'scripts', 'look-proof', 'cases', `${name}.json`)
const LOADED: Record<string, Case> = Object.fromEntries(CASES.map((name) => [name, loadCase(caseFile(name))]))

// what today's app fails, by combination id; each entry takes one of the forms findingsOf writes
// (test/look-proof-findings.ts): `<state>: contrast <ratio> at <path>`, `<state>: clip <path>`,
// `<state>: overlap <a> and <b>`, `<state>: mark <ratio> at <path>`, `<state>: colour <family or rgb(r, g, b)> at <path>`,
// `<state>: cvd <a> and <b> <distance> <normal|protan|deutan>` or `moved <selector as the case writes it>`

/** Each finding in each of the states, as `<state>: <finding>`. */
const inStates = (states: readonly string[], ...findings: string[]): string[] => states.flatMap((state) => findings.map((f) => `${state}: ${f}`))

// what every page around the cases shares, without its state
// the whole page: at 1440x900 the sidebar is too narrow for its content
const SIDEBAR = 'div.app-shell > aside.sidebar-shell'
const SIDEBAR_CLIPPED = `home: clip ${SIDEBAR}`
// the tab strip at 1000x700: in the dark theme a tab's name (4.25 to 1), and where a tab shows a count ("1"), the
// count, 3.54 to 1 dark and 4.41 to 1 light
const TAB_COUNT = 'aside.sidebar-shell > div#tabs.tabstrip > button.tab > span.tab-count'
const TAB_NAME = 'contrast 4.25 at aside.sidebar-shell > div#tabs.tabstrip > button.tab > span.tab-name'
const TABS: Record<'dark' | 'light', string[]> = { dark: [`contrast 3.54 at ${TAB_COUNT}`, TAB_NAME], light: [`contrast 4.41 at ${TAB_COUNT}`] }
// the rail at 1440x900: a quiet project's name, which a guest has only where garden is quiet, and, in the dark theme,
// the count of a project with an escalated ask (4 to 1)
const RAIL_NAME = 'nav#rail > div.rail-row > button.rail-tab.quiet > span.rail-name'
const RAIL_QUIET: Record<'dark' | 'light', string> = { dark: `contrast 2.86 at ${RAIL_NAME}`, light: `contrast 2.28 at ${RAIL_NAME}` }
const RAIL_ESCALATED = 'contrast 4 at nav#rail > div.rail-row > button.rail-tab > span.rail-badge.escalated'
// the outcomes card on the dashboard and its list, clipped at home
const OUTCOMES = 'section#dashboard.panel > div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes'
const OUTCOME_LIST = 'div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes > div.dashboard-outcome-list'
const OUTCOMES_CLIPPED = [`home: clip ${OUTCOMES}`, `home: clip ${OUTCOME_LIST}`]
// green words in the light theme: the activity ribbon's outcome key, 3.26 to 1, wherever the ribbon is drawn
const RIBBON_KEY = 'contrast 3.26 at section.dashboard-card.dashboard-activity > div.dashboard-activity-total > span.dash-ribbon-legend > span.dash-ribbon-key-outcome'
// an open card's live session name, 3.74 to 1 in the light theme
const LIVE = 'contrast 3.74 at div.nrow-card-head > div > div.nrow-card-session > span.nrow-session.live'

// home-today: the still step's selectors as the case writes them, so a moved box is named without its random card id
const HOME_HELD = heldOf(LOADED['home-today']!.steps)
const BOARD_ID = 'div.lb-row-card > details.card-context > div.meta > span.board-id'
const REPLY = 'div.nrow-card-compose > div.row-answer > div.reply-row > textarea.reply-input'
const CARD_CLOSE = 'div.nrow.nrow-row > div.nrow-card > div.nrow-card-head > button.nrow-card-close'
const GLYPH = 'div.nrow.nrow-row > div.nrow-l1 > div.nrow-primary > button.nrow-glyph'
const PLAN_META = 'div.nrow-card-scroll > div.lb-row-card > details.card-context > div.meta'
const DECLINE = 'div.row-answer > details.disposition-menu > div.disposition-actions > button.disposition-btn.decline'
// the fence and tomatoes rows move up when the soil card opens, and stay there through the polls
const MOVED = [`moved ${HOME_HELD[1]}`, `moved ${HOME_HELD[2]}`]
// the board row's card: its reply box and its close button are clipped wherever it is open (at home only at
// 1440x900, where that card is open by itself)
const CARD_CLIPPED = inStates(['details', 'more'], `clip ${REPLY}`, `clip ${CARD_CLOSE}`)
const HOME_CARD_CLIPPED = inStates(['home'], `clip ${REPLY}`, `clip ${CARD_CLOSE}`)
// the card's own text: in the dark theme its board id and its Decline button; in the light theme the board id, the
// plan line in Details, and the live session name in every state the card is open in
const CARD_DARK = [`details: contrast 3.45 at ${BOARD_ID}`, `more: contrast 4.25 at ${DECLINE}`]
const CARD_LIGHT = [
  `details: contrast 2.62 at ${BOARD_ID}`, `details: contrast 3.86 at ${PLAN_META}`, ...inStates(['details', 'hover', 'more'], LIVE),
]
// by theme and size; each view starts from these
const HOME: Record<string, string[]> = {
  'dark-1440x900': [
    ...OUTCOMES_CLIPPED, ...HOME_CARD_CLIPPED, SIDEBAR_CLIPPED, `home: ${RAIL_ESCALATED}`, `home: contrast 4.38 at ${GLYPH}`,
    ...CARD_DARK, ...CARD_CLIPPED, ...MOVED,
  ],
  'dark-1000x700': [...OUTCOMES_CLIPPED, ...inStates(['home'], ...TABS.dark), `home: contrast 4.38 at ${GLYPH}`, ...CARD_DARK, ...CARD_CLIPPED, ...MOVED],
  'light-1440x900': [...OUTCOMES_CLIPPED, ...HOME_CARD_CLIPPED, SIDEBAR_CLIPPED, `home: ${LIVE}`, ...CARD_LIGHT, ...CARD_CLIPPED, ...MOVED],
  'light-1000x700': [...OUTCOMES_CLIPPED, `home: ${RIBBON_KEY}`, ...inStates(['home'], ...TABS.light), ...CARD_LIGHT, ...CARD_CLIPPED, ...MOVED],
}
// the owner's views, on either Mac, add the quiet kitchen project's rail name, which a guest, given garden only, does
// not have
const OWNER_HOME: Record<string, string[]> = {
  ...HOME,
  'dark-1440x900': [...HOME['dark-1440x900']!, `home: ${RAIL_QUIET.dark}`],
  'light-1440x900': [...HOME['light-1440x900']!, `home: ${RAIL_QUIET.light}`],
}

/** One case's lists in every view it runs: `byLook` gives a view's lists by `<theme>-<size>`. */
const listsOf = (name: string, byLook: (view: View) => Record<string, string[]>): Record<string, string[]> => Object.fromEntries(
  (LOADED[name]!.views ?? VIEWS).flatMap((view) => Object.entries(byLook(view)).map(([look, list]) => [`${name}-${view}-${look}`, list])),
)

// look-plans: the plan full (plans), a step's detail open (step), a waiting step's answers open too (answers), the
// pointer on its plain answer (answer-hover, contrast only), the archived plans open (archived), and Plan flow (flow).
// Every state but flow is measured over the whole page, and a panel once open stays open, so most findings repeat from
// state to state; flow measures Plan flow alone (#missionbox), which covers the page with a scrim
const PLAN_ALL = ['plans', 'step', 'answers', 'answer-hover', 'archived'] // the states measured over the whole page
const PLAN_FULL = ['plans', 'step', 'answers', 'archived'] // of those, the ones measured for overlap and clip too
const PLAN_OPEN = ['step', 'answers', 'archived'] // a step's panel is open
const PLAN_OPEN_ALL = ['step', 'answers', 'answer-hover', 'archived']
const ROW_EXPAND = 'table.board-table.matrix > tr.board-row > td.row-action > button.row-expand'
const ROW_EXPAND_OPEN = 'table.board-table.matrix > tr.board-row.open > td.row-action > button.row-expand'
const PANEL_REPLY = 'div.row-panel > div.row-answer > div.reply-row > textarea.reply-input'
const PANEL_SEND = 'div.row-panel > div.row-answer > div.reply-row > button'
const ARCHIVED_SUMMARY = 'details.archived-fold > details.board.complete > summary.card-summary.plan-line'
const FLOW_ROOT = 'div#missionbox > div.mission-panel > div.mission-graph > div.mission-root-column'
const FLOW_RESULT = 'div.mission-graph > div.mission-paths > div.mission-path > div.mission-result.empty'
const SESSIONS = 'div.app-shell > aside.sidebar-shell > button#sessionsIndicator.sessions-indicator'
const PROJECTS_TOGGLE = 'div.app-shell > aside.sidebar-shell > div#projectDisclosure.project-disclosure.tablet-projects > button#projectDisclosureToggle.project-disclosure-toggle'
const AGENT_SELECT = 'div.app-shell > aside.sidebar-shell > label.agent-pick > select#agentSelect'
const KEYBOARD_HELP = 'div.workspace-shell.content > header#topbar > div#keyboardTools.keyboard-tools > button#keyboardHelp'
// a step's note beside whose step it is, which only a guest's rows carry (a guest sees the owner named)
const ROW_NOTE = (row: string) => `details.board > table.board-table.matrix > tr.${row} > td.row-note.has-who`
const PLANS_EVERY = [...inStates(PLAN_OPEN, `clip ${PANEL_REPLY}`), ...inStates(['flow'], `clip ${FLOW_ROOT}`)]
const PLANS_WIDE = [...inStates(PLAN_FULL, `clip ${SIDEBAR}`), ...inStates(['archived'], `overlap ${KEYBOARD_HELP} and ${ROW_EXPAND}`)]
const PLANS_NARROW = inStates(['archived'], `overlap ${SESSIONS} and ${PANEL_SEND}`, `overlap ${SESSIONS} and ${PANEL_REPLY}`,
  `overlap ${PROJECTS_TOGGLE} and ${PANEL_REPLY}`, `overlap ${AGENT_SELECT} and ${PANEL_REPLY}`)
const PLANS_DARK = [
  ...inStates(PLAN_ALL, `contrast 2.14 at ${ROW_EXPAND}`, `contrast 3.33 at ${ROW_EXPAND}`),
  ...inStates(PLAN_OPEN_ALL, `contrast 3.33 at ${ROW_EXPAND_OPEN}`), ...inStates(['archived'], `contrast 4.01 at ${ARCHIVED_SUMMARY} > span.plan-count`),
  ...inStates(['flow'], `contrast 1.92 at ${FLOW_RESULT}`),
]
const PLANS_LIGHT = [
  ...inStates(PLAN_ALL, `contrast 2.21 at ${ROW_EXPAND}`, `contrast 2.45 at ${ROW_EXPAND}`),
  ...inStates(PLAN_OPEN_ALL, `contrast 2.45 at ${ROW_EXPAND_OPEN}`),
  ...inStates(['archived'], `contrast 2.88 at ${ARCHIVED_SUMMARY} > span.plan-count`, `contrast 2.26 at ${ARCHIVED_SUMMARY} > span.complete-badge`),
  ...inStates(['flow'], `contrast 1.71 at ${FLOW_RESULT}`),
]
const PLANS: Record<string, string[]> = {
  'dark-1440x900': [...PLANS_EVERY, ...PLANS_WIDE, ...PLANS_DARK, ...inStates(PLAN_ALL, RAIL_ESCALATED)],
  'dark-1000x700': [...PLANS_EVERY, ...PLANS_NARROW, ...PLANS_DARK, ...inStates(PLAN_ALL, ...TABS.dark)],
  'light-1440x900': [...PLANS_EVERY, ...PLANS_WIDE, ...PLANS_LIGHT],
  'light-1000x700': [...PLANS_EVERY, ...PLANS_NARROW, ...PLANS_LIGHT, ...inStates(PLAN_ALL, ...TABS.light)],
}
// a guest's step notes, which name whose step it is, are clipped at 1000x700
const GUEST_NOTES = [
  ...inStates(PLAN_FULL, ...['board-row', 'board-row.needs-answer', 'board-row.waits-other'].map((row) => `clip ${ROW_NOTE(row)}`)),
  ...inStates(PLAN_OPEN, `clip ${ROW_NOTE('board-row.open')}`),
]
const GUEST_PLANS: Record<string, string[]> = {
  ...PLANS,
  'dark-1000x700': [...PLANS['dark-1000x700']!, ...GUEST_NOTES],
  'light-1000x700': [...PLANS['light-1000x700']!, ...GUEST_NOTES],
}

// look-find: the three searches (answer, plan, done) find the same, in every view; the quiet project in the rail at
// 1440x900 is garden
const FIND_STATES = ['answer', 'plan', 'done']
const FIND: Record<string, string[]> = {
  'dark-1440x900': inStates(FIND_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.dark),
  'dark-1000x700': inStates(FIND_STATES, ...TABS.dark),
  'light-1440x900': inStates(FIND_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.light),
  'light-1000x700': inStates(FIND_STATES, ...TABS.light),
}
// look-agents: the home with seven sessions at work, Just landed and the ribbon (home), and the first session's panel
// open beside its card (session). The two answered asks, in cellar and attic, are not a guest's, given garden only; at
// 1440x900 one rail line stands for every quiet project name in the rail, in every view (a guest's holds garden alone)
const AGENT_STATES = ['home', 'session']
const ASK_META = 'div.nrow.nrow-item > div.nrow-l1 > div.nrow-meta'
const FOCUS_ANSWERED = 'section.dash-focus-part.sp-asks > div.dash-focus-asks > p.sp-answered'
const MSG_SEND = 'div.dash-focus-composer > div.msg-composer > div.msg-actions > button.msg-send'
const OUTCOME_LINK = 'div.dashboard-grid > section.dashboard-card.dashboard-outcomes > div.dashboard-outcome-list > button.dashboard-outcome::after'
const RIBBON_MARK = 'div.dash-ribbon > div.dash-ribbon-lane > span.dash-ribbon-track > span.dash-ribbon-mark.outcome'
const WORKING = 'aside#dashFocus.dash-focus > div.sp-head > div.dash-focus-head > span.sp-state.tone-working'
// in the light theme, in every view: the green of the outcomes (each outcome's link mark, the ribbon's key and its
// outcome marks) in both states, and the session panel's working state
const AGENTS_GREEN = [
  ...inStates(AGENT_STATES, `contrast 3.26 at ${OUTCOME_LINK}`, RIBBON_KEY, `contrast 3.35 at ${RIBBON_MARK}`),
  `session: contrast 3.13 at ${WORKING}`,
]
// each answered ask's muted chip and its time, in both states; its dismiss button at home; the session panel's answered ask
const AGENTS_ASKS_DARK = [
  ...inStates(AGENT_STATES, `contrast 2.89 at ${ASK_META} > span.chip.chip-muted`, `contrast 3.63 at ${ASK_META} > span.chip.chip-muted`,
    `contrast 3.56 at ${ASK_META} > time.nrow-asked`, `contrast 4.16 at ${ASK_META} > time.nrow-asked`),
  ...inStates(['home'], `contrast 3.78 at ${ASK_META} > button.nrow-dismiss`),
  ...inStates(['session'], `contrast 4.33 at ${FOCUS_ANSWERED} > span`, `contrast 3.74 at ${FOCUS_ANSWERED} > span.sp-answered-tag`),
]
const AGENTS_ASKS_LIGHT = [
  ...inStates(AGENT_STATES, `contrast 2.66 at ${ASK_META} > span.chip.chip-muted`, `contrast 3.01 at ${ASK_META} > span.chip.chip-muted`,
    `contrast 2.78 at ${ASK_META} > time.nrow-asked`, `contrast 2.91 at ${ASK_META} > time.nrow-asked`),
  ...inStates(['home'], `contrast 3.24 at ${ASK_META} > button.nrow-dismiss`),
  ...inStates(['session'], `contrast 3.67 at ${FOCUS_ANSWERED} > span`, `contrast 3.4 at ${FOCUS_ANSWERED} > span.sp-answered-tag`,
    `contrast 3.74 at ${MSG_SEND}`),
]
const GUEST_AGENTS: Record<string, string[]> = {
  'dark-1440x900': inStates(AGENT_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.dark),
  'dark-1000x700': inStates(AGENT_STATES, TAB_NAME),
  'light-1440x900': [...inStates(AGENT_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.light), ...AGENTS_GREEN],
  'light-1000x700': AGENTS_GREEN,
}
// the owner's views add the answered asks
const AGENTS: Record<string, string[]> = {
  'dark-1440x900': [...GUEST_AGENTS['dark-1440x900']!, ...AGENTS_ASKS_DARK],
  'dark-1000x700': [...GUEST_AGENTS['dark-1000x700']!, ...AGENTS_ASKS_DARK],
  'light-1440x900': [...GUEST_AGENTS['light-1440x900']!, ...AGENTS_ASKS_LIGHT],
  'light-1000x700': [...GUEST_AGENTS['light-1000x700']!, ...AGENTS_ASKS_LIGHT],
}

// Home with nothing open, measured over the whole page (home): the outcomes card and its list are clipped, at
// 1440x900 the sidebar too and the quiet project names in the rail fail contrast in one line, the ribbon's outcome key
// fails in the light theme, and a tab's name in the dark theme at 1000x700. look-calm finds this in every view, and so
// does a guest's look-cards
const QUIET_HOME: Record<string, string[]> = {
  'dark-1440x900': [...OUTCOMES_CLIPPED, SIDEBAR_CLIPPED, `home: ${RAIL_QUIET.dark}`],
  'dark-1000x700': [...OUTCOMES_CLIPPED, `home: ${TAB_NAME}`],
  'light-1440x900': [...OUTCOMES_CLIPPED, SIDEBAR_CLIPPED, `home: ${RAIL_QUIET.light}`, `home: ${RIBBON_KEY}`],
  'light-1000x700': [...OUTCOMES_CLIPPED, `home: ${RIBBON_KEY}`],
}

// look-cards: in the owner's views, the Agent cards grid (cards) and one agent's page (agent), which fail only the
// sidebar and the rail at 1440x900 and a tab's name in the dark theme at 1000x700; a guest has no cards tab and
// measures Home (QUIET_HOME)
const CARDS_STATES = ['cards', 'agent']
const CARDS: Record<string, string[]> = {
  'dark-1440x900': inStates(CARDS_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.dark),
  'dark-1000x700': inStates(CARDS_STATES, TAB_NAME),
  'light-1440x900': inStates(CARDS_STATES, `clip ${SIDEBAR}`, RAIL_QUIET.light),
  'light-1000x700': [],
}

// look-sheets: Settings (settings), measured over its own panel, the page heading and the gear, finds nothing; so do
// its guide sheet (guide) and the keyboard sheet (keys), each measured alone; the search field and its results
// (search) fail in the dark theme. The same in every view
const SEARCH_CONTEXT = 'div#searchResults.search-results > div.search-result-group > div#search-result-0.search-result > span.search-result-context'
const SHEETS: Record<string, string[]> = {
  'dark-1440x900': [`search: contrast 4.38 at ${SEARCH_CONTEXT}`],
  'dark-1000x700': [`search: contrast 4.38 at ${SEARCH_CONTEXT}`],
  'light-1440x900': [],
  'light-1000x700': [],
}

// look-dialogs: in every view, the Review queue (review) and Handoffs (handoffs), each measured alone; then, in the
// owner's views, the archived projects (archived): the rail's fold open at 1440x900, measured over the whole page, and
// the project menu's popover at 1000x700, measured alone. Handoffs and the popover find nothing, and a guest's deck
// finds what the owner's does. A guest has no archived project and measures Home (home), where the ask in front's
// card is open by itself at 1440x900, as the board row's card is in home-today, and the queue's filter buttons,
// left open since the Review queue, fail contrast in the light theme at both sizes
const DECK_PREV = 'div#lightbox > div.lb-panel > div.lb-nav > button.lb-prev'
const DECK_REPLY = 'div.card.card-question > div.options > div.reply-row > textarea.reply-input'
const ASK_REPLY = 'div.nrow-card-compose > div.options > div.reply-row > textarea.reply-input'
const ASK_CLOSE = 'div.nrow.nrow-item > div.nrow-card > div.nrow-card-head > button.nrow-card-close'
const CLOSED_ROW = 'details.closed-fold > div.rail-row'
const CLOSED_MUTED = 'nav#rail > details.closed-fold > summary > span.closed-muted'
const STAR = 'div.nrow-l1 > div.nrow-meta > span.nrow-star > button.star-btn'
const FILTERS = 'div.tab-header > div#queueTools.queue-tools > div.queue-filter-group > button.header-toggle'
const HOME_WIDE = (state: string) => [SIDEBAR, OUTCOMES, OUTCOME_LIST, ASK_REPLY, ASK_CLOSE].map((path) => `${state}: clip ${path}`)
// the Review queue, the same in every view
const REVIEW: Record<'dark' | 'light', string[]> = {
  dark: [`review: clip ${DECK_REPLY}`, `review: contrast 1.3 at ${DECK_PREV}`],
  light: [`review: clip ${DECK_REPLY}`, `review: contrast 1.21 at ${DECK_PREV}`],
}
const DIALOGS: Record<string, string[]> = {
  'dark-1440x900': [
    ...REVIEW.dark,
    ...HOME_WIDE('archived'),
    `archived: contrast 2.87 at ${CLOSED_ROW} > button.rail-tab > span.rail-badge`,
    `archived: contrast 3.48 at ${CLOSED_ROW} > button.rail-tab > span.rail-name`,
    `archived: contrast 4.19 at ${CLOSED_MUTED}`,
    `archived: contrast 4.35 at ${CLOSED_ROW} > button.rail-reopen > span.rail-action-glyph`,
  ],
  'dark-1000x700': REVIEW.dark,
  'light-1440x900': [
    ...REVIEW.light,
    ...HOME_WIDE('archived'),
    `archived: contrast 2.55 at ${CLOSED_ROW} > button.rail-tab > span.rail-badge`,
    `archived: contrast 2.78 at ${CLOSED_ROW} > button.rail-tab > span.rail-name`,
    `archived: contrast 3.21 at ${FILTERS}`,
    `archived: contrast 3.23 at ${CLOSED_ROW} > button.rail-reopen > span.rail-action-glyph`,
    `archived: contrast 3.43 at ${CLOSED_MUTED}`,
    `archived: contrast 3.55 at ${STAR}`,
    `archived: ${LIVE}`,
  ],
  'light-1000x700': REVIEW.light,
}
const GUEST_DIALOGS: Record<string, string[]> = {
  'dark-1440x900': [...REVIEW.dark, ...HOME_WIDE('home')],
  'dark-1000x700': [...REVIEW.dark, ...OUTCOMES_CLIPPED, `home: ${TAB_NAME}`],
  'light-1440x900': [...REVIEW.light, ...HOME_WIDE('home'), `home: contrast 3.21 at ${FILTERS}`, `home: contrast 3.55 at ${STAR}`, `home: ${LIVE}`],
  'light-1000x700': [...REVIEW.light, ...OUTCOMES_CLIPPED, `home: contrast 3.21 at ${FILTERS}`, `home: contrast 3.55 at ${STAR}`, `home: ${RIBBON_KEY}`],
}

// look-calm: Home with two sessions at work and nothing that needs the reader (home), the same in every view
// (QUIET_HOME): the quiet project names in the rail are garden and kitchen for the owner, garden for a guest.
// look-empty: Home on an empty store (home), the same in every view: the outcomes card, at 1440x900 the sidebar, and a
// tab's name in the dark theme at 1000x700; with no project the rail holds no name, and with no outcome no ribbon key
const EMPTY: Record<string, string[]> = {
  'dark-1440x900': [...OUTCOMES_CLIPPED, SIDEBAR_CLIPPED],
  'dark-1000x700': [...OUTCOMES_CLIPPED, `home: ${TAB_NAME}`],
  'light-1440x900': [...OUTCOMES_CLIPPED, SIDEBAR_CLIPPED],
  'light-1000x700': OUTCOMES_CLIPPED,
}
// look-offline: the offline page (offline) finds nothing
const OFFLINE: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

const TODAY: Record<string, string[]> = {
  ...listsOf('home-today', (view) => (view === 'guest' ? HOME : OWNER_HOME)),
  ...listsOf('look-plans', (view) => (view === 'guest' ? GUEST_PLANS : PLANS)),
  ...listsOf('look-find', () => FIND),
  ...listsOf('look-agents', (view) => (view === 'guest' ? GUEST_AGENTS : AGENTS)),
  ...listsOf('look-cards', (view) => (view === 'guest' ? QUIET_HOME : CARDS)),
  ...listsOf('look-sheets', () => SHEETS),
  ...listsOf('look-dialogs', (view) => (view === 'guest' ? GUEST_DIALOGS : DIALOGS)),
  ...listsOf('look-calm', () => QUIET_HOME),
  ...listsOf('look-empty', () => EMPTY),
  ...listsOf('look-offline', () => OFFLINE),
}

/** Each combination's list in TODAY; a combination with none fails here, before its run starts. */
function todayOf(ids: string[]): Record<string, string[]> {
  const missing = ids.filter((id) => !Object.hasOwn(TODAY, id))
  if (missing.length > 0) {
    throw new Error(`TODAY has no list for ${missing.join(', ')}: add one (empty until a run finds something) before running its case`)
  }
  return Object.fromEntries(ids.map((id) => [id, TODAY[id]!]))
}

// home-today's own checks
// the Mac whose folder each view's combinations use
const MAC: Record<View, string> = { 'this-mac': 'laptop', 'other-mac': 'studio', guest: 'studio' }
// the fewest controls home-today's first measure step must find, so it never passes on an empty page: floors from
// when it measured main alone, where a guest's page at 1000x700 has four (Show keys, Keyboard, Filter, and one
// session's Open; a guest sends no messages); the whole page holds those too
const MIN_CONTROLS: Record<View, number> = { 'this-mac': 5, 'other-mac': 5, guest: 4 }
// the kitchen session's card: the owner sees it on both Macs, and a guest, given garden only, never does
const KITCHEN = { selector: '#dashboard [data-session-card][aria-label*=" in kitchen"]' }
// what each view must see that the others do not (the see steps the case limits by view)
const OWN_SEES: Record<View, Array<{ selector: string; text?: string }>> = {
  'this-mac': [KITCHEN],
  'other-mac': [KITCHEN, { selector: '.brand-copy small', text: 'studio\u2019s Inbox' }],
  guest: [{ selector: 'html[data-guest]' }],
}
type ComboReport = Report['combos'][number]
// each case's own checks of a combination's results, beyond what proveCase checks for every case
const EXTRA: Partial<Record<string, (combo: ComboReport, view: View) => void>> = {
  'home-today': (combo, view) => {
    expect(typeof combo.gutter, combo.id).toBe('number')
    const still = combo.steps.find((s) => s.do === 'still')!
    const presses = (still.during ?? []).filter((s) => s.do === 'press')
    expect(presses.map((p) => p.landed), combo.id).toEqual([true, true])
    expect(presses.map((p) => p.trusted), combo.id).toEqual([true, true])
    expect(still.boxes, combo.id).toHaveLength(5)
    const measure = combo.steps.find((s) => s.do === 'measure')!
    expect(measure.texts, combo.id).toBeGreaterThanOrEqual(20)
    expect(measure.controls, combo.id).toBeGreaterThanOrEqual(MIN_CONTROLS[view])
    expect(combo.steps.find((s) => s.do === 'count')!.ok, combo.id).toBe(true)
    const sees = combo.steps.filter((s) => s.do === 'see')
    for (const own of OWN_SEES[view]) {
      const step = sees.find((s) => s.selector === own.selector)
      expect(step?.ok, `${combo.id}: see ${own.selector}`).toBe(true)
      if (own.text !== undefined) expect(step?.text, combo.id).toBe(own.text)
    }
    // and none of another view's
    const others = Object.values(OWN_SEES).flat().filter((s) => !OWN_SEES[view].includes(s)).map((s) => s.selector)
    expect(sees.filter((s) => others.includes(s.selector as string)), combo.id).toEqual([])
    // the guest's page holds no kitchen card, by the selector the other views prove matches one
    const kitchen = combo.steps.filter((s) => s.do === 'count' && s.selector === KITCHEN.selector)
    expect(kitchen.map((s) => [s.ok, s.count]), combo.id).toEqual(view === 'guest' ? [[true, 0]] : [])
    // each disclosure of the board row's card opened, and closed again, with a real press, and was measured open
    expect(combo.steps.filter((s) => s.do === 'press').map((s) => [s.landed, s.trusted]), combo.id).toEqual(Array(5).fill([true, true]))
    // the pointer stood on a plain answer for the last measure
    expect(combo.steps.filter((s) => s.do === 'hover').map((s) => s.ok), combo.id).toEqual([true])
    for (const measure of combo.steps.filter((s) => s.do === 'measure').slice(1)) expect(measure.texts, combo.id).toBeGreaterThanOrEqual(10)
  },
}

/** The picture steps of a list, those inside a still step's `during` included. */
const picturesIn = (steps: Step[]): number => steps.reduce((n, s) => n + (s.do === 'picture' ? 1 : 0) + (s.do === 'still' ? picturesIn(s.during) : 0), 0)

const off = process.env.AGENT_INBOX_LOOK_PROOF !== '1' || !existsSync(CHROME)

const started: Started[] = []
const pages: Page[] = []
// the folders a failed test keeps: each may hold a pids.json, or a look-proof-* run folder that does
const evidence: string[] = []
const STOP_AND_KEEP_MS = 120_000
afterEach(async (context) => {
  const folders = evidence.splice(0)
  // each stage in its own try: one that throws never skips the rest, and the error that lists what failed comes last.
  // A failed test's recorded processes are stopped before any other clean-up, so nothing is stopped or removed that
  // the record should still name.
  await runEveryStage([
    ['stopping the failed test\'s recorded processes', async () => {
      if (context.task.result?.state !== 'fail') return
      const { stopped, kept } = await stopAndKeep(folders)
      console.warn(`look-proof: the test failed; stopped ${stopped.length} recorded process(es), kept ${kept.join(', ')}`)
    }],
    ['closing the pages', async () => {
      // a page of a Chrome that has already gone cannot close, and that is not a failure
      for (const page of pages.splice(0)) await page.close().catch(() => {})
    }],
    ['stopping Chrome', () => runEveryStage(started.splice(0).map((chrome) => [`Chrome ${chrome.pid}`, () => chrome.stop()] as const))],
    ['removing the scratch folders', () => removeScratchDirs()],
  ])
}, STOP_AND_KEEP_MS)

// asynchronous, as launch-locale-probe.test.ts runs its command; the environment is only what the tool needs.
// The command's own pid goes in <tmp>/pids.json, so a failed test stops it first: it then stops its children.
function runProof(args: string[], tmp: string, ms: number): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: tmp }
  const argv = [SCRIPT, ...args]
  return new Promise((done) => {
    const child = execFile(process.execPath, argv, { encoding: 'utf8', env, timeout: ms }, (error, stdout, stderr) => {
      done({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
    if (child.pid !== undefined) {
      const command = commandOf(process.execPath, argv)
      recordPid(tmp, { pid: child.pid, command, started: startedOf(child.pid, command), what: 'the proof command' })
    }
  })
}

function startsWithPng(file: string): boolean {
  const head = Buffer.alloc(PNG.length)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, head, 0, PNG.length, 0)
  } finally {
    closeSync(fd)
  }
  return head.equals(PNG)
}

// ps exits 1 when no process has the id
const gone = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 1

/** Chrome on a free port with its profile in a scratch folder, and one tab on `html`, loaded once `ready` matches. */
async function chromeWith(html: string, ready = 'button'): Promise<Page> {
  const runRoot = scratchDir('look-proof-live-chrome-')
  evidence.push(runRoot)
  mkdirSync(join(runRoot, 'chrome-home'))
  mkdirSync(join(runRoot, 'tmp'))
  const port = await pickPort(portIsFree, new Set())
  started.push(await startChrome({ chrome: CHROME, port, runRoot }))
  const page = await openPage(port, `data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  pages.push(page)
  const deadline = Date.now() + 10_000
  for (;;) {
    // the tab can still be on its first empty document, or swapping it, as the data page loads
    const loaded = await page.evaluate((win, selector) => win.document.readyState === 'complete' && win.document.querySelector(selector) !== null, ready)
      .catch(() => false)
    if (loaded) return page
    if (Date.now() > deadline) throw new Error('the data: page did not load within 10 s')
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** Runs the command on one case in one view, in both themes and both sizes, and checks what it reports. */
async function proveCase(name: string, view: View): Promise<void> {
  const file = caseFile(name)
  const c = LOADED[name]!
  const isPage = c.page !== undefined
  const combos = expandCase(c, { views: [view] })
  const today = todayOf(combos.map((x) => x.id))
  // each combination's steps, as the tool runs them at its size
  const stepsOf = Object.fromEntries(combos.map((x) => [x.id, stepsFor(c, view, `${x.width}x${x.height}` as SizeName)]))
  const tmp = scratchDir('look-proof-live-')
  const out = scratchDir('look-proof-live-out-')
  evidence.push(tmp, out)
  const result = await runProof(['run', '--out', out, '--case', file, '--view', view], tmp, 4 * COMBO_MS - 10_000)
  const reportFile = join(out, 'report.json')
  expect(existsSync(reportFile), `${result.stdout}\n${result.stderr}`).toBe(true)
  const report = JSON.parse(readFileSync(reportFile, 'utf8')) as Report
  // how many presses each combination made, and how many landed on a control the page built again (said, not judged)
  for (const combo of combos) {
    const ran = report.combos.find((x) => x.id === combo.id)
    if (!ran) continue
    const { presses, rebuilt } = pressesOf(ran.steps)
    console.info(`${name} ${view} ${combo.theme} ${combo.width}x${combo.height}: ${presses} presses, ${rebuilt} rebuilt`)
  }

  // everything the tool started is stopped, whether or not the page passed (a page case starts Chrome alone)
  expect(report.pids.length).toBeGreaterThanOrEqual(isPage ? 1 : 4)
  await waitUntil(() => report.pids.every(gone), `the pids ${report.pids.join(', ')} to be gone`)

  expect(report.combos.map((x) => x.id).sort()).toEqual(Object.keys(today).sort())
  expect(report.combos.flatMap((x) => [...(x.error ? [`${x.id}: ${x.error}`] : []), ...otherProblems(x.steps, `${x.id}: `)])).toEqual([])
  expect(Object.fromEntries(report.combos.map((x) => [x.id, findingsOf(x.steps, statesOf(stepsOf[x.id]!), heldOf(stepsOf[x.id]!))])))
    .toEqual(Object.fromEntries(Object.entries(today).map(([id, list]) => [id, [...new Set(list)].sort()])))
  // the tool still fails the run while today's findings stand
  const failing = Object.values(today).some((list) => list.length > 0)
  expect(result.status, result.stderr).toBe(failing ? 1 : 0)
  expect(report.ok).toBe(!failing)
  expect(report.unmeasured).toEqual([])

  const runs = readdirSync(tmp).filter((entry) => entry.startsWith('look-proof-'))
  expect(runs).toHaveLength(1)
  const run = join(tmp, runs[0]!)
  if (isPage) {
    // no combination folder: a page case makes no store and starts no viewer
    expect(readdirSync(run).sort()).toEqual(['chrome', 'chrome-home', 'pids.json', 'tmp'])
  } else {
    // each combination had its own folder; only tmp, Chrome's profile and home, and the record are shared
    expect(readdirSync(run).sort()).toEqual([...Object.keys(today), 'chrome', 'chrome-home', 'pids.json', 'tmp'].sort())
    for (const id of Object.keys(today)) {
      expect(readdirSync(join(run, id)), id).toEqual([MAC[view]])
      // the Mac's folder holds its store and what the case's seeds make; its HOME and runtime paths are set but
      // nothing makes them (the README says so)
      expect(readdirSync(join(run, id, MAC[view])).sort(), id).toEqual(macFolderOf(c))
      // studio's remote entry was turned on by a remote.json beside its store, readable by its owner alone
      const remote = join(run, id, MAC[view], 'db', 'remote.json')
      expect(existsSync(remote), id).toBe(view !== 'this-mac')
      if (view !== 'this-mac') expect(statSync(remote).mode & 0o777, id).toBe(0o600)
    }
  }

  for (const combo of report.combos) EXTRA[name]?.(combo, view)

  const pictures = readdirSync(out).filter((entry) => entry.endsWith('.png'))
  expect(pictures).toHaveLength(Object.values(stepsOf).reduce((n, steps) => n + picturesIn(steps), 0))
  for (const picture of pictures) expect(startsWithPng(join(out, picture)), picture).toBe(true)
}

/**
 * Runs the command on Home in one combination, with a real Chrome, and makes it die as `kind` says (the preload
 * test/fixtures/look-proof-crash.mjs) once its viewer is running; returns how it ended and what it recorded.
 */
async function dieMidRun(kind: 'throw' | 'stdout') {
  const tmp = scratchDir('look-proof-live-')
  const out = scratchDir('look-proof-live-out-')
  evidence.push(tmp, out)
  const trigger = join(tmp, 'now')
  const argv = ['--import', join(REPO, 'test', 'fixtures', 'look-proof-crash.mjs'), SCRIPT, 'run', '--out', out,
    '--view', 'this-mac', '--theme', 'dark', '--size', '1440x900']
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: tmp, LOOK_PROOF_CRASH: kind, LOOK_PROOF_CRASH_AT: trigger }
  const child = spawn(process.execPath, argv, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const command = commandOf(process.execPath, argv)
  recordPid(tmp, { pid: child.pid!, command, started: startedOf(child.pid!, command), what: 'the proof command' })
  let stderr = ''
  child.stderr!.on('data', (chunk) => { stderr += chunk })
  if (kind === 'stdout') child.stdout!.destroy()
  const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)))
  const recordedIn = (): Array<{ pid: number; started?: string; what: string }> => readdirSync(tmp).filter((name) => name.startsWith('look-proof-'))
    .flatMap((name) => (existsSync(join(tmp, name, 'pids.json')) ? JSON.parse(readFileSync(join(tmp, name, 'pids.json'), 'utf8')) : []))
  // Chrome is up and the viewer has started: the command has children to leave behind
  await waitUntil(() => recordedIn().some((r) => r.what.startsWith('viewer')), 'the viewer to be recorded', 60_000)
  writeFileSync(trigger, 'now')
  const code = await exited
  return { code, stderr, recorded: recordedIn() }
}

describe.skipIf(off)('look-proof in a real headless Chrome', () => {
  it.each(['throw', 'stdout'] as const)('stops Chrome and the viewer when the command dies from an injected %s', async (kind) => {
    const { code, stderr, recorded } = await dieMidRun(kind)
    expect(code, stderr).toBe(1)
    expect(stderr).toMatch(kind === 'throw' ? /look-proof: stopped by an uncaught error: Error: injected crash/ : /look-proof: stopped by an error on stdout/)
    expect(recorded.map((r) => r.what.split(' ')[0])).toEqual(expect.arrayContaining(['Chrome', 'viewer']))
    // every recorded child is gone, by the recorded pid, as ps shows
    await waitUntil(() => recorded.every((r) => gone(r.pid)), `the pids ${recorded.map((r) => r.pid).join(', ')} to be gone`, 30_000)
  }, 150_000)

  // every case in every view its file runs; studio's remote entry serves the other-mac and guest views
  it.each(CASES.flatMap((name) => (LOADED[name]!.views ?? VIEWS).map((view) => [name, view] as const)))(
    'proves %s in %s', (name, view) => proveCase(name, view), 4 * COMBO_MS,
  )

  it('emulates prefers-color-scheme', async () => {
    const page = await chromeWith(`<!doctype html><style>body{background:#fff}@media (prefers-color-scheme: dark){body{background:#000}}</style><body></body>`, 'body')
    await page.scheme('dark')
    expect(await page.evaluate('getComputedStyle(document.body).backgroundColor')).toBe('rgb(0, 0, 0)')
    await page.scheme('light')
    expect(await page.evaluate('getComputedStyle(document.body).backgroundColor')).toBe('rgb(255, 255, 255)')
  }, 60_000)

  it('proves the offline page in both themes', async () => {
    const tmp = scratchDir('look-proof-live-')
    const out = scratchDir('look-proof-live-out-')
    const cases = scratchDir('look-proof-live-case-')
    evidence.push(tmp, out)
    const file = join(cases, 'offline-page.json')
    writeFileSync(file, JSON.stringify({
      name: 'offline-page',
      about: 'The page the hub view shows when studio does not answer, in both themes.',
      page: 'electron/remote-offline.html',
      views: ['other-mac'],
      seed: [],
      steps: [
        { do: 'picture', name: 'start' },
        { do: 'see', selector: '#title', text: 'Can\u2019t reach studio', exact: true },
        { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast'] },
      ],
    }))
    const result = await runProof(['run', '--out', out, '--case', file, '--size', '1440x900'], tmp, 2 * COMBO_MS - 10_000)
    const reportFile = join(out, 'report.json')
    expect(existsSync(reportFile), `${result.stdout}\n${result.stderr}`).toBe(true)
    const report = JSON.parse(readFileSync(reportFile, 'utf8')) as Report

    // everything the tool started (Chrome alone, as a page case starts no viewer) is stopped
    expect(report.pids.length).toBeGreaterThanOrEqual(1)
    await waitUntil(() => report.pids.every(gone), `the pids ${report.pids.join(', ')} to be gone`)

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(report.ok).toBe(true)
    expect(report.combos.map((c) => c.id)).toEqual(['offline-page-other-mac-dark-1440x900', 'offline-page-other-mac-light-1440x900'])
    for (const combo of report.combos) {
      expect(combo.steps.find((s) => s.do === 'see')!.ok, combo.id).toBe(true)
      const measure = combo.steps.find((s) => s.do === 'measure')!
      expect(measure.texts, combo.id).toBeGreaterThanOrEqual(3)
      expect(measure.controls, combo.id).toBeGreaterThanOrEqual(1)
    }
    expect(report.unmeasured).toEqual([])

    const pictures = readdirSync(out).filter((name) => name.endsWith('.png'))
    expect(pictures).toHaveLength(2)
    for (const name of pictures) expect(startsWithPng(join(out, name)), name).toBe(true)

    // each combination draws its own theme: the page takes it from the emulated prefers-color-scheme, so
    // a run that skipped the emulation would paint the same picture twice
    const pictureOf = (id: string) => {
      const step = report.combos.find((c) => c.id === id)!.steps.find((s) => s.do === 'picture')!
      return readFileSync(String(step.file))
    }
    expect(pictureOf('offline-page-other-mac-dark-1440x900').equals(pictureOf('offline-page-other-mac-light-1440x900'))).toBe(false)

    // no combination folder: a page case makes no store and starts no viewer
    const runs = readdirSync(tmp).filter((name) => name.startsWith('look-proof-'))
    expect(runs).toHaveLength(1)
    expect(readdirSync(join(tmp, runs[0]!)).sort()).toEqual(['chrome', 'chrome-home', 'pids.json', 'tmp'])
  }, 2 * COMBO_MS)

  it('reports a press on a button rebuilt on pointerdown as not landed', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0">
<button id="b" style="position:absolute;left:40px;top:40px;width:120px;height:40px">Answer</button>
<script>
  const b = document.getElementById('b')
  b.addEventListener('pointerdown', () => {
    const fresh = document.createElement('button')
    fresh.id = 'b'
    fresh.textContent = b.textContent
    fresh.style.cssText = b.style.cssText
    b.replaceWith(fresh)
  })
</script></body>`)
    await page.evaluate(installRecorder)
    const r = await pressStep(page, '#b')
    expect(r.ok).toBe(false)
    expect(r.landed).toBe(false)
  }, 60_000)

  it('hover applies :hover', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0"><style>#h{background:#fff}#h:hover{background:#000;color:#fff}</style>
<button id="h" style="position:absolute;left:40px;top:40px;width:120px;height:40px">Plan</button></body>`)
    expect(await hoverStep(page, '#h')).toEqual({ ok: true, problems: [], hit: true, hovered: true })
    expect(await page.evaluate('getComputedStyle(document.getElementById("h")).backgroundColor')).toBe('rgb(0, 0, 0)')
  }, 60_000)

  it('reports a hover on a covered button', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0"><style>#h{background:#fff}#h:hover{background:#000;color:#fff}</style>
<button id="h" style="position:absolute;left:40px;top:40px;width:120px;height:40px">Plan</button>
<div style="position:absolute;left:0;top:0;width:400px;height:200px"></div></body>`)
    const r = await hoverStep(page, '#h')
    expect(r.ok).toBe(false)
    expect(r.hit).toBe(false)
    expect(r.problems[0]).toBe('#h is covered at its centre')
  }, 60_000)

  it('counts a press on a label as one landed, trusted press, though Chrome also clicks its control', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0">
<label id="l" for="c" style="position:absolute;left:40px;top:40px;width:120px;height:40px;display:block">Loam</label>
<input id="c" type="checkbox" style="position:absolute;left:300px;top:40px">
<script>
  window.seen = []
  addEventListener('click', (e) => window.seen.push({ on: e.target.id, trusted: e.isTrusted }), true)
</script></body>`, '#c')
    await page.evaluate(installRecorder)
    const r = await pressStep(page, '#l')
    expect(r).toEqual({ ok: true, problems: [], landed: true, trusted: true, hit: true, target: 'label#l' })
    // what Chrome fired: the label's click, then one on its control, both trusted (scripts/look-proof/README.md)
    expect(await page.evaluate('window.seen')).toEqual([{ on: 'l', trusted: true }, { on: 'c', trusted: true }])
    expect(await page.evaluate('document.getElementById("c").checked')).toBe(true)
  }, 60_000)

  it('measures nothing in a closed details, which Chrome gives a box but does not render, until a press opens it', async () => {
    // pale text, a button laid over the one below it and a clipped box, all inside a closed details
    const page = await chromeWith(`<!doctype html><body style="margin:0;background:#fff;color:#000">
<details id="d"><summary id="s" style="width:120px">Details</summary>
<p id="pale" style="margin:0;color:#bbb">Plan</p>
<div id="clip" style="height:10px;overflow:hidden">two<br>lines</div>
<button id="hb" style="display:block;margin-bottom:-30px;width:120px;height:30px">Decline</button></details>
<button id="below" style="width:120px;height:30px">Wait</button></body>`, '#below')
    await page.evaluate(installRecorder)
    const measured = async () => ({
      contrast: contrastFailures(await page.evaluate(collectTexts, 'body', [])).failures.map((f) => f.text),
      overlap: overlappingPairs(await page.evaluate(collectControls, 'body', [])).map((p) => [p.a, p.b]),
      clip: clippedText(await page.evaluate(collectClips, 'body', [])).map((c) => c.path),
      boxes: await page.evaluate(boxesOf, ['#hb', '#below']),
    })
    // what Chrome itself says of the closed details' content: a box, but not rendered
    expect(await page.evaluate('[document.getElementById("pale").getBoundingClientRect().height > 0, document.getElementById("pale").checkVisibility()]'))
      .toEqual([true, false])
    const closed = await measured()
    expect(closed).toMatchObject({ contrast: [], overlap: [], clip: [], boxes: { '#hb': null } })
    expect(closed.boxes['#below']).not.toBeNull()

    expect((await pressStep(page, '#s')).ok).toBe(true)
    expect(await page.evaluate('document.getElementById("d").open')).toBe(true)
    const open = await measured()
    expect(open.contrast).toEqual(['Plan'])
    expect(open.overlap).toEqual([['details#d > button#hb', 'button#below']])
    expect(open.clip).toEqual(['details#d > div#clip'])
    expect(open.boxes['#hb']).not.toBeNull()
  }, 60_000)

  it('colours finds a pink wash and passes an allowed pink dot', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;padding:10px;background:#EFEFEF">
<div class="card" style="background:#fff;padding:10px">
<div id="row" style="background:rgba(208, 80, 127, .1)">Row</div>
<span class="dot" style="display:inline-block;width:8px;height:8px;background:#D0507F"></span>
</div>
<button>Plan</button></body>`)
    const samples = await page.evaluate(collectColours, 'body', ['.dot'], [])
    expect(samples).toContainEqual(expect.objectContaining({ path: expect.stringMatching(/span\.dot$/), allowedBy: ['.dot'] }))
    const fixture = JSON.parse(readFileSync(join(REPO, 'test', 'fixtures', 'look-proof-tokens.json'), 'utf8'))
    const { failures, unmeasured } = offMeaning(samples, { pink: ['.dot'] }, paletteOf(fixture, 'light'))
    expect(unmeasured).toEqual([])
    expect(failures).toHaveLength(1)
    expect(failures[0]!.path).toBe('div.card > div#row')
    expect(failures[0]!.colour).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
  }, 60_000)

  it("colours reads a glow, a gradient stop and a checkbox's accent as Chrome writes them", async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;padding:10px;background:#fff">
<div id="glow" style="box-shadow:0 2px 8px rgba(208, 80, 127, .3);background-image:linear-gradient(#D0507F, #fff)">Glow</div>
<input id="tick" type="checkbox" checked style="accent-color:#A63864">
<button>Plan</button></body>`)
    const samples = await page.evaluate(collectColours, 'body', [], [])
    const at = (id: string, property: string) => samples.filter((s) => s.path.endsWith(id) && s.property === property)
    const [glow] = at('div#glow', 'box-shadow')
    // a translucent colour comes back from the canvas a step off in each channel (Chrome read 209, 79, 126)
    for (const [i, v] of [208, 80, 127].entries()) expect(Math.abs(glow!.colour![i]! - v)).toBeLessThanOrEqual(1)
    expect(glow?.colour?.[3]).toBeCloseTo(0.3, 2)
    expect(at('div#glow', 'background-image').map((s) => s.colour)).toEqual([[208, 80, 127, 1], [255, 255, 255, 1]])
    expect(at('input#tick', 'accent-color').map((s) => s.colour)).toEqual([[166, 56, 100, 1]])
    // the button and the page set no accent, so Chrome reports theirs as auto and nothing is read
    expect(samples.filter((s) => s.property === 'accent-color')).toHaveLength(1)
    const fixture = JSON.parse(readFileSync(join(REPO, 'test', 'fixtures', 'look-proof-tokens.json'), 'utf8'))
    const { failures, unmeasured } = offMeaning(samples, {}, paletteOf(fixture, 'light'))
    expect(unmeasured).toEqual([])
    expect(failures).toContainEqual({ path: 'div#glow', colour: 'pink', properties: ['background-image'] })
    expect(failures.find((f) => f.path === 'div#glow' && f.properties.includes('box-shadow'))?.colour).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
    // the old light accent is in no family
    expect(failures).toContainEqual({ path: 'input#tick', colour: 'rgb(166, 56, 100)', properties: ['accent-color'] })
  }, 60_000)

  it('reads a key cap drawn by ::after and a ring drawn by ::before', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;padding:10px;background:#fff">
<style>#k::after{content:attr(data-shortcut);color:#777;background:#fff;margin-left:4px} .ring::before{content:"";display:inline-block;width:8px;height:8px;border:2px solid #A91610;border-radius:50%}</style>
<button id="k" data-shortcut="K" style="background:#fff;color:#000;border:0">Go</button><span class="ring">studio offline</span></body>`)
    // the key cap's #777 on white is 4.48 to 1, under 4.5
    const texts = contrastFailures(await page.evaluate(collectTexts, 'body', []))
    expect(texts.unmeasured).toEqual([])
    expect(texts.failures).toContainEqual({ path: expect.stringMatching(/button#k::after$/), text: 'K', ratio: 4.48 })
    // the ring's red border on white is 7.48 to 1
    const marks = await page.evaluate(collectMarks, ['.ring::before'])
    expect(marks).toHaveLength(1)
    expect(marks[0]!.path).toMatch(/span\.ring::before$/)
    expect(markFailures(marks)).toEqual({ failures: [], unmeasured: [] })
    // red is allowed only where the case says
    const fixture = JSON.parse(readFileSync(join(REPO, 'test', 'fixtures', 'look-proof-tokens.json'), 'utf8'))
    const light = paletteOf(fixture, 'light')
    const loose = offMeaning(await page.evaluate(collectColours, 'body', [], []), {}, light)
    const ring = loose.failures.find((f) => f.path.endsWith('span.ring::before'))
    expect(ring?.colour).toBe('red')
    expect(ring?.properties).toContain('border-top-color')
    const allowed = offMeaning(await page.evaluate(collectColours, 'body', ['.ring::before'], []), { red: ['.ring::before'] }, light)
    expect(allowed.failures.filter((f) => f.path.endsWith('span.ring::before'))).toEqual([])
  }, 60_000)

  it('reports two overlapping buttons', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0">
<button style="position:absolute;left:40px;top:40px;width:120px;height:40px">Loam</button>
<button style="position:absolute;left:50px;top:40px;width:120px;height:40px">Compost mix</button>
</body>`)
    const controls = await page.evaluate(collectControls, 'body', [])
    expect(controls).toHaveLength(2)
    expect(overlappingPairs(controls)).toHaveLength(1)
  }, 60_000)

  it('skips a control scrolled under a sticky or a fixed bar, and still reports two controls drawn over each other', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;height:3000px">
<header id="top" style="position:sticky;top:0;height:60px;background:#fff;z-index:20">
<button id="keys" style="margin:10px 0 0 300px;width:100px;height:40px">Keyboard</button><button id="mine" style="margin:10px 0 0 -20px;width:80px;height:40px">Show keys</button></header>
<button id="tuck" style="display:block;margin:-20px 0 0 310px;width:60px;height:30px">Tuck</button>
<nav id="side" style="position:fixed;top:0;left:500px;width:150px;height:60px;background:#fff;z-index:30"><button id="menu" style="width:120px;height:40px">Menu</button></nav>
<div id="strip" style="position:fixed;left:0;top:200px;width:120px;height:60px;z-index:40"></div>
<div style="height:400px"></div>
<div style="position:relative;height:60px"><button id="open" style="position:absolute;left:310px;top:0;width:60px;height:30px">Open</button>
<button id="pick" style="position:absolute;left:510px;top:0;width:60px;height:30px">Pick</button></div>
<div style="position:relative;height:40px"><button id="soil" style="position:absolute;left:40px;top:0;width:80px;height:30px">Soil</button>
<button id="count" style="position:absolute;left:100px;top:-6px;width:30px;height:20px">3</button></div>
<div style="position:relative;height:200px"><button id="a1" style="position:absolute;left:20px;top:70px;width:60px;height:30px">Beds</button>
<button id="a2" style="position:absolute;left:70px;top:70px;width:30px;height:30px">2</button>
<button id="row" style="position:absolute;left:200px;top:70px;width:80px;height:30px">Row</button></div>
<button id="fab" style="position:fixed;left:250px;top:200px;width:40px;height:30px">+</button></body>`)
    const named = (pairs: Array<{ a: string; b: string }>) => pairs.map((p) => [p.a, p.b].map((s) => s.split(' > ').pop()).join(' and ')).sort()
    // at rest nothing scrolled: Tuck, pulled under the sticky bar by a negative margin, overlaps Keyboard
    expect(named(overlappingPairs(await page.evaluate(collectControls, 'body', [])))).toContain('button#keys and button#tuck')
    // scrolled so Open lies under Keyboard in the sticky bar and Pick under Menu in the fixed bar; Beds and 2 cross
    // inside the transparent fixed strip, and Row under the fixed + button
    await page.evaluate((win) => win.scrollTo(0, 440))
    const controls = await page.evaluate(collectControls, 'body', [])
    expect(named(overlappingPairs(controls.map((c) => ({ ...c, covered: [] }))))).toEqual(['button#a1 and button#a2', 'button#keys and button#mine',
      'button#keys and button#open', 'button#menu and button#pick', 'button#row and button#fab', 'button#soil and button#count'])
    expect(named(overlappingPairs(controls))).toEqual(['button#a1 and button#a2', 'button#keys and button#mine', 'button#row and button#fab',
      'button#soil and button#count'])
  }, 60_000)

  it('skips text the app hides for screen readers only, and still reports a clipped neighbour', async () => {
    // the app's own .visually-hidden rule, as public/style.css writes it
    const rule = /\.visually-hidden \{[^}]*\}/.exec(readFileSync(join(REPO, 'public', 'style.css'), 'utf8'))?.[0]
    expect(rule).toMatch(/clip-path: inset\(50%\)/)
    // pale text on white (#bbb, 1.92 to 1), hidden the app's way, beside pale text clipped by a box that does not scroll
    const page = await chromeWith(`<!doctype html><body style="margin:0;background:#fff;color:#000"><style>${rule}</style>
<h1 style="margin:0;font-size:16px">Plans <span id="vh" class="visually-hidden" style="color:#bbb">in garden</span></h1>
<div id="clip" style="height:10px;overflow:hidden;color:#bbb">two<br>lines</div>
<button>Plan</button></body>`)
    // how Chrome writes the two clips, which the rule reads; and the span's content is larger than its box, so the
    // clip check would read it, and it has a box Chrome takes as visible
    expect(await page.evaluate((win) => {
      const el = win.document.getElementById('vh')!
      const cs = win.getComputedStyle(el)
      return [cs.clipPath, cs.clip, cs.position, el.scrollWidth > el.clientWidth, el.checkVisibility()]
    })).toEqual(['inset(50%)', 'rect(0px, 0px, 0px, 0px)', 'absolute', true, true])
    const texts = await page.evaluate(collectTexts, 'body', [])
    expect(texts.map((t) => t.text)).not.toContain('in garden')
    expect(contrastFailures(texts).failures.map((f) => f.text)).toEqual(['two lines'])
    expect(clippedText(await page.evaluate(collectClips, 'body', [])).map((c) => c.path)).toEqual(['div#clip'])
  }, 60_000)

  it('counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;font:14px/1.5 sans-serif">
<style>.line::after{content:'';position:absolute;top:0;bottom:0;right:-20px;width:2px;background:#888}</style>
<div id="handle" style="position:relative;width:200px">Garden<div style="position:absolute;top:0;bottom:0;right:-6px;width:12px"></div></div>
<div id="line" class="line" style="position:relative;width:200px">Kitchen</div>
<button id="spill" style="width:60px;white-space:nowrap">Compost mix for beds</button>
<div id="wide" style="width:100px"><div style="width:150px">Loam</div></div>
<button id="badge" style="position:relative;width:80px">Soil<span style="position:absolute;right:-14px;top:0">12</span></button>
<div id="cut" style="width:100px;overflow:hidden;white-space:nowrap">A long note that is cut</div>
<div id="contents" style="width:100px"><span style="display:contents"><span style="display:inline-block;width:150px">Rows</span></span></div>
<div id="tall" style="height:30px;width:60px"><div style="height:40px">Beds</div></div>
<div id="slack" style="height:30px;width:60px;font-size:10px;line-height:32px">Beds</div>
<div id="top" style="height:30px;width:60px"><div style="position:relative;top:-4px;height:20px;line-height:20px">Rows</div><div style="height:20px"></div></div>
<div id="left" style="width:100px;white-space:nowrap"><span style="position:relative;left:-6px">Rows</span><div style="width:150px;height:1px"></div></div></body>`)
    expect(await page.evaluate('document.characterSet')).toBe('UTF-8')
    const all = await page.evaluate(collectClips, 'body', [])
    // the two that cut nothing are still collected (their content is wider than they are), with nothing past the edge
    expect(all.filter((c) => /^div#(handle|line)/.test(c.path)).map((c) => [c.path, c.spillX])).toEqual([['div#handle', 0], ['div#line.line', 0]])
    const found = clippedText(all)
    expect(found.map((c) => c.path).sort()).toEqual(['button#badge', 'button#spill', 'div#contents', 'div#cut', 'div#left', 'div#tall', 'div#top', 'div#wide'])
    const at = (path: string) => found.find((c) => c.path === path)!
    // an in-flow child 10 px past the bottom
    expect([at('div#tall').axes, at('div#tall').spillY]).toEqual([['y'], 10])
    // a 32 px line in 30 px whose text is inside: collected, nothing past the edge, not found
    expect(all.find((c) => c.path === 'div#slack')?.spillY).toBe(0)
    // content 4 px past the top, while an empty block makes the scroll size
    expect([at('div#top').axes, at('div#top').spillY]).toEqual([['y'], 4])
    // text 6 px past the left edge
    expect([at('div#left').axes, at('div#left').spillX]).toEqual([['x'], 6])
  }, 60_000)

  // A page whose button is built again, at the same place, on the pointer's first move onto it: the move the press
  // sends before it presses (cdp.mjs mouse), so the mark is on a node that has left the document by the click,
  // while the press, the release and the click all reach the fresh node. Each event is logged with the generation
  // of the button it reached (0 the marked one, 1 the fresh one).
  const rebuiltOnMove = (freshId: string) => `<!doctype html><body style="margin:0">
<button id="b" data-gen="0" style="position:absolute;left:40px;top:40px;width:120px;height:40px">More</button>
<script>
  window.log = []
  const old = document.getElementById('b')
  window.old = old
  for (const type of ['pointermove', 'mousemove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    addEventListener(type, (e) => {
      const gen = e.target.dataset ? e.target.dataset.gen : undefined
      if (gen !== undefined && window.log.at(-1) !== type + ' ' + gen) window.log.push(type + ' ' + gen)
    }, true)
  }
  old.addEventListener('pointermove', () => {
    if (!old.isConnected) return
    const fresh = document.createElement('button')
    fresh.id = '${freshId}'
    fresh.dataset.gen = '1'
    fresh.textContent = old.textContent
    fresh.style.cssText = old.style.cssText
    old.replaceWith(fresh)
  })
</script></body>`

  it('takes a press on a button built again under the pointer before the click as landed, and records rebuilt', async () => {
    const page = await chromeWith(rebuiltOnMove('b'))
    await page.evaluate(installRecorder)
    const r = await pressStep(page, '#b')
    // the marked button really left the document, and every event of the press after the move reached the fresh one
    expect(await page.evaluate('[window.old.isConnected, document.getElementById("b") === window.old, document.getElementById("b").dataset.gen]'))
      .toEqual([false, false, '1'])
    expect(await page.evaluate('window.log')).toEqual(['pointermove 0', 'pointerdown 1', 'mousedown 1', 'pointerup 1', 'mouseup 1', 'click 1'])
    expect(r).toEqual({ ok: true, problems: [], landed: true, trusted: true, hit: true, target: 'button#b', rebuilt: true })
  }, 60_000)

  it('reports a press as not landed when the button built again no longer matches the selector', async () => {
    const page = await chromeWith(rebuiltOnMove('c'))
    await page.evaluate(installRecorder)
    const r = await pressStep(page, '#b')
    expect(await page.evaluate('[window.old.isConnected, document.getElementById("b"), document.getElementById("c").dataset.gen]'))
      .toEqual([false, null, '1'])
    expect(await page.evaluate('window.log')).toEqual(['pointermove 0', 'pointerdown 1', 'mousedown 1', 'pointerup 1', 'mouseup 1', 'click 1'])
    expect(r).toEqual({
      ok: false, problems: ['the press on #b did not land: 1 click, the first on button#c'], landed: false, trusted: false, hit: true, target: 'button#c',
    })
  }, 60_000)
})

describe('TODAY', () => {
  it('CASES names every case file in scripts/look-proof/cases/, and nothing else', () => {
    const files = readdirSync(join(REPO, 'scripts', 'look-proof', 'cases')).filter((entry) => entry.endsWith('.json')).map((entry) => entry.slice(0, -'.json'.length))
    expect([...CASES].sort()).toEqual(files.sort())
  })

  it('names every combination of every case, and nothing else', () => {
    expect(Object.keys(TODAY).sort()).toEqual(CASES.flatMap((name) => expandCase(LOADED[name]!).map((x) => x.id)).sort())
  })

  it('refuses a combination with no list before a run starts, and gives each other its own', () => {
    const id = 'home-today-this-mac-dark-1440x900'
    expect(todayOf([id])).toEqual({ [id]: TODAY[id] })
    expect(() => todayOf([id, 'look-attic-this-mac-dark-1440x900', 'look-attic-guest-dark-1440x900'])).toThrow(
      'TODAY has no list for look-attic-this-mac-dark-1440x900, look-attic-guest-dark-1440x900: add one (empty until a run finds something) before running its case',
    )
  })

  it('the README states how many lines each case has in TODAY', () => {
    const lines = (name: string) => expandCase(LOADED[name]!).reduce((n, x) => n + new Set(TODAY[x.id] ?? []).size, 0)
    expect(readmeCounts(README)).toEqual(Object.fromEntries(CASES.map((name) => [name, lines(name)])))
  })
})

describe('README', () => {
  it('numbers sixteen things only a person can check, and says sixteen', () => {
    const start = README.indexOf('## What only a person can check')
    const part = README.slice(start, README.indexOf('\n## ', start + 1))
    expect((part.match(/^\d+\. \*\*/gm) ?? []).map((m) => Number.parseInt(m, 10))).toEqual(Array.from({ length: 16 }, (_, i) => i + 1))
    expect(part).toMatch(/These\s+sixteen\s+things/)
  })
})

describe('runEveryStage', () => {
  it('runs every stage in order, and returns when none failed', async () => {
    const ran: string[] = []
    await runEveryStage([['one', () => { ran.push('one') }], ['two', async () => { ran.push('two') }]])
    expect(ran).toEqual(['one', 'two'])
  })

  it('runs the stages after one that throws, then throws one error that lists each that failed', async () => {
    const ran: string[] = []
    const error = await runEveryStage([
      ['stopping the failed test\'s processes', () => { ran.push('stop'); throw new Error('ps said no') }],
      ['closing the pages', () => { ran.push('pages') }],
      ['stopping Chrome', async () => { ran.push('chrome'); throw new Error('Chrome would not stop') }],
      ['removing the scratch folders', () => { ran.push('folders') }],
    ]).then(() => null, (e: unknown) => e as Error)
    expect(ran).toEqual(['stop', 'pages', 'chrome', 'folders'])
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toBe("2 of 4 clean-up stages failed: stopping the failed test's processes: ps said no; stopping Chrome: Chrome would not stop")
  })

  it('names a stage that threw something that is not an Error', async () => {
    const error = await runEveryStage([['stopping Chrome', () => { throw 'plain text' }]]).then(() => null, (e: unknown) => e as Error)
    expect(error!.message).toBe('1 of 1 clean-up stages failed: stopping Chrome: plain text')
  })
})

describe('stopAndKeep', () => {
  const SLEEPER = join(REPO, 'test', 'fixtures', 'look-proof-sleeper.mjs')
  const PARENT = join(REPO, 'test', 'fixtures', 'look-proof-parent.mjs')
  let child: ChildProcess | null = null
  afterEach(async () => {
    // only this test's own child, by its handle
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await once(child, 'exit')
    }
    child = null
  })

  async function sleeper(): Promise<ChildProcess> {
    child = spawn(process.execPath, [SLEEPER], { env: { PATH: process.env.PATH ?? '' }, stdio: 'ignore' })
    await once(child, 'spawn')
    return child
  }

  it('stops the recorded process through stopRecorded, then keeps the folder and its record', async () => {
    const folder = scratchDir('look-proof-keep-')
    const run = join(folder, 'look-proof-AbC123')
    mkdirSync(run)
    const own = await sleeper()
    const exited = once(own, 'exit')
    const command = commandOf(process.execPath, [SLEEPER])
    const started = startedOf(own.pid!, command)
    expect(started).not.toBeNull()
    recordPid(run, { pid: own.pid!, command, started, what: 'a sleeper' })

    const { stopped, kept } = await stopAndKeep([folder])
    await exited
    expect(stopped).toEqual([own.pid])
    expect(kept).toEqual([`${folder}-kept`])
    expect(existsSync(folder)).toBe(false)
    expect(JSON.parse(readFileSync(join(`${folder}-kept`, 'look-proof-AbC123', 'pids.json'), 'utf8'))).toEqual([
      { pid: own.pid, command, started, what: 'a sleeper' },
    ])
    // back where the scratch clean-up removes it
    renameSync(`${folder}-kept`, folder)
  })

  it('leaves a recorded pid alone when ps shows another command', async () => {
    const folder = scratchDir('look-proof-keep-')
    const own = await sleeper()
    const started = startedOf(own.pid!, commandOf(process.execPath, [SLEEPER]))!
    recordPid(folder, { pid: own.pid!, command: '/usr/bin/false', started, what: 'not this sleeper' })
    // a stale id that the same node now holds for another script
    recordPid(folder, { pid: own.pid!, command: commandOf(process.execPath, [join(REPO, 'scripts', 'look-proof', 'proof.mjs'), 'run']), started, what: 'the proof command' })
    // the right command, started at another time: a pid that another run's child holds
    recordPid(folder, { pid: own.pid!, command: commandOf(process.execPath, [SLEEPER]), started: 'Mon Jan  1 00:00:00 2001', what: 'an earlier sleeper' })
    // the right command and no start time, as an older record has it
    recordPid(folder, { pid: own.pid!, command: commandOf(process.execPath, [SLEEPER]), what: 'a sleeper recorded without a start time' })
    const { stopped, kept } = await stopAndKeep([folder])
    expect(stopped).toEqual([])
    expect(own.exitCode === null && own.signalCode === null).toBe(true)
    renameSync(kept[0]!, folder)
  })

  it('stops the proof command first, and only then reads the run folder, so a child it started meanwhile is stopped too', async () => {
    const folder = scratchDir('look-proof-keep-')
    const run = join(folder, 'look-proof-AbC123')
    mkdirSync(run)
    const args = [PARENT, run]
    const own = spawn(process.execPath, args, { env: { PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'ignore'] })
    child = own
    const [ready] = await once(own.stdout!, 'data') as [Buffer]
    expect(ready.toString()).toBe('ready\n')
    const command = commandOf(process.execPath, args)
    recordPid(folder, { pid: own.pid!, command, started: startedOf(own.pid!, command), what: 'the proof command' })

    const { stopped, kept } = await stopAndKeep([folder])
    const late = JSON.parse(readFileSync(join(kept[0]!, 'look-proof-AbC123', 'pids.json'), 'utf8')) as Array<{ pid: number; command: string }>
    expect(late).toEqual([expect.objectContaining({ command: commandOf(process.execPath, [SLEEPER]) })])
    expect(stopped).toEqual([own.pid, late[0]!.pid])
    expect(gone(late[0]!.pid)).toBe(true)
    renameSync(kept[0]!, folder)
  })

  it('keeps a folder with no record, and skips one that is gone', async () => {
    const folder = scratchDir('look-proof-keep-')
    const { stopped, kept } = await stopAndKeep([folder, join(folder, 'missing')])
    expect(stopped).toEqual([])
    expect(kept).toEqual([`${folder}-kept`])
    renameSync(kept[0]!, folder)
  })
})
