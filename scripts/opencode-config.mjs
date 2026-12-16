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
// The write side (#707): `locate` says which global file to edit (opencode.json
// or opencode.jsonc, never .opencode/, which opencode loads only when started
// there), `state` whether it holds an agent-inbox entry,
// `set` and `remove` edit `mcp.servers.agent-inbox` from jsonc-parser's syntax
// tree, so comments and every other key stay as they were (#718: `instructions`
// lists the file of Agent Inbox's rules, and only that one entry is added or
// dropped), and publish the file
// whole through a temporary file beside it only if it is unchanged since it was
// read (one rename, owner, group and mode kept, a new file 0600). install-agents.sh
// runs them as the last step of its transaction, whose commit they are; it never undoes them.
//
// A file that cannot be read is named by its path and a fixed kind, never by
// the parser's or the file system's own text (#337): the file can hold other
// MCP servers' API tokens. Only the count of parse errors is looked at.
import { closeSync, fchmodSync, fchownSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'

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

/** Does a launcher's `command` or `cwd` hold an {env:} or {file:} variable, which opencode substitutes before it reads it? */
export function opencodeLauncherVariable(launcher) {
  const command = Array.isArray(launcher.command) ? launcher.command : [launcher.command]
  return [...command, launcher.cwd].some((text) => typeof text === 'string' && VARIABLE.test(text))
}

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
  if (opencodeLauncherVariable(launcher)) {
    return { problem: 'starts its command through an {env:} or {file:} variable, which cannot be resolved' }
  }
  if (cwd !== null && isAbsolute(cwd)) return { paths: items.filter((item) => !isAbsolute(item)).map((item) => resolve(cwd, item)) }
  if (items.some((item, at) => relativePath(item, at === 0))) {
    return { problem: 'starts its command by a relative path and has no absolute cwd to place it' }
  }
  return { paths: [] }
}

// ── the write side (#707) ───────────────────────────────────────────────

export const OPENCODE_SERVER = 'agent-inbox'
const INSTRUCTIONS = 'instructions'
const SCHEMA_URL = 'https://opencode.ai/config.json'
const MAX_BYTES = 64 * 1024 * 1024

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

// A refusal: its message is fixed words and paths, never a byte of a file.
class Refusal extends Error {}

/**
 * The entry written for Agent Inbox. v2.4.5 (packages/schema/src/mcp.ts,
 * LocalConfig): `codemode: false` keeps the tools in the model's own list,
 * `protocol: "legacy"` skips the 2026-07-28 probe, which would start a second
 * copy of this server for every folder. No `cwd` (the workspace is what the
 * server's project comes from) and no `pool`.
 */
export function opencodeEntry(node, entry) {
  if (opencodeLauncherVariable({ command: [node, entry] })) {
    throw new Refusal('the Node or MCP server path contains an {env:} or {file:} variable, which opencode would substitute; use a path without one')
  }
  return { type: 'local', command: [node, entry], codemode: false, protocol: 'legacy' }
}

/** The directory `opencode mcp add --global` writes in. */
function writeDirectory(home, env) {
  if (isSet(env.OPENCODE_CONFIG_DIR)) return env.OPENCODE_CONFIG_DIR
  if (isSet(env.XDG_CONFIG_HOME)) return join(env.XDG_CONFIG_HOME, 'opencode')
  return join(home, '.config', 'opencode')
}

// {missing: true}, {problem}, or {text, stat}, for the config file at `file`. Only a
// regular file of one link is edited: a symlink or a second hard link is refused.
function inspect(file) {
  let stat
  try {
    stat = lstatSync(file)
  } catch (err) {
    return err?.code === 'ENOENT' ? { missing: true } : { problem: unreadable(err) }
  }
  if (stat.isSymbolicLink()) return { problem: 'is a symlink; replace it with the file it points to, then run again' }
  if (!stat.isFile()) return { problem: 'is not a file' }
  if (stat.nlink > 1) return { problem: 'has more than one hard link; make it a file of its own, then run again' }
  if (stat.size > MAX_BYTES) return { problem: 'is too large' }
  try {
    return { text: readFileSync(file, 'utf8'), stat }
  } catch (err) {
    return { problem: unreadable(err) }
  }
}

