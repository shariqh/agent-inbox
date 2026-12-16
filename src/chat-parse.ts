// VIEWER PROCESS ONLY (#586). Pure parsers for the chat index: strings in, plain
// values out. No import, no clock, no process, no disk, so every rule here tests
// on a string, and the stdio MCP server can never reach it by accident.
//
// Privacy rule: a record is parsed, the few named fields are copied and the
// record is dropped. Nothing here keeps message text. The only free text that
// leaves is a title a tool chose (Claude's ai-title and custom-title) or the
// user typed. A Copilot chat's name is the opening of its first prompt unless the
// user named it, so the opening line of it (at most 120 characters) is the only
// prompt text the index ever returns.

export type ChatTool = 'claude' | 'copilot'
/** Why a chat is hidden from the default list. A chat can have several. */
export type ChatHiddenReason = 'temp' | 'non-interactive' | 'empty' | 'folder-gone'

export interface ChatPr { number: number; repo: string; url: string }

export interface ClaudeMeta {
  cwd: string | null
  branch: string | null
  createdAt: string | null
  lastActiveAt: string | null
  entrypoint: string | null
  title: string | null
  pr: ChatPr | null
}

export interface CopilotMeta {
  id: string
  cwd: string | null
  gitRoot: string | null
  branch: string | null
  /** `owner/name` */
  repository: string | null
  /** Copilot's `name`, cut to its first line (see cleanCopilotName); null when it has none. */
  title: string | null
  /** true when `title` is Copilot's automatic name (the start of the first prompt), false for one the user typed or no title */
  titleAuto: boolean
  createdAt: string | null
  updatedAt: string | null
  clientName: string | null
}

export const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export function isChatId(s: string): boolean {
  return CHAT_ID.test(s)
}

// kill(0) and kill(-1) signal whole groups and pid 1 is always alive, so a pid
// outside 2..2^31-1 is never a session.
const MAX_PID = 2 ** 31 - 1
function pidOf(digits: string | undefined): number | null {
  if (digits === undefined) return null
  const n = Number(digits)
  return Number.isInteger(n) && n >= 2 && n <= MAX_PID ? n : null
}
/** `inuse.<pid>.lock` */
export function lockPid(name: string): number | null {
  return pidOf(/^inuse\.(\d{1,10})\.lock$/.exec(name)?.[1])
}
// A lock or a session file written a moment before the boot time we compute still belongs to this boot.
export const BOOT_SLACK_MS = 5000
/**
 * Whether one `inuse.<pid>.lock` is a holder: written since boot and its pid alive. The index and the driver's
 * one-folder re-check (`chatHolder`) share this one rule. The index adds its own newest-lock-per-pid rule on top.
 */
export function lockHeld(pid: number, mtimeMs: number, bootMs: number, alive: (pid: number) => boolean): boolean {
  return mtimeMs >= bootMs - BOOT_SLACK_MS && alive(pid)
}
/** `<pid>.json` (Claude's `<pid>.<hex>.key` files do not match) */
export function sessionFilePid(name: string): number | null {
  return pidOf(/^(\d{1,10})\.json$/.exec(name)?.[1])
}

// ── strings from other people's files ───────────────────────────────────────

const MAX_TITLE = 200
const MAX_PATH = 4096
// C0, DEL, C1, and the bidi / line-separator controls that can reorder or hide text
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u{61c}\u{200e}\u{200f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu

/** One line, no control characters, at most 200 characters; null when nothing is left. */
export function cleanTitle(s: unknown): string | null {
  if (typeof s !== 'string') return null
  // whitespace controls become one space; every other control is dropped
  const one = s.slice(0, MAX_TITLE * 10).replace(/[\t\n\r\u{2028}\u{2029}]+/gu, ' ').replace(CONTROLS, '').replace(/ {2,}/g, ' ').trim()
  if (!one) return null
  const chars = Array.from(one)
  return chars.length > MAX_TITLE ? chars.slice(0, MAX_TITLE).join('') : one
}

const MAX_COPILOT_TITLE = 120
// zero-width characters and the byte order mark hide text just as bidi controls do
const ZERO_WIDTH = /[\u{200b}-\u{200d}\u{2060}\u{feff}]/gu

/**
 * Copilot's chat name as a title: its first non-empty line, whitespace collapsed, control, bidi and
 * zero-width characters removed, at most 120 characters with a trailing ellipsis when cut. Null when
 * nothing is left. Only this line of a name is ever kept (docs/architecture/chats.md).
 */
export function cleanCopilotName(s: unknown): string | null {
  if (typeof s !== 'string') return null
  // a name can run to the size of workspace.yaml; the opening is all that is read
  let head = s.slice(0, 10_000)
  if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1) // the slice must not leave half a surrogate pair
  for (const raw of head.split(/\r\n|[\n\r\u{2028}\u{2029}]/u)) {
    const line = raw.replace(ZERO_WIDTH, '').replace(/\s+/gu, ' ').replace(CONTROLS, '').replace(/ {2,}/g, ' ').trim()
    if (!line) continue
    const chars = Array.from(line)
    return chars.length > MAX_COPILOT_TITLE ? `${chars.slice(0, MAX_COPILOT_TITLE - 1).join('').trimEnd()}\u2026` : line
  }
  return null
}

