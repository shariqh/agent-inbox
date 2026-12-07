// Which Setup runtimes are installed, what still uses each one, and how much
// room each takes (issue #294). VIEWER-PROCESS-ONLY and read-only: no process,
// no network, no lock, no write.
//
// "Uses" is the rule scripts/runtime-config.mjs applies before
// prune-runtimes.sh removes a runtime (scanRuntimeReferences), mirrored here so
// Settings can say what Remove would do; test/runtime-inventory.test.ts runs the script's
// own helper over the same files and holds the two to agreement. The script
// decides again under the setup lock, and also keeps a runtime that a running
// process uses, which nothing here can see. Each host config is parsed in
// memory and dropped: only which runtimes it uses is kept, never a command, an
// argument or anything else in it (opencode's may be JSONC, #706: the parse
// mirrors scripts/opencode-config.mjs, which the viewer's app does not ship). A mesh agent's start profile or shim (#695)
// is read the same way, and names the agent it starts.
//
// A runtime a running agent-inbox-driver is pinned to (#412) is used too: a
// pin under `<runtime root>/.pins/<id>/` read by the script's own rules
// (scripts/runtime-pins.mjs readRuntimePins). The script checks a pin's driver
// by pid AND start identity; this process runs nothing, so it checks the
// pid alone (`kill(pid, 0)`, a probe that starts no process). A pid reused
// after a crash therefore reads as used here until the next prune sweeps the
// stale pin: the panel errs toward keeping, never toward offering a Remove
// the prune would refuse.
//
// A runtime's size is its manifest's recorded total. The bounded walk only
// says whether the folder still matches that manifest, because the prune keeps
// one that does not (runtime-config.mjs `changed`), so it runs for an unused
// runtime alone: this app's runtime and one in use are kept whatever their
// folders hold. A walk lstats every file (about 40 ms for a 4,000-file
// runtime), so viewer.ts keeps both answers for as long as the folder's and
// its manifest's stamps hold. The prune's own check also hashes each file
// (the main thread here cannot), so a file changed in place at the same size
// and mode shows here as unused, and the prune keeps it and says why.
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'

export type RuntimeStatus = 'current' | 'used' | 'unused' | 'changed' | 'not-a-runtime' | 'unchecked'

/**
 * current       — this app's own runtime
 * used          — a host config or a mesh agent uses it, or a running driver is pinned to it (`usedBy` names which)
 * unused        — nothing does: Setup's prune removes it
 * changed       — no longer matches its manifest, so the prune leaves it
 * not-a-runtime — a folder without a manifest naming it, which the prune leaves
 * unchecked     — a host config, an agent's start profile or shim, or the driver pins could not be read, so nothing is offered
 */
export interface RuntimeEntry {
  runtimeId: string
  version: string | null
  /** what its manifest records, or null for a folder that is not a runtime */
  bytes: number | null
  status: RuntimeStatus
  usedBy: string[]
}

export interface RuntimeInventory {
  /** 'unknown' when a host config or the driver pins exist but prove nothing */
  state: 'ok' | 'unknown'
  /** that config, under `~/` when it is in the home folder */
  unreadable?: string
  /** why, in the prune's own words: "is not valid JSON" */
  reason?: string
  /**
   * The runtime folder, or one folder in it, could not be read (#708), so `entries` may be missing runtimes:
   * the first such path, under `~/` when it is in the home folder, why in fixed words, and how many there are.
   * Absent when everything was read. Nothing is offered for what was not read.
   */
  incomplete?: { file: string; reason: string; count: number }
  entries: RuntimeEntry[]
}

/** One runtime folder as its manifest describes it: null when no manifest names this folder. */
export interface RuntimeMeasure {
  version: string | null
  bytes: number
  /** every file there and nothing else, at its recorded size and mode; null when not walked */
  intact: boolean | null
}
/** measureRuntime, or a cached copy of it: `walk` asks for `intact` too. */
export type RuntimeMeasurer = (dir: string, runtimeId: string, walk: boolean) => RuntimeMeasure | null

