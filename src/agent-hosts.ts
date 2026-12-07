// Which Agent Inbox build each host's agents are registered to run (issue
// #197, part 2). VIEWER-PROCESS-ONLY and read-only: no process, no network, no
// lock, no write. It never asks the host CLIs (`claude mcp get` health-checks a
// server by starting it); it reads the same files the installer manages.
//
// What it reads, and the ONLY thing it keeps from each file:
//   ~/.claude.json               mcpServers['agent-inbox']  (Claude Code, user scope)
//   ~/.copilot/mcp-config.json   mcpServers['agent-inbox']  (Copilot CLI)
//   ~/.claude/settings.json      agent-inbox-shaped hook entries
//   opencode.json, opencode.jsonc in opencode's global folder
//                                mcp.servers['agent-inbox']  (opencode, JSONC, #708)
// Each file is parsed in memory and dropped. Every other MCP server, its env
// and any secret beside it are never returned, logged or cached: a result is a
// closed `kind`, a strict-semver `version`, a runtime id, or (for a source
// checkout only) the checkout's root.
//
// A registration is Setup's runtime under exactly the rule the installer uses
// before it may replace one (scripts/runtime-config.mjs
// classifyRuntimeRegistration): its node binary and entry script both resolve,
// by real filesystem identity, into the SAME directory under the runtime root,
// and that directory is an intact runtime whose manifest names it.
// test/agent-hosts.test.ts runs the installer's helper over the same files and
// holds the two to agreement, so Setup never offers to update a registration
// the installer would refuse to replace. scripts/runtime-config.mjs mirrors the
// hooks half too, and the opencode half (#708: the file the installer would edit,
// scripts/opencode-config.mjs opencodeWriteTarget, read as `registration --host opencode`
// reads it). (classifyHookLauncher, issue #218, which splits this rule's
// unknown into dead, elsewhere and unknown): both hook-install modes sort each
// entry by it before they refuse or replace another install's hook set.
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { parse as parseJsonc, parseTree, type ParseError } from 'jsonc-parser'
import { opencodeLauncherPaths } from './runtime-inventory.js'

export type HostKind = 'none' | 'runtime' | 'checkout' | 'other' | 'unknown'

/**
 * none     — no agent-inbox registration (or no agent-inbox hook entries)
 * runtime  — Setup's runtime: `runtimeId` under the runtime root, `version` its manifest's
 * checkout — a source checkout of this repo at `path`, which Setup does not manage
 * other    — some other command, which Setup does not manage (an MCP registration
 *            of a runtime outside the root included: the installer's `custom`)
 * unknown  — present but unreadable, malformed, split across builds, or not an
 *            intact runtime; for hooks, also a runtime outside the root (#232)
 *
 * OpenCode only (#708): `installed: false` on a `none` says there is no opencode folder to
 * register in, and `reason` on an `unknown` says why in a closed word (never a path, a value
 * or a parser's message), for the reasons the installer refuses with.
 */
export interface HostRegistration {
  kind: HostKind
  version?: string
  runtimeId?: string
  path?: string
  installed?: false
  reason?: OpencodeReason
}

export type OpencodeReason = 'folder' | 'unreadable' | 'link' | 'duplicate' | 'invalid' | 'not-object' | 'two-files' | 'nested' | 'old-layout' | 'shape' | 'command'

export interface AgentHosts {
  claude: HostRegistration
  copilot: HostRegistration
  opencode: HostRegistration
  hooks: HostRegistration
}

/** electron/runtime-verify.cjs verifyRuntimePayload, injectable so tests can count the hashing. */
export type RuntimeVerifier = (opts: {
  root: string
  expectedManifestDigest?: string
  expectedPlatform?: string
  expectedArch?: string
  expectedPackageVersion?: string
  expectedProduct?: string
  expectedNodeMajor?: number
  expectedNodeModulesAbi?: string
  requiredEntrypoints?: string[]
  requiredFiles?: string[]
}) => { manifest: { runtimeId: string; packageVersion?: unknown } }

/** Verify one directory under the runtime root: its version, or null when it is not an intact runtime of ours. */
export type RuntimeCheck = (dir: string, runtimeId: string) => { version: string | null } | null

