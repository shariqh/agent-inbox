import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  defaultDbPath, getActiveBoardRow, getItem, getSharedAsk, holdMessageWatch, listOpenMessages, liveSessionServer, releaseMessageWatch,
} from './store.js'
import type { BoardRow } from './store.js'

export type WatchResult = 'reply' | 'closed' | 'stopped' | 'timeout'

export interface WatchOptions {
  pollMs?: number
  // A forced wait (the CLI's AGENT_INBOX_WATCH_TIMEOUT_MS). Otherwise the wait
  // backs off from the ask's own age (watchTimeoutMs).
  timeoutMs?: number
}

// The watcher's exit status when the human asked it to stop (issue #217). Not
// 0 (an answer or a closed ask) and not 124 (a timeout, which agents re-arm).
export const WATCH_STOPPED_EXIT = 3

const DEFAULT_POLL_MS = 1_000
const MINUTE_MS = 60_000
const WATCH_BASE_MS = 30 * MINUTE_MS
const WATCH_BACKOFF_CAP_MS = 4 * 60 * MINUTE_MS
// The longest a watcher waits past its launch, or past the human's latest "back
// in…" choice when that came later: an orphaned watcher whose session ended
// stops polling within a day, and every offered choice is kept in full.
const WATCH_MAX_MS = 24 * 60 * MINUTE_MS

// Issue #217 — a timeout is not an answer, so each one costs the asking agent a
// whole turn just to re-arm. Wait as long as the ask has already waited plus
// one base period: re-arms of an unchanged ask then double, 30 min → 1 h → 2 h
// → 4 h, and the cap keeps an orphaned watcher from outliving its session by
// more than four hours. Stateless: the age comes from the ask itself. Whole
// minutes, so a contract and the watcher launched moments later agree.
export function watchTimeoutMs(startedAt: string | null | undefined, nowMs: number): number {
  const started = startedAt ? Date.parse(startedAt) : Number.NaN
  const age = Number.isFinite(started) ? Math.max(0, nowMs - started) : 0
  return Math.min(WATCH_BACKOFF_CAP_MS, WATCH_BASE_MS + Math.floor(age / MINUTE_MS) * MINUTE_MS)
}

// What a watcher needs from either kind of ask: when it started waiting, and
// the human's snooze and stop (issue #217).
export interface WatchedAsk extends Pick<BoardRow, 'snoozed_until' | 'watch_stopped_at' | 'watch_stopped_until'> {
  startedAt: string
}

// A stop with no time ends the watcher for good, and a re-arm contract for it
// would only cost the agent another wake.
export function watchStoppedForGood(ask: WatchedAsk): boolean {
  return ask.watch_stopped_at !== null && ask.watch_stopped_until === null
}

// The latest time the human asked the watcher to wait through quietly: a snooze
// or a "back in a while" stop. Past or unparseable times simply never extend.
function quietUntilMs(ask: WatchedAsk): number {
  const times = [ask.snoozed_until, ask.watch_stopped_at === null ? null : ask.watch_stopped_until]
    .map((value) => (value ? Date.parse(value) : Number.NaN))
    .filter(Number.isFinite)
  return times.length ? Math.max(...times) : 0
}

// When the human chose their quiet time: the day-long ceiling counts from then, so
// a "back tomorrow" chosen hours into a running wait is honoured, not cut short.
// A snooze records no such moment and is bounded by the watcher's launch.
function quietChosenAtMs(ask: WatchedAsk): number {
  if (ask.watch_stopped_at === null || ask.watch_stopped_until === null) return 0
  return Date.parse(ask.watch_stopped_at) || 0
}

// The wait a watcher launched now would take: the backoff, or the human's quiet
// time when that is longer, never past WATCH_MAX_MS. A brand-new ask passes none.
function watchWaitMs(ask: WatchedAsk | undefined, nowMs: number): number {
  const backoff = watchTimeoutMs(ask?.startedAt, nowMs)
  return Math.min(WATCH_MAX_MS, Math.max(backoff, ask ? quietUntilMs(ask) - nowMs : 0))
}

export function rowWatchedAsk(row: BoardRow): WatchedAsk {
  return {
    startedAt: row.action_started_at,
    snoozed_until: row.snoozed_until,
    watch_stopped_at: row.watch_stopped_at,
    watch_stopped_until: row.watch_stopped_until,
  }
}

type AskState = { result: 'reply' | 'closed' } | { result?: undefined; ask: WatchedAsk }

