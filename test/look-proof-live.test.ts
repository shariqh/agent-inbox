// test/look-proof-live.test.ts: the proof tool (scripts/look-proof/) against a real headless Chrome. One test per case in
// CASES and view its file runs (`proves <case> in <view>`) runs the command on that case in both themes and both sizes:
// This Mac, the owner's other Mac and a guest, the last two on studio's Inbox through its real remote entry
// (scripts/look-proof/views.mjs), and a page case in the other-mac view alone. `-t "<case>"` runs one case.
// The others prove, on small pages, that a press on a button rebuilt between the press and the release is reported
// as not landed, that one built again before the press is taken as landed on the fresh button only while it still
// matches the selector, and is recorded as rebuilt, that a press on a tab that a count shown on the move shifts away is
// reported as not landed, that a press on a label is one press, that two overlapping buttons are reported as a pair, that a write the page sends is recorded and still reaches the network, that a held write is timed from the press that started its hold and two holds each from their own, that a page that never posts has sent none, that a scroll keeps the pointer on its scroll box until its reads settle and still reports a box the page builds again while hovered, and that fit fails a page 1 px too tall and makes the window 36 px shorter in a remote view. Off unless AGENT_INBOX_LOOK_PROOF=1 (`npm run test:look-proof`) and Chrome
// is at its default path, so CI runs only the fast look-proof tests.
//
// The command runs with TMPDIR set to a scratch folder, so its run folder (stores, Chrome's profile,
// pids.json) lies inside it and afterEach removes it; the tool itself deletes nothing.
//
// TODAY lists, by combination, each finding today's app still has, with the state it shows in (the picture taken
// before its measure step). Every list is empty since the proof tool's step that named the kept dims (release 1 fixed
// the rest), but look-timeline's, which hold the Quiet rows as the app draws them today, and those that hold Home's
// queue as designed. KEPT_DIMS lists, by kind and with a reason for each, what stays faint on purpose (an answered row, a
// disabled control): text that measures under the floor, which the tool still reports. A combination must find its
// TODAY list and its kept dims exactly, so this test passes on today's app and fails on any new, changed or fixed
// finding, and on any line in neither list (scripts/look-proof/README.md states how many lines each case has in TODAY).
// No check is loosened for them. A case may list an exception only for a pair of colours the owner approved, or a kept
// dim (`KEPT_DIMS`); each has its reason in the case file.
//
// A test that fails or times out first stops the proof command and waits for it, then every process recorded in
// its run folders, through the tool's own stopRecorded, then keeps its folders and prints where (stopAndKeep,
// test/look-proof-keep.ts).
// The `TODAY`, `KEPT_DIMS`, `runEveryStage` and `stopAndKeep` blocks at the end are fast tests that run without the switch.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openPage, type Page } from '../scripts/look-proof/cdp.mjs'
import { expandCase, loadCase, stepsFor, VIEWS, type Case, type SizeName, type Step, type View } from '../scripts/look-proof/cases.mjs'
import { busyRefusal, busyStart, commandOf, idleShare, pickPort, portIsFree, recordPid, sampleIdle, startChrome, startedOf, type Started } from '../scripts/look-proof/env.mjs'
import {
  boxesOf, clippedText, collectClips, collectColours, collectControls, collectMarks, collectTexts, contrastFailures, installRecorder, markFailures,
  offMeaning, overlappingPairs, paletteOf,
} from '../scripts/look-proof/measure.mjs'
import { hoverStep, pressStep, scrollStep, STEPS, type Report } from '../scripts/look-proof/proof.mjs'
import { findingsOf, heldOf, macFolderOf, otherProblems, pressesOf, readbacksOf, readmeCounts, statesOf } from './look-proof-findings.js'
import { runEveryStage, stopAndKeep } from './look-proof-keep.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
const README = readFileSync(join(REPO, 'scripts', 'look-proof', 'README.md'), 'utf8')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const COMBO_MS = 120_000
// a full run is refused when the machine was idle less than this over MIN_IDLE_MS: it would fail for the machine, not the page
// (LOOK_PROOF_BUSY=run runs it anyway)
const MIN_IDLE = 0.4
const MIN_IDLE_MS = 2000

// the cases the live test runs, in run order
const CASES: readonly string[] = [
  'home-today', 'look-home-ask', 'look-home-timeline', 'look-undo', 'look-plans', 'look-find', 'look-agents', 'look-strip', 'look-cards', 'look-sheets', 'look-dialogs', 'look-calm', 'look-empty',
  'look-offline', 'look-rail-few', 'look-rail-many', 'look-rail-open', 'look-rail-peek', 'look-rail-icons', 'look-keys', 'look-launcher', 'look-timeline',
  'look-agent-time',
]
const caseFile = (name: string) => join(REPO, 'scripts', 'look-proof', 'cases', `${name}.json`)
const LOADED: Record<string, Case> = Object.fromEntries(CASES.map((name) => [name, loadCase(caseFile(name))]))
// what one view of a case may take: each combination gets COMBO_MS, or STEP_MS a step when its steps need longer
// (a step takes close to a second on a loaded machine, and look-launcher runs over 180 of them in this-mac)
const STEP_MS = 1_200
const viewMs = (name: string, view: View): number => {
  const c = LOADED[name]!
  const combos = expandCase(c, { views: [view] })
  const byStep = combos.reduce((ms, x) => ms + Math.max(COMBO_MS, stepsFor(c, view, `${x.width}x${x.height}` as SizeName).length * STEP_MS), 0)
  return Math.max(4 * COMBO_MS, byStep)
}

// what today's app fails, by combination id; each entry takes one of the forms findingsOf writes
// (test/look-proof-findings.ts): `<state>: contrast <ratio> at <path>`, `<state>: clip <path>`,
// `<state>: overlap <a> and <b>`, `<state>: mark <ratio> at <path>`, `<state>: colour <family or rgb(r, g, b)> at <path>`,
// `<state>: cvd <a> and <b> <distance> <normal|protan|deutan>` or `moved <selector as the case writes it>`

/** Each finding in each of the states, as `<state>: <finding>`. */
const inStates = (states: readonly string[], ...findings: string[]): string[] => states.flatMap((state) => findings.map((f) => `${state}: ${f}`))

// what every page around the cases shares, without its state. Since step 13 the rail's quiet names are a solid grey
// step and pass, and since step 11 the count of a project with an escalated ask is the pink mark and passes, so no
// case finds the rail; since the sidebar stands on the page ground, no case finds the tab strip at 1000x700. Since
// step 14 the empty outcomes card fits its row, the ribbon's outcome key is a drawn dot and an open card's live
// session name is ink, so no case finds them

// Home's queue at 1440x900 as the approved design draws it, found wherever Home with an ask is measured at that size.
// The figure: design/one-at-a-time/spec.md 4.9, "it sits in the head's own 40 px (figure box 30 px, 8 px up)", and
// its type, "34 px / 500 / -.035em / line 30": the count's glyph box (its font's ascent and descent at 34 px) is
// taller than its 30 px line, so its text passes the figure's box by 5 px, though the box cuts nothing and the
// numerals are drawn inside it. A queue line's title: one line ending in an ellipsis, as the design's queue row
// draws it (white-space: nowrap; overflow: hidden; text-overflow: ellipsis), the whole title in the line's tooltip
const QUEUE_AS_DESIGNED = [
  'clip div#needsYouList.rows > div.queue > div.queue-head > h2#needsYouTitle.queue-figure',
  'clip div.queue > div.queue-head > h2#needsYouTitle.queue-figure > b.queue-count',
  'clip div.nrow.nrow-item > div.nrow-l1 > div.nrow-primary > span.nrow-title',
]
// home-today finds nothing else, in every view, since step 22: the 44 px reply field counts its border, so the board row's
// card no longer clips it (home, details, more), and the Plan glyph keeps its row's height, so the fence and tomatoes
// rows hold still when the soil card opens. Its card's own text passes too: its board id, the plan line in Details and
// its Decline button since step 13, and its live session name since step 14. The hover and keys-shown states added in
// steps 20 and 21 (decline-hover, send-hover, rec-hover, keys-shown) find nothing either. In home at 1440x900 it
// finds the queue as designed (QUEUE_AS_DESIGNED); at 1000x700 the queue is the one compact line
const HOME_QUEUE = inStates(['home'], ...QUEUE_AS_DESIGNED)
// the queue's figure as designed, its first two lines: a case whose queue lines' titles all fit finds only these, in each
// state it measures over Home's queue head at 1440x900
const QUEUE_FIGURE = QUEUE_AS_DESIGNED.slice(0, 2)
const HOME: Record<string, string[]> = { 'dark-1440x900': HOME_QUEUE, 'dark-1000x700': [], 'light-1440x900': HOME_QUEUE, 'light-1000x700': [] }
// look-home-ask: twenty asks, four shapes in front in turn (queue, long, step, task), an answer focused by Tab with the context editor in (answer), Details open by Space (details), Priority measured alone (priority, 1440x900 only), a footer line's ask in front (fold) and More open as a menu (more); at 1440x900 the three states measured over the queue (queue, fold, more) find the queue as designed (QUEUE_AS_DESIGNED), and nothing else is found
const HOME_ASK_QUEUE = inStates(['queue', 'fold', 'more'], ...QUEUE_AS_DESIGNED)
const HOME_ASK: Record<string, string[]> = { 'dark-1440x900': HOME_ASK_QUEUE, 'dark-1000x700': [], 'light-1440x900': HOME_ASK_QUEUE, 'light-1000x700': [] }
// look-home-timeline: the ask in front with its agents' last 30 minutes under it (home), and the answer held still (answered);
// at 1440x900 its one measure, over Home with an ask, finds the queue as designed (QUEUE_AS_DESIGNED), as home-today's does
const HOME_TIMELINE: Record<string, string[]> = { 'dark-1440x900': HOME_QUEUE, 'dark-1000x700': [], 'light-1440x900': HOME_QUEUE, 'light-1000x700': [] }
// look-undo: the only measure is of the Undo line inside its first hold, over the ask that came forward, and it finds nothing
const UNDO: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

/** One case's lists in every view it runs: `byLook` gives a view's lists by `<theme>-<size>`. */
const listsOf = (name: string, byLook: (view: View) => Record<string, string[]>): Record<string, string[]> => Object.fromEntries(
  (LOADED[name]!.views ?? VIEWS).flatMap((view) => Object.entries(byLook(view)).map(([look, list]) => [`${name}-${view}-${look}`, list])),
)

