// Issue #197, part 2 — which Agent Inbox build each host's agents are
// registered to run. Read-only, from the same host config files the installer
// manages: ~/.claude.json and ~/.copilot/mcp-config.json (`mcpServers`), plus
// the agent-inbox-shaped hook entries in ~/.claude/settings.json. Only the
// agent-inbox entry is ever read out; every other server stays in the file.
//
// A registration counts as Setup's runtime under exactly the rule the installer
// uses before it may replace one (scripts/runtime-config.mjs
// classifyRuntimeRegistration): node and entry both resolve, by real filesystem
// identity, into the same directory under the runtime root, and that directory
// is an intact runtime whose manifest names it. The last test runs the
// installer's own helper over the same files and holds the two to agreement.
import { describe, expect, it } from 'vitest'
import { chmodSync, existsSync, linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { agentConfigFiles, opencodeDirectory, readAgentHosts, readCliShim, registeredRuntimeVersion } from '../src/agent-hosts.js'
import type { RuntimeVerifier } from '../src/agent-hosts.js'
import { installRuntimeVersion, registerHost } from './release-runtime.js'
import { scratchDir } from './scratch.js'

const REPO = resolve(import.meta.dirname, '..')
const { verifyRuntimePayload } = createRequire(import.meta.url)('../electron/runtime-verify.cjs') as {
  verifyRuntimePayload: RuntimeVerifier
}

// A cleanly named symlink to `<link>/../node`, F/link -> custom/sub and F/node -> `realNode`: the OS follows the
// target physically (custom/node), and JS realpathSync normalizes it lexically (F/node, `realNode`). Native realpath agrees with the OS.
function aliasThroughLink(realNode: string): string {
  const custom = scratchDir('agent-hosts-custom-')
  mkdirSync(join(custom, 'sub'))
  writeFileSync(join(custom, 'node'), '#!/bin/sh\n')
  const f = scratchDir('agent-hosts-link-')
  symlinkSync(join(custom, 'sub'), join(f, 'link'))
  symlinkSync(realNode, join(f, 'node'))
  const alias = join(scratchDir('agent-hosts-alias-'), 'node-alias')
  symlinkSync(`${f}/link/../node`, alias)
  return alias
}

interface Scratch { home: string; runtimeRoot: string }
function scratch(): Scratch {
  const home = scratchDir('agent-hosts-')
  const runtimeRoot = join(home, '.agent-inbox', 'runtime')
  mkdirSync(runtimeRoot, { recursive: true })
  return { home, runtimeRoot }
}

function read(s: Scratch, verify: RuntimeVerifier = verifyRuntimePayload, env: NodeJS.ProcessEnv = {}) {
  return readAgentHosts({
    home: s.home,
    runtimeRoot: s.runtimeRoot,
    checkRuntime: (dir, runtimeId) => registeredRuntimeVersion(dir, runtimeId, verify),
    env,
  })
}

/** A source checkout of this repo: package.json named agent-inbox, a built dist/. */
function checkout(): string {
  const root = scratchDir('agent-hosts-checkout-')
  mkdirSync(join(root, 'dist'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'agent-inbox', version: '1.3.0' }))
  writeFileSync(join(root, 'dist', 'mcp-server.js'), '// mcp\n')
  writeFileSync(join(root, 'dist', 'hook-cli.js'), '// hook\n')
  return root
}

const configFile = (s: Scratch, host: 'claude' | 'copilot'): string =>
  host === 'claude' ? join(s.home, '.claude.json') : join(s.home, '.copilot', 'mcp-config.json')

function writeConfig(s: Scratch, host: 'claude' | 'copilot', body: string): void {
  const file = configFile(s, host)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, body)
}