export async function waitForQuestionResponse(
  db: Database.Database,
  id: string,
  options: WatchOptions = {},
): Promise<WatchResult> {
  return waitForResponse((): AskState => {
    const item = getItem(db, id)
    if (!item || item.kind !== 'question' || item.status !== 'open') return { result: 'closed' }
    // A sibling may stamp pickup first; the asking session still needs its wake.
    if (item.reply?.trim() || item.annotation?.trim()) return { result: 'reply' }
    return {
      ask: {
        startedAt: item.created_at,
        snoozed_until: item.snoozed_until,
        watch_stopped_at: item.watch_stopped_at,
        watch_stopped_until: item.watch_stopped_until,
      },
    }
  }, options)
}

// Shared with the Claude hook's watch, which never wakes on a timeout and so
// has nothing for the human's stop to save: a stopped row is still open here.
export function boardResponseState(
  db: Database.Database,
  rowId: string,
  actionVersion: number,
): 'reply' | 'closed' | undefined {
  return boardAskState(db, rowId, actionVersion).result
}

function boardAskState(db: Database.Database, rowId: string, actionVersion: number): AskState {
  const row = getActiveBoardRow(db, rowId)
  if (!row || row.status !== 'blocked' || row.action_version !== actionVersion) return { result: 'closed' }
  if (row.annotation?.trim() || row.annotation_kind || row.handled_at) return { result: 'reply' }
  return { ask: rowWatchedAsk(row) }
}

export async function waitForBoardResponse(
  db: Database.Database,
  rowId: string,
  actionVersion: number,
  options: WatchOptions = {},
): Promise<WatchResult> {
  return waitForResponse(() => boardAskState(db, rowId, actionVersion), options)
}

// Shared project, task 3.2 — an ask in a joined project lives on the other Mac, so its watcher reads this
// Mac's wake mirror, which the app marks answered or closed from the hub's list. The human's snooze and stop
// are the hub's, so only the #217 backoff from when the ask was made sizes the wait.
export function sharedWatchedAsk(askedAt: string): WatchedAsk {
  return { startedAt: askedAt, snoozed_until: null, watch_stopped_at: null, watch_stopped_until: null }
}

export async function waitForSharedResponse(db: Database.Database, key: string, options: WatchOptions = {}): Promise<WatchResult> {
  return waitForResponse((): AskState => {
    const ask = getSharedAsk(db, key)
    if (!ask || ask.closed_at !== null) return { result: 'closed' }
    if (ask.answered_at !== null) return { result: 'reply' }
    return { ask: sharedWatchedAsk(ask.asked_at) }
  }, options)
}