// look-plans: the plan full (plans), a step's detail open (step), a waiting step's answers open too (answers), the
// pointer on its plain answer (answer-hover, contrast only), then on its recommended answer (rec-hover) and keys shown
// with F (keys-shown), each measuring the open panel alone for contrast, the archived plans open (archived), and Plan
// flow (flow). Every state but rec-hover, keys-shown and flow is measured over the whole page, and a panel once open stays
// open, so most findings repeat from state to state; flow measures Plan flow alone (#missionbox), which covers the page
// with a scrim. Since step 13 a step's open button, the archived plan's summary and Plan flow's empty result are solid
// grey steps and pass, since step 15 a guest's step note, which names whose step it is, fits its 12em column at
// 1000x700, and since step 22 the open panel's reply field counts its border and is not clipped, so every view finds
// nothing
const PLANS: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

// look-find: the three searches (answer, plan, done) find the same, in every view: nothing, now that the quiet
// project's name in the rail passes
const FIND: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// look-agents: Home with seven sessions at work and Just landed (home), Agents with the lanes and Today (agents), and
// the first session's page (session). The two answered asks, in cellar and attic, are in the closed With the agent fold
// on Home, so no step measures them and no line of theirs is kept
const MSG_SEND = 'div.dash-focus-composer > div.msg-composer > div.msg-actions > button.msg-send'
// since step 14 the green of the outcomes (each outcome's arrow in Just landed, the ribbon's key and its outcome marks)
// is drawn ticks and dots, so a guest finds nothing; what the owner's views find is all kept dims (KEPT_DIMS), so no
// view leaves a line in TODAY
const AGENTS_TODAY: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// in the light theme, the owner's views also find the message box's send button on a session page, disabled while the
// box is empty, under a disabled button's kept dim; since step 20 it stands on the quiet fill (3.54 to 1, from 3.74).
// look-agents and look-strip both open a session's page in the state they name session
const SESSION_SEND: Record<string, string[]> = {
  'light-1440x900': inStates(['session'], `contrast 3.54 at ${MSG_SEND}`),
  'light-1000x700': inStates(['session'], `contrast 3.54 at ${MSG_SEND}`),
}

// Home with nothing open, measured over the whole page (home), finds nothing since step 14: the empty outcomes card
// fits its row and the ribbon's outcome key is a drawn dot. look-calm finds this in every view, and so does a guest's
// look-cards
const QUIET_HOME: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

// look-cards: in the owner's views, the Agent cards grid (cards) and one agent's page (agent), which find nothing now
// that the rail's quiet name passes; a guest has no cards tab and measures Home (QUIET_HOME)
const CARDS: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

// look-sheets: Settings (settings), measured over its own panel, the page heading and the gear, finds nothing; so do
// Settings at each group a press lands on and with Agents' fold open (fold), General's Guide link with the pointer on
// it (guide-hover), its guide sheet (guide), the keyboard sheet (keys), again with the pointer on its Show keys button
// (keys-hover), each measured alone. The same in every view
const SHEETS: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

// look-dialogs: in the owner's views, the archived projects (archived): the launcher the rail's Archived trigger opens on
// its archived group, measured alone at both sizes; a guest has no archived project and measures Home (home), then opens
// the launcher by its key and finds no Reopen. Each finds nothing since release 6 took the Review queue and Handoffs off
// Home, but the guest's home at 1440x900, Home with garden's asks waiting, finds the queue as designed (QUEUE_AS_DESIGNED)
const DIALOGS_TODAY: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
const DIALOGS_GUEST: Record<string, string[]> = { 'dark-1440x900': HOME_QUEUE, 'dark-1000x700': [], 'light-1440x900': HOME_QUEUE, 'light-1000x700': [] }

// look-strip: the strip with four at work, one asking, a long task cut at a word and a quiet one asking (strip), held
// still while a session starts and another ends, and the first item's page (session). The owner's views find the
// page's disabled send button in the light theme, under a disabled button's kept dim (KEPT_DIMS). In strip the
// owner has kitchen's and attic's asks waiting, so Home hides its lanes and draws no Quiet row. A guest is given
// garden's session alone, at work, so it has no ask and finds nothing
const QUIET_ROW = 'div.qt-rows > div.qt-row.tone-idle'
// Home's strip state, with kitchen's and attic's asks waiting, measures the queue's head at 1440x900 too, and finds its
// figure as designed (QUEUE_FIGURE)
const STRIP_QUEUE = inStates(['strip'], ...QUEUE_FIGURE)
const STRIP_TODAY: Record<string, string[]> = { 'dark-1440x900': STRIP_QUEUE, 'dark-1000x700': [], 'light-1440x900': STRIP_QUEUE, 'light-1000x700': [] }
const STRIP_GUEST: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

// look-calm: Home with two sessions at work and nothing that needs the reader (home), the same in every view
// (QUIET_HOME). look-empty: Home on an empty store (home), the same in every view, finds nothing since step 14, when
// the empty outcomes card came to fit its row
const EMPTY: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// look-offline: the offline page (offline) finds nothing
const OFFLINE: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// release 2's frame: look-rail-few (three marks: the tip, the chip, every project again), look-rail-many (fifteen marks,
// the rail scrolled, the last mark chosen and, since release 4, the archived projects in the launcher) and look-keys
// (each G key, F and ?) find nothing of the frame's. A finding the frame causes is fixed in the frame, never listed here.
// Since release 6 Home draws its queue beside the ask in front at 1440x900, so a state measured over the whole page
// while an ask waits there finds the queue's figure as designed (QUEUE_FIGURE): look-rail-few's filtered (garden, which
// holds the ask), every and, since release 7, names (the rail open beside it), in every view, and look-rail-many's rail
// and last (the last mark's project holds an ask too)
const RAIL_FEW_QUEUE = inStates(['filtered', 'every', 'names'], ...QUEUE_FIGURE)
const RAIL_FEW: Record<string, string[]> = { 'dark-1440x900': RAIL_FEW_QUEUE, 'dark-1000x700': [], 'light-1440x900': RAIL_FEW_QUEUE, 'light-1000x700': [] }
const RAIL_MANY_QUEUE = inStates(['rail', 'last'], ...QUEUE_FIGURE)
const RAIL_MANY: Record<string, string[]> = { 'dark-1440x900': RAIL_MANY_QUEUE, 'dark-1000x700': [], 'light-1440x900': RAIL_MANY_QUEUE, 'light-1000x700': [] }
const KEYS: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// release 7: look-rail-open (the rail open with fifteen names, a chosen mark's cross in its count's place, F, and at
// 1280x800 on this Mac Settings with General's guide sheet beside the open rail) finds nothing of the open rail's. At
// 1440x900 the page beside the open rail is 1284 px, so Home keeps its queue beside the ask in front, and the owner's
// open and chosen states, measured over the whole page while cellar's ask waits there, find the queue's figure as
// designed (QUEUE_FIGURE); at 1280x800 Home folds to one line, and a guest's garden holds no ask
const RAIL_OPEN_QUEUE = inStates(['open', 'chosen'], ...QUEUE_FIGURE)
const RAIL_OPEN: Record<string, string[]> = {
  'dark-1440x900': RAIL_OPEN_QUEUE, 'dark-1280x800': [], 'dark-1000x700': [], 'light-1440x900': RAIL_OPEN_QUEUE, 'light-1280x800': [], 'light-1000x700': [],
}
const RAIL_OPEN_GUEST: Record<string, string[]> = {
  'dark-1440x900': [], 'dark-1280x800': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1280x800': [], 'light-1000x700': [],
}
// release 7: look-rail-peek (the closed rail popped out by a resting pointer, measured alone over the page) finds nothing
const RAIL_PEEK: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// release 7: look-rail-icons (projects' pictures in the closed and the open rail and the bar's chip, and on this Mac
// Settings' Projects group) finds nothing: its projects hold notes, not asks, so Home shows no queue
const RAIL_ICONS: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1280x800': [], 'light-1440x900': [], 'light-1280x800': [] }
// release 4: look-launcher (the launcher empty, with the second tile chosen, with results, over the archived projects
// and asking before it leaves New session, each measured alone) finds nothing. A finding the launcher causes is fixed
// in the page, never listed here
const LAUNCHER: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
// release 5: look-timeline (the live picture on Agents (agents), a pill's hover card (hover) and the asking session's
// page (session), its lane measured alone) and look-agent-time (the tiles and the panel at seven days (seven-days) and
// at 24 hours (agents)) find nothing of the live picture's own. A finding the live picture causes is fixed in the page,
// never listed here (P5). The one exception (ruling C106, as C99 did for look-strip): look-timeline needs an ended
// session (cellar's), so the owner's Agents page shows a Quiet row, and finds in agents three texts cut in it: the
// last caption, the place beside it and the time since (issue 856, item 6). On another Mac at 1440x900 the place beside the caption fits, as both
// earlier runs of this case found, so that size lists two of the three. A guest is given garden alone and has no
// Quiet row. When the rows are fixed these lines go
const TIMELINE_QUIET_ROWS = inStates(['agents'],
  `clip ${QUIET_ROW} > span.qt-caption > span.sc-doing.was`,
  `clip ${QUIET_ROW} > span.qt-caption > span.sc-place`,
  `clip ${QUIET_ROW} > span.qt-since > span.sc-when`)
const TIMELINE_QUIET_ROWS_WIDE = TIMELINE_QUIET_ROWS.filter((line) => !line.endsWith('span.sc-place'))
const TIMELINE: Record<string, string[]> = {
  'dark-1440x900': TIMELINE_QUIET_ROWS,
  'dark-1000x700': TIMELINE_QUIET_ROWS,
  'light-1440x900': TIMELINE_QUIET_ROWS,
  'light-1000x700': TIMELINE_QUIET_ROWS,
}
const TIMELINE_OTHER_MAC: Record<string, string[]> = {
  'dark-1440x900': TIMELINE_QUIET_ROWS_WIDE,
  'dark-1000x700': TIMELINE_QUIET_ROWS,
  'light-1440x900': TIMELINE_QUIET_ROWS_WIDE,
  'light-1000x700': TIMELINE_QUIET_ROWS,
}
const TIMELINE_GUEST: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }
const AGENT_TIME: Record<string, string[]> = { 'dark-1440x900': [], 'dark-1000x700': [], 'light-1440x900': [], 'light-1000x700': [] }

const TODAY: Record<string, string[]> = {
  ...listsOf('home-today', () => HOME),
  ...listsOf('look-home-ask', () => HOME_ASK),
  ...listsOf('look-home-timeline', () => HOME_TIMELINE),
  ...listsOf('look-undo', () => UNDO),
  ...listsOf('look-plans', () => PLANS),
  ...listsOf('look-find', () => FIND),
  ...listsOf('look-agents', () => AGENTS_TODAY),
  ...listsOf('look-strip', (view) => (view === 'guest' ? STRIP_GUEST : STRIP_TODAY)),
  ...listsOf('look-cards', (view) => (view === 'guest' ? QUIET_HOME : CARDS)),
  ...listsOf('look-sheets', () => SHEETS),
  ...listsOf('look-dialogs', (view) => (view === 'guest' ? DIALOGS_GUEST : DIALOGS_TODAY)),
  ...listsOf('look-calm', () => QUIET_HOME),
  ...listsOf('look-empty', () => EMPTY),
  ...listsOf('look-offline', () => OFFLINE),
  ...listsOf('look-rail-few', () => RAIL_FEW),
  ...listsOf('look-rail-many', () => RAIL_MANY),
  ...listsOf('look-rail-open', (view) => (view === 'guest' ? RAIL_OPEN_GUEST : RAIL_OPEN)),
  ...listsOf('look-rail-peek', () => RAIL_PEEK),
  ...listsOf('look-rail-icons', () => RAIL_ICONS),
  ...listsOf('look-keys', () => KEYS),
  ...listsOf('look-launcher', () => LAUNCHER),
  ...listsOf('look-timeline', (view) => (view === 'guest' ? TIMELINE_GUEST : view === 'other-mac' ? TIMELINE_OTHER_MAC : TIMELINE)),
  ...listsOf('look-agent-time', () => AGENT_TIME),
}

