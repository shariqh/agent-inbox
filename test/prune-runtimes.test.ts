// Issue #294: Setup removes the runtimes nothing uses. Each Setup runtime under
// ~/.agent-inbox/runtime/<id>/ is about 171 MB, and the installer prunes only
// during an install, keeping the newest previous one.
//
// ONE rule says what "uses" means for every prune (scripts/runtime-config.mjs):
// a host config naming a runtime's id anywhere, or a launcher in it resolving
// into the runtime's directory, or a running process naming the id.
// scripts/prune-runtimes.sh applies it: a dry run that changes nothing, then
// --apply under the shared setup lock, removing each unused runtime through
// runtime-payload.mjs prune (#211/#214 trash semantics). A host config that
// cannot be read means nothing is removed at all.
import { afterEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hooksHome, installRuntime, installStaged, stageRuntime } from './hooks-runtime.js'
import type { HooksHome, StagedRuntime } from './hooks-runtime.js'
import {
  AGENT_USE_SHAPES,
  agentNotUses,
  agentShim,
  configFiles,
  hooksOf,
  launcher,
  madeProfile,
  meshctlShim,
  meshPaths,
  notUses,
  readableAgain,
  UNREADABLE_AGENT_FILES,
  UNREADABLE_CONFIGS,
  USE_SHAPES,
  writeUse,
  commentedOpencode,
  opencodeServers,
  opencodeXdgFiles,
  writeJson,
  writePrivate,
} from './runtime-uses.js'
import { accentedRoot, RUNTIME_SPELLINGS } from './runtime-spellings.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const REPO = resolve(import.meta.dirname, '..')
const CONFIG_CLI = join(REPO, 'scripts', 'runtime-config.mjs')
const SCRIPT = join(REPO, 'scripts', 'prune-runtimes.sh')

interface ProcessEntry { pid: number; ppid: number; command: string }
type ProcessList = { ok: true; processes: ProcessEntry[] } | { ok: false; reason: string }
// The pieces no CLI exposes: the whole-name match, the process scan, and the
// verdicts with a process list a test chooses.
const config = (await import(pathToFileURL(CONFIG_CLI).href)) as {
  runtimeIdInText(text: string, runtimeId: string): boolean
  processesUsingRuntime(processes: ProcessEntry[], runtimeId: string, selfPid?: number): number[]
  listProcesses(options?: { psBin?: string }): ProcessList
  findUnusedRuntimes(options: { runtimeRoot: string; home: string; current?: string | null; processList?: () => ProcessList }): unknown
}
const { createSetupProcessRunner } = createRequire(import.meta.url)('../electron/setup-process.cjs') as {
  createSetupProcessRunner(options?: { env?: NodeJS.ProcessEnv }): {
    start(operation: { repoRoot: string; target: string; runtime: null }): Promise<{
      ok: boolean
      exitCode: number | null
      output: string
      target: string
    }>
  }
}

// Versions no other test file stages: a runtime id is content-derived, and a
// process another file runs from a runtime with the same id would count here.
// The worker's pid keeps them apart from this same file running at the same
// time in another checkout's suite, as concurrent builders do (#471).
const RUN = `r${process.pid}`
const OLD = `1.2.2-p294.${RUN}`
const OLDER_HOOKS = `1.2.4-p294.${RUN}`
const CHANGED = `1.2.3-p294.${RUN}`
const EDITED = `1.2.1-p294.${RUN}`
const APP = `1.7.0-p294.${RUN}`

// #471: these tests run prune-runtimes.sh (a node per check, and ps) two or
// three times in a row, which took 10-15 s under full-suite load
const PRUNE_RUNS_MS = 60_000

const live = new Set<ChildProcess>()

afterEach(() => {
  for (const child of live) {
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  live.clear()
  removeScratchDirs()
})

interface Fixture {
  h: HooksHome
  /** the app's own runtime payload, which prune-runtimes.sh runs from, as Setup runs it */
  app: StagedRuntime
}

function fixture(): Fixture {
  return { h: hooksHome(), app: stageRuntime(join(scratchDir('prune-app-'), 'payload'), APP) }
}

interface Run { status: number | null; stdout: string; stderr: string }

function prune(f: Fixture, args: string[] = [], env: NodeJS.ProcessEnv = f.h.env): Run {
  const result = spawnSync('/bin/bash', [join(f.app.dir, 'scripts', 'prune-runtimes.sh'), ...args], { encoding: 'utf8', env })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

interface Verdicts {
  status: 'ok' | 'unknown'
  reason?: string
  runtimes: Array<{ runtimeId: string; version: string | null; verdict: string; usedBy: string[]; pids: number[]; problem?: string }>
}

function unused(f: Fixture, extra: string[] = []): Verdicts {
  const result = spawnSync(process.execPath, [
    CONFIG_CLI, 'unused', '--runtime-root', f.h.runtimeRoot, '--home', f.h.home, ...extra,
  ], { encoding: 'utf8', env: f.h.env })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as Verdicts
}

function verdictOf(f: Fixture, runtimeId: string): Verdicts['runtimes'][number] | undefined {
  const verdicts = unused(f)
  // an unknown listing has no runtimes: say why rather than report undefined
  expect(verdicts.status, verdicts.reason).toBe('ok')
  return verdicts.runtimes.find((runtime) => runtime.runtimeId === runtimeId)
}

function references(f: Fixture, runtimeId: string): { status: string; matches: Array<{ file: string }> } {
  const result = spawnSync(process.execPath, [
    CONFIG_CLI, 'references', '--runtime-root', f.h.runtimeRoot, '--runtime-id', runtimeId, '--home', f.h.home,
  ], { encoding: 'utf8', env: f.h.env })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as { status: string; matches: Array<{ file: string }> }
}

const files = (h: HooksHome) => configFiles(h.home)

/** A real process whose command line names `path`, the way an MCP server started from a runtime does. */
async function runFrom(path: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready'); setInterval(() => {}, 1000)", path], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  live.add(child)
  await new Promise<void>((ready, failed) => {
    child.stdout!.once('data', () => ready())
    child.once('error', failed)
  })
  return child
}

/** Every entry under `root`, with what a write, a lock or a trash cleanup would change. */
function snapshot(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const st = lstatSync(path)
      out.push(`${path}:${st.isDirectory() ? 'd' : st.isSymbolicLink() ? 'l' : 'f'}:${st.size}:${st.mtimeMs}`)
      if (st.isDirectory()) walk(path)
    }
  }
  walk(root)
  return out
}