// An answer or a closed ask always ends the wait first. A stop for good ends it
// next; otherwise the human's quiet time can only push the deadline out, up to a
// day past the later of launch and the moment they chose it.
async function waitForResponse(
  read: () => AskState,
  options: WatchOptions,
): Promise<WatchResult> {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const launchedAt = Date.now()
  let base: number | undefined
  for (;;) {
    const state = read()
    if (state.result) return state.result
    if (watchStoppedForGood(state.ask)) return 'stopped'
    const now = Date.now()
    base ??= launchedAt + (options.timeoutMs ?? watchTimeoutMs(state.ask.startedAt, launchedAt))
    const ceiling = Math.max(launchedAt, quietChosenAtMs(state.ask)) + WATCH_MAX_MS
    if (now >= Math.min(ceiling, Math.max(base, quietUntilMs(state.ask)))) return 'timeout'
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

// Issue #477 — a Copilot CLI session wakes only when a detached shell it
// launched completes, so a message to an idle session needs a watcher of its
// own. 'running': another copy holds this session's lease. 'ended': the MCP
// server it watches for has gone, so nothing can deliver to that session.
export type MessageWatchResult = 'message' | 'ended' | 'running' | 'timeout'

// The message watcher's exit when its session's server has gone: not 3 (another
// copy runs), because a server restarted under a live CLI needs a new watcher.
export const MESSAGE_WATCH_ENDED_EXIT = 4

export interface MessageWatchOptions extends WatchOptions {
  // Open messages the session already had in hand when the contract was issued.
  seen?: readonly string[]
}

const MESSAGE_LEASE_REFRESH_MS = 30_000

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Whether a message watcher for this session would keep waiting: its presence
// is live and its server process runs. The MCP server issues a contract only
// when this holds, so a watcher it hands out never ends at once.
export function sessionServerLive(db: Database.Database, session: string): boolean {
  const server = liveSessionServer(db, session)
  return server !== undefined && (server.server_pid === null || processAlive(server.server_pid))
}

export async function waitForSessionMessage(
  db: Database.Database,
  session: string,
  options: MessageWatchOptions = {},
): Promise<MessageWatchResult> {
  const token = `${process.pid}:${randomUUID()}`
  if (!holdMessageWatch(db, session, token)) return 'running'
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const seen = new Set(options.seen)
  const launchedAt = Date.now()
  // No #217 ladder: nothing closes this wait but the session, and it ends within
  // a poll of the server going, so the day-long ceiling is the only timeout.
  const deadline = launchedAt + (options.timeoutMs ?? WATCH_MAX_MS)
  let heldAt = launchedAt
  try {
    for (;;) {
      if (!sessionServerLive(db, session)) return 'ended'
      if (listOpenMessages(db, [session]).some((m) => !seen.has(m.id))) return 'message'
      const now = Date.now()
      if (now >= deadline) return 'timeout'
      if (now - heldAt >= MESSAGE_LEASE_REFRESH_MS) {
        if (!holdMessageWatch(db, session, token)) return 'running'
        heldAt = now
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  } finally {
    releaseMessageWatch(db, session, token)
  }
}

export interface WatchLaunchOptions {
  execPath?: string
  execArgv?: string[]
  moduleUrl?: string
  dbPath?: string
  rowActionVersion?: number
  /** shared project: `id` is a joined project's ask key, watched through this Mac's wake mirror (`--shared`) */
  shared?: boolean
  project?: string
  // The ask being re-armed, which sizes timeout_seconds; a brand-new ask has none.
  ask?: WatchedAsk
  nowMs?: number
}

function shellQuote(value: string): string {
  return `'${value.replaceAll(`'`, `'\\''`)}'`
}

// The watcher's argv, shell-quoted: the server's own Node and loader flags, the
// source or built entry beside this module, then the mode's arguments.
function watchCommand(args: (dbPath: string) => string[], options: WatchLaunchOptions): string {
  const execPath = options.execPath ?? process.execPath
  const execArgv = options.execArgv ?? process.execArgv
  const moduleUrl = options.moduleUrl ?? import.meta.url
  // A relative path (AGENT_INBOX_DB) means this server's working directory, not
  // the shell's the host runs the watcher in: that one may be another workspace,
  // where the watcher would open, or create, a different database. An absolute
  // path is passed as it is.
  const configured = options.dbPath ?? defaultDbPath()
  const dbPath = isAbsolute(configured) ? configured : resolve(configured)
  const modulePath = fileURLToPath(moduleUrl)
  const sourceEntry = new URL('./watch-cli.ts', moduleUrl)
  const builtEntry = new URL('./watch-cli.js', moduleUrl)
  const entry = modulePath.endsWith('.ts') && !existsSync(fileURLToPath(builtEntry))
    ? fileURLToPath(sourceEntry)
    : fileURLToPath(builtEntry)
  return [execPath, ...execArgv, entry, ...args(dbPath)].map(shellQuote).join(' ')
}

// Issue #489 — Copilot CLI refuses a detached launch whose shellId an earlier,
// already finished command used, so every contract carries a fresh suffix after
// its stable prefix. A second concurrent copy is not stopped by the id: the
// message watcher's lease (exit 3) stops that, and the server hands out no
// second contract while it is fresh.
function freshShellId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

// Issue #477 — the message watcher's launch contract. `seen` are the open
// messages already handed to this session; the watcher wakes for any other.
export function copilotMessageWatchLaunch(session: string, seen: readonly string[], options: WatchLaunchOptions = {}) {
  return {
    shell_command: watchCommand((dbPath) => ['--messages', session, dbPath, ...seen], options),
    mode: 'async' as const,
    detach: true,
    shell_id: freshShellId(`agent-inbox-messages-${session}`),
    timeout_seconds: WATCH_MAX_MS / 1_000,
    on_completion: `Exit 0: the human sent this session a message. Call pending() immediately, act on each message, ack_message it, then launch the message_watch your next pending() or status({done:true}) returns. A timeout (exit 124, after a day) is not a message: call pending() and launch the message_watch it returns. Exit 3: another copy is already running; do not re-run this command. Exit ${MESSAGE_WATCH_ENDED_EXIT}: this session's Agent Inbox server ended; call pending() once and launch any message_watch it returns.`,
  }
}

// What an ask-watch contract names, whichever host it is for: the watcher's
// arguments, the pending() call its on_completion tells the agent to make, and
// the sentence about the human's stop (exit 3).
function askTarget(id: string, options: WatchLaunchOptions) {
  const version = options.rowActionVersion
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) {
    throw new Error('rowActionVersion must be a positive safe integer')
  }
  const pending = options.project === undefined ? 'pending()' : `pending({project:${JSON.stringify(options.project)}})`
  return {
    version,
    targetArgs: options.shared === true ? ['--shared', id] : version === undefined ? [id] : ['--row', id, String(version)],
    pending,
    stopped: `Exit ${WATCH_STOPPED_EXIT} means the human asked you to stop waiting: do not re-arm; their answer still arrives through ${pending} or chat.`,
  }
}

export function copilotWatchLaunch(id: string, options: WatchLaunchOptions = {}) {
  const { version, targetArgs, pending, stopped } = askTarget(id, options)

  return {
    shell_command: watchCommand((dbPath) => [...targetArgs, dbPath], options),
    mode: 'async' as const,
    detach: true,
    shell_id: freshShellId(options.shared === true ? `agent-inbox-shared-${id.replaceAll(':', '-')}`
      : version === undefined ? `agent-inbox-${id}` : `agent-inbox-row-${id}-${version}`),
    // The wait the watcher itself will take: it re-derives the same backoff from
    // the ask at launch, so relaunching this exact command also waits longer.
    timeout_seconds: Math.ceil(watchWaitMs(options.ask, options.nowMs ?? Date.now()) / 1_000),
    on_completion: version === undefined
      ? `Call ${pending} immediately, act on the reply, then resolve the question. A timeout (exit 124) is not an answer: if still waiting, launch this same shell_command again under a new shell_id (this one plus -2, then -3, …); it waits longer each time. ${stopped}`
      : `Call ${pending} immediately, act on the response, then change the row status and record an outcome. Use the row's project for board updates. A timeout (exit 124) is not an answer: if still waiting, re-arm with board_get({title, watch:true}); it waits longer each time. ${stopped}`,
  }
}

// Issue #704 — opencode's shell tool takes `background: true`: the call returns
// at once and, when the command exits, opencode resumes the session with its
// result, even an idle one. So its contract is the same watcher command with
// none of Copilot's launch fields: no shell_id (opencode has no such rule), no
// mode or detach, and no timeout_seconds, because a timeout the agent passed
// would have opencode kill a watcher the server cannot size (a snooze or the
// human's "back in a while" lengthens it). The watcher bounds itself exactly as
// it does for Copilot (#217), and its exit codes are the same.
export function opencodeWatchLaunch(id: string, options: WatchLaunchOptions = {}) {
  const { version, targetArgs, pending, stopped } = askTarget(id, options)

  return {
    shell_command: watchCommand((dbPath) => [...targetArgs, dbPath], options),
    background: true as const,
    on_completion: version === undefined
      ? `Call ${pending} immediately, act on the reply, then resolve the question. A timeout (exit 124) is not an answer: if still waiting, run this same shell_command again with background: true; it waits longer each time. ${stopped}`
      : `Call ${pending} immediately, act on the response, then change the row status and record an outcome. Use the row's project for board updates. A timeout (exit 124) is not an answer: if still waiting, re-arm with board_get({title, watch:true}); it waits longer each time. ${stopped}`,
  }
}

// The message watcher's contract for opencode. The lease key stays
// `copilot-messages:<session>` (store.ts): renaming it would orphan the leases
// of watchers already running.
export function opencodeMessageWatchLaunch(session: string, seen: readonly string[], options: WatchLaunchOptions = {}) {
  return {
    shell_command: watchCommand((dbPath) => ['--messages', session, dbPath, ...seen], options),
    background: true as const,
    on_completion: `Exit 0: the human sent this session a message. Call pending() immediately, act on each message, ack_message it, then run the message_watch your next pending() or status({done:true}) returns, with background: true. A timeout (exit 124, after a day) is not a message: call pending() and run the message_watch it returns. Exit 3: another copy is already running; do not re-run this command. Exit ${MESSAGE_WATCH_ENDED_EXIT}: this session's Agent Inbox server ended; call pending() once and run any message_watch it returns.`,
  }
}

// The hosts whose idle session wakes only when a background shell they started
// finishes, and so are handed a watcher's launch contract. Claude Code has its
// hooks; every other client gets none.
export type WakeHost = 'copilot' | 'opencode'

export function wakeHost(agent: string): WakeHost | null {
  return agent === 'copilot' || agent === 'opencode' ? agent : null
}
