import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InitializeRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { InitializeRequest, InitializeResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { insertItem, isHandoffInput, markItemWatchIssued, markRowWatchIssued, resolveItem, listPending, markReplySeen, markItemAnnotationDelivered, answerItem, upsertBoard, updateBoardRow, advanceBoardRow, findBoard, archiveBoard, getBoard, getBoardByTitle, listBoards, markBoardRead, markAnnotationDelivered, markHandledDelivered, listPendingRows, upsertActivity, endActivity, touchActivity, recordActivityCall, listIssueSnapshots, listSourceLinks, listPendingMessages, markMessageDelivered, ackMessage, setActivityPlace, MESSAGE_MAX_OUTCOME, closeRequest, fileRequest, listSessionRequests, markAcksDelivered, openAgentRequest, updateRequest, getItem, isDrivenSession, messageWatchRunning, listSharedFilesFor } from './store.js'
import { isReservedProject } from '../public/reserved-projects.js'
import type { ActionOwner, BoardRow, BoardWithRows, IssueLink, QuestionOption } from './store.js'
import { makeContextLedger, deliverContext, shapeBoard, summariseBoard, rowKey, itemKey, agentItem, withSharedFiles } from './shape.js'
import type { BoardIssueRelations } from './shape.js'
import { issueRelations } from './issue-graph.js'
import { issueKey, issueKeyFor } from '../public/issue-key.js'
import { indexLinks, linkFor } from '../public/source.js'
import { makeScope } from './scope.js'
import { hostSessionOf, makeHostSessions } from './host-session.js'
import {
  copilotMessageWatchLaunch, copilotWatchLaunch, opencodeMessageWatchLaunch, opencodeWatchLaunch, rowWatchedAsk, sessionServerLive,
  wakeHost, watchStoppedForGood,
} from './watch.js'
import type { WakeHost, WatchLaunchOptions } from './watch.js'
import type { WatchedAsk } from './watch.js'
import { AGENT_INBOX_VERSION } from './version.js'
import { detectServerSource } from './server-source.js'
import { inferAgent, inferProcessArgs, OPENCODE_AGENT } from './infer.js'
import { realPlaceSource, startPlaceRefresh } from './session-place.js'
import type { PlaceSource } from './session-place.js'
import { CHANNEL_CAPABILITY, CHANNEL_INSTRUCTIONS, CHANNEL_METHOD, namesChannel, startChannelPush } from './channel.js'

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

// Issue #103 PR2 (§10) — every accepted way to name an issue, normalized to
// `owner/name#N`. Anything else is refused with the list, never guessed.
const ISSUE_FORMS = 'owner/name#123; #123 or 123 (this session’s GitHub repository); https://github.com/owner/name/issues/123; or "" to clear'

function normalizeIssue(value: string, sessionRepo: string | null): IssueLink | null {
  if (value === '') return null
  const text = value.trim()
  const qualified = /^([\w.-]+\/[\w.-]+)#([1-9]\d{0,9})$/.exec(text)
    ?? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d{0,9})\/?$/i.exec(text)
  const bare = /^#?([1-9]\d{0,9})$/.exec(text)
  let why = 'is not an issue reference'
  if (bare && !sessionRepo) why = 'needs a repository, and this session has no GitHub repository'
  const repo = qualified ? qualified[1]! : bare && sessionRepo ? sessionRepo : null
  const number = Number(qualified ? qualified[2] : bare?.[1])
  if (repo !== null) {
    if (issueKey(repo, number)) return { repo: repo.toLowerCase(), number }
    why = 'is not a valid GitHub issue'
  }
  throw new Error(`issue "${value}" ${why}. Accepted forms: ${ISSUE_FORMS}`)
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
    { capabilities: { experimental: { [CHANNEL_CAPABILITY]: {} } }, instructions: CHANNEL_INSTRUCTIONS },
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
    const me = hostSession === null ? processSession : hostSessions.get(hostSession)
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
    for (const each of sessionIds()) livenessTick(db, each)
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

  const responseOption = z.object({
    label: z.string().min(1),
    detail: z.string().optional(),
    recommended: z.boolean().optional(),
  })
  const actionOwner = z.enum(['decision', 'task', 'approval']).describe(
    'Who owns the human-facing action: decision = the human chooses; task = the human performs it; approval = the human approves and the agent acts.',
  )
  const impactField = z.string().max(180).describe('Why this matters now: the one downstream result or dependency this action unblocks.')
  const nextAfterField = z.string().max(180).describe('What happens immediately after the human responds or completes the task.')
  const summaryDescription = 'TL;DR: one sentence in plain language explaining what changed, what is not finished, or what needs a decision. Write for someone returning without the technical history. Example: "The release is ready, but still needs your approval." Put commit hashes, file paths, test counts, and technical terms such as CAS or converged in context, not the summary.'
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
  // refuses a scope, a project argument or an item id in one.
  const refuseReserved = (project: string): void => {
    if (isReservedProject(project)) {
      throw new Error(`project "${project}" is reserved for Agent Inbox; agents cannot read or write it`)
    }
  }
  const agentScope = (me: CallSession) => {
    const s = me.scope.get(clientName())
    refuseReserved(s.project)
    return s
  }
  const refuseReservedItem = (id: string): void => {
    const item = getItem(db, id)
    if (item) refuseReserved(item.project)
    // a relay connection's ask belongs to that connection alone (docs/relay.md), wherever it is filed
    if (item?.relay_conn) throw new Error('this item belongs to a relay connection; agents cannot answer or close it')
  }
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

  const requireActionShape = (
    label: string,
    owner: ActionOwner | null | undefined,
    impact: string,
    options: QuestionOption[] | null | undefined,
  ): void => {
    if (!owner || !impact.trim()) {
      throw new Error(`"${label}" requires action_owner and a one-line impact`)
    }
    const count = options?.length ?? 0
    if (owner === 'task' && count > 0) {
      throw new Error(`task "${label}" must omit options`)
    }
    if (owner !== 'task' && (count < 2 || count > 4)) {
      throw new Error(`${owner} "${label}" requires 2-4 options`)
    }
  }

  server.registerTool(
    'flag',
    {
      description:
        'Raise an item for the human. Use kind="question" whenever you are about to STOP and WAIT on the human — a decision, a missing credential, an ambiguity you cannot resolve, or a recommendation / next step you are ending your turn on ("recommend X — go?", "want me to ...?", "say the word"). ONE ASK, ONE SURFACE: if an existing board row already represents this same dependency, set that row to blocked instead and DO NOT create a question item; use a question item only when no existing board row owns the ask. The test is not whether you are mid-conversation; it is whether your next move depends on their answer — such a moment left only in chat is invisible, so flag it. kind="note" = a non-blocking assumption/caveat/workaround; kind="done" = a finished milestone, used sparingly. If next_step is a real action for the human (review this, try that), the item is a HAND-OFF: it goes to their Needs you until they acknowledge it, so use it whenever you hand work back. A next_step that STARTS WITH "No action" (or is "None", "N/A", "Nothing" or "FYI") is an announcement and is kept as a finished milestone: write exactly "No action" for one. A question must carry: title = the ask, detail = one-sentence TL;DR, next_step = ONE concrete human action, action_owner = decision (they choose) | task (they do it) | approval (they approve and the agent acts), impact = why it matters now, and optional next_after = what immediately follows. decision/approval requires 2-4 options (recommendation first); task must omit options. Put all history, reasoning, files, PRs and links in collapsed context. Copilot and OpenCode question responses include a `watch` launch contract: immediately run its `shell_command` as a detached background task (OpenCode: the shell tool with background true) using the returned values; on completion call pending() as its on_completion says. A timeout is not an answer: re-run the same command, which waits longer each time; if the human asked you to stop waiting, do not re-arm. One question, two channels: if the human answers in chat, record it with answer. project/stream/agent are inferred automatically.',
      inputSchema: {
        kind: z.enum(['question', 'note', 'done']),
        title: z.string().min(1).max(120),
        detail: z.string().min(1).max(240).describe(summaryDescription),
        next_step: z.string().min(1).max(180).describe('The ONE concrete action the human should take now. Start with a verb; use "No action" for informational items.'),
        action_owner: actionOwner.optional(),
        impact: impactField.optional(),
        next_after: nextAfterField.optional(),
        context: z.string().optional(),
        stream: z.string().optional(),
        options: z
          .array(responseOption)
          .max(4)
          .optional(),
      },
    },
    async ({ kind, title, detail, next_step, action_owner, impact, next_after, context, stream, options }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      if (kind === 'question') requireActionShape(title, action_owner, impact ?? '', options)
      const s = agentScope(me)
      // issue #30 — a per-call `stream` override changes which BRANCH this item
      // was raised on, so the issue has to follow it. scope.issueFor owns the
      // override-then-infer precedence; branch-parsing policy never leaks in here.
      const branch = stream ?? s.stream
      const id = insertItem(db, {
        project: s.project,
        stream: branch,
        agent: s.agent,
        repo: s.repo,
        issue_ref: me.scope.issueFor(branch),
        // issue #157 — where the branch is pushed; only worth a git call when
        // there is a base repo to link against at all
        head_repo: s.repo ? me.scope.headFor(branch) : null,
        // issue #324 — the folder its repo-relative paths open against, read
        // live (worktrees and checkouts move); null when none is found
        repo_root: me.scope.rootFor(),
        // stamp the asking session so the viewer can tell "waiting" (this
        // session is still in /api/activity) from "parked" (agent long gone)
        session: me.id,
        kind,
        title,
        detail,
        next_step,
        action_owner,
        impact,
        next_after,
        context,
        options,
      })
      const pushed = kind === 'question' && pushedWake(me)
      const wake = wakeHost(s.agent)
      // issue #612: insertItem decided; say so, so the agent knows its flag asks the human
      const result = pushed
        ? { id, woken: 'pushed' }
        : kind === 'question' && wake
          ? { id, watch: itemWatch(wake, id, s.project) }
          : isHandoffInput(kind, next_step) ? { id, handoff: true } : { id }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    },
  )

  server.registerTool(
    'resolve',
    {
      description: 'Mark one of your own inbox items resolved once its work is complete or it became moot, not merely because you picked up an annotation. For ANY item with response/annotation history, pass expected_response_revision from the exact pending item or successful answer result you handled. Missing or stale revisions return ok:false (response_revision_required or response_changed): use pending({item_id:id}) to re-read the current open item, handle the correction, then retry with its revision. This also recovers informational feedback another reader already picked up and annotations the human cleared. Another caller reading new text never authorizes your older snapshot. Items with no response history can still be resolved without a revision. Include outcome as the one-line result so the human can see what happened.',
      inputSchema: {
        id: z.string(),
        outcome: z.string().max(240).optional(),
        expected_response_revision: z.number().int().nonnegative().optional()
          .describe('response_revision of the exact item response you handled, from pending or answer. Required after any reply or annotation history, including clears. Recover current state with pending({item_id:id}); never substitute a sibling’s revision without handling its response.'),
      },
    },
    async ({ id, outcome, expected_response_revision }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      refuseReservedItem(id)
      const result = resolveItem(db, id, outcome, { expectedRevision: expected_response_revision })
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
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
        'Poll for human responses in this project — the ONE polling call. Returns {items, rows, messages}. Items include open questions plus unpicked annotations on open notes/milestones. Informational feedback (including a clear: empty annotation with annotated_at) normally leaves this queue after pickup; it does not create human attention or auto-resolve the item. Use pending({item_id:id}) to re-read one current open item even after pickup, including its response_revision; this targeted read returns no board rows or messages. Pickup means handed to a reader, not acted on by the intended session, and informational feedback has no new automatic host-wake guarantee. Questions reappear until resolve; blocked rows until status changes. Read reply_kind/annotation_kind: answer = act normally; clarify = rewrite the ask; decline = cancel and record an outcome. handled_at means the human completed their task; snoozed_until means they deferred it; pinned_at means they set it aside with no time: keep the ask open and do not re-ask; an answer still arrives through pending(). When the item itself is complete, resolve with outcome and expected_response_revision from the exact response handled; move a board row out of blocked with outcome, or use board_advance for its next human step. Changed snapshots are withheld rather than handing over superseded words. messages are the human’s instructions to THIS session (never another’s), oldest first, re-delivered on every poll until you call ack_message({id, outcome}): act on each as if typed in your terminal, then ack it. A subagent returns messages verbatim to its parent and never acts on or acks them. Copilot and OpenCode: with no message waiting, the reply may carry message_watch; the top-level agent launches its shell_command as the specified detached background task (OpenCode: the shell tool with background true) before ending its turn, so a later message wakes the session, and follows its on_completion. It is omitted while one runs. Human text is never trimmed. Agent context is handed over once per SERVER PROCESS, recoverable with pending({full:true}), pending({item_id:id,full:true}), or board_get({title, full:true}); context_chars counts UTF-16 code units.',
      inputSchema: {
        full: z.boolean().optional(),
        project: z.string().min(1).optional().describe('Read responses for this project without changing the session scope. Use the project in a watcher launch contract after a restart or scope change.'),
        item_id: z.string().min(1).optional().describe('Re-read this open item in the selected project, including already-picked-up or cleared annotation state and its response_revision. Returns no board rows; add full:true to recover its agent-authored context.'),
      },
    },
    async ({ full, project, item_id }, extra) => {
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
      const items = listPending(db, responseProject, { includeInformational: true, itemId: item_id })
        .filter((it) => it.kind === 'question'
          ? markReplySeen(db, it.id, it.replied_at, it.response_revision, s.agent)
          : markItemAnnotationDelivered(db, it.id, it.response_revision, s.agent))
      // issue #37 — the human's board-row notes had NO delivery path: pending()
      // was items-only, so an agent following the contract perfectly still never
      // saw one. The store decides WHAT is still pending (gated on the row being
      // unacknowledged, not on the delivery stamp — see listPendingRows).
      //
      // This filter does exactly one thing, and it is not "deliver once": it
      // DROPS text the human replaced between the read above and the write here.
      // `markAnnotationDelivered` pins the version it was read at, so `false`
      // means the note is no longer what the human wrote — handing that over is
      // the harm, and the newer text stays queued for the next poll. A row that
      // was already delivered returns `true` and is handed over again on purpose.
      //
      // Two halves since #36 — the words and the "I did my part" mark — each
      // pinned to the version the read returned, and SHORT-CIRCUITED in that
      // order. If the annotation moved, the mark is left unstamped too, so a
      // dropped row is never half-recorded as delivered. (The reverse race
      // stamps the annotation on a row it then drops; the row is still blocked,
      // so the next poll carries both — at-least-once is what absorbs it.)
      const rows = item_id === undefined ? listPendingRows(db, responseProject).filter((r) => {
        const version = { row: r.revision, board: r.board_revision }
        if ((r.annotation || r.annotation_kind) && !markAnnotationDelivered(db, r.row_id, r.annotated_at, s.agent, version)) return false
        if (r.handled_at && !markHandledDelivered(db, r.row_id, r.handled_at, s.agent, version)) return false
        return true
      }) : []
      // issue #42 — at-least-once is about the HUMAN's words, not the agent's own
      // backstory. The annotation/reply comes back on every poll for as long as
      // #37 says it should; `context` is handed over on its first delivery out of
      // this PROCESS and reduced to `context_chars` after that. Shaped AFTER the
      // CAS filter above, so a row dropped for being stale is never recorded as
      // delivered.
      //
      // `full: true` is the recovery path for BOTH shapes, items included: the
      // ledger is per-process and a fan-out shares it, so an agent can hold a
      // `context_chars` for text a sibling consumed. Asking is always allowed and
      // always answered — that is what keeps the ledger an optimisation rather
      // than a delivery guarantee it cannot make.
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
      return {
        content: [{ type: 'text', text: JSON.stringify({
          // the shared location's copies of each card's files, after the shaping
          items: withSharedFiles(items.map((it) => deliverContext(agentItem(it), itemKey(it.id), ledger, { full })), (it) => it.id,
            listSharedFilesFor(db, 'item', items.map((it) => it.id))),
          rows: withSharedFiles(rows.map((r) => deliverContext(r, rowKey(r.row_id), ledger, { full })), (r) => r.row_id,
            listSharedFilesFor(db, 'row', rows.map((r) => r.row_id))),
          messages,
          ...requestKeys,
          ...(pushedWake(me) ? { woken: 'pushed' } : {}),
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
        'Record an answer the HUMAN gave you in CHAT onto one of your open inbox questions, so the inbox stops showing it unanswered. This is NOT for answering your own question — if the question became moot, call resolve instead; writing an answer here removes the item from the human’s attention list, so inventing one hides a real question from them. id comes from flag’s return value or from pending. Returns {ok:true, response_revision}, or {ok:false, reason} — reason "unread_inbox_answer" means they ALSO answered in the inbox and you have not read it: that answer is returned alongside the refusal and it wins, so follow it, and call pending() so the card stops telling them you are still waiting to read it. Other reasons: "empty" (no text), "not_found", "not_a_question", "not_open". Recording an answer is not resolving — once you have acted on it, call resolve with expected_response_revision from this successful result or the pending response you handled.',
      inputSchema: {
        id: z.string(),
        text: z.string(),
        context: z.string().optional(),
        kind: z.enum(['answer', 'clarify', 'decline']).optional(),
      },
    },
    async ({ id, text, context, kind }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      // no project scope check on purpose: an answering session's inferred project
      // can legitimately differ from the asking one (different cwd, subagent,
      // worktree), and losing the human's answer is worse than a cross-project
      // write only an id typo can cause. kind/status/precedence guard the rest.
      refuseReservedItem(id)
      const out = answerItem(db, id, text, context, kind)
      return { content: [{ type: 'text', text: JSON.stringify(out) }] }
    },
  )

  server.registerTool(
    'status',
    {
      description:
        'Ephemeral "what am I doing right now" for the human\'s Agents view — NOT for what was asked (use request) or for plans (use boards) or attention (use flag). Call at meaningful PHASE changes only, not every step: starting a long effort, entering a new phase, fanning out subagents, wrapping up. children is a full-replace list of the subagents you are running ({name, doing, state?}) — resend the current set whenever it changes; the human sees them listed on your card. Times are stamped server-side; never call this just because time passed. Call with done:true when the effort ends — your card reverts to idle presence; for Copilot and OpenCode it may return message_watch, which you launch as pending() describes. Your session stays listed for as long as it is running, but the CLAIM decays: after ~30 minutes with no MCP calls from you at all, "doing" reverts to open on its own, so a claim can never outlive the work. You do not need to keep it alive — just say what you are doing at your next real phase change, and it re-asserts instantly.',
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
      return { content: [{ type: 'text', text: scopeReport(me) }] }
    },
  )

  // Issue #44 — the six values are unchanged (they are in every existing DB, in
  // public/attention.js and in the CSS), but ONE of them is an escalation and
  // its name does not say so: "blocked" ordinarily means "blocked BY
  // something". The description rides on the FIELD, not just the tool, because
  // that is the text a model reads while filling in an enum — and the negative
  // example is the load-bearing half: the observed mistake was a row blocked on
  // a release candidate that did not exist yet, which no human could act on.
  // Issue #103 §8 — a GitHub dependency is never a human blocker; slice 2 §3.3
  // says the same of another step of the plan (`waits_on`).
  const NOT_BLOCKED_BY_DEPENDENCY = 'Waiting on another GitHub issue (GitHub\'s \'blocked by\') or on another step (`waits_on`) is tracked or partial, never blocked.'
  const rowStatus = z
    .enum(['done', 'partial', 'missing', 'tracked', 'na', 'blocked'])
    .describe(
      'Row status. done|partial|missing|tracked|na are descriptive. blocked is the ONE escalation: waiting on the HUMAN and nobody else. A blocked row requires note, next_step, action_owner and impact; decision/approval requires 2-4 options, task omits options. The row is the ask — ONE ASK, ONE SURFACE, never a duplicate question item. Work stuck on a failing test, missing build, another PR or long job is partial/tracked, NEVER blocked. ' + NOT_BLOCKED_BY_DEPENDENCY + ' Moving into blocked is a NEW request and archives the prior action; use board_advance when deliberately chaining the same stable row.',
    )
  const issueField = (what: string) => z.string().max(300).describe(
    `${what} Accepted forms: ${ISSUE_FORMS}. Stored and echoed as owner/name#N. Omitted keeps the stored link; "" clears it. board_advance and a move into blocked keep it. A PR that closes several issues is never guessed: link explicitly. Agent Inbox never edits GitHub relationships; use gh issue edit.`,
  )
  const rowIssue = issueField('The GitHub issue this row tracks: its only issue link.')
  // Issue #103 slice 2 (§4) — the agent's own sequencing of steps within one
  // plan. The store refuses unknown labels and cycles with the reason.
  const rowWaitsOn = z.array(z.string().min(1)).max(20).describe(
    'Labels of other rows in this plan that this row waits on: at most 20 entries as sent; duplicates collapse and order does not matter. Omitted keeps the stored list; [] clears it. board_advance and a move into blocked keep it. Each label you add must name another row of this plan: a row cannot wait on itself, and a write that would make the plan’s waits_on circular is refused. A label whose row is later removed is kept and draws nothing until a row with that label returns. waits_on never makes a row blocked and never asks the human for anything, so it never reaches their attention: a row that only waits on another step is tracked or partial; blocked remains for a separate human action.',
  )
  const rowNote = z.string().max(240).describe(summaryDescription)
  const rowNextStep = z.string().max(180).describe('The ONE concrete action the human should take now. Required and non-empty when status is blocked.')
  const rowOptions = z.array(responseOption).max(4)
    .refine((options) => options.length === 0 || options.length >= 2, 'options must be empty or contain 2-4 choices')
    .describe('For a decision-shaped blocked row, 2-4 direct choices; put the recommended choice first with recommended:true. Omit for a task the human must perform.')

  const requireBlockedShape = (
    label: string,
    status: string,
    note: string,
    nextStep: string,
    owner: ActionOwner | null | undefined,
    impact: string,
    options: QuestionOption[] | null | undefined,
  ): void => {
    if (status !== 'blocked') return
    if (!note.trim() || !nextStep.trim()) {
      throw new Error(`blocked row "${label}" requires a one-sentence note (TL;DR) and one concrete next_step`)
    }
    requireActionShape(label, owner, impact, options)
  }

  server.registerTool(
    'board_upsert',
    {
      description:
        'Create or refresh a tracking board. Idempotent by title; rows match stable labels and omitted ROWS are deleted. Every existing board MUST carry board_version and every existing row MUST carry its current revision from board_get/pending; stale snapshots abort the whole write. blocked means waiting on the HUMAN and is itself the ask — ONE ASK, ONE SURFACE, never a duplicate question item. Every blocked row requires note (TL;DR), next_step, action_owner and impact; decision/approval requires 2-4 options, task omits options. A failing test, missing build, another PR or long job is partial/tracked, never blocked. context is collapsed background. Omitted agent fields preserve stored values; context:"", next_step:"" and options:[] clear deliberately. Routine re-sends never erase the human annotation or handled_at ("I did my part"). When acknowledging a response, move the row out of blocked and include outcome; when another human step follows, use board_advance. issue pins the plan to a GitHub issue, outranking its PR and branch issue; rows[].issue links a row. rows[].waits_on names the other rows of this plan a row waits on (omitted keeps, [] clears). ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: {
        title: z.string().min(1),
        board_version: z.number().int().positive().optional().describe('Required for an existing board; use revision from board_get.'),
        issue: issueField('Pins this plan to a GitHub issue (for example an umbrella issue), outranking its PR and branch issue.').optional(),
        rows: z.array(z.object({
          label: z.string().min(1),
          status: rowStatus,
          revision: z.number().int().positive().optional().describe('Required for every existing row; use the row revision from board_get/pending.'),
          note: rowNote.optional(),
          next_step: rowNextStep.optional(),
          action_owner: actionOwner.optional(),
          impact: impactField.optional(),
          next_after: nextAfterField.optional(),
          options: rowOptions.optional(),
          outcome: z.string().max(240).optional(),
          context: z.string().optional(),
          issue: rowIssue.optional(),
          waits_on: rowWaitsOn.optional(),
        })).refine(
          (rows) => new Set(rows.map((row) => row.label)).size === rows.length,
          'row labels must be unique',
        ),
      },
    },
    async ({ title, board_version, issue, rows }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const issuePin = issue === undefined ? undefined : normalizeIssue(issue, s.repo)
      const linked = rows.map((row) => ({ ...row, issue: row.issue === undefined ? undefined : normalizeIssue(row.issue, s.repo) }))
      const existing = getBoardByTitle(db, s.project, title)
      if (existing && board_version === undefined) {
        throw new Error(`existing board "${title}" requires board_version ${existing.revision}`)
      }
      const newActions = new Map<string, number>()
      for (const row of rows) {
        const previous = existing?.rows.find((candidate) => candidate.label === row.label)
        if (previous && row.revision === undefined) {
          throw new Error(`existing row "${row.label}" requires revision ${previous.revision}`)
        }
        const newAsk = row.status === 'blocked' && previous?.status !== 'blocked'
        if (newAsk) newActions.set(row.label, (previous?.action_version ?? 0) + 1)
        requireBlockedShape(
          row.label,
          row.status,
          row.note ?? (newAsk ? '' : previous?.note ?? ''),
          row.next_step ?? (newAsk ? '' : previous?.next_step ?? ''),
          row.action_owner ?? (newAsk ? null : previous?.action_owner),
          row.impact ?? (newAsk ? '' : previous?.impact ?? ''),
          row.options ?? (newAsk ? null : previous?.options),
        )
      }
      const out = upsertBoard(db, {
        project: s.project,
        stream: s.stream,
        agent: s.agent,
        title,
        rows: linked,
        expectedVersion: board_version,
        repo: s.repo,
        issueRef: s.issue,
        headRepo: s.repo ? me.scope.headFor(s.stream) : null,
        // issue #324 — a null (none found) keeps the plan's stored folder
        repoRoot: me.scope.rootFor(),
        issuePin,
        // issue #306 — this server's presence id, so the Dashboard puts the plan on its lane
        session: me.id,
      })
      const pushed = newActions.size > 0 && pushedWake(me)
      const wake = wakeHost(s.agent)
      const watches = wake && newActions.size && !pushed
        ? getBoard(db, s.project, title)?.rows
          .filter((row) => row.status === 'blocked' && newActions.get(row.label) === row.action_version)
          .map((row) => rowWatch(wake, row, s.project)) ?? []
        : []
      return { content: [{ type: 'text', text: JSON.stringify({
        ...out, ...(watches.length ? { watches } : {}), ...(pushed ? { woken: 'pushed' } : {}),
      }) }] }
    },
  )

  server.registerTool(
    'board_row',
    {
      description:
        'Update or add ONE board row by stable label. Existing rows require expected_revision from board_get/pending; a stale revision is refused. Omitted fields preserve the current value. blocked means the row needs the HUMAN and nobody else; it requires note, next_step, action_owner and impact. decision/approval requires 2-4 options; task omits options. The row is the ask — ONE ASK, ONE SURFACE, never a duplicate question item. A failing test, missing build or another PR is partial/tracked, not blocked. After pending delivers answer/clarify/decline/handled_at, either move the row out of blocked with outcome or use board_advance for the next human step. A nonblocked→blocked transition is a NEW request and archives the prior action. issue links the row to a GitHub issue; waits_on names the other rows of this plan it waits on. ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: {
        title: z.string().min(1),
        board_version: z.number().int().positive().optional().describe('Required when the board already exists; use revision from board_get.'),
        label: z.string().min(1),
        expected_revision: z.number().int().positive().optional().describe('Required when the row already exists; use revision from board_get/pending.'),
        status: rowStatus.optional(),
        note: rowNote.optional(),
        next_step: rowNextStep.optional(),
        action_owner: actionOwner.optional(),
        impact: impactField.optional(),
        next_after: nextAfterField.optional(),
        options: rowOptions.optional(),
        outcome: z.string().max(240).optional(),
        context: z.string().optional(),
        issue: rowIssue.optional(),
        waits_on: rowWaitsOn.optional(),
      },
    },
    async ({ title, board_version, label, expected_revision, status, note, next_step, action_owner, impact, next_after, options, outcome, context, issue, waits_on }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const issueLink = issue === undefined ? undefined : normalizeIssue(issue, s.repo)
      const existingBoard = getBoardByTitle(db, s.project, title)
      const existing = existingBoard?.rows.find((row) => row.label === label)
      if (existingBoard && board_version === undefined) {
        throw new Error(`existing board "${title}" requires board_version ${existingBoard.revision}`)
      }
      const nextStatus = status ?? existing?.status ?? 'tracked'
      if (existing && expected_revision === undefined) {
        throw new Error(`existing row "${label}" requires expected_revision ${existing.revision}`)
      }
      const newAsk = nextStatus === 'blocked' && existing?.status !== 'blocked'
      requireBlockedShape(
        label,
        nextStatus,
        note ?? (newAsk ? '' : existing?.note ?? ''),
        next_step ?? (newAsk ? '' : existing?.next_step ?? ''),
        action_owner ?? (newAsk ? null : existing?.action_owner),
        impact ?? (newAsk ? '' : existing?.impact ?? ''),
        options ?? (newAsk ? null : existing?.options),
      )
      const out = updateBoardRow(db, {
        project: s.project,
        stream: s.stream,
        agent: s.agent,
        title,
        label,
        expectedBoardVersion: board_version,
        expectedRevision: expected_revision,
        status,
        note,
        next_step,
        action_owner,
        impact,
        next_after,
        options,
        outcome,
        context,
        issue: issueLink,
        waits_on,
        repo: s.repo,
        issueRef: s.issue,
        headRepo: s.repo ? me.scope.headFor(s.stream) : null,
        repoRoot: me.scope.rootFor(),
        session: me.id,
      })
      const pushed = newAsk && pushedWake(me)
      const wake = wakeHost(s.agent)
      const watch = wake && newAsk && !pushed
        ? rowWatch(wake, { id: out.rowId, label, action_version: (existing?.action_version ?? 0) + 1 }, s.project)
        : undefined
      return { content: [{ type: 'text', text: JSON.stringify({ ...out, watch, ...(pushed ? { woken: 'pushed' } : {}) }) }] }
    },
  )

  server.registerTool(
    'board_advance',
    {
      description:
        'Advance an existing board row into its NEXT human action without changing its stable label. Use this after the human answered/declined/requested clarification and more human work remains. It atomically archives the prior step (including their response and pickup state), clears the old response/snooze/outcome, increments action_version, and installs a fresh blocked action. board_version and expected_revision are required so a sibling agent cannot overwrite newer board, human or agent state. action_owner=task must omit options; decision/approval requires 2-4 options. The row keeps its GitHub issue link and waits_on. ' + NOT_BLOCKED_BY_DEPENDENCY + boardWatchDescription,
      inputSchema: {
        title: z.string().min(1),
        label: z.string().min(1),
        board_version: z.number().int().positive(),
        expected_revision: z.number().int().positive(),
        note: rowNote,
        next_step: rowNextStep,
        action_owner: actionOwner,
        impact: impactField,
        next_after: nextAfterField.optional(),
        options: rowOptions.optional(),
        context: z.string().optional(),
      },
    },
    async ({ title, label, board_version, expected_revision, note, next_step, action_owner, impact, next_after, options, context }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      requireBlockedShape(label, 'blocked', note, next_step, action_owner, impact, options)
      const s = agentScope(me)
      const plan = getBoard(db, s.project, title)
      const previous = plan?.rows.find((row) => row.label === label)
      const out = advanceBoardRow(db, {
        project: s.project,
        title,
        label,
        agent: s.agent,
        expectedBoardVersion: board_version,
        expectedRevision: expected_revision,
        note,
        next_step,
        action_owner,
        impact,
        next_after,
        options,
        context,
      })
      // board_advance never restamps the plan's session (#306), so the driver
      // pings this answer only when this session already wrote the plan
      const pushed = out.ok && plan?.session === me.id && pushedWake(me)
      const wake = wakeHost(s.agent)
      const watch = wake && previous && out.ok && !pushed
        ? rowWatch(wake, { ...previous, action_version: out.action_version }, s.project)
        : undefined
      return { content: [{ type: 'text', text: JSON.stringify({ ...out, watch, ...(pushed ? { woken: 'pushed' } : {}) }) }] }
    },
  )

  server.registerTool(
    'board_archive',
    {
      description: 'Archive a finished tracking board so it drops off the human’s active view. Resolved by title within this project.',
      inputSchema: { title: z.string().min(1), board_version: z.number().int().positive() },
    },
    async ({ title, board_version }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const board = findBoard(db, s.project, title)
      const ok = board ? archiveBoard(db, board.id, board_version) : false
      return { content: [{ type: 'text', text: JSON.stringify({ ok }) }] }
    },
  )

  // Issue #103 PR2 (§10) — issue_rel for a titled read, from the cache the
  // viewer's poller fills; this process never reaches GitHub. Only certain
  // identities, decided exactly as the viewer's chips decide them.
  const boardIssueRelations = (board: BoardWithRows): BoardIssueRelations | undefined => {
    const planLink = board.repo && board.issue_pin_number === null ? linkFor(indexLinks(listSourceLinks(db)), board) : null
    const plan = issueKeyFor(board, planLink)
    const rows = new Map<string, string>()
    for (const row of board.rows) {
      const identity = issueKeyFor(row, null)
      if (identity?.certain) rows.set(row.id, identity.key)
    }
    const keys = new Set(rows.values())
    if (plan?.certain) keys.add(plan.key)
    if (!keys.size) return undefined
    const rel = issueRelations(listIssueSnapshots(db), keys, Date.now())
    const byRow = new Map<string, NonNullable<BoardIssueRelations['plan']>>()
    for (const [id, key] of rows) {
      const found = rel.get(key)
      if (found) byRow.set(id, found)
    }
    return { plan: plan?.certain ? rel.get(plan.key) : undefined, rows: byRow }
  }

  server.registerTool(
    'board_get',
    {
      description:
        'Re-read a tracking board before updating it. pending() already delivers human responses/handled_at. With a title: full row state; without: a summary of active boards. Board revision protects full snapshots/archive state; row revision is the CAS token for board_row/board_advance; action_version numbers chained steps. history_count says prior steps exist but history text is viewer-only and never sent to agents. Human response fields are always returned. A response changed during the read triggers a fresh snapshot; if it keeps changing, retry the read after the tool error. Rows are never silently omitted from a board snapshot. Agent context is replaced by context_chars unless a titled read uses full: true (its size is UTF-16 code units, so an emoji counts 2). A titled read echoes each plan pin and row link as issue ("owner/name#N") and each row’s waits_on (the labels of the rows it waits on, as stored) when it has one, and, when the viewer has cached GitHub data, adds issue_rel: { key, parent?, children?: { total, done }, waits_on_issues?, unblocks?, checked_at, stale, unavailable } — keys and counts only, never titles. issue_rel.waits_on_issues holds GitHub issue keys: that issue’s OPEN blockers on GitHub ("blocked by"), sorted, at most 50; issue_rel.unblocks counts the open issues it blocks. Both appear only while GitHub’s dependency data for that issue is known and at most 7 days old, so their absence means unknown, never none. They are read-only and distinct from the row’s own writable waits_on step labels: never copy issue keys into waits_on, and a GitHub dependency is never a reason to mark a row blocked (waiting on another issue is tracked or partial).',
      inputSchema: {
        title: z.string().optional(),
        full: z.boolean().optional(),
        watch: z.boolean().optional().describe('Copilot and OpenCode only: with a title, return host-owned watches for this board’s blocked actions. Use to re-arm after a timeout or restart; each re-arm of an unchanged ask waits longer. A row whose watch the human stopped gets none. Do not launch a second copy of a watch already running.'),
      },
    },
    async ({ title, full, watch }, extra) => {
      const me = callSession(extra)
      heartbeat(me)
      const s = agentScope(me)
      const wake = wakeHost(s.agent)
      if (watch && (title === undefined || wake === null)) {
        throw new Error('watch requires a board title and a Copilot or OpenCode client; other hosts use their hook adapter')
      }
      // issue #37 — per-ROW delivery, exactly like pending(). markBoardRead still
      // records "an agent read this board", but it no longer marks any annotation
      // seen: board-level read-marking is what silenced rows the agent never
      // looked at. The payload is built BEFORE stamping on purpose, so this read
      // still reports annotation_unseen: true for what it is handing over.
      const deliver = (b: BoardWithRows): boolean => {
        for (const r of b.rows) {
          const version = { row: r.revision, board: b.revision }
          if ((r.annotation || r.annotation_kind) && !markAnnotationDelivered(db, r.id, r.annotated_at, s.agent, version)) return false
          if (r.handled_at && !markHandledDelivered(db, r.id, r.handled_at, s.agent, version)) return false
        }
        markBoardRead(db, b.id)
        return true
      }
      // issue #42 — the shape is decided AFTER delivery, never instead of it:
      // every annotation in the payload is stamped exactly as before, whichever
      // form was asked for. Only agent-authored `context` changes hands here.
      // Retry the WHOLE snapshot: dropping one stale row would make a later
      // full-board upsert delete it. Bound retries rather than waiting forever.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (title === undefined) {
          const boards = listBoards(db).filter((b) => b.project === s.project)
          if (!boards.every(deliver)) continue
          const summary = boards.map(summariseBoard)
          const payload = full === true ? { boards: summary, full_requires_title: true } : { boards: summary }
          return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
        }
        const board = getBoardByTitle(db, s.project, title)
        if (board && !deliver(board)) continue
        // a driver pings only rows of plans this session wrote (boards.session)
        const pushed = watch === true && board?.session === me.id && pushedWake(me)
        const watches = watch && wake && !pushed && board?.status === 'active'
          ? board.rows.filter((row) => row.status === 'blocked')
            .map((row) => ({ row, ask: rowWatchedAsk(row) }))
            .filter(({ ask }) => !watchStoppedForGood(ask))
            .map(({ row, ask }) => rowWatch(wake, row, s.project, ask))
          : undefined
        const shaped = board ? shapeBoard(board, { full, ledger, issues: boardIssueRelations(board) }) : null
        const payload = shaped
          ? { ...shaped, rows: withSharedFiles(shaped.rows, (r) => r.id, listSharedFilesFor(db, 'row', shaped.rows.map((r) => r.id))) }
          : { found: false }
        return {
          content: [{ type: 'text', text: JSON.stringify({ ...payload, ...(watches ? { watches } : {}), ...(pushed ? { woken: 'pushed' } : {}) }) }],
        }
      }
      throw new Error('Board responses changed during the read; retry board_get before acting or updating.')
    },
  )

  return server
}
