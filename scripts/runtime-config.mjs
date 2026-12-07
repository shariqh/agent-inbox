#!/usr/bin/env node
// Structural ownership/reference checks + atomic JSON mutation for host
// config files (issue #74, Layer 1).
//
// Once a runtime payload is installed (see runtime-payload.mjs), some host
// config file — a Claude Code/Copilot MCP registration, a hooks settings.json
// — ends up pointing at TWO paths inside it: the node binary to run, and the
// entry script to run with it. Before an installer (install-agents.sh,
// install-hooks.sh) safely overwrites that pointer pair, it has to know
// whether the CURRENT config already points at one of OUR managed runtime
// directories, or at something the user set up themselves. Getting this
// wrong in either direction is bad: overwriting a user's own Node setup loses
// their intent; refusing to overwrite our own stale runtime blocks upgrades.
//
// classifyRuntimeConfig() answers exactly that, structurally — by resolving
// real filesystem identity (following symlinks and `..`), never by string
// comparison of the paths as configured:
//   owned  — both paths canonicalize into the SAME runtime directory under
//            runtimeRoot, and that directory carries a valid, matching
//            ownership manifest. Safe to manage/replace.
//   custom — neither path resolves under runtimeRoot at all. Not ours; leave
//            it alone.
//   split  — the two paths disagree (one managed + one not, or two DIFFERENT
//            runtime directories). However this happened, it is not a clean
//            "we own this" state — retain, don't guess.
//   unknown — a path does not exist, is unreadable, or the runtime directory
//            it resolves to has no valid manifest (its `path`, and the
//            verifier's `problem`, are returned). Retain rather than assume.
//
// mergeJsonAtomic() is the paired write primitive: read-modify-write a JSON
// config file through a same-directory temp file + rename, so a reader never
// observes a half-written settings.json, and a destination that is itself a
// symlink keeps pointing at its real target rather than being replaced by a
// plain file. No jq, no dependency — this has to run from the bundled Node
// runtime itself and be trivially callable from Bash.
//
// The prune gate (issue #294) lives here too, read-only: which runtimes any
// host config or running process still uses (`references` for the
// installer's own prune and rollback, `unused` for prune-runtimes.sh).
// Deleting stays in runtime-payload.mjs (`prune`).
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { DEFAULT_MANIFEST_FILE, isMainModule, readManifestFile, verifyPayload } from './runtime-payload.mjs'
import { NOT_VALID_JSON, isOpencodeConfigFile, opencodeConfigFiles, opencodeConfigSources, opencodeEnvProblems, opencodeLauncherPaths, parseJsonc } from './opencode-config.mjs'
import { PINS_DIR, pinLabel, processIdentities, runtimePins, sweepStalePins } from './runtime-pins.mjs'

/** Resolve a path to its real, canonical filesystem identity, or null if it cannot be resolved (missing, unreadable, a loop). */
function tryCanonicalize(path) {
  try {
    // native: the OS follows a symlink's target physically, where JS realpath normalizes its `..` lexically
    return realpathSync.native(path)
  } catch {
    return null
  }
}

/** Does `path` have a `.` or `..` segment? */
function hasDotSegment(path) {
  return path.split(/[\\/]/).some((segment) => segment === '.' || segment === '..')
}

/** Is `child` the same directory as, or nested under, `root` (both already canonical)? */
function isUnder(root, child) {
  if (child === root) return true
  return child.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** First path segment of `child` directly under canonical `root`, i.e. the runtime-id directory name. */
function firstSegmentUnder(root, child) {
  const rest = child.slice(root.length).replace(/^[/\\]/, '')
  const [first] = rest.split(/[\\/]/)
  return first
}

// ── a host config that cannot be read (issue #337) ─────────────────────
// Host configs often hold other MCP servers' API tokens, in `env` blocks and
// command lines. So one that cannot be read or parsed is named by its path and
// a fixed kind of failure: never the parser's message, which since Node 20
// quotes the text around the failure, secret and all, and of a failed read
// only its error code, which holds nothing from the file.

/** A failed read in fixed words: `is unreadable (EACCES)`, its error code and nothing else. */
function unreadable(err) {
  const code = err?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? `is unreadable (${code})` : 'is unreadable'
}

/**
 * The JSON in the config file at `path` ({} when it is blank), or the fixed
 * words for why there is none. With `jsonc` (opencode's files) it may carry
 * comments and trailing commas (opencode-config.mjs). Only a reader asks for
 * that: merge-json and hooks write what they read back as plain JSON, which
 * would drop the comments.
 */
function parseConfigFile(path, { jsonc = false } = {}) {
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    return { ok: false, reason: unreadable(err) }
  }
  if (jsonc) return parseJsonc(raw)
  try {
    return { ok: true, value: raw.trim() === '' ? {} : JSON.parse(raw) }
  } catch {
    return { ok: false, reason: NOT_VALID_JSON }
  }
}

/** A config file's JSON; a missing or blank file holds none. One that cannot be read or parsed throws, in fixed words. */
function readConfigFile(path) {
  if (!existsSync(path)) return {}
  const config = parseConfigFile(path)
  if (!config.ok) throw new Error(`${path} ${config.reason} — refusing to touch it`)
  return config.value
}

/**
 * Classify whether (nodeBinPath, entryPath) point at a runtime this project
 * owns and can safely manage. Never throws — any failure to resolve or
 * verify collapses to {status:'unknown', reason}, which callers must treat
 * as "retain existing config, do not touch it".
 */
export function classifyRuntimeConfig({ nodeBinPath, entryPath, runtimeRoot, manifestFileName = DEFAULT_MANIFEST_FILE }) {
  try {
    // a relative path would be placed from this process's own working directory, which says nothing about where a host launches
    if (!isAbsolute(nodeBinPath) || !isAbsolute(entryPath)) {
      return { status: 'unknown', reason: 'node binary or entry path is not absolute, so it cannot be placed' }
    }
    // realpath applies `..` before it follows a link, so `<link>/../node` would be classified as a path the OS never runs
    if (hasDotSegment(nodeBinPath) || hasDotSegment(entryPath)) {
      return { status: 'unknown', reason: 'node binary or entry path has a . or .. segment, so it cannot be placed' }
    }
    const canonicalNode = tryCanonicalize(nodeBinPath)
    const canonicalEntry = tryCanonicalize(entryPath)
    if (!canonicalNode || !canonicalEntry) {
      return { status: 'unknown', reason: 'node binary or entry path does not exist / cannot be resolved' }
    }

    const canonicalRoot = tryCanonicalize(runtimeRoot)
    if (!canonicalRoot) {
      return { status: 'custom', reason: 'runtime root does not exist; configured paths are not ours' }
    }

    const nodeUnderRoot = isUnder(canonicalRoot, canonicalNode)
    const entryUnderRoot = isUnder(canonicalRoot, canonicalEntry)

    if (!nodeUnderRoot && !entryUnderRoot) {
      return { status: 'custom', reason: 'neither path resolves under the managed runtime root' }
    }
    if (nodeUnderRoot !== entryUnderRoot) {
      return { status: 'split', reason: 'only one of node/entry resolves under the managed runtime root' }
    }

    const nodeRuntimeId = firstSegmentUnder(canonicalRoot, canonicalNode)
    const entryRuntimeId = firstSegmentUnder(canonicalRoot, canonicalEntry)
    if (!nodeRuntimeId || !entryRuntimeId || nodeRuntimeId !== entryRuntimeId) {
      return { status: 'split', reason: 'node and entry resolve under two different runtime directories' }
    }

    const runtimeDir = join(canonicalRoot, nodeRuntimeId)
    let manifest
    try {
      manifest = verifyPayload({ root: runtimeDir, manifestFileName, expect: { runtimeId: nodeRuntimeId, product: RUNTIME_PRODUCT } })
    } catch (err) {
      return { status: 'unknown', reason: `runtime directory has no valid ownership manifest: ${err.message}`, path: runtimeDir, problem: err.message }
    }

    return { status: 'owned', runtimeId: manifest.runtimeId, version: manifest.packageVersion, path: runtimeDir }
  } catch (err) {
    return { status: 'unknown', reason: err.message }
  }
}

// ── which runtimes the host configs still use (issue #294) ──────────────
//
// ONE rule decides whether a runtime may be pruned, for every prune: the
// installer's own (`references`, after an install and in its rollback) and
// Setup's prune-runtimes.sh (`unused`). It reads whole host config files, so
// every scope in them counts (Claude Code's per-project
// `projects.*.mcpServers` as much as its user `mcpServers`).
//
// It works on candidates: each string value, whole (a `command`, each
// `args[i]`, each `env` value, a hook's one command string, a path with a
// space in it) and split into the pieces a command line or `KEY=value` is made
// of. Runtime R is in use by a config when
//   (a) any candidate in it names R's id as a whole name (no runtime-id
//       character on either side, as runtimeIdInText), unless the text up to
//       and including the id is an absolute or `~/` path to a folder whose
//       stat fails with ENOENT or ENOTDIR. So a bare id, an `env` value, a
//       `$HOME/…` or relative path, shell text glued to it (`cd <R>&&…`,
//       `(cd <R>)`, `` `printf %s <R>`/bin/node ``), a file R lacks, another
//       root's copy of R (ids are content-derived) and a path stat cannot
//       follow all count; or
//   (b) an absolute or `~/` candidate in a LAUNCHER leads into R: R's folder,
//       by (dev, ino), is the candidate's resolved path or a folder above it.
//       No path is compared as a string, so a symlinked shortcut, another
//       case, the other Unicode form and a firmlink all count. A candidate
//       stat refuses for another reason than absence (EACCES, ELOOP) counts
//       for every runtime when what of it resolves lies in the runtime root.
//       A launcher is any object whose `command` is a string, or opencode's
//       array of strings: every MCP server registration (Claude Code, Copilot
//       CLI, Claude Desktop, opencode) and every Claude hook. An opencode
//       launcher's relative argv is also placed from its absolute `cwd`; one
//       that cannot be placed (a relative path with no absolute cwd, or a
//       command or cwd through an {env:} or {file:} variable) makes its file
//       `unknown`, as does a relative XDG_CONFIG_HOME or OPENCODE_CONFIG_DIR
//       (opencode-config.mjs says which files opencode loads).
// Errors only ever keep. Every {command, args[0]} pair with absolute paths
// that the verified-pair gate before this one matched is still matched by
// (b): both paths resolved into R, so R is above the resolved command. So
// against that gate this rule only keeps more. (That gate also resolved a
// relative path against the installer's own working directory, which says
// nothing about where a host launches; here a relative path counts through
// (a) alone.) A file that exists but cannot be read (a symlink to nothing, not
// a regular file, over 64 MB, not JSON, or for opencode's not JSONC) proves nothing, so the answer becomes
// `unknown` and nothing is pruned. Project-scope configs
// (`<project>/.mcp.json`, `<project>/.claude/settings*.json`) are not read:
// Setup never writes them, and the running-process check below still keeps a
// runtime that a session started from one of them uses.