const MANIFEST_FILE = 'runtime-manifest.json'
const PRODUCT = 'agent-inbox-runtime'
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
// A runtime holds about 4,000 files; a folder with this many entries is no runtime of ours.
const MAX_WALK_ENTRIES = 50_000
const MAX_CONFIG_BYTES = 64 * 1024 * 1024
const MAX_LAUNCHER_PATHS = 4096
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
// what a string splits into pieces at: the words of a command line and each side of KEY=value
const PIECE_SEPARATORS = /[\s'"=:;,]+/
// what a runtime id is made of: one of these on either side makes a longer name
const RUNTIME_ID_CHAR = /[0-9A-Za-z._+-]/
const LABELS = new Map([
  ['.claude.json', 'Claude Code'],
  ['settings.json', 'Claude Code settings'],
  ['settings.local.json', 'Claude Code settings'],
  ['mcp-config.json', 'Copilot CLI'],
  ['claude_desktop_config.json', 'Claude Desktop'],
  ['opencode.json', 'OpenCode'],
  ['opencode.jsonc', 'OpenCode'],
])
const OPENCODE_CONFIG_NAMES = ['opencode.json', 'opencode.jsonc']
const isSet = (value: string | undefined): value is string => typeof value === 'string' && value !== ''

// What follows mirrors scripts/opencode-config.mjs, which says where each rule
// comes from (opencode v2.4.5): the files its global and system config load, and
// what a launcher's command and cwd can and cannot be resolved to.

// an environment variable that moves opencode's global directory to a path that is not absolute, which opencode resolves from its own working directory
function opencodeEnvProblems(env: NodeJS.ProcessEnv): Array<{ file: string; reason: string }> {
  return ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR']
    .filter((name) => isSet(env[name]) && !isAbsolute(env[name]!))
    .map((name) => ({ file: name, reason: 'is not an absolute path, which opencode resolves from its own working directory' }))
}

function opencodeSystemDirectory(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'darwin') return '/Library/Application Support/opencode'
  if (process.platform === 'win32') return join(env['ProgramData'] || 'C:\\ProgramData', 'opencode')
  return '/etc/opencode'
}

// a folder that cannot be told about, in fixed words: null for a folder, or for one that is simply not there
function directoryProblem(directory: string, home: string): string | null {
  try {
    return statSync(directory).isDirectory() ? null : 'is not a folder'
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') return unreadable(err)
    const link = danglingLink(directory)
    return link === null ? null : `cannot be read: ${shown(link, home)} is a symlink to something that is not there`
  }
}

// opencodeConfigSources in scripts/opencode-config.mjs: the files, and each folder of opencode's global config that cannot be told about
function opencodeConfigSources(home: string, env: NodeJS.ProcessEnv): { files: string[]; problems: Array<{ file: string; reason: string }> } {
  const roots = [join(home, '.config', 'opencode')]
  if (isSet(env['XDG_CONFIG_HOME']) && isAbsolute(env['XDG_CONFIG_HOME'])) roots.push(join(env['XDG_CONFIG_HOME'], 'opencode'))
  if (isSet(env['OPENCODE_CONFIG_DIR']) && isAbsolute(env['OPENCODE_CONFIG_DIR'])) roots.push(env['OPENCODE_CONFIG_DIR'])
  const namesIn = (directory: string) => OPENCODE_CONFIG_NAMES.map((name) => join(directory, name))
  const files: string[] = []
  const problems: Array<{ file: string; reason: string }> = []
  for (const root of new Set(roots)) {
    files.push(...namesIn(root), ...namesIn(join(root, '.opencode')))
    const broken = [root, join(root, '.opencode')].flatMap((folder) => {
      const reason = directoryProblem(folder, home)
      return reason === null ? [] : [{ file: folder, reason }]
    })
    problems.push(...broken)
    if (broken.some((one) => one.file === root)) continue
    const projectFolder = join(root, 'project')
    let projects: string[]
    try {
      projects = readdirSync(projectFolder).sort()
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') {
        problems.push({ file: projectFolder, reason: unreadable(err) })
        continue
      }
      const link = danglingLink(projectFolder)
      if (link !== null) problems.push({ file: projectFolder, reason: `cannot be read: ${shown(link, home)} is a symlink to something that is not there` })
      continue
    }
    for (const project of projects) files.push(...namesIn(join(projectFolder, project)))
  }
  files.push(...namesIn(opencodeSystemDirectory(env)))
  return { files: [...new Set(files)], problems }
}

