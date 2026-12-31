#!/usr/bin/env node
// scripts/look-proof/proof.mjs: the proof tool's command. `run` expands each case into its combinations
// (view, theme, size) and runs each one in its own folder of the run folder (a fresh store, HOME, mesh folder
// and runtime root), on a viewer port the run has not used yet while the range lasts (so a fresh browser origin
// with empty storage) and a fresh tab of one headless Chrome: it seeds through real MCP calls, opens the page
// with the theme set and motion calm, then runs the case's steps with real input and writes <out>/report.json
// and <out>/<combination id>-<picture name>.png. In the this-mac view the page is the viewer's own (Mac `laptop`);
// in other-mac and guest it is studio's, served through its real remote entry behind a stand-in for Tailscale
// Serve, with the owner's or the guest's pairing (views.mjs). A page case opens one file of the repository instead
// (the hub view's offline page), in the other-mac view only, with no viewer and the theme as an emulated
// prefers-color-scheme. Attach mode drives a page that is already open in a development copy of the app instead,
// in the this-mac view only.
//
// Everything it starts keeps its state in one run folder that makeRun() made in $TMPDIR, and is stopped
// by the pid it recorded; the tool deletes nothing and prints the folder at the end. Pictures and the
// report never go inside the repository. It imports nothing from src/.
//
// usage: proof.mjs run --out <dir> [--case <file>]... [--view v]... [--theme t]... [--size WxH]... [--chrome <path>] [--forced]
//        (--forced emulates forced colours as well, runs only the overlap and clip checks, and writes to <out>/forced)
//        proof.mjs run --attach <devtools-port> --viewer-port <n> --db <file> --out <dir> [--case <file>] --theme t --size WxH
//        (attach mode runs exactly one combination, as the app's store is seeded once)
//        proof.mjs surfaces [--write]: the tests that pin each surface, as Markdown (--write: design/one-at-a-time/tests-by-surface.md)
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { STALL_MS } from '../../public/stall.js'
import { attachPage, closeStartTabs, openPage } from './cdp.mjs'
import { SIZES, THEMES, VIEWS, expandCase, fill, loadCase, stepsFor } from './cases.mjs'
import {
  UnsafeRunError, assertSafe, checkAttach, checkOutside, checkPort, checkRun, childEnv, forbiddenRoots, makeRun, pickPort,
  portIsFree, releasePorts, reportToStderr, resolvedPath, startChrome, startViewer,
} from './env.mjs'
import {
  USED_METHODS, aimHover, armPress, boxesOf, clippedText, collectClips, collectColours, collectControls, collectMarks, collectTexts, drawnOf,
  contrastFailures, cvdColour, installRecorder, isHovered, markFailures, missingMethods, movedBoxes, offMeaning, overlappingPairs, pairsTooClose, paletteOf,
  pressResult, takeWrites, timeWrites, writesProblems, fitProblems,
} from './measure.mjs'
import { readback } from './readback.mjs'
import { createSeeder } from './seed.mjs'
import { OUTPUT_FILE, surfacesMarkdown } from './surfaces.mjs'
import { HUB, bridgeSource, deskBridge, newSecret, offlineBridge, remoteSetting, startHeaderProxy } from './views.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const DEFAULT_CASE = join(HERE, 'cases', 'home-today.json')
const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SIZE_NAMES = SIZES.map(([w, h]) => `${w}x${h}`)
const USAGE = 'usage: proof.mjs run --out <dir> [--case <file>]... [--view v]... [--theme t]... [--size WxH]... [--chrome <path>] [--forced], '
  + 'or proof.mjs run --attach <devtools-port> --viewer-port <n> --db <file> --out <dir> --theme t --size WxH [--case <file>], '
  + 'or proof.mjs surfaces [--write]'

// the page polls with setInterval(load, 3000) (public/app.js)
const POLL_MS = 3_000
const FIRST_POLL_LIMIT_MS = 30_000
// a read of the page's first round may take STALL_MS before the page cuts it, and the next one starts POLL_MS later
const FIRST_ROUND_LIMIT_MS = STALL_MS + POLL_MS
const POLL_STEP_MS = 100
// time for the click a release makes to reach the page's listeners
const AFTER_PRESS_MS = 150
// how long a wheel's scroll may take to settle before the step reads where it ended
const SCROLL_SETTLE_MS = 1_000
// the hub strip the app draws above a remote page (electron/hub-view.cjs HUB_STRIP_HEIGHT); the tool gives the page the whole window
export const HUB_INSET = 36
const ITEMS_TIMEOUT_MS = 10_000
// how long studio's remote entry may take to answer through the proxy once its viewer is ready
const HUB_READY_MS = 10_000
const HUB_STEP_MS = 100
// how long a page case's file may take to load
const PAGE_LOAD_MS = 10_000

const message = (error) => (error instanceof Error ? error.message : String(error))

// What a crash must stop: set by runProof while it has children, so a handler that is installed once for the
// process can reach them. Null before the run starts and after its children have stopped.
let runningRun = null
let dying = false
let handlersInstalled = false
// the most a crash waits for the children to stop (each stop has its own, shorter limits) before it exits anyway
const CRASH_STOP_MS = 30_000

/** Writes to stderr and calls `done` when it is written or has failed: a closed stderr is not a second crash. */
function sayThenDo(text, done) {
  try {
    process.stderr.write(text, () => done())
  } catch {
    done()
  }
}

/**
 * The tool dies on purpose: it stops every child it still has, by the same recorded-pid check as a signal, says why
 * on stderr, and exits 1. Called once, whatever else fails while it works: a closed stdout or stderr, a second error.
 */
function die(why) {
  if (dying) return
  dying = true
  // whatever happens next, a crash is not a success: an event loop that drains before the stops finish still exits non-zero
  process.exitCode = 1
  const run = runningRun
  const timer = setTimeout(() => process.exit(1), CRASH_STOP_MS)
  timer.unref()
  Promise.resolve(run ? run.stopAll() : undefined)
    .catch(() => {})
    .finally(() => sayThenDo(`look-proof: stopped by ${why}\n${run ? `run folder: ${run.runRoot}\n` : ''}`, () => process.exit(1)))
}

/**
 * What a signal or a crash must stop. Each entry stops one thing at most once, and stopAll starts every stop at once, so
 * a slow stop never delays another's turn (a child that ignores SIGTERM takes about ten seconds, and the cap on a crash
 * is thirty).
 */
export function makeStopper() {
  const active = new Set()
  const track = (stop) => {
    const entry = async () => {
      active.delete(entry)
      await stop()
    }
    active.add(entry)
    return entry
  }
  const stopAll = async () => {
    await Promise.all([...active].map((entry) => entry().catch(() => {})))
  }
  return { track, stopAll }
}

const withStack = (error) => (error instanceof Error ? (error.stack ?? error.message) : String(error))

/**
 * Once per process, for the `run` command: an uncaught exception, an unhandled rejection, and an error on stdout or
 * stderr (a closed pipe, as when the output goes to `head`) each stop the children and exit 1, instead of leaving
 * Chrome and the servers running. The stream guards also stop the error event from being thrown again by itself.
 */
