// test/look-proof-cli.test.ts: the proof tool's command (scripts/look-proof/proof.mjs): its arguments and
// their exact errors, run as a real command; the page it attaches to; and the report it writes. No viewer
// or browser starts here: every command run below stops at its arguments.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { basename, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import type { Page } from '../scripts/look-proof/cdp.mjs'
import { UnsafeRunError, pickPort, portIsFree } from '../scripts/look-proof/env.mjs'
import { expandCase, loadCase } from '../scripts/look-proof/cases.mjs'
import { armPress, paletteOf, pressResult, type RGBA } from '../scripts/look-proof/measure.mjs'
import {
  HUB_INSET, STEPS, clipAndOverlap, confirmSeeded, emptyMeasure, emulateMedia, firstPaint, forcedTwin, hubVersion, outDirOf, pageReadyIn, pageSource, paletteReader,
  parseRunArgs, pickViewerPage, pollsIn, pressStep, reportOf, startSource, surfacesCommand, unseenItems,
  type ComboResult,
} from '../scripts/look-proof/proof.mjs'
import { surfacesMarkdown } from '../scripts/look-proof/surfaces.mjs'
import { offlineBridge } from '../scripts/look-proof/views.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
// outside the repository; nothing is written there, as every run below stops at its arguments
const OUT = '/tmp/look-proof-cli-out'

afterEach(removeScratchDirs)

// A path that holds no program. Every `run` below names it as Chrome, so a refusal that stopped refusing would
// fail at once for want of a browser, not start a real run whose Chrome a timeout would leave behind.
const NO_CHROME = join(REPO, 'no-such-chrome')

// asynchronous, as launch-locale-probe.test.ts runs its command
function runIn(env: NodeJS.ProcessEnv | undefined, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  // `run` always carries a Chrome that does not exist, whatever the test asks; the surfaces command and a bare call do not start one
  const argv = args[0] === 'run' && !args.includes('--chrome') ? [...args, '--chrome', NO_CHROME] : args
  expect(existsSync(NO_CHROME)).toBe(false)
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8', timeout: 30_000, env }, (error, stdout, stderr) => {
      done({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
  })
}
const run = (...args: string[]) => runIn(undefined, ...args)

describe('the run command refuses bad arguments', () => {
  it.each([
    [['run'], '--out is required'],
    [['run', '--out', OUT, '--size', '800x600'], '--size must be one of 1440x900, 1280x800, 1000x700'],
    [['run', '--out', OUT, '--attach', '4410'], '--attach needs --viewer-port and --db'],
    [['run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411'], '--attach needs --viewer-port and --db'],
    [['run', '--out', OUT, '--attach', '4410', '--db', '/tmp/x/inbox.db'], '--attach needs --viewer-port and --db'],
  ])('%j says %s', async (args, message) => {
    const result = await run(...args)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`look-proof: ${message}\n`)
    expect(result.stdout).toBe('')
  })

  it('refuses an --out inside the repository', async () => {
    const result = await run('run', '--out', join(REPO, 'docs', 'x'))
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('look-proof: --out must be outside the repository\n')
  })

  it('refuses the repository itself and a path that climbs back into it', () => {
    expect(() => parseRunArgs(['run', '--out', REPO])).toThrow('--out must be outside the repository')
    expect(() => parseRunArgs(['run', '--out', join(REPO, '..', basename(REPO), 'docs', '..', 'x')]))
      .toThrow('--out must be outside the repository')
  })

  it('refuses attach mode with more than one combination before it starts anything', async () => {
    const result = await run('run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('look-proof: attach mode runs one combination on one fresh store, not 12: '
      + 'pick one --theme and one --size (and one case and view), and start the app on a new database for each run\n')
    const two = await run('run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--theme', 'dark', '--view', 'this-mac')
    expect(two.stderr).toMatch(/^look-proof: attach mode runs one combination on one fresh store, not 2: /)
  })

  it('refuses attach mode in a view other than this-mac before it starts anything', async () => {
    const result = await run('run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db',
      '--theme', 'dark', '--size', '1440x900', '--view', 'guest')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe("look-proof: attach mode drives this Mac's own page, so it runs only --view this-mac, not guest\n")
  })

  it('refuses attach mode with a case that seeds no ask before it starts anything', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const file = join(root, 'no-ask.json')
    writeFileSync(file, JSON.stringify({
      name: 'no-ask',
      about: 'One working session in garden and no ask.',
      seed: [{ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' }],
      steps: [{ do: 'picture', name: 'home' }],
    }))
    const result = await runIn({ PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }, 'run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411',
      '--db', '/tmp/x/inbox.db', '--case', file, '--theme', 'dark', '--size', '1440x900', '--view', 'this-mac')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('look-proof: attach mode needs a case that seeds at least one ask (a flag op), and no-ask seeds none: '
      + 'without one it cannot confirm the viewer reads --db\n')
    expect(readdirSync(tmp)).toEqual([])
  })

  // the offline page in the other-mac view, as the cases test accepts it
  function writePageCase(root: string, page: string): string {
    const file = join(root, 'offline-page.json')
    writeFileSync(file, JSON.stringify({
      name: 'offline-page',
      about: 'The page the hub view shows when studio does not answer.',
      page,
      views: ['other-mac'],
      seed: [],
      steps: [{ do: 'picture', name: 'start' }, { do: 'see', selector: '#title' }],
    }))
    return file
  }

  it('refuses a page case in attach mode before it starts anything', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const file = writePageCase(root, 'electron/remote-offline.html')
    const result = await runIn({ PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }, 'run', '--out', OUT, '--attach', '4410',
      '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--case', file)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe("look-proof: attach mode drives the app's own page, not the page case offline-page\n")
    expect(readdirSync(tmp)).toEqual([])
  })

  it('refuses a case that seeds a close or a mesh op in attach mode before it starts anything', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }
    const ask = { op: 'flag', session: 'g1', ref: 'soil', title: 'Which soil for the raised beds?', options: ['Loam', 'Compost mix'] }
    const status = { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' }
    const write = (name: string, seed: unknown[], steps: unknown[] = [{ do: 'picture', name: 'home' }]) => {
      const file = join(root, `${name}.json`)
      writeFileSync(file, JSON.stringify({ name, about: 'One ask in garden.', seed, steps }))
      return file
    }
    const runCase = (file: string) => runIn(env, 'run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db',
      '--case', file, '--theme', 'dark', '--size', '1440x900', '--view', 'this-mac')
    const closing = await runCase(write('closing', [status, ask, { op: 'close', project: 'garden' }]))
    expect(closing.status).toBe(1)
    expect(closing.stderr).toBe('look-proof: attach mode runs no close, pick, icons or mesh op, and closing seeds close: '
      + 'a close, a pick or an icons read writes to the viewer before the tool has confirmed that it reads --db, and a mesh op writes a mesh folder the app never reads\n')
    // release 7: a pick writes to the viewer too, and an icons read starts a search that records what it found
    const picking = await runCase(write('picking', [status, ask, { op: 'pick', project: 'garden' }]))
    expect(picking.status).toBe(1)
    expect(picking.stderr).toMatch(/^look-proof: attach mode runs no close, pick, icons or mesh op, and picking seeds pick: /)
    const reading = await runCase(write('reading', [status, ask, { op: 'icons' }]))
    expect(reading.status).toBe(1)
    expect(reading.stderr).toMatch(/^look-proof: attach mode runs no close, pick, icons or mesh op, and reading seeds icons: /)
    // a seed step counts too, inside a still step as well
    const meshing = await runCase(write('meshing', [status, ask], [
      { do: 'picture', name: 'home' },
      { do: 'still', selectors: ['#needsYouList'], polls: 1, during: [{ do: 'seed', op: 'mesh' }] },
    ]))
    expect(meshing.status).toBe(1)
    expect(meshing.stderr).toMatch(/^look-proof: attach mode runs no close, pick, icons or mesh op, and meshing seeds mesh: /)
    expect(readdirSync(tmp)).toEqual([])
  })

  it('refuses a page that is not a file before it starts anything', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const file = writePageCase(root, 'electron/missing.html')
    const result = await runIn({ PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }, 'run', '--out', OUT, '--case', file)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('look-proof: the page electron/missing.html is not a file in the repository\n')
    expect(readdirSync(tmp)).toEqual([])
  })

  it('refuses two combinations with one id, naming it, before it makes any folder', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const out = join(root, 'out')
    const env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }
    const home = join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json')
    const twin = join(root, 'twin.json')
    writeFileSync(twin, readFileSync(home, 'utf8'))
    const repeated = (id: string) => `look-proof: two combinations have the id ${id}, so they would share one folder and overwrite `
      + "each other's pictures: give each case its own name, and each --case, --view, --theme and --size once\n"

    // the same --case twice, and two files whose cases share one name
    for (const args of [['--case', home, '--case', home], ['--case', home, '--case', twin]]) {
      const result = await runIn(env, 'run', '--out', out, ...args)
      expect(result.status).toBe(1)
      expect(result.stderr).toBe(repeated('home-today-this-mac-dark-1440x900'))
      expect(readdirSync(tmp)).toEqual([])
      expect(existsSync(out)).toBe(false)
    }
  })

  it('refuses an --out and a $TMPDIR inside .agent-inbox before it makes any folder', async () => {
    const root = scratchDir('look-proof-cli-')
    const home = join(root, 'home')
    const inside = join(home, '.agent-inbox')
    mkdirSync(join(root, 'tmp'), { recursive: true })
    mkdirSync(inside, { recursive: true })
    const env = { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: join(root, 'tmp') }

    const out = await runIn(env, 'run', '--out', join(inside, 'out'))
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/^look-proof: --out .*\/out lies inside .*\.agent-inbox\n$/)
    expect(readdirSync(inside)).toEqual([])
    expect(readdirSync(join(root, 'tmp'))).toEqual([])

    const tmp = await runIn({ ...env, TMPDIR: inside }, 'run', '--out', join(root, 'out'))
    expect(tmp.status).toBe(1)
    expect(tmp.stderr).toMatch(/^look-proof: the temporary folder .* lies inside .*\.agent-inbox\n$/)
    expect(readdirSync(inside)).toEqual([])
    expect(existsSync(join(root, 'out'))).toBe(false)
  })

  it('fails at once, without a browser, when a run that nothing refuses has no Chrome to start', async () => {
    const root = scratchDir('look-proof-cli-')
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)
    const out = join(root, 'out')
    const started = Date.now()
    const result = await runIn({ PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: tmp }, 'run', '--out', out,
      '--view', 'this-mac', '--theme', 'dark', '--size', '1440x900')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`look-proof: Chrome on `)
    expect(result.stderr).toContain(`did not start: spawn ${NO_CHROME} ENOENT`)
    expect(result.stdout).toMatch(/^run folder: /)
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('refuses an unknown option and a missing command', async () => {
    const unknown = await run('run', '--out', OUT, '--colour', 'red')
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toMatch(/^look-proof: .*--colour/)
    const none = await run()
    expect(none.status).toBe(1)
    expect(none.stderr).toMatch(/^look-proof: usage: /)
  })

  it('names --forced in its usage', async () => {
    expect((await run()).stderr).toContain('[--chrome <path>] [--forced], or')
  })
})

