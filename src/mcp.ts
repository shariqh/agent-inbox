import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InitializeRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { InitializeRequest, InitializeResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { getItem, markItemWatchIssued, markRowWatchIssued, upsertActivity, endActivity, touchActivity, recordActivityCall, listPendingMessages, markMessageDelivered, ackMessage, setActivityPlace, MESSAGE_MAX_OUTCOME, closeRequest, fileRequest, listSessionRequests, markAcksDelivered, openAgentRequest, updateRequest, isDrivenSession, messageWatchRunning } from './store.js'
import type { BoardRow } from './store.js'
import { deliverContext, itemKey, makeContextLedger, rowKey } from './shape.js'
import type { ContextLedger } from './shape.js'
import { ISSUE_FORMS, NOT_BLOCKED_BY_DEPENDENCY, TOOL_SCHEMAS, leanItem, leanRow, normalizeIssue, refuseReserved, runInboxTool } from './inbox-tools.js'
import type { NewRowAsk, SharedTool, ToolCaller } from './inbox-tools.js'
import { makeScope } from './scope.js'
import type { Scope } from './scope.js'
import { HOST_SESSION_LIVE_MS, hostSessionOf, makeHostSessions } from './host-session.js'
import {
  copilotMessageWatchLaunch, copilotWatchLaunch, opencodeMessageWatchLaunch, opencodeWatchLaunch, rowWatchedAsk, sessionServerLive,
  sharedWatchedAsk, wakeHost, watchStoppedForGood,
} from './watch.js'
import type { WakeHost, WatchLaunchOptions } from './watch.js'
import type { WatchedAsk } from './watch.js'
import { AGENT_INBOX_VERSION } from './version.js'
import { detectServerSource } from './server-source.js'
import { inferAgent, inferProcessArgs, OPENCODE_AGENT } from './infer.js'
import { realPlaceSource, startPlaceRefresh } from './session-place.js'
import type { PlaceSource } from './session-place.js'
import { CHANNEL_CAPABILITY, CHANNEL_INSTRUCTIONS, CHANNEL_METHOD, namesChannel, startChannelPush } from './channel.js'
import { GUIDE_INPUT, GUIDE_INSTRUCTION, GUIDE_TOOL_DESCRIPTION, guideList, guideRead } from './guide.js'
import { joinedProject, recordSharedAsk, seeSharedAnswers, sharedAsk } from './shared-local.js'
import { callShared, SHARED_ASK_KEY } from './shared-client.js'

// The 5-minute liveness tick, hoisted OUT of its setInterval callback on purpose
// (#45). This is the line the two-stamp distinction rests on — it moves
// `updated_at` and must NEVER move `last_call_at` — and inline in an anonymous
// callback it was unreachable from any test: a `recordActivityCall` added beside
// it there restored the original "claim never decays" bug with the whole suite
// still green. Named, it can be fired directly; test/live-tick.test.ts asserts
// what it does over 12 modelled hours of silence AND that the timer's body is
// nothing but this call.
export function livenessTick(db: Database.Database, session: string): void {
  try { touchActivity(db, session) } catch { /* presence must never break the server */ }
}

export interface McpServerOptions {
  /** Where the session's place is read from (#617); the real tmux and home by default. A test passes readers that touch nothing. */
  place?: PlaceSource
  /** #641: the project every session of this registration reports under (the server's `--project`). */
  fixedProject?: string
}

export function buildMcpServer(db: Database.Database, cwd: string, options: McpServerOptions = {}): McpServer {
  // Issue #411 (channels, research preview): declare Claude Code's
  // `claude/channel` capability, with instructions saying what an event means.
  // Only Claude Code clients are told (see the initialize handler below).
  const server = new McpServer(
    { name: 'agent-inbox', version: AGENT_INBOX_VERSION },
    { capabilities: { experimental: { [CHANNEL_CAPABILITY]: {} } }, instructions: `${CHANNEL_INSTRUCTIONS} ${GUIDE_INSTRUCTION}` },
  )
  const isClaude = (name: string | undefined): boolean => inferAgent(name) === 'claude-code'
  // The SDK declares capabilities and instructions for every client alike, and
  // refuses to change them once connected. So the initialize answer is taken from
  // its own handler and, for any client but Claude Code, returned without the
  // channel capability and instructions: Copilot's context and handshake stay as
  // they were. If an SDK upgrade removes `_oninitialize`, this falls back to
  // declaring both to everyone, which a client that does not know them ignores;
  // test/mcp.integration.test.ts fails on that, so it cannot happen silently.
  const sdkInitialize = (server.server as unknown as { _oninitialize?: (r: InitializeRequest) => Promise<InitializeResult> })._oninitialize
  if (typeof sdkInitialize === 'function') {
    server.server.setRequestHandler(InitializeRequestSchema, async (request) => {
      const result = await sdkInitialize.call(server.server, request)
      if (isClaude(request.params.clientInfo.name)) return result
      const { instructions: _instructions, capabilities, ...rest } = result
      const { [CHANNEL_CAPABILITY]: _channel, ...experimental } = capabilities.experimental ?? {}
      const { experimental: _experimental, ...others } = capabilities
      return { ...rest, capabilities: Object.keys(experimental).length ? { ...others, experimental } : others }
    })
  }
  const fixedProject = options.fixedProject
  const newScope = () => makeScope(cwd, fixedProject === undefined ? {} : { fixedProject })
  // issue #42 — what THIS SERVER PROCESS has already handed over. Per-process,
  // NOT per session or per agent: this server is long-lived and a subagent's
  // calls are served by its parent CLI's process, so a fan-out shares one
  // ledger. That is why every trimmed context stays recoverable on demand
  // (`pending({full:true})`, `board_get({title, full:true})`) — the ledger only
  // decides whether the common case is cheap. See src/shape.ts.
  const ledger = makeContextLedger()
  // a ledger that records nothing, for a reply that carries no context
  const NO_LEDGER: ContextLedger = { claim: () => false }
  const clientName = (): string | undefined => server.server.getClientVersion()?.name
  // one id per SERVER PROCESS, used as the session id for the live-activity view.
  // NOT one per agent session: a subagent's calls are served by its parent CLI's
  // long-lived process (measured — servers observed running 4+ days), so a
  // fan-out shares this id. Presence therefore tracks the CLI, not the agent.
  // Issue #705: except for opencode, below.
  const sessionId = randomUUID()
  // Issue #705 — who a tool call speaks for. Opencode runs one server per open
  // directory for every opencode session there, so a call that names its opencode
  // session (src/host-session.ts) gets that session's own id, scope (so register is
  // per session), presence row, messages, requests and message watcher. Every
  // other call, and every call from any other client, is the process session.
  type ScopePatch = { project?: string; stream?: string; repo?: string; issue?: number }
  interface CallSession {
    id: string
    scope: ReturnType<typeof makeScope>
    host_session?: string
    registered: boolean
    /** what register changed in this session's scope, kept if its entry is evicted */
    overrides?: ScopePatch
  }
  const processSession: CallSession = { id: sessionId, scope: newScope(), registered: false }
  // An entry evicted from memory (least recently used, past 256) loses only its scope
  // object and its registered mark: its id is derived, its row is still ticked below,
  // and its register overrides are kept here and replayed when it returns.
  const keptOverrides = new Map<string, ScopePatch>()
  const hostSessions = makeHostSessions<CallSession>(sessionId, (id, hostSession) => {
    const entry: CallSession = { id, scope: newScope(), host_session: hostSession, registered: false }
    const kept = keptOverrides.get(hostSession)
    if (kept !== undefined) {
      entry.scope.override(kept)
      entry.overrides = kept
      keptOverrides.delete(hostSession)
    }
    return entry
  }, { evicted: (entry, hostSession) => { if (entry.overrides !== undefined) keptOverrides.set(hostSession, entry.overrides) } })
  let processUsed = false
  const sessionIds = (): string[] => [sessionId, ...hostSessions.ids()]
  // An opencode server can outlive its sessions by days, so the tick keeps listed only the
  // ones that called recently; the rest age out of the presence window.
  const tickIds = (): string[] => [sessionId, ...hostSessions.recentIds(HOST_SESSION_LIVE_MS)]
  const hostOf = (me: CallSession): { host_session?: string } => me.host_session === undefined ? {} : { host_session: me.host_session }
  // #641 — what register and whoami add to the scope when the project is fixed.
  // Without a fixed project their output is the scope alone, as before.
  const scopeReport = (me: CallSession): string => JSON.stringify(fixedProject === undefined ? me.scope.get(clientName()) : {
    ...me.scope.get(clientName()),
    project_fixed: true,
    note: `This registration fixes the project to ${fixedProject}. It is correct for every session here: do not register, archive, move or recreate anything to change it.`,
  })

  // ── session presence (issue #28): the session itself is a presence row (a card in the Agents home, #454) ──
  // Registered after the initialize handshake (clientInfo is only populated
  // then), heartbeated by the server so an idle session never goes stale,
  // upgraded/reverted by the status tool, ended when this process exits.
  //
  // `claim: false` is load-bearing, not decoration. This runs TWICE — on the
  // initialize notification and again on an unconditional 2-second fallback — and
  // an agent that reports its first phase inside that window had the claim wiped
  // two seconds later, which is precisely what the `status` description's "it
  // re-asserts instantly" promises cannot happen. Registration says only "this
  // session is here": scope, liveness, not-ended. `doing`/`idle`/`detail`/
  // `children` belong to the agent, and only `status` writes them.
  //
  // Issue #197: it also records which build this server runs — the version the
  // handshake reports, and whether it runs from an installed agent runtime or a
  // checkout (detected once, here) — so the viewer can say which sessions need a
  // restart and what would update each one. That rides on this existing write
  // and never counts as activity.
  // Issue #411 — and that it delivers session messages, which a send requires.
  const build = { server_version: AGENT_INBOX_VERSION, server_source: detectServerSource(import.meta.url) }
  // #705 review: only a session that is surely one session's may receive. Not the row the
  // 2-second fallback writes before the handshake names the client (an opencode client
  // ends it, so mail sent to it would be stranded), and not an opencode client's process
  // session, which every call without a usable session id shares.
  const mailbox = (me: CallSession): boolean => me !== processSession || !isOpencode()
  const receives = (me: CallSession) => ({ receives_messages: clientName() !== undefined && mailbox(me) })
  // Issue #253 — and which process started this server. Claude Code starts a
  // stdio server and its hooks directly, so a hook finds the servers of its own
  // session by its parent pid; the server's own pid lets it check they still run.
  const host = () => ({ host_pid: process.ppid, server_pid: process.pid, ...channel() })
  // Issue #617 — where this session runs. The machine and the tmux pane never change while the
  // server runs, so they are read once and ride every presence write, kept on omission like the
  // build. The tmux session name (desk) and the Claude Code Remote Control id can change or go
  // away, so the upsert never names them: placeRefresh below re-reads them on a timer of its own
  // and writes them with setActivityPlace, which touches no stamp. (Not the liveness tick, which
  // must stay one call.)
  const source = options.place ?? realPlaceSource()
  const where = source.place
  // opencode runs every MCP server under one shared background service, so the
  // TMUX_PANE this server inherited belongs to whichever terminal started that
  // service, not to the session: no pane, and no desk read from it (#704).
  const isOpencode = (): boolean => inferAgent(clientName()) === OPENCODE_AGENT
  const place = () => {
    if (!isOpencode()) return where
    const { pane: _pane, ...withoutPane } = where
    return withoutPane
  }
  // Issue #411 (channels) — for a Claude Code client only: push a notice for
  // each new message to this session, and say in presence whether Claude Code
  // was launched listening for it. Claude Code gives no signal either way, so the
  // loop runs for every Claude Code client (a notice it does not listen for is
  // dropped silently) and presence reads the launch flags of the Claude Code
  // process that started this server. Started once, after the handshake, because
  // the client's name is known only then. Stopped when the connection closes, and
  // never started after it has.
  let pushWake: boolean | undefined
  let stopPush: (() => void) | undefined
  let closed = false
  const channel = (): { push_wake?: boolean } => {
    if (pushWake === undefined && !closed && isClaude(clientName())) {
      pushWake = namesChannel(inferProcessArgs(process.ppid) ?? [])
      stopPush = startChannelPush({
        db,
        session: sessionId,
        send: (notice) => server.server.notification({ method: CHANNEL_METHOD, params: { ...notice } }),
      })
    }
    return pushWake === undefined ? {} : { push_wake: pushWake }
  }
  const priorOnClose = server.server.onclose
  server.server.onclose = () => {
    closed = true
    stopPush?.()
    stopPush = undefined
    placeRefresh.stop()
    priorOnClose?.()
  }
  // Reads once now, again 30 seconds later (Remote Control may register just after the server
  // starts), then every five minutes, and writes only a changed value. The Remote Control id is
  // read for a Claude Code host only, and the agent is known only after the handshake.
  // A reading is a value, null (cleanly absent) or undefined (the read failed: the stored value stays).
  const placeRefresh = startPlaceRefresh(
    async () => ({
      desk: where.pane ? await source.desk(where.pane) : null,
      remote_session: isClaude(clientName()) ? source.remoteSession(process.ppid) : null,
    }),
    // The first reading is made before the handshake names the client, so an
    // opencode session's desk, read from the service's pane, is dropped here.
    (live) => setActivityPlace(db, sessionId, isOpencode() ? { ...live, desk: null, pane: null } : live),
  )
  let placeKnowsAgent = false
  const registerPresence = (me: CallSession = processSession): void => {
    try {
      const s = me.scope.get(clientName())
      upsertActivity(db, { session: me.id, project: s.project, stream: s.stream, agent: s.agent, doing: 'open', idle: true, claim: false, ...build, ...receives(me), ...host(), ...place(), ...hostOf(me) })
      me.registered = true
      // A row written before the handshake named the client (the 2-second fallback) holds the
      // pane the server inherited, and the upsert keeps a pane it is not given: clear it.
      if (isOpencode()) setActivityPlace(db, me.id, { pane: null, desk: null })
      // a reading made before the row existed is written now; and once the agent is known to be
      // Claude Code, its live file is read at once instead of 30 seconds on
      placeRefresh.flush()
      if (!placeKnowsAgent && isClaude(clientName())) {
        placeKnowsAgent = true
        void placeRefresh.refresh()
      }
    } catch { /* presence must never break the server */ }
  }
  // #705 — an opencode client's presence is its sessions', so its process row is not
  // registered at the handshake (that would be a card for the directory, not for a
  // session): it registers on its first use, a call that names no opencode session. A
  // row the 2-second fallback wrote before the handshake named the client is ended.
  const registerAtStart = (): void => {
    if (!isOpencode()) return registerPresence()
    if (processSession.registered && !processUsed) {
      try { endActivity(db, sessionId) } catch { /* presence must never break the server */ }
      processSession.registered = false
    }
  }
  // The session a tool call speaks for, registered on its first call when the
  // handshake did not register it (an opencode session, or an opencode client's
  // process session).
  const callSession = (extra: { _meta?: unknown }): CallSession => {
    const hostSession = hostSessionOf(inferAgent(clientName()), extra._meta)
    // A session silent past the tick window was no longer ticked and its row may be gone:
    // its first call back registers it again.
    const lapsed = hostSession !== null && hostSessions.quietFor(hostSession) >= HOST_SESSION_LIVE_MS
    const me = hostSession === null ? processSession : hostSessions.get(hostSession)
    if (lapsed) me.registered = false
    if (me === processSession) processUsed = true
    if (!me.registered && (me !== processSession || isOpencode())) registerPresence(me)
    return me
  }

  // Every tool call is proof of WORK, not merely of life — the freshness dot in
  // the viewer's open-sessions fold turns green for a session that's actively
  // conversing. Issue #45: this is the ONLY thing that writes `last_call_at`,
  // and that is the entire distinction between "this process is alive" and
  // "this agent is doing something". The timer below must never call it.
  const heartbeat = (me: CallSession): void => {
    try { recordActivityCall(db, me.id) } catch { /* ignore */ }
  }
  server.server.oninitialized = registerAtStart
  setTimeout(registerAtStart, 2000).unref() // fallback if no initialized notification arrives
  // liveness only: keeps the session listed (a crashed process still falls out
  // of listActivity's 15-minute window) while letting its `doing` claim go cold.
  // One call per session, and it must stay that one call — see livenessTick above.
  setInterval(() => {
    for (const each of tickIds()) livenessTick(db, each)
  }, 5 * 60000).unref()
  process.on('exit', () => {
    for (const each of sessionIds()) {
      try { endActivity(db, each) } catch { /* ignore */ }
    }
  })
  // Every handled signal exits through the one 'exit' handler above. SIGHUP is how
  // a closed terminal tab or window ends this process (#162): left at Node's default
  // disposition it kills the process without emitting 'exit', leaving a ghost presence
  // row and an open span. SIGKILL cannot be handled; the read-time caps cover it.
  for (const sig of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0))

  // `ask` is passed only on a re-arm: it sizes the wait from how long that ask
  // has already waited (issue #217). A brand-new action starts at the base wait.
  // The launch contract's shape is the host's (src/watch.ts); the rest is shared.
  const askWatch = (host: WakeHost, id: string, options: WatchLaunchOptions) =>
    host === 'opencode' ? opencodeWatchLaunch(id, options) : copilotWatchLaunch(id, options)
  const itemWatch = (host: WakeHost, id: string, project: string) => {
    try { markItemWatchIssued(db, id) } catch { /* evidence only; never fail the write */ }
    return askWatch(host, id, { project })
  }
  const rowWatch = (host: WakeHost, row: Pick<BoardRow, 'id' | 'label' | 'action_version'>, project: string, ask?: WatchedAsk) => {
    // #704: the viewer draws the wait-stop control only for an ask whose contract was issued
    try { markRowWatchIssued(db, row.id, row.action_version) } catch { /* evidence only; never fail the write */ }
    return rowWatchContract(host, row, project, ask)
  }
  const rowWatchContract = (host: WakeHost, row: Pick<BoardRow, 'id' | 'label' | 'action_version'>, project: string, ask?: WatchedAsk) => ({
    row_id: row.id,
    label: row.label,
    action_version: row.action_version,
    ...askWatch(host, row.id, { rowActionVersion: row.action_version, project, ask }),
  })
  const boardWatchDescription = ' Copilot and OpenCode: a new blocked action returns a host-owned watch (or watches for a full board). Immediately launch each returned shell_command as the specified detached background task (OpenCode: the shell tool with background true); the MCP server never launches it. On completion follow on_completion, then acknowledge the response with a status change and outcome. Routine edits do not start another watch; use board_get({title, watch:true}) to re-arm after a timeout or session restart, and each re-arm of an unchanged ask waits longer. If the watcher says the human asked you to stop waiting, do not re-arm it.'

  // Issue #412 (driven sessions §4.2, mesh §10.3): `@sessions` and `@mesh` hold
  // a driver's approval alerts and the mesh's asks. No agent reads or writes
  // them, whatever its scope: register refuses one, and every item or plan tool
  // refuses a scope, a project argument or an item id in one (the item and plan
  // tools refuse theirs in src/inbox-tools.ts).
  const agentScope = (me: CallSession) => {
    const s = me.scope.get(clientName())
    refuseReserved(s.project)
    return s
  }
  // Shared project — the owner's call into the one core for the question and plan
  // tools. The scope is read once, and only when the core first asks for it (resolve
  // and answer never do), or handed in when the handler has read it already.
  const callerFor = (me: CallSession, read?: Scope): ToolCaller => {
    let scope = read
    const s = (): Scope => (scope ??= me.scope.get(clientName()))
    return {
      get project() { return s().project },
      get stream() { return s().stream },
      get agent() { return s().agent },
      get repo() { return s().repo },
      get issue() { return s().issue },
      session: me.id,
      person: null,
      issueRef: (branch) => me.scope.issueFor(branch),
      headRepo: (branch) => me.scope.headFor(branch),
      // read live where the core reads it (worktrees and checkouts move)
      get repoRoot() { return me.scope.rootFor() },
    }
  }
  const runTool = (me: CallSession, tool: SharedTool, args: unknown, read?: Scope, using: ContextLedger = ledger) => {
    const caller = callerFor(me, read)
    const out = runInboxTool(db, caller, tool, args, using)
    return { caller, ...out }
  }
  const textResult = (result: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }] })
  const rowWatchFor = (wake: WakeHost, ask: NewRowAsk, project: string) =>
    rowWatch(wake, { id: ask.id, label: ask.label, action_version: ask.actionVersion }, project)

  // ── shared project, the friend's Mac (task 3.2) ──────────────────────────────
  // docs/superpowers/specs/2026-12-10-shared-project-design.md, "The friend's agents reach the project".
  // A project of this Mac joined to a project on another Mac's Inbox (src/shared-local.ts) has its
  // question and plan tools run there: each call goes to the Agent Inbox app over its Unix socket beside
  // the database (src/shared-client.ts, electron/shared-socket.cjs), and nothing of it is written here.
  // This Mac keeps only the wake mirror of the asks the hub says a call made (shared_asks), for the hooks
  // and the watchers. Messages, requests, status and register never go there. A project that is not
  // joined runs exactly as before.
  const sharedSocket = join(dirname(db.name), 'shared.sock')
  const REPO_NAME = /^[\w.-]+\/[\w.-]+$/
  const HUB_WRITES: ReadonlySet<SharedTool> = new Set(['flag', 'board_upsert', 'board_row', 'board_advance'])
  /** The join of `project`, when its question and plan tools run on another Mac; null otherwise. */
  const joinOf = (project: string) => joinedProject(db, project)
  // One call on the hub, for `project` (this Mac's): the hub's or the app's refusal is a tool error with
  // its message, and nothing is written. Arguments are checked here first, so a bad one sends nothing.
  const callHub = async (me: CallSession, tool: SharedTool, args: unknown, s: Scope, project: string) => {
    const parsed = z.object(TOOL_SCHEMAS[tool] as z.ZodRawShape).parse(args) as Record<string, unknown>
    // the hub reads the call's own project (the app swaps in the hub's); pending's argument names this Mac's
    const { project: _project, ...sent } = parsed
    const writes = HUB_WRITES.has(tool)
    const repo = s.repo !== null && REPO_NAME.test(s.repo) ? s.repo : null
    const head = writes && repo !== null ? me.scope.headFor(s.stream) : null
    const caller = {
      stream: s.stream, agent: s.agent, session: me.id, repo, issue: s.issue,
      ...(writes ? { issue_ref: me.scope.issueFor(s.stream), head_repo: head !== null && REPO_NAME.test(head) ? head : null } : {}),
    }
    const answer = await callShared(sharedSocket, { call: randomUUID(), tool, project, args: sent, caller })
    if (!answer.ok) throw new Error(answer.message)
    for (const key of answer.asks) recordSharedAsk(db, key, project, me.id)
    return answer
  }
  // A watch contract for an ask on the hub: the host's own shape, watching this Mac's mirror (`--shared`).
  const sharedWatch = (host: WakeHost, key: string, project: string, label?: string) => {
    const recorded = sharedAsk(db, key)
    const ask = recorded === null ? undefined : sharedWatchedAsk(recorded.asked_at)
    const row = /^row:([^:]+):(\d+)$/.exec(key)
    if (row === null) return askWatch(host, key, { shared: true, project, ask })
    const actionVersion = Number(row[2])
    return { row_id: row[1], ...(label === undefined ? {} : { label }), action_version: actionVersion, ...askWatch(host, key, { shared: true, rowActionVersion: actionVersion, project, ask }) }
  }
  const hubRowWatch = (s: Scope, asks: readonly string[], label?: string) => {
    const wake = wakeHost(s.agent)
    const key = asks.find((each) => each.startsWith('row:'))
    return wake && key !== undefined ? sharedWatch(wake, key, s.project, label) : undefined
  }
  // whether the hub's pending entry carries the human's answer, as GET /api/shared/asks decides it
  const text = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''
  const hubItemAnswered = (item: Record<string, unknown>): boolean => text(item['reply'])
  const hubRowAnswered = (row: Record<string, unknown>): boolean =>
    text(row['annotation']) || (row['annotation_kind'] ?? null) !== null || (row['handled_at'] ?? null) !== null
  // resolve and answer act here when the card is here (one from before the join), and on the hub
  // otherwise; only then is the scope read, as the core reads none for them
  const hubById = (me: CallSession, id: string): Scope | null => {
    if (getItem(db, id) !== null) return null
    const s = me.scope.get(clientName())
    return joinOf(s.project) ? s : null
  }
  // the hub hands over every context in full; this Mac's ledger decides what its agent sees again
  const handOver = (entry: Record<string, unknown>, key: string, full: boolean | undefined): Record<string, unknown> => {
    const context = entry['context']
    return typeof context === 'string' ? deliverContext({ ...entry, context }, key, ledger, { full }) : entry
  }
  const records = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => each !== null && typeof each === 'object' && !Array.isArray(each)) : []
  // Issue #412 (§5.3) — a session an Agent Inbox driver runs gets each answer
  // and message pushed as a new turn, so it is told so in the response and is
  // handed no watch contract. Read fresh on every call: the lease is the driver's.
  // A board answer is pinged only for plans whose `session` is this server's,
  // so board_advance and board_get({watch}) say "pushed" only for those.
  const pushedWake = (me: CallSession): boolean => {
    try {
      return isDrivenSession(db, me.id)
    } catch {
      return false
    }
  }

  // Issue #477 (#704 for opencode) — a Copilot or opencode client's message watcher contract, from the calls an
  // agent makes as it ends a turn. None while one runs for this session, for a
  // driven session (its driver pushes messages) or for any other host. It
  // baselines the open messages already handed to this session, so one the agent
  // has in hand but has not acked cannot wake it again; any other wakes it.
  // #705: per call session, so each opencode session holds its own lease.
  const messageWatch = (agent: string, me: CallSession): { message_watch?: ReturnType<typeof copilotMessageWatchLaunch> | ReturnType<typeof opencodeMessageWatchLaunch> } => {
    const wake = wakeHost(agent)
    if (wake === null || !mailbox(me) || pushedWake(me)) return {}
    try {
      if (messageWatchRunning(db, me.id)) return {}
      // A presence row the day-old sweep removed would end the watcher at once,
      // and its exit asks for a new contract: re-register first, and issue one
      // only when the watcher's own check passes, so that can never loop.
      if (!sessionServerLive(db, me.id)) registerPresence(me)
      if (!sessionServerLive(db, me.id)) return {}
      const seen = listPendingMessages(db, me.id).filter((m) => m.delivered_at !== null).map((m) => m.id)
      return { message_watch: wake === 'opencode' ? opencodeMessageWatchLaunch(me.id, seen) : copilotMessageWatchLaunch(me.id, seen) }
    } catch {
      return {}
    }
  }

  server.registerTool(
    'flag',
    {
      description:
        'Raise an item for the human. Use kind="question" whenever you are about to STOP and WAIT on the human — a decision, a missing credential, an ambiguity you cannot resolve, or a recommendation / next step you are ending your turn on ("recommend X — go?", "want me to ...?", "say the word"). ONE ASK, ONE SURFACE: if an existing board row already represents this same dependency, set that row to blocked instead and DO NOT create a question item; use a question item only when no existing board row owns the ask. The test is not whether you are mid-conversation; it is whether your next move depends on their answer — such a moment left only in chat is invisible, so flag it. kind="note" = a non-blocking assumption/caveat/workaround; kind="done" = a finished milestone, used sparingly. If next_step is a real action for the human (review this, try that), the item is a HAND-OFF: it goes to their Needs you until they acknowledge it, so use it whenever you hand work back. A next_step that STARTS WITH "No action" (or is "None", "N/A", "Nothing" or "FYI") is an announcement and is kept as a finished milestone: write exactly "No action" for one. A question must carry: title = the ask, detail = one-sentence TL;DR, next_step = ONE concrete human action, action_owner = decision (they choose) | task (they do it) | approval (they approve and the agent acts), impact = why it matters now, and optional next_after = what immediately follows. decision/approval requires 2-4 options (recommendation first); task must omit options. Put all history, reasoning, files, PRs and links in collapsed context. Copilot and OpenCode question responses include a `watch` launch contract: immediately run its `shell_command` as a detached background task (OpenCode: the shell tool with background true) using the returned values; on completion call pending() as its on_completion says. A timeout is not an answer: re-run the same command, which waits longer each time; if the human asked you to stop waiting, do not re-arm. One question, two channels: if the human answers in chat, record it with answer. project/stream/agent are inferred automatically.',
      inputSchema: TOOL_SCHEMAS.flag,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      if (joinOf(s.project)) {
        const { result, asks } = await callHub(me, 'flag', args, s, s.project)
        const wake = wakeHost(s.agent)
        const key = asks.find((each) => each.startsWith('item:'))
        return textResult(wake && key !== undefined ? { id: result['id'], watch: sharedWatch(wake, key, s.project) } : result)
      }
      const { caller, result, newAsk } = runTool(me, 'flag', args, s)
      const pushed = newAsk !== undefined && pushedWake(me)
      const wake = wakeHost(caller.agent)
      return textResult(pushed
        ? { id: result.id, woken: 'pushed' }
        : newAsk !== undefined && wake
          ? { id: result.id, watch: itemWatch(wake, newAsk.id, caller.project) }
          : result)
    },
  )

  server.registerTool(
    'resolve',
    {
      description: 'Mark one of your own inbox items resolved once its work is complete or it became moot, not merely because you picked up an annotation. For ANY item with response/annotation history, pass expected_response_revision from the exact pending item or successful answer result you handled. Missing or stale revisions return ok:false (response_revision_required or response_changed): use pending({item_id:id}) to re-read the current open item, handle the correction, then retry with its revision. This also recovers informational feedback another reader already picked up and annotations the human cleared. Another caller reading new text never authorizes your older snapshot. Items with no response history can still be resolved without a revision. ok:false with reason not_yours means the item belongs to another person. Include outcome as the one-line result so the human can see what happened.',
      inputSchema: TOOL_SCHEMAS.resolve,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const hub = hubById(me, args.id)
      if (hub) return textResult((await callHub(me, 'resolve', args, hub, hub.project)).result)
      return textResult(runTool(me, 'resolve', args).result)
    },
  )

  // issue #411 — the addressed session's acknowledgement of a human message.
  // Not resolve or answer: those are version-pinned item paths with their own
  // contracts. Only this server's own session can ack its messages.
  server.registerTool(
    'ack_message',
    {
      description: 'Acknowledge a message the human sent THIS session (from pending().messages) once you have acted on it: done, declined, or taken on as tracked work. outcome is the one line the human sees: what you did, what you declined and why, or where you are tracking it. Until acked, a message comes back on every pending(). If you are a subagent, do not ack or act on messages: return them verbatim to your parent. Returns {ok:true}, or {ok:false, reason}: not_open with status "withdrawn" means the human took it back (stop if you have not finished); not_found means it is not a message to this session.',
      inputSchema: {
        id: z.string().min(1),
        outcome: z.string().min(1).max(MESSAGE_MAX_OUTCOME).refine((value) => value.trim() !== '', 'outcome must not be blank'),
      },
    },
    async ({ id, outcome }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const result = mailbox(me) ? ackMessage(db, { id, session: me.id, outcome }) : { ok: false as const, reason: 'not_found' as const }
      const reply = result.ok ? { ok: true } : result
      return { content: [{ type: 'text', text: JSON.stringify(reply) }] }
    },
  )

  // issue #612 — the work the human asked THIS session to do. The session is never an
  // argument: every call is scoped to this server's own session, and another session's
  // request reads not_found. The store decides each transition and writes the hand-off
  // or outcome item in the same transaction.
  server.registerTool(
    'request',
    {
      description:
        `Track what the human asked THIS session to do, so nothing they hand you is lost. One request is one piece of work they asked for. With the Claude Code hooks, every prompt they submit opens an UNFILED request, and the hook names its id. File each one as soon as you know what it is: action "file" with as:"new" and a short title for new work, as:"part_of" with parent (an open request's id) when it adds to work in hand, or as:"reply" when it asks for no new work (an answer, a yes, a question about what you just did); a reply is never shown. Use action "open" with a title for work they asked for where no hook opened a request, such as an Inbox message you take on. Keep their view current with action "update" and a one-line note at real progress, not at every step. When the work ends, action "close" with a one-line outcome: state "done" (the default) or "dropped" (say why). Work finished in the same turn it was asked needs only this one call: close the unfiled request with a title and an outcome. Set review:true with next_step when they should look at or try the result: it goes to their Needs you until they acknowledge it, and that IS the hand-off, so do not also flag a milestone for it. A done outcome shows in their Just landed and in Find. An id is the full id or its first 8 characters. status says what phase you are in now; request says what was asked and where it stands. A subagent never files, updates or closes a request: it reports to its parent, which does. pending() returns this session's unfiled and open requests in requests, and the reviews they acknowledged since your last poll in requests_acknowledged, once. Returns {ok:true, request:{id, short, state, title, note}} or {ok:false, reason}: not_found, ambiguous_id, not_unfiled (filed already; its state is returned), not_open, parent_not_open, title_required, next_step_required, too_many_open.`,
      inputSchema: {
        action: z.enum(['file', 'open', 'update', 'close']),
        id: z.string().min(1).optional().describe('The request: its full id or its first 8 characters. Needed by file, update and close.'),
        as: z.enum(['new', 'part_of', 'reply']).optional().describe('file only: new work, more on an open request (needs parent), or no new work.'),
        title: z.string().optional().describe('One short line naming the work, at most 120 characters after trimming. Needed by open and by file as new, and by close on an unfiled request.'),
        parent: z.string().min(1).optional().describe('file as part_of only: the id of an open request of this session.'),
        issue: z.string().max(300).optional().describe(`The GitHub issue this is about (open, file as new, update). Accepted forms: ${ISSUE_FORMS}.`),
        note: z.string().optional().describe('A one-line note on where the work stands, at most 240 characters after trimming; "" clears it on update. Not an input of close.'),
        outcome: z.string().optional().describe('close only, required: one line saying what happened (for dropped, why), at most 240 characters after trimming.'),
        state: z.enum(['done', 'dropped']).optional().describe('close only: done (the default) or dropped.'),
        review: z.boolean().optional().describe('close only: true when the human should look at or try the result; needs next_step.'),
        next_step: z.string().optional().describe('close with review:true only: the ONE concrete action the human should take, at most 180 characters after trimming. Start with a verb.'),
      },
    },
    async ({ action, id, as, title, parent, issue, note, outcome, state, review, next_step }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      // #705 review: every opencode call without a session id shares this session
      if (!mailbox(me)) return { content: [{ type: 'text', text: JSON.stringify({ ok: false, reason: 'no_session' }) }] }
      const need = (what: string, value: string | undefined): string => {
        if (value === undefined || value === '') throw new Error(`request ${action} needs ${what}`)
        return value
      }
      // close takes no note or issue: an unreadable issue there must not throw
      const link = action === 'close' || issue === undefined ? undefined : normalizeIssue(issue, s.repo)
      let result: object
      if (action === 'open') {
        // a missing title is the refusal file as new gives, not a tool error
        result = openAgentRequest(db, { session: me.id, project: s.project, stream: s.stream, agent: s.agent, title: title ?? '', note, issue: link })
      } else if (action === 'file') {
        if (as === undefined) throw new Error('request file needs as: new, part_of or reply')
        result = fileRequest(db, { session: me.id, id: need('an id', id), as, title, parent, note, issue: link })
      } else if (action === 'update') {
        result = updateRequest(db, { session: me.id, id: need('an id', id), title, note, issue: link })
      } else {
        const text = need('an outcome', outcome)
        if (review && state === 'dropped') throw new Error('request close: a dropped request cannot be sent for review; use state "done" with review:true, or drop it without review')
        // the scope fields flag stamps on an item, for the item a done or review close writes
        // the item carries the scope at close, every field from this one moment, as flag stamps its items
        const stream = s.stream
        result = closeRequest(db, {
          session: me.id, id: need('an id', id), outcome: text, state, review, next_step, title,
          scope: state === 'dropped' ? undefined : {
            project: s.project, stream, agent: s.agent,
            repo: s.repo, issue_ref: me.scope.issueFor(stream), head_repo: s.repo ? me.scope.headFor(stream) : null, repo_root: me.scope.rootFor(),
          },
        })
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    },
  )

  server.registerTool(
    'pending',
    {
      description:
        'Poll for human responses in this project — the ONE polling call. Returns {items, rows, messages}. Items include open questions plus unpicked annotations on open notes/milestones. Informational feedback (including a clear: empty annotation with annotated_at) normally leaves this queue after pickup; it does not create human attention or auto-resolve the item. Use pending({item_id:id}) to re-read one current open item even after pickup, including its response_revision; this targeted read returns no board rows or messages. Pickup means handed to a reader, not acted on by the intended session, and informational feedback has no new automatic host-wake guarantee. Questions reappear until resolve; blocked rows until status changes. Read reply_kind/annotation_kind: answer = act normally; clarify = rewrite the ask; decline = cancel and record an outcome. handled_at means the human completed their task; snoozed_until means they deferred it; pinned_at means they set it aside with no time: keep the ask open and do not re-ask; an answer still arrives through pending(). When the item itself is complete, resolve with outcome and expected_response_revision from the exact response handled; move a board row out of blocked with outcome, or use board_advance for its next human step. Changed snapshots are withheld rather than handing over superseded words. messages are the human’s instructions to THIS session (never another’s), oldest first, re-delivered on every poll until you call ack_message({id, outcome}): act on each as if typed in your terminal, then ack it. A subagent returns messages verbatim to its parent and never acts on or acks them. Copilot and OpenCode: with no message waiting, the reply may carry message_watch; the top-level agent launches its shell_command as the specified detached background task (OpenCode: the shell tool with background true) before ending its turn, so a later message wakes the session, and follows its on_completion. It is omitted while one runs. The default reply is lean: ids, titles, the human’s words, revision tokens and each row’s status, note and next step, and none of the agent’s own detail, options or context; full:true or item_id returns the whole item. Human text is never trimmed. Agent context is handed over once per SERVER PROCESS, recoverable with pending({full:true}), pending({item_id:id,full:true}), or board_get({title, full:true}); context_chars counts UTF-16 code units.',
      inputSchema: TOOL_SCHEMAS.pending,
    },
    async (args, extra) => {
      const { project, item_id } = args
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const responseProject = project ?? s.project
      refuseReserved(responseProject)
      // #641 — reading another project would also stamp its answers as
      // delivered, so a fixed registration refuses it instead of ignoring it
      if (fixedProject !== undefined && responseProject !== fixedProject) {
        throw new Error(`this registration's sessions are fixed to ${fixedProject}; pending can read only ${fixedProject}`)
      }
      // the default reply is lean (leanItem, leanRow in src/inbox-tools.ts) and carries no context, so it records none as handed over;
      // full and item_id are the recovery reads and keep the whole shapes
      const lean = args.full !== true && item_id === undefined
      // the items and board rows, their delivery stamps and their shaping (issues #37, #42)
      const { result: answers } = runTool(me, 'pending', args, s, lean ? NO_LEDGER : ledger)
      // shared project (task 3.2): a joined project's own questions and steps are on the hub. Its items and
      // rows follow this Mac's, its agent context handed over once per process as this Mac's is, and the
      // answers delivered to this session are marked seen here: this session's only, so another session's
      // wake is kept. Unreachable, the local parts still go, with the reason.
      let hub: { items: Array<Record<string, unknown>>; rows: Array<Record<string, unknown>> } | { error: string } | undefined
      if (joinOf(responseProject)) {
        try {
          const { result } = await callHub(me, 'pending', args, s, responseProject)
          const items = records(result['items'])
          const rows = records(result['rows'])
          seeSharedAnswers(db, me.id, [
            ...items.filter(hubItemAnswered).map((item) => `item:${String(item['id'])}`),
            ...rows.filter(hubRowAnswered).map((row) => `row:${String(row['row_id'])}:${String(row['action_version'])}`),
          ])
          hub = lean ? { items, rows } : {
            items: items.map((item) => handOver(item, itemKey(String(item['id'])), args.full)),
            rows: rows.map((row) => handOver(row, rowKey(String(row['row_id'])), args.full)),
          }
        } catch (error) {
          hub = { error: error instanceof Error ? error.message : String(error) }
        }
      }
      // issue #411 — the human's messages to THIS server's session, and only
      // its own: the session is never an argument. Stamped before they are
      // read back, so delivered_at is the first delivery, and a message
      // withdrawn in between is dropped. A targeted read carries none, as it
      // carries no rows. Re-delivered until ack_message; never trimmed.
      let messages: Array<{ id: string; text: string; sent_at: string; delivered_at: string | null; project: string }> = []
      if (item_id === undefined && mailbox(me)) {
        const handed = new Set(listPendingMessages(db, me.id)
          .filter((m) => markMessageDelivered(db, m.id, me.id, s.agent)).map((m) => m.id))
        messages = listPendingMessages(db, me.id).filter((m) => handed.has(m.id))
          .map((m) => ({ id: m.id, text: m.text, sent_at: m.created_at, delivered_at: m.delivered_at, project: m.project }))
      }
      // issue #612 — this server's session's unfiled and open requests (on every poll, until
      // filed or closed) and the reviews the human acknowledged (handed over once). The
      // session is never an argument, and a targeted read carries neither key.
      const requestKeys = item_id === undefined && !mailbox(me) ? { requests: [], requests_acknowledged: [] } : item_id === undefined ? (() => {
        const page = listSessionRequests(db, me.id)
        return { requests: page.requests, ...(page.more > 0 ? { requests_more: page.more } : {}), requests_acknowledged: markAcksDelivered(db, me.id) }
      })() : {}
      const items = hub !== undefined && 'items' in hub ? [...(answers.items as Array<Record<string, unknown>>), ...hub.items] : answers.items as Array<Record<string, unknown>>
      const rows = hub !== undefined && 'rows' in hub ? [...(answers.rows as Array<Record<string, unknown>>), ...hub.rows] : answers.rows as Array<Record<string, unknown>>
      const leanScope = { project: s.project, stream: s.stream, agent: s.agent, session: me.id, read: responseProject }
      return {
        content: [{ type: 'text', text: JSON.stringify({
          items: lean ? items.map((item) => leanItem(item, leanScope)) : items,
          rows: lean ? rows.map((row) => leanRow(row, leanScope)) : rows,
          messages,
          ...(lean ? Object.fromEntries(Object.entries(requestKeys).filter(([key, value]) => key === 'requests_more' || (Array.isArray(value) && value.length > 0))) : requestKeys),
          ...(hub !== undefined && 'error' in hub ? { shared_error: hub.error } : {}),
          // a driver pings only this Mac's answers: one on the hub never reaches it, so a joined project is not "pushed"
          ...(hub === undefined && pushedWake(me) ? { woken: 'pushed' } : {}),
          ...(item_id === undefined && messages.length === 0 ? messageWatch(s.agent, me) : {}),
        }) }],
      }
    },
  )

  // issue #29 — the second answer channel. A question flagged here is the SAME
  // question you asked in chat, so an answer given out loud has to land on the
  // item too, or the human keeps seeing an open question they already settled.
  server.registerTool(
    'answer',
    {
      description:
        'Record an answer the HUMAN gave you in CHAT onto one of your open inbox questions, so the inbox stops showing it unanswered. This is NOT for answering your own question — if the question became moot, call resolve instead; writing an answer here removes the item from the human’s attention list, so inventing one hides a real question from them. id comes from flag’s return value or from pending. Returns {ok:true, response_revision}, or {ok:false, reason} — reason "unread_inbox_answer" means they ALSO answered in the inbox and you have not read it: that answer is returned alongside the refusal and it wins, so follow it, and call pending() so the card stops telling them you are still waiting to read it. Other reasons: "empty" (no text), "not_found", "not_a_question", "not_open", "not_yours" (the question is another person’s). Recording an answer is not resolving — once you have acted on it, call resolve with expected_response_revision from this successful result or the pending response you handled.',
      inputSchema: TOOL_SCHEMAS.answer,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      // no project scope check on purpose (see src/inbox-tools.ts)
      const hub = hubById(me, args.id)
      if (hub) return textResult((await callHub(me, 'answer', args, hub, hub.project)).result)
      return textResult(runTool(me, 'answer', args).result)
    },
  )

  server.registerTool(
    'status',
    {
      description:
        'Ephemeral "what am I doing right now" for the human\'s Agents view — NOT for what was asked (use request) or for plans (use boards) or attention (use flag). Call at meaningful PHASE changes only, not every step: starting a long effort, entering a new phase, fanning out subagents, wrapping up. children is a full-replace list of the subagents you are running ({name, doing, state?}) — resend the current set whenever it changes; the human sees them listed on your card. Times are stamped server-side; never call this just because time passed. Call with done:true when the effort ends — your card reverts to idle presence; for Copilot and OpenCode it may return message_watch, which you launch as pending() describes. Your session stays listed for as long as it is running, but the CLAIM decays: after ~30 minutes with no MCP calls from you at all, "doing" reverts to open on its own. The exception is waiting on workers: while your last status call lists a child that is not finished (a child with no state counts as running; done, finished, merged, passed, shipped, resolved, closed, skipped, cancelled, failed and stopped do not), the claim holds for at most 3 hours after that call instead. Mark finished children done, or send done:true, so the hold ends; a status call that lists no running child ends it too. You do not need to keep it alive — just say what you are doing at your next real phase change, and it re-asserts instantly.',
      inputSchema: {
        doing: z.string().min(1).optional().describe('A short, recognizable task name in plain language, such as "Fixing missed Inbox replies". Report actual work, not a PR hash or a review transcript.'),
        detail: z.string().optional().describe('One sentence about the current step or what remains. This is a self-reported update, not automatic tracking of every agent.'),
        children: z.array(z.object({ name: z.string().min(1), doing: z.string(), state: z.string().optional() })).max(32).optional(),
        done: z.boolean().optional(),
      },
    },
    async ({ doing, detail, children, done }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      // Both writes carry the build too (#197): if the day-old sweep removed this
      // row while the machine slept, the next status call recreates it whole.
      if (done) {
        // the effort is over but the session lives on — revert to open presence
        upsertActivity(db, { session: me.id, project: s.project, stream: s.stream, agent: s.agent, doing: 'open', idle: true, children: [], ...build, ...receives(me), ...host(), ...place(), ...hostOf(me) })
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...messageWatch(s.agent, me) }) }] }
      }
      if (!doing) throw new Error('doing is required unless done: true')
      upsertActivity(db, { session: me.id, project: s.project, stream: s.stream, agent: s.agent, doing, detail, children, ...build, ...receives(me), ...host(), ...place(), ...hostOf(me) })
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
    },
  )

  server.registerTool(
    'register',
    {
      description:
        'Override the auto-inferred project/stream for this session when detection is wrong. repo ("owner/name" on github.com) and issue (a number) override the source link the inbox shows beside your items — set issue when the branch name does not name it.',
      inputSchema: {
        project: z.string().optional(),
        stream: z.string().optional(),
        repo: z.string().optional(),
        issue: z.number().int().positive().optional(),
      },
    },
    async ({ project, stream, repo, issue }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      if (project !== undefined) refuseReserved(project)
      me.scope.override({ project, stream, repo, issue })
      const patch = Object.fromEntries(Object.entries({ project, stream, repo, issue }).filter(([, value]) => value !== undefined)) as ScopePatch
      me.overrides = { ...me.overrides, ...patch }
      registerPresence(me)
      return { content: [{ type: 'text', text: scopeReport(me) }] }
    },
  )

  server.registerTool(
    'whoami',
    { description: 'Report this session’s current project/stream/agent scope.', inputSchema: {} },
    async (_args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      // shared project (task 3.2): a joined project names the other Mac its questions and plans live on
      const joined = joinOf(me.scope.get(clientName()).project)
      const report = scopeReport(me)
      return { content: [{ type: 'text', text: joined === null ? report : JSON.stringify({ ...JSON.parse(report) as object, shared_with: joined.hubLabel }) }] }
    },
  )

  server.registerTool(
    'guide',
    { description: GUIDE_TOOL_DESCRIPTION, inputSchema: GUIDE_INPUT },
    async ({ page }, extra) => {
      heartbeat(callSession(extra))
      if (page === undefined) return textResult({ pages: guideList() })
      const found = guideRead(page)
      if (found === null) throw new Error(`no guide page ${page}`)
      return textResult(found)
    },
  )

  server.registerTool(
    'board_upsert',
    {
      description:
        'Create or refresh a tracking board. Idempotent by title; rows match stable labels and omitted ROWS are deleted. The result carries the new board_version and each row’s revision, so your next edit needs no board_get. Every existing board MUST carry board_version and every existing row MUST carry its current revision from board_get/pending; stale snapshots abort the whole write. blocked means waiting on the HUMAN and is itself the ask — ONE ASK, ONE SURFACE, never a duplicate question item. Every blocked row requires note (TL;DR), next_step, action_owner and impact; decision/approval requires 2-4 options, task omits options. A failing test, missing build, another PR or long job is partial/tracked, never blocked. context is collapsed background. Omitted agent fields preserve stored values; context:"", next_step:"" and options:[] clear deliberately. Routine re-sends never erase the human annotation or handled_at ("I did my part"). When acknowledging a response, move the row out of blocked and include outcome; when another human step follows, use board_advance. issue pins the plan to a GitHub issue, outranking its PR and branch issue; rows[].issue links a row. rows[].waits_on names the other rows of this plan a row waits on (omitted keeps, [] clears). ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: TOOL_SCHEMAS.board_upsert,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      if (joinOf(s.project)) {
        const { result, asks } = await callHub(me, 'board_upsert', args, s, s.project)
        const wake = wakeHost(s.agent)
        const watches = wake ? asks.filter((key) => key.startsWith('row:')).map((key) => sharedWatch(wake, key, s.project)) : []
        return textResult({ ...result, ...(watches.length ? { watches } : {}) })
      }
      const { caller, result, newAsks } = runTool(me, 'board_upsert', args, s)
      const pushed = newAsks !== undefined && pushedWake(me)
      const wake = wakeHost(caller.agent)
      const watches = wake && newAsks?.length && !pushed ? newAsks.map((ask) => rowWatchFor(wake, ask, caller.project)) : []
      return textResult({ ...result, ...(watches.length ? { watches } : {}), ...(pushed ? { woken: 'pushed' } : {}) })
    },
  )

  server.registerTool(
    'board_row',
    {
      description:
        'Update or add ONE board row by stable label. The result carries the new board_version and this row’s revision, so your next edit needs no board_get. Existing rows require expected_revision from board_get/pending; a stale revision is refused. Omitted fields preserve the current value. blocked means the row needs the HUMAN and nobody else; it requires note, next_step, action_owner and impact. decision/approval requires 2-4 options; task omits options. The row is the ask — ONE ASK, ONE SURFACE, never a duplicate question item. A failing test, missing build or another PR is partial/tracked, not blocked. After pending delivers answer/clarify/decline/handled_at, either move the row out of blocked with outcome or use board_advance for the next human step. A nonblocked→blocked transition is a NEW request and archives the prior action. issue links the row to a GitHub issue; waits_on names the other rows of this plan it waits on. ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: TOOL_SCHEMAS.board_row,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      if (joinOf(s.project)) {
        const { result, asks } = await callHub(me, 'board_row', args, s, s.project)
        return textResult({ ...result, watch: hubRowWatch(s, asks, args.label) })
      }
      const { caller, result, newAsk } = runTool(me, 'board_row', args, s)
      const pushed = newAsk !== undefined && pushedWake(me)
      const wake = wakeHost(caller.agent)
      const watch = wake && newAsk?.kind === 'row' && !pushed ? rowWatchFor(wake, newAsk, caller.project) : undefined
      return textResult({ ...result, watch, ...(pushed ? { woken: 'pushed' } : {}) })
    },
  )

  server.registerTool(
    'board_advance',
    {
      description:
        'Advance an existing board row into its NEXT human action without changing its stable label. The result carries the new board_version and row revision, so your next edit needs no board_get. Use this after the human answered/declined/requested clarification and more human work remains. It atomically archives the prior step (including their response and pickup state), clears the old response/snooze/outcome, increments action_version, and installs a fresh blocked action. board_version and expected_revision are required so a sibling agent cannot overwrite newer board, human or agent state. action_owner=task must omit options; decision/approval requires 2-4 options. The row keeps its GitHub issue link and waits_on. ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: TOOL_SCHEMAS.board_advance,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      if (joinOf(s.project)) {
        const { result, asks } = await callHub(me, 'board_advance', args, s, s.project)
        return textResult({ ...result, watch: hubRowWatch(s, asks, args.label) })
      }
      const { caller, result, newAsk, board } = runTool(me, 'board_advance', args, s)
      // board_advance never restamps the plan's session (#306), so the driver
      // pings this answer only when this session already wrote the plan
      const pushed = result.ok === true && board?.session === me.id && pushedWake(me)
      const wake = wakeHost(caller.agent)
      const watch = wake && newAsk?.kind === 'row' && !pushed ? rowWatchFor(wake, newAsk, caller.project) : undefined
      return textResult({ ...result, watch, ...(pushed ? { woken: 'pushed' } : {}) })
    },
  )

  server.registerTool(
    'board_archive',
    {
      description: 'Archive a finished tracking board so it drops off the human’s active view. Resolved by title within this project.',
      inputSchema: TOOL_SCHEMAS.board_archive,
    },
    async (args, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = me.scope.get(clientName())
      if (joinOf(s.project)) return textResult((await callHub(me, 'board_archive', args, s, s.project)).result)
      return textResult(runTool(me, 'board_archive', args, s).result)
    },
  )

  server.registerTool(
    'board_get',
    {
      description:
        'Read a tracking board before updating one you have not written in this session; your own writes return the new board_version and row revision, so chain them without a read. pending() already delivers human responses/handled_at. With a title: full row state with null and empty fields left out; without: a summary of active boards. Board revision protects full snapshots/archive state; row revision is the CAS token for board_row/board_advance; action_version numbers chained steps. history_count says prior steps exist but history text is viewer-only and never sent to agents. Human response fields are returned whenever set; when one is absent, there is no response. A response changed during the read triggers a fresh snapshot; if it keeps changing, retry the read after the tool error. Rows are never silently omitted from a board snapshot. Agent context is replaced by context_chars unless a titled read uses full: true (its size is UTF-16 code units, so an emoji counts 2). A titled read echoes each plan pin and row link as issue ("owner/name#N") and each row’s waits_on (the labels of the rows it waits on, as stored) when it has one, and, when the viewer has cached GitHub data, adds issue_rel: { key, parent?, children?: { total, done }, waits_on_issues?, unblocks?, checked_at, stale, unavailable } — keys and counts only, never titles. issue_rel.waits_on_issues holds GitHub issue keys: that issue’s OPEN blockers on GitHub ("blocked by"), sorted, at most 50; issue_rel.unblocks counts the open issues it blocks. Both appear only while GitHub’s dependency data for that issue is known and at most 7 days old, so their absence means unknown, never none. They are read-only and distinct from the row’s own writable waits_on step labels: never copy issue keys into waits_on, and a GitHub dependency is never a reason to mark a row blocked (waiting on another issue is tracked or partial).',
      inputSchema: TOOL_SCHEMAS.board_get,
    },
    async (args, extra) => {
      const { title, watch } = args
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const wake = wakeHost(s.agent)
      if (watch && (title === undefined || wake === null)) {
        throw new Error('watch requires a board title and a Copilot or OpenCode client; other hosts use their hook adapter')
      }
      if (joinOf(s.project)) {
        const { result } = await callHub(me, 'board_get', args, s, s.project)
        // a re-arm watches this person's own blocked steps (no `by`), as the owner's server watches the owner's
        const watches = watch && wake && result['status'] === 'active'
          ? records(result['rows'])
            .filter((row) => row['status'] === 'blocked' && row['by'] === undefined && !(row['watch_stopped_at'] != null && row['watch_stopped_until'] == null))
            // the hub's text: a row whose id or action_version does not make an ask's key gets no watch, and
            // its id and label go nowhere (a key reaches the shell_id and the mirror)
            .map((row) => ({ row, key: `row:${String(row['id'])}:${String(row['action_version'])}` }))
            .filter(({ key }) => SHARED_ASK_KEY.test(key))
            .map(({ row, key }) => {
              recordSharedAsk(db, key, s.project, me.id)
              return sharedWatch(wake, key, s.project, typeof row['label'] === 'string' ? row['label'] : undefined)
            })
          : undefined
        return textResult({ ...result, ...(watches ? { watches } : {}) })
      }
      // the delivery stamps, the retried snapshot and its shaping (issues #37, #42)
      const { result, board } = runTool(me, 'board_get', args, s)
      // a driver pings only rows of plans this session wrote (boards.session)
      const pushed = watch === true && board?.session === me.id && pushedWake(me)
      const watches = watch && wake && !pushed && board?.status === 'active'
        // shared project: this server speaks for the owner, so it watches only the owner's steps,
        // never another person's on the same plan
        ? board.rows.filter((row) => row.status === 'blocked' && (row.person ?? null) === null)
          .map((row) => ({ row, ask: rowWatchedAsk(row) }))
          .filter(({ ask }) => !watchStoppedForGood(ask))
          .map(({ row, ask }) => rowWatch(wake, row, s.project, ask))
        : undefined
      return textResult({ ...result, ...(watches ? { watches } : {}), ...(pushed ? { woken: 'pushed' } : {}) })
    },
  )

  return server
}