const runtimes = (h: HooksHome): string[] => readdirSync(h.runtimeRoot).sort()

describe('what counts as using a runtime (#294)', () => {
  // Every shape keeps the runtime it names, and the installer's own gate
  // (`references`, used after an install) agrees.
  it.each(USE_SHAPES)('%s keeps the runtime it names', (_label, shape) => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const use = shape(old.dir, f.h.home)
    const { file, label } = use
    writeUse(use)

    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: [label] })
    const gate = references(f, old.runtimeId)
    expect(gate.status).toBe('referenced')
    // one match per launcher that uses it, all in the one file
    expect([...new Set(gate.matches.map((match) => match.file))]).toEqual([file])
  })

  // opencode's config is read under ~/.config and under an absolute
  // XDG_CONFIG_HOME: the installer's and opencode's environments can differ.
  it('reads opencode\'s config under an absolute XDG_CONFIG_HOME as well as ~/.config', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const xdg = join(scratchDir('opencode-xdg-'), 'config')
    mkdirSync(join(xdg, 'opencode'), { recursive: true })
    writeFileSync(opencodeXdgFiles(xdg).jsonc, commentedOpencode([join(old.dir, 'bin', 'node'), join(old.dir, 'dist', 'mcp-server.js')]))
    const withXdg: Fixture = { ...f, h: { ...f.h, env: { ...f.h.env, XDG_CONFIG_HOME: xdg } } }

    expect(verdictOf(withXdg, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['OpenCode'] })
    expect(references(withXdg, old.runtimeId).status).toBe('referenced')
    // not named by this environment: only ~/.config is read
    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'unused' })
  })

  // opencode opens a project's folder by its id, so a project folder that is searchable but cannot be listed
  // may hold the config that uses a runtime: nothing is removed, and the folder is named, never its contents
  it.skipIf(process.getuid?.() === 0)('removes nothing when opencode\'s project folder cannot be listed, though a config in it uses the runtime', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const folder = join(f.h.home, '.config', 'opencode', 'project')
    writeJson(join(folder, 'prj_abc123', 'opencode.json'), opencodeServers([join(old.dir, 'bin', 'node'), join(old.dir, 'dist', 'mcp-server.js')]))
    chmodSync(folder, 0o111)
    try {
      const verdicts = unused(f)
      expect(verdicts).toMatchObject({ status: 'unknown', runtimes: [] })
      expect(verdicts.reason).toContain(`${folder} is unreadable (EACCES)`)
      expect(references(f, old.runtimeId).status).toBe('unknown')
      const applied = prune(f, ['--apply'])
      expect(applied.status).toBe(1)
      expect(applied.stderr).toContain(`${folder} is unreadable (EACCES)`)
      expect(applied.stderr).toContain('Nothing was removed')
      expect(runtimes(f.h)).toEqual([old.runtimeId])
      expect(prune(f).stdout).not.toContain('Would remove')
    } finally {
      chmodSync(folder, 0o755)
    }
    // listable again, the config is read and keeps the runtime
    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['OpenCode'] })
  })

  // opencode takes OPENCODE_CONFIG_DIR as its whole global folder, and resolves a relative one
  // (or a relative XDG_CONFIG_HOME) from its own working directory, which this cannot know: nothing is removed.
  it('reads an absolute OPENCODE_CONFIG_DIR, and keeps everything for a relative one', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const dir = join(scratchDir('opencode-dir-'), 'cfg')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'opencode.jsonc'), commentedOpencode([join(old.dir, 'bin', 'node'), join(old.dir, 'dist', 'mcp-server.js')]))
    const withDir: Fixture = { ...f, h: { ...f.h, env: { ...f.h.env, OPENCODE_CONFIG_DIR: dir } } }
    expect(verdictOf(withDir, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['OpenCode'] })
    expect(references(withDir, old.runtimeId).status).toBe('referenced')

    for (const name of ['OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) {
      const relative: Fixture = { ...f, h: { ...f.h, env: { ...f.h.env, [name]: 'relative/config' } } }
      const verdicts = unused(relative)
      expect(verdicts.status).toBe('unknown')
      expect(verdicts.reason).toContain(`${name} is not an absolute path`)
      expect(verdicts.reason).not.toContain('relative/config')
      expect(references(relative, old.runtimeId).status).toBe('unknown')
      const applied = prune(relative, ['--apply'])
      expect(applied.status).toBe(1)
      expect(applied.stderr).toContain(`${name} is not an absolute path`)
      expect(runtimes(f.h)).toEqual([old.runtimeId])
    }
    // an empty variable is unset
    const empty: Fixture = { ...f, h: { ...f.h, env: { ...f.h.env, XDG_CONFIG_HOME: '', OPENCODE_CONFIG_DIR: '' } } }
    expect(verdictOf(empty, old.runtimeId)).toMatchObject({ verdict: 'unused' })
  })

  it('removes nothing when opencode\'s config under XDG_CONFIG_HOME is broken, and names it', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const xdg = join(scratchDir('opencode-xdg-'), 'config')
    mkdirSync(join(xdg, 'opencode'), { recursive: true })
    writeFileSync(opencodeXdgFiles(xdg).json, '{"mcp": {"servers": {"x": {"environment": {"TOKEN": s3cret-value}}}}}')
    const withXdg: Fixture = { ...f, h: { ...f.h, env: { ...f.h.env, XDG_CONFIG_HOME: xdg } } }

    const verdicts = unused(withXdg)
    expect(verdicts.status).toBe('unknown')
    expect(verdicts.reason).toContain(`${opencodeXdgFiles(xdg).json} is not valid JSON`)
    expect(verdicts.reason).not.toContain('s3cret')
    expect(prune(withXdg, ['--apply']).status).toBe(1)
    expect(runtimes(f.h)).toEqual([old.runtimeId])
  })

  // A path naming the id that is not there does not use it, nor does a config
  // key or a longer name. Another root's copy of the same id does (USE_SHAPES).
  it('does not count a path to nothing, a config key or a longer name', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const other = installRuntime(f.h, OLDER_HOOKS)
    for (const { file, value } of notUses(old.dir, f.h.home)) writeJson(file, value)
    writeJson(files(f.h).settings, hooksOf(other.dir))

    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'unused', usedBy: [], pids: [] })
    expect(verdictOf(f, other.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['Claude Code settings'] })
    expect(references(f, old.runtimeId).status).toBe('unreferenced')
  })

  // A folder is compared by (dev, ino), never by how a path spells it: on
  // macOS each of these reaches the runtime, whatever its string says. Once
  // as a path naming the id (a), once as a shortcut that does not (b).
  for (const [label, spell, here] of RUNTIME_SPELLINGS) {
    it.skipIf(!here)(`keeps a runtime a launcher reaches through ${label}`, () => {
      const f = fixture()
      const h = { ...f.h, runtimeRoot: accentedRoot(f.h.home) }
      const old = installRuntime(h, OLD)
      writeJson(files(h).claude, { mcpServers: { inbox: { command: spell(join(old.dir, 'bin', 'node')), args: [spell(join(old.dir, 'dist', 'mcp-server.js'))] } } })

      expect(verdictOf({ ...f, h }, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['Claude Code'] })
      expect(references({ ...f, h }, old.runtimeId).status).toBe('referenced')

      const shortcut = join(h.home, 'inbox-node')
      symlinkSync(spell(join(old.dir, 'bin', 'node')), shortcut)
      writeJson(files(h).claude, { mcpServers: { inbox: { command: shortcut, args: ['/opt/x/server.js'] } } })
      expect(verdictOf({ ...f, h }, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['Claude Code'] })
    })
  }

  // Errors only ever keep: a path stat refuses for another reason than absence.
  it.skipIf(process.getuid?.() === 0)('keeps a runtime that a path stat cannot follow names (EACCES)', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const locked = join(f.h.home, 'locked')
    mkdirSync(join(locked, old.runtimeId, 'bin'), { recursive: true })
    writeJson(files(f.h).claude, { mcpServers: { inbox: { command: join(locked, old.runtimeId, 'bin', 'node') } } })
    chmodSync(locked, 0o000)
    try {
      expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: ['Claude Code'] })
      expect(references(f, old.runtimeId).status).toBe('referenced')
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it.skipIf(process.getuid?.() === 0)('keeps every runtime when a launcher path stat cannot follow lies in the runtime root', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const other = installRuntime(f.h, OLDER_HOOKS)
    const locked = join(f.h.runtimeRoot, '.locked')
    mkdirSync(locked)
    symlinkSync(join(old.dir, 'bin', 'node'), join(locked, 'inbox-node'))
    writeJson(files(f.h).copilot, { mcpServers: { inbox: { command: join(locked, 'inbox-node') } } })
    chmodSync(locked, 0o000)
    try {
      expect(unused(f).runtimes.map((r) => [r.runtimeId, r.verdict])).toEqual(
        [[old.runtimeId, 'used'], [other.runtimeId, 'used']].sort(([a], [b]) => (a! < b! ? -1 : 1)),
      )
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  // `references` names the files, never what is in them: a hook's one
  // command string can carry a token.
  it('says which host config files use a runtime, never what is in them', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    writeJson(files(f.h).settings, { hooks: { Stop: [{ hooks: [{ type: 'command', command: `SLACK_TOKEN=xoxb-s3cret ${join(old.dir, 'bin', 'node')} ${join(old.dir, 'dist', 'hook-cli.js')} stop` }] }] } })
    const ask = (extra: string[]) => spawnSync(process.execPath, [
      CONFIG_CLI, 'references', '--runtime-root', f.h.runtimeRoot, '--runtime-id', old.runtimeId, '--home', f.h.home, ...extra,
    ], { encoding: 'utf8', env: f.h.env })

    const full = ask([])
    expect(full.status, full.stderr).toBe(0)
    expect(full.stdout).not.toContain('s3cret')
    expect((JSON.parse(full.stdout) as { matches: unknown[] }).matches).toEqual([{ file: files(f.h).settings, label: 'Claude Code settings' }])
    // what the installer asks for: the answer alone
    const status = ask(['--status'])
    expect(status.status, status.stderr).toBe(0)
    expect(status.stdout).toBe('referenced\n')
  })

  it('finds nothing in host configs that are not there', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)

    expect(unused(f)).toEqual({
      status: 'ok',
      runtimes: [{ runtimeId: old.runtimeId, version: OLD, verdict: 'unused', usedBy: [], pids: [] }],
    })
    expect(references(f, old.runtimeId).status).toBe('unreferenced')
  })

  it.each(UNREADABLE_CONFIGS)('removes nothing at all when a host config %s', (_label, arrange, why) => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const culprit = arrange(f.h.home)

    const verdicts = unused(f)
    expect(verdicts.status).toBe('unknown')
    expect(verdicts.reason).toContain(culprit)
    expect(verdicts.reason).toContain(why)
    expect(verdicts.runtimes).toEqual([])
    expect(references(f, old.runtimeId).status).toBe('unknown')

    const applied = prune(f, ['--apply'])
    expect(applied.status).toBe(1)
    expect(applied.stderr).toContain(culprit)
    expect(applied.stderr).toContain(why)
    expect(applied.stderr).toContain('Nothing was removed')
    // says why without quoting the file, which can hold a secret
    expect(applied.stderr + applied.stdout).not.toContain('s3cret')
    expect(runtimes(f.h)).toEqual([old.runtimeId])
  })

  it.skipIf(process.getuid?.() === 0)('removes nothing at all when a host config cannot be read', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    writeJson(files(f.h).claude, {})
    chmodSync(files(f.h).claude, 0o000)
    try {
      expect(unused(f)).toMatchObject({ status: 'unknown', runtimes: [] })
      expect(prune(f, ['--apply']).status).toBe(1)
      expect(runtimes(f.h)).toEqual([old.runtimeId])
    } finally {
      chmodSync(files(f.h).claude, 0o644)
    }
  })
})

