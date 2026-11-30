// The mesh.json reading rule for packages/mesh (#483, unslop design §4.2). The
// package cannot import the app's src/mesh-config.ts, so this carries the same
// rule and the shared cases in test/fixtures/mesh-json/ hold both to the same
// verdicts: a regular file (never a symlink) of at most 64 KiB holding a JSON
// object whose `schema` is 1. Anything else is off; a newer schema is never on.
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { checkBaseUrl } from './backend.js'
import type { KeySource } from './key-source.js'

const MESH_SCHEMA = 1
const MESH_FILE_MAX = 64 * 1024

/** An absolute AGENT_INBOX_MESH_DIR, else the folder of AGENT_INBOX_DB, else ~/.agent-inbox. */
export function meshDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const configured = env['AGENT_INBOX_MESH_DIR']
  if (configured && isAbsolute(configured)) return configured
  const db = env['AGENT_INBOX_DB']
  if (db) return dirname(resolve(db))
  return join(home, '.agent-inbox')
}

export const meshFile = (dir: string): string => join(dir, 'mesh.json')

type Reason = 'not-json' | 'not-object' | 'no-schema' | 'newer-schema' | 'too-large' | 'not-regular' | 'unreadable'
export type MeshRead =
  | { kind: 'missing' }
  | { kind: 'refused'; reason: Reason }
  | { kind: 'present'; doc: { schema: number; [key: string]: unknown } }

export function readMesh(file: string): MeshRead {
  let text: string
  try {
    if (!lstatSync(file).isFile()) return { kind: 'refused', reason: 'not-regular' }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) return { kind: 'refused', reason: 'not-regular' }
      if (stat.size > MESH_FILE_MAX) return { kind: 'refused', reason: 'too-large' }
      text = readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'refused', reason: code === 'ELOOP' ? 'not-regular' : 'unreadable' }
  }
  if (text.length > MESH_FILE_MAX) return { kind: 'refused', reason: 'too-large' }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: 'refused', reason: 'not-json' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'refused', reason: 'not-object' }
  const schema = (value as { schema?: unknown }).schema
  if (!Number.isSafeInteger(schema) || (schema as number) < 1) return { kind: 'refused', reason: 'no-schema' }
  if ((schema as number) > MESH_SCHEMA) return { kind: 'refused', reason: 'newer-schema' }
  return { kind: 'present', doc: value as { schema: number } }
}

// ── model servers (model servers step 1, D1) ─────────────────────────────────
// `<mesh dir>/mesh/servers.json`, by the rule src/mesh-config.ts's readServers applies (the cases in
// test/fixtures/servers-json/ hold both to the same verdicts): a regular file this user owns with
// no group or other bits, at most 64 KiB, `{ "schema": 1, "servers": { "<name>": { "baseUrl",
// "apiKey"? } or { "kind": "claude-code" | "copilot" } } }` with nothing else, at most 32 servers.
// Refused whole on any broken rule.

const SERVERS_SCHEMA = 1
const SERVERS_FILE_MAX = 64 * 1024
const SERVERS_MAX = 32
export const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const PRINTABLE = /^[^\x00-\x1f\x7f]{0,4096}$/

/** The kinds of model server that run a program on this Mac: no address, no key. */
export const SERVER_KINDS = ['claude-code', 'copilot'] as const
export type ServerKindName = (typeof SERVER_KINDS)[number]
/** A model server: an address with an optional key source, or a kind (Claude Code or Copilot on this Mac). */
export type ServerEntry = { baseUrl: string; apiKey?: KeySource } | { [K in ServerKindName]: { kind: K } }[ServerKindName]
export type ServersReason = 'not-regular' | 'not-private' | 'too-large' | 'unreadable' | 'not-json' | 'not-object' | 'no-schema' | 'newer-schema'
  | 'unknown-key' | 'no-servers' | 'too-many' | 'bad-name' | 'bad-entry' | 'bad-kind' | 'bad-base-url' | 'bad-api-key'

/** A server's kind by its value: 'address' for a server at an address. */
export const kindOf = (entry: ServerEntry): ServerKindName | 'address' => ('kind' in entry ? entry.kind : 'address')