/** Each combination's list in TODAY; a combination with none fails here, before its run starts. */
function todayOf(ids: string[]): Record<string, string[]> {
  const missing = ids.filter((id) => !Object.hasOwn(TODAY, id))
  if (missing.length > 0) {
    throw new Error(`TODAY has no list for ${missing.join(', ')}: add one (empty until a run finds something) before running its case`)
  }
  return Object.fromEntries(ids.map((id) => [id, TODAY[id]!]))
}

// what stays faint on purpose: each kind of dim the design keeps, with its reason, the element paths its lines may
// name (`at`) and its lines by combination id, in the forms TODAY takes. The text under each measures under 4.5 to 1,
// so the tool reports it and the live test expects it, as it expects TODAY's lines
type KeptDimKind = 'answered row' | 'disabled control' | 'folded section' | 'staged row' | 'stale plan group head' | 'stale source chip'
const KEPT_DIM_KINDS: readonly KeptDimKind[] = ['answered row', 'disabled control', 'folded section', 'staged row', 'stale plan group head', 'stale source chip']
type KeptDim = { reason: string; at: readonly string[]; lines: Record<string, string[]> }
const KEPT_DIMS: Record<KeptDimKind, KeptDim> = {
  'answered row': {
    reason: 'An answered ask stays in its list at .7 opacity, so what still waits on the reader stands out. Its dismiss button still works, so this is the design\'s choice, not an inactive control.',
    at: [],
    lines: {},
  },
  'disabled control': {
    reason: 'A control that cannot be used yet (Send with an empty box, Back on the first ask, Updates before a first visit) is drawn faint. WCAG 2.2 sets no contrast for text in an inactive control.',
    at: [MSG_SEND],
    lines: {
      ...listsOf('look-agents', (view) => (view === 'guest' ? {} : SESSION_SEND)),
      ...listsOf('look-strip', (view) => (view === 'guest' ? {} : SESSION_SEND)),
    },
  },
  'folded section': {
    reason: 'The Later, pinned and snoozed folds (.78) and the stale fold (.6) recede on purpose, so open work leads.',
    at: [],
    lines: {},
  },
  'staged row': {
    reason: 'An answer just sent with one tap is faded while its Undo stands, so it reads as not yet landed.',
    at: [],
    lines: {},
  },
  'stale plan group head': {
    reason: 'A plan group whose source is out of date is faded, so current plans lead.',
    at: [],
    lines: {},
  },
  'stale source chip': {
    reason: 'A link to a source that is out of date is faded, so current links lead.',
    at: [],
    lines: {},
  },
}

/** The id's kept dims, over every kind. */
const keptOf = (id: string): string[] => KEPT_DIM_KINDS.flatMap((kind) => KEPT_DIMS[kind].lines[id] ?? [])

/** What each combination must find: its list in TODAY and its kept dims; throws as todayOf does. */
function expectedOf(ids: string[]): Record<string, string[]> {
  const today = todayOf(ids)
  return Object.fromEntries(ids.map((id) => [id, [...today[id]!, ...keptOf(id)]]))
}

// home-today's own checks
// the Mac whose folder each view's combinations use
const MAC: Record<View, string> = { 'this-mac': 'laptop', 'other-mac': 'studio', guest: 'studio' }
// the fewest controls home-today's first measure step must find, so it never passes on an empty page: floors from
// when it measured main alone, where a guest's page at 1000x700 had four; release 6's Home has no Filter and hides the
// lanes while an ask waits, so the floors now hold on the ask in front's card alone (two answers, the reply field, Send
// and Details)
const MIN_CONTROLS: Record<View, number> = { 'this-mac': 5, 'other-mac': 5, guest: 4 }
// the board row's card, which home-today opens and measures
const HOME_CARD = '#needsYouList .nrow.nrow-row .nrow-card'
// the kitchen session's card, which look-calm sees for the owner on both Macs and counts 0 for a guest, given garden
// only; since release 6, Home hides the lanes while an ask waits (L16)
const KITCHEN = { selector: '#dashboard [data-session-card][aria-label*=" in kitchen"]' }
// what each view must see that the others do not (the see steps the case limits by view)
const OWN_SEES: Record<View, Array<{ selector: string; text?: string }>> = {
  'this-mac': [],
  'other-mac': [{ selector: '#hubBrand', text: 'studio\u2019s Inbox' }],
  guest: [{ selector: 'html[data-guest]' }],
}
type ComboReport = Report['combos'][number]
// look-sheets: every Settings press lands by real input; the count is per view and size, so a dropped views filter shows
const SHEETS_PRESSES: Record<View, number> = { 'this-mac': 16, 'other-mac': 7, guest: 6 }
// each case's own checks of a combination's results, beyond what proveCase checks for every case
const EXTRA: Partial<Record<string, (combo: ComboReport, view: View) => void>> = {
  'home-today': (combo, view) => {
    expect(typeof combo.gutter, combo.id).toBe('number')
    // the queue's list is drawn 0 high and hidden at 1000x700 (L12): there J three times brings soil forward, so only the
    // answer is a press; at 1440x900 the soil line is pressed too
    const big = combo.id.endsWith('1440x900')
    const still = combo.steps.find((s) => s.do === 'still')!
    const presses = (still.during ?? []).filter((s) => s.do === 'press')
    expect(presses.map((p) => p.landed), combo.id).toEqual(big ? [true, true] : [true])
    expect(presses.map((p) => p.trusted), combo.id).toEqual(big ? [true, true] : [true])
    expect((still.during ?? []).filter((s) => s.do === 'key').map((s) => s.ok), combo.id).toEqual(big ? [] : [true, true, true])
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
    // each disclosure of the board row's card opened, and closed again, with a real press, and was measured open; the board
    // row's own line is pressed at 1440x900 and brought forward by T at 1000x700, pressed with focus still in the answered ask's card
    expect(combo.steps.filter((s) => s.do === 'press').map((s) => [s.landed, s.trusted]), combo.id).toEqual(Array(big ? 5 : 4).fill([true, true]))
    // the keys of the case itself: Tab into More, F and Escape, and T at 1000x700 (a key's record names no key)
    expect(combo.steps.filter((s) => s.do === 'key').map((s) => s.ok), combo.id).toEqual(Array(big ? 3 : 4).fill(true))
    // the pointer stood on Decline in More, on a plain answer, on Send and on the recommended answer, each for its own
    // measure
    expect(combo.steps.filter((s) => s.do === 'hover').map((s) => s.ok), combo.id).toEqual([true, true, true, true])
    // each measure of the whole card found its text; More and the reply row, measured alone, hold fewer words, and the
    // tool fails a contrast check that found none
    for (const measure of combo.steps.filter((s) => s.do === 'measure' && s.scope === HOME_CARD)) expect(measure.texts, combo.id).toBeGreaterThanOrEqual(10)
    // the answer waited under the Undo line and was sent once, about 5 s after the press on it
    const [w] = (combo.steps.find((s) => s.do === 'writes') as unknown as { writes: Array<{ path: string; from: string | null; afterMs: number }> }).writes
    expect(w!.from, combo.id).toBe('option:Loam')
    expect(w!.path, combo.id).toMatch(/\/reply$/)
    expect(w!.afterMs, combo.id).toBeGreaterThanOrEqual(4_900)
    expect(w!.afterMs, combo.id).toBeLessThanOrEqual(6_500)
  },
  'look-calm': (combo, view) => {
    const sees = combo.steps.filter((s) => s.do === 'see' && s.selector === KITCHEN.selector)
    expect(sees.map((s) => s.ok), combo.id).toEqual(view === 'guest' ? [] : [true])
    const kitchen = combo.steps.filter((s) => s.do === 'count' && s.selector === KITCHEN.selector)
    expect(kitchen.map((s) => [s.ok, s.count]), combo.id).toEqual(view === 'guest' ? [[true, 0]] : [])
  },
  'look-home-ask': (combo) => {
    const big = combo.id.endsWith('1440x900')
    expect(combo.steps.filter((s) => s.do === 'fit').map((s) => s.ok), combo.id).toEqual(Array(big ? 6 : 5).fill(true))
    expect(combo.steps.filter((s) => s.do === 'writes').map((s) => [s.ok, s.count]), combo.id).toEqual(Array(4).fill([true, 0]))
    // Priority, a press on a choice's words, the fold and gate's line at 1440x900; the fold and gate's line at 1000x700
    expect(combo.steps.filter((s) => s.do === 'press').map((s) => [s.landed, s.trusted]), combo.id).toEqual(Array(big ? 4 : 2).fill([true, true]))
    const focus = combo.steps.filter((s) => s.do === 'see' && String(s.selector).endsWith(':focus'))
    expect(focus.map((s) => s.ok), combo.id).toEqual(Array(big ? 9 : 6).fill(true))
    const keys = combo.steps.filter((s) => s.do === 'key')
    expect(keys.every((s) => s.ok !== false), combo.id).toBe(true)
    // the queue's own scroll, held still through a poll with the pointer on the list, runs at 1440x900 only (at 1000x700 the
    // list is drawn 0 high and hidden, L12): a wheel, the pointer, then the boxes before, after the seed and after two polls
    const held = combo.steps.filter((s) => s.do === 'scroll' || s.do === 'hover' || s.do === 'still')
    expect(held.map((s) => [s.do, s.ok]), combo.id).toEqual(big ? [['scroll', true], ['hover', true], ['still', true]] : [])
    if (big) expect(combo.steps.find((s) => s.do === 'still')!.boxes, combo.id).toHaveLength(4)
  },
  'look-home-timeline': (combo) => {
    // Home never scrolls, before and after the answer, with the 36 px inset in remote views (the tool applies it)
    expect(combo.steps.filter((s) => s.do === 'fit').map((s) => s.ok), combo.id).toEqual([true, true])
    // the press on the soil ask's recommended answer, inside the still, landed by real input; the boxes before, right
    // after the press (inside the answer's 5 s hold), and after each of three polls, the second and third after the send
    const still = combo.steps.find((s) => s.do === 'still')!
    expect(still.ok, combo.id).toBe(true)
    expect((still.during ?? []).filter((s) => s.do === 'press').map((s) => [s.landed, s.trusted]), combo.id).toEqual([[true, true]])
    expect(still.boxes, combo.id).toHaveLength(5)
  },
  'look-undo': (combo, view) => {
    type Timed = { path: string; from: string | null; afterMs: number | null }
    const writes = combo.steps.filter((s) => s.do === 'writes') as unknown as Array<{ ok: boolean; count: number; writes: Timed[] }>
    expect(writes.map((s) => s.ok), combo.id).toEqual(Array(view === 'guest' ? 6 : 7).fill(true))
    // the let-throughs come in three spans; each write is timed from the press that started its hold, in order (the
    // k-th write of a span from its k-th press)
    const [cancels, still] = writes.slice(3)
    const launcher = view === 'guest' ? undefined : writes[5]
    // two polls after the case's last write, nothing more was sent
    expect(writes.at(-1)!.count, combo.id).toBe(0)
    const lets = writes.slice(0, 3).flatMap((s) => s.writes)
    // each press with the route its held write must take (public/app.js, src/viewer.ts): a question's answer, typed
    // answer, Needs clarification and Decline post its reply; a step's typed answer posts its note (annotate); a pin
    // posts Later; I've done my part posts the step's handled
    const ITEM = (route: string) => new RegExp(`/items/[^/]+/${route}$`)
    const ROW = (route: string) => new RegExp(`/rows/[^/]+/${route}$`)
    const OWNER: Array<[string, RegExp]> = [
      ['option:Loam', ITEM('reply')], ['resolve', ITEM('resolve')], ['dismiss', ITEM('dismiss')],
      ['snooze:Not now · 4h', ITEM('snooze')], ['pin', ITEM('later')], ['send', ROW('annotate')],
      ['handled', ROW('handled')], ['snooze:Not now · 4h', ROW('snooze')], ['pin', ROW('later')],
    ]
    const GUEST: Array<[string, RegExp]> = [
      ['option:Loam', ITEM('reply')], ['clarify', ITEM('reply')], ['decline', ITEM('reply')],
      ['send', ITEM('reply')], ['send', ITEM('reply')], ['send', ROW('annotate')], ['handled', ROW('handled')],
    ]
    const want = view === 'guest' ? GUEST : OWNER
    expect(lets.map((w) => w.from), combo.id).toEqual(want.map(([from]) => from))
    expect(lets.map((w, i) => [w.from, want[i]![1].test(w.path)]), combo.id).toEqual(want.map(([from]) => [from, true]))
    for (const w of [...lets, ...still!.writes]) {
      expect(w.afterMs, `${combo.id} ${w.path}`).toBeGreaterThanOrEqual(4_900)
      expect(w.afterMs, `${combo.id} ${w.path}`).toBeLessThanOrEqual(6_500)
    }
    expect(cancels!.count, combo.id).toBe(0)
    expect(still!.writes.map((w) => [w.from, /\/reply$/.test(w.path)]), combo.id).toEqual([['send', true]])
    // the launcher's Dismiss is no press on a control of the card, so its write has no press to be timed from
    if (view !== 'guest') expect(launcher!.writes.map((w) => [w.from, /\/dismiss$/.test(w.path)]), combo.id).toEqual([[null, true]])
    const presses = combo.steps.flatMap((s) => [s, ...(s.during ?? [])]).filter((s) => s.do === 'press')
    expect(presses.every((p) => p.landed && p.trusted), combo.id).toBe(true)
    const line = combo.steps.find((s) => s.do === 'measure' && s.scope === '#undoLine')!
    expect(line.ok, combo.id).toBe(true)
    // the words and the button's Undo, at least
    expect(line.texts, combo.id).toBeGreaterThanOrEqual(2)
    // More open on the short card: its list stays on the card, below the top bar (the measure crosses nothing), and
    // Tomorrow is pressed by the pointer (every press landed, above)
    const more = combo.steps.filter((s) => s.do === 'measure' && String(s.scope).startsWith('#topbar, '))
    expect(more.map((s) => s.ok), combo.id).toEqual(view === 'guest' ? [] : [true])
    // the top bar's field and at least More's first two items
    if (view !== 'guest') expect(more[0]!.controls, combo.id).toBeGreaterThanOrEqual(3)
  },
  'look-sheets': (combo, view) => {
    const steps = combo.steps.slice(0, combo.steps.findIndex((s) => s.do === 'press' && s.selector === '#keyboardHelp'))
    const presses = steps.filter((s) => s.do === 'press')
    expect(presses.length, combo.id).toBe(SHEETS_PRESSES[view] + (view === 'this-mac' && combo.id.includes('1440x900') ? 2 : 0))
    expect(presses.every((p) => p.landed && p.trusted), combo.id).toBe(true)
    const during = steps.filter((s) => s.do === 'still').flatMap((s) => (s.during ?? []).filter((d) => d.do === 'press'))
    expect(during.map((p) => [p.landed, p.trusted]), combo.id).toEqual(Array(view === 'this-mac' ? 2 : 1).fill([true, true]))
  },
}