// #695: unslop, unslop-code and every made agent start from the runtime that
// set them up, so their start profiles and shims use it as a host config does.
describe('mesh agents\' start profiles and shims use a runtime (#695)', { timeout: PRUNE_RUNS_MS }, () => {
  it.each(AGENT_USE_SHAPES)('%s keeps the runtime it names', (_label, shape) => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const label = shape(old.dir, f.h.home)

    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'used', usedBy: [label] })
    expect(references(f, old.runtimeId).status).toBe('referenced')
  })

  it('does not count a profile meshctl never reads, a file that is no shim, or a runtime that is not there', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    agentNotUses(old.dir, f.h.home)

    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'unused', usedBy: [], pids: [] })
    expect(references(f, old.runtimeId).status).toBe('unreferenced')
  })

  it('reads the mesh dir AGENT_INBOX_MESH_DIR names as well as the default one', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const other = installRuntime(f.h, OLDER_HOOKS)
    const meshDir = scratchDir('prune-mesh-')
    writePrivate(join(meshDir, 'mesh', 'wrappers', 'digest.json'), madeProfile(old.dir, 'digest'))
    writePrivate(join(meshPaths(f.h.home).wrappers, 'action-items.json'), madeProfile(other.dir, 'action-items'))

    const result = spawnSync(process.execPath, [CONFIG_CLI, 'unused', '--runtime-root', f.h.runtimeRoot, '--home', f.h.home], {
      encoding: 'utf8', env: { ...f.h.env, AGENT_INBOX_MESH_DIR: meshDir },
    })
    expect(result.status, result.stderr).toBe(0)
    expect((JSON.parse(result.stdout) as Verdicts).runtimes.map((r) => [r.runtimeId, r.verdict, r.usedBy])).toEqual([
      [old.runtimeId, 'used', ['agent digest']],
      [other.runtimeId, 'used', ['agent action-items']],
    ].sort(([a], [b]) => (a! < b! ? -1 : 1)))
  })

  it.each(UNREADABLE_AGENT_FILES)('removes nothing at all when %s is there, and names it without quoting it', (_label, arrange, why) => {
    if (process.getuid?.() === 0) return // root reads it anyway
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const culprit = arrange(f.h.home)
    try {
      const verdicts = unused(f)
      expect(verdicts).toMatchObject({ status: 'unknown', runtimes: [] })
      expect(verdicts.reason).toBe(`${culprit} ${why}`)
      expect(references(f, old.runtimeId).status).toBe('unknown')

      const applied = prune(f, ['--apply'])
      expect(applied.status).toBe(1)
      expect(applied.stderr).toContain(`${culprit} ${why}`)
      expect(applied.stderr).toContain('Nothing was removed')
      expect(applied.stderr + applied.stdout).not.toContain('s3cret')
      expect(runtimes(f.h)).toEqual([old.runtimeId])
    } finally {
      readableAgain(f.h.home)
    }
  })

  it('keeps the runtime an agent starts from, says which agent, and removes it once the agent starts from another', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const current = installRuntime(f.h, OLDER_HOOKS)
    const profile = join(meshPaths(f.h.home).wrappers, 'action-items.json')
    writePrivate(profile, madeProfile(old.dir, 'action-items'))
    writePrivate(join(meshPaths(f.h.home).bin, 'unslop'), agentShim('unslop', old.dir, join(f.h.home, '.agent-inbox')), 0o755)
    writePrivate(join(meshPaths(f.h.home).bin, 'meshctl'), meshctlShim(current.dir), 0o755)

    const kept = prune(f, ['--apply'])
    expect(kept.status, kept.stderr).toBe(0)
    expect(kept.stdout).toContain(`Kept v${OLD} (${old.runtimeId}): used by agent action-items, agent unslop.`)
    expect(kept.stdout).toContain(`Kept v${OLDER_HOOKS} (${current.runtimeId}): used by the meshctl command.`)
    expect(runtimes(f.h)).toEqual([old.runtimeId, current.runtimeId].sort())

    writePrivate(profile, madeProfile(current.dir, 'action-items'))
    writePrivate(join(meshPaths(f.h.home).bin, 'unslop'), agentShim('unslop', current.dir, join(f.h.home, '.agent-inbox')), 0o755)
    const removed = prune(f, ['--apply'])
    expect(removed.status, removed.stderr).toBe(0)
    expect(removed.stdout).toContain(`Removed v${OLD} (${old.runtimeId}).`)
    expect(runtimes(f.h)).toEqual([current.runtimeId])
  })
})