/** An absolute POSIX path with no control character. The index is POSIX-only for now (docs/architecture/chats.md). */
export function cleanPath(s: unknown): string | null {
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_PATH || !s.startsWith('/')) return null
  return s.search(CONTROLS) === -1 ? s : null
}

const TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
export function isTempFolder(path: string): boolean {
  return TEMP_ROOTS.some((root) => path === root || path.startsWith(`${root}/`))
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
function stamp(v: unknown): string | null {
  return typeof v === 'string' && STAMP.test(v) && Number.isFinite(Date.parse(v)) ? v : null
}

const SLUG = /^[\w.-]+\/[\w.-]+$/
function slug(v: unknown): string | null {
  return typeof v === 'string' && SLUG.test(v) ? v : null
}

function branchName(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= 255 && v.search(CONTROLS) === -1 ? v : null
}

// ── a strict YAML subset (Copilot's workspace.yaml) ─────────────────────────

// Not one regex over the whole line: a lazy value between two runs of blanks backtracks cubically on a
// line like `key:` + many blanks + a lone \r, and the viewer reads these files on its request path.
const KEY_PREFIX = /^([A-Za-z_][\w-]*):/
const LINE_BREAK = /[\n\r\u2028\u2029]/

/** `key`, then a blank-led value (trimmed of blanks) or nothing; null for any other line. Linear in the line. */
function keyLine(line: string): [string, string | undefined] | null {
  const m = KEY_PREFIX.exec(line)
  if (!m) return null
  const rest = line.slice(m[0].length)
  if (rest === '') return [m[1]!, undefined]
  if (rest[0] !== ' ' && rest[0] !== '\t') return null
  // `.` never crossed a line break in the old pattern, so a stray \r still leaves the line unread
  if (LINE_BREAK.test(rest)) return null
  let a = 0
  let b = rest.length
  while (a < b && (rest[a] === ' ' || rest[a] === '\t')) a++
  while (b > a && (rest[b - 1] === ' ' || rest[b - 1] === '\t')) b--
  return [m[1]!, a === b ? undefined : rest.slice(a, b)]
}
const BLOCK = /^([|>])(-?)$/

function singleQuoted(v: string): string | null {
  if (v.length < 2 || !v.endsWith("'")) return null
  const inner = v.slice(1, -1).replace(/''/g, '\0')
  // a quote left over once the '' escapes are out means the scalar ended early
  return inner.includes("'") ? null : inner.replace(/\0/g, "'")
}

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', n: '\n', t: '\t', '/': '/' }
function doubleQuoted(v: string): string | null {
  if (v.length < 2 || !v.endsWith('"')) return null
  const inner = v.slice(1, -1)
  let out = ''
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch === '"') return null
    if (ch !== '\\') { out += ch; continue }
    const mapped = ESCAPES[inner[++i] ?? '']
    if (mapped === undefined) return null
    out += mapped
  }
  return out
}

