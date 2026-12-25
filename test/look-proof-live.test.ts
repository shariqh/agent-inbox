// test/look-proof-live.test.ts: the proof tool (scripts/look-proof/) against a real headless Chrome. The first
// test runs the command on today's Home in both themes and both sizes; the other two prove, on small pages,
// that a press on a button rebuilt under the pointer is reported as not landed and that two overlapping
// buttons are reported as a pair. Off unless AGENT_INBOX_LOOK_PROOF=1 (`npm run test:look-proof`) and Chrome
// is at its default path, so CI runs only the fast look-proof tests.
//
// The command runs with TMPDIR set to a scratch folder, so its run folder (stores, Chrome's profile,
// pids.json) lies inside it and afterEach removes it; the tool itself deletes nothing.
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

/** Every problem in a combination's steps, with where it was, so a failure prints what the page did. */
function problemsOf(steps: StepResult[], at = ''): string[] {
  return steps.flatMap((s) => [
    ...s.problems.map((p) => `${at}step ${s.index} ${s.do}: ${p}`),
    ...problemsOf(s.during ?? [], `${at}step ${s.index} during, `),
  ])
}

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
    expect(report.combos.flatMap((c) => [...(c.error ? [`${c.id}: ${c.error}`] : []), ...problemsOf(c.steps, `${c.id}: `)])).toEqual([])
    expect(result.status, result.stderr).toBe(0)
    expect(report.ok).toBe(true)

    for (const combo of report.combos) {
      expect(typeof combo.gutter, combo.id).toBe('number')
      const still = combo.steps.find((s) => s.do === 'still')!
      const presses = (still.during ?? []).filter((s) => s.do === 'press')
      expect(presses.map((p) => p.landed), combo.id).toEqual([true, true])
      expect(still.boxes, combo.id).toHaveLength(5)
      expect(still.moved, combo.id).toEqual([])
      const measure = combo.steps.find((s) => s.do === 'measure')!
      expect(measure.failures, combo.id).toEqual({ overlap: [], clip: [], contrast: [] })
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