/** The models of a Claude Code server, as `--model` names them. */
export const CLAUDE_MODELS: readonly string[] = ['haiku', 'sonnet', 'opus']
/** A plain model name: the rule for an address server's model and a Copilot server's. */
export const MODEL_NAME = /^[A-Za-z0-9._:/-]{1,64}$/
/**
 * Whether `model` is one a server of `kind` takes: haiku, sonnet or opus for Claude Code, else a plain
 * name, which for Copilot (it reaches `--model`) never starts with "-".
 */
export const modelFits = (kind: ServerKindName | 'address', model: unknown): model is string =>
  typeof model === 'string' && (kind === 'claude-code' ? CLAUDE_MODELS.includes(model) : MODEL_NAME.test(model) && !(kind === 'copilot' && model.startsWith('-')))
/** The words for a Copilot model name refused because it starts with "-" (one that reads as a switch). */
export const COPILOT_MODEL_RULE = 'a Copilot model name is 1 to 64 letters, digits, ".", "_", ":", "/" or "-", and does not start with "-"'
export type ServersRead =
  | { kind: 'missing' }
  | { kind: 'refused'; reason: ServersReason }
  | { kind: 'present'; servers: Record<string, ServerEntry> }

const baseUrlOk = (raw: unknown): boolean => {
  if (typeof raw !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(raw)) return false
  try {
    checkBaseUrl(raw)
    return true
  } catch {
    return false
  }
}

function isKeySource(value: unknown): value is KeySource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 1) return false
  const v = (value as Record<string, unknown>)[keys[0]!]
  if (keys[0] === 'file') return typeof v === 'string' && PRINTABLE.test(v) && (v.startsWith('/') || v.startsWith('~/'))
  if (keys[0] === 'env') return typeof v === 'string' && ENV_NAME.test(v)
  if (keys[0] === 'command') {
    return Array.isArray(v) && v.length >= 1 && v.length <= 64 && v.every((s) => typeof s === 'string' && PRINTABLE.test(s)) && (v[0] as string).startsWith('/')
  }
  return false
}

function parseServers(text: string): ServersRead {
  if (text.length > SERVERS_FILE_MAX) return { kind: 'refused', reason: 'too-large' }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: 'refused', reason: 'not-json' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'refused', reason: 'not-object' }
  const doc = value as Record<string, unknown>
  const schema = doc['schema']
  if (!Number.isSafeInteger(schema) || (schema as number) < 1) return { kind: 'refused', reason: 'no-schema' }
  if ((schema as number) > SERVERS_SCHEMA) return { kind: 'refused', reason: 'newer-schema' }
  if (Object.keys(doc).some((key) => key !== 'schema' && key !== 'servers')) return { kind: 'refused', reason: 'unknown-key' }
  const list = doc['servers']
  if (!list || typeof list !== 'object' || Array.isArray(list)) return { kind: 'refused', reason: 'no-servers' }
  const entries = Object.entries(list as Record<string, unknown>)
  if (entries.length > SERVERS_MAX) return { kind: 'refused', reason: 'too-many' }
  const servers: Record<string, ServerEntry> = {}
  for (const [name, entry] of entries) {
    if (!SERVER_NAME.test(name)) return { kind: 'refused', reason: 'bad-name' }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { kind: 'refused', reason: 'bad-entry' }
    const e = entry as Record<string, unknown>
    if (Object.keys(e).some((key) => key !== 'baseUrl' && key !== 'apiKey' && key !== 'kind')) return { kind: 'refused', reason: 'unknown-key' }
    if (Object.hasOwn(e, 'kind')) {
      const kind = SERVER_KINDS.find((known) => known === e['kind'])
      if (kind === undefined || Object.hasOwn(e, 'baseUrl') || Object.hasOwn(e, 'apiKey')) return { kind: 'refused', reason: 'bad-kind' }
      servers[name] = { kind }
      continue
    }
    if (!baseUrlOk(e['baseUrl'])) return { kind: 'refused', reason: 'bad-base-url' }
    if (Object.hasOwn(e, 'apiKey') && !isKeySource(e['apiKey'])) return { kind: 'refused', reason: 'bad-api-key' }
    servers[name] = { baseUrl: e['baseUrl'] as string, ...(Object.hasOwn(e, 'apiKey') ? { apiKey: e['apiKey'] as KeySource } : {}) }
  }
  return { kind: 'present', servers }
}