/**
 * The host config files whose launchers can use a runtime, under `home`;
 * opencode's also under an absolute XDG_CONFIG_HOME in `env`.
 */
export function referenceFiles(home, env = process.env) {
  return [
    join(home, '.claude.json'),
    join(home, '.claude', 'settings.json'),
    join(home, '.claude', 'settings.local.json'),
    join(home, '.copilot', 'mcp-config.json'),
    // Claude Desktop: macOS, then where its Linux builds keep it
    join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
    join(home, '.config', 'Claude', 'claude_desktop_config.json'),
    // opencode: ~/.config/opencode and XDG_CONFIG_HOME/opencode (#706)
    ...opencodeConfigFiles(home, env),
  ]
}

const REFERENCE_LABELS = new Map([
  ['.claude.json', 'Claude Code'],
  ['settings.json', 'Claude Code settings'],
  ['settings.local.json', 'Claude Code settings'],
  ['mcp-config.json', 'Copilot CLI'],
  ['claude_desktop_config.json', 'Claude Desktop'],
  ['opencode.json', 'OpenCode'],
  ['opencode.jsonc', 'OpenCode'],
])

const MAX_REFERENCE_FILE_BYTES = 64 * 1024 * 1024
// Launcher paths followed per check: realistic configs name a few dozen.
const MAX_LAUNCHER_PATHS = 4096
// What a runtime id is made of (product-version-platform-arch-digest).
const RUNTIME_ID_CHAR = /[0-9A-Za-z._+-]/
// What a string splits into pieces at: the words of a command line (`sh -c`,
// a hook's one command string) and each side of `KEY=value`.
const PIECE_SEPARATORS = /[\s'"=:;,]+/

// Each index at which `text` names `runtimeId` as a whole name.
function* wholeNames(text, runtimeId) {
  if (typeof text !== 'string' || typeof runtimeId !== 'string' || runtimeId === '') return
  for (let at = text.indexOf(runtimeId); at >= 0; at = text.indexOf(runtimeId, at + 1)) {
    const before = at > 0 ? text[at - 1] : ''
    const after = text[at + runtimeId.length] ?? ''
    if (!RUNTIME_ID_CHAR.test(before) && !RUNTIME_ID_CHAR.test(after)) yield at
  }
}

/**
 * Does `text` name `runtimeId` as a whole name: `/<id>/`, `/<id>` at its end,
 * or `<id>` with no runtime-id character on either side? Never as a prefix or
 * suffix of a longer name, so a runtime whose id begins (or ends) another's
 * is never mistaken for it.
 */
export function runtimeIdInText(text, runtimeId) {
  for (const _ of wholeNames(text, runtimeId)) return true
  return false
}

/** Each of `texts` whole, and each piece of it, without repeats. */
function candidatesOf(texts) {
  const out = new Set()
  for (const text of texts) {
    out.add(text)
    for (const piece of text.split(PIECE_SEPARATORS)) if (piece) out.add(piece)
  }
  return out
}

/**
 * Rule (a) for one candidate: does it name `runtimeId` as a whole name
 * (runtimeIdInText's boundary), other than at the end of a path to a folder
 * that is not there? The text up to and including the id is that folder.
 */
function namesById(candidate, runtimeId, home) {
  for (const at of wholeNames(candidate, runtimeId)) {
    const folder = placedPath(candidate.slice(0, at + runtimeId.length), home)
    if (folder === null || !isAbsence(statError(folder))) return true
  }
  return false
}

/** `candidate` as a path this can follow: absolute, or `~/` under `home`; else null. */
function placedPath(candidate, home) {
  if (candidate.startsWith('/')) return candidate
  if (home && candidate.startsWith('~/')) return join(home, candidate.slice(2))
  return null
}

/** stat's error code for `path`, or null when it succeeds. */
function statError(path) {
  try {
    statSync(path)
    return null
  } catch (err) {
    return err?.code ?? 'EUNKNOWN'
  }
}

const isAbsence = (code) => code === 'ENOENT' || code === 'ENOTDIR'

/** A file's identity, its (dev, ino), or null when stat fails. */
function identityOf(path) {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}`
  } catch {
    return null
  }
}

/**
 * The identities of `path` resolved and of every folder above it; when
 * `path` cannot be resolved, of the deepest folder above it that can.
 */
function identitiesAbove(path) {
  let real = null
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
  const out = new Set()
  for (let at = real; ; at = dirname(at)) {
    const identity = identityOf(at)
    if (identity !== null) out.add(identity)
    if (dirname(at) === at) return out
  }
}

// The deepest entry that exists on `path`'s way down, when it is a symlink
// whose target is gone: whatever `path` should hold then cannot be read.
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

function errorText(err) {
  return err?.code ?? err?.message ?? String(err)
}

/** One host config: missing (it says nothing), unknown (it exists but proves nothing, with why), or its JSON. */
function readReferenceFile(file) {
  let st
  try {
    st = statSync(file)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return { state: 'unknown', reason: unreadable(err) }
    const dangling = danglingLink(file)
    return dangling === null
      ? { state: 'missing' }
      : { state: 'unknown', reason: `cannot be read: ${dangling} is a symlink to something that is not there` }
  }
  if (!st.isFile()) return { state: 'unknown', reason: 'is not a regular file' }
  if (st.size > MAX_REFERENCE_FILE_BYTES) return { state: 'unknown', reason: 'is larger than 64 MB' }
  const config = parseConfigFile(file, { jsonc: isOpencodeConfigFile(file) })
  return config.ok ? { state: 'ok', value: config.value } : { state: 'unknown', reason: config.reason }
}

/** Every string value inside `value`, depth first; object keys are names, never values. */
function stringValues(value) {
  const out = []
  const queue = [value]
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i]
    if (typeof node === 'string') out.push(node)
    else if (Array.isArray(node)) for (const item of node) queue.push(item)
    else if (isPlainObject(node)) for (const item of Object.values(node)) queue.push(item)
  }
  return out
}

/** Is `value` a launcher's command: a string, or opencode's array holding strings (one with another kind of item is no command opencode runs, but its strings still count)? */
function isCommand(value) {
  return typeof value === 'string' || (Array.isArray(value) && value.some((item) => typeof item === 'string'))
}

/** Every launcher in a parsed config: any object whose `command` is a string or an array of strings, wherever it sits. */
function findLaunchers(value) {
  const out = []
  const queue = [value]
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i]
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item)
    } else if (isPlainObject(node)) {
      if (isCommand(node.command)) out.push(node)
      for (const item of Object.values(node)) queue.push(item)
    }
  }
  return out
}

/**
 * Rule (b) for one launcher's strings: adds to `found` each runtime an
 * absolute or `~/` candidate among them leads into. False, adding nothing,
 * once the launcher paths followed in this check pass MAX_LAUNCHER_PATHS.
 */
function launcherUses(strings, { runtimes, rootIdentity, home, budget }, found) {
  const placed = [...candidatesOf(strings)].map((c) => placedPath(c, home)).filter((p) => p !== null)
  budget.paths += placed.length
  if (budget.paths > MAX_LAUNCHER_PATHS) return false
  for (const path of placed) {
    const code = statError(path)
    if (isAbsence(code)) continue
    const above = identitiesAbove(path)
    const inRoot = code !== null && rootIdentity !== null && above.has(rootIdentity)
    for (const { id, identity } of runtimes) {
      if (inRoot || (identity !== null && above.has(identity))) found.add(id)
    }
  }
  return true
}

/** Rule (a) over `texts`: adds to `found` each runtime one of them names as a whole name. */
function namedUses(texts, { runtimes, home }, found) {
  for (const { id } of runtimes) {
    if (found.has(id)) continue
    for (const text of texts) {
      if (text.includes(id) && [...candidatesOf([text])].some((c) => namesById(c, id, home))) {
        found.add(id)
        break
      }
    }
  }
}

/**
 * Which of `runtimeIds` (directories directly under runtimeRoot) the host
 * configs in `files`, and the mesh agents' start profiles and shims in
 * `meshDirs` (#695), use, by rules (a) and (b) above. Never throws. `uses`
 * maps each id in use to the files that use it, as {file, label}: never
 * what is in them; `unknown` lists each file that exists but proves nothing,
 * with why; `files` says, per file, missing, unknown, checked or referenced.
 */
export function scanRuntimeReferences({ runtimeRoot, runtimeIds, files, home = null, meshDirs = [], env = null }) {
  const rootIdentity = identityOf(runtimeRoot)
  const runtimes = runtimeIds.map((id) => ({ id, identity: identityOf(join(runtimeRoot, id)) }))
  const context = { runtimes, rootIdentity, home, budget: { paths: 0 } }
  const uses = new Map()
  const unknown = []
  const checked = []
  // a runtime folder (or the root) that is there but cannot be told apart by identity could be what a symlinked launcher leads into
  for (const path of [runtimeRoot, ...runtimeIds.map((id) => join(runtimeRoot, id))]) {
    const code = statError(path)
    if (code !== null && !isAbsence(code)) {
      const reason = unreadable({ code })
      unknown.push({ file: path, reason })
      checked.push({ file: path, status: 'unknown', reason })
    }
  }
  // a place opencode's own environment moves its config to that this cannot look in, and a folder of its config that cannot be listed
  const moved = env === null ? [] : [...opencodeEnvProblems(env), ...(home === null ? [] : opencodeConfigSources(home, env).problems)]
  for (const { file, reason } of moved) {
    unknown.push({ file, reason })
    checked.push({ file, status: 'unknown', reason })
  }
  for (const file of files) {
    const config = readReferenceFile(file)
    if (config.state === 'missing') {
      checked.push({ file, status: 'missing' })
      continue
    }
    if (config.state === 'unknown') {
      unknown.push({ file, reason: config.reason })
      checked.push({ file, status: 'unknown', reason: config.reason })
      continue
    }
    const found = new Set()
    const launchers = findLaunchers(config.value)
    // opencode's launchers may name their command through a variable, or a relative path from a cwd (#706)
    const placed = isOpencodeConfigFile(file) ? launchers.map(opencodeLauncherPaths) : launchers.map(() => ({ paths: [] }))
    const unplaced = placed.find((one) => 'problem' in one)
    if (unplaced) {
      unknown.push({ file, reason: unplaced.problem })
      checked.push({ file, status: 'unknown', reason: unplaced.problem })
      continue
    }
    // (b) a launcher path that leads into a runtime, by identity
    if (!launchers.every((launcher, at) => launcherUses([...stringValues(launcher), ...placed[at].paths], context, found))) {
      const reason = `names more than ${MAX_LAUNCHER_PATHS} paths in its launchers, too many to check`
      unknown.push({ file, reason })
      checked.push({ file, status: 'unknown', reason })
      continue
    }
    // (a) the id as a whole name, anywhere in the config
    namedUses(stringValues(config.value), context, found)
    const label = REFERENCE_LABELS.get(basename(file)) ?? file
    for (const id of found) uses.set(id, [...(uses.get(id) ?? []), { file, label }])
    checked.push({ file, status: found.size > 0 ? 'referenced' : 'checked' })
  }
  for (const source of agentSources(meshDirs)) {
    if (source.state === 'unknown') {
      unknown.push({ file: source.file, reason: source.reason })
      checked.push({ file: source.file, status: 'unknown', reason: source.reason })
      continue
    }
    const found = new Set()
    if (!launcherUses(source.launcher, context, found)) {
      const reason = `names more than ${MAX_LAUNCHER_PATHS} paths in its launchers, too many to check`
      unknown.push({ file: source.file, reason })
      checked.push({ file: source.file, status: 'unknown', reason })
      continue
    }
    namedUses(source.texts, context, found)
    for (const id of found) uses.set(id, [...(uses.get(id) ?? []), { file: source.file, label: source.label }])
    checked.push({ file: source.file, status: found.size > 0 ? 'referenced' : 'checked' })
  }
  return { uses, unknown, files: checked }
}

// ── mesh agents' start profiles and shims (#695) ────────────────────────
// unslop, unslop-code and every agent `meshctl new` makes start from the
// runtime that set them up: meshctl writes each one's start profile,
// <mesh dir>/mesh/wrappers/<id>.json, whose `start` runs that runtime's
// bin/node and packages/mesh, and never rewrites it. The shims in
// <mesh dir>/bin (the agents' from meshctl enable, meshctl's own from
// install-agents.sh) run its bin/node and dist/meshctl.js. So each uses the
// runtime it names, as a host config does: rule (b) over a profile's `start`
// and a shim's `node=` and `meshctl=` paths, rule (a) over all of its text.
// Only what meshctl itself would start is read: a profile named <id>.json
// and a shim whose first two lines are a shim's, each a regular file reached
// without following a symlink (meshctl opens profiles O_NOFOLLOW). A profile
// that is not JSON still names its runtime by rule (a). A profile or shim
// that is there but cannot be read, or a profile over meshctl's 64 KiB,
// proves nothing, so the answer becomes `unknown`, naming the file and never
// what is in it (a profile can name a key's source).

const AGENT_FILE_MAX_BYTES = 64 * 1024
const MAX_AGENT_FILES = 1024
const AGENT_NAME = '[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?'
const PROFILE_NAME = new RegExp(`^(${AGENT_NAME})\\.json$`)
const SHIM_NAME = new RegExp(`^${AGENT_NAME}$`)
const SHIM_HEAD = new RegExp(`^#!/bin/sh\\n# agent-inbox (${AGENT_NAME}) shim \\(#\\d+\\)`)
// a shim's `node='…'` and `meshctl='…'` lines, in its sh quoting ('\'' for a quote)
const SHIM_PATH = /^(?:node|meshctl)='((?:[^']|'\\'')*)'$/gm

