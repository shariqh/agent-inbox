// test/look-proof-live.test.ts: the proof tool (scripts/look-proof/) against a real headless Chrome. The first
// three tests run the command on today's Home in both themes and both sizes, one view each: This Mac, the owner's
// other Mac and a guest, the last two on studio's Inbox through its real remote entry (scripts/look-proof/views.mjs).
// The others prove, on small pages, that a press on a button rebuilt under the pointer is reported as not landed,
// that a press on a label is one press, and that two overlapping buttons are reported as a pair. Off unless AGENT_INBOX_LOOK_PROOF=1 (`npm run test:look-proof`) and Chrome
// is at its default path, so CI runs only the fast look-proof tests.
//
// The command runs with TMPDIR set to a scratch folder, so its run folder (stores, Chrome's profile,
// pids.json) lies inside it and afterEach removes it; the tool itself deletes nothing.
//
// Today's app fails some of the Home case's checks. TODAY lists each one exactly, with the state it shows in
// (the picture taken before its measure step), so this test passes on today's app and fails on any new,
// changed or fixed finding: when release 1 fixes one, it comes off the list (scripts/look-proof/README.md lists
// the same ones). No check is loosened and the case has no exception.
//
// A test that fails or times out first stops the proof command and waits for it, then every process recorded in
// its run folders, through the tool's own stopRecorded, then keeps its folders and prints where (stopAndKeep,
// test/look-proof-keep.ts).
// The `stopAndKeep` block at the end is a fast test that runs without the switch.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openPage, type Page } from '../scripts/look-proof/cdp.mjs'
import { commandOf, pickPort, portIsFree, recordPid, startChrome, startedOf, type Started } from '../scripts/look-proof/env.mjs'
import {
  boxesOf, clippedText, collectClips, collectColours, collectControls, collectMarks, collectTexts, contrastFailures, installRecorder, markFailures,
  offMeaning, overlappingPairs, paletteOf,
} from '../scripts/look-proof/measure.mjs'
import { hoverStep, pressStep, type Report, type StepResult } from '../scripts/look-proof/proof.mjs'
import { runEveryStage, stopAndKeep } from './look-proof-keep.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const COMBO_MS = 120_000
const CASE = JSON.parse(readFileSync(join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json'), 'utf8')) as {
  steps: Array<{ do: string; selectors?: string[]; name?: string }>
}
// the still step's selectors as the case writes them, so a moved box is named without its random card id
const HELD = CASE.steps.find((s) => s.do === 'still')!.selectors!
// each measure step's state: the name of the picture taken just before it (home, details, more)
const STATES: string[] = []
{
  let shown = ''
  for (const step of CASE.steps) {
    if (step.do === 'picture') shown = step.name!
    if (step.do === 'measure') STATES.push(shown)
  }
}

// what today's app fails, by combination; each entry is `<state>: contrast <ratio> at <path>`, `<state>: clip <path>`,
// `<state>: overlap <a> and <b>`, `<state>: mark <ratio> at <path>` or `moved <selector as the case writes it>`
const BOARD_ID = 'div.lb-row-card > details.card-context > div.meta > span.board-id'
const OUTCOMES = 'section#dashboard.panel > div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes'
const OUTCOME_LIST = 'div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes > div.dashboard-outcome-list'
const REPLY = 'div.nrow-card-compose > div.row-answer > div.reply-row > textarea.reply-input'
const GLYPH = 'div.nrow.nrow-row > div.nrow-l1 > div.nrow-primary > button.nrow-glyph'
const PLAN_META = 'div.nrow-card-scroll > div.lb-row-card > details.card-context > div.meta'
const DECLINE = 'div.row-answer > details.disposition-menu > div.disposition-actions > button.disposition-btn.decline'
// the fence and tomatoes rows move up 2.3 px when the soil card opens, and stay there through the polls
const MOVED = [`moved ${HELD[1]}`, `moved ${HELD[2]}`]
// the outcomes card is clipped at home; the reply box is clipped wherever the board row's card is open (at home only
// at 1440x900, where that card is open by itself)
const OUTCOMES_CLIPPED = [`home: clip ${OUTCOMES}`, `home: clip ${OUTCOME_LIST}`]
const CARD_REPLY = [`details: clip ${REPLY}`, `more: clip ${REPLY}`]
// by theme and size; each view starts from these
const HOME: Record<string, string[]> = {
  'dark-1440x900': [...OUTCOMES_CLIPPED, `home: clip ${REPLY}`, `details: contrast 3.2 at ${BOARD_ID}`, ...CARD_REPLY, ...MOVED],
  'dark-1000x700': [...OUTCOMES_CLIPPED, `details: contrast 3.2 at ${BOARD_ID}`, ...CARD_REPLY, ...MOVED],
  'light-1440x900': [
    `home: contrast 4.26 at ${GLYPH}`, ...OUTCOMES_CLIPPED, `home: clip ${REPLY}`,
    `details: contrast 3.86 at ${PLAN_META}`, `details: contrast 2.62 at ${BOARD_ID}`, `more: contrast 4.44 at ${DECLINE}`, ...CARD_REPLY, ...MOVED,
  ],
  'light-1000x700': [
    `home: contrast 4.26 at ${GLYPH}`, ...OUTCOMES_CLIPPED,
    `details: contrast 3.86 at ${PLAN_META}`, `details: contrast 2.62 at ${BOARD_ID}`, `more: contrast 4.44 at ${DECLINE}`, ...CARD_REPLY, ...MOVED,
  ],
}
type View = 'this-mac' | 'other-mac' | 'guest'
const VIEW_FINDINGS: Record<View, Record<string, string[]>> = {
  'this-mac': HOME,
  'other-mac': HOME,
  guest: HOME,
}
const TODAY: Record<string, string[]> = Object.fromEntries(
  Object.entries(VIEW_FINDINGS).flatMap(([view, byLook]) => Object.entries(byLook).map(([look, list]) => [`home-today-${view}-${look}`, list])),
)
// the Mac whose folder each view's combinations use
const MAC: Record<View, string> = { 'this-mac': 'laptop', 'other-mac': 'studio', guest: 'studio' }
// the fewest controls a measure step must find under main, so it never passes on an empty page: a guest's page
// at 1000x700 has four (Show keys, Keyboard, Filter, and one session's Open; a guest sends no messages)
const MIN_CONTROLS: Record<View, number> = { 'this-mac': 5, 'other-mac': 5, guest: 4 }
// the kitchen session's card: the owner sees it on both Macs, and a guest, given garden only, never does
const KITCHEN = { selector: '#dashboard [data-session-card][aria-label*=" in kitchen"]' }
// what each view must see that the others do not (the see steps the case limits by view)
const OWN_SEES: Record<View, Array<{ selector: string; text?: string }>> = {
  'this-mac': [KITCHEN],
  'other-mac': [KITCHEN, { selector: '.brand-copy small', text: 'studio\u2019s Inbox' }],
  guest: [{ selector: 'html[data-guest]' }],
}

type Failures = {
  contrast?: Array<{ path: string; ratio: number }>
  clip?: Array<{ path: string }>
  overlap?: Array<{ a: string; b: string }>
  marks?: Array<{ path: string; ratio: number }>
}

/** A combination's measure and still findings in TODAY's terms, sorted, without repeats. */
function findingsOf(steps: StepResult[]): string[] {
  const measures = steps.filter((s) => s.do === 'measure')
  expect(measures).toHaveLength(STATES.length)
  const still = steps.find((s) => s.do === 'still')!
  const selectors = still.selectors as string[]
  const moved = still.moved as Array<{ selector: string }>
  return [...new Set([
    ...measures.flatMap((measure, i) => {
      const failures = measure.failures as Failures
      const at = STATES[i]
      return [
        ...(failures.contrast ?? []).map((f) => `${at}: contrast ${f.ratio} at ${f.path}`),
        ...(failures.clip ?? []).map((f) => `${at}: clip ${f.path}`),
        ...(failures.overlap ?? []).map((f) => `${at}: overlap ${f.a} and ${f.b}`),
        ...(failures.marks ?? []).map((f) => `${at}: mark ${f.ratio} at ${f.path}`),
      ]
    }),
    ...moved.map((m) => `moved ${HELD[selectors.indexOf(m.selector)]}`),
  ])].sort()
}

/** Every problem that is not one of findingsOf's: a press, a count, a poll, an empty measure, an error. */
function otherProblems(steps: StepResult[], at = ''): string[] {
  return steps.flatMap((s) => {
    let own = s.problems
    if (s.do === 'measure') {
      const f = s.failures as Failures
      // a measure step's own problems come first (emptyMeasure), then one per failure
      own = own.slice(0, own.length - (f.contrast?.length ?? 0) - (f.clip?.length ?? 0) - (f.overlap?.length ?? 0) - (f.marks?.length ?? 0))
    }
    if (s.do === 'still') own = own.slice(0, own.length - (s.moved as unknown[]).length - (s.during ?? []).filter((d) => !d.ok).length)
    return [...own.map((p) => `${at}step ${s.index} ${s.do}: ${p}`), ...otherProblems(s.during ?? [], `${at}step ${s.index} during, `)]
  })
}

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
  const page = await openPage(port, `data:text/html,${encodeURIComponent(html)}`)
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

/** Runs the command on today's Home in one view, in both themes and both sizes, and checks what it reports. */
async function proveView(view: View): Promise<void> {
  const today = Object.fromEntries(Object.entries(TODAY).filter(([id]) => id.startsWith(`home-today-${view}-`)))
  const tmp = scratchDir('look-proof-live-')
  const out = scratchDir('look-proof-live-out-')
  evidence.push(tmp, out)
  const result = await runProof(['run', '--out', out, '--view', view], tmp, 4 * COMBO_MS - 10_000)
  const file = join(out, 'report.json')
  expect(existsSync(file), `${result.stdout}\n${result.stderr}`).toBe(true)
  const report = JSON.parse(readFileSync(file, 'utf8')) as Report

  // everything the tool started is stopped, whether or not the page passed
  expect(report.pids.length).toBeGreaterThanOrEqual(4)
  await waitUntil(() => report.pids.every(gone), `the pids ${report.pids.join(', ')} to be gone`)

  expect(report.combos.map((c) => c.id).sort()).toEqual(['dark-1000x700', 'dark-1440x900', 'light-1000x700', 'light-1440x900']
    .map((look) => `home-today-${view}-${look}`))
  expect(report.combos.flatMap((c) => [...(c.error ? [`${c.id}: ${c.error}`] : []), ...otherProblems(c.steps, `${c.id}: `)])).toEqual([])
  expect(Object.fromEntries(report.combos.map((c) => [c.id, findingsOf(c.steps)])))
    .toEqual(Object.fromEntries(Object.entries(today).map(([id, list]) => [id, [...new Set(list)].sort()])))
  // the tool still fails the run while today's findings stand
  const failing = Object.values(today).some((list) => list.length > 0)
  expect(result.status, result.stderr).toBe(failing ? 1 : 0)
  expect(report.ok).toBe(!failing)
  expect(report.unmeasured).toEqual([])

  // each combination had its own folder; only tmp, Chrome's profile and home, and the record are shared
  const runs = readdirSync(tmp).filter((name) => name.startsWith('look-proof-'))
  expect(runs).toHaveLength(1)
  expect(readdirSync(join(tmp, runs[0]!)).sort()).toEqual([...Object.keys(today), 'chrome', 'chrome-home', 'pids.json', 'tmp'].sort())
  for (const id of Object.keys(today)) expect(readdirSync(join(tmp, runs[0]!, id)), id).toEqual([MAC[view]])
  // the Mac's folder holds its store and the MCP servers' work folders; its HOME, mesh and runtime paths are set
  // but nothing makes them (the README says so)
  for (const id of Object.keys(today)) expect(readdirSync(join(tmp, runs[0]!, id, MAC[view])).sort(), id).toEqual(['db', 'work'])
  // studio's remote entry was turned on by a remote.json beside its store, readable by its owner alone
  for (const id of Object.keys(today)) {
    const remote = join(tmp, runs[0]!, id, MAC[view], 'db', 'remote.json')
    expect(existsSync(remote), id).toBe(view !== 'this-mac')
    if (view !== 'this-mac') expect(statSync(remote).mode & 0o777, id).toBe(0o600)
  }

  for (const combo of report.combos) {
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
    // each disclosure of the board row's card opened with a real press, and was measured open
    expect(combo.steps.filter((s) => s.do === 'press').map((s) => [s.landed, s.trusted]), combo.id).toEqual(Array(4).fill([true, true]))
    for (const measure of combo.steps.filter((s) => s.do === 'measure').slice(1)) expect(measure.texts, combo.id).toBeGreaterThanOrEqual(10)
  }

  const pictures = readdirSync(out).filter((name) => name.endsWith('.png'))
  // home, open and answered, then the board row's card with its Details open and with its More open
  expect(pictures).toHaveLength(20)
  for (const name of pictures) expect(startsWithPng(join(out, name)), name).toBe(true)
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

  it("proves today's Home on This Mac", () => proveView('this-mac'), 4 * COMBO_MS)

  it("proves today's Home on the other Mac, through studio's remote entry", () => proveView('other-mac'), 4 * COMBO_MS)

  it("proves today's Home as a guest sees it, through studio's remote entry", () => proveView('guest'), 4 * COMBO_MS)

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