// The first key along the managed path (mcp, servers, agent-inbox) that appears twice in its object, or null.
function duplicateOnPath(text) {
  const root = loadParser()?.parseTree(text.replace(/^\ufeff/, ''), [], { allowTrailingComma: true, allowEmptyContent: true })
  const twice = (node, key) => node?.type === 'object' && node.children.filter((property) => property.children[0].value === key).length > 1
  const mcp = root?.type === 'object' ? propertyOf(root, 'mcp')?.children[1] : undefined
  const servers = mcp?.type === 'object' ? propertyOf(mcp, 'servers')?.children[1] : undefined
  return [[root, 'mcp'], [root, INSTRUCTIONS], [mcp, 'servers'], [mcp, OPENCODE_SERVER], [servers, OPENCODE_SERVER]].find(([node, key]) => twice(node, key))?.[1] ?? null
}

// The JSONC value of `text`, which must be an object, or a Refusal about `file`.
function parseObject(file, text) {
  const parsed = parseJsonc(text)
  if (!parsed.ok) throw new Refusal(`${file} ${parsed.reason}`)
  if (!isPlainObject(parsed.value)) throw new Refusal(`${file} is not a JSON object`)
  const twice = duplicateOnPath(text)
  if (twice !== null) throw new Refusal(`${file} has "${twice}" more than once; remove the extra one, then run again`)
  return parsed.value
}

// How `config` defines the server: `current` under mcp.servers, `legacy` as mcp.<name> (the older layout, read as the same server).
function definition(config) {
  const mcp = config.mcp
  if (!isPlainObject(mcp)) return { current: false, legacy: false }
  return {
    legacy: Object.hasOwn(mcp, OPENCODE_SERVER),
    current: isPlainObject(mcp.servers) && Object.hasOwn(mcp.servers, OPENCODE_SERVER),
  }
}

function refuseLegacy(file) {
  throw new Refusal(`${file} has ${OPENCODE_SERVER} in the older mcp.<name> layout, which opencode reads as the same server; move it to mcp.servers by hand, or remove it, then run again`)
}

/**
 * The file install-agents.sh edits: in opencode's global directory, the one of
 * opencode.json and opencode.jsonc that defines the server, else the first that
 * exists, else opencode.json there. opencode loads .opencode/ there only when it
 * is started in that folder, so that is never written, and an entry in it is
 * refused. Refuses, in fixed words, when a relative XDG_CONFIG_HOME or
 * OPENCODE_CONFIG_DIR moves that directory somewhere this cannot look, when a
 * candidate cannot be read, when the server is defined in both, and for the
 * older mcp.<name> layout.
 */
export function opencodeWriteTarget(home, env = process.env) {
  const [problem] = opencodeEnvProblems(env)
  if (problem !== undefined) throw new Refusal(`${problem.file} ${problem.reason}`)
  const directory = writeDirectory(home, env)
  const nested = namesIn(join(directory, NESTED_DIRECTORY))
  const holders = []
  let first = null
  for (const file of [...namesIn(directory), ...nested]) {
    const seen = inspect(file)
    if (seen.missing) continue
    if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
    const defined = definition(parseObject(file, seen.text))
    if (defined.legacy) refuseLegacy(file)
    if (nested.includes(file)) {
      if (defined.current) throw new Refusal(`${file} defines ${OPENCODE_SERVER}, which opencode loads only when started in that folder; remove it there, then run again`)
      continue
    }
    first ??= file
    if (defined.current) holders.push(file)
  }
  if (holders.length > 1) {
    throw new Refusal(`${OPENCODE_SERVER} is defined in more than one opencode config file (${holders.join(', ')}); remove it from all but one, then run again`)
  }
  return { file: holders[0] ?? first ?? join(directory, OPENCODE_CONFIG_NAMES[0]), directory }
}