function plain(v: string): string | null {
  if (/^[\[\]{}&*!%@`|>#:?'",-]/.test(v) && !/^-[^\s]/.test(v)) return null
  const cut = v.search(/\s#/)
  const text = (cut === -1 ? v : v.slice(0, cut)).trimEnd()
  return text && !/:(\s|$)/.test(text) ? text : null
}

/**
 * Top-level `key: value` lines at column 0, for the named keys only. A value is a
 * plain, 'single' or "double" scalar, or a `|`, `|-`, `>`, `>-` block. Anything
 * else (flow collections, anchors, tags, nested maps, a duplicate key, an
 * unknown escape, an unterminated quote) leaves that key out and the others read.
 */
export function readYamlScalars(text: string, keys: readonly string[]): Map<string, string> {
  const want = new Set(keys)
  const out = new Map<string, string>()
  const seen = new Set<string>()
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = keyLine(lines[i]!)
    if (!m || !want.has(m[0])) continue
    const key = m[0]
    if (seen.has(key)) { out.delete(key); continue }
    seen.add(key)
    const raw = m[1] ?? ''
    const block = BLOCK.exec(raw)
    let value: string | null
    if (raw === '') {
      value = null
    } else if (block) {
      const body: string[] = []
      let j = i + 1
      for (; j < lines.length && (/^[ \t]/.test(lines[j]!) || lines[j]!.trim() === ''); j++) body.push(lines[j]!)
      while (body.length && body[body.length - 1]!.trim() === '') body.pop()
      const indent = Math.min(...body.filter((l) => l.trim() !== '').map((l) => /^[ \t]*/.exec(l)![0].length))
      const rows = body.map((l) => l.slice(Math.min(indent, l.length)).trimEnd())
      value = body.length ? rows.join(block[1] === '|' ? '\n' : ' ') : null
    } else if (raw.startsWith("'")) {
      value = singleQuoted(raw)
    } else if (raw.startsWith('"')) {
      value = doubleQuoted(raw)
    } else {
      value = plain(raw)
    }
    if (value !== null) out.set(key, value)
  }
  return out
}

const WORKSPACE_KEYS = ['id', 'cwd', 'git_root', 'branch', 'repository', 'name', 'user_named', 'client_name', 'created_at', 'updated_at'] as const

/** Copilot's workspace.yaml; null unless it names a valid chat id. */
export function parseWorkspaceYaml(text: string): CopilotMeta | null {
  const y = readYamlScalars(text, WORKSPACE_KEYS)
  const id = y.get('id')
  if (id === undefined || !isChatId(id)) return null
  const client = y.get('client_name')
  // Copilot fills `name` with the start of the first prompt unless the user named the chat (#586): the
  // automatic one is still the chat's display name, so it is the title, marked auto, and cut to one line.
  const title = cleanCopilotName(y.get('name'))
  return {
    id,
    cwd: cleanPath(y.get('cwd')),
    gitRoot: cleanPath(y.get('git_root')),
    branch: branchName(y.get('branch')),
    repository: slug(y.get('repository')),
    title,
    titleAuto: title !== null && y.get('user_named') !== 'true',
    createdAt: stamp(y.get('created_at')),
    updatedAt: stamp(y.get('updated_at')),
    clientName: client !== undefined && /^[\w./-]{1,64}$/.test(client) ? client : null,
  }
}

// ── Claude Code transcripts ─────────────────────────────────────────────────

function prLink(rec: Record<string, unknown>): ChatPr | null {
  const number = rec['prNumber']
  const repo = slug(rec['prRepository'])
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || repo === null) return null
  const url = `https://github.com/${repo}/pull/${number}`
  return rec['prUrl'] === url ? { number, repo, url } : null
}

/**
 * Metadata from the head and tail windows of one transcript. The head's last line
 * is dropped unless the whole file fits in it (it may be cut), and the tail's first
 * line is always dropped (it starts mid-line). `cwd` and `entrypoint` are the first
 * seen, `gitBranch` and the timestamps the last, the title the last custom-title,
 * else the last ai-title, and the PR the last valid pr-link.
 */
export function parseClaudeWindows(head: string, tail: string | null, wholeFile: boolean): ClaudeMeta {
  const headLines = head.split('\n')
  if (!wholeFile) headLines.pop()
  const tailLines = tail === null ? [] : tail.split('\n').slice(1)
  const meta: ClaudeMeta = { cwd: null, branch: null, createdAt: null, lastActiveAt: null, entrypoint: null, title: null, pr: null }
  let aiTitle: string | null = null
  let customTitle: string | null = null
  for (const line of [...headLines, ...tailLines]) {
    if (!line.startsWith('{')) continue
    let rec: unknown
    try { rec = JSON.parse(line) } catch { continue }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) continue
    const r = rec as Record<string, unknown>
    meta.cwd ??= cleanPath(r['cwd'])
    meta.branch = branchName(r['gitBranch']) ?? meta.branch
    const at = stamp(r['timestamp'])
    if (at) { meta.createdAt ??= at; meta.lastActiveAt = at }
    const entry = r['entrypoint']
    if (meta.entrypoint === null && typeof entry === 'string' && /^[\w.-]{1,40}$/.test(entry)) meta.entrypoint = entry
    switch (r['type']) {
      case 'ai-title': aiTitle = cleanTitle(r['aiTitle']) ?? aiTitle; break
      case 'custom-title': customTitle = cleanTitle(r['customTitle']) ?? customTitle; break
      case 'pr-link': meta.pr = prLink(r) ?? meta.pr; break
    }
  }
  meta.title = customTitle ?? aiTitle
  return meta
}

/** `~/.claude/sessions/<pid>.json`: the session id and start time, only when the file's own pid is the name's. */
export function parseClaudeLiveFile(text: string, pid: number): { sessionId: string; startedAt: number | null } | null {
  let doc: unknown
  try { doc = JSON.parse(text) } catch { return null }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return null
  const d = doc as Record<string, unknown>
  const sessionId = d['sessionId']
  if (d['pid'] !== pid || typeof sessionId !== 'string' || !isChatId(sessionId)) return null
  const started = d['startedAt']
  return { sessionId, startedAt: typeof started === 'number' && Number.isFinite(started) ? started : null }
}

// ── hidden by default ───────────────────────────────────────────────────────

export function hiddenReasons(input: {
  tool: ChatTool
  folder: string | null
  entrypoint?: string | null
  clientName?: string | null
  hasEvents?: boolean
}): ChatHiddenReason[] {
  const out: ChatHiddenReason[] = []
  if (input.folder !== null && isTempFolder(input.folder)) out.push('temp')
  // Claude: `sdk-cli` (print mode) and the other `sdk-*` entrypoints; claude-vscode and cli are interactive.
  // Copilot: github/cli and github/autopilot are interactive; a client such as agent-inbox-driver is not.
  // A missing client_name counts as interactive. github/cli also marks about 1,150 one-shot runs that
  // no workspace.yaml key tells apart, so they stay listed (docs/architecture/chats.md).
  const nonInteractive = input.tool === 'claude'
    ? typeof input.entrypoint === 'string' && input.entrypoint.startsWith('sdk-')
    : typeof input.clientName === 'string' && input.clientName !== 'github/cli' && input.clientName !== 'github/autopilot'
  if (nonInteractive) out.push('non-interactive')
  // Copilot made the folder and never wrote an event: nothing was said in it
  if (input.tool === 'copilot' && input.hasEvents === false) out.push('empty')
  return out
}

// ── git's own files (so the index never spawns git) ─────────────────────────

/** A `.git` file's `gitdir: <path>` line. */
export function parseGitdirPointer(text: string): string | null {
  const m = /^gitdir:[ \t]*(.+?)[ \t]*(?:\r?\n|$)/.exec(text)
  const path = m?.[1]
  return path !== undefined && path.length <= MAX_PATH && !path.includes('\0') ? path : null
}

/** The `url` under `[remote "origin"]` in a git config. */
export function parseGitOrigin(configText: string): string | null {
  let inOrigin = false
  for (const line of configText.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      inOrigin = /^\s*\[remote\s+"origin"\]\s*$/.test(line)
      continue
    }
    if (!inOrigin) continue
    // no lazy group between two \s runs: that shape backtracks on a long line of blanks
    const head = /^\s*url\s*=/.exec(line)
    if (!head) continue
    const rest = line.slice(head[0].length)
    if (LINE_BREAK.test(rest)) continue
    const url = rest.trim()
    if (url) return url
  }
  return null
}