describe('the running-process check (#294)', { timeout: PRUNE_RUNS_MS }, () => {
  // Real-shaped ids from the manifest tool itself: a prerelease version made
  // of one id's tail gives a second id that begins with the first.
  function prefixPair(f: Fixture): { short: StagedRuntime; long: StagedRuntime } {
    const short = installRuntime(f.h, OLD)
    const long = installRuntime(f.h, short.runtimeId.slice('agent-inbox-runtime-'.length))
    expect(long.runtimeId.startsWith(short.runtimeId)).toBe(true)
    expect(long.runtimeId).not.toBe(short.runtimeId)
    return { short, long }
  }

  it('matches an id only as a whole name: /<id>/, /<id> at the end, never a prefix or suffix of a longer one', () => {
    const id = 'agent-inbox-runtime-1.2.2-darwin-arm64-b5fa4deef289134b'
    const longer = `agent-inbox-runtime-1.2.2-darwin-arm64-b5fa4deef289134b-darwin-arm64-36270557cd82e2ab`
    const root = '/Users/me/.agent-inbox/runtime'

    expect(config.runtimeIdInText(`${root}/${id}/bin/node ${root}/${id}/dist/mcp-server.js`, id)).toBe(true)
    expect(config.runtimeIdInText(`node --cwd ${root}/${id}`, id)).toBe(true)
    expect(config.runtimeIdInText(`AGENT_INBOX_RUNTIME=${id}`, id)).toBe(true)
    expect(config.runtimeIdInText(`'${root}/${id}/dist/watch-cli.js'`, id)).toBe(true)
    expect(config.runtimeIdInText(`${root}/${longer}/bin/node`, id)).toBe(false)
    expect(config.runtimeIdInText(`${root}/${id}.old/bin/node`, id)).toBe(false)
    expect(config.runtimeIdInText(`${root}/my-${id}/bin/node`, id)).toBe(false)
    expect(config.runtimeIdInText(`${root}/${longer}/bin/node`, longer)).toBe(true)
  })

  it('counts every process naming the id, except the checker and its own ancestors', () => {
    const id = 'agent-inbox-runtime-1.2.2-darwin-arm64-b5fa4deef289134b'
    const longer = `${id}-darwin-arm64-36270557cd82e2ab`
    const at = (runtime: string, entry: string) => `/Users/me/.agent-inbox/runtime/${runtime}/${entry}`
    const processes: ProcessEntry[] = [
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 10, ppid: 1, command: `${at(longer, 'bin/node')} ${at(longer, 'dist/mcp-server.js')}` },
      { pid: 11, ppid: 1, command: `${at(id, 'bin/node')} ${at(id, 'dist/watch-cli.js')} item 7` },
      // the prune itself names the id it rechecks
      { pid: 20, ppid: 1, command: `/bin/bash prune-runtimes.sh --apply` },
      { pid: 21, ppid: 20, command: `node runtime-config.mjs unused --runtime-id ${id}` },
    ]

    expect(config.processesUsingRuntime(processes, id, 21)).toEqual([11])
    expect(config.processesUsingRuntime(processes, longer, 21)).toEqual([10])
    expect(config.processesUsingRuntime(processes.filter((p) => p.pid !== 11), id, 21)).toEqual([])
  })

  it('lists this process, and fails rather than guess when ps is missing or says something else', () => {
    const listed = config.listProcesses()
    expect(listed.ok).toBe(true)
    if (listed.ok) expect(listed.processes.some((p) => p.pid === process.pid && p.ppid > 0)).toBe(true)

    expect(config.listProcesses({ psBin: join(scratchDir('no-ps-'), 'ps') })).toMatchObject({ ok: false })
    const fake = join(scratchDir('fake-ps-'), 'ps')
    writeFileSync(fake, '#!/bin/sh\necho "  1 0 /sbin/launchd"\n')
    chmodSync(fake, 0o755)
    expect(config.listProcesses({ psBin: fake })).toMatchObject({ ok: false, reason: expect.stringMatching(/did not list this process/) })
  })

  it('removes nothing at all when the running processes cannot be listed', () => {
    const f = fixture()
    installRuntime(f.h, OLD)
    const failing = () => ({ ok: false as const, reason: 'ps failed (EACCES)' })

    expect(config.findUnusedRuntimes({ runtimeRoot: f.h.runtimeRoot, home: f.h.home, processList: failing })).toEqual({
      status: 'unknown',
      reason: 'the running processes cannot be listed: ps failed (EACCES)',
      runtimes: [],
    })
    // and a listing it can read decides as the CLI does
    const listed = () => ({ ok: true as const, processes: [{ pid: process.pid, ppid: 1, command: 'vitest' }] })
    expect(config.findUnusedRuntimes({ runtimeRoot: f.h.runtimeRoot, home: f.h.home, processList: listed })).toMatchObject({ status: 'ok', runtimes: [{ verdict: 'unused' }] })
  })

  it('keeps a runtime a running process uses, and removes it once that process is gone', async () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const server = await runFrom(join(old.dir, 'dist', 'mcp-server.js'))

    expect(verdictOf(f, old.runtimeId)).toMatchObject({ verdict: 'in-use', pids: [server.pid] })
    const kept = prune(f, ['--apply'])
    expect(kept.status, kept.stderr).toBe(0)
    expect(kept.stdout).toContain(`Kept v${OLD} (${old.runtimeId}): in use by a running process (pid ${server.pid}).`)
    expect(runtimes(f.h)).toEqual([old.runtimeId])

    process.kill(server.pid!, 'SIGKILL')
    await new Promise((gone) => server.once('exit', gone))
    const removed = prune(f, ['--apply'])
    expect(removed.status, removed.stderr).toBe(0)
    expect(removed.stdout).toContain(`Removed v${OLD} (${old.runtimeId}).`)
    expect(existsSync(old.dir)).toBe(false)
  })

  it.each([
    ['the longer id is in use', 'long'],
    ['the shorter id is in use', 'short'],
  ] as const)('tells two real runtime ids apart where one begins the other: %s', async (_label, used) => {
    const f = fixture()
    const pair = prefixPair(f)
    const inUse = pair[used]
    const free = used === 'long' ? pair.short : pair.long
    const server = await runFrom(join(inUse.dir, 'bin', 'node'))

    const applied = prune(f, ['--apply'])

    expect(applied.status, applied.stderr).toBe(0)
    expect(applied.stdout).toContain(`(${inUse.runtimeId}): in use by a running process (pid ${server.pid}).`)
    expect(applied.stdout).toContain(`Removed v${free.version} (${free.runtimeId}).`)
    expect(runtimes(f.h)).toEqual([inUse.runtimeId])
  })
})