const SERVER = 'agent-inbox'
const MANIFEST_FILE = 'runtime-manifest.json'
const PRODUCT = 'agent-inbox-runtime'
// docs/hooks.md's subcommands — the same set scripts/runtime-config.mjs uses
// to recognize one of our hook entries by shape.
const HOOK_SUBCOMMANDS = new Set(['notification', 'session-start', 'session-end', 'prompt-submit', 'stop', 'watch', 'activity'])
// ~/.claude.json carries per-project history and can grow large; anything past
// this is reported unknown rather than parsed on the viewer thread.
const MAX_CONFIG_BYTES = 64 * 1024 * 1024
const MAX_SMALL_FILE_BYTES = 4 * 1024 * 1024
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const RUNTIME_ID = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,159}$/
const CONTROL = /[\u0000-\u001f\u007f]/

const OPENCODE_FILES = ['opencode.json', 'opencode.jsonc']
const OPENCODE_MANAGED_KEYS = ['type', 'command', 'codemode', 'protocol']
const isSet = (value: string | undefined): value is string => typeof value === 'string' && value !== ''

/**
 * opencode's global folder as the installer writes in it (opencodeWriteTarget): $OPENCODE_CONFIG_DIR,
 * else $XDG_CONFIG_HOME/opencode, else ~/.config/opencode, an empty variable being unset. A variable
 * that is set and not absolute is a place opencode resolves from its own working directory: null.
 */
export function opencodeDirectory(home: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR'].some((name) => isSet(env[name]) && !isAbsolute(env[name]!))) return null
  if (isSet(env['OPENCODE_CONFIG_DIR'])) return env['OPENCODE_CONFIG_DIR']
  if (isSet(env['XDG_CONFIG_HOME'])) return join(env['XDG_CONFIG_HOME'], 'opencode')
  return join(home, '.config', 'opencode')
}

/** The host config files the installers manage under `home`; opencode's are the two in its folder, and the two in `.opencode` there. */
export function agentConfigFiles(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const folder = opencodeDirectory(home, env)
  return [
    join(home, '.claude.json'),
    join(home, '.copilot', 'mcp-config.json'),
    join(home, '.claude', 'settings.json'),
    ...(folder === null ? [] : [folder, ...OPENCODE_FILES.flatMap((name) => [join(folder, name), join(folder, '.opencode', name)])]),
  ]
}

type Config = { state: 'absent' } | { state: 'unreadable' } | { state: 'ok'; value: unknown }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

// Absent exactly when the installer's existsSync() says so (a dangling symlink
// included); anything else that cannot be read and parsed is unreadable.
function readConfig(path: string): Config {
  let size: number
  try {
    const st = statSync(path)
    if (!st.isFile()) return { state: 'unreadable' }
    size = st.size
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { state: 'absent' } : { state: 'unreadable' }
  }
  if (size > MAX_CONFIG_BYTES) return { state: 'unreadable' }
  try {
    const raw = readFileSync(path, 'utf8')
    return { state: 'ok', value: raw.trim() === '' ? {} : JSON.parse(raw) }
  } catch {
    return { state: 'unreadable' }
  }
}

function canonical(path: string): string | null {
  try {
    // native: the OS follows a symlink's target physically, where JS realpath normalizes its `..` lexically
    return realpathSync.native(path)
  } catch {
    return null
  }
}

function isUnder(root: string, child: string): boolean {
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep)
}

function firstSegmentUnder(root: string, child: string): string {
  return child.slice(root.length).replace(/^[/\\]/, '').split(/[\\/]/)[0] ?? ''
}