/** The picture steps of a list, those inside a still step's `during` included. */
const picturesIn = (steps: Step[]): number => steps.reduce((n, s) => n + (s.do === 'picture' ? 1 : 0) + (s.do === 'still' ? picturesIn(s.during) : 0), 0)

const off = process.env.AGENT_INBOX_LOOK_PROOF !== '1' || !existsSync(CHROME)

const started: Started[] = []
const pages: Page[] = []
// the small pages' servers, closed after each test
const servers: Server[] = []
// the folders a failed test keeps: each may hold a pids.json, or a look-proof-* run folder that does
const evidence: string[] = []
const STOP_AND_KEEP_MS = 120_000
// the cores' times when the test began, for the idle share it reports at its end
let cpusAtStart = cpus()
beforeEach(() => {
  cpusAtStart = cpus()
})
afterEach(async (context) => {
  const folders = evidence.splice(0)
  const idle = Math.round(idleShare(cpusAtStart, cpus()) * 100)
  // the live tests only: a fast test is over in milliseconds
  if (!off) console.info(`${context.task.name}: the machine was ${idle}% idle over the test`)
  // each stage in its own try: one that throws never skips the rest, and the error that lists what failed comes last.
  // A failed test's recorded processes are stopped before any other clean-up, so nothing is stopped or removed that
  // the record should still name.
  await runEveryStage([
    ['stopping the failed test\'s recorded processes', async () => {
      if (context.task.result?.state !== 'fail') return
      const { stopped, kept } = await stopAndKeep(folders)
      console.warn(`look-proof: the test failed; stopped ${stopped.length} recorded process(es), kept ${kept.join(', ')}; the machine was ${idle}% idle over the test`)
    }],
    ['closing the pages', async () => {
      // a page of a Chrome that has already gone cannot close, and that is not a failure
      for (const page of pages.splice(0)) await page.close().catch(() => {})
    }],
    ['closing the small-page servers', async () => {
      await Promise.all(servers.splice(0).map((s) => new Promise<void>((done) => { s.closeAllConnections(); s.close(() => done()) })))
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

/** Chrome on a free port with its profile in a scratch folder, and one tab on `url`, loaded once `ready` matches. */
async function chromeAt(url: string, ready = 'button'): Promise<Page> {
  const runRoot = scratchDir('look-proof-live-chrome-')
  evidence.push(runRoot)
  mkdirSync(join(runRoot, 'chrome-home'))
  mkdirSync(join(runRoot, 'tmp'))
  const port = await pickPort(portIsFree, new Set())
  started.push(await startChrome({ chrome: CHROME, port, runRoot }))
  const page = await openPage(port, url)
  pages.push(page)
  const deadline = Date.now() + 10_000
  for (;;) {
    // the tab can still be on its first empty document, or swapping it, as the page loads
    const loaded = await page.evaluate((win, selector) => win.document.readyState === 'complete' && win.document.querySelector(selector) !== null, ready)
      .catch(() => false)
    if (loaded) return page
    if (Date.now() > deadline) throw new Error('the page did not load within 10 s')
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** Chrome as `chromeAt`, on a data: page of `html`. */
const chromeWith = (html: string, ready = 'button'): Promise<Page> => chromeAt(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, ready)

type Hit = { method: string; path: string; body: string }

/** A server on a free port of 127.0.0.1: `html` at /, 204 for anything else, and each request that is not a GET in `hits`. */
async function servePage(html: string): Promise<{ url: string; hits: Hit[] }> {
  const hits: Hit[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) })
    req.on('end', () => {
      const path = (req.url ?? '/').split('?')[0]!
      if (req.method === 'GET' && path === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(html)
        return
      }
      if (req.method !== 'GET') hits.push({ method: req.method ?? '', path, body })
      res.writeHead(204)
      res.end()
    })
  })
  servers.push(server)
  const port = await pickPort(portIsFree, new Set())
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${port}/`, hits }
}

/** Runs the command on one case in one view, in both themes and both sizes, and checks what it reports. */
async function proveCase(name: string, view: View): Promise<void> {
  const file = caseFile(name)
  const c = LOADED[name]!
  const isPage = c.page !== undefined
  const combos = expandCase(c, { views: [view] })
  const expected = expectedOf(combos.map((x) => x.id))
  // each combination's steps, as the tool runs them at its size
  const stepsOf = Object.fromEntries(combos.map((x) => [x.id, stepsFor(c, view, `${x.width}x${x.height}` as SizeName)]))
  const tmp = scratchDir('look-proof-live-')
  const out = scratchDir('look-proof-live-out-')
  evidence.push(tmp, out)
  const result = await runProof(['run', '--out', out, '--case', file, '--view', view], tmp, viewMs(name, view) - 10_000)
  const reportFile = join(out, 'report.json')
  expect(existsSync(reportFile), `${result.stdout}\n${result.stderr}`).toBe(true)
  const report = JSON.parse(readFileSync(reportFile, 'utf8')) as Report
  // how many presses each combination made, and how many landed on a control the page built again (said, not judged)
  for (const combo of combos) {
    const ran = report.combos.find((x) => x.id === combo.id)
    if (!ran) continue
    const { presses, rebuilt } = pressesOf(ran.steps)
    console.info(`${name} ${view} ${combo.theme} ${combo.width}x${combo.height}: ${presses} presses, ${rebuilt} rebuilt`)
    // what the readbacks read, rails' lengths included: a passing run keeps no report, so this line is the record
    const read = readbacksOf(ran.steps)
    if (read) console.info(`${name} ${view} ${combo.theme} ${combo.width}x${combo.height} readbacks: ${read}`)
  }

  // everything the tool started is stopped, whether or not the page passed (a page case starts Chrome alone)
  expect(report.pids.length).toBeGreaterThanOrEqual(isPage ? 1 : 4)
  await waitUntil(() => report.pids.every(gone), `the pids ${report.pids.join(', ')} to be gone`)

  expect.soft(report.combos.map((x) => x.id).sort()).toEqual(Object.keys(expected).sort())
  expect.soft(report.combos.flatMap((x) => [...(x.error ? [`${x.id}: ${x.error}`] : []), ...otherProblems(x.steps, `${x.id}: `)])).toEqual([])
  expect.soft(Object.fromEntries(report.combos.map((x) => [x.id, findingsOf(x.steps, statesOf(stepsOf[x.id]!), heldOf(stepsOf[x.id]!))])))
    .toEqual(Object.fromEntries(Object.entries(expected).map(([id, list]) => [id, [...new Set(list)].sort()])))
  // the tool fails the run while any finding stands, a kept dim's included
  const failing = Object.values(expected).some((list) => list.length > 0)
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
    expect(readdirSync(run).sort()).toEqual([...Object.keys(expected), 'chrome', 'chrome-home', 'pids.json', 'tmp'].sort())
    for (const id of Object.keys(expected)) {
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
  // a busy machine fails a run for the machine, not the page, and the run takes an hour: refuse it before it starts
  beforeAll(async () => {
    const { stop, warn } = busyStart(busyRefusal(await sampleIdle(MIN_IDLE_MS), MIN_IDLE, MIN_IDLE_MS), process.env)
    if (stop !== null) throw new Error(stop)
    if (warn !== null) console.warn(warn)
  }, 30_000)

  it.each(['throw', 'stdout'] as const)('stops Chrome and the viewer when the command dies from an injected %s', async (kind) => {
    const { code, stderr, recorded } = await dieMidRun(kind)
    expect(code, stderr).toBe(1)
    expect(stderr).toMatch(kind === 'throw' ? /look-proof: stopped by an uncaught error: Error: injected crash/ : /look-proof: stopped by an error on stdout/)
    expect(recorded.map((r) => r.what.split(' ')[0])).toEqual(expect.arrayContaining(['Chrome', 'viewer']))
    // every recorded child is gone, by the recorded pid, as ps shows
    await waitUntil(() => recorded.every((r) => gone(r.pid)), `the pids ${recorded.map((r) => r.pid).join(', ')} to be gone`, 30_000)
  }, 150_000)

  // every case in every view its file runs; studio's remote entry serves the other-mac and guest views
  const PROVED = CASES.flatMap((name) => (LOADED[name]!.views ?? VIEWS).map((view) => [name, view] as const))
  // the tool stops a view at its own limit (viewMs); the test's limit is the longest of them
  it.each(PROVED)(
    'proves %s in %s', (name, view) => proveCase(name, view), Math.max(...PROVED.map(([name, view]) => viewMs(name, view))),
  )

  it('emulates prefers-color-scheme', async () => {
    const page = await chromeWith(`<!doctype html><style>body{background:#fff}@media (prefers-color-scheme: dark){body{background:#000}}</style><body></body>`, 'body')
    await page.scheme('dark')
    expect(await page.evaluate('getComputedStyle(document.body).backgroundColor')).toBe('rgb(0, 0, 0)')
    await page.scheme('light')
    expect(await page.evaluate('getComputedStyle(document.body).backgroundColor')).toBe('rgb(255, 255, 255)')
  }, 60_000)

  it('emulates forced colours as a real theme does', async () => {
    const box = (id: string, left: number, css: string) => `<div id="${id}" style="position:absolute;top:20px;left:${left}px;width:40px;height:40px;${css}"></div>`
    const page = await chromeWith(`<!doctype html><body style="margin:0;background:#fafafa">
      ${box('shadow', 20, 'box-shadow:0 0 0 8px #f00')}
      ${box('fill', 100, 'background:#f00')}
      ${box('clear', 180, 'border:4px solid transparent;box-sizing:border-box')}
      ${box('ring', 260, 'outline:4px solid #f00')}
      ${box('canvas', 340, 'forced-color-adjust:none;background:Canvas')}
      ${box('canvastext', 420, 'forced-color-adjust:none;background:CanvasText')}
      <div id="done"></div></body>`, '#done')
    // the colour of the one pixel at (x, y), as painted
    const paintedAt = async (x: number, y: number): Promise<number[]> => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x, y, width: 1, height: 1, scale: 1 } })
      return page.evaluate(async (_win, b64: string) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const canvas = new OffscreenCanvas(1, 1)
        const context = canvas.getContext('2d')!
        context.drawImage(bitmap, 0, 0)
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data
        return [r!, g!, b!]
      }, data)
    }
    const style = (selector: string, property: string): Promise<string> =>
      page.evaluate((win, s: string, p: string) => (win.getComputedStyle(win.document.querySelector(s)!) as any)[p] as string, selector, property)
    for (const theme of ['dark', 'light'] as const) {
      await page.scheme(theme, { forced: true })
      expect(await page.evaluate("matchMedia('(forced-colors: active)').matches")).toBe(true)
      const ground = await paintedAt(10, 100)
      expect(await style('#shadow', 'boxShadow')).toBe('none')
      expect(await style('#fill', 'backgroundColor')).toBe(await style('#canvas', 'backgroundColor'))
      expect(await style('#clear', 'borderTopColor')).toBe(await style('#canvastext', 'backgroundColor'))
      expect(await paintedAt(181, 40)).not.toEqual(ground) // the transparent border
      expect(await paintedAt(257, 40)).not.toEqual(ground) // the outline
      await page.scheme(theme)
      expect(await page.evaluate("matchMedia('(forced-colors: active)').matches")).toBe(false)
    }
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

  it('scrolls a scroll box by a real wheel, and fails when the wheel cannot move it', async () => {
    const marks = Array.from({ length: 15 }, (_, i) => `<button id="m${i + 1}" style="display:block;width:160px;height:40px">Mark ${i + 1}</button>`).join('')
    const page = await chromeWith(`<!doctype html><body style="margin:0;height:2000px">
<div id="list" style="position:absolute;left:0;top:0;width:200px;height:120px;overflow-y:auto">${marks}</div>
<script>window.wheels = []; addEventListener('wheel', (e) => window.wheels.push(e.isTrusted), { capture: true, passive: true })</script></body>`)
    const down = await scrollStep(page, '#list', 480)
    expect(down).toMatchObject({ ok: true, problems: [], hit: true, scroller: 'div#list', before: 0 })
    expect(down.after).toBeGreaterThan(0)
    expect(await page.evaluate('window.wheels')).toEqual([true])
    expect(await page.evaluate('window.scrollY')).toBe(0)
    let last = down
    for (let i = 0; i < 4 && last.ok; i++) last = await scrollStep(page, '#list', 480)
    expect(last.problems).toEqual(['the wheel did not scroll div#list: scrollTop stayed 480'])
  }, 60_000)

  // a list the page builds again (a fresh box in its place, which carries no mark of the scroll step) in the frame after a
  // wheel: 'hovered' builds it while the pointer is on it; 'away' builds it only while the pointer is not on it, and again
  // when the pointer leaves it, as Home's queue keeps its lines while the pointer is over them and draws them on leave. The
  // list stands clear of the pointer's rest point (2, 2)
  const rebuildingList = (when: 'hovered' | 'away') => {
    const marks = Array.from({ length: 15 }, (_, i) => `<button style="display:block;width:160px;height:40px">Line ${i + 1}</button>`).join('')
    return `<!doctype html><body style="margin:0;height:2000px">
<div id="list" style="position:absolute;left:40px;top:40px;width:200px;height:120px;overflow-y:auto">${marks}</div>
<script>
  const when = ${JSON.stringify(when)}
  window.hoveredAtWheel = null
  window.rebuilt = 0
  const rebuild = () => {
    const now = document.getElementById('list')
    const fresh = document.createElement('div')
    fresh.id = 'list'
    fresh.setAttribute('style', now.getAttribute('style'))
    fresh.innerHTML = now.innerHTML
    fresh.scrollTop = now.scrollTop
    fresh.addEventListener('pointerleave', leave)
    now.replaceWith(fresh)
    window.rebuilt += 1
  }
  const leave = () => { if (when === 'away' && window.hoveredAtWheel !== null) rebuild() }
  document.getElementById('list').addEventListener('pointerleave', leave)
  addEventListener('wheel', () => {
    window.hoveredAtWheel = document.getElementById('list').matches(':hover')
    requestAnimationFrame(() => {
      if (document.getElementById('list').matches(':hover') === (when === 'hovered')) rebuild()
    })
  }, { capture: true, passive: true })
</script></body>`
  }

  it('keeps the pointer on a scroll box through its wheel and reads, and still reports a box built again while hovered', async () => {
    const page = await chromeWith(rebuildingList('hovered'))
    const r = await scrollStep(page, '#list', 200)
    expect(r.problems).toEqual(['div#list left the page during the wheel'])
    expect(await page.evaluate('window.hoveredAtWheel')).toBe(true)
    // the reads are done: the pointer is back at rest
    expect(await page.evaluate('document.getElementById("list").matches(":hover")')).toBe(false)
  }, 60_000)

  it('passes a scroll box that a page builds again only once the pointer is away from it', async () => {
    const page = await chromeWith(rebuildingList('away'))
    const r = await scrollStep(page, '#list', 200)
    expect(r).toMatchObject({ ok: true, problems: [], hit: true, scroller: 'div#list', before: 0 })
    expect(await page.evaluate('window.hoveredAtWheel')).toBe(true)
    // built again once, when the pointer left it, after the reads
    expect(await page.evaluate('window.rebuilt')).toBe(1)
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

  it('reports a control scrolled under a floating button whose wrapper paints nothing, and not one under a bar that paints itself', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;height:3000px">
<div style="height:400px"></div>
<div style="position:relative;height:60px"><button id="under" style="position:absolute;left:100px;top:0;width:80px;height:30px">Beds</button>
<button id="beneath" style="position:absolute;left:300px;top:0;width:80px;height:30px">Rows</button></div>
<div id="dock" style="position:fixed;left:100px;top:40px;width:80px;height:30px;z-index:10"><button id="add" style="width:80px;height:30px;border:0;background:#000;color:#fff">+</button></div>
<header id="tray" style="position:fixed;left:300px;top:40px;width:80px;height:30px;z-index:10;background:#fff"><button id="tool" style="width:80px;height:30px">Tool</button></header></body>`)
    const named = (pairs: Array<{ a: string; b: string }>) => pairs.map((p) => [p.a, p.b].map((s) => s.split(' > ').pop()).join(' and ')).sort()
    // scrolled so Beds lies under the + button and Rows under Tool
    await page.evaluate((win) => win.scrollTo(0, 360))
    const controls = await page.evaluate(collectControls, 'body', [])
    expect(named(overlappingPairs(controls.map((c) => ({ ...c, covered: [] }))))).toEqual(['button#beneath and button#tool', 'button#under and button#add'])
    expect(named(overlappingPairs(controls))).toEqual(['button#under and button#add'])
  }, 60_000)

  it('skips a control its scroll box clips out, and still reports two controls drawn over each other inside it', async () => {
    const marks = Array.from({ length: 15 }, (_, i) => `<button id="m${i + 1}" style="display:block;width:160px;height:40px">Mark ${i + 1}</button>`).join('')
    const page = await chromeWith(`<!doctype html><body style="margin:0">
<div id="box" style="position:absolute;left:0;top:0;width:200px;height:120px;overflow-y:auto">${marks}</div>
<button id="foot" style="position:absolute;left:0;top:120px;width:200px;height:40px">Foot</button>
<div id="pair" style="position:absolute;left:300px;top:0;width:200px;height:120px;overflow:hidden">
<button id="p1" style="position:absolute;left:10px;top:10px;width:80px;height:30px">Beds</button>
<button id="p2" style="position:absolute;left:40px;top:10px;width:80px;height:30px">Rows</button></div>
<div id="wrap" style="position:absolute;left:600px;top:0"><div id="cut" style="width:100px;height:50px;overflow:hidden">
<button id="esc" style="position:absolute;left:0;top:60px">Escape</button></div></div>
<div style="position:absolute;left:900px;top:0;width:20px;height:20px;overflow:hidden">
<button id="float" style="position:fixed;left:800px;top:300px">Float</button></div></body>`)
    // headless Chrome's own window is 800 px wide, which would put #float at its edge, outside
    await page.size(1000, 700)
    const named = (pairs: Array<{ a: string; b: string }>) => pairs.map((p) => [p.a, p.b].map((s) => s.split(' > ').pop()).join(' and ')).sort()
    const at = await page.evaluate(collectControls, 'body', [])
    expect(at.map((c) => c.path.split(' > ').pop())).toEqual(expect.arrayContaining(['button#m1', 'button#m3', 'button#foot', 'button#esc', 'button#float']))
    expect(at.map((c) => c.path)).not.toContainEqual(expect.stringContaining('button#m4'))
    expect(named(overlappingPairs(at))).toEqual(['button#p1 and button#p2'])
    await page.evaluate('document.getElementById("box").scrollTop = 20')
    const again = await page.evaluate(collectControls, 'body', [])
    expect(again.find((c) => c.path.endsWith('button#m4'))?.box).toEqual({ x: 0, y: 100, width: 160, height: 20 })
    expect(named(overlappingPairs(again))).toEqual(['button#p1 and button#p2'])
  }, 60_000)

  it('skips a control under a fixed foot while the page can still scroll it clear, and still reports one stuck under it or inside a fixed panel', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0;height:2000px">
<button id="late" style="position:absolute;left:10px;top:660px;width:100px;height:30px">Late</button>
<button id="end" style="position:absolute;left:10px;top:1960px;width:100px;height:30px">End</button>
<aside id="card" style="position:fixed;right:0;top:100px;width:300px;height:600px">
<button id="send" style="position:absolute;left:0;top:560px;width:120px;height:30px">Send</button></aside>
<footer id="slot" style="position:fixed;left:0;right:0;bottom:0;height:48px;background:#fff;z-index:30">
<button id="sessions" style="display:block;width:100%;height:40px">Sessions</button></footer></body>`)
    await page.size(1000, 700)
    const named = (pairs: Array<{ a: string; b: string }>) => pairs.map((p) => [p.a, p.b].map((s) => s.split(' > ').pop()).join(' and ')).sort()
    expect(named(overlappingPairs(await page.evaluate(collectControls, 'body', [])))).toEqual(['button#send and button#sessions'])
    await page.evaluate((win) => win.scrollTo(0, 2000))
    expect(named(overlappingPairs(await page.evaluate(collectControls, 'body', []))))
      .toEqual(['button#end and button#sessions', 'button#send and button#sessions'])
  }, 60_000)

  it('sees a field a key focused as :focus', async () => {
    const page = await chromeWith(`<!doctype html><body><input id="field" aria-label="Find">
<script>addEventListener('keydown', (e) => { if (e.key === '/') { e.preventDefault(); document.getElementById('field').focus() } })</script></body>`, '#field')
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const see = async () => (await STEPS.see!({ do: 'see', selector: '#field:focus' }, { page, refs: {}, hovering: null } as never)).problems
    expect(await see()).toEqual(['nothing matches #field:focus'])
    await page.key('/')
    expect(await see()).toEqual([])
  }, 60_000)

  // the label is a span that fills the button, as the app's icon controls hold an svg and a span: the real click's
  // target is the span, and the recorder must still find the control around it
  const held = (id: string, control: string, left: number, path: string) =>
    `<button id="${id}" data-press-control="${control}" style="position:absolute;left:${left}px;top:40px;width:120px;height:40px;padding:0"><span style="display:block;width:100%;height:100%;line-height:40px">${control}</span></button>
<script>document.getElementById('${id}').addEventListener('click', () => setTimeout(() =>
  fetch('${path}', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{"by":"owner@example.com"}' }), 5000))</script>`
  const later = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const atRest = (page: Page) => ({ page, refs: {}, hovering: null }) as never

  it('passes a keepalive write through to the network, and records it', async () => {
    const { url, hits } = await servePage(`<!doctype html><body style="margin:0">
<button id="send" data-press-control="send" style="position:absolute;left:40px;top:40px;width:120px;height:40px">Send</button>
<script>document.getElementById('send').addEventListener('click', () => {
  fetch('/api/items/garden/reply', { method: 'POST', keepalive: true, body: 'Water at dawn' })
  fetch('/api/boards/rows', { method: 'PATCH', body: 'kitchen' })
})</script></body>`)
    const page = await chromeAt(url)
    await page.evaluate(installRecorder)
    expect((await pressStep(page, '#send')).ok).toBe(true)
    await waitUntil(() => hits.length === 2, 'both writes to reach the server', 8_000)
    expect([...hits].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { method: 'PATCH', path: '/api/boards/rows', body: 'kitchen' },
      { method: 'POST', path: '/api/items/garden/reply', body: 'Water at dawn' },
    ])
    const r = await STEPS.writes!({ do: 'writes', equals: 2 }, atRest(page))
    expect(r).toMatchObject({ problems: [], count: 2, inputs: 1 })
    const [reply, rows] = r.writes as Array<{ afterMs: number | null }>
    expect(reply).toMatchObject({ method: 'POST', path: '/api/items/garden/reply', keepalive: true, from: 'send' })
    expect(reply!.afterMs).toBeLessThan(1_000)
    expect(rows).toEqual({ method: 'PATCH', path: '/api/boards/rows', keepalive: false, from: null, afterMs: null })
  }, 60_000)

  it('times a write from the press that started its hold, and counts only writes', async () => {
    const { url, hits } = await servePage(`<!doctype html><body style="margin:0">${held('hold', 'resolve', 40, '/api/items/garden/resolve')}
<script>document.getElementById('hold').addEventListener('click', () => fetch('/api/items/garden'))</script></body>`)
    const page = await chromeAt(url)
    await page.evaluate(installRecorder)
    // the real click lands on the span inside the control, and still counts as the press that started the hold
    expect(await pressStep(page, '#hold')).toMatchObject({ ok: true, target: 'span' })
    await waitUntil(() => hits.length === 1, 'the held write to reach the server', 8_000)
    expect(hits).toEqual([{ method: 'POST', path: '/api/items/garden/resolve', body: '{"by":"owner@example.com"}' }])
    const r = await STEPS.writes!({ do: 'writes', equals: 1 }, atRest(page))
    expect(r).toMatchObject({ problems: [], count: 1, inputs: 1 })
    const [w] = r.writes as Array<{ afterMs: number }>
    expect(w).toMatchObject({ method: 'POST', path: '/api/items/garden/resolve', keepalive: true, from: 'resolve' })
    expect(w!.afterMs).toBeGreaterThanOrEqual(4_900)
    expect(w!.afterMs).toBeLessThanOrEqual(6_500)
    // the step emptied the record: the next one counts its own span
    expect(await STEPS.writes!({ do: 'writes', equals: 0 }, atRest(page))).toEqual({ problems: [], count: 0, inputs: 0, writes: [] })
  }, 60_000)

  it('counts no write from a page that never posts', async () => {
    const { url, hits } = await servePage(`<!doctype html><body style="margin:0">
<button id="hold" data-press-control="dismiss" style="position:absolute;left:40px;top:40px;width:120px;height:40px">Dismiss</button>
<script>document.getElementById('hold').addEventListener('click', () => setTimeout(() => fetch('/api/items/kitchen'), 5000))</script></body>`)
    const page = await chromeAt(url)
    await page.evaluate(installRecorder)
    expect((await pressStep(page, '#hold')).ok).toBe(true)
    await later(6_000)
    expect(await STEPS.writes!({ do: 'writes', equals: 1 }, atRest(page)))
      .toEqual({ problems: ['the page sent 0 writes, not 1'], count: 0, inputs: 1, writes: [] })
    expect(hits).toEqual([])
  }, 60_000)

  it('times two holds each from its own press', async () => {
    const { url, hits } = await servePage(`<!doctype html><body style="margin:0">${held('pin', 'pin', 40, '/api/items/garden/pin')}
${held('dismiss', 'dismiss', 200, '/api/items/kitchen/dismiss')}</body>`)
    const page = await chromeAt(url)
    await page.evaluate(installRecorder)
    expect((await pressStep(page, '#pin')).ok).toBe(true)
    await later(2_000)
    expect((await pressStep(page, '#dismiss')).ok).toBe(true)
    await waitUntil(() => hits.length === 2, 'both held writes to reach the server', 10_000)
    const r = await STEPS.writes!({ do: 'writes', equals: 2 }, atRest(page))
    expect(r).toMatchObject({ problems: [], count: 2, inputs: 2 })
    const writes = r.writes as Array<{ path: string; from: string; afterMs: number }>
    expect(writes.map((w) => [w.path, w.from])).toEqual([['/api/items/garden/pin', 'pin'], ['/api/items/kitchen/dismiss', 'dismiss']])
    // timed from the first press, the second would be about 7,000 ms
    for (const w of writes) {
      expect(w.afterMs, w.path).toBeGreaterThanOrEqual(4_900)
      expect(w.afterMs, w.path).toBeLessThanOrEqual(6_500)
    }
  }, 60_000)

  const settled = (page: Page) => page.evaluate((win) => new Promise((done) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => done(true)))))
  const fitAt = (page: Page, view: View) => ({ page, combo: { view, width: 1000, height: 700 }, refs: {}, hovering: null }) as never

  it('fails a page 1 px too tall, and passes one that fits', async () => {
    const page = await chromeWith('<!doctype html><body style="margin:0"><div id="box" style="height:calc(100vh + 1px)"></div></body>', '#box')
    await page.size(1000, 700)
    await settled(page)
    expect(await STEPS.fit!({ do: 'fit' }, fitAt(page, 'this-mac')))
      .toEqual({ problems: ['the page scrolls by 1 px: 701 px of content in 700 px'], scrollHeight: 701, clientHeight: 700, inset: 0 })
    await page.evaluate((win) => { win.document.getElementById('box')!.style.height = '100vh' })
    expect((await STEPS.fit!({ do: 'fit' }, fitAt(page, 'this-mac'))).problems).toEqual([])
  }, 60_000)

  it('narrows the window by the hub strip in a remote view, and gives the size back', async () => {
    const page = await chromeWith('<!doctype html><body style="margin:0"><div id="box" style="height:680px"></div></body>', '#box')
    await page.size(1000, 700)
    await settled(page)
    expect((await STEPS.fit!({ do: 'fit' }, fitAt(page, 'this-mac'))).problems).toEqual([])
    for (const view of ['other-mac', 'guest'] as const) {
      expect(await STEPS.fit!({ do: 'fit' }, fitAt(page, view))).toEqual({
        problems: ['the page scrolls by 16 px: 680 px of content in 664 px, the window less the 36 px hub strip'],
        scrollHeight: 680, clientHeight: 664, inset: 36,
      })
      expect(await page.evaluate('window.innerHeight'), view).toBe(700)
    }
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
<div id="top" style="position:relative;height:30px;width:60px"><div style="position:relative;top:-4px;height:20px;line-height:20px">Rows</div><div style="position:absolute;left:0;top:0;width:1px;height:40px"></div></div>
<div id="left" style="position:relative;width:100px;white-space:nowrap"><span style="position:relative;left:-6px">Rows</span><div style="position:absolute;left:0;top:0;width:150px;height:1px"></div></div>
<div id="dot" style="width:100px"><span style="display:inline-block;margin-left:96px;width:8px;height:8px;border-radius:50%;background:#888"></span></div>
<div id="ghost" style="width:100px"><div style="width:150px;height:1px"></div></div></body>`)
    expect(await page.evaluate('document.characterSet')).toBe('UTF-8')
    const all = await page.evaluate(collectClips, 'body', [])
    // the two that cut nothing are still collected (their content is wider than they are), with nothing past the edge
    expect(all.filter((c) => /^div#(handle|line)/.test(c.path)).map((c) => [c.path, c.spillX])).toEqual([['div#handle', 0], ['div#line.line', 0]])
    const found = clippedText(all)
    expect(found.map((c) => c.path).sort()).toEqual(['button#badge', 'button#spill', 'div#contents', 'div#cut', 'div#dot', 'div#ghost', 'div#left', 'div#tall',
      'div#top', 'div#wide'])
    const at = (path: string) => found.find((c) => c.path === path)!
    // an in-flow child 10 px past the bottom
    expect([at('div#tall').axes, at('div#tall').spillY]).toEqual([['y'], 10])
    // a 32 px line in 30 px whose text is inside: collected, nothing past the edge, not found
    expect(all.find((c) => c.path === 'div#slack')?.spillY).toBe(0)
    // content 4 px past the top, while an absolute empty block makes the scroll size
    expect([at('div#top').axes, at('div#top').spillY]).toEqual([['y'], 4])
    // text 6 px past the left edge
    expect([at('div#left').axes, at('div#left').spillX]).toEqual([['x'], 6])
    // an empty dot 4 px past the right edge, and an empty block 50 px past it: each counts by its box
    expect([at('div#dot').axes, at('div#dot').spillX]).toEqual([['x'], 4])
    expect([at('div#ghost').axes, at('div#ghost').spillX]).toEqual([['x'], 50])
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

  // A tab strip whose Find tab moves 36 px to the right on the pointer's first move onto it, as a count shown on the
  // Plans tab does when the page's first data is painted: the press is aimed at the centre Find had (x 198), and by
  // the mousedown that point lies in the gap after Plans, on the strip itself. Every size is fixed, so the move is exact.
  it('reports a press as not landed when a count shown on the move moves the tab', async () => {
    const page = await chromeWith(`<!doctype html><body style="margin:0">
<style>
  .tabstrip{position:absolute;left:40px;top:40px;display:flex;gap:4px}
  .tab{box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 8px;margin:0;border:0;height:28px}
  .tab span{flex:none;height:20px}
  .tab-count{width:20px;margin-left:8px}
  .tab-count[hidden]{display:none}
</style>
<div id="tabs" class="tabstrip">
  <button class="tab" data-tab="dashboard"><span style="width:42px">Home</span></button>
  <button class="tab" data-tab="boards"><span style="width:42px">Plans</span><span class="tab-count" hidden>1</span></button>
  <button class="tab" data-tab="find"><span style="width:52px">Find</span></button>
</div>
<script>
  window.log = []
  const count = document.querySelector('.tab-count')
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'pointermove']) {
    addEventListener(type, (e) => {
      if (type === 'pointermove' && !count.hidden) return
      const el = e.target.closest ? e.target.closest('[data-tab], #tabs') : null
      if (el === null) return
      const entry = type + ' ' + (el.dataset.tab || el.id)
      if (window.log.at(-1) !== entry) window.log.push(entry)
    }, true)
  }
  document.querySelector('[data-tab="find"]').addEventListener('pointermove', () => { count.hidden = false })