export function readServers(dir: string): ServersRead {
  const file = join(dir, 'mesh', 'servers.json')
  let text: string
  try {
    if (!lstatSync(file).isFile()) return { kind: 'refused', reason: 'not-regular' }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) return { kind: 'refused', reason: 'not-regular' }
      if ((process.getuid && stat.uid !== process.getuid()) || stat.mode & 0o077) return { kind: 'refused', reason: 'not-private' }
      if (stat.size > SERVERS_FILE_MAX) return { kind: 'refused', reason: 'too-large' }
      text = readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'refused', reason: code === 'ELOOP' ? 'not-regular' : 'unreadable' }
  }
  return parseServers(text)
}

/** The places findClaude and findCopilot look after PATH that are not in home: a test passes [] for them. */
const CLAUDE_SYSTEM_PATHS = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude']
export const COPILOT_SYSTEM_PATHS: readonly string[] = ['/opt/homebrew/bin/copilot', '/usr/local/bin/copilot']
/** The folders in home each program is looked for in, after the fixed places. */
const CLAUDE_HOME_PATHS = ['.local/bin', '.claude/local', '.npm-global/bin']
export const COPILOT_HOME_PATHS: readonly string[] = ['.local/bin', '.npm-global/bin']

/**
 * The claude program (Claude Code as a model server, D4; the same rule as src/mesh-config.ts's, held by the shared cases in test/fixtures/claude-finder/): the first candidate that is a regular
 * file the user may execute, among `<dir>/claude` for each absolute folder on `env.PATH`, then
 * `fixed`, then `~/.local/bin`, `~/.claude/local` and `~/.npm-global/bin` (only when `home` is
 * absolute). Its real path is
 * returned (the usual install is a link) when it is owned by this user or root and neither group
 * nor others may write it; the first candidate found decides, so an untrusted one gives undefined
 * rather than a later one. The path is never printed, logged or put in any output.
 */
export const findClaude = (env: NodeJS.ProcessEnv, home: string, fixed: readonly string[] = CLAUDE_SYSTEM_PATHS): string | undefined => findProgram('claude', env, home, fixed, CLAUDE_HOME_PATHS)

/**
 * The copilot program (Copilot as a model server), by findClaude's rule: PATH, then `fixed`, then
 * `~/.local/bin` and `~/.npm-global/bin` (not `~/.claude/local`, which is Claude Code's own).
 */
export const findCopilot = (env: NodeJS.ProcessEnv, home: string, fixed: readonly string[] = COPILOT_SYSTEM_PATHS): string | undefined => findProgram('copilot', env, home, fixed, COPILOT_HOME_PATHS)

/** The first line npm gives a Node program such as copilot's loader (npm-loader.js). */
const ENV_NODE = '#!/usr/bin/env node'
/**
 * How to start a program findCopilot found: when its file starts with `#!/usr/bin/env node`, with this
 * process's own Node and the script as its first argument, so no `node` the child's PATH finds runs
 * in place of the program that was checked; any other program directly.
 */
export function launchOf(program: string): { command: string; args: string[] } {
  let head = ''
  let fd: number | undefined
  try {
    fd = openSync(program, constants.O_RDONLY | constants.O_NONBLOCK)
    const buffer = Buffer.alloc(64)
    head = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString('latin1')
  } catch {
    // unreadable: started directly, and the start says why it cannot run
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* closed */ }
  }
  return head.split('\n')[0]!.replace(/\r$/, '') === ENV_NODE ? { command: process.execPath, args: [program] } : { command: program, args: [] }
}

function findProgram(name: string, env: NodeJS.ProcessEnv, home: string, fixed: readonly string[], inHomeFolders: readonly string[]): string | undefined {
  const fromPath = (env['PATH'] ?? '').split(':').filter((dir) => dir && isAbsolute(dir)).map((dir) => join(dir, name))
  // an empty or relative home would make relative candidates, found from whatever folder this runs in
  const inHome = isAbsolute(home) ? inHomeFolders.map((rel) => join(home, rel, name)) : []
  for (const candidate of [...fromPath, ...fixed, ...inHome]) {
    let real: string
    try {
      accessSync(candidate, constants.X_OK)
      real = realpathSync(candidate)
      if (!statSync(real).isFile()) continue
    } catch {
      continue
    }
    try {
      const info = statSync(real)
      const uid = process.getuid?.() ?? -1
      return (info.uid === uid || info.uid === 0) && (info.mode & 0o022) === 0 ? real : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}