/**
 * `absent` or `present`: does the config file at `file` define the server? A missing file defines none.
 * With `forRemoval`, an entry whose launcher holds an {env:} or {file:} variable is refused: it cannot be told from another server's.
 */
export function opencodeServerState(file, forRemoval = false) {
  const seen = inspect(file)
  if (seen.missing) return 'absent'
  if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
  const config = parseObject(file, seen.text)
  const defined = definition(config)
  if (defined.legacy) refuseLegacy(file)
  const launcher = defined.current ? config.mcp.servers[OPENCODE_SERVER] : undefined
  if (forRemoval && isPlainObject(launcher) && opencodeLauncherVariable(launcher)) {
    throw new Refusal(`${file} has an agent-inbox entry that starts its command through an {env:} or {file:} variable, which cannot be resolved, so it cannot be told from another server's; remove it by hand, then run again`)
  }
  return defined.current ? 'present' : 'absent'
}

// A copy of `config` with mcp.servers[server] set to `value`, or removed (and servers, then mcp, dropped when that empties them).
function expectedConfig(config, value) {
  const copy = structuredClone(config)
  if (value !== undefined) {
    copy.mcp ??= {}
    copy.mcp.servers ??= {}
    copy.mcp.servers[OPENCODE_SERVER] = value
    return copy
  }
  delete copy.mcp.servers[OPENCODE_SERVER]
  return pruned(copy)
}

// `config` without an empty mcp.servers, then an empty mcp: a removal keeps one that still holds a comment.
function pruned(config) {
  const copy = structuredClone(config)
  if (isPlainObject(copy.mcp?.servers) && Object.keys(copy.mcp.servers).length === 0) delete copy.mcp.servers
  if (isPlainObject(copy.mcp) && Object.keys(copy.mcp).length === 0) delete copy.mcp
  return copy
}

// ── editing the text ────────────────────────────────────────────────────
// jsonc-parser's modify() formats the lines it touches, which would reflow a
// neighbouring entry that shares one, so the edits are built here from its
// syntax tree: an insertion, a replacement or a removal that touches the
// entry (and the comma beside it) and no other byte. Comments stay where they
// are; the result is checked against the parsed value before anything is written.

const lineStart = (body, at) => body.lastIndexOf('\n', at - 1) + 1
const lineIndent = (body, at) => /^[ \t]*/.exec(body.slice(lineStart(body, at)))[0]
const firstOnLine = (body, at) => body.slice(lineStart(body, at), at).trim() === ''
// A property node runs on to the comma or brace after it; its value ends where the property does. An array item is its own value.
const valueEnd = (node) => (node.type === 'property' ? node.children[1].offset + node.children[1].length : node.offset + node.length)
const propertyOf = (object, key) => object.children.find((property) => property.children[0].value === key)

// The end of a comment that starts after `from` (blanks only between) and ends on the same line, else `from`.
function afterLineComment(body, from) {
  let at = from
  while (body[at] === ' ' || body[at] === '\t') at++
  if (body.startsWith('//', at)) {
    const end = body.indexOf('\n', at)
    if (end < 0) return body.length
    return body[end - 1] === '\r' ? end - 1 : end
  }
  if (body.startsWith('/*', at)) {
    const close = body.indexOf('*/', at + 2)
    if (close >= 0 && !body.slice(at, close).includes('\n')) return close + 2
  }
  return from
}

// The comma that follows the value ending at `from` (blanks and comments between), or -1.
function commaAfter(body, from) {
  let at = from
  for (;;) {
    while (/\s/.test(body[at] ?? '')) at++
    if (body.startsWith('//', at)) {
      at = body.indexOf('\n', at)
      if (at < 0) return -1
    } else if (body.startsWith('/*', at)) {
      const close = body.indexOf('*/', at + 2)
      if (close < 0) return -1
      at = close + 2
    } else {
      return body[at] === ',' ? at : -1
    }
  }
}