/**
 * The mesh dirs whose agents can use a runtime: the one meshctl acts on for
 * this environment (an absolute AGENT_INBOX_MESH_DIR, else the folder of an
 * AGENT_INBOX_DB hub, as src/mesh-config.ts meshDir), and `~/.agent-inbox`,
 * where the meshctl shim always is.
 */
export function meshDirsOf(home, env = process.env) {
  const own = join(home, '.agent-inbox')
  const configured = env.AGENT_INBOX_MESH_DIR
  const dir = configured && isAbsolute(configured) ? configured : env.AGENT_INBOX_DB ? dirname(resolve(env.AGENT_INBOX_DB)) : own
  return dir === own ? [own] : [dir, own]
}

/** A folder's names, as meshctl reaches it: missing, unknown (with why) or ok. */
function agentFolder(path) {
  let st
  try {
    st = statSync(path)
  } catch (err) {
    return isAbsence(err?.code) ? { state: 'missing' } : { state: 'unknown', reason: unreadable(err) }
  }
  if (!st.isDirectory()) return { state: 'missing' }
  let names
  try {
    names = readdirSync(path)
  } catch (err) {
    return { state: 'unknown', reason: unreadable(err) }
  }
  if (names.length > MAX_AGENT_FILES) return { state: 'unknown', reason: `holds more than ${MAX_AGENT_FILES} files, too many to check` }
  return { state: 'ok', names: names.sort() }
}

/** A regular file's text, never through a symlink: skipped (a symlink, not a file, or `large` over the limit), unknown or ok. */
function agentFileText(path, large) {
  let fd
  try {
    const st = lstatSync(path)
    if (!st.isFile()) return { state: 'skipped' }
    if (st.size > AGENT_FILE_MAX_BYTES) return large
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return { state: 'skipped' }
    const buffer = Buffer.alloc(AGENT_FILE_MAX_BYTES + 1)
    let length = 0
    for (let read; length < buffer.length && (read = readSync(fd, buffer, length, buffer.length - length, null)) > 0;) length += read
    if (length > AGENT_FILE_MAX_BYTES) return large
    return { state: 'ok', text: buffer.toString('utf8', 0, length) }
  } catch (err) {
    if (isAbsence(err?.code)) return { state: 'skipped' }
    return err?.code === 'ELOOP' ? { state: 'skipped' } : { state: 'unknown', reason: unreadable(err) }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Every start profile and shim in `meshDirs`, as {file, label, launcher,
 * texts}, or {file, state: 'unknown', reason} for one that proves nothing.
 */
function agentSources(meshDirs) {
  const out = []
  for (const dir of [...new Set(meshDirs)]) {
    const wrappers = join(dir, 'mesh', 'wrappers')
    const profiles = agentFolder(wrappers)
    if (profiles.state === 'unknown') out.push({ file: wrappers, state: 'unknown', reason: profiles.reason })
    for (const name of profiles.state === 'ok' ? profiles.names : []) {
      const id = PROFILE_NAME.exec(name)?.[1]
      if (id === undefined) continue
      const file = join(wrappers, name)
      const read = agentFileText(file, { state: 'unknown', reason: `is larger than ${AGENT_FILE_MAX_BYTES / 1024} KiB` })
      if (read.state === 'skipped') continue
      if (read.state === 'unknown') {
        out.push({ file, state: 'unknown', reason: read.reason })
        continue
      }
      let profile
      try {
        profile = JSON.parse(read.text)
      } catch {
        profile = undefined
      }
      const start = isPlainObject(profile) && Array.isArray(profile.start) ? profile.start.filter((s) => typeof s === 'string') : []
      out.push({ file, label: `agent ${id}`, launcher: start, texts: isPlainObject(profile) ? stringValues(profile) : [read.text] })
    }
    const bin = join(dir, 'bin')
    const shims = agentFolder(bin)
    if (shims.state === 'unknown') out.push({ file: bin, state: 'unknown', reason: shims.reason })
    for (const name of shims.state === 'ok' ? shims.names : []) {
      if (!SHIM_NAME.test(name)) continue
      const file = join(bin, name)
      // a file this large is no shim
      const read = agentFileText(file, { state: 'skipped' })
      if (read.state === 'skipped') continue
      if (read.state === 'unknown') {
        out.push({ file, state: 'unknown', reason: read.reason })
        continue
      }
      const agent = SHIM_HEAD.exec(read.text)?.[1]
      if (agent === undefined) continue
      const paths = [...read.text.matchAll(SHIM_PATH)].map((m) => m[1].replaceAll(`'\\''`, `'`))
      out.push({ file, label: agent === 'meshctl' ? 'the meshctl command' : `agent ${agent}`, launcher: paths, texts: [read.text] })
    }
  }
  return out
}

/**
 * Is `runtimeId` still used by a host config in `files`, or a mesh agent in
 * `meshDirs` (#695)? The gate the
 * installer consults before it prunes an older runtime after an install, or
 * removes the one a failed install published. Never throws. Status, in
 * precedence order:
 *   'referenced'   — a config uses it (scanRuntimeReferences)
 *   'unknown'      — none does, but a file exists that proves nothing: retain
 *   'unreferenced' — every file is missing or readable without using it
 * `matches` names each file that uses it ({file, label}), never its contents.
 */
export function classifyRuntimeReference({ runtimeRoot, runtimeId, files, home = null, meshDirs = [], env = null, identities = processIdentities }) {
  const scan = scanRuntimeReferences({ runtimeRoot, runtimeIds: [runtimeId], files, home, meshDirs, env })
  // a running driver pinned to it uses it too (#412); pins that cannot be read prove nothing
  const pins = runtimePins({ runtimeRoot, identities })
  const pinned = pins.status === 'ok'
    ? (pins.live.get(runtimeId) ?? []).map(({ launchId, pid }) => ({ file: join(runtimeRoot, PINS_DIR, runtimeId, launchId), label: pinLabel(pid) }))
    : []
  const matches = [...(scan.uses.get(runtimeId) ?? []), ...pinned]
  const status = matches.length > 0 ? 'referenced' : scan.unknown.length > 0 || pins.status !== 'ok' ? 'unknown' : 'unreferenced'
  return { status, runtimeId, matches, files: scan.files, ...(pins.status === 'ok' ? {} : { pins: pins.reason }) }
}

// ── which runtimes a running process still uses (issue #294) ────────────
// A running MCP server keeps working after its runtime is deleted, but every
// Copilot answer watcher it hands out runs <its runtime>/dist/watch-cli.js,
// and a hook still running from it may spawn more of its files. So a runtime
// any running process names on its command line (runtimeIdInText) is kept.
// The checker and its own ancestors are not counted: a recheck names the id
// it checks. A process started through a symlinked alias, or with a path
// relative to the runtime, names no id and is not seen; a host config that
// launches it that way is caught by rule (b) above.

const PS_CANDIDATES = ['/bin/ps', '/usr/bin/ps']

/**
 * Every process, from `ps -A -ww -o pid=,ppid=,command=`. Never throws:
 * {ok:false, reason} when ps is missing, fails, or does not list this process
 * itself, which no complete listing can leave out.
 */
export function listProcesses({ psBin = PS_CANDIDATES.find((path) => existsSync(path)) } = {}) {
  if (!psBin) return { ok: false, reason: 'ps was not found' }
  let output
  try {
    output = execFileSync(psBin, ['-A', '-ww', '-o', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 15_000,
    })
  } catch (err) {
    return { ok: false, reason: `ps failed (${errorText(err)})` }
  }
  const processes = []
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)(?:\s(.*))?$/.exec(line)
    if (match) processes.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? '' })
  }
  if (!processes.some((p) => p.pid === process.pid)) return { ok: false, reason: 'ps did not list this process' }
  return { ok: true, processes }
}