const VARIABLE = /\{(?:env|file):/

function relativePath(item: string, executable: boolean): boolean {
  if (isAbsolute(item) || item.startsWith('~/')) return false
  return /^\.\.?(?:\/|$)/.test(item) || (executable && item.includes('/'))
}

// beyond a launcher's own strings, the absolute paths its command leads to from an absolute cwd; or why that cannot be told
export function opencodeLauncherPaths(launcher: Record<string, unknown>): { paths: string[] } | { problem: string } {
  const command = Array.isArray(launcher['command']) ? launcher['command'] : [launcher['command']]
  const items = command.filter((item): item is string => typeof item === 'string')
  const cwd = typeof launcher['cwd'] === 'string' ? launcher['cwd'] : null
  if ([...items, ...(cwd === null ? [] : [cwd])].some((text) => VARIABLE.test(text))) {
    return { problem: 'starts its command through an {env:} or {file:} variable, which cannot be resolved' }
  }
  if (cwd !== null && isAbsolute(cwd)) return { paths: items.filter((item) => !isAbsolute(item)).map((item) => resolve(cwd, item)) }
  if (items.some((item, at) => relativePath(item, at === 0))) {
    return { problem: 'starts its command by a relative path and has no absolute cwd to place it' }
  }
  return { paths: [] }
}

/** The host config files whose launchers can use a runtime, under `home`: runtime-config.mjs referenceFiles. */
export function referenceFiles(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    join(home, '.claude.json'),
    join(home, '.claude', 'settings.json'),
    join(home, '.claude', 'settings.local.json'),
    join(home, '.copilot', 'mcp-config.json'),
    join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
    join(home, '.config', 'Claude', 'claude_desktop_config.json'),
    ...opencodeConfigSources(home, env).files,
  ]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUnder(root: string, child: string): boolean {
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep)
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code
}

// A failed read in fixed words, its error code and nothing else, as
// runtime-config.mjs says it: never a message, which can quote the file (#337).
function unreadable(err: unknown): string {
  const code = errorCode(err)
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? `is unreadable (${code})` : 'is unreadable'
}

/**
 * The folder `dir` as its own manifest describes it, when that manifest is a
 * plain file naming the folder as an Agent Inbox runtime; else null. Its size
 * is the manifest's recorded total; with `walk`, `intact` comes from one
 * bounded walk.
 */
export function measureRuntime(dir: string, runtimeId: string, walk = true): RuntimeMeasure | null {
  const path = join(dir, MANIFEST_FILE)
  let manifest: unknown
  try {
    const st = lstatSync(path)
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null
    manifest = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
  if (!isPlainObject(manifest) || manifest['product'] !== PRODUCT || manifest['runtimeId'] !== runtimeId) return null
  const listed = manifest['files']
  if (!Array.isArray(listed)) return null
  const files = new Map<string, { size: number; mode: number }>()
  let bytes = 0
  for (const file of listed) {
    if (!isPlainObject(file)) return null
    const { path: name, size, mode } = file
    if (typeof name !== 'string' || typeof size !== 'number' || typeof mode !== 'number') return null
    files.set(name, { size, mode })
    bytes += size
  }
  const version = manifest['packageVersion']
  return {
    version: typeof version === 'string' && version.length <= 64 && SEMVER.test(version) ? version : null,
    bytes,
    intact: walk ? matchesManifest(dir, files) : null,
  }
}

// Every entry under `dir` is a manifested regular file at its recorded size
// and mode, and every manifested file is there: what the prune's verification
// checks first, short of hashing. Bounded, so a folder that is no runtime
// costs a known amount.
function matchesManifest(dir: string, files: Map<string, { size: number; mode: number }>): boolean {
  let seen = 0
  let matched = 0
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()!
    let names: string[]
    try {
      names = readdirSync(rel ? join(dir, rel) : dir)
    } catch {
      return false
    }
    for (const name of names) {
      seen += 1
      if (seen > MAX_WALK_ENTRIES) return false
      const path = rel ? `${rel}/${name}` : name
      if (path === MANIFEST_FILE) continue
      let st: import('node:fs').Stats
      try {
        st = lstatSync(join(dir, path))
      } catch {
        return false
      }
      if (st.isDirectory()) {
        stack.push(path)
        continue
      }
      const recorded = files.get(path)
      if (!st.isFile() || !recorded || recorded.size !== st.size || recorded.mode !== (st.mode & 0o777)) return false
      matched += 1
    }
  }
  return matched === files.size
}

// The deepest entry that exists on `path`'s way down, when it is a symlink whose target is gone.
function danglingLink(path: string): string | null {
  let current = path
  for (;;) {
    let entry: import('node:fs').Stats
    try {
      entry = lstatSync(current)
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
      continue
    }
    if (!entry.isSymbolicLink()) return null
    try {
      statSync(current)
      return null
    } catch {
      return current
    }
  }
}

type Config = { state: 'missing' } | { state: 'unknown'; reason: string } | { state: 'ok'; value: unknown }