function render(value, base, style) {
  return JSON.stringify(value, null, style.unit).split('\n').join(`${style.eol}${base}`)
}

// The edits that add `"key": value` as the last property of `object`.
function insertEdits(body, object, key, value, style) {
  const base = lineIndent(body, object.offset)
  const last = object.children.at(-1)
  const child = last !== undefined && firstOnLine(body, last.offset) ? lineIndent(body, last.offset) : `${base}${style.unit}`
  const property = `"${key}": ${render(value, child, style)}`
  const close = object.offset + object.length - 1
  if (last === undefined) {
    const inner = body.slice(object.offset + 1, close)
    // an object that holds only a comment keeps it where it is, the entry after it
    if (inner.trim() !== '') return [{ offset: close, length: 0, content: `${style.eol}${child}${property}` }]
    return [{ offset: object.offset + 1, length: inner.length, content: `${style.eol}${child}${property}${style.eol}${base}` }]
  }
  const end = valueEnd(last)
  const comma = commaAfter(body, end)
  if (comma < 0) {
    return [
      { offset: end, length: 0, content: ',' },
      { offset: afterLineComment(body, end), length: 0, content: `${style.eol}${child}${property}` },
    ]
  }
  return [{ offset: afterLineComment(body, comma + 1), length: 0, content: `${style.eol}${child}${property},` }]
}

// The edits that remove `property` from `object` (or an item from an array): the property itself, from the line break before
// it when it starts its line, and one comma on its own (its own after it, else the one before it).
// Comments around it stay where they are.
function removeEdits(body, object, property) {
  const at = object.children.indexOf(property)
  const begin = lineStart(body, property.offset)
  const from = begin > 0 && firstOnLine(body, property.offset) ? begin - (body[begin - 2] === '\r' ? 2 : 1) : property.offset
  const own = commaAfter(body, valueEnd(property))
  const comma = own >= 0 ? own : at > 0 ? commaAfter(body, valueEnd(object.children[at - 1])) : -1
  const edits = [{ offset: from, length: valueEnd(property) - from, content: '' }]
  if (comma >= 0) edits.push({ offset: comma, length: 1, content: '' })
  return edits
}

function applyEdits(body, edits) {
  // from the end, so no offset moves; of two at one offset the later one goes in first, which leaves it after the earlier
  return edits.map((edit, at) => ({ ...edit, at })).sort((a, b) => b.offset - a.offset || b.at - a.at).reduce((text, edit) => text.slice(0, edit.offset) + edit.content + text.slice(edit.offset + edit.length), body)
}