/** The pids in `processes` whose command line names `runtimeId`, leaving out `selfPid` and its ancestors. */
export function processesUsingRuntime(processes, runtimeId, selfPid = process.pid) {
  const parents = new Map(processes.map((p) => [p.pid, p.ppid]))
  const own = new Set()
  for (let pid = selfPid; pid > 0 && !own.has(pid); pid = parents.get(pid) ?? 0) own.add(pid)
  return processes
    .filter((p) => !own.has(p.pid) && runtimeIdInText(p.command, runtimeId))
    .map((p) => p.pid)
    .sort((a, b) => a - b)
}

// Runtimes a running driver is pinned to (#412) are decided in
// ./runtime-pins.mjs, which runtime-payload.mjs's prune also reads after it
// moves a runtime aside; this module adds them to "uses" below.

// Why `dir` no longer verifies against its own manifest, or null when it does.
function verificationProblem(dir, runtimeId, manifestFileName) {
  try {
    verifyPayload({ root: dir, manifestFileName, expect: { runtimeId } })
    return null
  } catch (err) {
    return err?.message ?? String(err)
  }
}

// The version a runtime folder's own manifest declares, when that manifest is
// a plain file naming this folder as an Agent Inbox runtime; else undefined.
function declaredVersion(dir, name, manifestFileName) {
  try {
    const manifest = readManifestFile(dir, manifestFileName)
    if (!isPlainObject(manifest) || manifest.product !== RUNTIME_PRODUCT || manifest.runtimeId !== name) return undefined
    return typeof manifest.packageVersion === 'string' ? manifest.packageVersion : null
  } catch {
    return undefined
  }
}

/**
 * Every runtime under runtimeRoot and whether prune-runtimes.sh may remove it
 * (issue #294). Read-only: it lists the root, reads manifests and host
 * configs, verifies a would-be-unused runtime and runs `ps`; it never writes,
 * locks or cleans trash. A runtime is a real directory directly in the root:
 * never a symlink (never followed), never a `.`-name (the `.trash-*` folders
 * an interrupted prune leaves included), never anything outside the root.
 * `only` checks that one alone. Each gets a verdict, in this order:
 *   current       — `current`, the runtime the caller runs from: kept
 *   not-a-runtime — no manifest naming this folder as a runtime: left alone
 *   used          — a host config uses it, a mesh agent's start profile or
 *                   shim names it (#695, in `meshDirs`), or a running driver
 *                   is pinned to it (#412; `usedBy` names which): kept
 *   in-use        — a running process names it (`pids`): kept
 *   changed       — it no longer verifies against its manifest (`problem`
 *                   says how: a Finder .DS_Store is enough): kept, since
 *                   prune would refuse it. The same full verifyPayload prune
 *                   runs, about 0.25 s for a 171 MB runtime with a warm cache
 *   unused        — none of these: prune-runtimes.sh removes it
 * `status` is 'unknown', with `reason` and no runtimes, when a host config,
 * start profile or shim exists but proves nothing, the pins cannot be read, or the process list
 * cannot be read: nothing may then be removed at all.
 */
export function findUnusedRuntimes({
  runtimeRoot,
  home,
  meshDirs = meshDirsOf(home),
  env = process.env,
  current = null,
  only = null,
  manifestFileName = DEFAULT_MANIFEST_FILE,
  processList = listProcesses,
  identities = processIdentities,
}) {
  let names
  try {
    names = readdirSync(runtimeRoot)
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'ok', runtimes: [] }
    return { status: 'unknown', reason: `${runtimeRoot} cannot be listed (${errorText(err)})`, runtimes: [] }
  }
  const runtimes = []
  const candidates = []
  for (const name of names.sort()) {
    if (name.startsWith('.') || (only !== null && name !== only)) continue
    const dir = join(runtimeRoot, name)
    try {
      if (!lstatSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const version = declaredVersion(dir, name, manifestFileName)
    if (name === current) runtimes.push({ runtimeId: name, version: version ?? null, verdict: 'current', usedBy: [], pids: [] })
    else if (version === undefined) runtimes.push({ runtimeId: name, version: null, verdict: 'not-a-runtime', usedBy: [], pids: [] })
    else candidates.push({ runtimeId: name, version })
  }
  if (candidates.length > 0) {
    const scan = scanRuntimeReferences({ runtimeRoot, runtimeIds: candidates.map((c) => c.runtimeId), files: referenceFiles(home, env), home, meshDirs, env })
    if (scan.unknown.length > 0) {
      return { status: 'unknown', reason: scan.unknown.map(({ file, reason }) => `${file} ${reason}`).join('; '), runtimes: [] }
    }
    const pins = runtimePins({ runtimeRoot, identities })
    if (pins.status !== 'ok') return { status: 'unknown', reason: pins.reason, runtimes: [] }
    const listed = processList()
    if (!listed.ok) return { status: 'unknown', reason: `the running processes cannot be listed: ${listed.reason}`, runtimes: [] }
    for (const { runtimeId, version } of candidates) {
      const usedBy = [...new Set([
        ...(scan.uses.get(runtimeId) ?? []).map((found) => found.label),
        ...(pins.live.get(runtimeId) ?? []).map(({ pid }) => pinLabel(pid)),
      ])]
      const pids = processesUsingRuntime(listed.processes, runtimeId)
      if (usedBy.length > 0 || pids.length > 0) {
        runtimes.push({ runtimeId, version, verdict: usedBy.length > 0 ? 'used' : 'in-use', usedBy, pids })
        continue
      }
      const problem = verificationProblem(join(runtimeRoot, runtimeId), runtimeId, manifestFileName)
      runtimes.push(problem === null
        ? { runtimeId, version, verdict: 'unused', usedBy, pids }
        : { runtimeId, version, verdict: 'changed', usedBy, pids, problem })
    }
  }
  runtimes.sort((a, b) => (a.runtimeId < b.runtimeId ? -1 : a.runtimeId > b.runtimeId ? 1 : 0))
  return { status: 'ok', runtimes }
}

// How each host writes an MCP server: where it sits in the config, and how its
// {node, entry} pair is found. opencode (#706) keeps it in JSONC at
// `mcp.servers.<server> = {type: "local", command: [node, entry, ...]}`, and
// still reads V1's `mcp.<server>`, which a V2 normalizer folds into the same
// servers: either place, or both, is a registration this cannot tell apart from
// the other, so a V1 entry is unknown. `pair` gives {node, entry}, {problem}
// (a registration it cannot place) or null (not the shape).
const HOST_ADAPTERS = {
  default: {
    jsonc: false,
    strictFile: false,
    shape: '{command, args:[entry, ...]}',
    where: (server) => `mcpServers.${server}`,
    entry: (config, server) => (isPlainObject(config) && isPlainObject(config.mcpServers) ? config.mcpServers[server] : undefined),
    pair: (entry) => (isPlainObject(entry) && typeof entry.command === 'string'
      && Array.isArray(entry.args) && typeof entry.args[0] === 'string'
      ? { node: entry.command, entry: entry.args[0] } : null),
  },
  opencode: {
    jsonc: true,
    strictFile: true,
    shape: '{type: "local", command: [node, entry, ...]}',
    where: (server) => `mcp.servers.${server}`,
    entry: (config, server) => {
      const mcp = isPlainObject(config) ? config.mcp : undefined
      if (!isPlainObject(mcp)) return undefined
      const legacy = Object.hasOwn(mcp, server) && (!['servers', 'timeout'].includes(server) || (isPlainObject(mcp[server]) && ['local', 'remote'].includes(mcp[server].type)))
      if (legacy) return LEGACY_OPENCODE_ENTRY
      return isPlainObject(mcp.servers) ? mcp.servers[server] : undefined
    },
    pair: (entry) => {
      if (entry === LEGACY_OPENCODE_ENTRY) return { problem: 'is in the older mcp.<name> layout, which is read as the same server and cannot be told apart' }
      if (!isPlainObject(entry) || entry.type !== 'local' || !Array.isArray(entry.command) || entry.command.length < 2
        || !entry.command.every((item) => typeof item === 'string')) return null
      const launcher = opencodeLauncherPaths(entry)
      if ('problem' in launcher) return { problem: launcher.problem }
      // only an absolute path is placed: no PATH lookup, no cwd, no . or .. segment
      const [command, file] = entry.command
      if (![command, file].every((item) => isAbsolute(item) && !hasDotSegment(item))) return { problem: 'starts its command by a name, a relative path or a path with a . or .. segment, which cannot be placed' }
      return { node: command, entry: file }
    },
  },
}
const LEGACY_OPENCODE_ENTRY = Symbol('mcp.<name>')
const OPENCODE_MANAGED_KEYS = ['type', 'command', 'codemode', 'protocol']

/**
 * Classify a host's MCP server REGISTRATION (Claude/Copilot-style
 * `{mcpServers: {<server>: {command, args:[entry, ...]}}}` config) against a
 * managed runtime root — structurally, the same canonical-identity rules as
 * classifyRuntimeConfig(), but starting from the top-level `--file` +
 * `--server` name a packaged installer already knows, instead of two
 * already-resolved paths. This is the gate a packaged install/upgrade/
 * uninstall consults before ever touching (replacing OR removing) a host's
 * existing registration for `server` — it must never assume "no entry yet"
 * and "an entry we don't recognize" are the same thing.
 *
 * `host: 'opencode'` (#706) reads opencode's JSONC layout instead:
 * `mcp.servers.<server> = {type: "local", command: [node, entry, ...]}`,
 * classified as {command: command[0], args: [command[1], ...]}.
 *
 * Never throws. Status precedence, distinguishing the two cases that would
 * otherwise both look like "there's nothing to work with":
 *   'absent'  — the file does not exist, OR it parses fine but has no
 *               `mcpServers.<server>` entry at all. Nothing to conflict
 *               with — safe to WRITE a fresh registration.
 *   'unknown' — the file exists but could not be read, or is not valid
 *               JSON (`reason` names the file and which, never what is in
 *               it), or `mcpServers.<server>` exists but is not a
 *               well-formed `{command, args:[entry, ...]}` shape. Retain:
 *               something is there, but it cannot be safely characterized.
 *   'owned' | 'custom' | 'split' — delegated to classifyRuntimeConfig() once
 *               a `{command, args[0]}` pair has actually been found; only
 *               'owned' is safe for an installer to replace or remove.
 * `node`/`entry` are included whenever a candidate pair was found (i.e. for
 * every status except 'absent' and the file-level 'unknown' cases).
 */
export function classifyRuntimeRegistration({ filePath, runtimeRoot, server = 'agent-inbox', manifestFileName = DEFAULT_MANIFEST_FILE, host = null }) {
  if (!Object.hasOwn(HOST_ADAPTERS, host ?? 'default')) return { status: 'unknown', server, reason: `${host} is not a host this reads` }
  const adapter = HOST_ADAPTERS[host ?? 'default']
  if (adapter.strictFile) {
    // a link to nothing, or a path that cannot be followed, is a file that is there and says nothing: never absent
    const missing = missingConfigFile(filePath)
    if (missing === 'absent') return { status: 'absent', server, reason: 'registration file does not exist' }
    if (missing !== null) return { status: 'unknown', server, reason: `${filePath} ${missing}` }
  } else if (!existsSync(filePath)) {
    return { status: 'absent', server, reason: 'registration file does not exist' }
  }
  const config = parseConfigFile(filePath, { jsonc: adapter.jsonc })
  if (!config.ok) return { status: 'unknown', server, reason: `${filePath} ${config.reason}` }
  const parsed = config.value

  const where = adapter.where(server)
  const serverEntry = adapter.entry(parsed, server)
  if (serverEntry === undefined) {
    return { status: 'absent', server, reason: `no ${where} entry` }
  }
  const pair = adapter.pair(serverEntry)
  if (pair === null) {
    return { status: 'unknown', server, reason: `${where} is not a well-formed ${adapter.shape} registration` }
  }
  if ('problem' in pair) return { status: 'unknown', server, reason: `${where} ${pair.problem}` }

  // opencode's own keys beside the ones Setup writes (a disabled server, an environment) would be dropped by a replace: not Setup's
  // or a command with an element after the entry (--project …), which Update's [node, entry] would drop
  if (host === 'opencode' && (Object.keys(serverEntry).some((key) => !OPENCODE_MANAGED_KEYS.includes(key)) || serverEntry.command.length !== 2)) {
    return { status: 'custom', server, reason: `${where} has keys or arguments Setup does not write` }
  }
  const { node, entry } = pair
  const classified = classifyRuntimeConfig({ nodeBinPath: node, entryPath: entry, runtimeRoot, manifestFileName })
  // opencode's command is argv as written, and an argument can be a credential: only what is verified is echoed
  if (host === 'opencode' && classified.status !== 'owned') return { ...classified, server }
  return { ...classified, server, node, entry }
}

/** null when `path` is a file that is there; 'absent' when it is not; else, in fixed words, why it cannot be told. */
function missingConfigFile(path) {
  try {
    statSync(path)
    return null
  } catch (err) {
    if (!isAbsence(err?.code)) return unreadable(err)
    const dangling = danglingLink(path)
    return dangling === null ? 'absent' : `cannot be read: ${dangling} is a symlink to something that is not there`
  }
}

/**
 * Write `contents` (a string) to `filePath` atomically: a temp file in the
 * SAME directory, then a rename over the destination. If `filePath` is
 * itself a symlink, the write follows it and lands on the real target (the
 * symlink itself is left in place) — the same "preserve the symlink target"
 * rule scripts/install-agents.sh already applies to instruction files.
 */
export function writeFileAtomic(filePath, contents) {
  let target = filePath
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    target = realpathSync(filePath)
  }
  mkdirSync(dirname(target), { recursive: true })
  const tempPath = join(dirname(target), `.${randomBytes(6).toString('hex')}.tmp`)
  writeFileSync(tempPath, contents)
  try {
    renameSync(tempPath, target)
  } catch (err) {
    try { unlinkSync(tempPath) } catch { /* best effort cleanup */ }
    throw err
  }
}