</script></body>`)
    await page.evaluate(installRecorder)
    const r = await pressStep(page, '.tab[data-tab="find"]')
    expect(await page.evaluate('window.log')).toEqual(['pointermove find', 'pointerdown tabs', 'mousedown tabs', 'pointerup tabs', 'mouseup tabs', 'click tabs'])
    expect(r).toEqual({
      ok: false, problems: ['the press on .tab[data-tab="find"] did not land: 1 click, the first on div#tabs.tabstrip'],
      landed: false, trusted: false, hit: true, target: 'div#tabs.tabstrip',
    })
    expect(await page.evaluate('document.querySelector(\'.tab[data-tab="find"]\').isConnected')).toBe(true)
  }, 60_000)
})

describe('TODAY', () => {
  it('proveCase checks combinations, problems and findings softly, so one run shows them all', () => {
    const src = readFileSync(join(REPO, 'test', 'look-proof-live.test.ts'), 'utf8')
    const from = src.indexOf('async function proveCase(')
    const body = src.slice(from, src.indexOf('\n}\n', from))
    expect(body.match(/expect\.soft\(/g) ?? []).toHaveLength(3)
    expect(body).toContain('expect.soft(report.combos.map((x) => x.id).sort())')
    expect(body).toContain('expect.soft(Object.fromEntries(report.combos.map((x) => [x.id, findingsOf(')
  })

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

  it('every TODAY list is empty but look-timeline\'s, which hold the cuts of the Quiet rows in the owner\'s views, and Home\'s queue as designed at 1440x900, whole or its figure alone', () => {
    const owners = expandCase(LOADED['look-strip']!).filter((x) => x.view !== 'guest').map((x) => x.id)
    expect(owners).toHaveLength(8)
    const quiet = (state: string) => [
      `${state}: clip div.qt-rows > div.qt-row.tone-idle > span.qt-caption > span.sc-doing.was`,
      `${state}: clip div.qt-rows > div.qt-row.tone-idle > span.qt-caption > span.sc-place`,
      `${state}: clip div.qt-rows > div.qt-row.tone-idle > span.qt-since > span.sc-when`,
    ]
    // ruling C106 item 4: look-timeline's two owner views, in agents; on another Mac at 1440x900 the place fits
    const timeline = expandCase(LOADED['look-timeline']!).filter((x) => x.view !== 'guest')
    expect(timeline).toHaveLength(8)
    // Home's queue at 1440x900 as the design draws it: home-today and the guest's look-dialogs in home, look-home-ask
    // in the three states measured over the queue, look-home-timeline in home; the queue's figure alone (its first two
    // lines) in look-rail-few's
    // filtered, every and names, look-rail-many's rail and last, look-rail-open's open and chosen in the owner's views, and
    // the owner's look-strip in strip, whose queue lines' titles fit
    const figure = (states: string[]) => states.flatMap((state) => [
      `${state}: clip div#needsYouList.rows > div.queue > div.queue-head > h2#needsYouTitle.queue-figure`,
      `${state}: clip div.queue > div.queue-head > h2#needsYouTitle.queue-figure > b.queue-count`,
    ])
    const queue = (states: string[]) => states.flatMap((state) => [
      ...figure([state]),
      `${state}: clip div.nrow.nrow-item > div.nrow-l1 > div.nrow-primary > span.nrow-title`,
    ])
    const wide = (name: string, views?: string[]) => expandCase(LOADED[name]!).filter((x) => x.width === 1440 && (!views || views.includes(x.view)))
    expect(wide('home-today')).toHaveLength(6)
    expect(wide('look-home-ask')).toHaveLength(6)
    expect(wide('look-home-timeline')).toHaveLength(6)
    expect(wide('look-dialogs', ['guest'])).toHaveLength(2)
    expect(wide('look-rail-few')).toHaveLength(6)
    expect(wide('look-rail-many')).toHaveLength(4)
    expect(wide('look-rail-open', ['this-mac', 'other-mac'])).toHaveLength(4)
    expect(Object.fromEntries(Object.entries(TODAY).filter(([, list]) => list.length > 0))).toEqual({
      ...Object.fromEntries(wide('home-today').map((x) => [x.id, queue(['home'])])),
      ...Object.fromEntries(wide('look-home-ask').map((x) => [x.id, queue(['queue', 'fold', 'more'])])),
      ...Object.fromEntries(wide('look-home-timeline').map((x) => [x.id, queue(['home'])])),
      ...Object.fromEntries(wide('look-dialogs', ['guest']).map((x) => [x.id, queue(['home'])])),
      ...Object.fromEntries(wide('look-rail-few').map((x) => [x.id, figure(['filtered', 'every', 'names'])])),
      ...Object.fromEntries(wide('look-rail-many').map((x) => [x.id, figure(['rail', 'last'])])),
      ...Object.fromEntries(wide('look-rail-open', ['this-mac', 'other-mac']).map((x) => [x.id, figure(['open', 'chosen'])])),
      ...Object.fromEntries(owners.filter((id) => id.endsWith('1440x900')).map((id) => [id, figure(['strip'])])),
      ...Object.fromEntries(timeline.map((x) => [x.id, x.view === 'other-mac' && x.width === 1440
        ? quiet('agents').filter((line) => !line.endsWith('span.sc-place'))
        : quiet('agents')])),
    })
  })
})