function guardProcess() {
  if (handlersInstalled) return
  handlersInstalled = true
  process.on('uncaughtException', (error) => die(`an uncaught error: ${withStack(error)}`))
  process.on('unhandledRejection', (reason) => die(`an unhandled rejection: ${withStack(reason)}`))
  process.stdout.on('error', (error) => die(`an error on stdout: ${message(error)}`))
  process.stderr.on('error', (error) => die(`an error on stderr: ${message(error)}`))
}
const round = (n) => Math.round(n * 10) / 10

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// macOS folders are case-insensitive by default, as env.mjs folds them
const fold = (p) => (process.platform === 'darwin' ? p.toLowerCase() : p)
function within(child, root) {
  const c = fold(child)
  const r = fold(root)
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep)
}

function oneOf(values, allowed, flag) {
  if (values === undefined) return undefined
  for (const v of values) if (!allowed.includes(v)) throw new Error(`${flag} must be one of ${allowed.join(', ')}`)
  return [...values]
}

function portNumber(value, flag) {
  if (!/^\d+$/.test(value)) throw new Error(`${flag} must be a port number`)
  return Number(value)
}

/** The `run` command's options; every error is one plain sentence. */
export function parseRunArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      case: { type: 'string', multiple: true },
      view: { type: 'string', multiple: true },
      theme: { type: 'string', multiple: true },
      size: { type: 'string', multiple: true },
      chrome: { type: 'string' },
      attach: { type: 'string' },
      'viewer-port': { type: 'string' },
      db: { type: 'string' },
      forced: { type: 'boolean' },
    },
  })
  if (positionals.length !== 1 || positionals[0] !== 'run') throw new Error(USAGE)
  if (values.out === undefined || values.out === '') throw new Error('--out is required')
  const out = resolve(values.out)
  if (within(resolvedPath(out), resolvedPath(REPO))) throw new Error('--out must be outside the repository')
  const sizes = oneOf(values.size, SIZE_NAMES, '--size')?.map((name) => {
    const [w, h] = SIZES[SIZE_NAMES.indexOf(name)]
    return [w, h]
  })
  const options = {
    mode: 'run',
    out,
    cases: (values.case ?? [DEFAULT_CASE]).map((file) => resolve(file)),
    views: oneOf(values.view, VIEWS, '--view'),
    themes: oneOf(values.theme, THEMES, '--theme'),
    sizes,
    chrome: values.chrome ?? DEFAULT_CHROME,
  }
  if (values.attach !== undefined) {
    if (values.forced) throw new Error("--forced runs in the tool's own Chrome, so it takes no --attach")
    if (values['viewer-port'] === undefined || values.db === undefined) throw new Error('--attach needs --viewer-port and --db')
    return {
      ...options,
      mode: 'attach',
      attach: portNumber(values.attach, '--attach'),
      viewerPort: portNumber(values['viewer-port'], '--viewer-port'),
      db: resolve(values.db),
    }
  }
  if (values['viewer-port'] !== undefined || values.db !== undefined) throw new Error('--viewer-port and --db go with --attach')
  return values.forced ? { ...options, forced: true } : options
}

/** A forced run's checks: overlap and clip, in their order; forced colours replace the colours the others judge. */
export const clipAndOverlap = (checks) => checks.filter((check) => check === 'overlap' || check === 'clip')

/** The combination a forced run runs in place of `combo`: its id, and so its folder and pictures, end in -forced. */
export const forcedTwin = (combo) => ({ ...combo, id: `${combo.id}-forced`, forced: true })

/** Where a run writes its pictures and report.json: a forced run in <out>/forced, apart from an ordinary run's. */
export const outDirOf = (o) => (o.forced ? join(o.out, 'forced') : o.out)

/** The emulated media before the page opens: forced colours (with the theme) in a forced run, else the theme for a page case alone. */
export async function emulateMedia(page, combo) {
  if (combo.forced) await page.scheme(combo.theme, { forced: true })
  // a page case draws its theme from prefers-color-scheme, which the tab emulates
  else if (combo.case.page !== undefined) await page.scheme(combo.theme)
}

const originOf = (url) => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** The page target whose origin is exactly the viewer's, as attach mode needs; anything else is undefined. */
export function pickViewerPage(list, viewerPort) {
  if (!Array.isArray(list)) return undefined
  const origin = `http://127.0.0.1:${viewerPort}`
  return list.find((t) => t?.type === 'page' && typeof t.id === 'string' && typeof t.webSocketDebuggerUrl === 'string'
    && typeof t.url === 'string' && originOf(t.url) === origin)
}

/**
 * One press with real input on the first match of `selector`; `ok` only when exactly one click landed on it and
 * that click was trusted, so a page script calling `el.click()` never counts as a press. When the page built the
 * marked node again before the click, the selector's first match then stands for it, and the result says
 * `rebuilt: true` (scripts/look-proof/README.md, "A press on a control built again").
 */
export async function pressStep(page, selector) {
  const missed = (problem) => ({ ok: false, problems: [problem], landed: false, trusted: false, hit: false, target: null })
  // one page call marks and aims, so the page cannot build the control again between the two
  const armed = await page.evaluate(armPress, selector)
  if (!armed.marked) return missed(`nothing matches ${selector}`)
  const aim = armed.aim
  if (aim === null || !aim.hit) {
    await page.evaluate(pressResult)
    return missed(aim === null
      ? `${selector} has no box to press`
      : `the centre of ${selector} (${round(aim.x)}, ${round(aim.y)}) is covered by another element`)
  }
  await page.mouse(aim.x, aim.y)
  await delay(AFTER_PRESS_MS)
  const r = await page.evaluate(pressResult)
  const problems = []
  if (!r.landed) {
    problems.push(`the press on ${selector} did not land: ${r.clicks} click${r.clicks === 1 ? '' : 's'}${r.target ? `, the first on ${r.target}` : ''}`)
  } else if (!r.trusted) {
    problems.push(`the click on ${selector} was not trusted: a page script clicked it, not the real press`)
  }
  const result = { ok: problems.length === 0, problems, landed: r.landed, trusted: r.trusted, hit: true, target: r.target }
  // a record, not a problem: the click reached the control the selector names, built again since the mark
  if (r.rebuilt) result.rebuilt = true
  return result
}

/**
 * One hover with the real pointer: it moves to the centre of the first match of `selector` and stays there. `ok` only
 * when that point is on the element and the page says the element is `:hover`. A covered element still gets the move
 * (what the pointer then hovers is the page's own business), and a missing one does not.
 */
export async function hoverStep(page, selector) {
  const aim = await page.evaluate(aimHover, selector)
  if (aim === null) return { ok: false, problems: [`nothing to hover at ${selector}`], hit: false, hovered: false }
  await page.hover(aim.x, aim.y)
  await page.evaluate(twoFrames)
  const hovered = await page.evaluate(isHovered, selector)
  const problems = []
  if (!aim.hit) problems.push(`${selector} is covered at its centre`)
  if (!hovered) problems.push(`${selector} does not match :hover`)
  return { ok: problems.length === 0, problems, hit: aim.hit, hovered }
}

