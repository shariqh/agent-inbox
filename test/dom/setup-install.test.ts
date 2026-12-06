// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import type { BuildStamp } from '../../src/stamp.js'
import { bootApp, freshDb, settle, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

const PAYLOAD_CLI = resolve(import.meta.dirname, '..', '..', 'scripts', 'runtime-payload.mjs')

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  delete (window as unknown as Record<string, unknown>).agentInboxSetup
})

function open(): Database.Database {
  db = freshDb()
  return db
}

async function bootSetup(): Promise<void> {
  await bootApp(open(), {
    viewer: {
      setupInfoPath: '/nonexistent/setup-info.json',
      stamp: async () => null as never,
    },
  })
  await settle()
}

const setUpButton = (): HTMLButtonElement | null => document.querySelector('.agents-setup-btn')
const agentsText = (): string => document.querySelector('#settings-group-agents')?.textContent ?? ''
type InstallResult = { ok: boolean; exitCode: number | null; target: string; timedOut: boolean; cancelled?: boolean; output: string }
const installed = (target: string): InstallResult => ({ ok: true, exitCode: 0, target, timedOut: false, output: `${target} installed` })

// Settings → Agents: one button, Set up agents, which runs the installer for each agent in turn.
// Setting up by hand (the commands, the instructions, the hooks) is in the guide, not on the page.
describe('Set up agents (Settings → Agents)', () => {
  it('in a browser: no button and no command, one line saying where it is done', async () => {
    await bootSetup()

    expect(setUpButton()).toBeNull()
    expect(agentsText()).toContain('Set up agents in the Agent Inbox app.')
    expect(document.querySelector('#setup select.setup-target, #setup .setup-agent-btn, #setup .setup-command-btn')).toBeNull()
    expect(document.querySelector('#setup pre:not([hidden])')).toBeNull()
  })

  it('runs Claude Code’s fixed target, then Copilot’s, through the Electron bridge and paints what each said', async () => {
    const install = vi.fn(async (target: string) => installed(target))
    Object.defineProperty(window, 'agentInboxSetup', {
      configurable: true,
      value: { available: async () => true, install },
    })
    await bootSetup()

    const run = setUpButton()!
    expect(run.textContent).toBe('Set up agents')
    run.click()
    await settle()

    expect(install.mock.calls).toEqual([['claude'], ['copilot']])
    expect(document.querySelector('.agents-result')?.textContent).toBe('Claude Code: claude installed\n\nCopilot: copilot installed')
    expect(document.querySelector('.agents-result')?.classList.contains('success')).toBe(true)
    expect(document.querySelector('.agents-restart')?.textContent).toBe('New sessions load it; running ones keep their build until you restart them.')
  })

  it('a host whose step fails is reported as it is; one that could not run stops the next', async () => {
    const install = vi.fn(async (target: string): Promise<InstallResult> => (target === 'claude'
      ? { ok: false, exitCode: 1, target, timedOut: false, output: "install-agents: 'claude' CLI is not installed" }
      : installed(target)))
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: async () => true, install } })
    await bootSetup()
    setUpButton()!.click()
    await settle()
    expect(install.mock.calls).toEqual([['claude'], ['copilot']])
    expect(document.querySelector('.agents-result')?.textContent).toBe("Claude Code: install-agents: 'claude' CLI is not installed\n\nCopilot: copilot installed")
    expect(document.querySelector('.agents-result')?.classList.contains('failure')).toBe(true)

    install.mockClear()
    install.mockImplementationOnce(async (target: string) => ({ ok: false, exitCode: null, target, timedOut: false, cancelled: true, output: 'Agent Inbox is quitting, so setup did not start.' }))
    setUpButton()!.click()
    await settle()
    expect(install.mock.calls).toEqual([['claude']])
    expect(document.querySelector('.agents-result')?.textContent)
      .toBe('Claude Code: Agent Inbox is quitting, so setup did not start.\n\nCopilot: not started, because Setup stopped after Claude Code was cancelled.')
  })

  // #216: main proves a reloaded window again, which can finish after this group was built.
  it('offers Set up agents the next time Settings opens once main allows this window', async () => {
    let allowed = false
    const install = vi.fn(async (target: string) => installed(target))
    Object.defineProperty(window, 'agentInboxSetup', {
      configurable: true,
      value: { available: async () => allowed, install },
    })
    await bootSetup()
    expect(setUpButton()).toBeNull()
    expect(agentsText()).toContain('Set up agents in the Agent Inbox app.')

    allowed = true
    const gear = document.getElementById('gear') as HTMLButtonElement
    gear.click()
    await settle()
    expect(agentsText()).not.toContain('Set up agents in the Agent Inbox app.')
    setUpButton()!.click()
    await settle()
    expect(install.mock.calls).toEqual([['claude'], ['copilot']])

    // Reopening keeps one group and what it reported.
    gear.click()
    gear.click()
    await settle()
    expect(document.querySelectorAll('#settings-group-agents .agents-status')).toHaveLength(1)
    expect(document.querySelector('.agents-result')?.textContent).toContain('claude installed')
  })
})