// A host config: missing (it says nothing), unknown (it exists but proves
// nothing, with why, as runtime-config.mjs says it), or its JSON.
function readConfig(file: string, home: string): Config {
  let st: import('node:fs').Stats
  try {
    st = statSync(file)
  } catch (err) {
    const code = errorCode(err)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return { state: 'unknown', reason: unreadable(err) }
    const dangling = danglingLink(file)
    return dangling === null
      ? { state: 'missing' }
      : { state: 'unknown', reason: `cannot be read: ${shown(dangling, home)} is a symlink to something that is not there` }
  }
  if (!st.isFile()) return { state: 'unknown', reason: 'is not a regular file' }
  if (st.size > MAX_CONFIG_BYTES) return { state: 'unknown', reason: 'is larger than 64 MB' }
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    return { state: 'unknown', reason: unreadable(err) }
  }
  // never the parser's message: it can quote the file, secrets and all
  if (OPENCODE_CONFIG_NAMES.includes(basename(file))) {
    // as scripts/opencode-config.mjs parseJsonc: comments and trailing commas, a file with nothing in it is {}
    const errors: ParseError[] = []
    const value: unknown = parseJsonc(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw, errors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true })
    return errors.length > 0 ? { state: 'unknown', reason: 'is not valid JSON' } : { state: 'ok', value: value === undefined ? {} : value }
  }
  try {
    return { state: 'ok', value: raw.trim() === '' ? {} : JSON.parse(raw) }
  } catch {
    return { state: 'unknown', reason: 'is not valid JSON' }
  }
}

function stringValues(value: unknown): string[] {
  const out: string[] = []
  const queue: unknown[] = [value]
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i]
    if (typeof node === 'string') out.push(node)
    else if (Array.isArray(node)) for (const item of node) queue.push(item)
    else if (isPlainObject(node)) for (const item of Object.values(node)) queue.push(item)
  }
  return out
}

// a launcher's command: a string, or opencode's array holding strings
function isCommand(value: unknown): boolean {
  return typeof value === 'string' || (Array.isArray(value) && value.some((item) => typeof item === 'string'))
}

function findLaunchers(value: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const queue: unknown[] = [value]
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i]
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item)
    } else if (isPlainObject(node)) {
      if (isCommand(node['command'])) out.push(node)
      for (const item of Object.values(node)) queue.push(item)
    }
  }
  return out
}

// Each of `texts` whole, and each piece of it, without repeats.
function candidatesOf(texts: string[]): Set<string> {
  const out = new Set<string>()
  for (const text of texts) {
    out.add(text)
    for (const piece of text.split(PIECE_SEPARATORS)) if (piece) out.add(piece)
  }
  return out
}

// Rule (a) for one candidate: whether it names `id` as a whole name, other than
// at the end of a path to a folder that is not there. The text up to and
// including the id is that folder.
function namesById(candidate: string, id: string, home: string): boolean {
  for (let at = candidate.indexOf(id); at >= 0; at = candidate.indexOf(id, at + 1)) {
    const end = at + id.length
    if ((at > 0 && RUNTIME_ID_CHAR.test(candidate[at - 1]!)) || (end < candidate.length && RUNTIME_ID_CHAR.test(candidate[end]!))) continue
    const folder = placedPath(candidate.slice(0, end), home)
    if (folder === null || !isAbsence(statError(folder))) return true
  }
  return false
}

// `candidate` as a path to follow: absolute, or `~/` under `home`; else null.
function placedPath(candidate: string, home: string): string | null {
  if (candidate.startsWith('/')) return candidate
  if (candidate.startsWith('~/')) return join(home, candidate.slice(2))
  return null
}

// stat's error code for `path`, or null when it succeeds.
function statError(path: string): string | null {
  try {
    statSync(path)
    return null
  } catch (err) {
    return errorCode(err) ?? 'EUNKNOWN'
  }
}

const isAbsence = (code: string | null): boolean => code === 'ENOENT' || code === 'ENOTDIR'