describe('prune-runtimes.sh (#294)', { timeout: PRUNE_RUNS_MS }, () => {
  it('a dry run lists what --apply would remove and changes nothing: no lock, no trash cleanup, no write', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const hooks = installRuntime(f.h, OLDER_HOOKS)
    writeJson(files(f.h).settings, hooksOf(hooks.dir))
    // what an interrupted earlier prune left behind (#211)
    mkdirSync(join(f.h.runtimeRoot, `.trash-${old.runtimeId}-AbCdEf`, old.runtimeId), { recursive: true })
    const home = snapshot(f.h.home)
    const app = snapshot(f.app.dir)

    const dry = prune(f)

    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain(`Would remove v${OLD} (${old.runtimeId}).`)
    expect(dry.stdout).toContain(`Kept v${OLDER_HOOKS} (${hooks.runtimeId}): used by Claude Code settings.`)
    expect(dry.stdout).toContain('Dry run: nothing was removed. Run it again with --apply to remove 1 runtime.')
    expect(snapshot(f.h.home)).toEqual(home)
    expect(snapshot(f.app.dir)).toEqual(app)
    expect(existsSync(join(f.h.home, '.agent-inbox', 'install-agents.lock'))).toBe(false)
  })

  // The owner's Mac before its hooks moved to a checkout: 1.2.2 unused, 1.2.4
  // still running Claude's hooks, and this app's own runtime installed.
  it('removes only what nothing uses, through the runtime prune, and keeps this app\'s and the hooks\' runtimes', () => {
    const f = fixture()
    const current = installStaged(f.h, f.app)
    const old = installRuntime(f.h, OLD)
    const hooks = installRuntime(f.h, OLDER_HOOKS)
    writeJson(files(f.h).settings, hooksOf(hooks.dir))
    writeJson(files(f.h).claude, { mcpServers: { 'agent-inbox': launcher(current.dir) } })
    const leftover = join(f.h.runtimeRoot, `.trash-${old.runtimeId}-AbCdEf`)
    mkdirSync(join(leftover, old.runtimeId), { recursive: true })

    const applied = prune(f, ['--apply'])

    expect(applied.status, applied.stderr).toBe(0)
    // one line per runtime, in runtime id order, then what was removed
    expect(applied.stdout.trim().split('\n')).toEqual([
      `Removed v${OLD} (${old.runtimeId}).`,
      `Kept v${OLDER_HOOKS} (${hooks.runtimeId}): used by Claude Code settings.`,
      `Kept v${APP} (${current.runtimeId}): the runtime this prune runs from.`,
      'Removed 1 runtime.',
    ])
    expect(runtimes(f.h)).toEqual([current.runtimeId, hooks.runtimeId].sort())
    // the prune's #211/#214 cleanup took the leftover trash with it
    expect(existsSync(leftover)).toBe(false)
    // under the shared setup lock
    expect(lstatSync(join(f.h.home, '.agent-inbox', 'install-agents.lock')).isFile()).toBe(true)
  })

  it('says there is nothing to remove when nothing qualifies, or there is no runtime folder', () => {
    const f = fixture()
    expect(prune(f, ['--apply']).stdout).toContain('Nothing to remove.')
    const hooks = installRuntime(f.h, OLDER_HOOKS)
    writeJson(files(f.h).settings, hooksOf(hooks.dir))
    const dry = prune(f)
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain('Nothing to remove.')
    expect(runtimes(f.h)).toEqual([hooks.runtimeId])
  })

  it('refuses while another setup holds the lock, and removes nothing', async () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const holder = spawn('/bin/bash', ['-c', `source '${join(f.app.dir, 'scripts', 'setup-lock.sh')}'; acquire_setup_lock holder || exit 3; echo held; exec sleep 60`], {
      detached: true,
      env: f.h.env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    live.add(holder)
    await new Promise<void>((held) => holder.stdout!.once('data', () => held()))

    const blocked = prune(f, ['--apply'])

    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain('prune-runtimes: another setup is already running')
    expect(runtimes(f.h)).toEqual([old.runtimeId])
  })

  it('never follows a symlinked runtime, never treats .trash-* or a folder without a manifest as a runtime, and never acts outside the runtime root', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    // a real runtime outside the root, reached through a link inside it
    const outside = stageRuntime(join(scratchDir('prune-outside-'), 'payload'), OLDER_HOOKS)
    const link = join(f.h.runtimeRoot, outside.runtimeId)
    symlinkSync(outside.dir, link)
    const trash = join(f.h.runtimeRoot, `.trash-${old.runtimeId}-QwErTy`, old.runtimeId)
    mkdirSync(trash, { recursive: true })
    writeFileSync(join(trash, 'runtime-manifest.json'), readFileSync(join(old.dir, 'runtime-manifest.json')))
    const stray = join(f.h.runtimeRoot, 'not-a-runtime')
    mkdirSync(stray)
    writeFileSync(join(stray, 'notes.txt'), 'mine\n')
    const outsideFiles = snapshot(outside.dir)

    const listed = unused(f).runtimes.map(({ runtimeId, verdict }) => [runtimeId, verdict])
    expect(listed).toEqual([[old.runtimeId, 'unused'], ['not-a-runtime', 'not-a-runtime']].sort())

    const applied = prune(f, ['--apply'])

    expect(applied.status, applied.stderr).toBe(0)
    expect(applied.stdout).toContain('Left not-a-runtime alone: it is not an Agent Inbox runtime.')
    expect(existsSync(old.dir)).toBe(false)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(snapshot(outside.dir)).toEqual(outsideFiles)
    expect(readFileSync(join(stray, 'notes.txt'), 'utf8')).toBe('mine\n')
  })

  // Finder writes a .DS_Store into a folder it opens. A runtime that no longer
  // matches its manifest is kept and named, never attempted: prune itself would
  // refuse it, and the whole run would then report a failure.
  it('keeps a runtime that changed since Setup installed it, says why, and removes the rest', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const finder = installRuntime(f.h, CHANGED)
    writeFileSync(join(finder.dir, '.DS_Store'), 'finder\n')
    // the same size and mode, so only a check of its contents sees it
    const edited = installRuntime(f.h, EDITED)
    writeFileSync(join(edited.dir, 'dist', 'mcp-server.js'), 'process.exit(1)\n')

    expect(verdictOf(f, finder.runtimeId)).toMatchObject({ verdict: 'changed', problem: 'unmanifested file present in payload: .DS_Store' })
    expect(verdictOf(f, edited.runtimeId)).toMatchObject({ verdict: 'changed', problem: 'checksum mismatch for dist/mcp-server.js' })
    const dry = prune(f)
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain(`Would remove v${OLD} (${old.runtimeId}).`)
    expect(dry.stdout).toContain('Run it again with --apply to remove 1 runtime.')

    const applied = prune(f, ['--apply'])

    expect(applied.status, applied.stdout + applied.stderr).toBe(0)
    expect(applied.stdout).toContain(`Removed v${OLD} (${old.runtimeId}).`)
    expect(applied.stdout).toContain(`Kept v${CHANGED} (${finder.runtimeId}): changed since Setup installed it (unmanifested file present in payload: .DS_Store).`)
    expect(applied.stdout).toContain(`Kept v${EDITED} (${edited.runtimeId}): changed since Setup installed it (checksum mismatch for dist/mcp-server.js).`)
    expect(applied.stdout).toContain('Removed 1 runtime.')
    expect(applied.stdout).not.toContain('Could not remove')
    expect(runtimes(f.h)).toEqual([finder.runtimeId, edited.runtimeId].sort())
    expect(existsSync(join(finder.dir, '.DS_Store'))).toBe(true)
  })

  it('refuses outside a runtime, with a relative runtime root, with an unknown flag, or when its own runtime fails verification', () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)

    const checkout = scratchDir('prune-checkout-')
    mkdirSync(join(checkout, 'scripts'))
    writeFileSync(join(checkout, 'scripts', 'prune-runtimes.sh'), readFileSync(SCRIPT))
    const fromCheckout = spawnSync('/bin/bash', [join(checkout, 'scripts', 'prune-runtimes.sh'), '--apply'], { encoding: 'utf8', env: f.h.env })
    expect(fromCheckout.status).toBe(2)
    expect(fromCheckout.stderr).toMatch(/run it from a packaged runtime/)

    expect(prune(f, ['--apply'], { ...f.h.env, AGENT_INBOX_RUNTIME_ROOT: 'runtime' }).status).toBe(2)
    expect(prune(f, ['--force']).status).toBe(2)

    writeFileSync(join(f.app.dir, 'dist', 'mcp-server.js'), '// changed after it was manifested\n')
    const tampered = prune(f, ['--apply'])
    expect(tampered.status).toBe(1)
    expect(tampered.stderr).toContain('this runtime failed verification, so nothing was removed')
    expect(runtimes(f.h)).toEqual([old.runtimeId])
  })

  it('describes itself in --help, which prints only its header comment', () => {
    const f = fixture()
    const help = prune(f, ['--help'])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('DRY RUN IS THE DEFAULT')
    expect(help.stdout).toContain('prune-runtimes.sh --apply')
    expect(help.stdout.trimEnd().split('\n').filter((line) => !line.startsWith('#'))).toEqual([])
  })

  it('takes the lock only for --apply, before it removes anything, and removes only through runtime-payload.mjs prune', () => {
    const script = readFileSync(SCRIPT, 'utf8')
    const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n')
    const lock = code.indexOf('acquire_setup_lock prune-runtimes')
    const firstPrune = code.indexOf('"$PAYLOAD_HELPER" prune')

    expect(code.match(/acquire_setup_lock prune-runtimes/g)).toHaveLength(1)
    expect(code).toMatch(/if \[ "\$APPLY" -eq 1 \]; then acquire_setup_lock prune-runtimes \|\| exit 1; fi/)
    expect(lock).toBeGreaterThan(-1)
    expect(firstPrune).toBeGreaterThan(lock)
    expect(code.match(/"\$PAYLOAD_HELPER" prune/g)).toHaveLength(1)
    // every removal is the runtime prune: no rm, rmdir or mv in the script
    expect(code).not.toMatch(/(^|[\s;&|(])(rm|rmdir|mv)\s/m)
    // each unused runtime is checked again on its own just before its removal
    expect(code.indexOf('--runtime-id "$id"')).toBeGreaterThan(-1)
    expect(code.indexOf('--runtime-id "$id"')).toBeLessThan(firstPrune)
  })

  // Setup's fixed `prune-runtimes` target runs exactly this script, with --apply.
  it.skipIf(!['darwin', 'linux'].includes(process.platform))('removes the unused runtimes through Setup\'s fixed target', async () => {
    const f = fixture()
    const old = installRuntime(f.h, OLD)
    const hooks = installRuntime(f.h, OLDER_HOOKS)
    writeJson(files(f.h).settings, hooksOf(hooks.dir))

    const result = await createSetupProcessRunner({ env: f.h.env }).start({ repoRoot: f.app.dir, target: 'prune-runtimes', runtime: null })

    expect(result, result.output).toMatchObject({ ok: true, exitCode: 0, target: 'prune-runtimes' })
    expect(result.output).toContain(`Removed v${OLD} (${old.runtimeId}).`)
    expect(runtimes(f.h)).toEqual([hooks.runtimeId])
  })
})