function smallJson(path: string): unknown {
  const st = lstatSync(path)
  if (!st.isFile() || st.size > MAX_SMALL_FILE_BYTES) return null
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

// The install folder whose dist/<script> the canonical `file` is, or null.
function installDir(file: string, script: string): string | null {
  return basename(file) === script && basename(dirname(file)) === 'dist' ? dirname(dirname(file)) : null
}

// A source checkout of this repo: beside a package.json named agent-inbox.
function isCheckout(dir: string): boolean {
  try {
    const pkg = smallJson(join(dir, 'package.json'))
    return isPlainObject(pkg) && pkg['name'] === 'agent-inbox'
  } catch {
    return false
  }
}

function runtimeRegistration(runtimeId: string, version: string | null): HostRegistration {
  const out: HostRegistration = { kind: 'runtime' }
  if (version && version.length <= 64 && SEMVER.test(version)) out.version = version
  if (RUNTIME_ID.test(runtimeId)) out.runtimeId = runtimeId
  return out
}

function checkoutRegistration(root: string): HostRegistration {
  return root.length <= 4096 && !CONTROL.test(root) ? { kind: 'checkout', path: root } : { kind: 'checkout' }
}

// One {command, entry} launcher, by the installer's structural rule. A
// runtime's layout outside the root (`elsewhere`) is never Setup's; each caller
// says what it is to Setup.
type Launcher = HostRegistration | { kind: 'elsewhere' }

// realpath applies `..` before it follows a link, so a path with a . or .. segment is never classified (the installer's rule)
const hasDotSegment = (path: string): boolean => path.split(/[\\/]/).some((segment) => segment === '.' || segment === '..')

function classifyLauncher(command: string, entry: string, runtimeRoot: string, check: RuntimeCheck, script: string): Launcher {
  // an entry that is not a path (`npx tsx src/…`) is somebody's own command
  if (!isAbsolute(entry)) return { kind: 'other' }
  if (hasDotSegment(entry) || (isAbsolute(command) && hasDotSegment(command))) return { kind: 'unknown' }
  const file = canonical(entry)
  // a command looked up on PATH is never inside a runtime directory
  const node = isAbsolute(command) ? canonical(command) : null
  if (!file || (isAbsolute(command) && !node)) return { kind: 'unknown' }
  const root = canonical(runtimeRoot)
  const nodeIn = root !== null && node !== null && isUnder(root, node)
  const fileIn = root !== null && isUnder(root, file)
  if (root !== null && (nodeIn || fileIn)) {
    if (nodeIn !== fileIn) return { kind: 'unknown' }
    const runtimeId = firstSegmentUnder(root, file)
    if (!runtimeId || runtimeId !== firstSegmentUnder(root, node!)) return { kind: 'unknown' }
    const verified = check(join(root, runtimeId), runtimeId)
    return verified ? runtimeRegistration(runtimeId, verified.version) : { kind: 'unknown' }
  }
  const dir = installDir(file, script)
  if (dir === null) return { kind: 'other' }
  if (existsSync(join(dir, MANIFEST_FILE))) return { kind: 'elsewhere' }
  return isCheckout(dir) ? checkoutRegistration(dir) : { kind: 'other' }
}

function mcpRegistration(path: string, runtimeRoot: string, check: RuntimeCheck): HostRegistration {
  const config = readConfig(path)
  if (config.state === 'absent') return { kind: 'none' }
  if (config.state === 'unreadable') return { kind: 'unknown' }
  const servers = isPlainObject(config.value) ? own(config.value, 'mcpServers') : undefined
  const entry = isPlainObject(servers) ? own(servers, SERVER) : undefined
  if (entry === undefined) return { kind: 'none' }
  const command = isPlainObject(entry) ? own(entry, 'command') : undefined
  const args = isPlainObject(entry) ? own(entry, 'args') : undefined
  if (typeof command !== 'string' || !Array.isArray(args) || typeof args[0] !== 'string') return { kind: 'unknown' }
  const launcher = classifyLauncher(command, args[0], runtimeRoot, check, 'mcp-server.js')
  // the registration installer's `custom`, which it never replaces
  return launcher.kind === 'elsewhere' ? { kind: 'other' } : launcher
}

// ── opencode (#708) ─────────────────────────────────────────────────────
// What scripts/opencode-config.mjs and `runtime-config.mjs registration --host opencode`
// decide, in the viewer, which ships without scripts/: which file the installer would
// edit, and whether its entry is a Setup runtime. Every file the installer looks at
// must be readable JSONC, or the installer refuses, and so is `unknown` here.

type JsoncConfig = { state: 'absent' } | { state: 'unreadable' } | { state: 'link' } | { state: 'invalid' } | { state: 'duplicate' } | { state: 'ok'; value: unknown }

// As readConfig, but JSONC (comments and trailing commas, a file with nothing in it holds {}), and a
// symlink to nothing is a file that is there and says nothing, never absent.
function readJsonc(path: string): JsoncConfig {
  let size: number
  try {
    const st = lstatSync(path)
    // the installer edits only a regular file of one link (opencode-config.mjs inspect)
    if (st.isSymbolicLink() || (st.isFile() && st.nlink > 1)) return { state: 'link' }
    if (!st.isFile()) return { state: 'unreadable' }
    size = st.size
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { state: 'absent' } : { state: 'unreadable' }
  }
  if (size > MAX_CONFIG_BYTES) return { state: 'unreadable' }
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return { state: 'unreadable' }
  }
  const errors: ParseError[] = []
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const options = { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true }
  const value: unknown = parseJsonc(text, errors, options)
  if (errors.length > 0) return { state: 'invalid' }
  return twiceOnPath(text, options) ? { state: 'duplicate' } : { state: 'ok', value: value === undefined ? {} : value }
}