// A file's identity, its (dev, ino), or null when stat fails.
function identityOf(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}`
  } catch {
    return null
  }
}

// The identities of `path` resolved and of every folder above it; when `path`
// cannot be resolved, of the deepest folder above it that can.
function identitiesAbove(path: string): Set<string> {
  let real: string | null = null
  for (let at = path; real === null;) {
    try {
      // native, as the ownership check: the prune must see the runtime the OS runs, not a lexically normalized path
      real = realpathSync.native(at)
    } catch {
      const up = dirname(at)
      if (up === at) return new Set()
      at = up
    }
  }
  const out = new Set<string>()
  for (let at = real; ; at = dirname(at)) {
    const identity = identityOf(at)
    if (identity !== null) out.add(identity)
    if (dirname(at) === at) return out
  }
}

type Scan = { runtimes: Array<{ id: string; identity: string | null }>; rootIdentity: string | null; home: string; budget: { paths: number } }

// Rule (b) for one launcher's strings: adds each runtime an absolute or `~/`
// candidate among them leads into; false, adding nothing, past the path limit.
function launcherUses(strings: string[], { runtimes, rootIdentity, home, budget }: Scan, use: (id: string) => void): boolean {
  const placed = [...candidatesOf(strings)].map((c) => placedPath(c, home)).filter((p): p is string => p !== null)
  budget.paths += placed.length
  if (budget.paths > MAX_LAUNCHER_PATHS) return false
  for (const path of placed) {
    const code = statError(path)
    if (isAbsence(code)) continue
    const above = identitiesAbove(path)
    const inRoot = code !== null && rootIdentity !== null && above.has(rootIdentity)
    for (const { id, identity } of runtimes) {
      if (inRoot || (identity !== null && above.has(identity))) use(id)
    }
  }
  return true
}

// Rule (a) over `texts`: each runtime one of them names as a whole name.
function namedUses(texts: string[], { runtimes, home }: Scan, use: (id: string) => void): void {
  for (const { id } of runtimes) {
    if (texts.some((text) => text.includes(id) && [...candidatesOf([text])].some((c) => namesById(c, id, home)))) use(id)
  }
}

// Which of `ids` the host configs under `home` and the mesh agents in
// `meshDirs` use, by label; or the first file that proves nothing, and why.
function scanUses(home: string, runtimeRoot: string, ids: string[], meshDirs: string[], env: NodeJS.ProcessEnv): { uses: Map<string, Set<string>> } | { unreadable: string; reason: string } {
  const scan: Scan = { runtimes: ids.map((id) => ({ id, identity: identityOf(join(runtimeRoot, id)) })), rootIdentity: identityOf(runtimeRoot), home, budget: { paths: 0 } }
  const uses = new Map<string, Set<string>>()
  // a runtime folder (or the root) that is there but cannot be told apart by identity could be what a symlinked launcher leads into
  for (const path of [runtimeRoot, ...ids.map((id) => join(runtimeRoot, id))]) {
    const code = statError(path)
    if (code !== null && !isAbsence(code)) return { unreadable: path, reason: unreadable({ code }) }
  }
  const tooMany = `names more than ${MAX_LAUNCHER_PATHS} paths in its launchers, too many to check`
  const [moved] = [...opencodeEnvProblems(env), ...opencodeConfigSources(home, env).problems]
  if (moved) return { unreadable: moved.file, reason: moved.reason }
  for (const file of referenceFiles(home, env)) {
    const config = readConfig(file, home)
    if (config.state === 'missing') continue
    if (config.state === 'unknown') return { unreadable: file, reason: config.reason }
    const label = LABELS.get(basename(file)) ?? file
    const use = (id: string) => uses.set(id, (uses.get(id) ?? new Set()).add(label))
    const launchers = findLaunchers(config.value)
    // opencode's launchers may name their command through a variable, or a relative path from a cwd (#706)
    const placed = OPENCODE_CONFIG_NAMES.includes(basename(file)) ? launchers.map(opencodeLauncherPaths) : launchers.map(() => ({ paths: [] as string[] }))
    for (const one of placed) if ('problem' in one) return { unreadable: file, reason: one.problem }
    // (b) a launcher path that leads into a runtime, by identity
    if (!launchers.every((launcher, at) => launcherUses([...stringValues(launcher), ...((placed[at] as { paths: string[] }).paths)], scan, use))) return { unreadable: file, reason: tooMany }
    // (a) the id as a whole name, anywhere in the config
    namedUses(stringValues(config.value), scan, use)
  }
  for (const source of agentSources(meshDirs)) {
    if ('reason' in source) return { unreadable: source.file, reason: source.reason }
    const use = (id: string) => uses.set(id, (uses.get(id) ?? new Set()).add(source.label))
    if (!launcherUses(source.launcher, scan, use)) return { unreadable: source.file, reason: tooMany }
    namedUses(source.texts, scan, use)
  }
  return { uses }
}

// A mesh agent's start profile, <mesh dir>/mesh/wrappers/<id>.json, and the
// shims in <mesh dir>/bin, as runtime-config.mjs agentSources reads them
// (#695): only a profile named <id>.json and a file whose first two lines are
// a shim's, each a regular file never reached through a symlink, at most 64 KiB.
const AGENT_FILE_MAX_BYTES = 64 * 1024
const MAX_AGENT_FILES = 1024
const AGENT_NAME = '[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?'
const PROFILE_NAME = new RegExp(`^(${AGENT_NAME})\\.json$`)
const SHIM_NAME = new RegExp(`^${AGENT_NAME}$`)
const SHIM_HEAD = new RegExp(`^#!/bin/sh\\n# agent-inbox (${AGENT_NAME}) shim \\(#\\d+\\)`)
const SHIM_PATH = /^(?:node|meshctl)='((?:[^']|'\\'')*)'$/gm

