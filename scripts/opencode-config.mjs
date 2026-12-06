// How opencode's config files are read: the one place scripts/ depends on a
// package (jsonc-parser), so runtime-config.mjs stays Node core only.
//
// opencode keeps its global config in opencode.json or opencode.jsonc under
// $XDG_CONFIG_HOME/opencode, or ~/.config/opencode, and either may carry
// comments and trailing commas. Its MCP servers are
// `mcp.servers.<name> = {type: "local", command: [node, entry, ...]}`. This is
// the read side (#706): which files to read, and how. The prune gate
// (runtime-config.mjs scanRuntimeReferences) must read a commented file
// instead of calling it unknown, which would block every prune for good.
//
// src/runtime-inventory.ts mirrors this rule for the viewer, which ships
// without scripts/; test/runtime-inventory.test.ts holds the two to agreement.
//
// Which files opencode loads (v2.4.5, packages/util/src/global.ts and
// packages/core/src/config/discovery.ts): a global directory that is
// $OPENCODE_CONFIG_DIR if set, else $XDG_CONFIG_HOME/opencode, else
// ~/.config/opencode (an empty variable is unset); in it opencode.json and
// opencode.jsonc, the same two in its .opencode folder, and, behind an
// experimental flag, <dir>/project/<id>/ for each project. A system directory
// (/Library/Application Support/opencode, /etc/opencode, %ProgramData%\opencode)
// holds managed copies of the two. All of them are read here. opencode does
// not need an absolute XDG_CONFIG_HOME or OPENCODE_CONFIG_DIR, and resolves a
// relative one from its own working directory, so a relative one is a place
// this cannot look: opencodeEnvProblems names it, and the prune keeps everything.
//
// opencode also replaces {env:NAME} and {file:path} in a config's text before
// it parses it. A launcher whose command or cwd uses either cannot be placed
// here, and neither value is ever looked at (opencodeLauncherPaths).
//
// A file that cannot be read is named by its path and a fixed kind, never by
// the parser's or the file system's own text (#337): the file can hold other
// MCP servers' API tokens. Only the count of parse errors is looked at.
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const OPENCODE_CONFIG_NAMES = ['opencode.json', 'opencode.jsonc']
const NESTED_DIRECTORY = '.opencode'

export const NOT_VALID_JSON = 'is not valid JSON'
const PARSER_MISSING = 'cannot be read: jsonc-parser is not installed'

const isSet = (value) => typeof value === 'string' && value !== ''

/** opencode's system (managed) configuration directory on `platform`. */
export function opencodeSystemDirectory(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return '/Library/Application Support/opencode'
  if (platform === 'win32') return join(env.ProgramData || 'C:\\ProgramData', 'opencode')
  return '/etc/opencode'
}

/**
 * The environment variables that move opencode's global directory, as
 * `{file, reason}` for each one set to a path that is not absolute. Only the
 * name is given, never the value.
 */
export function opencodeEnvProblems(env = process.env) {
  return ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR']
    .filter((name) => isSet(env[name]) && !isAbsolute(env[name]))
    .map((name) => ({ file: name, reason: 'is not an absolute path, which opencode resolves from its own working directory' }))
}

/** The global directories opencode may use: ~/.config/opencode, and the absolute ones the environment names. */
export function opencodeGlobalDirectories(home, env = process.env) {
  const roots = [join(home, '.config', 'opencode')]
  if (isSet(env.XDG_CONFIG_HOME) && isAbsolute(env.XDG_CONFIG_HOME)) roots.push(join(env.XDG_CONFIG_HOME, 'opencode'))
  if (isSet(env.OPENCODE_CONFIG_DIR) && isAbsolute(env.OPENCODE_CONFIG_DIR)) roots.push(env.OPENCODE_CONFIG_DIR)
  return [...new Set(roots)]
}

const namesIn = (directory) => OPENCODE_CONFIG_NAMES.map((name) => join(directory, name))

// A failed read in fixed words: its error code and nothing else (#337).
function unreadable(err) {
  const code = err?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? `is unreadable (${code})` : 'is unreadable'
}

