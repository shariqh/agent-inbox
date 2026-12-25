// test/look-proof-cli.test.ts: the proof tool's command (scripts/look-proof/proof.mjs): its arguments and
// their exact errors, run as a real command; the page it attaches to; and the report it writes. No viewer
// or browser starts here: every command run below stops at its arguments.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyMeasure, parseRunArgs, pickViewerPage, pollsIn, reportOf, startSource, type ComboResult } from '../scripts/look-proof/proof.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'look-proof', 'proof.mjs')
// outside the repository; nothing is written there, as every run below stops at its arguments
const OUT = '/tmp/look-proof-cli-out'

afterEach(removeScratchDirs)

// asynchronous, as launch-locale-probe.test.ts runs its command
function runIn(env: NodeJS.ProcessEnv | undefined, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 30_000, env }, (error, stdout, stderr) => {
      done({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
  })
}
const run = (...args: string[]) => runIn(undefined, ...args)

describe('the run command refuses bad arguments', () => {
  it.each([
    [['run'], '--out is required'],
    [['run', '--out', OUT, '--size', '800x600'], '--size must be one of 1440x900, 1000x700'],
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
    expect(result.stderr).toBe('look-proof: attach mode runs one combination on one fresh store, not 4: '
      + 'pick one --theme and one --size (and one case and view), and start the app on a new database for each run\n')
    const two = await run('run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--theme', 'dark')
    expect(two.stderr).toMatch(/^look-proof: attach mode runs one combination on one fresh store, not 2: /)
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

  it('refuses an unknown option and a missing command', async () => {
    const unknown = await run('run', '--out', OUT, '--colour', 'red')
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toMatch(/^look-proof: .*--colour/)
    const none = await run()
    expect(none.status).toBe(1)
    expect(none.stderr).toMatch(/^look-proof: usage: /)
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
})