// `text` edited so mcp.servers[server] is `value` (removed when undefined, with the servers and mcp it empties).
function editText(file, text, value, config) {
  const jsonc = loadParser()
  if (jsonc === null) throw new Refusal(`${file} ${PARSER_MISSING}`)
  const stuck = () => new Refusal(`${file} could not be edited without changing something else; edit it by hand`)
  const bom = text.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
  let body = bom === '' ? text : text.slice(1)
  const tree = () => {
    const errors = []
    const root = jsonc.parseTree(body, errors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true })
    if (errors.length > 0 || root?.type !== 'object') throw stuck()
    return root
  }
  const objectIn = (root, path) => {
    const node = path.length === 0 ? root : jsonc.findNodeAtLocation(root, path)
    return node?.type === 'object' ? node : undefined
  }
  const first = tree().children[0]
  const indent = first !== undefined && firstOnLine(body, first.offset) ? lineIndent(body, first.offset) : ''
  const style = { unit: indent === '' ? '  ' : indent, eol: body.includes('\r\n') ? '\r\n' : '\n' }

  if (value !== undefined) {
    const root = tree()
    const mcp = objectIn(root, ['mcp'])
    const servers = mcp && objectIn(root, ['mcp', 'servers'])
    const entry = servers && propertyOf(servers, OPENCODE_SERVER)
    if (mcp === undefined) body = applyEdits(body, insertEdits(body, root, 'mcp', { servers: { [OPENCODE_SERVER]: value } }, style))
    else if (servers === undefined) body = applyEdits(body, insertEdits(body, mcp, 'servers', { [OPENCODE_SERVER]: value }, style))
    else if (entry === undefined) body = applyEdits(body, insertEdits(body, servers, OPENCODE_SERVER, value, style))
    else {
      const node = entry.children[1]
      body = applyEdits(body, [{ offset: node.offset, length: node.length, content: render(value, lineIndent(body, entry.offset), style) }])
    }
  } else {
    const servers = objectIn(tree(), ['mcp', 'servers'])
    const entry = servers && propertyOf(servers, OPENCODE_SERVER)
    if (entry === undefined) throw stuck()
    body = applyEdits(body, removeEdits(body, servers, entry))
    for (const path of [['mcp', 'servers'], ['mcp']]) {
      const root = tree()
      const object = objectIn(root, path)
      const inner = object === undefined ? null : body.slice(object.offset + 1, object.offset + object.length - 1)
      if (object === undefined || object.children.length > 0 || inner.trim() !== '') break
      const parent = objectIn(root, path.slice(0, -1))
      body = applyEdits(body, removeEdits(body, parent, propertyOf(parent, path.at(-1))))
    }
  }
  const result = parseJsonc(body)
  if (!result.ok || !isDeepStrictEqual(value === undefined ? pruned(result.value) : result.value, expectedConfig(config, value))) throw stuck()
  return `${bom}${body}`
}

// mcp and mcp.servers must be objects, or there is nowhere to put the entry.
function checkShape(file, config) {
  if (config.mcp !== undefined && !isPlainObject(config.mcp)) throw new Refusal(`${file} has an mcp that is not an object`)
  if (isPlainObject(config.mcp) && config.mcp.servers !== undefined && !isPlainObject(config.mcp.servers)) {
    throw new Refusal(`${file} has an mcp.servers that is not an object`)
  }
}

// ── the instructions entry (#718) ───────────────────────────────────────
// opencode loads each file its `instructions` list names after AGENTS.md, and the
// lists of every config it reads add up. `instruction` is {path, add}: the one
// item this adds (once) or drops (every copy), leaving every other item, comment
// and key as it was; a list the drop leaves empty goes with it.

function instructionList(file, config) {
  const list = config[INSTRUCTIONS]
  if (list !== undefined && !Array.isArray(list)) throw new Refusal(`${file} has an instructions that is not a list`)
  return list ?? []
}

/** Does the config file at `file` list `path` under `instructions`? A missing file lists nothing. */
export function opencodeInstructionListed(file, path) {
  const seen = inspect(file)
  if (seen.missing) return false
  if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
  return instructionList(file, parseObject(file, seen.text)).includes(path)
}

// The edits that add `value` as the last item of `array`: on a line of its own when the last item has one.
function appendEdits(body, array, value, style) {
  const item = JSON.stringify(value)
  const last = array.children.at(-1)
  const close = array.offset + array.length - 1
  if (last === undefined) {
    const inner = body.slice(array.offset + 1, close)
    if (inner.trim() !== '') return [{ offset: close, length: 0, content: `${style.eol}${lineIndent(body, array.offset)}${style.unit}${item}${style.eol}${lineIndent(body, array.offset)}` }]
    return [{ offset: array.offset + 1, length: inner.length, content: item }]
  }
  const end = valueEnd(last)
  const gap = firstOnLine(body, last.offset) ? `${style.eol}${lineIndent(body, last.offset)}` : ' '
  const comma = commaAfter(body, end)
  if (comma < 0) {
    return [
      { offset: end, length: 0, content: ',' },
      { offset: afterLineComment(body, end), length: 0, content: `${gap}${item}` },
    ]
  }
  return [{ offset: afterLineComment(body, comma + 1), length: 0, content: `${gap}${item},` }]
}