const DEFAULT_RETENTION_DAYS = 30
/** `cleanupPeriodDays` from ~/.claude/settings.json when it is a positive number, else 30. */
export function retentionDays(settingsText: string | null): number {
  if (settingsText === null) return DEFAULT_RETENTION_DAYS
  try {
    const days = (JSON.parse(settingsText) as { cleanupPeriodDays?: unknown } | null)?.cleanupPeriodDays
    return typeof days === 'number' && Number.isFinite(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS
  } catch {
    return DEFAULT_RETENTION_DAYS
  }
}

/** One assistant record's token usage (#693): the four numbers, the message id, whether a subagent made it, and its time. */
export interface ClaudeUsageRecord {
  /** the API message id; parallel tool calls write several records under one id, so it is counted once */
  id: string
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
  /** an older transcript keeps a subagent's records in the main file, marked isSidechain */
  sidechain: boolean
  atMs: number | null
}

// below 2^32 - 1: a larger count is no real message's, so its record is bad and its chat not counted
const tokens = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 0xffffffff

/**
 * One transcript line's usage (#693). null when the line is not an assistant record. 'bad' when it is one without the
 * expected numbers: the transcript format is internal to Claude Code, so a record that does not read exactly as
 * expected stops the chat's count ("not counted") rather than giving a wrong total. Only the numbers, the id, the
 * subagent flag and the time are copied; the record, its text included, is dropped.
 */
export function claudeUsageRecord(line: string): ClaudeUsageRecord | 'bad' | null {
  let rec: unknown
  // a line that does not parse but names an assistant record may have held numbers: it is not counted, not skipped
  try { rec = JSON.parse(line) } catch { return /"type"\s*:\s*"assistant"/.test(line) ? 'bad' : null }
  if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return null
  const r = rec as Record<string, unknown>
  if (r['type'] !== 'assistant') return null
  const m = r['message']
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return 'bad'
  const msg = m as Record<string, unknown>
  const id = msg['id']
  const u = msg['usage']
  if (typeof id !== 'string' || id.length === 0 || id.length > 200 || u === null || typeof u !== 'object' || Array.isArray(u)) return 'bad'
  const n = u as Record<string, unknown>
  const input = n['input_tokens']
  const output = n['output_tokens']
  const cacheWrite = n['cache_creation_input_tokens']
  const cacheRead = n['cache_read_input_tokens']
  if (!tokens(input) || !tokens(output) || !tokens(cacheWrite) || !tokens(cacheRead)) return 'bad'
  const at = stamp(r['timestamp'])
  return { id, input, cacheWrite, cacheRead, output, sidechain: r['isSidechain'] === true, atMs: at === null ? null : Date.parse(at) }
}

/**
 * One resume leg of a Copilot CLI chat (#693 release 2), from its `session.shutdown` event: the per-model totals summed.
 * `in` holds cache reads and writes, as Copilot's own `inputTokens` does; `cacheRead` and `cacheWrite` are the part of it
 * that the cache served or filled.
 */
export interface CopilotLeg {
  atMs: number | null
  in: number
  out: number
  cacheRead: number
  cacheWrite: number
  subagentsIn: number
  subagentsOut: number
  /** a successful compaction of the session's own came between the leg before and this shutdown */
  compacted?: true
}

// session totals can run past a single message's 2^32 - 1, so any safe whole number is a count
const total = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * One model's figures in a shutdown. Copilot CLI has written two shapes: `usage` ({inputTokens, outputTokens,
 * cacheReadTokens, cacheWriteTokens}, where the SDK's types say input includes both cache figures) and `tokenDetails`
 * ({input, output, cache_read, cache_write}.tokenCount, input apart from the cache, as packages/mesh/src/copilot-post.ts
 * reads Copilot's usage file). `usage` wins when both are there. An input smaller than its cache is taken as leaving the
 * cache out. Null when neither shape reads as whole numbers.
 * Source: github/copilot-sdk nodejs/src/generated/session-events.ts (ShutdownData, ShutdownModelMetric,
 * UsageMetricsModelMetricUsage), read 2026-12-16.
 */
function copilotModel(v: unknown): { in: number; out: number; cacheRead: number; cacheWrite: number } | null {
  if (!isObj(v)) return null
  const u = v['usage']
  if (isObj(u) && u['inputTokens'] !== undefined) {
    const input = u['inputTokens']
    const out = u['outputTokens']
    const cacheRead = u['cacheReadTokens'] ?? 0
    const cacheWrite = u['cacheWriteTokens'] ?? 0
    if (!total(input) || !total(out) || !total(cacheRead) || !total(cacheWrite)) return null
    return { in: input >= cacheRead + cacheWrite ? input : input + cacheRead + cacheWrite, out, cacheRead, cacheWrite }
  }
  const d = v['tokenDetails']
  if (!isObj(d)) return null
  const figure = (name: string): unknown => {
    const entry = d[name]
    return entry === undefined ? undefined : isObj(entry) ? entry['tokenCount'] : null
  }
  const input = figure('input')
  const out = figure('output')
  const cacheRead = figure('cache_read') ?? 0
  const cacheWrite = figure('cache_write') ?? 0
  if (!total(input) || !total(out) || !total(cacheRead) || !total(cacheWrite)) return null
  return { in: input + cacheRead + cacheWrite, out, cacheRead, cacheWrite }
}

/** A `modelMetrics` object summed over its models, or null when it is not one or a model does not read. */
function copilotModels(v: unknown): { in: number; out: number; cacheRead: number; cacheWrite: number } | null {
  if (!isObj(v)) return null
  const sum = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }
  for (const m of Object.values(v)) {
    const one = copilotModel(m)
    if (!one) return null
    sum.in += one.in
    sum.out += one.out
    sum.cacheRead += one.cacheRead
    sum.cacheWrite += one.cacheWrite
  }
  return sum
}