/**
 * Deep-merge `patch` into `base`. Plain objects merge key-by-key,
 * recursively; anything else in `patch` (arrays, strings, numbers, booleans,
 * null) REPLACES the corresponding value in `base` wholesale. This is a
 * deliberately simple, predictable contract for a Bash caller passing a
 * small JSON fragment — not a general-purpose JSON-patch implementation.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function deepMergeJson(base, patch) {
  if (!isPlainObject(patch)) return patch
  const out = isPlainObject(base) ? { ...base } : {}
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMergeJson(out[key], value) : value
  }
  return out
}

/**
 * Read the JSON file at `filePath` (or start from `{}` if it does not exist
 * and `createIfMissing` is true), deep-merge `patch` into it, and write the
 * result back atomically. Returns the final merged object.
 */
export function mergeJsonAtomic({ filePath, patch, createIfMissing = true }) {
  if (!createIfMissing && !existsSync(filePath)) throw new Error(`no such file: ${filePath}`)
  const merged = deepMergeJson(readConfigFile(filePath), patch)
  writeFileAtomic(filePath, `${JSON.stringify(merged, null, 2)}\n`)
  return merged
}

// ── the Claude Code hook-settings transformation ───────────────────────
// A single, pure (read-only w.r.t. --settings) transformation that reproduces
// scripts/install-hooks.sh's jq pipeline in plain Node, so a Bash caller can
// get the merged settings.json body without jq. This function never touches
// disk itself — see runHooksCmd below for why that split is deliberate.
//
// The seven hook events / seven subcommands this project registers into
// ~/.claude/settings.json (docs/hooks.md's "Events → subcommands" table).
// Recognizing "one of ours" by this exact {args:[entry, subcommand]} shape —
// rather than by string-matching a specific entry path — is what lets a
// runtime upgrade (a NEW entry path, inside a new runtimeId directory) still
// find and replace an OLDER install's entries.
const HOOK_SUBCOMMANDS = new Set(['notification', 'session-start', 'session-end', 'prompt-submit', 'stop', 'watch', 'activity'])
const LEGACY_HOOK_COMMAND_RE = /agent-inbox-(pending|watch)\.sh/

/** The exact hook-entry block this project installs, keyed by Claude Code event name. */
export function buildHooksSettingsBlock(nodeBinPath, entryPath) {
  const h = (sub, timeout, extra = {}) => ({ type: 'command', command: nodeBinPath, args: [entryPath, sub], timeout, ...extra })
  return {
    Notification: [{ hooks: [h('notification', 5)] }],
    SessionStart: [{ matcher: 'startup|resume', hooks: [h('session-start', 5)] }],
    SessionEnd: [{ hooks: [h('session-end', 5)] }],
    UserPromptSubmit: [{ hooks: [h('prompt-submit', 10)] }],
    PreToolUse: [{ hooks: [h('activity', 5, { async: true })] }],
    PostToolUse: [{ hooks: [h('activity', 5, { async: true })] }],
    Stop: [
      {
        hooks: [
          h('stop', 10, { statusMessage: 'Checking agent-inbox for answered questions…' }),
          // #580: up to a day, like Copilot's watchers; the watcher's own budget ends a minute sooner
          h('watch', 86400, {
            statusMessage: 'Arming agent-inbox answer watcher…',
            asyncRewake: true,
            rewakeSummary: 'Agent Inbox: your answer arrived',
          }),
        ],
      },
    ],
  }
}

/**
 * Is `entry` one of OUR hook entries — {command, args:[entryPath, subcommand]},
 * or, in a second Claude Code config folder (#641), {command, args:[entryPath,
 * '--project', name, subcommand]}?
 */
function isCandidateHookEntry(entry) {
  if (!isPlainObject(entry) || !Array.isArray(entry.args)) return false
  const { args } = entry
  if (args.length === 2) return HOOK_SUBCOMMANDS.has(args[1])
  return args.length === 4 && args[1] === '--project' && typeof args[2] === 'string' && HOOK_SUBCOMMANDS.has(args[3])
}

/** The subcommand of a candidate hook entry: its last argument, in either shape. */
const hookSubcommand = (entry) => entry.args[entry.args.length - 1]

/** Is `entry` one of the two legacy, hand-written `.sh` Stop hooks (CLAUDE.md's "superseded" scripts)? */
function isLegacyHookEntry(entry) {
  return isPlainObject(entry) && typeof entry.command === 'string' && LEGACY_HOOK_COMMAND_RE.test(entry.command)
}

/** Every hook entry across every event/group that looks like ours, flattened. */
function collectCandidateHookEntries(settings) {
  const out = []
  const hooksObj = isPlainObject(settings) ? settings.hooks : undefined
  if (!isPlainObject(hooksObj)) return out
  for (const groups of Object.values(hooksObj)) {
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      const hooks = isPlainObject(group) && Array.isArray(group.hooks) ? group.hooks : []
      for (const entry of hooks) {
        if (isCandidateHookEntry(entry)) out.push(entry)
      }
    }
  }
  return out
}

/**
 * Strip the hook entries `remove` picks (by default every one that looks like
 * ours by shape, see isCandidateHookEntry) from `settings.hooks`, plus — when
 * `migrate` is true — the two legacy `.sh` Stop hooks. Empty groups/event-keys/
 * the `hooks` key itself are pruned so a stripped-to-nothing settings.json
 * does not keep a trailing `"hooks": {}`. Never mutates its input.
 */
export function stripAgentInboxHookEntries(settings, { migrate = false, remove = isCandidateHookEntry } = {}) {
  const base = isPlainObject(settings) ? { ...settings } : {}
  const hooksObj = isPlainObject(base.hooks) ? base.hooks : {}
  const nextHooks = {}
  for (const [event, groups] of Object.entries(hooksObj)) {
    if (!Array.isArray(groups)) {
      nextHooks[event] = groups
      continue
    }
    const nextGroups = groups
      .map((group) => {
        const hooks = isPlainObject(group) && Array.isArray(group.hooks) ? group.hooks : []
        const kept = hooks.filter((entry) => !(remove(entry) || (migrate && isLegacyHookEntry(entry))))
        return { ...group, hooks: kept }
      })
      .filter((group) => group.hooks.length > 0)
    if (nextGroups.length > 0) nextHooks[event] = nextGroups
  }
  if (Object.keys(nextHooks).length > 0) base.hooks = nextHooks
  else delete base.hooks
  return base
}

/** Append `block`'s groups as SIBLINGS of whatever is already registered per event (never replaces another tool's hooks for the same event). */
export function appendHooksBlock(settings, block) {
  const base = isPlainObject(settings) ? { ...settings } : {}
  const hooksObj = isPlainObject(base.hooks) ? { ...base.hooks } : {}
  for (const [event, groups] of Object.entries(block)) {
    hooksObj[event] = [...(Array.isArray(hooksObj[event]) ? hooksObj[event] : []), ...groups]
  }
  base.hooks = hooksObj
  return base
}

// ── which Agent Inbox install a hook entry runs (issue #218) ─────────────
// Two installs' hook sets in one settings file run every hook twice: two
// nudges and two answer watchers per turn. Both install modes sort every
// agent-inbox-shaped entry by one rule (sortHookEntries) before adding their
// set. Its launcher classification is the one src/agent-hosts.ts applies when
// Setup reports Claude's hooks (classifyLauncher there), with Setup's
// "unknown" split into dead, elsewhere and unknown; test/agent-hosts.test.ts
// holds the two to agreement.

const MAX_PACKAGE_JSON_BYTES = 4 * 1024 * 1024
const RUNTIME_PRODUCT = 'agent-inbox-runtime'

/** The install folder whose dist/hook-cli.js the canonical `file` is, or null. */
function hookCliDir(file) {
  return basename(file) === 'hook-cli.js' && basename(dirname(file)) === 'dist' ? dirname(dirname(file)) : null
}