/**
 * The mesh dirs whose agents can use a runtime (runtime-config.mjs meshDirsOf):
 * the one an absolute AGENT_INBOX_MESH_DIR names, else an AGENT_INBOX_DB hub's
 * folder, and `~/.agent-inbox`, where the command-line shim always is.
 */
export function meshDirsOf(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const own = join(home, '.agent-inbox')
  const configured = env['AGENT_INBOX_MESH_DIR']
  const db = env['AGENT_INBOX_DB']
  const dir = configured && isAbsolute(configured) ? configured : db ? dirname(resolve(db)) : own
  return dir === own ? [own] : [dir, own]
}

type AgentRead = { state: 'skipped' } | { state: 'unknown'; reason: string } | { state: 'ok'; text: string }
type AgentSource = { file: string; label: string; launcher: string[]; texts: string[] } | { file: string; reason: string }

function agentFolder(path: string): { names: string[] } | { reason: string } | null {
  let st: import('node:fs').Stats
  try {
    st = statSync(path)
  } catch (err) {
    return isAbsence(errorCode(err) ?? null) ? null : { reason: unreadable(err) }
  }
  if (!st.isDirectory()) return null
  let names: string[]
  try {
    names = readdirSync(path)
  } catch (err) {
    return { reason: unreadable(err) }
  }
  return names.length > MAX_AGENT_FILES ? { reason: `holds more than ${MAX_AGENT_FILES} files, too many to check` } : { names: names.sort() }
}

