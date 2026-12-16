// @vitest-environment jsdom
// test/dom/runtimes-setup.test.ts
//
// Issue #294, part B, through the real viewer over a real DB and real runtime
// folders and host configs in a scratch home: Settings lists each runtime
// Setup installed, its size and what uses it, and offers ONE explicit action
// that removes the unused ones through the existing Electron bridge's fixed
// `prune-runtimes` target, naming nothing else. Just before it runs, it reads
// the list again and runs only if the button still names what it would remove.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { hooksHome, stageRuntime } from '../hooks-runtime.js'
import { registerHost, releaseRuntime } from '../release-runtime.js'
import { scratchDir } from '../scratch.js'
import type { ReleaseRuntime } from '../release-runtime.js'
import { runtimesAction, runtimesNote } from '../../public/runtimes.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  delete (window as unknown as Record<string, unknown>).agentInboxSetup
})

type InstallResult = { ok: boolean; exitCode: number | null; target: string; timedOut: boolean; cancelled?: boolean; output: string }
type Install = (...args: unknown[]) => Promise<InstallResult>

function bridge(install: Install, available = true): void {
  Object.defineProperty(window, 'agentInboxSetup', {
    configurable: true,
    value: { available: async () => available, install },
  })
}

async function boot(release: ReleaseRuntime): Promise<Database.Database> {
  db = freshDb()
  await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never } })
  await settle()
  return db
}

// Settings → Agents shows one row for the old runtimes, "N old runtimes, SIZE", only while there are any
const row = (): string => {
  const el = document.querySelector<HTMLElement>('.runtimes-row')
  return el && !el.hidden && !el.closest<HTMLElement>('.runtimes-status')!.hidden ? el.querySelector('.settings-row-label')?.textContent ?? '' : ''
}
const removeButton = (): HTMLButtonElement | null => document.querySelector('.runtimes-remove-btn')
const blockText = (): string => document.querySelector('.runtimes-status')?.textContent ?? ''
const result = (): string => document.querySelector('.runtimes-result')?.textContent ?? ''
const idOf = (dir: string): string => dir.slice(dir.lastIndexOf('/') + 1)
const done = (output: string): InstallResult => ({ ok: true, exitCode: 0, target: 'prune-runtimes', timedOut: false, output })

/** A release 2.0.0 app with its own runtime installed, an unused 1.2.2 runtime and Claude's hooks on 1.2.4. */
function ownersMac(): { release: ReleaseRuntime; old: string; hooks: string; current: string } {
  const release = releaseRuntime('2.0.0')
  const current = release.install()
  const old = release.installVersion('1.2.2')
  const hooks = release.installVersion('1.2.4')
  release.registerHooks(hooks)
  return { release, old, hooks, current }
}