/**
 * One events.jsonl line's leg (#693 release 2). null when the line is not the session's own `session.shutdown` (a
 * subagent's forwarded event, a replay checkpoint's copy and an ephemeral one are not). 'bad' when it is one without
 * the expected numbers, so its chat is not counted rather than counted wrong. The session's total is the top-level
 * `modelMetrics` alone: `agentMetrics` splits the same usage by agent (`main` and each subagent) and
 * `accountingSnapshot` repeats it, so adding either would count it twice. Subagents are `agentMetrics` minus `main`.
 * Only numbers are kept; file paths, model names and the rest of the event are dropped.
 */
export function copilotShutdownRecord(line: string): CopilotLeg | 'bad' | null {
  let rec: unknown
  try { rec = JSON.parse(line) } catch { return /"type"\s*:\s*"session\.shutdown"/.test(line) ? 'bad' : null }
  if (!isObj(rec) || rec['type'] !== 'session.shutdown') return null
  if (rec['agentId'] !== undefined || rec['checkpoint'] === true || rec['ephemeral'] === true) return null
  const data = rec['data']
  if (!isObj(data)) return 'bad'
  const sum = copilotModels(data['modelMetrics'])
  if (!sum) return 'bad'
  let subagentsIn = 0
  let subagentsOut = 0
  const agents = data['agentMetrics']
  if (isObj(agents)) {
    for (const [name, agent] of Object.entries(agents)) {
      if (name === 'main' || !isObj(agent)) continue
      const one = copilotModels(agent['modelMetrics'])
      if (!one) continue
      subagentsIn += one.in
      subagentsOut += one.out
    }
  }
  const at = stamp(rec['timestamp'])
  return {
    atMs: at === null ? null : Date.parse(at),
    ...sum,
    subagentsIn: Math.min(subagentsIn, sum.in),
    subagentsOut: Math.min(subagentsOut, sum.out),
  }
}

