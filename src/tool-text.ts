// src/tool-text.ts — issue #638: the tool descriptions whose words depend on the client.
//
// Copilot and OpenCode wake on a watcher the agent launches (src/watch.ts), so their flag, pending,
// status and board write descriptions carry the launch steps, and board_get offers them a watch
// argument. Claude Code wakes through its hooks, and a client we do not know launches nothing, so
// their tool list carries none of it. src/mcp.ts registers the tools with the launch text and, when
// the client names itself at initialize, swaps in that client's text (see useHostText there).
//
// The rest is said to every client, because a subagent (Claude Code's Explore and Plan, a Copilot
// custom agent) loads no instructions file and sees only tool text: the subagent rules, the
// every-turn status rule and the rules used while reading pending().
import { z } from 'zod'
import { NOT_BLOCKED_BY_DEPENDENCY, TOOL_SCHEMAS } from './inbox-tools.js'
import type { WakeHost } from './watch.js'

export interface HostToolText {
  flag: string
  pending: string
  /** a clause, not a sentence: it ends the status description's done:true sentence */
  status: string
  /** the tail of board_upsert, board_row and board_advance */
  board: string
  /** whether board_get's schema offers watch */
  boardGetWatch: boolean
}

const LAUNCH: HostToolText = {
  flag: 'Copilot and OpenCode: the result carries a watch. Run its shell_command at once as a detached background task (OpenCode: the shell tool with background true), end your turn, and on completion call pending() as its on_completion says; a timeout is not an answer.',
  pending: 'Copilot and OpenCode: with no message waiting the reply may carry message_watch; the top-level agent launches its shell_command as a detached background task (OpenCode: the shell tool with background true) before ending its turn.',
  status: '; for Copilot and OpenCode it may return message_watch, which you launch as pending() describes',
  board: 'Copilot and OpenCode: a new blocked action returns a host-owned watch (board_upsert: watches). Launch each returned shell_command at once as a detached background task (OpenCode: the shell tool with background true), follow its on_completion, and re-arm with board_get({title, watch:true}) after a timeout or session restart.',
  boardGetWatch: true,
}

const NO_LAUNCH: HostToolText = { flag: '', pending: '', status: '', board: '', boardGetWatch: false }

/** Keyed by wakeHost(agent); `none` is its null: Claude Code and any client we do not know. */
export const HOST_TOOL_TEXT: Readonly<Record<WakeHost | 'none', HostToolText>> = { copilot: LAUNCH, opencode: LAUNCH, none: NO_LAUNCH }

export const hostToolText = (host: WakeHost | null): HostToolText => HOST_TOOL_TEXT[host ?? 'none']

const SUBAGENT_ASKS = 'Top-level agent only: a subagent returns its asks to its parent instead.'

const sentences = (...parts: string[]): string => parts.filter((part) => part !== '').join(' ')

export const flagDescription = (t: HostToolText): string => sentences(
  'Raise an item for the human. Use kind="question" whenever you are about to STOP and WAIT on the human — a decision, a missing credential, an ambiguity you cannot resolve, or a recommendation / next step you are ending your turn on ("recommend X — go?", "want me to ...?", "say the word"). ONE ASK, ONE SURFACE: if an existing board row already represents this same dependency, set that row to blocked instead and DO NOT create a question item; use a question item only when no existing board row owns the ask. The test is not whether you are mid-conversation; it is whether your next move depends on their answer — such a moment left only in chat is invisible, so flag it. kind="note" = a non-blocking assumption/caveat/workaround; kind="done" = a finished milestone, used sparingly. If next_step is a real action for the human (review this, try that), the item is a HAND-OFF: it goes to their Needs you until they acknowledge it, so use it whenever you hand work back. A next_step that STARTS WITH "No action" (or is "None", "N/A", "Nothing" or "FYI") is an announcement and is kept as a finished milestone: write exactly "No action" for one. A question must carry: title = the ask, detail = one-sentence TL;DR, next_step = ONE concrete human action, action_owner = decision (they choose) | task (they do it) | approval (they approve and the agent acts), impact = why it matters now, and optional next_after = what immediately follows. decision/approval requires 2-4 options (recommendation first); task must omit options. Put all history, reasoning, files, PRs and links in collapsed context.',
  t.flag,
  'One question, two channels: if the human answers in chat, record it with answer. project/stream/agent are inferred automatically.',
  SUBAGENT_ASKS,
)

export const pendingDescription = (t: HostToolText): string => sentences(
  'Poll for human responses in this project — the ONE polling call. Call it first, at the start of each human turn, and between work steps.',
  'Returns {items, rows, messages}. Items include open questions plus unpicked annotations on open notes/milestones.',
  'An answered question carries reply (an option label or free text: follow it either way) and any reply_context the human attached.',
  'Informational feedback (including a clear: empty annotation with annotated_at) normally leaves this queue after pickup; it does not create human attention or auto-resolve the item. Use pending({item_id:id}) to re-read one current open item even after pickup, including its response_revision; this targeted read returns no board rows or messages. Pickup means handed to a reader, not acted on by the intended session, and informational feedback has no new automatic host-wake guarantee. Questions reappear until resolve; blocked rows until status changes. Read reply_kind/annotation_kind: answer = act normally; clarify = rewrite the ask; decline = cancel and record an outcome. handled_at means the human completed their task; snoozed_until means they deferred it; pinned_at means they set it aside with no time: keep the ask open and do not re-ask; an answer still arrives through pending(). When the item itself is complete, resolve with outcome and expected_response_revision from the exact response handled; move a board row out of blocked with outcome, or use board_advance for its next human step. Changed snapshots are withheld rather than handing over superseded words. messages are the human’s instructions to THIS session (never another’s), oldest first, re-delivered on every poll until you call ack_message({id, outcome}): act on each as if typed in your terminal, then ack it.',
  'If a message\'s delivered_at predates this conversation, check whether it was already done before repeating side effects.',
  'A subagent returns messages verbatim to its parent and never acts on or acks them.',
  'Items and rows may list shared_files, the copies Agent Inbox made of files a card names: if one\'s reason is needs_reconnect, tell the person "Google needs you to connect again: Settings → Shared location.", and never upload files or paste share links yourself.',
  t.pending,
  'The default reply is lean: ids, titles, the human’s words, revision tokens and each row’s status, note and next step, and none of the agent’s own detail, options or context; full:true or item_id returns the whole item. Human text is never trimmed. Agent context is handed over once per SERVER PROCESS, recoverable with pending({full:true}), pending({item_id:id,full:true}), or board_get({title, full:true}); context_chars counts UTF-16 code units.',
)