describe('Setup lists the runtimes and removes the unused ones (#294)', () => {
  it('counts the unused ones and their size in one row, beside Remove; one in use by hooks or this app is not counted', async () => {
    const { release } = ownersMac()
    bridge(vi.fn<Install>())

    await boot(release)

    expect(row()).toMatch(/^1 old runtime, \d+ KB$/)
    expect(removeButton()?.textContent).toBe('Remove')
    expect(removeButton()?.getAttribute('aria-label')).toMatch(/^Remove 1 old runtime, \d+ KB$/)
    expect(blockText()).not.toMatch(/Removes the|project's own settings/)
  })

  it('removes them through the fixed prune-runtimes target and nothing else, then shows what is left', async () => {
    const { release, old } = ownersMac()
    const install = vi.fn<Install>(async () => {
      rmSync(old, { recursive: true })
      return done(`Removed v1.2.2 (${idOf(old)}).\nRemoved 1 runtime.`)
    })
    bridge(install)
    await boot(release)

    removeButton()!.click()
    await settle()

    // one fixed target, never an id, a path or a list
    expect(install.mock.calls).toEqual([['prune-runtimes']])
    expect(result()).toBe(`Removed v1.2.2 (${idOf(old)}).\nRemoved 1 runtime.`)
    expect(document.querySelector('.runtimes-result')?.classList.contains('success')).toBe(true)
    expect(row()).toBe('')
    expect(removeButton()).toBeNull()
  })

  it('leaves a runtime that changed since Setup installed it out of what Remove removes', async () => {
    const { release } = ownersMac()
    const changed = release.installVersion('1.2.3')
    writeFileSync(join(changed, '.DS_Store'), 'finder\n')
    bridge(vi.fn<Install>())

    await boot(release)

    expect(row()).toMatch(/^1 old runtime, \d+ KB$/)
  })

  // Finder writes a .DS_Store into a folder it opens. The real prune, run as
  // Setup's fixed target runs it, keeps that runtime and says why, removes the
  // one the button named, and the run succeeds.
  it('keeps a runtime that changed since Setup installed it, removes the rest through the real prune, and reports success', async () => {
    const release = releaseRuntime('2.0.0')
    const current = release.install()
    release.register('claude', current)
    const old = release.installVersion('1.2.2-d294')
    const finder = release.installVersion('1.2.3-d294')
    writeFileSync(join(finder, '.DS_Store'), 'finder\n')
    release.registerHooks(release.installVersion('1.2.4-d294'))
    const app = stageRuntime(join(scratchDir('runtimes-app-'), 'payload'), '1.7.0-d294')
    const env = { ...hooksHome().env, HOME: release.home, AGENT_INBOX_RUNTIME_ROOT: release.runtimeRoot }
    const install = vi.fn<Install>(async (target) => {
      const run = spawnSync('/bin/bash', [join(app.dir, 'scripts', 'prune-runtimes.sh'), '--apply'], { encoding: 'utf8', env })
      return { ok: run.status === 0, exitCode: run.status, target: String(target), timedOut: false, output: `${run.stdout}${run.stderr}`.trim() }
    })
    bridge(install)
    await boot(release)
    expect(row()).toMatch(/^1 old runtime, \d+ KB$/)

    removeButton()!.click()
    await settle()

    expect(install.mock.calls).toEqual([['prune-runtimes']])
    expect(result()).toContain(`Removed v1.2.2-d294 (${idOf(old)}).`)
    expect(result()).toContain(`Kept v1.2.3-d294 (${idOf(finder)}): changed since Setup installed it (unmanifested file present in payload: .DS_Store).`)
    expect(document.querySelector('.runtimes-result')?.classList.contains('success')).toBe(true)
    expect(row()).toBe('')
    expect(removeButton()).toBeNull()
  })

  it('names how many it removes when there are several', async () => {
    const release = releaseRuntime('2.0.0')
    release.installVersion('1.2.2')
    release.installVersion('1.2.4')
    bridge(vi.fn<Install>())

    await boot(release)

    expect(row()).toMatch(/^2 old runtimes, \d+ KB$/)
  })

  it('runs nothing when the list changed since it was drawn, and shows the new one', async () => {
    const { release, old } = ownersMac()
    const install = vi.fn<Install>()
    bridge(install)
    await boot(release)

    // an agent registered to the runtime the button names, after it was drawn
    registerHost(release.home, 'claude', join(old, 'bin', 'node'), join(old, 'dist', 'mcp-server.js'))
    removeButton()!.click()
    await settle()

    expect(install).not.toHaveBeenCalled()
    expect(result()).toBe('The runtimes changed, so nothing was removed. Check the list and try again.')
    expect(row()).toBe('')
    expect(removeButton()).toBeNull()
  })

  // the button names a set of runtimes, and runs only while that is still the set
  it.each([
    ['one of the two it names is used now', (release: ReleaseRuntime) => {
      release.installVersion('1.2.2')
      const other = release.installVersion('1.2.4')
      return () => registerHost(release.home, 'claude', join(other, 'bin', 'node'), join(other, 'dist', 'mcp-server.js'))
    }],
    ['another runtime is the unused one now', (release: ReleaseRuntime) => {
      const old = release.installVersion('1.2.2')
      release.registerHooks(release.installVersion('1.2.4'))
      return () => release.registerHooks(old)
    }],
  ])('runs nothing when %s', async (_label, arrange) => {
    const release = releaseRuntime('2.0.0')
    release.install()
    const change = arrange(release)
    const install = vi.fn<Install>()
    bridge(install)
    await boot(release)
    expect(removeButton()).not.toBeNull()

    change()
    removeButton()!.click()
    await settle()

    expect(install).not.toHaveBeenCalled()
    expect(result()).toBe('The runtimes changed, so nothing was removed. Check the list and try again.')
  })

  it('reports a prune that failed as it is, and keeps offering it', async () => {
    const { release, old } = ownersMac()
    bridge(vi.fn<Install>(async () => ({ ok: false, exitCode: 1, target: 'prune-runtimes', timedOut: false, output: `Could not remove v1.2.2 (${idOf(old)}): EACCES: permission denied` })))
    await boot(release)

    removeButton()!.click()
    await settle()

    expect(result()).toContain('Could not remove v1.2.2')
    expect(document.querySelector('.runtimes-result')?.classList.contains('failure')).toBe(true)
    expect(removeButton()?.disabled).toBe(false)
  })

  it.each([
    ['in a browser tab', () => {}],
    ['in an app window Setup is not granted to', () => bridge(vi.fn<Install>(), false)],
  ])('offers no Remove %s, and says where to remove them', async (_label, arrange) => {
    const { release } = ownersMac()
    arrange()

    await boot(release)

    expect(removeButton()).toBeNull()
    expect(row()).toMatch(/^1 old runtime, \d+ KB$/)
    expect(blockText()).toContain('Remove them in the Agent Inbox app.')
  })

  it('offers nothing when a host config cannot be read, and names it', async () => {
    const { release } = ownersMac()
    writeFileSync(join(release.home, '.claude.json'), '{"mcpServers":')
    bridge(vi.fn<Install>())

    await boot(release)

    expect(removeButton()).toBeNull()
    expect(blockText()).toContain("Setup can't tell which runtimes are in use, so it removes none. ~/.claude.json is not valid JSON.")
    expect(row()).toBe('')
  })

  // #708 (the review of #712): a runtimes folder it cannot read is said, not shown as an empty, healthy list
  it.skipIf(process.getuid?.() === 0)('says the list is incomplete when it cannot read the runtimes folder, and offers nothing', async () => {
    const release = releaseRuntime('2.0.0')
    release.installVersion('1.2.2')
    chmodSync(release.runtimeRoot, 0o000)
    bridge(vi.fn<Install>())
    try {
      await boot(release)

      expect(removeButton()).toBeNull()
      expect(row()).toBe('')
      expect(blockText()).toContain("Setup couldn't read all of the runtimes folder, so this list may be missing some. ~/runtime is unreadable (EACCES).")
      expect(document.querySelector<HTMLElement>('.runtimes-status')?.hidden).toBe(false)
    } finally {
      chmodSync(release.runtimeRoot, 0o700)
    }
  })

  it('offers no Remove where this release cannot run the prune, and points at the terminal', async () => {
    const release = releaseRuntime('2.0.0', { pruneScript: false })
    release.installVersion('1.2.2')
    bridge(vi.fn<Install>())

    await boot(release)

    expect(removeButton()).toBeNull()
    expect(blockText()).toContain('Only the released app removes old runtimes. Guide')
    expect(document.querySelector('.runtimes-status button.guide-link')?.getAttribute('data-guide')).toBe('agents')
  })

  // #216: main proves a reloaded window again, which can finish after Setup was built.
  it('offers Remove the next time Settings opens once main allows this window', async () => {
    const { release } = ownersMac()
    let allowed = false
    const install = vi.fn<Install>(async () => done('Nothing to remove.'))
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: async () => allowed, install } })
    await boot(release)
    expect(removeButton()).toBeNull()

    allowed = true
    click(document.getElementById('gear'))
    await settle()
    removeButton()!.click()
    await settle()

    expect(install.mock.calls).toEqual([['prune-runtimes']])
  })

  it('re-reads the runtimes whenever Settings opens, so a removal from a terminal shows up', async () => {
    const { release, old } = ownersMac()
    bridge(vi.fn<Install>())
    await boot(release)
    expect(row()).toMatch(/^1 old runtime, \d+ KB$/)

    rmSync(old, { recursive: true })
    click(document.getElementById('gear'))
    await settle()

    expect(row()).toBe('')
    expect(removeButton()).toBeNull()
  })

  it('shows no block where Setup installed no runtime', async () => {
    const release = releaseRuntime('2.0.0')
    bridge(vi.fn<Install>())

    await boot(release)

    expect(document.querySelector<HTMLElement>('.runtimes-status')?.hidden).toBe(true)
  })
})