/** Is the install folder `dir` a source checkout: beside a package.json named agent-inbox? */
function isCheckout(dir) {
  try {
    const st = lstatSync(join(dir, 'package.json'))
    if (!st.isFile() || st.size > MAX_PACKAGE_JSON_BYTES) return false
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return isPlainObject(pkg) && pkg.name === 'agent-inbox'
  } catch {
    return false
  }
}

// realpathSync applies a `..` before it follows the symlink in front of it, and
// the OS does not, so a path realpathSync cannot resolve may still run (#228).
function statsAsWritten(path) {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

/**
 * The runtime folder `dir`, outside the runtime root (copied or extracted
 * elsewhere, or installed under another root): another Agent Inbox install
 * when its manifest verifies and the command runs its own Node, else unknown.
 */
function runtimeElsewhere(dir, node, manifestFileName) {
  if (node === null || !isUnder(dir, node)) return { kind: 'unknown' }
  try {
    const manifest = verifyPayload({ root: dir, manifestFileName, expect: { product: RUNTIME_PRODUCT } })
    return { kind: 'elsewhere', runtimeId: manifest.runtimeId, version: manifest.packageVersion, path: dir }
  } catch (err) {
    return { kind: 'unknown', path: dir, problem: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Which Agent Inbox install the hook launcher {command, entry} runs. Never throws.
 *   runtime   — node and entry in one verified runtime directory under runtimeRoot
 *   elsewhere — node and entry in one verified runtime directory outside it (#232)
 *   checkout  — a source checkout's dist/hook-cli.js (isCheckout)
 *   other     — identifiably something else, such as another tool's look-alike
 *   dead      — the entry, or a command given as a path, can no longer be found, even by the OS
 *   unknown   — it runs, but from a split pair, a runtime folder that does not
 *               verify (its `path`, with the verifier's `problem`), or a path
 *               only the OS resolves
 */
function classifyHookLauncher({ command, entry, runtimeRoot, manifestFileName = DEFAULT_MANIFEST_FILE }) {
  if (typeof command !== 'string' || typeof entry !== 'string') return { kind: 'unknown' }
  // an entry that is not a path (`npx tsx src/…`) is somebody's own command
  if (!isAbsolute(entry)) return { kind: 'other' }
  const file = tryCanonicalize(entry)
  // a command looked up on PATH is never inside a runtime directory
  const node = isAbsolute(command) ? tryCanonicalize(command) : null
  if (!file || (isAbsolute(command) && !node)) {
    const gone = (!file && !statsAsWritten(entry)) || (isAbsolute(command) && !node && !statsAsWritten(command))
    return { kind: gone ? 'dead' : 'unknown' }
  }
  // a path that runs but has a . or .. segment is never classified, as for an MCP registration
  if (hasDotSegment(entry) || (isAbsolute(command) && hasDotSegment(command))) return { kind: 'unknown' }
  const root = runtimeRoot ? tryCanonicalize(runtimeRoot) : null
  const nodeIn = root !== null && node !== null && isUnder(root, node)
  const fileIn = root !== null && isUnder(root, file)
  if (nodeIn || fileIn) {
    if (!nodeIn || !fileIn) return { kind: 'unknown' }
    const owned = classifyRuntimeConfig({ nodeBinPath: node, entryPath: file, runtimeRoot: root, manifestFileName })
    if (owned.status === 'owned') return { kind: 'runtime', runtimeId: owned.runtimeId, version: owned.version, path: owned.path }
    return owned.problem ? { kind: 'unknown', path: owned.path, problem: owned.problem } : { kind: 'unknown' }
  }
  const dir = hookCliDir(file)
  if (dir === null) return { kind: 'other' }
  // a runtime's layout is never another tool's, wherever it is (#232)
  if (existsSync(join(dir, manifestFileName))) return runtimeElsewhere(dir, node, manifestFileName)
  return isCheckout(dir) ? { kind: 'checkout', path: dir } : { kind: 'other' }
}

// The install directory as the settings file names it, when that is the
// install's own directory: the other checkout's installer matches its entries
// by that exact string, so its uninstall command must use it too.
function installDirAsWritten(entry, canonicalDir) {
  const dir = dirname(dirname(entry))
  return join(dir, 'dist', 'hook-cli.js') === entry && tryCanonicalize(dir) === canonicalDir ? dir : canonicalDir
}

/**
 * Sort every agent-inbox-shaped hook entry in `settings` (isCandidateHookEntry):
 *   own          — the installer's own (`isOwn`), replaced as before
 *   replaceable  — another Agent Inbox install's (a verified runtime under the
 *                  runtime root or outside it, a checkout), or a dead
 *                  dist/hook-cli.js: only --replace-existing removes these
 *   unverifiable — a dist/hook-cli.js that runs but cannot be verified: never
 *                  removed. Each is {entry, problem?}, the problem saying why
 *                  its runtime folder does not verify, when that is the reason.
 *   others       — another tool's hook that only looks like ours: never removed
 * Without a runtime root nothing can be verified, so nothing is replaceable.
 */
function sortHookEntries({ settings, isOwn, runtimeRoot, manifestFileName }) {
  const sorted = { own: [], replaceable: [], unverifiable: [], others: [] }
  const seen = new Map()
  for (const entry of collectCandidateHookEntries(settings)) {
    const key = JSON.stringify([entry.command, entry.args[0]])
    if (!seen.has(key)) seen.set(key, classifyHookLauncher({ command: entry.command, entry: entry.args[0], runtimeRoot, manifestFileName }))
    const owner = seen.get(key)
    const hookCli = typeof entry.args[0] === 'string' && entry.args[0].endsWith('/dist/hook-cli.js')
    if (isOwn(entry, owner)) sorted.own.push(entry)
    else if (!runtimeRoot) sorted.unverifiable.push({ entry })
    else if (owner.kind === 'runtime' || owner.kind === 'elsewhere' || owner.kind === 'checkout') {
      sorted.replaceable.push({ entry, owner: { ...owner, path: installDirAsWritten(entry.args[0], owner.path) } })
    } else if (owner.kind === 'dead' && hookCli) {
      sorted.replaceable.push({ entry, owner: { kind: 'dead', path: dirname(dirname(entry.args[0])) } })
    } else if (owner.kind === 'unknown' && hookCli) {
      sorted.unverifiable.push(owner.problem
        ? { entry, problem: `${installDirAsWritten(entry.args[0], owner.path)} does not verify as a runtime: ${owner.problem}` }
        : { entry })
    } else sorted.others.push(entry)
  }
  return sorted
}

/** The installs behind `replaceable` entries, first seen first, each with how many of its hooks are there. */
function hookOwners(replaceable) {
  const owners = new Map()
  for (const { owner } of replaceable) {
    const key = `${owner.kind}\0${owner.path}`
    const known = owners.get(key)
    if (known) known.count += 1
    else owners.set(key, { ...owner, count: 1 })
  }
  return [...owners.values()]
}

function describeOwner(owner) {
  const version = owner.version ? `v${owner.version} ` : ''
  if (owner.kind === 'runtime') return `the ${version}Setup runtime at ${owner.path}`
  if (owner.kind === 'elsewhere') return `the ${version}runtime at ${owner.path}, outside Setup's runtime folder`
  if (owner.kind === 'checkout') return `the source checkout at ${owner.path}`
  return `the install at ${owner.path}, which can no longer run`
}

const hookCount = (count) => `${count} hook${count === 1 ? '' : 's'}`

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** `args` as they are typed after a printed command: quoted only where a shell needs it. */
function shellArgs(args) {
  return args.map((arg) => ` ${/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : shellQuote(arg)}`).join('')
}

/** One line per launcher (its command, entry and subcommands), each followed by its problem, if any. */
function listEntries(items) {
  const launchers = new Map()
  for (const { entry, problem } of items) {
    const key = JSON.stringify([entry.command, entry.args[0]])
    const known = launchers.get(key) ?? { entry, problem, subcommands: new Set() }
    known.subcommands.add(hookSubcommand(entry))
    launchers.set(key, known)
  }
  return [...launchers.values()].flatMap(({ entry, problem, subcommands }) => [
    `  - ${typeof entry.command === 'string' ? `${entry.command} ` : ''}${entry.args[0]} (${[...subcommands].sort().join(', ')})`,
    ...(problem ? [`    ${problem}`] : []),
  ])
}

// Whether `owner`'s own installer can remove its hooks from these settings
// right now: a checkout's removes exactly its entries; a Setup runtime's (any
// version) refuses while anything shaped like ours is not a verified Setup
// runtime's. A dead install has none, and a runtime outside the runtime root
// may be 1.3.2 or older, whose uninstall refuses its own hooks there (#232).
function ownUninstallWorks(owner, sorted) {
  if (owner.kind !== 'checkout' && owner.kind !== 'runtime') return false
  if (!existsSync(join(owner.path, 'scripts', 'install-hooks.sh'))) return false
  return owner.kind === 'checkout' || (sorted.own.length + sorted.unverifiable.length + sorted.others.length === 0
    && sorted.replaceable.every((r) => r.owner.kind === 'runtime'))
}

/** A refusal whose message is complete as written: what is in the way, then the one fix to try first. */
class HookRefusal extends Error {}

/**
 * The refusal for `sorted` (sortHookEntries). What no installer command can
 * clear is named first, to remove by hand, or, when its runtime folder does
 * not verify, to fix in that folder (the verifier says what is wrong).
 * Otherwise the one-step --replace-existing comes first, then each other
 * install's own uninstall that can succeed in this state. `others` lists the
 * look-alikes that block.
 */
function hookRefusal({ settingsPath, sorted, others, installer, uninstall, installerArgs = [] }) {
  const notDone = uninstall ? 'nothing was removed' : 'nothing was written'
  const byHand = [...sorted.unverifiable, ...(uninstall ? others.map((entry) => ({ entry })) : [])]
  if (byHand.length > 0) {
    const fixable = byHand.some((item) => item.problem)
    return new HookRefusal([
      `install-hooks: ${settingsPath} has hooks shaped like Agent Inbox's that this installer cannot attribute to an install:`,
      ...listEntries(byHand),
      ...(fixable ? [
        `They may be another set of Agent Inbox hooks, so ${notDone}.`,
        'To fix a runtime folder that does not verify, delete any file that was added to it (macOS Finder adds .DS_Store files) or reinstall that runtime, then run this installer again.',
        `Or remove them from ${settingsPath} by hand, then run this installer again.`,
      ] : [
        `They may be another set of Agent Inbox hooks, so ${notDone}. Remove them from ${settingsPath} by hand, then run this installer again.`,
      ]),
    ].join('\n'))
  }
  const owners = hookOwners(sorted.replaceable)
  const lines = []
  if (owners.length > 0) {
    lines.push(`install-hooks: ${settingsPath} ${uninstall ? 'also' : 'already'} has Claude hooks from another Agent Inbox install:`)
    lines.push(...owners.map((owner) => `  - ${describeOwner(owner)} (${hookCount(owner.count)})`))
  }
  if (others.length > 0) {
    lines.push(`install-hooks: ${settingsPath} has other tools' hooks that use Agent Inbox's subcommand names; --replace-existing leaves them in place:`)
    lines.push(...listEntries(others.map((entry) => ({ entry }))))
  }
  const live = owners.some((o) => o.kind !== 'dead')
  lines.push(uninstall || !live ? `${notDone[0].toUpperCase()}${notDone.slice(1)}.`
    : sorted.own.length > 0 ? "This install's hooks are there too, so every hook runs twice. Nothing was written."
      : "Adding this install's hooks beside them would run every hook twice, so nothing was written.")
  lines.push(`Recommended: replace every other Agent Inbox set with this install's hooks in one step${uninstall ? ', then run this uninstall again' : ''}:`)
  // #641: the folder a second config folder's run named, so no command acts on the personal file
  const target = shellArgs(installerArgs)
  lines.push(installer ? `  bash ${shellQuote(installer)} --apply --replace-existing${target}` : `  this installer again with --apply --replace-existing${target}`)
  const alternatives = owners.filter((owner) => ownUninstallWorks(owner, sorted))
  if (alternatives.length > 0) {
    lines.push('Or remove them with their own installer first, then run this one again:')
    lines.push(...alternatives.map((owner) => `  bash ${shellQuote(join(owner.path, 'scripts', 'install-hooks.sh'))} --apply --uninstall${target}`))
  }
  return new HookRefusal(lines.join('\n'))
}

function reportReplaced(owners) {
  for (const owner of owners) process.stderr.write(`replacing ${hookCount(owner.count)} of ${describeOwner(owner)}\n`)
}

/**
 * The pure transformation behind the `hooks` CLI subcommand: given the
 * CURRENT settings object, sort its agent-inbox-shaped entries
 * (sortHookEntries, where every verified Setup runtime's are this install's
 * own, and so are those of this install's own runtime folder when it is
 * outside the runtime root) and return the NEW settings object — stripped of
 * our old entries, plus (unless `uninstall`) the fresh block built from
 * `node`/`entry`. Anything else shaped like ours refuses with a HookRefusal
 * unless `force`, as before, except that `replaceExisting` also replaces
 * another Agent Inbox install's hooks and dead ones (telling `onReplace` whose
 * they were) and leaves other tools' look-alikes in place. Never writes
 * anything; the caller decides how (and whether) to persist the result.
 */
export function transformHooksSettings({
  settings,
  node,
  entry,
  runtimeRoot = null,
  force = false,
  uninstall = false,
  migrate = false,
  replaceExisting = false,
  moveOnly = false,
  installer = null,
  settingsPath = 'the settings file',
  onReplace = () => {},
  manifestFileName = DEFAULT_MANIFEST_FILE,
}) {
  const base = isPlainObject(settings) ? settings : {}
  let remove = isCandidateHookEntry
  if (!force) {
    const self = runtimeRoot ? tryCanonicalize(dirname(dirname(entry))) : null
    const isOwn = (_, owner) => owner.kind === 'runtime' || (owner.kind === 'elsewhere' && owner.path === self)
    const sorted = sortHookEntries({ settings: base, isOwn, runtimeRoot, manifestFileName })
    const replace = replaceExisting && !uninstall
    if (sorted.unverifiable.length > 0 || (!replace && sorted.replaceable.length + sorted.others.length > 0)) {
      throw hookRefusal({ settingsPath, sorted, others: replace ? [] : sorted.others, installer, uninstall })
    }

    // Setup's `hooks` target (#206) moves a Setup runtime's set, never adds one.
    if (moveOnly && sorted.own.length === 0) {
      throw new HookRefusal(`install-hooks: ${settingsPath} has no Claude hooks from a Setup runtime to move, so nothing was written.`)
    }
    const removed = new Set([...sorted.own, ...(replace ? sorted.replaceable.map((r) => r.entry) : [])])
    if (replace) onReplace(hookOwners(sorted.replaceable))
    remove = (hook) => removed.has(hook)
  }

  const stripped = stripAgentInboxHookEntries(base, { migrate, remove })
  if (uninstall) return stripped

  return appendHooksBlock(stripped, buildHooksSettingsBlock(node, entry))
}

// ── CLI ─────────────────────────────────────────────────────────────────
// Simple, greppable stdout JSON — no jq required. Bash callers can match
// `"status":"owned"` etc. directly, or pipe through `node -e` for anything
// more structured.

/** A malformed invocation (missing/empty required flag, unknown subcommand) — exits 2, distinct from a runtime/data error (exits 1). */
export class UsageError extends Error {}

function requireString(values, key, command) {
  const value = values[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new UsageError(`${command}: --${key} <value> is required`)
  }
  return value
}

function runClassifyCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'node-bin': { type: 'string' },
      entry: { type: 'string' },
      'runtime-root': { type: 'string' },
      'manifest-file': { type: 'string' },
    },
  })
  const nodeBin = requireString(values, 'node-bin', 'classify')
  const entry = requireString(values, 'entry', 'classify')
  const runtimeRoot = requireString(values, 'runtime-root', 'classify')
  const result = classifyRuntimeConfig({
    nodeBinPath: resolve(nodeBin),
    entryPath: resolve(entry),
    runtimeRoot: resolve(runtimeRoot),
    manifestFileName: values['manifest-file'] ?? DEFAULT_MANIFEST_FILE,
  })
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

/**
 * `references` — the installer's prune/rollback safety gate: is
 * `--runtime-id` still used by a host config (scanRuntimeReferences)?
 *
 *   runtime-config.mjs references --runtime-root <abs> --runtime-id <id>
 *     [--home <dir>] [--file <path> ...] [--manifest-file <name>] [--status]
 *
 * `--home` reads every host config Setup knows (referenceFiles) under that
 * directory, and the mesh agents' start profiles and shims (#695, in
 * meshDirsOf), and expands `~/` paths against it; each `--file` adds one more.
 * stdout: `{status, runtimeId, matches, files}` JSON — always, on success.
 *   `matches` names each file that uses it ({file, label}), never what is in
 *   it. With `--status`, only the status word: what install-agents.sh reads.
 * exit 0: always, for any combination of missing/valid/invalid input files;
 *   `status` (not the exit code) carries the referenced/unreferenced/unknown
 *   verdict, exactly like `classify`'s status field.
 * exit 2: a required flag is missing/empty (no --runtime-root, --runtime-id,
 *   or neither --home nor a --file).
 */
function runReferencesCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'runtime-root': { type: 'string' },
      'runtime-id': { type: 'string' },
      home: { type: 'string' },
      file: { type: 'string', multiple: true },
      'manifest-file': { type: 'string' },
      status: { type: 'boolean' },
    },
  })
  const runtimeRoot = resolve(requireString(values, 'runtime-root', 'references'))
  const runtimeId = requireString(values, 'runtime-id', 'references')
  const home = values.home ? resolve(values.home) : null
  const files = [...(home ? referenceFiles(home) : []), ...(values.file ?? []).map((f) => resolve(f))]
  if (files.length === 0) {
    throw new UsageError('references: --home <dir> or at least one --file <path> is required')
  }
  const result = classifyRuntimeReference({ runtimeRoot, runtimeId, files, home, meshDirs: home ? meshDirsOf(home) : [], env: home ? process.env : null })
  process.stdout.write(values.status ? `${result.status}\n` : `${JSON.stringify(result)}\n`)
}