export const statusDescription = (t: HostToolText): string => sentences(
  'Ephemeral "what am I doing right now" for the human\'s Agents view — NOT for what was asked (use request) or for plans (use boards) or attention (use flag).',
  'Top-level agent only: a subagent never calls status, because it shares its parent\'s session and would replace the parent\'s claim.',
  'Claim doing at the start of every turn that does real work, follow-up turns after done included, and update it at phase changes inside the turn (entering a new phase, fanning out subagents, wrapping up), never on a timer or per step.',
  'children is a full-replace list of the subagents you are running ({name, doing, state?}) — resend the current set whenever it changes; the human sees them listed on your card. Times are stamped server-side; never call this just because time passed.',
  'Call with done:true when the turn\'s work ends (a follow-up turn claims again; while a listed child still runs past the turn, keep the claim instead) — your card reverts to idle presence' + t.status + '.',
  'Your session stays listed for as long as it is running, but the CLAIM decays: after ~30 minutes with no MCP calls from you at all, "doing" reverts to open on its own. The exception is waiting on workers: while your last status call lists a child that is not finished (a child with no state counts as running; done, finished, merged, passed, shipped, resolved, closed, skipped, cancelled, failed and stopped do not), the claim holds for at most 3 hours after that call instead. Mark finished children done, or send done:true, so the hold ends; a status call that lists no running child ends it too. You do not need to keep it alive — just say what you are doing at your next real phase change, and it re-asserts instantly.',
)

export const boardUpsertDescription = (t: HostToolText): string => sentences(
  'Create or refresh a tracking board. Idempotent by title; rows match stable labels and omitted ROWS are deleted. The result carries the new board_version and each row’s revision, so your next edit needs no board_get. Every existing board MUST carry board_version and every existing row MUST carry its current revision from board_get/pending; stale snapshots abort the whole write. blocked means waiting on the HUMAN and is itself the ask — ONE ASK, ONE SURFACE, never a duplicate question item. Every blocked row requires note (TL;DR), next_step, action_owner and impact; decision/approval requires 2-4 options, task omits options. A failing test, missing build, another PR or long job is partial/tracked, never blocked. context is collapsed background. Omitted agent fields preserve stored values; context:"", next_step:"" and options:[] clear deliberately. Routine re-sends never erase the human annotation or handled_at ("I did my part"). When acknowledging a response, move the row out of blocked and include outcome; when another human step follows, use board_advance. issue pins the plan to a GitHub issue, outranking its PR and branch issue; rows[].issue links a row. rows[].waits_on names the other rows of this plan a row waits on (omitted keeps, [] clears).',
  NOT_BLOCKED_BY_DEPENDENCY,
  t.board,
  SUBAGENT_ASKS,
)

export const boardRowDescription = (t: HostToolText): string => sentences(
  'Update or add ONE board row by stable label. The result carries the new board_version and this row’s revision, so your next edit needs no board_get. Existing rows require expected_revision from board_get/pending; a stale revision is refused. Omitted fields preserve the current value. blocked means the row needs the HUMAN and nobody else; it requires note, next_step, action_owner and impact. decision/approval requires 2-4 options; task omits options. The row is the ask — ONE ASK, ONE SURFACE, never a duplicate question item. A failing test, missing build or another PR is partial/tracked, not blocked. After pending delivers answer/clarify/decline/handled_at, either move the row out of blocked with outcome or use board_advance for the next human step. A nonblocked→blocked transition is a NEW request and archives the prior action. issue links the row to a GitHub issue; waits_on names the other rows of this plan it waits on.',
  NOT_BLOCKED_BY_DEPENDENCY,
  t.board,
)

export const boardAdvanceDescription = (t: HostToolText): string => sentences(
  'Advance an existing board row into its NEXT human action without changing its stable label. The result carries the new board_version and row revision, so your next edit needs no board_get. Use this after the human answered/declined/requested clarification and more human work remains. It atomically archives the prior step (including their response and pickup state), clears the old response/snooze/outcome, increments action_version, and installs a fresh blocked action. board_version and expected_revision are required so a sibling agent cannot overwrite newer board, human or agent state. action_owner=task must omit options; decision/approval requires 2-4 options. The row keeps its GitHub issue link and waits_on.',
  NOT_BLOCKED_BY_DEPENDENCY,
  t.board,
)

// A client offered no watch argument still gets a schema that parses a stray one away, so a call
// that sends it reads the board as if it had not.
const { watch: _watch, ...BOARD_GET_NO_WATCH } = TOOL_SCHEMAS.board_get
const BOARD_GET_SCHEMAS = { watch: z.object(TOOL_SCHEMAS.board_get), noWatch: z.object(BOARD_GET_NO_WATCH) }

export const boardGetSchema = (t: HostToolText) => t.boardGetWatch ? BOARD_GET_SCHEMAS.watch : BOARD_GET_SCHEMAS.noWatch