describe('runtimesAction (#294)', () => {
  it('offers nothing unless the viewer could tell what uses each runtime, whatever the entries say', () => {
    const entries = [{ runtimeId: 'a', version: '1.2.2', bytes: 1000, status: 'unused', usedBy: [] }]
    expect(runtimesAction({ state: 'ok', removable: true, entries })?.ids).toEqual(['a'])
    expect(runtimesAction({ state: 'unknown', removable: true, entries })).toBeNull()
  })
})

describe('runtimesNote on a list Setup could not read all of (#708)', () => {
  const entries = [{ runtimeId: 'a', version: '1.2.2', bytes: 1000, status: 'unused', usedBy: [] }]
  const incomplete = { file: '~/.agent-inbox/runtime', reason: 'is unreadable (EACCES)', count: 1 }
  const lead = "Setup couldn't read all of the runtimes folder, so this list may be missing some."

  it('says so beside the button, with the path and the fixed words, and counts the rest', () => {
    expect(runtimesNote({ state: 'ok', removable: true, entries, incomplete }, true)).toBe(`${lead} ~/.agent-inbox/runtime is unreadable (EACCES).`)
    expect(runtimesNote({ state: 'ok', removable: true, entries, incomplete: { ...incomplete, count: 3 } }, true))
      .toBe(`${lead} ~/.agent-inbox/runtime is unreadable (EACCES) (and 2 more).`)
    // an empty list is the case it exists for
    expect(runtimesNote({ state: 'ok', removable: true, entries: [], incomplete }, true)).toContain(lead)
    // and it follows whatever else the block says
    expect(runtimesNote({ state: 'ok', removable: true, entries, incomplete }, false)).toBe(`Remove them in the Agent Inbox app. ${lead} ~/.agent-inbox/runtime is unreadable (EACCES).`)
    expect(runtimesNote({ state: 'unknown', unreadable: '~/.claude.json', reason: 'is not valid JSON', entries, incomplete }, true))
      .toBe(`Setup can't tell which runtimes are in use, so it removes none. ~/.claude.json is not valid JSON. ${lead} ~/.agent-inbox/runtime is unreadable (EACCES).`)
  })

  it('offers no Remove while the list is incomplete, whatever else it shows', () => {
    expect(runtimesAction({ state: 'ok', removable: true, entries, incomplete })).toBeNull()
    expect(runtimesAction({ state: 'ok', removable: true, entries })?.ids).toEqual(['a'])
    // the note still says why there is no button
    expect(runtimesNote({ state: 'ok', removable: true, entries, incomplete }, true)).toContain(lead)
  })

  it('says nothing more when everything was read, and never calls a half-formed report a complete one', () => {
    expect(runtimesNote({ state: 'ok', removable: true, entries: [], incomplete: undefined }, true)).toBeNull()
    expect(runtimesNote({ state: 'ok', removable: true, entries: [] }, true)).toBeNull()
    for (const bad of [null, 'x', 7, [], {}, { file: 42, reason: 'x' }, { file: 'x' }]) {
      expect(runtimesNote({ state: 'ok', removable: true, entries: [], incomplete: bad }, true), JSON.stringify(bad)).toBe(bad && typeof bad === 'object' && !Array.isArray(bad) ? lead : null)
    }
  })
})