// a key that appears twice along mcp → servers → agent-inbox: which one opencode keeps is not something to guess (opencode-config.mjs duplicateOnPath)
function twiceOnPath(text: string, options: { allowTrailingComma: boolean; allowEmptyContent: boolean }): boolean {
  type Node = ReturnType<typeof parseTree>
  const child = (node: Node, key: string): Node[] => node?.type === 'object'
    ? (node.children ?? []).filter((property) => property.children?.[0]?.value === key).map((property) => property.children?.[1])
    : []
  const walk = (nodes: Node[], keys: string[]): boolean => {
    if (keys.length === 0) return false
    const found = nodes.flatMap((node) => child(node, keys[0]!))
    return found.length > nodes.filter((node) => node?.type === 'object').length || walk(found, keys.slice(1))
  }
  const root = parseTree(text, [], options)
  return walk([root], ['mcp', 'servers', SERVER]) || walk([root], ['mcp', SERVER])
}

// Is `folder` there? true or false, or null for one that cannot be told (not readable, or a link to nothing).
function folderExists(folder: string): boolean | null {
  try {
    return statSync(folder).isDirectory() ? true : null
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return null
    try {
      lstatSync(folder)
      return null
    } catch {
      return false
    }
  }
}

const unknownBecause = (reason: OpencodeReason): HostRegistration => ({ kind: 'unknown', reason })

// the entry as the installer's adapter reads it: {node, entry} as absolute paths, or why not. Only an
// absolute path is placed: no PATH lookup, no cwd, and classifyLauncher refuses a . or .. segment.
function opencodePair(entry: unknown): { node: string; entry: string } | OpencodeReason {
  if (!isPlainObject(entry) || entry['type'] !== 'local' || !Array.isArray(entry['command']) || entry['command'].length < 2
    || !entry['command'].every((item) => typeof item === 'string')) return 'shape'
  if ('problem' in opencodeLauncherPaths(entry)) return 'command'
  const [node, file] = entry['command'] as [string, string]
  return isAbsolute(node) && isAbsolute(file) ? { node, entry: file } : 'command'
}

function opencodeRegistration(home: string, env: NodeJS.ProcessEnv, runtimeRoot: string, check: RuntimeCheck): HostRegistration {
  const folder = opencodeDirectory(home, env)
  if (folder === null) return unknownBecause('folder')
  const present = folderExists(folder)
  if (present === null) return unknownBecause('unreadable')
  if (!present) return { kind: 'none', installed: false }
  const nested = OPENCODE_FILES.map((name) => join(folder, '.opencode', name))
  const holders: unknown[] = []
  for (const file of [...OPENCODE_FILES.map((name) => join(folder, name)), ...nested]) {
    const config = readJsonc(file)
    if (config.state === 'absent') continue
    if (config.state !== 'ok') return unknownBecause(config.state)
    if (!isPlainObject(config.value)) return unknownBecause('not-object')
    const mcp = own(config.value, 'mcp')
    if (!isPlainObject(mcp)) continue
    // the older mcp.<name> layout is read by opencode as the same server, and cannot be told apart from the new
    if (Object.hasOwn(mcp, SERVER)) return unknownBecause('old-layout')
    const servers = own(mcp, 'servers')
    const entry = isPlainObject(servers) ? own(servers, SERVER) : undefined
    if (entry === undefined) continue
    // opencode loads .opencode there only when started in that folder, so the installer refuses beside it
    if (nested.includes(file)) return unknownBecause('nested')
    holders.push(entry)
  }
  if (holders.length > 1) return unknownBecause('two-files')
  if (holders.length === 0) return { kind: 'none' }
  const pair = opencodePair(holders[0])
  if (typeof pair === 'string') return unknownBecause(pair)
  // keys Setup never writes (a disabled server, an environment) would be dropped by a replace: not Setup's
  // or a command with an element after the entry (--project …), which Update's [node, entry] would drop
  const holder = holders[0] as { command: unknown[] }
  if (Object.keys(holder).some((key) => !OPENCODE_MANAGED_KEYS.includes(key)) || holder.command.length !== 2) return { kind: 'other' }
  const launcher = classifyLauncher(pair.node, pair.entry, runtimeRoot, check, 'mcp-server.js')
  return launcher.kind === 'elsewhere' ? { kind: 'other' } : launcher
}