function agentFileText(path: string, large: AgentRead): AgentRead {
  let fd: number | undefined
  try {
    const st = lstatSync(path)
    if (!st.isFile()) return { state: 'skipped' }
    if (st.size > AGENT_FILE_MAX_BYTES) return large
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return { state: 'skipped' }
    const buffer = Buffer.alloc(AGENT_FILE_MAX_BYTES + 1)
    let length = 0
    for (let read; length < buffer.length && (read = readSync(fd, buffer, length, buffer.length - length, null)) > 0;) length += read
    return length > AGENT_FILE_MAX_BYTES ? large : { state: 'ok', text: buffer.toString('utf8', 0, length) }
  } catch (err) {
    const code = errorCode(err) ?? null
    return isAbsence(code) || code === 'ELOOP' ? { state: 'skipped' } : { state: 'unknown', reason: unreadable(err) }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function agentSources(meshDirs: string[]): AgentSource[] {
  const out: AgentSource[] = []
  for (const dir of [...new Set(meshDirs)]) {
    const wrappers = join(dir, 'mesh', 'wrappers')
    const profiles = agentFolder(wrappers)
    if (profiles && 'reason' in profiles) out.push({ file: wrappers, reason: profiles.reason })
    for (const name of profiles && 'names' in profiles ? profiles.names : []) {
      const id = PROFILE_NAME.exec(name)?.[1]
      if (id === undefined) continue
      const file = join(wrappers, name)
      const read = agentFileText(file, { state: 'unknown', reason: `is larger than ${AGENT_FILE_MAX_BYTES / 1024} KiB` })
      if (read.state === 'skipped') continue
      if (read.state === 'unknown') {
        out.push({ file, reason: read.reason })
        continue
      }
      let profile: unknown
      try {
        profile = JSON.parse(read.text)
      } catch {
        profile = undefined
      }
      const start = isPlainObject(profile) && Array.isArray(profile['start']) ? profile['start'].filter((s): s is string => typeof s === 'string') : []
      out.push({ file, label: `agent ${id}`, launcher: start, texts: isPlainObject(profile) ? stringValues(profile) : [read.text] })
    }
    const bin = join(dir, 'bin')
    const shims = agentFolder(bin)
    if (shims && 'reason' in shims) out.push({ file: bin, reason: shims.reason })
    for (const name of shims && 'names' in shims ? shims.names : []) {
      if (!SHIM_NAME.test(name)) continue
      const file = join(bin, name)
      // a file this large is no shim
      const read = agentFileText(file, { state: 'skipped' })
      if (read.state === 'skipped') continue
      if (read.state === 'unknown') {
        out.push({ file, reason: read.reason })
        continue
      }
      const agent = SHIM_HEAD.exec(read.text)?.[1]
      if (agent === undefined) continue
      const paths = [...read.text.matchAll(SHIM_PATH)].map((m) => m[1]!.replaceAll(`'\\''`, `'`))
      out.push({ file, label: agent === 'meshctl' ? 'the meshctl command' : `agent ${agent}`, launcher: paths, texts: [read.text] })
    }
  }
  return out
}

const PINS_DIR = '.pins'
const PIN_MAX_BYTES = 1024
const LAUNCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// scripts/runtime-pins.mjs pinLabel
const pinLabel = (pid: number): string => `a running agent-inbox-driver (pid ${pid})`

function ownedByMe(st: import('node:fs').Stats): boolean {
  return typeof process.getuid !== 'function' || st.uid === process.getuid()
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return errorCode(err) === 'EPERM'
  }
}

// The runtimes a running driver is pinned to, by label; or the pins folder or
// pin that is there but cannot be read, and why. scripts/runtime-pins.mjs runtimePins.
function scanPins(runtimeRoot: string): { live: Map<string, Set<string>> } | { unreadable: string; reason: string } {
  const live = new Map<string, Set<string>>()
  const pinsDir = join(runtimeRoot, PINS_DIR)
  let top: import('node:fs').Stats
  try {
    top = lstatSync(pinsDir)
  } catch (err) {
    const code = errorCode(err)
    return code === 'ENOENT' || code === 'ENOTDIR' ? { live } : { unreadable: pinsDir, reason: unreadable(err) }
  }
  if (!top.isDirectory() || !ownedByMe(top)) return { live }
  let ids: string[]
  try {
    ids = readdirSync(pinsDir).sort()
  } catch (err) {
    return { unreadable: pinsDir, reason: unreadable(err) }
  }
  for (const runtimeId of ids) {
    if (runtimeId.startsWith('.')) continue
    const dir = join(pinsDir, runtimeId)
    let st: import('node:fs').Stats
    try {
      st = lstatSync(dir)
    } catch (err) {
      if (errorCode(err) === 'ENOENT') continue
      return { unreadable: dir, reason: unreadable(err) }
    }
    if (!st.isDirectory() || !ownedByMe(st)) continue
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch (err) {
      return { unreadable: dir, reason: unreadable(err) }
    }
    for (const launchId of names) {
      if (!LAUNCH_ID.test(launchId)) continue
      const path = join(dir, launchId)
      let raw: string
      try {
        const file = lstatSync(path)
        if (!file.isFile() || !ownedByMe(file) || file.size > PIN_MAX_BYTES) continue
        raw = readFileSync(path, 'utf8')
      } catch (err) {
        if (errorCode(err) === 'ENOENT') continue
        return { unreadable: path, reason: unreadable(err) }
      }
      let pin: unknown
      try {
        pin = JSON.parse(raw)
      } catch {
        continue
      }
      if (!isPlainObject(pin)) continue
      const pid = pin['pid']
      const startedAt = pin['startedAt']
      if (pin['v'] !== 1 || pin['launchId'] !== launchId || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0
        || typeof startedAt !== 'string' || startedAt.length === 0 || startedAt.length > 128) continue
      if (running(pid)) live.set(runtimeId, (live.get(runtimeId) ?? new Set()).add(pinLabel(pid)))
    }
  }
  return { live }
}

// the error opening `dir`'s manifest for reading, or null when it opens or is simply not there
function manifestError(dir: string): unknown {
  try {
    accessSync(join(dir, MANIFEST_FILE), constants.R_OK)
    return null
  } catch (err) {
    return errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR' ? null : err
  }
}
const manifestReadable = (dir: string): boolean => manifestError(dir) === null

function shown(file: string, home: string): string {
  return isUnder(home, file) ? `~${file.slice(home.length)}` : file
}

/**
 * Every folder directly in `runtimeRoot` — never a symlink (never followed),
 * never a `.`-name such as the `.trash-*` an interrupted prune leaves — with
 * what uses it. `current` is this app's runtime id (null in a checkout), and
 * `measure` describes one folder (measureRuntime, cached by the caller).
 */
export function readRuntimes({ home, runtimeRoot, current, measure, meshDirs = [join(home, '.agent-inbox')], env = process.env }: {
  home: string
  runtimeRoot: string
  current: string | null
  measure: RuntimeMeasurer
  /** the mesh dirs whose agents' start profiles and shims can use a runtime (#695): runtime-config.mjs meshDirsOf */
  meshDirs?: string[]
  /** where opencode's XDG_CONFIG_HOME is read from (#706) */
  env?: NodeJS.ProcessEnv
}): RuntimeInventory {
  let names: string[]
  try {
    names = readdirSync(runtimeRoot).sort()
  } catch (err) {
    // a root that is not there holds no runtimes; one that cannot be read is not an empty one
    const link = errorCode(err) === 'ENOENT' ? danglingLink(runtimeRoot) : null
    if (errorCode(err) === 'ENOENT' && link === null) return { state: 'ok', entries: [] }
    const reason = link === null ? unreadable(err) : `cannot be read: ${shown(link, home)} is a symlink to something that is not there`
    return { state: 'ok', incomplete: { file: shown(runtimeRoot, home), reason, count: 1 }, entries: [] }
  }
  const entries: RuntimeEntry[] = []
  const unread: Array<{ file: string; reason: string }> = []
  const candidates: Array<{ runtimeId: string; dir: string; measured: RuntimeMeasure }> = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const dir = join(runtimeRoot, name)
    try {
      if (!lstatSync(dir).isDirectory()) continue
    } catch (err) {
      // gone since the listing is nothing to list; any other failure is a folder this cannot tell about
      if (errorCode(err) !== 'ENOENT') unread.push({ file: shown(dir, home), reason: unreadable(err) })
      continue
    }
    const measured = measure(dir, name, false)
    // a folder or manifest it cannot open is not "no runtime": the list is incomplete
    if (measured === null && !manifestReadable(dir)) unread.push({ file: shown(dir, home), reason: unreadable(manifestError(dir)) })
    if (measured === null) entries.push({ runtimeId: name, version: null, bytes: null, status: 'not-a-runtime', usedBy: [] })
    else if (name === current) entries.push({ runtimeId: name, version: measured.version, bytes: measured.bytes, status: 'current', usedBy: [] })
    else candidates.push({ runtimeId: name, dir, measured })
  }
  const configs = candidates.length > 0 ? scanUses(home, runtimeRoot, candidates.map((c) => c.runtimeId), meshDirs, env) : { uses: new Map<string, Set<string>>() }
  // the script reads the pins only once the configs proved something, as here
  const pins = candidates.length > 0 && !('unreadable' in configs) ? scanPins(runtimeRoot) : { live: new Map<string, Set<string>>() }
  const scan = 'unreadable' in configs ? configs : 'unreadable' in pins ? pins : configs
  for (const { runtimeId, dir, measured } of candidates) {
    const base = { runtimeId, version: measured.version, bytes: measured.bytes }
    if ('unreadable' in scan) {
      entries.push({ ...base, status: 'unchecked', usedBy: [] })
      continue
    }
    const pinned = 'live' in pins ? pins.live.get(runtimeId) ?? [] : []
    const usedBy = [...new Set([...(scan.uses.get(runtimeId) ?? []), ...pinned])]
    if (usedBy.length > 0) {
      entries.push({ ...base, status: 'used', usedBy })
      continue
    }
    // removable only while the folder still matches its manifest
    const intact = measured.intact ?? measure(dir, runtimeId, true)?.intact === true
    entries.push({ ...base, status: intact ? 'unused' : 'changed', usedBy })
    // a folder it cannot list is not one that changed
    if (!intact) {
      try {
        readdirSync(dir)
      } catch (err) {
        unread.push({ file: shown(dir, home), reason: unreadable(err) })
      }
    }
  }
  entries.sort((a, b) => (a.runtimeId < b.runtimeId ? -1 : a.runtimeId > b.runtimeId ? 1 : 0))
  const incomplete = unread.length > 0 ? { incomplete: { ...unread[0]!, count: unread.length } } : {}
  return 'unreadable' in scan
    ? { state: 'unknown', unreadable: shown(scan.unreadable, home), reason: scan.reason, ...incomplete, entries }
    : { state: 'ok', ...incomplete, entries }
}