describe('the surfaces command', () => {
  it('prints the list, and writes nothing, without --write', async () => {
    const printed: string[] = []
    surfacesCommand(['surfaces'], (text) => printed.push(text))
    expect(printed).toEqual([surfacesMarkdown(REPO)])
    const result = await run('surfaces')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(surfacesMarkdown(REPO))
    expect(result.stderr).toBe('')
  })

  it('refuses an extra word with its usage', async () => {
    expect(() => surfacesCommand(['surfaces', 'extra'], () => {})).toThrow('usage: proof.mjs surfaces [--write]')
    const result = await run('surfaces', 'extra')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('look-proof: usage: proof.mjs surfaces [--write]\n')
    expect(result.stdout).toBe('')
  })

  it('is named in the usage a missing command prints', async () => {
    const none = await run()
    expect(none.stderr).toMatch(/^look-proof: usage: proof\.mjs run .*, or proof\.mjs surfaces \[--write\]\n$/)
  })
})

describe('parseRunArgs', () => {
  it('parseRunArgs reads two sizes and a theme', () => {
    const options = parseRunArgs(['run', '--out', OUT, '--size', '1000x700', '--size', '1440x900', '--theme', 'light'])
    expect(options.mode).toBe('run')
    expect(options.out).toBe(resolve(OUT))
    expect(options.sizes).toEqual([[1000, 700], [1440, 900]])
    expect(options.themes).toEqual(['light'])
    expect(options.views).toBeUndefined()
    expect(options.cases).toEqual([join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json')])
    expect(options.chrome).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  })

  it('reads attach mode with its ports and database', () => {
    const options = parseRunArgs(['run', '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--out', OUT, '--case', 'a.json'])
    expect(options).toMatchObject({ mode: 'attach', attach: 4410, viewerPort: 4411, db: '/tmp/x/inbox.db', cases: [resolve('a.json')] })
  })

  it('refuses a theme or view it does not know', () => {
    expect(() => parseRunArgs(['run', '--out', OUT, '--theme', 'sepia'])).toThrow('--theme must be one of dark, light')
    expect(() => parseRunArgs(['run', '--out', OUT, '--view', 'all'])).toThrow('--view must be one of this-mac')
  })

  it('reads --forced with the filters, and leaves a run without it as it was', () => {
    expect(parseRunArgs(['run', '--out', OUT, '--forced', '--view', 'this-mac', '--theme', 'dark', '--size', '1000x700']))
      .toMatchObject({ mode: 'run', forced: true, views: ['this-mac'], themes: ['dark'], sizes: [[1000, 700]] })
    expect('forced' in parseRunArgs(['run', '--out', OUT])).toBe(false)
    expect(() => parseRunArgs(['run', '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--out', OUT, '--forced']))
      .toThrow("--forced runs in the tool's own Chrome, so it takes no --attach")
  })

  it("keeps a forced run's output apart", () => {
    const combo = expandCase(loadCase(join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json')), { views: ['this-mac'], themes: ['dark'], sizes: [[1000, 700]] })[0]!
    expect(forcedTwin(combo)).toEqual({ ...combo, id: 'home-today-this-mac-dark-1000x700-forced', forced: true })
    expect(outDirOf(parseRunArgs(['run', '--out', OUT, '--forced']))).toBe(join(resolve(OUT), 'forced'))
    expect(outDirOf(parseRunArgs(['run', '--out', OUT]))).toBe(resolve(OUT))
  })

  it('keeps only overlap and clip in a forced run', () => {
    expect(clipAndOverlap(['overlap', 'clip', 'contrast', 'colours', 'cvd'])).toEqual(['overlap', 'clip'])
    expect(clipAndOverlap(['contrast'])).toEqual([])
  })

  it('emulates forced colours only in a forced run, and otherwise the scheme for a page case alone', async () => {
    const calls: unknown[][] = []
    const page = { scheme: async (...a: unknown[]) => void calls.push(a) } as unknown as Page
    const app = { theme: 'dark', case: {} }, file = { theme: 'light', case: { page: 'electron/remote-offline.html' } }
    for (const c of [app, file, { ...app, forced: true }, { ...file, forced: true }]) await emulateMedia(page, c as never)
    expect(calls).toEqual([['light'], ['dark', { forced: true }], ['light', { forced: true }]])
  })
})

describe('pickViewerPage', () => {
  it('pickViewerPage takes only the viewer\'s own origin', () => {
    const page = { id: 'P', type: 'page', url: 'http://127.0.0.1:4401/', webSocketDebuggerUrl: 'ws://x/page' }
    expect(pickViewerPage([
      { id: 'W', type: 'service_worker', url: 'http://127.0.0.1:4401/sw.js', webSocketDebuggerUrl: 'ws://x/sw' },
      { id: 'O', type: 'page', url: 'http://127.0.0.1:44010/', webSocketDebuggerUrl: 'ws://x/other-port' },
      { id: 'N', type: 'page', url: 'http://127.0.0.1:4401/', webSocketDebuggerUrl: 7 },
      { id: 'E', type: 'page', url: 'http://127.0.0.1:4401.example.com/', webSocketDebuggerUrl: 'ws://x/lookalike' },
      page,
    ], 4401)).toBe(page)
    expect(pickViewerPage([{ id: 'L', type: 'page', url: 'http://localhost:4401/', webSocketDebuggerUrl: 'ws://x' }], 4401)).toBeUndefined()
    expect(pickViewerPage([{ id: 'S', type: 'page', url: 'https://127.0.0.1:4401/', webSocketDebuggerUrl: 'ws://x' }], 4401)).toBeUndefined()
    expect(pickViewerPage([{ id: 'B', type: 'page', url: 'not a url', webSocketDebuggerUrl: 'ws://x' }], 4401)).toBeUndefined()
    expect(pickViewerPage({ not: 'a list' }, 4401)).toBeUndefined()
  })
})

const passed = (index: number, extra: object = {}) => ({ index, do: 'see', ok: true, problems: [], ...extra })

describe('reportOf', () => {
  const meta = { commit: 'abc1234', runRoot: '/tmp/look-proof-x', pids: [101, 102] }

  it('is ok when every step of every combination is', () => {
    const results: ComboResult[] = [
      { id: 'home-today-this-mac-dark-1440x900', gutter: 0, steps: [passed(1), passed(2)] },
      { id: 'home-today-this-mac-light-1440x900', gutter: 0, steps: [passed(1)] },
    ]
    const report = reportOf(results, meta)
    expect(report).toMatchObject({ tool: 'look-proof', commit: 'abc1234', runRoot: '/tmp/look-proof-x', ok: true, pids: [101, 102], unmeasured: [] })
    expect(report.combos.map((c) => [c.id, c.ok, c.gutter])).toEqual([
      ['home-today-this-mac-dark-1440x900', true, 0],
      ['home-today-this-mac-light-1440x900', true, 0],
    ])
  })

  it('carries what the clean-up left alone, and an empty list when it left nothing', () => {
    const left = ['pid 4242 is not the process this run recorded, so it was left alone: ps shows /usr/bin/other, the recorded /usr/bin/node src/viewer-server.ts']
    expect(reportOf([], { ...meta, cleanup: left }).cleanup).toEqual(left)
    expect(reportOf([], meta).cleanup).toEqual([])
  })

  it('reportOf is not ok when one step of one combination fails', () => {
    const results: ComboResult[] = [
      { id: 'a', gutter: 0, steps: [passed(1), passed(2)] },
      { id: 'b', gutter: 15, steps: [passed(1), { index: 2, do: 'count', ok: false, problems: ['4 match, not 3'], count: 4 }] },
    ]
    const report = reportOf(results, meta)
    expect(report.ok).toBe(false)
    expect(report.combos.map((c) => c.ok)).toEqual([true, false])
    expect(report.combos[1]!.steps[1]).toEqual({ index: 2, do: 'count', ok: false, problems: ['4 match, not 3'], count: 4 })
    expect(report.combos[1]!.gutter).toBe(15)
  })

  it('is not ok when a combination failed inside a still step or stopped with an error', () => {
    const inner = { index: 1, do: 'press', ok: false, problems: ['did not land'], landed: false }
    const still = reportOf([{ id: 'a', gutter: 0, steps: [{ index: 1, do: 'still', ok: false, problems: [], during: [inner] }] }], meta)
    expect(still.ok).toBe(false)
    const stopped = reportOf([{ id: 'a', gutter: null, steps: [passed(1)], error: 'viewer laptop on 4401 exited' }], meta)
    expect(stopped.ok).toBe(false)
    expect(stopped.combos[0]).toMatchObject({ ok: false, error: 'viewer laptop on 4401 exited' })
    expect(reportOf([{ id: 'a', gutter: 0, steps: [] }], meta).ok).toBe(false)
    expect(reportOf([], meta).ok).toBe(false)
  })

  it('collects unmeasured samples with their combination id', () => {
    const results: ComboResult[] = [
      { id: 'a', gutter: 0, steps: [passed(1)] },
      {
        id: 'b',
        gutter: 0,
        steps: [
          { index: 1, do: 'measure', ok: true, problems: [], texts: 2, controls: 1, clips: 0, unmeasured: [{ path: 'div.hero', text: 'Garden', reason: 'over an image or gradient' }] },
          {
            index: 2,
            do: 'still',
            ok: true,
            problems: [],
            during: [{ index: 1, do: 'measure', ok: true, problems: [], texts: 1, controls: 0, clips: 0, unmeasured: [{ path: 'span.dot', reason: 'no colour to measure' }] }],
          },
        ],
      },
    ]
    const report = reportOf(results, meta)
    expect(report.ok).toBe(true)
    expect(report.unmeasured).toEqual([
      { combo: 'b', step: 1, path: 'div.hero', text: 'Garden', reason: 'over an image or gradient' },
      { combo: 'b', step: 2, path: 'span.dot', reason: 'no colour to measure' },
    ])
    // lifted out of the steps, so each sample is listed once
    expect(report.combos[1]!.steps[0]).toEqual({ index: 1, do: 'measure', ok: true, problems: [], texts: 2, controls: 1, clips: 0 })
  })
})

describe('the start-up marker', () => {
  const origin = 'http://127.0.0.1:4401'

  // a document on the viewer's origin whose recorder is already installed, so the start-up source only
  // stamps its marker (the recorder itself needs a real page)
  function documentAt(at: string, polls: number): Record<string, unknown> {
    const storage = () => ({ getItem: () => '1', setItem: () => {}, clear: () => {} })
    const doc: Record<string, unknown> = {
      location: { origin: at },
      sessionStorage: storage(),
      localStorage: storage(),
      __lookProof: { polls, press: null },
    }
    doc.window = doc
    return doc
  }

  it("pollsIn counts only in the document stamped with this combination's marker", () => {
    expect(pollsIn({ __lookProof: { polls: 4 }, 'look-proof-aaa': true }, 'look-proof-aaa')).toBe(4)
    // the previous document after Page.reload: its recorder has polled, but under the last combination's marker
    expect(pollsIn({ __lookProof: { polls: 4 }, 'look-proof-aaa': true }, 'look-proof-bbb')).toBe(-1)
    expect(pollsIn({ 'look-proof-aaa': true }, 'look-proof-aaa')).toBe(-1)
    expect(pollsIn({}, 'look-proof-aaa')).toBe(-1)
  })

  it('startSource stamps its marker on every document on the origin, and on no other', () => {
    const marker = 'look-proof-ccc'
    const source = startSource({ origin, theme: 'light', marker })
    const viewer = documentAt(origin, 2)
    runInNewContext(source, viewer)
    expect(pollsIn(viewer, marker)).toBe(2)
    expect(pollsIn(viewer, 'look-proof-ddd')).toBe(-1)
    const other = documentAt('http://127.0.0.1:4402', 2)
    runInNewContext(source, other)
    expect(pollsIn(other, marker)).toBe(-1)
  })
})

describe('the page marker', () => {
  const url = 'file:///Users/owner/agent-inbox/electron/remote-offline.html'

  // a document at `href` whose recorder is already installed, so the page source only runs the bridge and stamps
  // its marker (the recorder itself needs a real page)
  function documentAt(href: string): Record<string, any> {
    const doc: Record<string, any> = { location: { href }, __lookProof: { polls: 0, press: null } }
    doc.window = doc
    return doc
  }

  it('pageSource stamps its marker only on its own file', async () => {
    const marker = 'look-proof-fff'
    const source = pageSource({ url, marker, desk: offlineBridge() })
    const own = documentAt(url)
    runInNewContext(source, own)
    expect(own[marker]).toBe(true)
    expect(await own.agentInboxDesk.connection()).toEqual({ mode: 'hub', label: 'studio', state: 'retrying', version: null })
    const other = documentAt('file:///Users/owner/agent-inbox/electron/other.html')
    runInNewContext(source, other)
    expect(other[marker]).toBeUndefined()
    expect(other.agentInboxDesk).toBeUndefined()
  })

  it('pageReadyIn needs the marker and a complete document', () => {
    const marker = 'look-proof-fff'
    expect(pageReadyIn({ [marker]: true, document: { readyState: 'complete' } } as never, marker)).toBe(true)
    expect(pageReadyIn({ [marker]: true, document: { readyState: 'interactive' } } as never, marker)).toBe(false)
    expect(pageReadyIn({ document: { readyState: 'complete' } } as never, marker)).toBe(false)
    expect(pageReadyIn({ 'look-proof-ggg': true, document: { readyState: 'complete' } } as never, marker)).toBe(false)
  })
})

describe('emptyMeasure', () => {
  const base = { scope: 'main', checks: ['overlap', 'clip', 'contrast'], scoped: 1, texts: 20, unmeasuredTexts: 0, controls: 5 }

  it('passes a step that measured something for every check', () => {
    expect(emptyMeasure(base)).toEqual([])
    expect(emptyMeasure({ ...base, unmeasuredTexts: 19 })).toEqual([])
    expect(emptyMeasure({ ...base, checks: ['clip'], texts: 0, controls: 0 })).toEqual([])
  })

  it('fails a scope that matches nothing, with that one sentence', () => {
    expect(emptyMeasure({ ...base, scope: 'mian', scoped: 0, texts: 0, controls: 0 })).toEqual(['nothing matches mian'])
  })

  it('fails a contrast check that measured no text, found or not', () => {
    expect(emptyMeasure({ ...base, texts: 0 })).toEqual(['no text under main could be measured for contrast (0 found, 0 unmeasured)'])
    expect(emptyMeasure({ ...base, texts: 3, unmeasuredTexts: 3 }))
      .toEqual(['no text under main could be measured for contrast (3 found, 3 unmeasured)'])
    expect(emptyMeasure({ ...base, checks: ['overlap'], texts: 0 })).toEqual([])
  })

  it('fails declared marks that were all unmeasured, and an overlap check with no control', () => {
    expect(emptyMeasure({ ...base, marks: 2, unmeasuredMarks: 2 })).toEqual(['no mark could be measured for contrast (2 found, 2 unmeasured)'])
    expect(emptyMeasure({ ...base, marks: 2, unmeasuredMarks: 1 })).toEqual([])
    expect(emptyMeasure({ ...base, controls: 0 })).toEqual(['no control under main to check for overlap'])
  })

  it('fails a colours check that read no colour, found or not', () => {
    expect(emptyMeasure({ ...base, checks: ['colours'], colours: 0, unmeasuredColours: 0 }))
      .toEqual(['no colour under main could be read (0 found, 0 unmeasured)'])
    expect(emptyMeasure({ ...base, checks: ['colours'], colours: 3, unmeasuredColours: 3 }))
      .toEqual(['no colour under main could be read (3 found, 3 unmeasured)'])
    expect(emptyMeasure({ ...base, checks: ['colours'], colours: 4, unmeasuredColours: 3 })).toEqual([])
  })
})

describe('paletteReader', () => {
  const FIXTURE = join(REPO, 'test', 'fixtures', 'look-proof-tokens.json')

  it('paletteReader reads the file once and keeps each theme', () => {
    // a copy that is moved away after the first call, so a second read of the file would throw
    const dir = scratchDir('look-proof-palette-')
    const file = join(dir, 'look-tokens.json')
    writeFileSync(file, readFileSync(FIXTURE))
    const read = paletteReader(file)
    const light = read('light')
    expect(light.pink).toEqual([[208, 80, 127, 1], [252, 223, 233, 1]])
    renameSync(file, join(dir, 'moved.json'))
    expect(read('light')).toBe(light)
    expect(read('dark').pink).toEqual([[235, 132, 187, 1], [79, 37, 60, 1]])
  })

  it('throws on the first call when the file is missing', () => {
    const read = paletteReader(join(REPO, 'test', 'fixtures', 'no-such-tokens.json'))
    expect(() => read('light')).toThrow()
  })
})

describe('pressStep', () => {
  // a page whose recorder answers with `recorded`; the press itself is a no-op
  function pageThatRecords(recorded: { clicks: number; landed: boolean; trusted: boolean; target: string | null; rebuilt?: true }): Page {
    const answers = new Map<unknown, unknown>([[armPress, { marked: true, aim: { x: 10, y: 20, hit: true } }], [pressResult, recorded]])
    return {
      evaluate: async (fn: unknown) => answers.get(fn),
      mouse: async () => {},
    } as unknown as Page
  }

  it('passes a landed press whose click was trusted', async () => {
    const r = await pressStep(pageThatRecords({ clicks: 1, landed: true, trusted: true, target: 'button#go' }), '#go')
    expect(r).toEqual({ ok: true, problems: [], landed: true, trusted: true, hit: true, target: 'button#go' })
  })

  it('fails a landed press whose click was not trusted, with its own sentence', async () => {
    const r = await pressStep(pageThatRecords({ clicks: 1, landed: true, trusted: false, target: 'button#go' }), '#go')
    expect(r.ok).toBe(false)
    expect(r.landed).toBe(true)
    expect(r.trusted).toBe(false)
    expect(r.problems).toEqual(['the click on #go was not trusted: a page script clicked it, not the real press'])
  })

  it('reports a press that did not land, trusted or not', async () => {
    const r = await pressStep(pageThatRecords({ clicks: 0, landed: false, trusted: false, target: null }), '#go')
    expect(r.ok).toBe(false)
    expect(r.problems).toEqual(['the press on #go did not land: 0 clicks'])
  })

  it('passes a press that landed on the node the page built again, and says so', async () => {
    const r = await pressStep(pageThatRecords({ clicks: 1, landed: true, trusted: true, target: 'button#go', rebuilt: true }), '#go')
    expect(r).toEqual({ ok: true, problems: [], landed: true, trusted: true, hit: true, target: 'button#go', rebuilt: true })
  })

  it('marks and aims in one page call, then presses, then reads the result', async () => {
    const { page, calls, mice } = fakePage({
      armPress: (selector) => (selector === '#go' ? { marked: true, aim: { x: 10, y: 20, hit: true } } : { marked: false }),
      pressResult: () => ({ clicks: 1, landed: true, trusted: true, target: 'button#go' }),
    })
    expect((await pressStep(page, '#go')).ok).toBe(true)
    expect(calls).toEqual(['armPress', 'pressResult'])
    expect(mice).toEqual([[10, 20]])
  })

  it('reads the three misses as before: nothing matches, no box, a covered centre', async () => {
    const missed = { ok: false, landed: false, trusted: false, hit: false, target: null }
    const none = fakePage({ armPress: () => ({ marked: false }) })
    expect(await pressStep(none.page, '#go')).toEqual({ ...missed, problems: ['nothing matches #go'] })
    expect(none.calls).toEqual(['armPress'])
    const empty = fakePage({ armPress: () => ({ marked: true, aim: null }) })
    expect(await pressStep(empty.page, '#go')).toEqual({ ...missed, problems: ['#go has no box to press'] })
    // an armed press that is not pressed is disarmed
    expect(empty.calls).toEqual(['armPress', 'pressResult'])
    const covered = fakePage({ armPress: () => ({ marked: true, aim: { x: 10.44, y: 20.66, hit: false } }) })
    expect(await pressStep(covered.page, '#go'))
      .toEqual({ ...missed, problems: ['the centre of #go (10.4, 20.7) is covered by another element'] })
    expect(covered.calls).toEqual(['armPress', 'pressResult'])
    expect([none.mice, empty.mice, covered.mice]).toEqual([[], [], []])
  })

  it('fails an untrusted click on a rebuilt node as it fails one on the marked node', async () => {
    const r = await pressStep(pageThatRecords({ clicks: 1, landed: true, trusted: false, target: 'button#go', rebuilt: true }), '#go')
    expect(r.ok).toBe(false)
    expect(r.rebuilt).toBe(true)
    expect(r.problems).toEqual(['the click on #go was not trusted: a page script clicked it, not the real press'])
  })
})

describe('STEPS writes and fit', () => {
  const noHover = (page: unknown, combo?: unknown) => ({ page, combo, refs: {}, hovering: null }) as never

  it('writes takes the record, times each write from its press, and passes the count it expects', async () => {
    const f = fakePage({ takeWrites: () => ({
      writes: [{ method: 'POST', path: '/api/items/k1/resolve', at: 6_200, keepalive: true }],
      inputs: [{ at: 1_000, control: 'resolve' }],
    }) })
    expect(await STEPS.writes!({ do: 'writes', equals: 1 }, noHover(f.page))).toEqual({
      problems: [], count: 1, inputs: 1,
      writes: [{ method: 'POST', path: '/api/items/k1/resolve', keepalive: true, from: 'resolve', afterMs: 5_200 }],
    })
    expect(f.calls).toEqual(['takeWrites'])
  })

  it('writes names every write when the count is off', async () => {
    const f = fakePage({ takeWrites: () => ({
      writes: [{ method: 'POST', path: '/api/items/k1/resolve', at: 2, keepalive: true }, { method: 'POST', path: '/api/boards/rows/handled', at: 3, keepalive: true }],
      inputs: [],
    }) })
    // inputs is the count of hold starts handed over, not the count of writes: here 2 writes and no hold start
    expect(await STEPS.writes!({ do: 'writes', equals: 0 }, noHover(f.page))).toEqual({
      problems: ['the page sent 2 writes, not 0: POST /api/items/k1/resolve, POST /api/boards/rows/handled'],
      count: 2,
      inputs: 0,
      writes: [
        { method: 'POST', path: '/api/items/k1/resolve', keepalive: true, from: null, afterMs: null },
        { method: 'POST', path: '/api/boards/rows/handled', keepalive: true, from: null, afterMs: null },
      ],
    })
  })

  const fitIn = async (view: string, read: () => unknown) => {
    const f = fakePage({ pageFit: read, twoFrames: () => true })
    const run = STEPS.fit!({ do: 'fit' }, noHover(f.page, { view, width: 1000, height: 700 }))
    return { run, f }
  }

  it('fit reads the page at its window in this-mac, and changes no size', async () => {
    const { run, f } = await fitIn('this-mac', () => ({ scrollHeight: 700, clientHeight: 700 }))
    expect(await run).toEqual({ problems: [], scrollHeight: 700, clientHeight: 700, inset: 0 })
    expect(f.sizes).toEqual([])
    expect(f.calls).toEqual(['pageFit'])
  })

  it('fit makes the window shorter by the hub strip in a remote view, and gives it back', async () => {
    const { run, f } = await fitIn('other-mac', () => ({ scrollHeight: 680, clientHeight: 664 }))
    expect(await run).toEqual({
      problems: ['the page scrolls by 16 px: 680 px of content in 664 px, the window less the 36 px hub strip'],
      scrollHeight: 680, clientHeight: 664, inset: 36,
    })
    expect(f.sizes).toEqual([[1000, 664], [1000, 700]])
    expect(f.calls).toEqual(['twoFrames', 'pageFit', 'twoFrames'])
  })

  it('fit gives the window back when its read throws', async () => {
    const { run, f } = await fitIn('guest', () => { throw new Error('Runtime.evaluate: the document went away') })
    await expect(run).rejects.toThrow('the document went away')
    expect(f.sizes).toEqual([[1000, 664], [1000, 700]])
  })

  it('HUB_INSET is the hub strip the app draws above a remote page', () => {
    expect(HUB_INSET).toBe(36)
    expect(readFileSync(join(REPO, 'electron', 'hub-view.cjs'), 'utf8')).toContain(`const HUB_STRIP_HEIGHT = ${HUB_INSET}`)
  })
})

/** A page whose page functions answer by name: `calls` lists each one asked, and the real input is recorded. */
function fakePage(answers: Record<string, (...args: unknown[]) => unknown>) {
  const calls: string[] = []
  const hovers: Array<[number, number]> = []
  const mice: Array<[number, number]> = []
  // a wheel is input, not a page function: it goes to `wheels`, never to `calls`
  const wheels: Array<[number, number, number]> = []
  // each move of the pointer back to rest, as the number of page calls made before it
  const rests: number[] = []
  const sizes: Array<[number, number]> = []
  const page = {
    evaluate: async (fn: { name: string }, ...args: unknown[]) => {
      calls.push(fn.name)
      return answers[fn.name]?.(...args)
    },
    hover: async (x: number, y: number) => { hovers.push([x, y]) },
    mouse: async (x: number, y: number) => { mice.push([x, y]) },
    wheel: async (x: number, y: number, dy: number) => { wheels.push([x, y, dy]) },
    rest: async () => { rests.push(calls.length) },
    size: async (w: number, h: number) => { sizes.push([w, h]) },
    picture: async () => {},
    vision: async () => {},
  } as unknown as Page
  return { page, calls, hovers, mice, wheels, rests, sizes }
}

// what pollsIn answers on each ask: a count, or 'gone' for the old document going away under the ask
const reads = (...seen: Array<number | 'gone'>) => () => {
  const v = seen.shift()
  if (v === 'gone') throw new Error('Runtime.evaluate: the document went away')
  return v
}

describe('firstPaint', () => {
  it('firstPaint waits for the second read to start, then two frames', async () => {
    const { page, calls } = fakePage({ pollsIn: reads(-1, 'gone', 1, 1, 2) })
    expect(await firstPaint(page, 'm')).toBeNull()
    expect(calls).toEqual(['pollsIn', 'pollsIn', 'pollsIn', 'twoFrames', 'pollsIn', 'pollsIn', 'twoFrames'])
  })
  it('firstPaint takes a page that reloads in its first round as not there yet', async () => {
    const { page, calls } = fakePage({ pollsIn: reads(1, 'gone', 0, 2) })
    expect(await firstPaint(page, 'm')).toBeNull()
    expect(calls).toEqual(['pollsIn', 'twoFrames', 'pollsIn', 'pollsIn', 'pollsIn', 'twoFrames'])
  })
  it('firstPaint names the deadline that passed', async () => {
    expect(await firstPaint(fakePage({ pollsIn: () => -1 }).page, 'm', 0, 0)).toBe('the page did not poll within 0 s')
    expect(await firstPaint(fakePage({ pollsIn: () => 1 }).page, 'm', 0, 0)).toBe("the page's first round did not end within 0 s")
  })
})

describe('STEPS', () => {
  it('STEPS.reload unmarks the old document, loads the page again and waits for the new one\'s first round', async () => {
    const sent: string[] = []
    const f = fakePage({ unmark: () => undefined, pollsIn: reads(1, 2) })
    ;(f.page as unknown as { send: (method: string) => Promise<object> }).send = async (method) => { sent.push(method); return {} }
    const ctx = { page: f.page, marker: 'm', hovering: '#garden' as string | null }
    expect(await STEPS.reload!({ do: 'reload' } as never, ctx as never)).toEqual({ problems: [] })
    // the old document no longer answers as this combination's, so only the reloaded one can end the wait
    expect(f.calls).toEqual(['unmark', 'pollsIn', 'twoFrames', 'pollsIn', 'twoFrames'])
    expect(sent).toEqual(['Page.reload'])
    expect(ctx.hovering).toBeNull()
  })

  it('STEPS.seed hands the seeder the op without do, views or sizes', async () => {
    const applied: unknown[] = []
    const ctx = { seeder: { apply: async (op: unknown) => void applied.push(op) } }
    const r = await STEPS.seed!(
      { do: 'seed', op: 'status', session: 'k1', project: 'kitchen', doing: 'Labelling the jars', views: ['this-mac'], sizes: ['1440x900'] } as never,
      ctx as never,
    )
    expect(r).toEqual({ problems: [] })
    expect(applied).toEqual([{ op: 'status', session: 'k1', project: 'kitchen', doing: 'Labelling the jars' }])
  })

  it('hover records the selector it hovers, and a press clears it', async () => {
    const { page, hovers, mice } = fakePage({
      aimHover: () => ({ x: 10, y: 20, hit: true }),
      isHovered: () => true,
      armPress: () => ({ marked: true, aim: { x: 10, y: 20, hit: true } }),
      pressResult: () => ({ clicks: 1, landed: true, trusted: true, target: 'button#go' }),
    })
    const ctx = { page, refs: { soil: 'ab12cd34' }, hovering: null as string | null }
    const r = await STEPS.hover!({ do: 'hover', selector: '#r-{soil}' }, ctx as never)
    expect(r).toEqual({ selector: '#r-ab12cd34', hit: true, hovered: true, problems: [] })
    expect(hovers).toEqual([[10, 20]])
    expect(ctx.hovering).toBe('#r-ab12cd34')
    await STEPS.press!({ do: 'press', selector: '#go' }, ctx as never)
    expect(mice).toEqual([[10, 20]])
    expect(ctx.hovering).toBeNull()
  })

  it('press records rebuilt in its result only when the click landed on a node the page built again', async () => {
    const rebuilt = fakePage({
      armPress: () => ({ marked: true, aim: { x: 10, y: 20, hit: true } }),
      pressResult: () => ({ clicks: 1, landed: true, trusted: true, target: 'button#go', rebuilt: true }),
    })
    expect(await STEPS.press!({ do: 'press', selector: '#go' }, { page: rebuilt.page, refs: {}, hovering: null } as never))
      .toEqual({ selector: '#go', problems: [], landed: true, trusted: true, hit: true, target: 'button#go', rebuilt: true })
    const marked = fakePage({
      armPress: () => ({ marked: true, aim: { x: 10, y: 20, hit: true } }),
      pressResult: () => ({ clicks: 1, landed: true, trusted: true, target: 'button#go' }),
    })
    expect(await STEPS.press!({ do: 'press', selector: '#go' }, { page: marked.page, refs: {}, hovering: null } as never))
      .toEqual({ selector: '#go', problems: [], landed: true, trusted: true, hit: true, target: 'button#go' })
  })

  it('hover moves the pointer onto a covered element and still records it, but not when nothing is there', async () => {
    const covered = fakePage({ aimHover: () => ({ x: 5, y: 6, hit: false }), isHovered: () => false })
    const ctx = { page: covered.page, refs: {}, hovering: null as string | null }
    const r = await STEPS.hover!({ do: 'hover', selector: '#h' }, ctx as never)
    expect(r.problems).toEqual(['#h is covered at its centre', '#h does not match :hover'])
    expect(covered.hovers).toEqual([[5, 6]])
    expect(ctx.hovering).toBe('#h')

    const missing = fakePage({ aimHover: () => null })
    const next = { page: missing.page, refs: {}, hovering: null as string | null }
    const m = await STEPS.hover!({ do: 'hover', selector: '#none' }, next as never)
    expect(m).toEqual({ selector: '#none', hit: false, hovered: false, problems: ['nothing to hover at #none'] })
    expect(missing.hovers).toEqual([])
    expect(next.hovering).toBeNull()
  })

  const aim = (scroller: string, top: number, hit = true) => () => ({ aim: { x: 32, y: 300, hit }, scroller, top })
  const scrolled = async (answers: Record<string, (...a: unknown[]) => unknown>, selector = '#rail', hovering: string | null = null) => {
    const f = fakePage({ twoFrames: () => true, ...answers })
    const ctx = { page: f.page, refs: {}, hovering }
    const r = await STEPS.scroll!({ do: 'scroll', selector, dy: 400 } as never, ctx as never)
    return { r, wheels: f.wheels, hovering: ctx.hovering, calls: f.calls, rests: f.rests }
  }
  it('scroll wheels at the aim, reads the scroller again, and clears the hover', async () => {
    const tops = [0, 0, 160, 160]
    expect(await scrolled({ aimScroll: aim('aside > nav#rail', 0), scrollTopNow: () => tops.shift() }, '#rail', '#gear')).toMatchObject({
      r: { selector: '#rail', dy: 400, scroller: 'aside > nav#rail', before: 0, after: 160, hit: true, problems: [] },
      wheels: [[32, 300, 400]], hovering: null })
  })
  it('scroll keeps the pointer on the scroller until its reads settle, and only then rests it, a pass or not', async () => {
    const tops = [0, 0, 160, 160]
    const passed = await scrolled({ aimScroll: aim('nav#rail', 0), scrollTopNow: () => tops.shift() })
    expect(passed.calls).toEqual(['aimScroll', 'twoFrames', 'scrollTopNow', 'twoFrames', 'scrollTopNow', 'twoFrames', 'scrollTopNow', 'twoFrames', 'scrollTopNow'])
    expect(passed.rests).toEqual([passed.calls.length])
    // the page built the scroller again while the pointer was on it: still reported, and the pointer still rests after
    const rebuilt = await scrolled({ aimScroll: aim('nav#rail', 0), scrollTopNow: () => null })
    expect(rebuilt.r.problems).toEqual(['nav#rail left the page during the wheel'])
    expect(rebuilt.rests).toEqual([rebuilt.calls.length])
    expect(rebuilt.hovering).toBeNull()
    // no wheel, no pointer moved, nothing to rest
    const covered = await scrolled({ aimScroll: aim('nav#rail', 0, false) })
    expect([covered.wheels, covered.rests]).toEqual([[], []])
  })
  it('scroll proves nothing it did not see', async () => {
    expect(await scrolled({ aimScroll: aim('nav#rail', 0, false) })).toMatchObject(
      { r: { problems: ['the centre of #rail (32, 300) is covered by another element'] }, wheels: [] })
    expect((await scrolled({ aimScroll: aim('document', 900), scrollTopNow: () => 900 }, 'main')).r.problems)
      .toEqual(['the wheel did not scroll document: scrollTop stayed 900'])
    expect((await scrolled({ aimScroll: aim('nav#rail', 0), scrollTopNow: () => null })).r.problems)
      .toEqual(['nav#rail left the page during the wheel'])
    expect((await scrolled({ aimScroll: () => null }, '#nope')).r.problems).toEqual(['nothing matches #nope'])
  })

  // the failing text of the test below, and a measure step's page with nothing else to read
  const planText = { path: 'main > p', text: 'Plan', color: [119, 119, 119, 1], opacity: 1, backgrounds: [[238, 238, 238, 1]], image: false, excepted: false }
  const pairsOf = [
    { a: '.p1', b: '.pink', normal: 12, simulated: 6 },
    { a: '.p2', b: '.gone', normal: 12, simulated: 6 },
  ]
  const hexFill = (h: string): RGBA => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 1]
  const markAt = (h: string) => [{ path: 'i', fill: hexFill(h), backgrounds: [[0, 0, 0, 1]], image: false }]
  const markPage = () =>
    fakePage({
      countOf: () => 1,
      collectControls: () => [],
      collectClips: () => [],
      collectTexts: () => [planText],
      collectMarks: (selectors: unknown) => {
        const [sel] = selectors as string[]
        return sel === '.p1' || sel === '.p2' ? markAt('#2CC5C5') : sel === '.pink' ? markAt('#EB84BB') : []
      },
    })

  it('STEPS.measure puts pair problems before the cvd failures', async () => {
    const { page } = markPage()
    const ctx = { page, refs: {}, hovering: null, combo: { theme: 'dark', case: { pairs: pairsOf } } }
    const r = await STEPS.measure!({ do: 'measure', scope: 'main', checks: ['cvd'] }, ctx as never)
    expect(r.problems).toEqual(['cvd pair 2: nothing matches .gone', 'cvd .p1 and .pink 2.1 deutan, under 6'])
    expect(r.pairs).toBe(1)
    expect(r.atRest).toBe(true)
  })

  it('STEPS.measure reads a pair whose colour it cannot read as a problem', async () => {
    const { page } = fakePage({
      countOf: () => 1,
      collectControls: () => [],
      collectClips: () => [],
      collectTexts: () => [planText],
      collectMarks: () => [{ path: 'i', fill: null, backgrounds: [[0, 0, 0, 1]], image: false }],
    })
    const ctx = { page, refs: {}, hovering: null, combo: { theme: 'dark', case: { pairs: [pairsOf[0]] } } }
    const r = await STEPS.measure!({ do: 'measure', scope: 'main', checks: ['cvd'] }, ctx as never)
    expect(r.problems).toEqual(['cvd pair 1: cannot read the colour of .p1', 'cvd pair 1: cannot read the colour of .pink'])
    expect(r.pairs).toBe(0)
  })

  it('STEPS.measure after a hover still judges contrast but no marks or pairs', async () => {
    const { page, calls } = markPage()
    const ctx = { page, refs: {}, hovering: '#h', combo: { theme: 'dark', case: { marks: ['.dot'], pairs: pairsOf } } }
    const r = await STEPS.measure!({ do: 'measure', scope: 'main', checks: ['contrast', 'cvd'] }, ctx as never)
    expect(calls).not.toContain('collectMarks')
    expect(r.atRest).toBe(false)
    expect('marks' in r).toBe(false)
    expect('pairs' in r).toBe(false)
    expect((r.failures as { contrast: unknown[] }).contrast).toHaveLength(1)
    expect(r.problems).toEqual(['contrast 3.86 to 1 for "Plan" at main > p'])
  })

  it('STEPS.measure names a boxed mark that has no box, first, and gives each boxed mark\'s count and widths (C106)', async () => {
    const { page } = fakePage({
      countOf: () => 1,
      collectControls: () => [],
      collectClips: () => [],
      collectTexts: () => [planText],
      collectMarks: (selectors: unknown) => {
        const list = selectors as string[]
        if (list.length === 1 && list[0] === '.tl-rail') return [...markAt('#EB84BB'), ...markAt('#EB84BB')]
        if (list.length === 1 && list[0] === '.tl-mark') return markAt('#EEEEEE')
        return [...markAt('#EB84BB'), ...markAt('#EB84BB'), ...markAt('#EEEEEE')]
      },
      // the drawn matches' widths: three rails, one with no width, and one answer line
      drawnOf: (selector: unknown) => (selector === '.tl-rail' ? [180, 0, 320] : [60]),
    })
    const ctx = { page, refs: {}, hovering: null, combo: { theme: 'dark', case: { marks: ['.tl-rail', '.tl-mark'] } } }
    const r = await STEPS.measure!({ do: 'measure', scope: 'main', checks: ['contrast'], boxed: ['.tl-rail', '.tl-mark'] } as never, ctx as never)
    expect(r.problems).toEqual(['mark .tl-rail: 2 of 3 measured; a mark with no box is not measured', 'contrast 3.86 to 1 for "Plan" at main > p'])
    expect(r.boxed).toEqual([
      { selector: '.tl-rail', found: 3, measured: 2, widths: [180, 0, 320] },
      { selector: '.tl-mark', found: 1, measured: 1, widths: [60] },
    ])
    // a boxed mark read with the pointer on the page is a problem, not a silent skip
    const moved = await STEPS.measure!({ do: 'measure', scope: 'main', checks: ['contrast'], boxed: ['.tl-rail'] } as never, { ...ctx, hovering: '#h' } as never)
    expect(moved.problems[0]).toBe('boxed marks were not read: the pointer is on #h')
  })

  it('STEPS.picture resets the vision even when the capture fails', async () => {
    const visions: string[] = []
    const page = {
      picture: async () => { throw new Error('capture failed') },
      vision: async (type: string) => { visions.push(type) },
    } as unknown as Page
    const ctx = { page, combo: { id: 'small-this-mac-dark-1440x900' }, out: '/private/tmp/look-proof-cli-out' }
    await expect(STEPS.picture!({ do: 'picture', name: 'start', vision: 'deuteranopia' }, ctx as never)).rejects.toThrow('capture failed')
    expect(visions).toEqual(['deuteranopia', 'none'])
  })

  it('STEPS.picture sends no vision change for an ordinary picture', async () => {
    const visions: string[] = []
    const page = { picture: async () => {}, vision: async (type: string) => { visions.push(type) } } as unknown as Page
    const ctx = { page, combo: { id: 'small-this-mac-dark-1440x900' }, out: '/private/tmp/look-proof-cli-out' }
    const r = await STEPS.picture!({ do: 'picture', name: 'start' }, ctx as never)
    expect(r.problems).toEqual([])
    expect(visions).toEqual([])
  })

  it('STEPS.measure puts its own problems first, then contrast, then colours', async () => {
    const fixture = JSON.parse(readFileSync(join(REPO, 'test', 'fixtures', 'look-proof-tokens.json'), 'utf8'))
    const WHITE: RGBA = [255, 255, 255, 1]
    const text = { path: 'main > p', text: 'Plan', color: [119, 119, 119, 1], opacity: 1, backgrounds: [[238, 238, 238, 1]], image: false, excepted: false }
    const wash = { path: 'main > div#row', property: 'background-color', colour: [208, 80, 127, 0.1], backgrounds: [WHITE], allowedBy: [], excepted: false }
    const measureWith = async (colours: unknown[]) => {
      const { page } = fakePage({
        countOf: () => 1,
        collectControls: () => [],
        collectClips: () => [],
        collectTexts: () => [text],
        collectColours: () => colours,
      })
      const ctx = {
        page,
        refs: {},
        hovering: null,
        palette: (t: 'dark' | 'light') => paletteOf(fixture, t),
        combo: { theme: 'light', case: { allow: { pink: ['.dot'] } } },
      }
      return STEPS.measure!({ do: 'measure', scope: 'main', checks: ['contrast', 'colours'] }, ctx as never)
    }
    const r = await measureWith([wash])
    expect(r.problems).toEqual(['contrast 3.86 to 1 for "Plan" at main > p', 'colour rgb(250, 238, 242) at main > div#row (background-color)'])
    expect(r.colours).toBe(1)
    expect((r.failures as { colours: unknown[] }).colours).toHaveLength(1)

    const none = await measureWith([])
    expect(none.problems[0]).toBe('no colour under main could be read (0 found, 0 unmeasured)')

    // a colour the tool cannot read counts as found but not read
    const unread = await measureWith([{ ...wash, colour: null }])
    expect(unread.problems[0]).toBe('no colour under main could be read (1 found, 1 unmeasured)')
    expect(unread.unmeasured).toEqual([{ path: 'main > div#row', reason: 'a colour the tool cannot read' }])
  })

  it('a forced measure runs only overlap and clip', async () => {
    const measureIn = async (combo: object) => {
      const { page } = fakePage({ countOf: () => 1, collectTexts: () => [], collectControls: () => [], collectClips: () => [] })
      const ctx = { page, refs: {}, hovering: null, combo }
      return STEPS.measure!({ do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast'] }, ctx as never)
    }
    expect(Object.keys((await measureIn({ forced: true, case: {} })).failures as object).sort()).toEqual(['clip', 'overlap'])
    expect(Object.keys((await measureIn({ case: {} })).failures as object)).toContain('contrast')
  })
})

describe('unseenItems', () => {
  const answer = {
    needsYou: [{ project: 'garden', items: [{ id: 'soil' }, { id: 'fence' }] }, { project: 'kitchen', items: [{ id: 'jars' }] }],
    notes: [{ project: 'garden', items: [{ id: 'note' }] }],
    done: [{ id: 'old' }],
    history: { closed: 1 },
  }

  it('is empty when every seeded item is in the answer, in any group', () => {
    expect(unseenItems(['soil', 'jars', 'note', 'old'], answer)).toEqual([])
    expect(unseenItems([], answer)).toEqual([])
  })

  it('lists each seeded item the answer lacks, in order', () => {
    expect(unseenItems(['tomatoes', 'soil', 'beans'], answer)).toEqual(['tomatoes', 'beans'])
  })

  it('lists every item when the answer is not the items shape', () => {
    expect(unseenItems(['soil'], null)).toEqual(['soil'])
    expect(unseenItems(['soil'], { needsYou: 'x', notes: [{ items: 'y' }], done: [null] })).toEqual(['soil'])
  })
})

let server: Server | null = null
// one set for the whole file, so each stand-in gets a port no earlier test used: fetch keeps
// idle sockets to a port it has asked, and one to a closed stand-in fails the next request there
const standInPorts = new Set<number>()
afterEach(async () => {
  if (server) await new Promise((done) => server!.close(done))
  server = null
})

/** A small viewer stand-in on 127.0.0.1 at a port from pickPort; it records the paths asked for. */
async function viewerAnswering(status: number, body: unknown): Promise<{ port: number; asked: string[] }> {
  const asked: string[] = []
  const port = await pickPort(portIsFree, standInPorts)
  server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    // no socket outlives an answer, so none can be reused after the stand-in closes
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((done) => server!.listen(port, '127.0.0.1', done))
  return { port, asked }
}

describe('hubVersion', () => {
  it("reads studio's version through the proxy", async () => {
    const { port, asked } = await viewerAnswering(200, { current: '3.15.1' })
    expect(await hubVersion(port)).toBe('3.15.1')
    expect(asked).toEqual(['GET /api/version'])
  })

  it('throws when the answer has no string "current", instead of giving the page an empty version', async () => {
    for (const body of [{}, { current: 3 }, null]) {
      const { port } = await viewerAnswering(200, body)
      await expect(hubVersion(port)).rejects.toThrow(
        `studio's remote entry answered /api/version through the proxy without a version: no string "current" in its answer`,
      )
      await new Promise((done) => server!.close(done))
      server = null
    }
  })

  it('refuses a forbidden port before it asks anything', async () => {
    await expect(hubVersion(4392)).rejects.toBeInstanceOf(UnsafeRunError)
  })
})

describe('confirmSeeded', () => {
  it('resolves when the viewer lists every seeded item', async () => {
    const { port, asked } = await viewerAnswering(200, { needsYou: [{ project: 'garden', items: [{ id: 'soil' }] }], notes: [], done: [] })
    await expect(confirmSeeded(port, ['soil'])).resolves.toBeUndefined()
    expect(asked).toEqual(['GET /api/items'])
  })

  it('stops with UnsafeRunError naming the items the viewer does not list', async () => {
    const { port } = await viewerAnswering(200, { needsYou: [{ project: 'garden', items: [{ id: 'soil' }] }], notes: [], done: [] })
    const refused = confirmSeeded(port, ['soil', 'fence'])
    await expect(refused).rejects.toBeInstanceOf(UnsafeRunError)
    await expect(confirmSeeded(port, ['soil', 'fence'])).rejects.toThrow(
      `the viewer on ${port} does not list fence, which this run seeded: it reads another store than --db`,
    )
  })

  it('stops with UnsafeRunError when the viewer does not answer with items', async () => {
    const { port } = await viewerAnswering(500, { error: 'no' })
    await expect(confirmSeeded(port, ['soil'])).rejects.toThrow(`the viewer on ${port} answered /api/items with 500`)
    await expect(confirmSeeded(port, ['soil'])).rejects.toBeInstanceOf(UnsafeRunError)
  })

  it('refuses a forbidden port before it asks anything', async () => {
    await expect(confirmSeeded(4319, ['soil'])).rejects.toBeInstanceOf(UnsafeRunError)
  })

  it('refuses to confirm nothing: no seeded ask, no request', async () => {
    const { port, asked } = await viewerAnswering(200, { needsYou: [], notes: [], done: [] })
    await expect(confirmSeeded(port, [])).rejects.toThrow('no seeded ask to look for: the viewer cannot be confirmed to read --db')
    await expect(confirmSeeded(port, [])).rejects.toBeInstanceOf(UnsafeRunError)
    expect(asked).toEqual([])
  })
})