// Every hook entry shaped like ours ({command, args:[entry, subcommand]}),
// across every event and group; another tool's hooks are never collected.
function hookLaunchers(settings: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const hooks = isPlainObject(settings) ? own(settings, 'hooks') : undefined
  if (!isPlainObject(hooks)) return out
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      const list = isPlainObject(group) ? own(group, 'hooks') : undefined
      if (!Array.isArray(list)) continue
      for (const entry of list) {
        const args = isPlainObject(entry) ? own(entry, 'args') : undefined
        if (Array.isArray(args) && args.length === 2 && HOOK_SUBCOMMANDS.has(args[1] as string)) {
          out.push(entry as Record<string, unknown>)
        }
      }
    }
  }
  return out
}

function hooksRegistration(path: string, runtimeRoot: string, check: RuntimeCheck): HostRegistration {
  const config = readConfig(path)
  if (config.state === 'absent') return { kind: 'none' }
  if (config.state === 'unreadable') return { kind: 'unknown' }
  const launchers = hookLaunchers(config.value)
  if (launchers.length === 0) return { kind: 'none' }
  const results = launchers.map((entry): HostRegistration => {
    const command = own(entry, 'command')
    const args = own(entry, 'args') as unknown[]
    if (typeof command !== 'string' || typeof args[0] !== 'string') return { kind: 'unknown' }
    const launcher = classifyLauncher(command, args[0], runtimeRoot, check, 'hook-cli.js')
    // another install's set to the hook installer, which refuses beside it (#232)
    return launcher.kind === 'elsewhere' ? { kind: 'unknown' } : launcher
  })
  const first = results[0]!
  const same = results.every((r) =>
    r.kind === first.kind && r.runtimeId === first.runtimeId && r.path === first.path && r.version === first.version)
  return same ? first : { kind: 'unknown' }
}

/** Each host's agent-inbox registration and Claude's hooks, read from the config files under `home` (opencode's, from the folder `env` names). */
export function readAgentHosts({ home, runtimeRoot, checkRuntime, env = process.env }: {
  home: string
  runtimeRoot: string
  checkRuntime: RuntimeCheck
  /** where opencode's XDG_CONFIG_HOME and OPENCODE_CONFIG_DIR are read from (#708) */
  env?: NodeJS.ProcessEnv
}): AgentHosts {
  // one verification per runtime directory per read, however many entries name it
  const seen = new Map<string, { version: string | null } | null>()
  const check: RuntimeCheck = (dir, runtimeId) => {
    if (!seen.has(dir)) seen.set(dir, checkRuntime(dir, runtimeId))
    return seen.get(dir) ?? null
  }
  const [claude, copilot, settings] = agentConfigFiles(home, env) as [string, string, string]
  return {
    claude: mcpRegistration(claude, runtimeRoot, check),
    copilot: mcpRegistration(copilot, runtimeRoot, check),
    opencode: opencodeRegistration(home, env, runtimeRoot, check),
    hooks: hooksRegistration(settings, runtimeRoot, check),
  }
}

// The registered runtime's own Node identity. Ownership is the question, not
// whether THIS app could run that build: a runtime built on another Node major
// (an app upgrade moved on) is still an intact runtime of ours, so the
// verifier is told to expect exactly what the manifest itself declares.
function declaredNode(dir: string): { major: number; abi: string } | null {
  try {
    const manifest = smallJson(join(dir, MANIFEST_FILE))
    if (!isPlainObject(manifest)) return null
    const match = /^v?(\d+)\.\d+\.\d+/.exec(String(manifest['nodeVersion'] ?? ''))
    const abi = manifest['nodeModulesAbi']
    return match && typeof abi === 'string' ? { major: Number(match[1]), abi } : null
  } catch {
    return null
  }
}

/**
 * The installer's ownership test for one directory under the runtime root:
 * every manifested file present and hashing to its record, nothing extra, no
 * symlink, and a manifest whose own digest and runtime id re-derive and name
 * this directory. Nothing this app requires of its OWN payload (version,
 * platform, Node ABI, the helper files a later release added) is asked of an
 * older build.
 */