// The deepest entry on `path`'s way down that is a symlink whose target is gone, or null.
function danglingLink(path) {
  let current = path
  for (;;) {
    let entry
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

// Why `directory` cannot be told about, in fixed words; null for a folder, or for one that is simply not there.
function directoryProblem(directory) {
  try {
    return statSync(directory).isDirectory() ? null : 'is not a folder'
  } catch (err) {
    if (err?.code !== 'ENOENT') return unreadable(err)
    const link = danglingLink(directory)
    return link === null ? null : `cannot be read: ${link} is a symlink to something that is not there`
  }
}

// The folder names in `directory`, or why that cannot be told; a folder that is not there has none.
function listProblem(directory) {
  try {
    return { names: readdirSync(directory).sort() }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { problem: unreadable(err) }
    const link = danglingLink(directory)
    return link === null ? { names: [] } : { problem: `cannot be read: ${link} is a symlink to something that is not there` }
  }
}

/**
 * Every file opencode's global and system config can load, under `home` and in
 * `env`, and `problems`: each {file, reason} for a global folder opencode could
 * load config from that cannot be told about. Only a folder that is not there
 * is nothing; any other failure to stat or list one (EACCES, ENOTDIR, ELOOP, a
 * link to nothing) is a problem, because the config opencode finds there could
 * be the one that uses a runtime. A project folder that cannot be listed is
 * one such: opencode opens a project's folder by its id, which this cannot know.
 *
 * Each global directory is read, though opencode uses one: the process that
 * asks and opencode can see different environments, and reading more only
 * keeps more. Project folders under a global directory (an experimental
 * overlay) are listed as they are on disk.
 */
export function opencodeConfigSources(home, env = process.env, platform = process.platform) {
  const files = []
  const problems = []
  for (const root of opencodeGlobalDirectories(home, env)) {
    files.push(...namesIn(root), ...namesIn(join(root, NESTED_DIRECTORY)))
    const folders = [root, join(root, NESTED_DIRECTORY)]
    const broken = folders.map((folder) => ({ file: folder, reason: directoryProblem(folder) })).filter((one) => one.reason !== null)
    problems.push(...broken)
    if (broken.some((one) => one.file === root)) continue
    const projects = listProblem(join(root, 'project'))
    if ('problem' in projects) {
      problems.push({ file: join(root, 'project'), reason: projects.problem })
      continue
    }
    for (const project of projects.names) files.push(...namesIn(join(root, 'project', project)))
  }
  files.push(...namesIn(opencodeSystemDirectory(platform, env)))
  return { files: [...new Set(files)], problems }
}

/** Every file opencode's global and system config can load (opencodeConfigSources). */
export function opencodeConfigFiles(home, env = process.env, platform = process.platform) {
  return opencodeConfigSources(home, env, platform).files
}

/** Is `path` named like one of opencode's config files? */
export function isOpencodeConfigFile(path) {
  return OPENCODE_CONFIG_NAMES.includes(basename(path))
}

// Loaded on the first parse, not at import, so nothing that never reads an
// opencode config needs the package.
const require = createRequire(import.meta.url)
let parser

function loadParser() {
  if (parser === undefined) {
    try {
      parser = require('jsonc-parser')
    } catch {
      parser = null
    }
  }
  return parser
}

/**
 * The value of JSONC `raw`, as opencode's own reader takes it: comments and
 * trailing commas allowed, a file with nothing in it (blank, or comments
 * alone) holding `{}`. `{ok: true, value}`, or `{ok: false, reason}` in fixed
 * words.
 */
export function parseJsonc(raw) {
  const jsonc = loadParser()
  if (jsonc === null) return { ok: false, reason: PARSER_MISSING }
  const errors = []
  const value = jsonc.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw, errors, {
    allowTrailingComma: true,
    disallowComments: false,
    allowEmptyContent: true,
  })
  if (errors.length > 0) return { ok: false, reason: NOT_VALID_JSON }
  return { ok: true, value: value === undefined ? {} : value }
}

// ── launchers ───────────────────────────────────────────────────────────
// What a launcher names beyond its strings. opencode's `command` is the
// executable and its arguments in one array, and its `cwd` is where it runs
// (relative to the workspace, which this cannot know).

const VARIABLE = /\{(?:env|file):/

/** Is `item` written as a relative path: `./x`, `../x`, `.`, `..`, or (an executable) any name with a slash? */
function relativePath(item, executable) {
  if (isAbsolute(item) || item.startsWith('~/')) return false
  return /^\.\.?(?:\/|$)/.test(item) || (executable && item.includes('/'))
}

/**
 * Beyond its own strings, the absolute paths a launcher's `command` and `cwd`
 * lead to: `{paths}`, each argument not absolute resolved against an absolute
 * `cwd`. Or `{problem}` in fixed words, when that cannot be done: a string
 * with an {env:} or {file:} variable, or a relative path with no absolute cwd
 * to resolve it against. Neither a variable's value nor the file it names is
 * ever read.
 */
export function opencodeLauncherPaths(launcher) {
  const command = Array.isArray(launcher.command) ? launcher.command : [launcher.command]
  const items = command.filter((item) => typeof item === 'string')
  const cwd = typeof launcher.cwd === 'string' ? launcher.cwd : null
  if ([...items, ...(cwd === null ? [] : [cwd])].some((text) => VARIABLE.test(text))) {
    return { problem: 'starts its command through an {env:} or {file:} variable, which cannot be resolved' }
  }
  if (cwd !== null && isAbsolute(cwd)) return { paths: items.filter((item) => !isAbsolute(item)).map((item) => resolve(cwd, item)) }
  if (items.some((item, at) => relativePath(item, at === 0))) {
    return { problem: 'starts its command by a relative path and has no absolute cwd to place it' }
  }
  return { paths: [] }
}