describe('KEPT_DIMS', () => {
  // how many lines a kind keeps, over every combination
  const count = (kind: KeptDimKind): number => Object.values(KEPT_DIMS[kind].lines).reduce((n, list) => n + list.length, 0)
  const LINE = /^[\w-]+: contrast [\d.]+ at (.+)$/

  it('holds every dim kept on purpose, by kind, 8 lines today', () => {
    expect(Object.keys(KEPT_DIMS)).toEqual([...KEPT_DIM_KINDS])
    expect(Object.fromEntries(KEPT_DIM_KINDS.map((kind) => [kind, count(kind)]))).toEqual({
      'answered row': 0, 'disabled control': 8, 'folded section': 0, 'staged row': 0, 'stale plan group head': 0, 'stale source chip': 0,
    })
    const byCase = Object.fromEntries(CASES.map((name) => [name, expandCase(LOADED[name]!).reduce((n, x) => n + keptOf(x.id).length, 0)]))
    expect(byCase).toEqual(Object.fromEntries(CASES.map((name) => [name, ({ 'look-agents': 4, 'look-strip': 4 } as Record<string, number>)[name] ?? 0])))
  })

  it('keeps only contrast lines, each at a path its kind names, and every path still found', () => {
    for (const kind of KEPT_DIM_KINDS) {
      const { at, lines } = KEPT_DIMS[kind]
      const all = Object.values(lines).flat()
      for (const line of all) {
        const path = LINE.exec(line)?.[1]
        expect(path, `${kind}: ${line}`).toBeDefined()
        expect(at, `${kind}: ${line}`).toContain(path)
      }
      for (const path of at) expect(all.some((line) => LINE.exec(line)?.[1] === path), `${kind}: no line at ${path}`).toBe(true)
    }
    expect(KEPT_DIMS['answered row'].at).toEqual([])
    expect(KEPT_DIMS['disabled control'].at).toEqual([MSG_SEND])
  })

  it('names only combinations of the cases, and no line twice', () => {
    for (const kind of KEPT_DIM_KINDS) {
      for (const [id, list] of Object.entries(KEPT_DIMS[kind].lines)) {
        expect(Object.hasOwn(TODAY, id), `${kind}: ${id}`).toBe(true)
        expect(new Set(list).size, `${kind}: ${id}`).toBe(list.length)
      }
    }
    for (const id of Object.keys(TODAY)) {
      const lists = [TODAY[id]!, ...KEPT_DIM_KINDS.map((kind) => KEPT_DIMS[kind].lines[id] ?? [])]
      expect(new Set(TODAY[id]).size, id).toBe(TODAY[id]!.length)
      // pairwise disjoint: the lists together hold as many distinct lines as they hold lines
      expect(new Set(lists.flat()).size, id).toBe(lists.reduce((n, list) => n + list.length, 0))
    }
  })

  it('gives each kind one plain reason that promises no later step', () => {
    expect(Object.fromEntries(KEPT_DIM_KINDS.map((kind) => [kind, KEPT_DIMS[kind].reason]))).toEqual({
      'answered row': 'An answered ask stays in its list at .7 opacity, so what still waits on the reader stands out. Its dismiss button still works, so this is the design\'s choice, not an inactive control.',
      'disabled control': 'A control that cannot be used yet (Send with an empty box, Back on the first ask, Updates before a first visit) is drawn faint. WCAG 2.2 sets no contrast for text in an inactive control.',
      'folded section': 'The Later, pinned and snoozed folds (.78) and the stale fold (.6) recede on purpose, so open work leads.',
      'staged row': 'An answer just sent with one tap is faded while its Undo stands, so it reads as not yet landed.',
      'stale plan group head': 'A plan group whose source is out of date is faded, so current plans lead.',
      'stale source chip': 'A link to a source that is out of date is faded, so current links lead.',
    })
    for (const kind of KEPT_DIM_KINDS) expect(KEPT_DIMS[kind].reason, kind).not.toMatch(/later step|last step|until the proof tool/i)
  })

  it('no case exception promises a later step', () => {
    for (const name of CASES) {
      for (const check of ['contrast', 'clip', 'overlap', 'colours', 'cvd'] as const) {
        const list = ((LOADED[name]!.exceptions ?? {}) as Record<string, { reason: string }[] | undefined>)[check] ?? []
        for (const { reason } of list) expect(reason, `${name} ${check}`).not.toMatch(/later step|last step|leaves? in look\/1-|until the proof tool/i)
      }
    }
  })

  it('ties each kept-dim exception to a kind', () => {
    const found: string[][] = []
    for (const name of CASES) {
      for (const check of ['contrast', 'clip', 'overlap', 'colours', 'cvd'] as const) {
        const list = ((LOADED[name]!.exceptions ?? {}) as Record<string, { selector?: string; reason: string }[] | undefined>)[check] ?? []
        for (const { selector, reason } of list) {
          if (!reason.startsWith('A kept dim')) continue
          const kind = /^A kept dim \(([^)]+)\): /.exec(reason)?.[1]
          expect(kind, `${name} ${check} ${selector}`).toBeDefined()
          expect(KEPT_DIM_KINDS as readonly string[], `${name} ${check} ${selector}`).toContain(kind)
          found.push([name, check, selector!, kind!])
        }
      }
    }
    expect(found).toEqual([
      ['look-agents', 'contrast', '.nrow.answered .project-disc', 'answered row'],
      ['look-agents', 'colours', '.nrow.answered .project-disc', 'answered row'],
    ])
  })

  it('expects of each combination its TODAY list and its kept dims, and nothing else', () => {
    // home-today keeps no dim: what it expects at 1440x900 is the queue as designed, in home
    expect(expectedOf(['home-today-this-mac-dark-1440x900'])).toEqual({ 'home-today-this-mac-dark-1440x900': HOME_QUEUE })
    expect(expectedOf(['home-today-this-mac-dark-1000x700'])).toEqual({ 'home-today-this-mac-dark-1000x700': [] })
    const agents = expectedOf(['look-agents-this-mac-light-1440x900'])['look-agents-this-mac-light-1440x900']!
    // the send button on the session page, and no answered-ask line since release 6 closed their fold
    expect(agents).toEqual([`session: contrast 3.54 at ${MSG_SEND}`])
    // look-dialogs keeps no dim since release 6 took the Review queue and Handoffs off Home
    expect(expectedOf(['look-dialogs-guest-light-1000x700', 'look-dialogs-this-mac-light-1440x900'])).toEqual({
      'look-dialogs-guest-light-1000x700': [], 'look-dialogs-this-mac-light-1440x900': [],
    })
    // look-strip in the owner's light theme: the send button on the session page
    const strip = expectedOf(['look-strip-this-mac-light-1000x700'])['look-strip-this-mac-light-1000x700']!
    expect(strip).toEqual([`session: contrast 3.54 at ${MSG_SEND}`])
    expect(expectedOf(['look-strip-guest-light-1000x700'])).toEqual({ 'look-strip-guest-light-1000x700': [] })
    expect(() => expectedOf(['look-attic-this-mac-dark-1440x900'])).toThrow('TODAY has no list for look-attic-this-mac-dark-1440x900')
  })
})