export function registeredRuntimeVersion(dir: string, runtimeId: string, verify: RuntimeVerifier): { version: string | null } | null {
  const node = declaredNode(dir)
  if (!node) return null
  try {
    const { manifest } = verify({
      root: dir,
      expectedProduct: PRODUCT,
      expectedNodeMajor: node.major,
      expectedNodeModulesAbi: node.abi,
      requiredEntrypoints: [],
      requiredFiles: [],
    })
    if (manifest.runtimeId !== runtimeId) return null
    return { version: typeof manifest.packageVersion === 'string' ? manifest.packageVersion : null }
  } catch {
    return null
  }
}

/**
 * `~/.agent-inbox/bin/meshctl`, the shim install-agents.sh writes (#540), as Setup reports it:
 * `kind` none, runtime (an app runtime's meshctl), checkout (a source checkout's) or foreign (a
 * file the installer did not write, which it leaves alone), `stale` when the Node or meshctl.js
 * it runs is gone, and the words the Setup panel shows. They are built here, not in a page file,
 * so no viewer or page file names meshctl (test/mesh.test.ts). Read by the installer's own
 * ownership rule: a regular file this user owns whose first two lines are `#!/bin/sh` and the
 * marker. No path from the file is returned. Setup never edits a shell profile, so `command`,
 * the PATH line, is handed over while the shim works, never applied.
 */
export interface CliShim {
  kind: 'none' | 'runtime' | 'checkout' | 'foreign'
  stale?: true
  name: string
  text: string
  hint?: string
  command?: string
}

const SHIM_DISPLAY = '~/.agent-inbox/bin/meshctl'
const SHIM_MARKER = /^# agent-inbox meshctl shim \(#540\), kind=(runtime|checkout), written by install-agents\.sh\. Do not edit\.$/
const SHIM_MAX_BYTES = 4096
const PATH_HINT = 'To run meshctl from a terminal, add this line to your shell profile (~/.zprofile for zsh), then open a new terminal:'
const PATH_LINE = 'export PATH="$HOME/.agent-inbox/bin:$PATH"'

// One `name='…'` line in the installer's sh quoting ('\'' for a quote), or null.
function shimValue(line: string | undefined, name: string): string | null {
  const match = line === undefined ? null : new RegExp(`^${name}='((?:[^']|'\\\\'')*)'$`).exec(line)
  return match ? match[1]!.replaceAll(`'\\''`, `'`) : null
}

function shimKind(file: string): Pick<CliShim, 'kind' | 'stale'> {
  try {
    const at = lstatSync(file)
    if (!at.isFile() || (typeof process.getuid === 'function' && at.uid !== process.getuid()) || at.size > SHIM_MAX_BYTES) return { kind: 'foreign' }
    const lines = readFileSync(file, 'utf8').split('\n')
    const kind = lines[0] === '#!/bin/sh' ? SHIM_MARKER.exec(lines[1] ?? '')?.[1] : undefined
    if (kind !== 'runtime' && kind !== 'checkout') return { kind: 'foreign' }
    const node = shimValue(lines[2], 'node')
    const script = shimValue(lines[3], 'meshctl')
    let fresh = false
    try {
      fresh = node !== null && script !== null && (statSync(node).mode & 0o111) !== 0 && statSync(script).isFile()
    } catch {
      fresh = false
    }
    return fresh ? { kind } : { kind, stale: true }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'none' } : { kind: 'foreign' }
  }
}

export function readCliShim(home: string): CliShim {
  const { kind, stale } = shimKind(join(home, '.agent-inbox', 'bin', 'meshctl'))
  const name = 'meshctl'
  const works = (text: string): CliShim => ({ kind, name, text, hint: PATH_HINT, command: PATH_LINE })
  switch (kind) {
    case 'none':
      return { kind, name, text: `not installed; Setup writes ${SHIM_DISPLAY} when it installs or updates the agents` }
    case 'runtime':
      return stale
        ? { kind, stale, name, text: `${SHIM_DISPLAY} runs a Setup runtime that is gone; install or update the agents to rewrite it` }
        : works(`${SHIM_DISPLAY} runs a Setup runtime`)
    case 'checkout':
      return stale
        ? { kind, stale, name, text: `${SHIM_DISPLAY} runs a source checkout whose build is gone (not managed by Setup)` }
        : works(`${SHIM_DISPLAY} runs a source checkout (not managed by Setup)`)
    default:
      return { kind, name, text: `${SHIM_DISPLAY} was not written by Setup, so Setup leaves it alone` }
  }
}