// issue #74 — a signed release build never bakes a builder repoRoot/nodeBin
// path, so the truthful Setup API withholds the manual/direct commands until
// an installed runtime matching THIS host's exact verified payload exists.
// The real release payload (scripts/runtime-payload.mjs) is a DIRECTORY
// containing `runtime-manifest.json` — never a flat file — so every fixture
// below stages that shape.
describe('release mode (issue #74) — truthful Setup API + conditional rendering', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /** Stages a release bundle whose darwin-arm64 SOURCE payload is a real,
   *  verifiable directory (manifest + installer) inside the app root — the
   *  normal, intact state of a shipped release. */
  function releaseBundle(opts: {
    product?: string
    packageVersion?: string
    nodeVersion?: string
    nodeModulesAbi?: string
    omitEntrypoint?: string
    omitFile?: string
  } = {}): {
    setupInfoPath: string
    runtimeRoot: string
    digest: string
    version: string
    payloadDir: string
    runtimeId: string
  } {
    const bundleDir = scratchDir('release-bundle-')
    const runtimeRoot = scratchDir('release-runtime-root-')
    dirs.push(bundleDir, runtimeRoot)
    const version = '1.2.3'
    const payloadDir = join(bundleDir, 'runtime', 'darwin-arm64')
    mkdirSync(join(payloadDir, 'scripts'), { recursive: true })
    if (opts.omitFile !== 'scripts/install-agents.sh') writeFileSync(join(payloadDir, 'scripts', 'install-agents.sh'), '#!/bin/bash\necho noop\n')
    if (opts.omitFile !== 'scripts/runtime-payload.mjs') writeFileSync(join(payloadDir, 'scripts', 'runtime-payload.mjs'), '// helper\n')
    if (opts.omitFile !== 'scripts/runtime-config.mjs') writeFileSync(join(payloadDir, 'scripts', 'runtime-config.mjs'), '// config helper\n')
    if (opts.omitFile !== 'scripts/opencode-config.mjs') writeFileSync(join(payloadDir, 'scripts', 'opencode-config.mjs'), '// opencode config helper\n')
    if (opts.omitFile !== 'scripts/runtime-pins.mjs') writeFileSync(join(payloadDir, 'scripts', 'runtime-pins.mjs'), '// pins helper\n')
    if (opts.omitFile !== 'scripts/setup-filesystem.cjs') writeFileSync(join(payloadDir, 'scripts', 'setup-filesystem.cjs'), '// filesystem adapter\n')
    if (opts.omitFile !== 'scripts/setup-lock.sh') writeFileSync(join(payloadDir, 'scripts', 'setup-lock.sh'), '# shared setup lock\n')
    if (opts.omitFile !== 'scripts/run-isolated.mjs') writeFileSync(join(payloadDir, 'scripts', 'run-isolated.mjs'), '// rollback step isolation\n')
    mkdirSync(join(payloadDir, 'bin'), { recursive: true })
    mkdirSync(join(payloadDir, 'dist'), { recursive: true })
    mkdirSync(join(payloadDir, 'node_modules', 'better-sqlite3', 'build', 'Release'), { recursive: true })
    writeFileSync(join(payloadDir, 'bin', 'node'), '#!/bin/sh\n')
    if (opts.omitFile !== 'dist/mcp-server.js') writeFileSync(join(payloadDir, 'dist', 'mcp-server.js'), '// mcp\n')
    if (opts.omitFile !== 'dist/hook-cli.js') writeFileSync(join(payloadDir, 'dist', 'hook-cli.js'), '// hook\n')
    if (opts.omitFile !== 'dist/watch-cli.js') writeFileSync(join(payloadDir, 'dist', 'watch-cli.js'), '// watch\n')
    writeFileSync(join(payloadDir, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'), 'native\n')
    const manifestArgs = [
      PAYLOAD_CLI,
      'manifest',
      '--root', payloadDir,
      '--product', opts.product ?? 'agent-inbox-runtime',
      '--package-version', opts.packageVersion ?? version,
      '--source-commit', 'deadbeef',
      '--platform', 'darwin',
      '--arch', 'arm64',
      '--node-version', opts.nodeVersion ?? process.version,
      '--node-modules-abi', opts.nodeModulesAbi ?? process.versions.modules,
    ]
    for (const entrypoint of ['dist/mcp-server.js', 'dist/hook-cli.js', 'dist/watch-cli.js']) {
      if (entrypoint !== opts.omitEntrypoint && entrypoint !== opts.omitFile) {
        manifestArgs.push('--entrypoint', entrypoint)
      }
    }
    const manifest = JSON.parse(execFileSync(process.execPath, manifestArgs, { encoding: 'utf8' })) as { runtimeId: string }
    const runtimeId = manifest.runtimeId
    const manifestJson = readFileSync(join(payloadDir, 'runtime-manifest.json'), 'utf8')
    const digest = createHash('sha256').update(manifestJson).digest('hex')

    const setupInfoPath = join(bundleDir, 'setup-info.json')
    writeFileSync(setupInfoPath, JSON.stringify({
      schema: 2,
      version,
      builtAt: '2026-07-25T12:00:00.000Z',
      runtimePayloads: {
        'darwin-arm64': { path: 'runtime/darwin-arm64', digest: `sha256:${digest}` },
        'darwin-x64': { path: 'runtime/darwin-arm64', digest: `sha256:${'d'.repeat(64)}` },
      },
    }))
    return { setupInfoPath, runtimeRoot, digest, version, payloadDir, runtimeId }
  }

  const releaseStamp = async (): Promise<BuildStamp> => ({
    commit: null, builtAt: '2026-07-25T12:00:00.000Z', head: null, repoRoot: null, drift: 'release', version: '1.2.3',
  })

  /** Settings → Agents in a release build: no command, no path from the bundle, nothing to copy. */
  const noCommands = (...paths: string[]): void => {
    expect(document.querySelector('#setup pre:not([hidden]), #setup .copy-btn, #setup .setup-command-preview')).toBeNull()
    for (const path of paths) expect(document.body.textContent).not.toContain(path)
    expect(document.querySelector('#setup')!.textContent).not.toMatch(/Advanced ·|claude mcp add|mcpServers/)
  }

  it('says the runtime is not installed yet, and shows no command for it', async () => {
    const { setupInfoPath, runtimeRoot, payloadDir } = releaseBundle()
    await bootApp(open(), {
      viewer: { setupInfoPath, stamp: releaseStamp, runtimeHostKey: 'darwin-arm64', runtimeRoot },
    })
    await settle()
    expect(document.body.textContent).toContain('Run setup below to install')
    noCommands(payloadDir)
  })

  it.each([
    ['wrong product', { product: 'other-runtime' }],
    ['package version mismatch', { packageVersion: '9.9.9' }],
    ['Node 23', { nodeVersion: 'v23.11.0' }],
    ['missing MCP entrypoint', { omitEntrypoint: 'dist/mcp-server.js' }],
    ['missing installer', { omitFile: 'scripts/install-agents.sh' }],
  ])('shows no path from a source payload that does not verify: %s', async (_label, override) => {
    const { setupInfoPath, runtimeRoot, payloadDir } = releaseBundle(override)
    await bootApp(open(), {
      viewer: { setupInfoPath, stamp: releaseStamp, runtimeHostKey: 'darwin-arm64', runtimeRoot },
    })
    await settle()
    noCommands(payloadDir)
  })

  it('shows no command once the exact installed runtime validates: the guide has them', async () => {
    const { setupInfoPath, runtimeRoot, payloadDir, runtimeId } = releaseBundle()
    const dir = join(runtimeRoot, runtimeId)
    cpSync(payloadDir, dir, { recursive: true })
    await bootApp(open(), {
      viewer: { setupInfoPath, stamp: releaseStamp, runtimeHostKey: 'darwin-arm64', runtimeRoot },
    })
    await settle()
    expect(document.body.textContent).not.toContain('has not been installed yet')
    noCommands(dir, payloadDir)
    expect([...document.querySelectorAll<HTMLAnchorElement>('#settings-group-agents a')].map((a) => a.textContent)).toEqual(['Set up by hand'])
  })

  it('never renders an unverifiable runtime-source path — a payload with no manifest', async () => {
    const bundleDir = scratchDir('release-bundle-broken-')
    const runtimeRoot = scratchDir('release-runtime-root-broken-')
    dirs.push(bundleDir, runtimeRoot)
    const payloadDir = join(bundleDir, 'runtime', 'darwin-arm64')
    mkdirSync(join(payloadDir, 'scripts'), { recursive: true })
    writeFileSync(join(payloadDir, 'scripts', 'install-agents.sh'), '#!/bin/bash\necho noop\n')
    const setupInfoPath = join(bundleDir, 'setup-info.json')
    writeFileSync(setupInfoPath, JSON.stringify({
      schema: 2,
      version: '1.2.3',
      builtAt: '2026-07-25T12:00:00.000Z',
      runtimePayloads: {
        'darwin-arm64': { path: 'runtime/darwin-arm64', digest: `sha256:${'0'.repeat(64)}` },
      },
    }))
    await bootApp(open(), {
      viewer: { setupInfoPath, stamp: releaseStamp, runtimeHostKey: 'darwin-arm64', runtimeRoot },
    })
    await settle()
    noCommands(payloadDir, runtimeRoot)
  })
})