/**
 * `unused` — Setup's prune gate (issue #294): every runtime under
 * --runtime-root, and whether anything still uses it (findUnusedRuntimes).
 * Read-only: no write, no lock, no trash cleanup.
 *
 *   runtime-config.mjs unused --runtime-root <abs> --home <abs>
 *     [--current <runtimeId>] [--runtime-id <runtimeId>] [--manifest-file <name>]
 *
 * --current is the runtime the caller runs from, always kept; --runtime-id
 * checks that one runtime alone, as prune-runtimes.sh does again just before
 * it removes one.
 * stdout: {status, reason?, runtimes: [{runtimeId, version, verdict, usedBy, pids}]}
 * exit 0: always, whatever the verdicts; `status` carries 'unknown'.
 * exit 2: a required flag is missing/empty, or a path is not absolute.
 */
function runUnusedCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'runtime-root': { type: 'string' },
      home: { type: 'string' },
      current: { type: 'string' },
      'runtime-id': { type: 'string' },
      'manifest-file': { type: 'string' },
    },
  })
  const runtimeRoot = requireString(values, 'runtime-root', 'unused')
  const home = requireString(values, 'home', 'unused')
  if (!isAbsolute(runtimeRoot) || !isAbsolute(home)) {
    throw new UsageError('unused: --runtime-root and --home must be absolute paths')
  }
  const result = findUnusedRuntimes({
    runtimeRoot,
    home,
    current: values.current ?? null,
    only: values['runtime-id'] ?? null,
    manifestFileName: values['manifest-file'] ?? DEFAULT_MANIFEST_FILE,
  })
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

/**
 * `pins` — the running drivers pinned to runtimes under --runtime-root (#412):
 * what install-agents.sh --uninstall consults before it changes anything.
 * Read-only.
 *
 *   runtime-config.mjs pins --runtime-root <abs>
 *
 * stdout: {status:'ok', live:[{runtimeId, launchId, pid}], stale:<count>}
 *   or {status:'unknown', reason}.
 * exit 0: always, whatever the answer; 2: a missing or relative --runtime-root.
 */