// The edits that remove `item` from `array`. An item sharing its line with the one before or after it
// goes with the comma and blanks between them, so a list on one line reads as it did before the append.
function removeItemEdits(body, array, item) {
  if (firstOnLine(body, item.offset)) return removeEdits(body, array, item)
  const at = array.children.indexOf(item)
  const [previous, next] = [array.children[at - 1], array.children[at + 1]]
  const plain = (from, to) => !/\/[/*]|\n/.test(body.slice(from, to))
  if (next !== undefined && plain(valueEnd(item), next.offset)) return [{ offset: item.offset, length: next.offset - item.offset, content: '' }]
  if (next === undefined && previous !== undefined && plain(valueEnd(previous), item.offset)) {
    return [{ offset: valueEnd(previous), length: valueEnd(item) - valueEnd(previous), content: '' }]
  }
  return removeEdits(body, array, item)
}

// `text` with `instruction` applied, or `text` itself when the list already says so.
function editInstructions(file, text, instruction) {
  const jsonc = loadParser()
  if (jsonc === null) throw new Refusal(`${file} ${PARSER_MISSING}`)
  const config = parseObject(file, text)
  const list = instructionList(file, config)
  const { path, add } = instruction
  if (add === list.includes(path)) return text
  const stuck = () => new Refusal(`${file} could not be edited without changing something else; edit it by hand`)
  const bom = text.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
  let body = bom === '' ? text : text.slice(1)
  const tree = () => {
    const errors = []
    const root = jsonc.parseTree(body, errors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true })
    if (errors.length > 0 || root?.type !== 'object') throw stuck()
    return root
  }
  const first = tree().children[0]
  const indent = first !== undefined && firstOnLine(body, first.offset) ? lineIndent(body, first.offset) : ''
  const style = { unit: indent === '' ? '  ' : indent, eol: body.includes('\r\n') ? '\r\n' : '\n' }
  const expected = structuredClone(config)
  if (add) {
    expected[INSTRUCTIONS] = [...list, path]
    const array = propertyOf(tree(), INSTRUCTIONS)?.children[1]
    body = applyEdits(body, array === undefined ? insertEdits(body, tree(), INSTRUCTIONS, [path], style) : appendEdits(body, array, path, style))
  } else {
    expected[INSTRUCTIONS] = list.filter((item) => item !== path)
    for (;;) {
      const array = propertyOf(tree(), INSTRUCTIONS).children[1]
      const item = array.children.find((node) => node.type === 'string' && node.value === path)
      if (item === undefined) break
      body = applyEdits(body, removeItemEdits(body, array, item))
    }
    const root = tree()
    const property = propertyOf(root, INSTRUCTIONS)
    const array = property.children[1]
    if (array.children.length === 0 && body.slice(array.offset + 1, array.offset + array.length - 1).trim() === '') {
      body = applyEdits(body, removeEdits(body, root, property))
    }
  }
  const dropEmpty = (value) => {
    const copy = structuredClone(value)
    if (Array.isArray(copy[INSTRUCTIONS]) && copy[INSTRUCTIONS].length === 0) delete copy[INSTRUCTIONS]
    return copy
  }
  const result = parseJsonc(body)
  if (!result.ok || !isDeepStrictEqual(dropEmpty(result.value), dropEmpty(expected))) throw stuck()
  return `${bom}${body}`
}

// Publishes `text` at `file`, read as `seen`: a temporary file beside it, staged 0600 and given the
// original's owner, group and mode, renamed over it only if it is still exactly what was read, or
// linked in where there was none and still is none.
function writeAtomic(file, text, seen) {
  const fail = (why) => new Refusal(`${file} ${why}`)
  mkdirSync(dirname(file), { recursive: true })
  const temp = join(dirname(file), `.opencode-config.${process.pid}.${Math.random().toString(36).slice(2, 10)}`)
  let descriptor = null
  try {
    descriptor = openSync(temp, 'wx', 0o600)
    const bytes = Buffer.from(text)
    for (let done = 0; done < bytes.length;) done += writeSync(descriptor, bytes, done, bytes.length - done)
    if (seen.stat !== undefined) {
      try {
        fchownSync(descriptor, seen.stat.uid, seen.stat.gid)
      } catch {
        throw fail('could not be given its owner and group; nothing was changed')
      }
      fchmodSync(descriptor, seen.stat.mode & 0o7777)
    }
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = null
    if (seen.stat === undefined) {
      try {
        linkSync(temp, file)
      } catch (err) {
        throw err?.code === 'EEXIST' ? fail('changed while it was being edited; run again') : err
      }
      try {
        unlinkSync(temp)
      } catch {
        // published: the leftover is a warning, never a failed publish
        process.stderr.write(`warning: ${file} was written, but ${temp} could not be removed\n`)
      }
    } else {
      const now = inspect(file)
      if (now.text !== seen.text || ['ino', 'dev', 'mode', 'uid', 'gid'].some((key) => now.stat[key] !== seen.stat[key])) throw fail('changed while it was being edited; run again')
      renameSync(temp, file)
    }
  } catch (err) {
    if (descriptor !== null) closeSync(descriptor)
    try {
      unlinkSync(temp)
    } catch {
      // nothing was staged, or it was published
    }
    throw err instanceof Refusal ? err : fail('could not be written')
  }
}

// The caller's own record of the file, taken before this ran: {absent: true}, or {snapshot: <a copy>}. Anything else since is someone else's.
function checkExpected(file, seen, expected) {
  if (expected === undefined) return
  const same = expected.absent === true ? seen.missing === true : seen.text !== undefined && seen.text === readFileSync(expected.snapshot, 'utf8')
  if (!same) throw new Refusal(`${file} changed while it was being edited; run again`)
}

/**
 * Sets mcp.servers.agent-inbox in the config file at `file` to `value`,
 * creating a plain file with `$schema` (mode 0600) when there is none. Returns
 * whether the file changed.
 */
export function setOpencodeServer(file, value, expected, instruction) {
  const seen = inspect(file)
  if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
  checkExpected(file, seen, expected)
  const created = seen.missing === true
  const text = created ? `{\n  "$schema": "${SCHEMA_URL}"\n}\n` : seen.text
  const blank = !created && text.trim() === ''
  const config = blank ? {} : parseObject(file, text)
  if (definition(config).legacy) refuseLegacy(file)
  checkShape(file, config)
  if (instruction !== undefined) instructionList(file, config)
  let next = editText(file, blank ? '{}\n' : text, value, config)
  if (instruction !== undefined) next = editInstructions(file, next, instruction)
  if (!created && next === text) return false
  writeAtomic(file, next, seen)
  return true
}

/**
 * Removes mcp.servers.agent-inbox from the config file at `file`, and the `servers` and `mcp` that leaves empty, and
 * applies `instruction` when given; never deletes the file. Returns whether it changed.
 */
export function removeOpencodeServer(file, expected, instruction) {
  const seen = inspect(file)
  checkExpected(file, seen, expected)
  if (seen.missing) return false
  if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
  const config = parseObject(file, seen.text)
  const defined = definition(config)
  if (defined.legacy) refuseLegacy(file)
  if (instruction !== undefined) instructionList(file, config)
  let next = defined.current ? editText(file, seen.text, undefined, config) : seen.text
  if (instruction !== undefined) next = editInstructions(file, next, instruction)
  if (next === seen.text) return false
  writeAtomic(file, next, seen)
  return true
}

/** Applies `instruction` alone to the config file at `file`, creating a plain file with `$schema` for an add when there is none. Returns whether it changed. */
export function editOpencodeInstructions(file, instruction, expected) {
  const seen = inspect(file)
  if (seen.problem !== undefined) throw new Refusal(`${file} ${seen.problem}`)
  checkExpected(file, seen, expected)
  if (seen.missing && !instruction.add) return false
  const created = seen.missing === true
  const text = created ? `{\n  "$schema": "${SCHEMA_URL}"\n}\n` : seen.text
  const blank = !created && text.trim() === ''
  if (!blank) parseObject(file, text)
  const next = editInstructions(file, blank ? '{}\n' : text, instruction)
  if (!created && (next === text || (blank && next === '{}\n'))) return false
  writeAtomic(file, next, seen)
  return true
}

const STATE_PRESENT = 10
const USAGE = 'usage: opencode-config.mjs <locate --home|state --file [--removal]|listed --file --path|set --file --node --entry [--add-instruction <path>|--drop-instruction <path>] [--expect-absent|--expect <snapshot>]|remove --file [--drop-instruction <path>] [--expect <snapshot>]|instructions --file (--add-instruction <path>|--drop-instruction <path>) [--expect-absent|--expect <snapshot>]|show --node --entry>'

function runCommand(argv, env) {
  const [command, ...rest] = argv
  let values
  try {
    values = parseArgs({ args: rest, options: { file: { type: 'string' }, home: { type: 'string' }, node: { type: 'string' }, entry: { type: 'string' }, expect: { type: 'string' }, 'expect-absent': { type: 'boolean' }, removal: { type: 'boolean' }, path: { type: 'string' }, 'add-instruction': { type: 'string' }, 'drop-instruction': { type: 'string' } } }).values
  } catch {
    throw new TypeError(USAGE)
  }
  const need = (name) => {
    if (typeof values[name] !== 'string' || values[name] === '') throw new TypeError(USAGE)
    return values[name]
  }
  const expected = values['expect-absent'] ? { absent: true } : values.expect === undefined ? undefined : { snapshot: values.expect }
  const [add, drop] = [values['add-instruction'], values['drop-instruction']]
  if ([add, drop].some((path) => path !== undefined && path === '') || (add !== undefined && drop !== undefined)) throw new TypeError(USAGE)
  const instruction = add !== undefined ? { path: add, add: true } : drop !== undefined ? { path: drop, add: false } : undefined
  switch (command) {
    case 'locate':
      process.stdout.write(`${opencodeWriteTarget(need('home'), env).file}\n`)
      return 0
    case 'state':
      return opencodeServerState(need('file'), values.removal === true) === 'present' ? STATE_PRESENT : 0
    case 'listed':
      return opencodeInstructionListed(need('file'), need('path')) ? STATE_PRESENT : 0
    case 'set':
      setOpencodeServer(need('file'), opencodeEntry(need('node'), need('entry')), expected, instruction)
      return 0
    case 'remove':
      if (instruction?.add) throw new TypeError(USAGE)
      removeOpencodeServer(need('file'), expected, instruction)
      return 0
    case 'instructions':
      if (instruction === undefined) throw new TypeError(USAGE)
      editOpencodeInstructions(need('file'), instruction, expected)
      return 0
    case 'show':
      process.stdout.write(`${JSON.stringify({ mcp: { servers: { [OPENCODE_SERVER]: opencodeEntry(need('node'), need('entry')) } } }, null, 2)}\n`)
      return 0
    default:
      throw new TypeError(USAGE)
  }
}

function isMain() {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

// Exit 0 done (state, listed: absent), 10 present (state, listed only), 1 refused (one fixed-word line on stderr), 2 usage.
if (isMain()) {
  try {
    process.exitCode = runCommand(process.argv.slice(2), process.env)
  } catch (err) {
    process.stderr.write(`${err instanceof Refusal || err instanceof TypeError ? err.message : 'opencode-config failed'}\n`)
    process.exitCode = err instanceof TypeError ? 2 : 1
  }
}