function registerRuntime(s: Scratch, host: 'claude' | 'copilot', dir: string): void {
  registerHost(s.home, host, join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js'))
}

function writeHooks(s: Scratch, launchers: Array<{ command: string; entry: string }>): void {
  mkdirSync(join(s.home, '.claude'), { recursive: true })
  writeFileSync(join(s.home, '.claude', 'settings.json'), JSON.stringify({
    model: 'opus',
    hooks: {
      // another tool's hook beside ours is never read as ours
      PreToolUse: [{ hooks: [{ type: 'command', command: '/usr/local/bin/other-tool', args: ['--audit'] }] }],
      Stop: [{ hooks: launchers.map((l, i) => ({ type: 'command', command: l.command, args: [l.entry, i % 2 ? 'watch' : 'stop'] })) }],
    },
  }))
}

describe('readAgentHosts (#197)', () => {
  it('reports no registration when a config file or its agent-inbox entry is absent', () => {
    const s = scratch()
    expect(read(s)).toEqual({ claude: { kind: 'none' }, copilot: { kind: 'none' }, opencode: { kind: 'none', installed: false }, hooks: { kind: 'none' } })

    writeConfig(s, 'claude', JSON.stringify({ mcpServers: { github: { command: '/usr/bin/gh', args: ['mcp'] } } }))
    writeConfig(s, 'copilot', '')
    mkdirSync(join(s.home, '.claude'), { recursive: true })
    writeFileSync(join(s.home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [] } }))
    expect(read(s)).toEqual({ claude: { kind: 'none' }, copilot: { kind: 'none' }, opencode: { kind: 'none', installed: false }, hooks: { kind: 'none' } })
  })

  it('names the Setup runtime, by id and version, that each host is registered to run', () => {
    const s = scratch()
    const old = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const current = installRuntimeVersion(s.runtimeRoot, '1.3.0')
    registerRuntime(s, 'claude', old)
    registerRuntime(s, 'copilot', current)

    const hosts = read(s)
    expect(hosts.claude).toEqual({ kind: 'runtime', version: '1.2.8', runtimeId: old.slice(s.runtimeRoot.length + 1) })
    expect(hosts.copilot).toEqual({ kind: 'runtime', version: '1.3.0', runtimeId: current.slice(s.runtimeRoot.length + 1) })
  })

  it('owns a runtime by its own manifest, not by this app\'s Node ABI or newer required files', () => {
    const s = scratch()
    // a runtime from a build on another Node major, missing helpers a later
    // release requires: still an intact runtime of ours, so still Setup's
    const other = installRuntimeVersion(s.runtimeRoot, '1.1.0', {
      nodeVersion: 'v26.1.0', nodeModulesAbi: '147', omitFiles: ['scripts/setup-lock.sh', 'scripts/setup-filesystem.cjs'],
    })
    registerRuntime(s, 'claude', other)
    expect(read(s).claude).toMatchObject({ kind: 'runtime', version: '1.1.0' })
  })

  it('reports a source checkout by its path, and any other command as not managed by Setup', () => {
    const s = scratch()
    const root = checkout()
    registerHost(s.home, 'claude', process.execPath, join(root, 'dist', 'mcp-server.js'))
    const script = join(scratchDir('agent-hosts-other-'), 'server.js')
    writeFileSync(script, '// someone else\'s build\n')
    registerHost(s.home, 'copilot', process.execPath, script)

    const hosts = read(s)
    expect(hosts.claude).toEqual({ kind: 'checkout', path: realpathSync(root) })
    expect(hosts.copilot).toEqual({ kind: 'other' })

    // the command is looked up on PATH and the entry is not a path: still not Setup's
    writeConfig(s, 'copilot', JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'npx', args: ['tsx', 'src/mcp-server.ts'] } } }))
    expect(read(s).copilot).toEqual({ kind: 'other' })

    // a runtime outside the root is the registration installer's `custom`, which it never replaces
    registerRuntime(s, 'copilot', installRuntimeVersion(scratchDir('agent-hosts-elsewhere-'), '1.2.8'))
    expect(read(s).copilot).toEqual({ kind: 'other' })
  })

  it('cannot verify a malformed entry, unreadable JSON, a split pair, a missing path or a tampered runtime', () => {
    const cases: Array<[string, (s: Scratch) => void]> = [
      ['invalid JSON', (s) => writeConfig(s, 'claude', '{"mcpServers": {')],
      ['a null entry', (s) => writeConfig(s, 'claude', JSON.stringify({ mcpServers: { 'agent-inbox': null } }))],
      ['no args', (s) => writeConfig(s, 'claude', JSON.stringify({ mcpServers: { 'agent-inbox': { command: process.execPath } } }))],
      ['a non-string entry', (s) => writeConfig(s, 'claude', JSON.stringify({ mcpServers: { 'agent-inbox': { command: process.execPath, args: [42] } } }))],
      ['node and entry in two places', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        registerHost(s.home, 'claude', join(dir, 'bin', 'node'), join(checkout(), 'dist', 'mcp-server.js'))
      }],
      ['a removed runtime', (s) => {
        registerHost(s.home, 'claude', join(s.runtimeRoot, 'gone', 'bin', 'node'), join(s.runtimeRoot, 'gone', 'dist', 'mcp-server.js'))
      }],
      ['a tampered runtime', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        registerRuntime(s, 'claude', dir)
        writeFileSync(join(dir, 'dist', 'mcp-server.js'), '// tampered\n')
      }],
    ]
    for (const [label, arrange] of cases) {
      const s = scratch()
      arrange(s)
      expect(read(s).claude, label).toEqual({ kind: 'unknown' })
    }
  })

  it('never returns another MCP server\'s command, arguments or environment', () => {
    const s = scratch()
    const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const root = checkout()
    const secrets = { command: '/opt/secret/bin/tool', args: ['--token', 'ghp_SECRET_ARG'], env: { API_KEY: 'sk-SECRET-ENV' } }
    writeConfig(s, 'claude', JSON.stringify({
      oauthAccount: { emailAddress: 'someone@example.com' },
      mcpServers: { secret: secrets, 'agent-inbox': { command: join(dir, 'bin', 'node'), args: [join(dir, 'dist', 'mcp-server.js')], env: { AGENT_INBOX_TOKEN: 'sk-SECRET-OURS' } } },
    }))
    writeConfig(s, 'copilot', JSON.stringify({
      mcpServers: { secret: secrets, 'agent-inbox': { type: 'local', command: process.execPath, args: [join(root, 'dist', 'mcp-server.js')], env: { X: 'sk-SECRET-COPILOT' } } },
    }))

    const hosts = read(s)
    const text = JSON.stringify(hosts)
    for (const secret of ['/opt/secret', 'ghp_SECRET_ARG', 'sk-SECRET', 'someone@example.com', process.execPath]) {
      expect(text, secret).not.toContain(secret)
    }
    expect(Object.keys(hosts.claude).sort()).toEqual(['kind', 'runtimeId', 'version'])
    expect(Object.keys(hosts.copilot).sort()).toEqual(['kind', 'path'])
  })

  it('reads Claude\'s backstop hooks: none, one runtime, a checkout, or more than one build', () => {
    const s = scratch()
    expect(read(s).hooks).toEqual({ kind: 'none' })

    const old = installRuntimeVersion(s.runtimeRoot, '1.2.4')
    const runtimeHook = { command: join(old, 'bin', 'node'), entry: join(old, 'dist', 'hook-cli.js') }
    writeHooks(s, [runtimeHook, runtimeHook])
    expect(read(s).hooks).toEqual({ kind: 'runtime', version: '1.2.4', runtimeId: old.slice(s.runtimeRoot.length + 1) })

    const root = checkout()
    const checkoutHook = { command: process.execPath, entry: join(root, 'dist', 'hook-cli.js') }
    writeHooks(s, [checkoutHook, checkoutHook])
    expect(read(s).hooks).toEqual({ kind: 'checkout', path: realpathSync(root) })

    writeHooks(s, [runtimeHook, checkoutHook])
    expect(read(s).hooks).toEqual({ kind: 'unknown' })

    // #232: a runtime copied or extracted outside the root is not Setup's, and the
    // hook installer refuses beside it rather than taking it for another tool's
    const copied = installRuntimeVersion(scratchDir('agent-hosts-copied-'), '1.2.4')
    const copiedHook = { command: join(copied, 'bin', 'node'), entry: join(copied, 'dist', 'hook-cli.js') }
    writeHooks(s, [copiedHook, copiedHook])
    expect(read(s).hooks).toEqual({ kind: 'unknown' })

    writeFileSync(join(s.home, '.claude', 'settings.json'), '{ not json')
    expect(read(s).hooks).toEqual({ kind: 'unknown' })
  })

  it('verifies each registered runtime through the injected verifier, with this host\'s app expectations relaxed', () => {
    const s = scratch()
    const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    registerRuntime(s, 'claude', dir)
    const calls: Array<Record<string, unknown>> = []
    const counting: RuntimeVerifier = (opts) => {
      calls.push(opts)
      return verifyRuntimePayload(opts)
    }
    expect(read(s, counting).claude).toMatchObject({ kind: 'runtime', version: '1.2.8' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ root: realpathSync(dir), requiredEntrypoints: [], requiredFiles: [] })
    expect(calls[0]).not.toHaveProperty('expectedPackageVersion')
    expect(calls[0]).not.toHaveProperty('expectedManifestDigest')
  })

  it('agrees with the installer on which registrations Setup owns and may replace', () => {
    const arrangements: Array<[string, (s: Scratch) => void]> = [
      ['absent file', () => {}],
      ['no entry', (s) => writeConfig(s, 'claude', JSON.stringify({ mcpServers: {} }))],
      ['old runtime', (s) => registerRuntime(s, 'claude', installRuntimeVersion(s.runtimeRoot, '1.2.8'))],
      ['current runtime', (s) => registerRuntime(s, 'claude', installRuntimeVersion(s.runtimeRoot, '1.3.0'))],
      ['checkout', (s) => registerHost(s.home, 'claude', process.execPath, join(checkout(), 'dist', 'mcp-server.js'))],
      ['a runtime outside the root', (s) => registerRuntime(s, 'claude', installRuntimeVersion(scratchDir('agent-hosts-elsewhere-'), '1.2.8'))],
      ['split', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        registerHost(s.home, 'claude', join(dir, 'bin', 'node'), join(checkout(), 'dist', 'mcp-server.js'))
      }],
      ['two runtimes', (s) => {
        const a = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        const b = installRuntimeVersion(s.runtimeRoot, '1.3.0')
        registerHost(s.home, 'claude', join(a, 'bin', 'node'), join(b, 'dist', 'mcp-server.js'))
      }],
      ['tampered', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        registerRuntime(s, 'claude', dir)
        writeFileSync(join(dir, 'dist', 'mcp-server.js'), '// tampered\n')
      }],
      ['invalid JSON', (s) => writeConfig(s, 'claude', '{')],
      ['another product\'s runtime inside the root', (s) => registerRuntime(s, 'claude', installRuntimeVersion(s.runtimeRoot, '1.2.8', { product: 'other-tool' }))],
      ['a .. segment that steps out of a link', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        const custom = scratchDir('agent-hosts-custom-')
        mkdirSync(join(custom, 'sub'))
        writeFileSync(join(custom, 'node'), '#!/bin/sh\n')
        const f = scratchDir('agent-hosts-link-')
        symlinkSync(join(custom, 'sub'), join(f, 'link'))
        symlinkSync(join(dir, 'bin', 'node'), join(f, 'node'))
        registerHost(s.home, 'claude', `${f}/link/../node`, join(dir, 'dist', 'mcp-server.js'))
      }],
      ['a symlink alias whose target steps out of a link', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        registerHost(s.home, 'claude', aliasThroughLink(join(dir, 'bin', 'node')), join(dir, 'dist', 'mcp-server.js'))
      }],
      ['malformed', (s) => writeConfig(s, 'claude', JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'x' } } }))],
    ]
    for (const [label, arrange] of arrangements) {
      const s = scratch()
      arrange(s)
      const installer = spawnSync(process.execPath, [
        join(REPO, 'scripts', 'runtime-config.mjs'), 'registration',
        '--file', configFile(s, 'claude'), '--runtime-root', s.runtimeRoot,
      ], { encoding: 'utf8' })
      expect(installer.status, installer.stderr).toBe(0)
      const verdict = (JSON.parse(installer.stdout) as { status: string }).status
      const kind = read(s).claude.kind
      expect(kind === 'runtime', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'owned')
      expect(kind === 'none', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'absent')
      // agreeing is not enough: neither may take these for Setup's runtime
      if (/another product|\.\. segment|symlink alias/.test(label)) expect([kind, verdict], label).not.toContain('runtime')
      if (/another product|\.\. segment|symlink alias/.test(label)) expect(verdict, label).not.toBe('owned')
    }
  })

  // #218: the hook installer attributes every agent-inbox-shaped hook entry by
  // the rule Setup reports Claude's hooks with, so the set it refuses to
  // duplicate (or replaces on request) is the one Setup names, and another
  // tool's look-alike is never taken for one.
  it('agrees with the hook installer on which install each hook entry runs', () => {
    const elsewhere = (prefix: string): string => scratchDir(prefix)
    const toolRoot = (): string => {
      const root = elsewhere('agent-hosts-tool-')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'agent-inbox-companion' }))
      writeFileSync(join(root, 'dist', 'hook-cli.js'), '// another tool\n')
      return root
    }
    const tool = (): string => join(toolRoot(), 'dist', 'hook-cli.js')
    // `<link>/..` is the parent of the link's target to the OS, but the link's
    // own parent to realpathSync, which applies `..` before following it (#228)
    const throughLink = (target: string): string => {
      mkdirSync(join(target, 'lib'), { recursive: true })
      const dir = elsewhere('agent-hosts-link-')
      symlinkSync(join(target, 'lib'), join(dir, 'lib'))
      return `${dir}/lib/..`
    }
    const withNode = (dir: string): string => {
      mkdirSync(join(dir, 'bin'), { recursive: true })
      writeFileSync(join(dir, 'bin', 'node'), '')
      return dir
    }
    const inRuntime = (dir: string) => ({ command: join(dir, 'bin', 'node'), entry: join(dir, 'dist', 'hook-cli.js') })
    const checkoutEntry = (): string => join(checkout(), 'dist', 'hook-cli.js')
    // [label, arrange, what the installer attributes it to]
    const arrangements: Array<[string, (s: Scratch) => { command: string; entry: string }, string]> = [
      ['runtime', (s) => inRuntime(installRuntimeVersion(s.runtimeRoot, '1.2.4')), 'runtime'],
      ['checkout', () => ({ command: process.execPath, entry: checkoutEntry() }), 'checkout'],
      ['checkout, node on PATH', () => ({ command: 'node', entry: checkoutEntry() }), 'checkout'],
      ['another tool\'s dist/hook-cli.js', () => ({ command: process.execPath, entry: tool() }), 'other'],
      ['a relative entry', () => ({ command: 'node', entry: 'dist/hook-cli.js' }), 'other'],
      // #232: copied or extracted elsewhere, or installed under another runtime root
      ['a runtime outside the root', () => inRuntime(installRuntimeVersion(elsewhere('agent-hosts-elsewhere-'), '1.2.4')), 'elsewhere'],
      ['a tampered runtime outside the root', () => {
        const dir = installRuntimeVersion(elsewhere('agent-hosts-elsewhere-'), '1.2.4')
        writeFileSync(join(dir, 'dist', 'hook-cli.js'), '// tampered\n')
        return inRuntime(dir)
      }, 'unknown'],
      ['a runtime outside the root, run by another node', () => ({
        command: process.execPath, entry: inRuntime(installRuntimeVersion(elsewhere('agent-hosts-elsewhere-'), '1.2.4')).entry,
      }), 'unknown'],
      ['another product\'s runtime outside the root', () => inRuntime(installRuntimeVersion(elsewhere('agent-hosts-elsewhere-'), '1.2.4', {
        product: 'agent-inbox-companion-runtime',
      })), 'unknown'],
      ['a missing entry', () => ({ command: process.execPath, entry: join(elsewhere('agent-hosts-gone-'), 'dist', 'hook-cli.js') }), 'dead'],
      ['a missing node', () => ({ command: join(elsewhere('agent-hosts-gone-'), 'node'), entry: checkoutEntry() }), 'dead'],
      // #228: these run, so they are not dead, but they cannot be verified either
      ['a live <link>/../bin/node', () => ({ command: `${throughLink(withNode(elsewhere('agent-hosts-node-')))}/bin/node`, entry: tool() }), 'unknown'],
      ['a live <link>/../dist/hook-cli.js', () => ({ command: process.execPath, entry: `${throughLink(toolRoot())}/dist/hook-cli.js` }), 'unknown'],
      ['a <link>/../bin/node the OS cannot find either', () => ({
        command: `${throughLink(elsewhere('agent-hosts-gone-'))}/bin/node`, entry: tool(),
      }), 'dead'],
      ['split', (s) => ({ command: join(installRuntimeVersion(s.runtimeRoot, '1.2.4'), 'bin', 'node'), entry: checkoutEntry() }), 'unknown'],
      ['node on PATH, runtime entry', (s) => ({ command: 'node', entry: join(installRuntimeVersion(s.runtimeRoot, '1.2.4'), 'dist', 'hook-cli.js') }), 'unknown'],
      ['tampered', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.4')
        writeFileSync(join(dir, 'dist', 'hook-cli.js'), '// tampered\n')
        return inRuntime(dir)
      }, 'unknown'],
    ]
    const seen = new Set<string>()
    const attributedKinds = new Set<string>()
    for (const [label, arrange, expected] of arrangements) {
      const s = scratch()
      const launcher = arrange(s)
      writeHooks(s, [launcher, launcher])
      const installer = spawnSync(process.execPath, [
        join(REPO, 'scripts', 'runtime-config.mjs'), 'foreign-hooks', '--replace-existing',
        '--settings', join(s.home, '.claude', 'settings.json'), '--runtime-root', s.runtimeRoot,
        '--entry', join(s.home, 'this-install', 'dist', 'hook-cli.js'),
      ], { encoding: 'utf8' })
      // refused even with --replace-existing: an entry it cannot verify
      expect([0, 1], `${label}: ${installer.stderr}`).toContain(installer.status)
      const removed = installer.status === 0 ? JSON.parse(installer.stdout) as Array<{ owner: { kind: string } }> : []
      const attributed = installer.status === 1 ? 'unknown' : removed[0]?.owner.kind ?? 'other'
      expect(attributed, `${label}: ${installer.stderr}`).toBe(expected)
      attributedKinds.add(attributed)
      // the installer splits Setup's "unknown" in three: dead (a path is gone, so
      // it cannot run, and --replace-existing removes it), elsewhere (a verified
      // runtime outside the root: another install's, never Setup's) and unknown
      const kind = read(s).hooks.kind
      const asSetup = attributed === 'dead' || attributed === 'elsewhere' ? 'unknown' : attributed
      expect(asSetup, `${label}: installer says ${attributed}, viewer says ${kind}`).toBe(kind)
      seen.add(kind)
    }
    expect([...seen].sort()).toEqual(['checkout', 'other', 'runtime', 'unknown'])
    expect([...attributedKinds].sort()).toEqual(['checkout', 'dead', 'elsewhere', 'other', 'runtime', 'unknown'])
  })
})