function runPinsCmd(argv) {
  const { values } = parseArgs({ args: argv, options: { 'runtime-root': { type: 'string' } } })
  const runtimeRoot = requireString(values, 'runtime-root', 'pins')
  if (!isAbsolute(runtimeRoot)) throw new UsageError('pins: --runtime-root must be an absolute path')
  const pins = runtimePins({ runtimeRoot })
  const result = pins.status === 'ok'
    ? {
        status: 'ok',
        live: [...pins.live].flatMap(([runtimeId, list]) => list.map(({ launchId, pid }) => ({ runtimeId, launchId, pid }))),
        stale: pins.stale.length,
      }
    : pins
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

/**
 * `sweep-pins` — removes stale pins (sweepStalePins): what each prune runs
 * under the setup lock before it decides anything.
 *
 *   runtime-config.mjs sweep-pins --runtime-root <abs>
 *
 * stdout: {status, removed, reason?}. exit 0: always; 2: usage.
 */
function runSweepPinsCmd(argv) {
  const { values } = parseArgs({ args: argv, options: { 'runtime-root': { type: 'string' } } })
  const runtimeRoot = requireString(values, 'runtime-root', 'sweep-pins')
  if (!isAbsolute(runtimeRoot)) throw new UsageError('sweep-pins: --runtime-root must be an absolute path')
  process.stdout.write(`${JSON.stringify(sweepStalePins({ runtimeRoot }))}\n`)
}

/**
 * `registration` — the install/upgrade/uninstall safety gate for a host's
 * MCP server registration:
 *
 *   runtime-config.mjs registration --file <host-config> --runtime-root <abs>
 *     [--server agent-inbox] [--host opencode] [--manifest-file <name>]
 *
 * --host opencode reads the file as opencode's JSONC (see classifyRuntimeRegistration);
 * without it the file is Claude/Copilot-style JSON.
 *
 * stdout: `{status, server, node?, entry?, ...}` JSON — always, on success.
 *   status is one of absent|owned|custom|split|unknown (see
 *   classifyRuntimeRegistration() above for the exact precedence rules).
 * exit 0: always, for any file/registration state — the verdict rides in
 *   `status`, never the exit code.
 * exit 2: a required flag is missing/empty (no --file or --runtime-root).
 */
function runRegistrationCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string' },
      'runtime-root': { type: 'string' },
      server: { type: 'string' },
      host: { type: 'string' },
      'manifest-file': { type: 'string' },
    },
  })
  const filePath = resolve(requireString(values, 'file', 'registration'))
  const runtimeRoot = resolve(requireString(values, 'runtime-root', 'registration'))
  if (values.host !== undefined && values.host !== 'opencode') {
    throw new UsageError('registration: --host must be opencode, or omitted for Claude/Copilot-style JSON')
  }
  const result = classifyRuntimeRegistration({
    filePath,
    runtimeRoot,
    server: values.server ?? 'agent-inbox',
    host: values.host ?? null,
    manifestFileName: values['manifest-file'] ?? DEFAULT_MANIFEST_FILE,
  })
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

function runMergeJsonCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string' },
      patch: { type: 'string' },
      'no-create': { type: 'boolean' },
    },
  })
  const file = requireString(values, 'file', 'merge-json')
  const patchJson = requireString(values, 'patch', 'merge-json')
  let patch
  try {
    patch = JSON.parse(patchJson)
  } catch (err) {
    throw new UsageError(`merge-json: --patch is not valid JSON (${err.message})`)
  }
  const merged = mergeJsonAtomic({
    filePath: resolve(file),
    patch,
    createIfMissing: !values['no-create'],
  })
  process.stdout.write(`${JSON.stringify(merged, null, 2)}\n`)
}

/**
 * `hooks` — the packaged hook-settings transformation, callable from Bash
 * with no jq. Reads --settings (defaulting to `{}` if the file does not
 * exist), computes the merged/uninstalled result, and prints the fully
 * formatted JSON to stdout. It deliberately never writes --settings itself:
 * the caller (an installer script) owns backup + atomic write, exactly as
 * install-hooks.sh's own --apply step already does with its jq output — this
 * command only replaces the jq computation, not the write path.
 *
 *   runtime-config.mjs hooks --settings <path> --entry <abs>
 *     [--node <abs>]         required unless --uninstall
 *     [--runtime-root <abs>] enables ownership verification of any EXISTING
 *                            agent-inbox-shaped hook entries (ownership is
 *                            'unknown', and thus gated, without it)
 *     [--force]              replace/remove existing entries even when their
 *                            ownership is not provably ours
 *     [--uninstall]          strip agent-inbox entries instead of installing
 *     [--migrate]            also strip the two legacy hand-written .sh Stop
 *                            hooks (agent-inbox-pending.sh / agent-inbox-watch.sh)
 *     [--replace-existing]   also replace another Agent Inbox install's hooks
 *                            and dead ones, leaving other tools' look-alikes
 *                            in place (issue #218); not with --uninstall
 *     [--move-only]          Setup's move (#206): exit 1 and print nothing
 *                            unless a Setup runtime's hooks are there to
 *                            replace; not with --uninstall or --force
 *     [--installer <abs>]    the install-hooks.sh a refusal tells the human to re-run
 *     [--manifest-file <name>]
 *
 * stdout: the fully formatted (2-space, trailing-newline) merged settings
 *   JSON on success. Nothing else is ever written to stdout.
 * exit 0: success (including a --uninstall or fresh-install no-op).
 * exit 1: --settings exists but cannot be read or is not valid JSON (stderr
 *   names the file and which, never what is in it), OR existing agent-inbox-
 *   shaped entries are neither a verified Setup runtime's nor this runtime
 *   folder's own, and neither --force nor (when installing, and only for what
 *   sortHookEntries calls replaceable or another tool's) --replace-existing
 *   was given. stderr names what is in the way and the one fix to try first.
 * exit 2: a required flag is missing/empty, or the subcommand is unknown.
 */
function runHooksCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      settings: { type: 'string' },
      node: { type: 'string' },
      entry: { type: 'string' },
      'runtime-root': { type: 'string' },
      'manifest-file': { type: 'string' },
      force: { type: 'boolean' },
      uninstall: { type: 'boolean' },
      migrate: { type: 'boolean' },
      'replace-existing': { type: 'boolean' },
      'move-only': { type: 'boolean' },
      installer: { type: 'string' },
    },
  })

  const settingsPath = resolve(requireString(values, 'settings', 'hooks'))
  const entry = resolve(requireString(values, 'entry', 'hooks'))
  const node = values.uninstall ? (values.node ? resolve(values.node) : null) : resolve(requireString(values, 'node', 'hooks'))
  const runtimeRoot = values['runtime-root'] ? resolve(values['runtime-root']) : null
  if (values.uninstall && values['replace-existing']) {
    throw new UsageError('hooks: --replace-existing installs one set in place of every other; it cannot be combined with --uninstall')
  }
  if (values['move-only'] && (values.uninstall || values.force)) {
    throw new UsageError('hooks: --move-only moves a Setup runtime\'s set; it cannot be combined with --uninstall or --force')
  }

  const result = transformHooksSettings({
    settings: readConfigFile(settingsPath),
    node,
    entry,
    runtimeRoot,
    force: !!values.force,
    uninstall: !!values.uninstall,
    migrate: !!values.migrate,
    replaceExisting: !!values['replace-existing'],
    moveOnly: !!values['move-only'],
    installer: values.installer ?? null,
    settingsPath,
    onReplace: reportReplaced,
    manifestFileName: values['manifest-file'] ?? DEFAULT_MANIFEST_FILE,
  })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

/**
 * `foreign-hooks` — a source checkout's guard against adding a second hook
 * set (issue #218). install-hooks.sh merges in checkout mode with jq; this
 * sorts every agent-inbox-shaped entry in --settings by sortHookEntries, with
 * entries running --entry as this install's own.
 *
 *   runtime-config.mjs foreign-hooks --settings <path> --entry <this install's entry>
 *     --runtime-root <abs> [--installer <abs>] [--replace-existing] [--manifest-file <name>]
 *     [--installer-args <JSON array of strings>]  appended to every command a
 *                            refusal prints (#641: --claude-config-dir <dir> ...)
 *
 * stdout: a JSON array of the entries --replace-existing removes, each
 *   {command, args, owner: {kind, path, runtimeId?, version?}}, where kind is
 *   runtime, elsewhere (a verified runtime outside the runtime root), checkout
 *   or dead; [] when none.
 * exit 0: nothing stands in the way; another tool's look-alike never does.
 * exit 1: another Agent Inbox install's hooks, or dead ones, are there and
 *   --replace-existing was not given; an entry runs but cannot be verified
 *   (flag or not); or --settings cannot be read or is not valid JSON. stderr
 *   names what is in the way and the one fix to try first.
 * exit 2: a required flag is missing/empty.
 */
function runForeignHooksCmd(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      settings: { type: 'string' },
      entry: { type: 'string' },
      'runtime-root': { type: 'string' },
      installer: { type: 'string' },
      'replace-existing': { type: 'boolean' },
      'manifest-file': { type: 'string' },
      'installer-args': { type: 'string' },
    },
  })
  const settingsPath = resolve(requireString(values, 'settings', 'foreign-hooks'))
  let installerArgs = []
  if (values['installer-args'] !== undefined) {
    try {
      installerArgs = JSON.parse(values['installer-args'])
    } catch {
      installerArgs = null
    }
    if (!Array.isArray(installerArgs) || !installerArgs.every((arg) => typeof arg === 'string')) {
      throw new UsageError('foreign-hooks: --installer-args must be a JSON array of strings')
    }
  }
  const selfEntry = requireString(values, 'entry', 'foreign-hooks')
  const runtimeRoot = resolve(requireString(values, 'runtime-root', 'foreign-hooks'))
  const replace = !!values['replace-existing']

  const sorted = sortHookEntries({
    settings: readConfigFile(settingsPath),
    isOwn: (hook) => hook.args[0] === selfEntry,
    runtimeRoot,
    manifestFileName: values['manifest-file'] ?? DEFAULT_MANIFEST_FILE,
  })
  if (sorted.unverifiable.length > 0 || (!replace && sorted.replaceable.length > 0)) {
    throw hookRefusal({ settingsPath, sorted, others: [], installer: values.installer ?? null, uninstall: false, installerArgs })
  }
  const removed = replace ? sorted.replaceable : []
  reportReplaced(hookOwners(removed))
  process.stdout.write(`${JSON.stringify(removed.map(({ entry, owner }) => ({ command: entry.command, args: entry.args, owner })))}\n`)
}

function main(argv) {
  const [command, ...rest] = argv
  try {
    switch (command) {
      case 'classify': runClassifyCmd(rest); break
      case 'references': runReferencesCmd(rest); break
      case 'unused': runUnusedCmd(rest); break
      case 'pins': runPinsCmd(rest); break
      case 'sweep-pins': runSweepPinsCmd(rest); break
      case 'registration': runRegistrationCmd(rest); break
      case 'merge-json': runMergeJsonCmd(rest); break
      case 'hooks': runHooksCmd(rest); break
      case 'foreign-hooks': runForeignHooksCmd(rest); break
      default:
        throw new UsageError('usage: runtime-config.mjs <classify|references|unused|pins|sweep-pins|registration|merge-json|hooks|foreign-hooks> [flags]')
    }
  } catch (err) {
    process.stderr.write(err instanceof HookRefusal ? `${err.message}\n` : `runtime-config: ${err.message}\n`)
    process.exitCode = err instanceof UsageError ? 2 : 1
  }
}

// See runtime-payload.mjs's isMainModule() doc comment: a naive
// fileURLToPath(import.meta.url) === resolve(process.argv[1]) breaks
// whenever only one side has been canonicalized through a symlinked
// ancestor directory (e.g. macOS's /var -> /private/var, under which every
// staged/installed runtime and os.tmpdir() live) — this helper compares
// realpathSync()-canonicalized paths on both sides instead.
const isMain = isMainModule(import.meta.url)
if (isMain) {
  main(process.argv.slice(2))
}