describe('README', () => {
  it('numbers eighteen things only a person can check, and says eighteen', () => {
    const start = README.indexOf('## What only a person can check')
    const part = README.slice(start, README.indexOf('\n## ', start + 1))
    expect((part.match(/^\d+\. \*\*/gm) ?? []).map((m) => Number.parseInt(m, 10))).toEqual(Array.from({ length: 18 }, (_, i) => i + 1))
    expect(part).toMatch(/These\s+eighteen\s+things/)
    const dims = part.slice(part.indexOf('\n17. **'), part.indexOf('\n18. **')).replace(/\s+/g, ' ')
    expect(dims).toContain('kept dim')
    expect(dims).toContain('both themes')
    expect(part.slice(part.indexOf('\n18. **')).replace(/\s+/g, ' ')).toContain('Forced colours on a real Windows theme')
  })
  it('names where a person finds each kept dim no case shows', () => {
    const from = README.indexOf('**Each kind of kept dim**')
    expect(from).toBeGreaterThan(-1)
    const item = README.slice(from, from + README.slice(from).search(/\n\d+\. \*\*/)).replace(/\s+/g, ' ')
    for (const words of ['the Later section', 'pinned, snoozed and stale folds', '(a staged row)', '(a stale plan group head)', '(a stale source chip)']) expect(item).toContain(words)
  })
  it('lists each kind of kept dim with its reason and its count of lines', () => {
    const start = README.indexOf('## Dims kept on purpose')
    expect(start).toBeGreaterThan(-1)
    const part = README.slice(start, README.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
    for (const kind of KEPT_DIM_KINDS) {
      const n = Object.values(KEPT_DIMS[kind].lines).reduce((total, list) => total + list.length, 0)
      const reason = KEPT_DIMS[kind].reason.replace(/\s+/g, ' ')
      expect(part, kind).toContain(n === 0 ? `- **${kind}**, no line: ${reason}` : `- **${kind}**, ${n} lines: ${reason}`)
    }
    expect(part).toContain('.nrow.answered .project-disc')
    expect(part).toContain('https://www.w3.org/TR/WCAG22/#contrast-minimum')
    expect(part).toContain('part of an inactive user interface component')
    const header = readFileSync(join(REPO, 'test', 'look-proof-live.test.ts'), 'utf8').split(/^import /m)[0]!
    expect(README).not.toMatch(/proof tool's last step|named later step/)
    expect(header).not.toMatch(/proof tool's last step|named later step/)
  })
  it('names the live tests of the clip and overlap rules, and leaves dots and bars to the tool', () => {
    const start = README.indexOf('## What the clip and overlap checks count')
    const part = README.slice(start, README.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
    for (const name of [
      'skips a control scrolled under a sticky or a fixed bar, and still reports two controls drawn over each other',
      'counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line',
      'reports a control scrolled under a floating button whose wrapper paints nothing, and not one under a bar that paints itself',
      'skips a control its scroll box clips out, and still reports two controls drawn over each other inside it',
      'skips a control under a fixed foot while the page can still scroll it clear, and still reports one stuck under it or inside a fixed panel',
    ]) expect(part).toContain(name)
    expect(part).toContain('spillByX')
    expect(part).toContain('an absolutely positioned descendant with no text')
    expect(part).not.toContain('an in-flow element with no text, image or control in it')
    const item = README.slice(README.indexOf('\n14. **'), README.indexOf('\n15. **')).replace(/\s+/g, ' ')
    expect(item).not.toMatch(/a dot, a bar or a rule/)
  })
  it('names the live tests of writes and fit', () => {
    for (const [heading, names] of [
      ['## Writes and holds', ['passes a keepalive write through to the network, and records it',
        'times a write from the press that started its hold, and counts only writes', 'counts no write from a page that never posts',
        'times two holds each from its own press']],
      ['## Whether the page fits', ['fails a page 1 px too tall, and passes one that fits',
        'narrows the window by the hub strip in a remote view, and gives the size back']],
    ] as const) {
      const start = README.indexOf(heading)
      expect(start, heading).toBeGreaterThan(-1)
      const part = README.slice(start, README.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
      for (const name of names) expect(part, heading).toContain(name)
    }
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
