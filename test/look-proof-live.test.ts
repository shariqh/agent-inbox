// test/look-proof-live.test.ts: the proof tool (scripts/look-proof/) against a real headless Chrome. The first
// test runs the command on today's Home in both themes and both sizes; the other two prove, on small pages,
// that a press on a button rebuilt under the pointer is reported as not landed and that two overlapping
// buttons are reported as a pair. Off unless AGENT_INBOX_LOOK_PROOF=1 (`npm run test:look-proof`) and Chrome
// is at its default path, so CI runs only the fast look-proof tests.
//
// The command runs with TMPDIR set to a scratch folder, so its run folder (stores, Chrome's profile,
// pids.json) lies inside it and afterEach removes it; the tool itself deletes nothing.
//
// Today's app fails some of the Home case's checks. TODAY lists each one exactly, so this test passes on
// today's app and fails on any new, changed or fixed finding: when release 1 fixes one, it comes off the
// list (scripts/look-proof/README.md lists the same ones). No check is loosened and the case has no exception.
import { execFile, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openPage, type Page } from '../scripts/look-proof/cdp.mjs'
import { pickPort, portIsFree, startChrome, type Started } from '../scripts/look-proof/env.mjs'
import { collectControls, installRecorder, overlappingPairs } from '../scripts/look-proof/measure.mjs'
import { pressStep, type Report, type StepResult } from '../scripts/look-proof/proof.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const COMBO_MS = 120_000
const CASE = JSON.parse(readFileSync(join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json'), 'utf8')) as {
  steps: Array<{ do: string; selectors?: string[] }>
}
// the still step's selectors as the case writes them, so a moved box is named without its random card id
const HELD = CASE.steps.find((s) => s.do === 'still')!.selectors!

// what today's app fails, by combination; each entry is `contrast <ratio> at <path>`, `clip <path>`,
// `overlap <a> and <b>`, `mark <ratio> at <path>` or `moved <selector as the case writes it>`
const BOARD_ID = 'div.lb-row-card > details.card-context > div.meta > span.board-id'
const OUTCOMES = 'section#dashboard.panel > div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes'
const OUTCOME_LIST = 'div.dashboard > div.dashboard-grid > section.dashboard-card.dashboard-outcomes > div.dashboard-outcome-list'
const REPLY = 'div.nrow-card-compose > div.row-answer > div.reply-row > textarea.reply-input'
const GLYPH = 'div.nrow.nrow-row > div.nrow-l1 > div.nrow-primary > button.nrow-glyph'
const PLAN_META = 'div.nrow-card-scroll > div.lb-row-card > details.card-context > div.meta'
const DECLINE = 'div.row-answer > details.disposition-menu > div.disposition-actions > button.disposition-btn.decline'
// the fence and tomatoes rows move up 2.3 px when the soil card opens, and stay there through the polls
const MOVED = [`moved ${HELD[1]}`, `moved ${HELD[2]}`]
const TODAY: Record<string, string[]> = {
  'home-today-this-mac-dark-1440x900': [`contrast 3.2 at ${BOARD_ID}`, `clip ${REPLY}`, `clip ${OUTCOMES}`, `clip ${OUTCOME_LIST}`, ...MOVED],
  'home-today-this-mac-dark-1000x700': [`clip ${OUTCOMES}`, `clip ${OUTCOME_LIST}`, ...MOVED],
  'home-today-this-mac-light-1440x900': [
    `contrast 4.26 at ${GLYPH}`, `contrast 3.86 at ${PLAN_META}`, `contrast 2.62 at ${BOARD_ID}`, `contrast 4.44 at ${DECLINE}`,
    `clip ${REPLY}`, `clip ${OUTCOMES}`, `clip ${OUTCOME_LIST}`, ...MOVED,
  ],
  'home-today-this-mac-light-1000x700': [`contrast 4.26 at ${GLYPH}`, `clip ${OUTCOMES}`, `clip ${OUTCOME_LIST}`, ...MOVED],
}

type Failures = {
  contrast?: Array<{ path: string; ratio: number }>
  clip?: Array<{ path: string }>
  overlap?: Array<{ a: string; b: string }>
  marks?: Array<{ path: string; ratio: number }>
}

/** A combination's measure and still findings in TODAY's terms, sorted, without repeats. */
function findingsOf(steps: StepResult[]): string[] {
  const measure = steps.find((s) => s.do === 'measure')!
  const still = steps.find((s) => s.do === 'still')!
  const failures = measure.failures as Failures
  const selectors = still.selectors as string[]
  const moved = still.moved as Array<{ selector: string }>
  return [...new Set([
    ...(failures.contrast ?? []).map((f) => `contrast ${f.ratio} at ${f.path}`),
    ...(failures.clip ?? []).map((f) => `clip ${f.path}`),
    ...(failures.overlap ?? []).map((f) => `overlap ${f.a} and ${f.b}`),
    ...(failures.marks ?? []).map((f) => `mark ${f.ratio} at ${f.path}`),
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
afterEach(async () => {
  for (const page of pages.splice(0)) await page.close().catch(() => {})
  for (const chrome of started.splice(0)) await chrome.stop()
  removeScratchDirs()
})

// asynchronous, as launch-locale-probe.test.ts runs its command; the environment is only what the tool needs
function runProof(args: string[], tmp: string, ms: number): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: tmp }
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env, timeout: ms }, (error, stdout, stderr) => {
      done({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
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

/** Chrome on a free port with its profile in a scratch folder, and one tab on `html`, loaded. */
async function chromeWith(html: string): Promise<Page> {
  const runRoot = scratchDir('look-proof-live-chrome-')
  mkdirSync(join(runRoot, 'chrome-home'))
  mkdirSync(join(runRoot, 'tmp'))
  const port = await pickPort(portIsFree, new Set())
  started.push(await startChrome({ chrome: CHROME, port, runRoot }))
  const page = await openPage(port, `data:text/html,${encodeURIComponent(html)}`)
  pages.push(page)
  const deadline = Date.now() + 10_000
  for (;;) {
    // the tab can still be on its first empty document, or swapping it, as the data page loads
    const ready = await page.evaluate((win) => win.document.readyState === 'complete' && win.document.querySelector('button') !== null)
      .catch(() => false)
    if (ready) return page
    if (Date.now() > deadline) throw new Error('the data: page did not load within 10 s')
    await new Promise((done) => setTimeout(done, 50))
  }
}

describe.skipIf(off)('look-proof in a real headless Chrome', () => {
  it("proves today's Home on This Mac", async () => {
    const tmp = scratchDir('look-proof-live-')
    const out = scratchDir('look-proof-live-out-')
    const result = await runProof(['run', '--out', out, '--view', 'this-mac'], tmp, 4 * COMBO_MS - 10_000)
    const file = join(out, 'report.json')
    expect(existsSync(file), `${result.stdout}\n${result.stderr}`).toBe(true)
    const report = JSON.parse(readFileSync(file, 'utf8')) as Report

    // everything the tool started is stopped, whether or not the page passed
    expect(report.pids.length).toBeGreaterThanOrEqual(4)
    await waitUntil(() => report.pids.every(gone), `the pids ${report.pids.join(', ')} to be gone`)

    expect(report.combos.map((c) => c.id).sort()).toEqual([
      'home-today-this-mac-dark-1000x700',
      'home-today-this-mac-dark-1440x900',
      'home-today-this-mac-light-1000x700',
      'home-today-this-mac-light-1440x900',
    ])
    expect(report.combos.flatMap((c) => [...(c.error ? [`${c.id}: ${c.error}`] : []), ...otherProblems(c.steps, `${c.id}: `)])).toEqual([])
    expect(Object.fromEntries(report.combos.map((c) => [c.id, findingsOf(c.steps)])))
      .toEqual(Object.fromEntries(Object.entries(TODAY).map(([id, list]) => [id, [...new Set(list)].sort()])))
    // the tool still fails the run while today's findings stand
    const failing = Object.values(TODAY).some((list) => list.length > 0)
    expect(result.status, result.stderr).toBe(failing ? 1 : 0)
    expect(report.ok).toBe(!failing)
    expect(report.unmeasured).toEqual([])

    for (const combo of report.combos) {
      expect(typeof combo.gutter, combo.id).toBe('number')
      const still = combo.steps.find((s) => s.do === 'still')!
      const presses = (still.during ?? []).filter((s) => s.do === 'press')
      expect(presses.map((p) => p.landed), combo.id).toEqual([true, true])
      expect(still.boxes, combo.id).toHaveLength(5)
      const measure = combo.steps.find((s) => s.do === 'measure')!
      expect(measure.texts, combo.id).toBeGreaterThanOrEqual(20)
      expect(measure.controls, combo.id).toBeGreaterThanOrEqual(5)
      expect(combo.steps.find((s) => s.do === 'count')!.ok, combo.id).toBe(true)
    }

    const pictures = readdirSync(out).filter((name) => name.endsWith('.png'))
    expect(pictures).toHaveLength(12)
    for (const name of pictures) expect(startsWithPng(join(out, name)), name).toBe(true)
  }, 4 * COMBO_MS)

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