/**
 * Whether one events.jsonl line is the session's own `session.compaction_complete` with `success: true`. Only that event
 * resets the counters a later shutdown reports (codeburn's Copilot notes, docs/providers/copilot.md: "Only
 * `success: true` anchors"). Anything else is false, so a leg is never taken whole on a guess: a failed or unreadable
 * compaction, a subagent's forwarded one, a replay checkpoint's copy and an ephemeral one. Only `success` is read.
 */
export function copilotCompacted(line: string): boolean {
  let rec: unknown
  try { rec = JSON.parse(line) } catch { return false }
  if (!isObj(rec) || rec['type'] !== 'session.compaction_complete') return false
  if (rec['agentId'] !== undefined || rec['checkpoint'] === true || rec['ephemeral'] === true) return false
  return isObj(rec['data']) && rec['data']['success'] === true
}

const LEG_KEYS = ['in', 'out', 'cacheRead', 'cacheWrite', 'subagentsIn', 'subagentsOut'] as const

/**
 * Each leg's own part of a chat's total, in log order. Copilot CLI 1.0.80 and later restore their counters on resume, so
 * a leg's shutdown holds every leg before it and the part is the difference from the previous leg. Taken whole instead:
 * a leg whose in or out went down (a build that counts per leg, or a reset), and a leg with a successful compaction,
 * whose counters start again at that compaction (codeburn's Copilot notes: "A leg's interval starts at its last
 * successful compaction, not at the previous leg"). A leg after that is the difference from it again. The parts add up
 * to the chat's total, and each sits at its own shutdown's time.
 */
export function copilotLegDeltas(legs: readonly CopilotLeg[]): CopilotLeg[] {
  const out: CopilotLeg[] = []
  let prev: CopilotLeg | null = null
  for (const leg of legs) {
    const cumulative = prev !== null && leg.compacted !== true && leg.in >= prev.in && leg.out >= prev.out
    const part: CopilotLeg = { ...leg }
    if (cumulative) for (const k of LEG_KEYS) part[k] = Math.max(0, leg[k] - prev![k])
    out.push(part)
    prev = leg
  }
  return out
}