// #708: opencode's registration, in JSONC under opencode's global folder, by the rule the installer
// edits it with (scripts/opencode-config.mjs opencodeWriteTarget) and reads its ownership with
// (`runtime-config.mjs registration --host opencode`).
describe('opencode\'s registration (#708)', () => {
  const folder = (s: Scratch): string => join(s.home, '.config', 'opencode')
  const opencodeJson = (s: Scratch): string => join(folder(s), 'opencode.json')
  const opencodeJsonc = (s: Scratch): string => join(folder(s), 'opencode.jsonc')
  const server = (command: unknown, extra: Record<string, unknown> = {}) => ({ type: 'local', command, codemode: false, ...extra })
  const write = (file: string, body: string): void => {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, body)
  }
  const writeServers = (file: string, servers: Record<string, unknown>): void => write(file, JSON.stringify({ mcp: { servers } }))
  const runtimeCommand = (dir: string): string[] => [join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]

  it('says opencode is not installed when it has no folder, and not registered when it has one', () => {
    const s = scratch()
    expect(read(s).opencode).toEqual({ kind: 'none', installed: false })

    mkdirSync(folder(s), { recursive: true })
    expect(read(s).opencode).toEqual({ kind: 'none' })

    writeServers(opencodeJson(s), { github: server(['/usr/bin/gh', 'mcp']) })
    expect(read(s).opencode).toEqual({ kind: 'none' })
  })

  it('names the Setup runtime, by id and version, in opencode.json and in a commented opencode.jsonc', () => {
    const s = scratch()
    const old = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const id = old.slice(s.runtimeRoot.length + 1)
    writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(old), { protocol: 'legacy' }) })
    expect(read(s).opencode).toEqual({ kind: 'runtime', version: '1.2.8', runtimeId: id })

    const fresh = scratch()
    write(opencodeJsonc(fresh), `// kept by hand
{
  /* the one server this machine runs */
  "mcp": { "servers": { "agent-inbox": { "type": "local", "command": ${JSON.stringify(runtimeCommand(installRuntimeVersion(fresh.runtimeRoot, '1.3.0')))}, }, }, },
}
`)
    expect(read(fresh).opencode).toMatchObject({ kind: 'runtime', version: '1.3.0' })
  })

  it('reads the folder the installer writes in: OPENCODE_CONFIG_DIR, else XDG_CONFIG_HOME/opencode, else ~/.config/opencode', () => {
    const s = scratch()
    const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const xdg = join(s.home, 'xdg')
    const custom = join(s.home, 'custom-opencode')
    writeServers(join(xdg, 'opencode', 'opencode.json'), { 'agent-inbox': server(runtimeCommand(dir)) })
    expect(read(s, verifyRuntimePayload, { XDG_CONFIG_HOME: xdg }).opencode).toMatchObject({ kind: 'runtime', version: '1.2.8' })
    // ~/.config/opencode is not where it looks, so a registration there does not count
    expect(read(s, verifyRuntimePayload, {}).opencode).toEqual({ kind: 'none', installed: false })
    // an empty variable is unset
    expect(read(s, verifyRuntimePayload, { XDG_CONFIG_HOME: '' }).opencode).toEqual({ kind: 'none', installed: false })

    mkdirSync(custom)
    expect(read(s, verifyRuntimePayload, { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: custom }).opencode).toEqual({ kind: 'none' })
    writeServers(join(custom, 'opencode.jsonc'), { 'agent-inbox': server(runtimeCommand(dir)) })
    expect(read(s, verifyRuntimePayload, { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: custom }).opencode).toMatchObject({ kind: 'runtime' })

    expect(opencodeDirectory(s.home, { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: custom })).toBe(custom)
    // a variable opencode would resolve from its own working directory is a place this cannot look
    expect(read(s, verifyRuntimePayload, { XDG_CONFIG_HOME: 'relative/xdg' }).opencode).toEqual({ kind: 'unknown', reason: 'folder' })
    expect(read(s, verifyRuntimePayload, { OPENCODE_CONFIG_DIR: './here' }).opencode).toEqual({ kind: 'unknown', reason: 'folder' })
  })

  it('lists opencode\'s folder and files with the host config files, in the folder the environment names', () => {
    const home = '/h'
    expect(agentConfigFiles(home, {})).toEqual(expect.arrayContaining([
      '/h/.claude.json', '/h/.copilot/mcp-config.json', '/h/.claude/settings.json', '/h/.config/opencode',
      '/h/.config/opencode/opencode.json', '/h/.config/opencode/opencode.jsonc',
    ]))
    expect(agentConfigFiles(home, { XDG_CONFIG_HOME: '/x' })).toContain('/x/opencode/opencode.json')
    expect(agentConfigFiles(home, { XDG_CONFIG_HOME: 'x' })).toHaveLength(3)
  })

  it('reports a source checkout by its path (the bridge), and any other command as not managed by Setup', () => {
    const s = scratch()
    const root = checkout()
    writeServers(opencodeJson(s), { 'agent-inbox': server([process.execPath, join(root, 'dist', 'mcp-server.js')]) })
    expect(read(s).opencode).toEqual({ kind: 'checkout', path: realpathSync(root) })

    const script = join(scratchDir('agent-hosts-other-'), 'server.js')
    writeFileSync(script, '// someone else\'s build\n')
    writeServers(opencodeJson(s), { 'agent-inbox': server([process.execPath, script]) })
    expect(read(s).opencode).toEqual({ kind: 'other' })

    // a runtime outside the root is the installer's `custom`, which it never replaces
    writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(scratchDir('agent-hosts-elsewhere-'), '1.2.8'))) })
    expect(read(s).opencode).toEqual({ kind: 'other' })
  })

  it('cannot verify what the installer would refuse, and says why in a closed word', () => {
    const dir = (s: Scratch) => installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const cases: Array<[string, string, (s: Scratch) => void]> = [
      ['invalid JSON', 'invalid', (s) => write(opencodeJson(s), '{"mcp": {')],
      ['text after its value', 'invalid', (s) => write(opencodeJsonc(s), '{} oops')],
      ['not an object', 'not-object', (s) => write(opencodeJson(s), '[1]')],
      ['the server in both files', 'two-files', (s) => {
        writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(dir(s))) })
        writeServers(opencodeJsonc(s), { 'agent-inbox': server(runtimeCommand(dir(s))) })
      }],
      ['one file broken beside the one that defines it', 'invalid', (s) => {
        writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(dir(s))) })
        write(opencodeJsonc(s), '{')
      }],
      ['the server in .opencode, which opencode loads only when started there', 'nested', (s) => {
        writeServers(join(folder(s), '.opencode', 'opencode.json'), { 'agent-inbox': server(runtimeCommand(dir(s))) })
      }],
      ['the older mcp.<name> layout', 'old-layout', (s) => write(opencodeJson(s), JSON.stringify({ mcp: { 'agent-inbox': server(runtimeCommand(dir(s))) } }))],
      ['a remote server', 'shape', (s) => writeServers(opencodeJson(s), { 'agent-inbox': { type: 'remote', url: 'https://example.com/mcp' } })],
      ['a command that is one word', 'shape', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(['node']) })],
      ['a command with a number in it', 'shape', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(['/n/node', 42]) })],
      ['a bare command name', 'command', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(['node', join(dir(s), 'dist', 'mcp-server.js')]) })],
      ['a relative entry with no cwd', 'command', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server([process.execPath, './dist/mcp-server.js']) })],
      ['a command through an {env:} variable', 'command', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(['{env:NODE_BIN}', join(dir(s), 'dist', 'mcp-server.js')]) })],
    ]
    for (const [label, reason, arrange] of cases) {
      const s = scratch()
      arrange(s)
      expect(read(s).opencode, label).toEqual({ kind: 'unknown', reason })
    }
  })

  // a command that is not an absolute path is not placed from a cwd: Setup leaves it alone
  it('refuses a relative command even with an absolute cwd', () => {
    const s = scratch()
    const root = checkout()
    writeServers(opencodeJson(s), { 'agent-inbox': server([process.execPath, './dist/mcp-server.js'], { cwd: root }) })
    expect(read(s).opencode).toEqual({ kind: 'unknown', reason: 'command' })
  })

  // what the writer (opencode-config.mjs locate) refuses is `can't be checked` here, never an entry Update could offer to replace
  describe('refuses what the installer\'s writer refuses (#708 review)', () => {
    const dir = (s: Scratch) => installRuntimeVersion(s.runtimeRoot, '1.2.8')
    const entry = (s: Scratch) => ({ 'agent-inbox': server(runtimeCommand(dir(s))) })
    const locate = (s: Scratch) => spawnSync(process.execPath, [join(REPO, 'scripts', 'opencode-config.mjs'), 'locate', '--home', s.home], { encoding: 'utf8', env: { ...process.env, HOME: s.home } })
    const cases: Array<[string, string, (s: Scratch) => void]> = [
      ['a symlinked config', 'link', (s) => {
        const real = join(s.home, 'dotfiles', 'opencode.json')
        writeServers(real, entry(s))
        mkdirSync(folder(s), { recursive: true })
        symlinkSync(real, opencodeJson(s))
      }],
      ['a config with a second hard link', 'link', (s) => {
        writeServers(opencodeJson(s), entry(s))
        linkSync(opencodeJson(s), join(s.home, 'second-link.json'))
      }],
      ['a managed key that appears twice, the last a valid entry', 'duplicate', (s) => {
        const { command } = entry(s)['agent-inbox']
        write(opencodeJson(s), `{"mcp":{"servers":{"agent-inbox":{"type":"remote","url":"https://example.com"},"agent-inbox":${JSON.stringify(server(command))}}}}`)
      }],
      ['a regular file in place of the config folder', 'unreadable', (s) => write(folder(s), 'not a folder')],
    ]

    it.each(cases)('%s is unknown with a closed reason, and the writer refuses it too', (_label, reason, arrange) => {
      const s = scratch()
      arrange(s)
      expect(read(s).opencode).toEqual({ kind: 'unknown', reason })
      expect(locate(s).status).toBe(1)
    })
  })

  it('says unknown, with no reason beyond the kind, for a runtime that does not verify', () => {
    const s = scratch()
    const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(dir)) })
    writeFileSync(join(dir, 'dist', 'mcp-server.js'), '// tampered\n')
    expect(read(s).opencode).toEqual({ kind: 'unknown' })
  })

  it.skipIf(process.getuid?.() === 0)('says unreadable, without the file name, for a config it cannot read', () => {
    const s = scratch()
    write(opencodeJson(s), '{}')
    chmodSync(opencodeJson(s), 0o000)
    expect(read(s).opencode).toEqual({ kind: 'unknown', reason: 'unreadable' })
  })

  it('never returns a command argument, an environment value, a comment or another server', () => {
    const s = scratch()
    const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
    write(opencodeJsonc(s), `// sk-SECRET-COMMENT
{
  "mcp": { "servers": {
    "secret": { "type": "local", "command": ["/opt/secret/bin/tool", "--token", "ghp_SECRET_ARG"], "environment": { "API_KEY": "sk-SECRET-ENV" } },
    "agent-inbox": { "type": "local", "command": ${JSON.stringify(runtimeCommand(dir))} },
  } },
}
`)
    const hosts = read(s)
    const text = JSON.stringify(hosts)
    for (const secret of ['/opt/secret', 'ghp_SECRET_ARG', 'sk-SECRET', process.execPath, s.home]) expect(text, secret).not.toContain(secret)
    expect(Object.keys(hosts.opencode).sort()).toEqual(['kind', 'runtimeId', 'version'])

    // and a config that is broken names only a closed word, never what is in the file
    write(opencodeJson(s), '{"mcp": {"servers": {"x": {"environment": {"API_KEY": sk-SECRET-BROKEN}}}}}')
    expect(JSON.stringify(read(s).opencode)).toBe('{"kind":"unknown","reason":"invalid"}')
  })

  // test/agent-hosts.test.ts holds the viewer to the installer's own helper, as it does for Claude's
  // and Copilot's: owned is a Setup runtime, absent is no registration, and the bridge is a checkout.
  // F/link -> custom/sub and F/node -> the runtime's node: F/link/../node runs custom/node to the OS, and is F/node to realpath
  function throughLink(realNode: string): string {
    const custom = scratchDir('agent-hosts-custom-')
    mkdirSync(join(custom, 'sub'))
    writeFileSync(join(custom, 'node'), '#!/bin/sh\n')
    const f = scratchDir('agent-hosts-link-')
    symlinkSync(join(custom, 'sub'), join(f, 'link'))
    symlinkSync(realNode, join(f, 'node'))
    return `${f}/link/../node`
  }

  it('agrees with `runtime-config.mjs registration --host opencode` on which registrations Setup owns', () => {
    const elsewhere = () => installRuntimeVersion(scratchDir('agent-hosts-elsewhere-'), '1.2.8')
    const arrangements: Array<[string, (s: Scratch) => void, 'runtime' | 'none' | 'checkout' | 'other' | 'unknown']> = [
      ['absent file', () => {}, 'none'],
      ['no entry', (s) => writeServers(opencodeJson(s), {}), 'none'],
      ['no mcp at all', (s) => write(opencodeJson(s), '{"theme": "dark"}'), 'none'],
      ['old runtime', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8'))) }), 'runtime'],
      // #718: the installer lists its rules file under `instructions` beside the entry; Setup reads the entry alone
      ['old runtime, beside the installer\'s instructions entry', (s) => write(opencodeJson(s), JSON.stringify({
        instructions: ['CONTRIBUTING.md', join(folder(s), 'agent-inbox-instructions.md')],
        mcp: { servers: { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8'))) } },
      })), 'runtime'],
      ['current runtime, in a commented jsonc', (s) => write(opencodeJsonc(s), `// c\n{"mcp":{"servers":{"agent-inbox":{"type":"local","command":${JSON.stringify(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.3.0')))},}}},}`), 'runtime'],
      ['the bridge (a checkout)', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server([process.execPath, join(checkout(), 'dist', 'mcp-server.js')], {}) }), 'checkout'],
      ['a runtime outside the root', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(elsewhere())) }), 'other'],
      ['split', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server([join(installRuntimeVersion(s.runtimeRoot, '1.2.8'), 'bin', 'node'), join(checkout(), 'dist', 'mcp-server.js')]) }), 'unknown'],
      ['two runtimes', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server([join(installRuntimeVersion(s.runtimeRoot, '1.2.8'), 'bin', 'node'), join(installRuntimeVersion(s.runtimeRoot, '1.3.0'), 'dist', 'mcp-server.js')]) }), 'unknown'],
      ['tampered', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(dir)) })
        writeFileSync(join(dir, 'dist', 'mcp-server.js'), '// tampered\n')
      }, 'unknown'],
      ['invalid JSON', (s) => write(opencodeJson(s), '{'), 'unknown'],
      // a manifest of another product, in the root, naming itself: not Setup's runtime, by the viewer or the installer (#708 review)
      ['another product\'s runtime inside the root', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8', { product: 'other-tool' }))) }), 'unknown'],
      // `<link>/..` is the link's target's parent to the OS and the link's own parent to realpath: refused, never classified
      ['a .. segment that steps out of a link', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        writeServers(opencodeJson(s), { 'agent-inbox': server([throughLink(join(dir, 'bin', 'node')), join(dir, 'dist', 'mcp-server.js')]) })
      }, 'unknown'],
      ['a symlink alias whose target steps out of a link', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        writeServers(opencodeJson(s), { 'agent-inbox': server([aliasThroughLink(join(dir, 'bin', 'node')), join(dir, 'dist', 'mcp-server.js')]) })
      }, 'unknown'],
      // Update writes [node, entry] alone, so an element after the entry (a --project restriction) would be dropped
      ['a trailing argument on a Setup runtime', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        writeServers(opencodeJson(s), { 'agent-inbox': server([...runtimeCommand(dir), '--project', 'alpha']) })
      }, 'other'],
      ['a . segment', (s) => {
        const dir = installRuntimeVersion(s.runtimeRoot, '1.2.8')
        writeServers(opencodeJson(s), { 'agent-inbox': server([`${dir}/bin/./node`, join(dir, 'dist', 'mcp-server.js')]) })
      }, 'unknown'],
      // keys Setup never writes: a disabled server or its own environment would be dropped by a replace
      ['a disabled entry on a Setup runtime', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8')), { disabled: true }) }), 'other'],
      ['an entry with its own environment on a Setup runtime', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8')), { environment: { A: 'b' } }) }), 'other'],
      ['a bare command name', (s) => writeServers(opencodeJson(s), { 'agent-inbox': server(['node', join(checkout(), 'dist', 'mcp-server.js')]) }), 'unknown'],
      ['the older layout', (s) => write(opencodeJson(s), JSON.stringify({ mcp: { 'agent-inbox': server(runtimeCommand(installRuntimeVersion(s.runtimeRoot, '1.2.8'))) } })), 'unknown'],
      ['a remote server', (s) => writeServers(opencodeJson(s), { 'agent-inbox': { type: 'remote', url: 'https://example.com' } }), 'unknown'],
    ]
    const seen = new Set<string>()
    for (const [label, arrange, expected] of arrangements) {
      const s = scratch()
      arrange(s)
      const target = [opencodeJson(s), opencodeJsonc(s)].find((file) => existsSync(file)) ?? opencodeJson(s)
      const installer = spawnSync(process.execPath, [
        join(REPO, 'scripts', 'runtime-config.mjs'), 'registration', '--host', 'opencode',
        '--file', target, '--runtime-root', s.runtimeRoot,
      ], { encoding: 'utf8' })
      expect(installer.status, installer.stderr).toBe(0)
      const verdict = (JSON.parse(installer.stdout) as { status: string }).status
      const kind = read(s).opencode.kind
      expect(kind, `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(expected)
      expect(kind === 'runtime', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'owned')
      expect(kind === 'none', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'absent')
      // the installer splits Setup's unknown in two: a registration it cannot place, and one split across two runtimes or a runtime and something else
      expect(kind === 'unknown', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'unknown' || verdict === 'split')
      // the bridge, and any other command Setup does not run, is the installer's `custom`
      expect(kind === 'checkout' || kind === 'other', `${label}: installer says ${verdict}, viewer says ${kind}`).toBe(verdict === 'custom')
      seen.add(kind)
    }
    expect([...seen].sort()).toEqual(['checkout', 'none', 'other', 'runtime', 'unknown'])
  })
})

// #540: what Setup says about ~/.agent-inbox/bin/meshctl; the installer tests write the real ones.
describe('readCliShim', () => {
  const write = (home: string, text: string): void => {
    mkdirSync(join(home, '.agent-inbox', 'bin'), { recursive: true })
    writeFileSync(join(home, '.agent-inbox', 'bin', 'meshctl'), text, { mode: 0o755 })
  }
  const shim = (kind: string, node: string, script: string): string =>
    `#!/bin/sh\n# agent-inbox meshctl shim (#540), kind=${kind}, written by install-agents.sh. Do not edit.\nnode='${node}'\nmeshctl='${script}'\n`

  it('reads none, a stale runtime shim and a file the installer would not own, and returns no path from it', () => {
    const home = scratchDir('cli-shim-')
    expect(readCliShim(home)).toMatchObject({ kind: 'none' })
    write(home, shim('runtime', join(home, 'gone', 'bin', 'node'), join(home, 'gone', 'dist', 'meshctl.js')))
    const stale = readCliShim(home)
    expect(stale).toEqual({ kind: 'runtime', stale: true, name: 'meshctl', text: '~/.agent-inbox/bin/meshctl runs a Setup runtime that is gone; install or update the agents to rewrite it' })
    expect(JSON.stringify(stale)).not.toContain(home)
    for (const text of [shim('surprise', process.execPath, process.execPath), `#!/bin/bash\n${shim('runtime', process.execPath, process.execPath).split('\n').slice(1).join('\n')}`, `${shim('runtime', process.execPath, process.execPath)}${'#'.repeat(5000)}\n`]) {
      write(home, text)
      expect(readCliShim(home).kind).toBe('foreign')
    }
  })
})