/**
 * One real mouse wheel of `dy` CSS px (down when positive) at the centre of the part of the first match of `selector`
 * inside the window. The pointer moves there first and stays over it while the reads settle, as a person's pointer is on
 * the list they scroll, and only then goes back to rest. The scroller is the element or its nearest ancestor that
 * scrolls, else the page (`document`). `ok` only when the scroller's `scrollTop` changed: a covered aim sends no wheel,
 * and a scroller that left the page, or a read that is not a number, is never a pass, the pointer on it or not. A pass
 * proves the box moved by wheel, not that a child came into view.
 */
export async function scrollStep(page, selector, dy) {
  const failed = (problem, rest = {}) => ({ ok: false, problems: [problem], hit: false, scroller: null, before: null, after: null, ...rest })
  const aimed = await page.evaluate(aimScroll, selector)
  if (aimed === null || typeof aimed !== 'object') return failed(`nothing matches ${selector}`)
  const { aim, scroller } = aimed
  const before = typeof aimed.top === 'number' && Number.isFinite(aimed.top) ? aimed.top : null
  if (before === null) return failed(`${scroller} left the page during the wheel`, { scroller })
  if (aim === null) return failed(`${selector} has no box in the window to scroll`, { scroller, before })
  if (!aim.hit) {
    return failed(`the centre of ${selector} (${round(aim.x)}, ${round(aim.y)}) is covered by another element`, { scroller, before })
  }
  await page.wheel(aim.x, aim.y, dy)
  try {
    // read after each two frames until a number differs from before and the next read agrees, or the time is up
    const deadline = Date.now() + SCROLL_SETTLE_MS
    let after = before
    let last = null
    for (;;) {
      await page.evaluate(twoFrames)
      const now = await page.evaluate(scrollTopNow)
      if (typeof now !== 'number' || !Number.isFinite(now)) return failed(`${scroller} left the page during the wheel`, { hit: true, scroller, before })
      after = now
      if (now !== before && now === last) break
      last = now
      if (Date.now() >= deadline) break
    }
    const problems = after === before ? [`the wheel did not scroll ${scroller}: scrollTop stayed ${before}`] : []
    return { ok: problems.length === 0, problems, hit: true, scroller, before, after }
  } finally {
    // the reads are done: the pointer leaves only now
    await page.rest()
  }
}

const idsIn = (list) => (Array.isArray(list) ? list.flatMap((item) => (typeof item?.id === 'string' ? [item.id] : [])) : [])

/** The seeded ids that an /api/items answer does not list, in order; [] when it lists them all. */
export function unseenItems(ids, answer) {
  const listed = new Set([
    ...[...(Array.isArray(answer?.needsYou) ? answer.needsYou : []), ...(Array.isArray(answer?.notes) ? answer.notes : [])]
      .flatMap((group) => idsIn(group?.items)),
    ...idsIn(answer?.done),
  ])
  return ids.filter((id) => !listed.has(id))
}

/** Attach mode: stops with UnsafeRunError unless the viewer on `viewerPort` lists every item this run seeded. */
export async function confirmSeeded(viewerPort, ids) {
  const problem = checkPort(viewerPort)
  if (problem) throw new UnsafeRunError(`the viewer cannot be asked for its items: ${problem}`)
  if (ids.length === 0) throw new UnsafeRunError('no seeded ask to look for: the viewer cannot be confirmed to read --db')
  let response
  try {
    response = await fetch(`http://127.0.0.1:${viewerPort}/api/items`, { signal: AbortSignal.timeout(ITEMS_TIMEOUT_MS) })
  } catch (error) {
    throw new UnsafeRunError(`the viewer on ${viewerPort} did not answer /api/items: ${message(error)}`)
  }
  if (!response.ok) throw new UnsafeRunError(`the viewer on ${viewerPort} answered /api/items with ${response.status}`)
  const answer = await response.json().catch(() => null)
  const unseen = unseenItems(ids, answer)
  if (unseen.length > 0) {
    throw new UnsafeRunError(`the viewer on ${viewerPort} does not list ${unseen.join(', ')}, which this run seeded: it reads another store than --db`)
  }
}

const stepPassed = (step) => step.ok && (step.during ?? []).every(stepPassed)

/**
 * The problems of a measure step that measured nothing, so a mistyped scope or a surface the tool cannot read
 * never passes: a scope that matches no element, a contrast check that measured no text (or no mark, when the
 * case declares marks), a colours check that read no colour, an overlap check with no control. Clipping is not
 * here: no clipped candidate is the pass.
 */
export function emptyMeasure({ scope, checks, scoped, texts, unmeasuredTexts, controls, marks, unmeasuredMarks, colours, unmeasuredColours = 0 }) {
  if (scoped === 0) return [`nothing matches ${scope}`]
  const problems = []
  if (checks.includes('contrast')) {
    if (texts - unmeasuredTexts <= 0) problems.push(`no text under ${scope} could be measured for contrast (${texts} found, ${unmeasuredTexts} unmeasured)`)
    if (marks !== undefined && marks - unmeasuredMarks <= 0) problems.push(`no mark could be measured for contrast (${marks} found, ${unmeasuredMarks} unmeasured)`)
  }
  if (checks.includes('colours') && colours !== undefined && colours - unmeasuredColours <= 0) {
    problems.push(`no colour under ${scope} could be read (${colours} found, ${unmeasuredColours} unmeasured)`)
  }
  if (checks.includes('overlap') && controls === 0) problems.push(`no control under ${scope} to check for overlap`)
  return problems
}

/**
 * Each theme's palette from the token file: the file is read and parsed on the first call only, and each theme's
 * palette is made once, so every call for one theme returns the same object. A missing or bad file, or one that
 * lacks a family's token, throws on the call that needs it.
 */
export function paletteReader(file) {
  let look = null
  const palettes = new Map()
  return (theme) => {
    if (!palettes.has(theme)) {
      if (look === null) look = JSON.parse(readFileSync(file, 'utf8'))
      palettes.set(theme, paletteOf(look, theme))
    }
    return palettes.get(theme)
  }
}

/** The report: each combination with its steps, the unmeasured samples lifted out with their combination id. */
export function reportOf(results, { commit, runRoot, pids, cleanup = [] }) {
  const unmeasured = []
  const lift = (step, top, combo) => {
    const { unmeasured: samples, during, ...rest } = step
    for (const sample of samples ?? []) unmeasured.push({ combo, step: top, ...sample })
    return during === undefined ? rest : { ...rest, during: during.map((d) => lift(d, top, combo)) }
  }
  const combos = results.map((r) => {
    const steps = r.steps.map((s) => lift(s, s.index, r.id))
    const ok = r.error === undefined && steps.length > 0 && steps.every(stepPassed)
    return { id: r.id, ok, gutter: r.gutter, steps, ...(r.error === undefined ? {} : { error: r.error }) }
  })
  return { tool: 'look-proof', commit, runRoot, ok: combos.length > 0 && combos.every((c) => c.ok), combos, unmeasured, pids, cleanup }
}

// Page functions, sent as `(${fn})(window, ...args)`: no outer names.

// -1 unless this document ran this combination's start-up source: after Page.reload, Runtime.evaluate can still
// reach the previous document, whose recorder (from an earlier combination) has already polled
export const pollsIn = (win, marker) => (win[marker] === true && win.__lookProof ? win.__lookProof.polls : -1)
const twoFrames = (win) => new Promise((done) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => done(true))))
const gutterOf = (win) => win.innerWidth - win.document.documentElement.clientWidth
// the document stops answering as this combination's, so only the one a reload brings can end firstPaint
const unmark = (win, marker) => { win[marker] = false }
const blurIn = (win) => {
  const el = win.document.activeElement
  if (el && el !== win.document.body && typeof el.blur === 'function') el.blur()
}
const textOf = (win, selector) => {
  const el = win.document.querySelector(selector)
  if (!el) return null
  return String(el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()
}
const countOf = (win, selector) => win.document.querySelectorAll(selector).length
const pageFit = (win) => {
  const el = win.document.scrollingElement ?? win.document.documentElement
  return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
}
// The scroller of the first match of `selector`: the element or its nearest ancestor below body whose computed
// overflow-y is auto or scroll and that has more to scroll, else the page. It marks the scroller (clearing older
// marks; the page is marked on its scrolling element), names it as pathOf names a control, or `document`, and aims
// at the centre of the match's part inside the window, as aimHover takes `hit`, with no scrollIntoView. Null when
// nothing matches; `aim` is null when no part of the match is inside the window.
const aimScroll = (win, selector) => {
  const doc = win.document
  for (const old of doc.querySelectorAll('[data-look-proof-scroll]')) old.removeAttribute('data-look-proof-scroll')
  const el = doc.querySelector(selector)
  if (!el) return null
  let box = null
  for (let e = el; e && e !== doc.body && e !== doc.documentElement; e = e.parentElement) {
    if (/^(auto|scroll)$/.test(win.getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) {
      box = e
      break
    }
  }
  const segment = (e) => {
    const raw = e.className && typeof e.className === 'object' ? e.className.baseVal : e.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + classes.map((c) => '.' + c).join('')
  }
  let scroller = 'document'
  if (box !== null) {
    const parts = []
    for (let e = box; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    scroller = parts.join(' > ')
  }
  const marked = box ?? doc.scrollingElement ?? doc.documentElement
  marked.setAttribute('data-look-proof-scroll', '')
  const r = el.getBoundingClientRect()
  const left = Math.max(r.left, 0)
  const top = Math.max(r.top, 0)
  const right = Math.min(r.right, win.innerWidth)
  const bottom = Math.min(r.bottom, win.innerHeight)
  if (!(right > left && bottom > top)) return { aim: null, scroller, top: marked.scrollTop }
  const x = (left + right) / 2
  const y = (top + bottom) / 2
  const hit = doc.elementFromPoint(x, y)
  return { aim: { x, y, hit: Boolean(hit) && (hit === el || el.contains(hit)) }, scroller, top: marked.scrollTop }
}
// the marked scroller's scrollTop; null when the mark is gone (the page built the scroller again, or left)
const scrollTopNow = (win) => {
  const marked = win.document.querySelector('[data-look-proof-scroll]')
  return marked ? marked.scrollTop : null
}

/**
 * What every new document in the tab runs first. On the viewer's origin only, and once per tab (a
 * sessionStorage marker), it clears localStorage, sets the theme, calm motion, then the case's own storage;
 * then it stamps the marker on each document, so pollsIn knows the document is this combination's, and
 * installs the press recorder in each document, once. `desk`, when given, is source that runs first in each
 * document on the origin (deskBridge, for studio's page; launchBridge after it, in a view a case asks it for).
 */
export function startSource({ origin, theme, storage, marker, desk }) {
  return `(() => {
  if (location.origin !== ${JSON.stringify(origin)}) return
${desk ? `  ${desk}
` : ''}  if (sessionStorage.getItem(${JSON.stringify(marker)}) === null) {
    sessionStorage.setItem(${JSON.stringify(marker)}, '1')
    localStorage.clear()
    localStorage.setItem('agent-inbox-theme', ${JSON.stringify(theme)})
    localStorage.setItem('agent-inbox-motion', 'calm')
    for (const [key, value] of Object.entries(${JSON.stringify(storage ?? {})})) localStorage.setItem(key, value)
  }
  window[${JSON.stringify(marker)}] = true
  if (!window.__lookProof) (${installRecorder.toString()})(window)
})()`
}

/**
 * What a page case's tab runs first in each new document: on the case's own file only (`url`), it runs `desk`
 * (offlineBridge), stamps the marker, so pageReadyIn knows the document is this combination's, and installs the
 * press recorder, once. The page's theme comes from the emulated prefers-color-scheme, not from storage.
 */
export function pageSource({ url, marker, desk }) {
  return `(() => {
  if (location.href !== ${JSON.stringify(url)}) return
  ${desk}
  window[${JSON.stringify(marker)}] = true
  if (!window.__lookProof) (${installRecorder.toString()})(window)
})()`
}

// a page case's document is ready once it ran this combination's start-up source and has loaded
export const pageReadyIn = (win, marker) => win[marker] === true && win.document.readyState === 'complete'

/**
 * Waits until a page case's document (`marker`) has loaded, then two frames; throws after PAGE_LOAD_MS. As the
 * first document loads, a protocol error from Runtime.evaluate counts as not yet, as in pollsReach; a closed
 * connection still throws.
 */
async function pageLoads(page, marker) {
  const deadline = Date.now() + PAGE_LOAD_MS
  for (;;) {
    const ready = await page.evaluate(pageReadyIn, marker).catch((error) => {
      if (message(error).startsWith('Runtime.evaluate: ')) return false
      throw error
    })
    if (ready) break
    if (Date.now() > deadline) throw new Error(`the page did not load within ${PAGE_LOAD_MS / 1000} s`)
    await delay(POLL_STEP_MS)
  }
  await page.evaluate(twoFrames)
}

/**
 * Waits until this combination's document (`marker`) has started `target` polls; false when `deadline`
 * passes first. Then two frames. With `settling`, as a document loads or reloads, a protocol error from
 * Runtime.evaluate (the old document going away under it) counts as not yet; a closed connection still throws.
 */
async function pollsReach(page, marker, target, deadline, { settling = false } = {}) {
  for (;;) {
    const polls = await page.evaluate(pollsIn, marker).catch((error) => {
      if (settling && message(error).startsWith('Runtime.evaluate: ')) return -1
      throw error
    })
    if (polls >= target) break
    if (Date.now() > deadline) return false
    await delay(POLL_STEP_MS)
  }
  await page.evaluate(twoFrames)
  return true
}

/**
 * Waits for the page's first round to end, then two frames: the second read of /api/items has started, and
 * `load()` (public/app.js) starts it only once round 1 has ended, painted unless it failed. The first read has
 * `firstMs` and the second `roundMs` more. Null when both started; else the problem that names the one that did not.
 * A page that reloads in its first round is a new document, which must reach its own second read in the same time.
 */
export async function firstPaint(page, marker, firstMs = FIRST_POLL_LIMIT_MS, roundMs = FIRST_ROUND_LIMIT_MS) {
  if (!(await pollsReach(page, marker, 1, Date.now() + firstMs, { settling: true }))) return `the page did not poll within ${firstMs / 1000} s`
  if (!(await pollsReach(page, marker, 2, Date.now() + roundMs, { settling: true }))) return `the page's first round did not end within ${roundMs / 1000} s`
  return null
}

const pollLimit = (n) => POLL_MS * (n + 2) + 5_000

async function pollsNow(page, marker) {
  const polls = await page.evaluate(pollsIn, marker)
  if (polls < 0) throw new Error('the press recorder is not installed in the page')
  return polls
}

/** The first failure in a list of step results, for the one line a combination prints. */
function firstProblem(steps) {
  for (const s of steps) {
    if (s.ok) continue
    const inner = s.during ? firstProblem(s.during) : null
    return `step ${s.index} ${s.do}: ${s.problems[0] ?? inner ?? 'failed'}`
  }
  return null
}

/** The step handlers by `do`; exported for the tests, which give each a stand-in page and context. */
export const STEPS = {
  async press(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const { ok: _ok, ...r } = await pressStep(ctx.page, selector)
    // a press ends with the pointer back at its rest point, so nothing is hovered any more
    ctx.hovering = null
    return { selector, ...r }
  },
  async scroll(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const r = await scrollStep(ctx.page, selector, step.dy)
    // a scroll ends with the pointer back at its rest point, once its reads have settled, as a press does
    ctx.hovering = null
    return { selector, dy: step.dy, scroller: r.scroller, before: r.before, after: r.after, hit: r.hit, problems: r.problems }
  },
  async hover(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const { ok: _ok, ...r } = await hoverStep(ctx.page, selector)
    // the pointer moved whenever there was a point to move to, covered or not
    if (!r.problems[0]?.startsWith('nothing to hover at')) ctx.hovering = selector
    return { selector, hit: r.hit, hovered: r.hovered, problems: r.problems }
  },
  async reload(step, ctx) {
    await ctx.page.evaluate(unmark, ctx.marker)
    await ctx.page.send('Page.reload')
    ctx.hovering = null
    const problem = await firstPaint(ctx.page, ctx.marker)
    return { problems: problem === null ? [] : [problem] }
  },
  async key(step, ctx) {
    await ctx.page.key({ key: step.key, meta: step.meta, ctrl: step.ctrl, shift: step.shift })
    return { problems: [] }
  },
  async type(step, ctx) {
    await ctx.page.type(fill(step.text, ctx.refs))
    return { problems: [] }
  },
  async blur(_step, ctx) {
    await ctx.page.evaluate(blurIn)
    return { problems: [] }
  },
  async wait(step, ctx) {
    const limit = pollLimit(step.polls)
    const reached = await pollsReach(ctx.page, ctx.marker, (await pollsNow(ctx.page, ctx.marker)) + step.polls + 1, Date.now() + limit)
    return { problems: reached ? [] : [`the page did not poll ${step.polls} times within ${limit} ms`] }
  },
  async picture(step, ctx) {
    const file = join(ctx.out, `${ctx.combo.id}-${step.name}.png`)
    if (!step.vision) {
      await ctx.page.picture(file)
      return { problems: [], file }
    }
    // the emulated vision is the page's until changed, so it ends here whatever the capture does
    await ctx.page.vision(step.vision)
    try {
      await ctx.page.picture(file)
    } finally {
      await ctx.page.vision('none')
    }
    return { problems: [], file }
  },
  async measure(step, ctx) {
    const { page, combo } = ctx
    const scope = fill(step.scope, ctx.refs)
    const checks = combo.forced ? clipAndOverlap(step.checks) : step.checks
    const exceptions = combo.case.exceptions ?? {}
    const scoped = await page.evaluate(countOf, scope)
    const texts = await page.evaluate(collectTexts, scope, exceptions.contrast ?? [])
    const controls = await page.evaluate(collectControls, scope, exceptions.overlap ?? [])
    const clips = await page.evaluate(collectClips, scope, exceptions.clip ?? [])
    const problems = []
    const failures = {}
    const unmeasured = []
    const counts = { texts: texts.length, controls: controls.length, clips: clips.length }
    const empty = { scope, checks, scoped, texts: texts.length, unmeasuredTexts: 0, controls: controls.length }
    // marks and pairs are read at rest (P6): after a hover the pointer is still on its element, which may restyle a mark
    const atRest = ctx.hovering === null
    const pairProblems = []
    // ruling C106: each boxed mark's matches, how many of them were measured and their widths
    const boxProblems = []
    let boxed
    if (step.boxed?.length && checks.includes('contrast')) {
      if (!atRest) boxProblems.push(`boxed marks were not read: the pointer is on ${ctx.hovering}`)
      else {
        boxed = []
        for (const selector of step.boxed) {
          const widths = await page.evaluate(drawnOf, selector)
          const found = widths.length
          const measured = (await page.evaluate(collectMarks, [selector])).length
          boxed.push({ selector, found, measured, widths })
          if (measured < found) boxProblems.push(`mark ${selector}: ${measured} of ${found} measured; a mark with no box is not measured`)
        }
      }
    }
    if (checks.includes('contrast')) {
      const text = contrastFailures(texts)
      failures.contrast = text.failures
      unmeasured.push(...text.unmeasured)
      empty.unmeasuredTexts = text.unmeasured.length
      for (const f of text.failures) problems.push(`contrast ${f.ratio} to 1 for "${f.text}" at ${f.path}`)
      if (atRest && combo.case.marks?.length) {
        const samples = await page.evaluate(collectMarks, combo.case.marks)
        const marks = markFailures(samples)
        counts.marks = samples.length
        failures.marks = marks.failures
        unmeasured.push(...marks.unmeasured)
        empty.marks = samples.length
        empty.unmeasuredMarks = marks.unmeasured.length
        for (const f of marks.failures) problems.push(`mark contrast ${f.ratio} to 1 at ${f.path}`)
      }
    }
    if (checks.includes('colours')) {
      const allow = combo.case.allow ?? {}
      const allowSelectors = [...new Set(Object.values(allow).flat())]
      const samples = await page.evaluate(collectColours, scope, allowSelectors, exceptions.colours ?? [])
      // a token file that cannot be read throws here, which ends the combination with its message
      const colours = offMeaning(samples, allow, ctx.palette(combo.theme))
      counts.colours = samples.length
      failures.colours = colours.failures
      unmeasured.push(...colours.unmeasured)
      empty.colours = samples.length
      empty.unmeasuredColours = colours.unmeasured.length
      for (const f of colours.failures) problems.push(`colour ${f.colour} at ${f.path} (${f.properties.join(', ')})`)
    }
    if (checks.includes('cvd') && atRest) {
      const rows = []
      for (const [i, pair] of (combo.case.pairs ?? []).entries()) {
        const a = fill(pair.a, ctx.refs)
        const b = fill(pair.b, ctx.refs)
        const colours = []
        for (const selector of [a, b]) {
          const [first] = await page.evaluate(collectMarks, [selector])
          const colour = first ? cvdColour(first) : null
          if (!first) pairProblems.push(`cvd pair ${i + 1}: nothing matches ${selector}`)
          else if (!colour) pairProblems.push(`cvd pair ${i + 1}: cannot read the colour of ${selector}`)
          colours.push(colour)
        }
        if (colours[0] && colours[1]) rows.push({ a, b, normal: pair.normal, simulated: pair.simulated, colourA: colours[0], colourB: colours[1] })
      }
      const named = (exceptions.cvd ?? []).map((e) => ({ ...e, a: fill(e.a, ctx.refs), b: fill(e.b, ctx.refs) }))
      counts.pairs = rows.length
      failures.cvd = pairsTooClose(rows, named, combo.theme)
      for (const f of failures.cvd) problems.push(`cvd ${f.a} and ${f.b} ${f.distance} ${f.vision}, under ${f.target}`)
    }
    // the step's own problems come first, then one per failure: contrast, marks, colours, cvd, overlap, clip
    problems.unshift(...boxProblems, ...emptyMeasure(empty), ...pairProblems)
    if (checks.includes('overlap')) {
      failures.overlap = overlappingPairs(controls)
      for (const p of failures.overlap) problems.push(`${p.a} overlaps ${p.b} by ${round(p.width)} x ${round(p.height)} px`)
    }
    if (checks.includes('clip')) {
      failures.clip = clippedText(clips)
      for (const c of failures.clip) problems.push(`${c.path} is clipped (${c.axes.join(' and ')})`)
    }
    return { problems, scope, atRest, ...counts, ...(boxed ? { boxed } : {}), failures, unmeasured }
  },
  async still(step, ctx) {
    const { page } = ctx
    const selectors = step.selectors.map((s) => fill(s, ctx.refs))
    const problems = []
    const records = [{ at: 'before', boxes: await page.evaluate(boxesOf, selectors) }]
    for (const selector of selectors) if (records[0].boxes[selector] === null) problems.push(`nothing matches ${selector} before the hold`)
    const during = await runSteps(step.during, ctx)
    records.push({ at: 'after during', boxes: await page.evaluate(boxesOf, selectors) })
    const limit = pollLimit(step.polls)
    const deadline = Date.now() + limit
    const base = await pollsNow(page, ctx.marker)
    for (let k = 1; k <= step.polls; k++) {
      if (!(await pollsReach(page, ctx.marker, base + k + 1, deadline))) {
        problems.push(`the page did not poll ${step.polls} times within ${limit} ms`)
        break
      }
      records.push({ at: `poll ${k}`, boxes: await page.evaluate(boxesOf, selectors) })
    }
    const moved = records.slice(1).flatMap((r) => movedBoxes(records[0].boxes, r.boxes).map((m) => ({ at: r.at, ...m })))
    for (const m of moved) problems.push(`${m.selector} moved (${m.at})`)
    for (const d of during) if (!stepPassed(d)) problems.push(`during step ${d.index} (${d.do}) failed`)
    return { problems, selectors, boxes: records, moved, during }
  },
  async see(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const text = await ctx.page.evaluate(textOf, selector)
    if (text === null) return { problems: [`nothing matches ${selector}`], selector }
    if (step.text === undefined) return { problems: [], selector }
    const want = fill(step.text, ctx.refs)
    const ok = step.exact ? text === want : text.includes(want)
    return { problems: ok ? [] : [`${selector} reads "${text.slice(0, 120)}", which ${step.exact ? 'is not' : 'does not contain'} "${want}"`], selector, text }
  },
  async gone(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const count = await ctx.page.evaluate(countOf, selector)
    return { problems: count === 0 ? [] : [`${selector} is still there`], selector }
  },
  async count(step, ctx) {
    const selector = fill(step.selector, ctx.refs)
    const count = await ctx.page.evaluate(countOf, selector)
    return { problems: count === step.equals ? [] : [`${count} match ${selector}, not ${step.equals}`], selector, count }
  },
  async writes(step, ctx) {
    // hands over what the page sent since the last writes step, and starts the record again
    const { writes, inputs } = await ctx.page.evaluate(takeWrites)
    const timed = timeWrites(writes, inputs)
    return { problems: writesProblems(timed, step.equals), count: timed.length, inputs: inputs.length, writes: timed }
  },
  async fit(_step, ctx) {
    const { page, combo } = ctx
    const inset = combo.view === 'this-mac' ? 0 : HUB_INSET
    const read = async () => {
      const r = await page.evaluate(pageFit)
      return { problems: fitProblems({ ...r, inset }), ...r, inset }
    }
    if (inset === 0) return read()
    // the app shows a remote page under its hub strip: the window is that much shorter, then given back whatever the read does
    await page.size(combo.width, combo.height - inset)
    try {
      await page.evaluate(twoFrames)
      return await read()
    } finally {
      await page.size(combo.width, combo.height)
      await page.evaluate(twoFrames)
    }
  },
  // the strip's items, count and "+N working" against the page's own routes (release 5, P2); a problem is not a
  // finding, so otherProblems reports it
  async readback(step, ctx) {
    // each mode has its own default selector (readback.mjs)
    return readback(ctx.page, step.mode, step.selector === undefined ? undefined : fill(step.selector, ctx.refs))
  },
  async seed(step, ctx) {
    const { do: _do, views: _views, sizes: _sizes, ...op } = step
    await ctx.seeder.apply(op)
    return { problems: [] }
  },
}

/** Runs steps in order; a step that throws ends the combination. Indexes are 1-based. */
async function runSteps(steps, ctx) {
  const out = []
  for (const [i, step] of steps.entries()) {
    const { problems, ...measured } = await STEPS[step.do](step, ctx)
    out.push({ index: i + 1, do: step.do, ok: problems.length === 0, problems, ...measured })
  }
  return out
}

function commitOf() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO,
      env: { PATH: process.env.PATH ?? '' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return 'unknown'
  }
}

/**
 * studio's remote.json, beside its store (src/viewer-remote.ts remoteDir), mode 0600 as the app requires; written
 * before its viewer starts, after the guard has accepted the environment that names the store.
 */
function writeRemoteSetting(env, setting, guard) {
  assertSafe(guard())
  const file = join(dirname(env.AGENT_INBOX_DB), 'remote.json')
  writeFileSync(file, `${JSON.stringify(setting, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  chmodSync(file, 0o600)
}

/**
 * studio's version, once its remote entry answers /api/version through the proxy, as the page will ask it. An
 * answer without a string `current` throws, so the page's bridge is never given an empty version.
 */
export async function hubVersion(proxyPort) {
  const problem = checkPort(proxyPort)
  if (problem) throw new UnsafeRunError(`studio's version cannot be asked for: ${problem}`)
  const deadline = Date.now() + HUB_READY_MS
  let last = 'no answer'
  for (;;) {
    let answer = null
    try {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/api/version`, { signal: AbortSignal.timeout(1_000) })
      if (response.ok) answer = { body: await response.json().catch(() => null) }
      else last = `${response.status}`
    } catch (error) {
      last = message(error)
    }
    if (answer !== null) {
      if (typeof answer.body?.current === 'string') return answer.body.current
      throw new Error(`studio's remote entry answered /api/version through the proxy without a version: no string "current" in its answer`)
    }
    if (Date.now() > deadline) throw new Error(`studio's remote entry did not answer /api/version through the proxy within ${HUB_READY_MS / 1000} s (${last})`)
    await delay(HUB_STEP_MS)
  }
}

async function devtoolsJson(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`DevTools ${path} answered ${response.status}`)
  return response.json()
}

/** The seed ops a case runs, in order: its seed list, then each seed step, one inside a still step's `during` too. */
function seedOpsIn(c) {
  const inSteps = (steps) => steps.flatMap((s) => [...(s.do === 'seed' ? [s.op] : []), ...(s.do === 'still' ? inSteps(s.during) : [])])
  return [...c.seed.map((op) => op.op), ...inSteps(c.steps)]
}

/** Runs every combination of every case; returns the report it wrote. */
async function runProof(o, log) {
  const expanded = o.cases.map((file) => loadCase(file)).flatMap((c) => expandCase(c, { views: o.views, themes: o.themes, sizes: o.sizes }))
  const combos = o.forced ? expanded.map(forcedTwin) : expanded
  if (combos.length === 0) throw new Error('no combination to run')
  // a combination's id names its folder and its pictures, so two with one id would overwrite each other
  const ids = new Set()
  for (const { id } of combos) {
    if (ids.has(id)) {
      throw new Error(`two combinations have the id ${id}, so they would share one folder and overwrite each other's pictures: `
        + 'give each case its own name, and each --case, --view, --theme and --size once')
    }
    ids.add(id)
  }
  const attach = o.mode === 'attach'
  // attach mode drives the app's own page; a page case's other-mac view and two or more combinations would
  // otherwise meet a later refusal first
  const pageCase = combos.find((c) => c.case.page !== undefined)
  if (attach && pageCase) throw new Error(`attach mode drives the app's own page, not the page case ${pageCase.case.name}`)
  // a close or a pick writes to the viewer before confirmSeeded has checked that it reads --db, and a mesh op writes a
  // mesh folder in the run folder, which the app's own viewer never reads; a seed step counts too, one in a still
  // step's during as well
  if (attach) {
    for (const c of new Set(combos.map((x) => x.case))) {
      const refused = seedOpsIn(c).find((op) => op === 'close' || op === 'mesh' || op === 'pick' || op === 'icons')
      if (refused !== undefined) {
        throw new Error(`attach mode runs no close, pick, icons or mesh op, and ${c.name} seeds ${refused}: `
          + 'a close, a pick or an icons read writes to the viewer before the tool has confirmed that it reads --db, and a mesh op writes a mesh folder the app never reads')
      }
    }
  }
  // the app's store is seeded once, so a second combination would meet the first one's asks
  if (attach && combos.length !== 1) {
    throw new Error(`attach mode runs one combination on one fresh store, not ${combos.length}: `
      + 'pick one --theme and one --size (and one case and view), and start the app on a new database for each run')
  }
  if (attach && combos[0].view !== 'this-mac') {
    throw new Error(`attach mode drives this Mac's own page, so it runs only --view this-mac, not ${combos[0].view}`)
  }
  // confirmSeeded checks the viewer by the asks this run seeds, so a case without one would confirm nothing
  if (attach && !combos[0].case.seed.some((op) => op.op === 'flag')) {
    throw new UnsafeRunError(`attach mode needs a case that seeds at least one ask (a flag op), and ${combos[0].case.name} seeds none: `
      + 'without one it cannot confirm the viewer reads --db')
  }
  // a page case opens a file of the repository, so it is refused before anything starts when there is none
  for (const page of new Set(combos.flatMap((c) => (c.case.page === undefined ? [] : [c.case.page])))) {
    const file = resolve(REPO, page)
    if (!isFile(file) || !within(resolvedPath(file), resolvedPath(REPO))) throw new Error(`the page ${page} is not a file in the repository`)
  }
  const forbidden = forbiddenRoots()
  if (attach) assertSafe(checkAttach({ db: o.db, viewerPort: o.viewerPort, devtoolsPort: o.attach, forbidden }))
  // refused before any folder or process is made
  assertSafe(checkOutside(o.out, forbidden, '--out'))
  const runRoot = makeRun(forbidden)
  // the ports open now, and every port the run has used: a combination's ports leave `taken` once they are closed
  const taken = new Set()
  const used = new Set()
  const pids = []
  // each recorded pid the clean-up found alive with another command and left alone, said on stderr and kept for the report
  const cleanup = []
  const report = (text) => {
    cleanup.push(text)
    reportToStderr(text)
  }
  const ownerToken = randomBytes(16).toString('hex')
  const out = outDirOf(o)
  mkdirSync(out, { recursive: true })

  const { track, stopAll } = makeStopper()
  const onSignal = (signal) => {
    stopAll().finally(() => {
      process.stderr.write(`look-proof: stopped by ${signal}\nrun folder: ${runRoot}\n`)
      process.exit(1)
    })
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  runningRun = { stopAll, runRoot }

  const results = []
  try {
    let devtoolsPort = o.attach
    if (!attach) {
      devtoolsPort = await pickPort(portIsFree, taken, used)
      // tracked as soon as it is recorded, so a signal or a crash while it starts stops it
      const chrome = await startChrome({ chrome: o.chrome, port: devtoolsPort, runRoot, forbidden, report, track: (child) => track(() => child.stop()) })
      pids.push(chrome.pid)
    }
    const missing = missingMethods(await devtoolsJson(devtoolsPort, '/json/protocol'), USED_METHODS)
    if (missing.length > 0) throw new Error(`the browser lacks ${missing.join(', ')}`)

    let previous = null
    // the design's colour families by theme, for every combination's colours check
    const palette = paletteReader(join(REPO, 'design', 'look-tokens.json'))
    for (const combo of combos) {
      const result = { id: combo.id, gutter: null, steps: [] }
      results.push(result)
      let viewerStop = null
      let proxyStop = null
      let seederStop = null
      let seeder = null
      // the ports this combination picked, freed once its processes have stopped
      const ports = []
      const pick = async () => {
        const port = await pickPort(portIsFree, taken, used)
        ports.push(port)
        return port
      }
      try {
        // a page case opens one file of the repository: no store, no viewer, no proxy, no seeder, no folder
        const pageFile = combo.case.page === undefined ? null : resolve(REPO, combo.case.page)
        let origin = null
        let desk
        if (pageFile === null) {
          let viewerPort
          let env
          let guard
          // studio's page goes through its remote entry and the proxy in front of it
          let proxyPort = null
          if (attach) {
            viewerPort = o.viewerPort
            env = childEnv({ runRoot, combo: combo.id, mac: 'laptop', port: viewerPort, ownerToken, db: o.db })
            guard = () => checkAttach({ db: o.db, viewerPort, devtoolsPort, forbidden })
          } else {
            const mac = combo.view === 'this-mac' ? 'laptop' : 'studio'
            viewerPort = await pick()
            // the combination's own folder holds its store, HOME, mesh folder and runtime root, so each starts empty
            env = childEnv({ runRoot, combo: combo.id, mac, port: viewerPort, ownerToken })
            guard = () => checkRun(env, { runRoot, forbidden })
            mkdirSync(dirname(env.AGENT_INBOX_DB), { recursive: true })
            let who = null
            let remotePort = null
            if (mac === 'studio') {
              remotePort = await pick()
              proxyPort = await pick()
              const ownerSecret = newSecret()
              const guestSecret = newSecret()
              writeRemoteSetting(env, remoteSetting({ viewerPort, port: remotePort, ownerSecret, guestSecret, taken }), guard)
              who = combo.view === 'guest' ? { login: HUB.guestLogin, secret: guestSecret } : { login: HUB.login, secret: ownerSecret }
            }
            const viewer = await startViewer({ repo: REPO, runRoot, env, forbidden, report, track: (child) => { viewerStop = track(() => child.stop()) } })
            pids.push(viewer.pid)
            if (who !== null) {
              const proxy = await startHeaderProxy({ listenPort: proxyPort, targetPort: remotePort, who, taken })
              proxyStop = track(() => proxy.close())
            }
          }
          seeder = createSeeder({ repo: REPO, runRoot, env, guard, viewerPort, report })
          seederStop = track(() => seeder.close())
          for (const op of combo.case.seed) await seeder.apply(op)
          // the app's viewer must read the store this run seeded, not another one
          if (attach) await confirmSeeded(viewerPort, Object.values(seeder.refs))

          origin = `http://127.0.0.1:${proxyPort ?? viewerPort}`
          // a hub page's desk bridge, and the stand-in launch bridge only in a view the case lists (P1); attach
          // mode drives the app's own page, whose bridges are its own
          const hubDesk = proxyPort === null ? undefined : deskBridge(await hubVersion(proxyPort))
          desk = attach ? hubDesk : bridgeSource(combo.case, combo.view, hubDesk)
        }
        let page
        if (attach) {
          const target = pickViewerPage(await devtoolsJson(devtoolsPort, '/json/list'), o.viewerPort)
          if (!target) throw new UnsafeRunError(`no page on ${origin} to attach to`)
          page = await attachPage(target)
        } else {
          page = await openPage(devtoolsPort)
          if (previous === null) await closeStartTabs(devtoolsPort, page.id)
        }
        if (previous !== null) await (attach ? previous.detach() : previous.close().catch(() => {}))
        previous = page

        await page.send('Page.enable')
        await page.send('Runtime.enable')
        await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
        await page.size(combo.width, combo.height)
        await emulateMedia(page, combo)
        const marker = `look-proof-${randomBytes(6).toString('hex')}`
        if (pageFile !== null) {
          const url = pathToFileURL(pageFile).href
          await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageSource({ url, marker, desk: offlineBridge() }) })
          const navigated = await page.send('Page.navigate', { url })
          if (navigated.errorText) throw new Error(`the page did not open: ${navigated.errorText}`)
          await pageLoads(page, marker)
        } else {
          await page.send('Page.addScriptToEvaluateOnNewDocument', {
            source: startSource({ origin, theme: combo.theme, storage: combo.case.storage, marker, desk }),
          })
          if (attach) {
            await page.send('Page.reload')
          } else {
            const navigated = await page.send('Page.navigate', { url: `${origin}/` })
            if (navigated.errorText) throw new Error(`the page did not open: ${navigated.errorText}`)
          }
          const unpainted = await firstPaint(page, marker)
          if (unpainted !== null) throw new Error(unpainted)
        }
        result.gutter = await page.evaluate(gutterOf)
        const ctx = { page, marker, combo, refs: seeder === null ? {} : seeder.refs, seeder, out, hovering: null, palette }
        result.steps = await runSteps(stepsFor(combo.case, combo.view, `${combo.width}x${combo.height}`), ctx)
      } catch (error) {
        if (error instanceof UnsafeRunError) throw error
        result.error = message(error)
      } finally {
        const stops = []
        if (seederStop) stops.push(seederStop().catch((error) => `the seeder did not close: ${message(error)}`))
        if (proxyStop) stops.push(proxyStop().catch((error) => `the proxy did not close: ${message(error)}`))
        if (viewerStop) stops.push(viewerStop().catch((error) => `the viewer did not stop: ${message(error)}`))
        const failed = (await Promise.all(stops)).filter((s) => typeof s === 'string')
        if (failed.length > 0) result.error = [result.error, ...failed].filter(Boolean).join('; ')
        if (seeder) pids.push(...seeder.pids)
        // a port still open stays taken, so no later combination is given it
        await releasePorts(ports, taken, portIsFree)
      }
      const one = reportOf([result], { commit: '', runRoot, pids: [] })
      const [line] = one.combos
      log(`${combo.id}: ${line.ok ? 'passed' : `failed: ${result.error ?? firstProblem(line.steps)}`} (${one.unmeasured.length} unmeasured)`)
    }
    if (previous !== null) {
      if (attach) previous.detach()
      else await previous.close().catch(() => {})
    }
  } finally {
    await stopAll()
    runningRun = null
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    log(`run folder: ${runRoot}`)
  }
  const finished = reportOf(results, { commit: commitOf(), runRoot, pids, cleanup })
  const file = join(out, 'report.json')
  writeFileSync(file, `${JSON.stringify(finished, null, 2)}\n`)
  log(`report: ${file}`)
  return finished
}

/** The `surfaces` command: prints the list of tests per surface, or with `--write` writes it into the design folder. */
export function surfacesCommand(argv, print = (text) => process.stdout.write(text)) {
  const { positionals, values } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: { write: { type: 'boolean' } } })
  if (positionals.length !== 1 || positionals[0] !== 'surfaces') throw new Error('usage: proof.mjs surfaces [--write]')
  const markdown = surfacesMarkdown(REPO)
  if (values.write) {
    mkdirSync(dirname(OUTPUT_FILE), { recursive: true })
    writeFileSync(OUTPUT_FILE, markdown)
    print(`wrote ${OUTPUT_FILE}\n`)
  } else print(markdown)
}

export async function main(argv) {
  try {
    if (argv[0] === 'surfaces') {
      surfacesCommand(argv)
      return
    }
    guardProcess()
    const options = parseRunArgs(argv)
    const report = await runProof(options, (line) => process.stdout.write(`${line}\n`))
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    process.stderr.write(`look-proof: ${message(error)}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}
