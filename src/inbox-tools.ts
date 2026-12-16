// Shared project (docs/superpowers/specs/2026-12-10-shared-project-design.md, "Whose is it"):
// the database work of the nine question and plan tools, in one core with two callers. The
// stdio MCP server (src/mcp.ts) calls it with `person: null`, the owner; the hub's guest route
// calls it with a guest's person id. Everything per-process stays with the caller: presence,
// scope inference, messages, requests, watch contracts and channel push. The core says when a
// call made a new ask (`newAsk`), so the caller can add a watch or a push where it always has.
//
// It reads and writes through the connection it is given and keeps no state of its own; the
// one per-process thing it touches is the context ledger the caller passes in.
import { z } from 'zod'
import type Database from 'better-sqlite3'
import {
  advanceBoardRow, answerItem, archiveBoard, findBoard, getBoard, getBoardByTitle, getItem, insertItem, isHandoffInput, listBoards,
  listIssueSnapshots, listPending, listPendingRows, listSharedFilesFor, listSourceLinks, markAnnotationDelivered, markBoardRead,
  markHandledDelivered, markItemAnnotationDelivered, markReplySeen, personName, resolveItem, updateBoardRow, upsertBoard,
} from './store.js'
import type { ActionOwner, BoardRow, BoardWithRows, IssueLink, Item, QuestionOption } from './store.js'
import { deliverContext, shapeBoard, summariseBoard, rowKey, itemKey, agentItem, withSharedFiles } from './shape.js'
import type { BoardIssueRelations, ContextLedger } from './shape.js'
import { issueRelations } from './issue-graph.js'
import { issueKey, issueKeyFor } from '../public/issue-key.js'
import { indexLinks, linkFor } from '../public/source.js'
import { isReservedProject } from '../public/reserved-projects.js'

// Issue #103 PR2 (§10) — every accepted way to name an issue, normalized to
// `owner/name#N`. Anything else is refused with the list, never guessed.
export const ISSUE_FORMS = 'owner/name#123; #123 or 123 (this session’s GitHub repository); https://github.com/owner/name/issues/123; or "" to clear'

export function normalizeIssue(value: string, sessionRepo: string | null): IssueLink | null {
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

// ── the input shapes ────────────────────────────────────────────────────────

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

// Issue #44 — the six values are unchanged (they are in every existing DB, in
// public/attention.js and in the CSS), but ONE of them is an escalation and
// its name does not say so: "blocked" ordinarily means "blocked BY
// something". The description rides on the FIELD, not just the tool, because
// that is the text a model reads while filling in an enum — and the negative
// example is the load-bearing half: the observed mistake was a row blocked on
// a release candidate that did not exist yet, which no human could act on.
// Issue #103 §8 — a GitHub dependency is never a human blocker; slice 2 §3.3
// says the same of another step of the plan (`waits_on`).
export const NOT_BLOCKED_BY_DEPENDENCY = 'Waiting on another GitHub issue (GitHub\'s \'blocked by\') or on another step (`waits_on`) is tracked or partial, never blocked.'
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

export type SharedTool = 'flag' | 'resolve' | 'answer' | 'pending' | 'board_upsert' | 'board_row' | 'board_advance' | 'board_archive' | 'board_get'

/** The zod input shapes of the nine tools, as the stdio server registers them. */
export const TOOL_SCHEMAS = {
  flag: {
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
  resolve: {
    id: z.string(),
    outcome: z.string().max(240).optional(),
    expected_response_revision: z.number().int().nonnegative().optional()
      .describe('response_revision of the exact item response you handled, from pending or answer. Required after any reply or annotation history, including clears. Recover current state with pending({item_id:id}); never substitute a sibling’s revision without handling its response.'),
  },
  answer: {
    id: z.string(),
    text: z.string(),
    context: z.string().optional(),
    kind: z.enum(['answer', 'clarify', 'decline']).optional(),
  },
  pending: {
    full: z.boolean().optional(),
    project: z.string().min(1).optional().describe('Read responses for this project without changing the session scope. Use the project in a watcher launch contract after a restart or scope change.'),
    item_id: z.string().min(1).optional().describe('Re-read this open item in the selected project, including already-picked-up or cleared annotation state and its response_revision. Returns no board rows; add full:true to recover its agent-authored context.'),
  },
  board_upsert: {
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
  board_row: {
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
  board_advance: {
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
  board_archive: { title: z.string().min(1), board_version: z.number().int().positive() },
  board_get: {
    title: z.string().optional(),
    full: z.boolean().optional(),
    watch: z.boolean().optional().describe('Copilot and OpenCode only: with a title, return host-owned watches for this board’s blocked actions. Use to re-arm after a timeout or restart; each re-arm of an unchanged ask waits longer. A row whose watch the human stopped gets none. Do not launch a second copy of a watch already running.'),
  },
}

// ── the core ────────────────────────────────────────────────────────────────

/** Who a call speaks for, and the scope its writes are stamped with. */
export interface ToolCaller {
  project: string
  stream: string
  agent: string
  /** the calling session's presence id, stamped on the cards and plans it writes */
  session: string
  /** a `people.id`; null is the owner */
  person: string | null
  repo: string | null
  /** the session's registered issue */
  issue: number | null
  issueRef: (branch: string) => number | null
  headRepo: (branch: string) => string | null
  repoRoot: string | null
}

export type NewAsk = { kind: 'item'; id: string } | { kind: 'row'; id: string; label: string; actionVersion: number }
export type NewRowAsk = Extract<NewAsk, { kind: 'row' }>

export interface InboxToolResult {
  /** what the tool answers the agent */
  result: Record<string, unknown>
  /** flag, board_row and board_advance: the ask this call made, for a watch or a push */
  newAsk?: NewAsk
  /** board_upsert: present whenever the write moved a row into blocked, with each row that is now a new ask */
  newAsks?: NewRowAsk[]
  /** board_advance and a titled board_get: the plan as read, for the caller's wake decisions; never handed to an agent */
  board?: BoardWithRows
}

// Issue #412 (driven sessions §4.2, mesh §10.3): `@sessions` and `@mesh` hold
// a driver's approval alerts and the mesh's asks. No agent reads or writes
// them, whatever its scope: register refuses one, and every item or plan tool
// refuses a scope, a project argument or an item id in one.
export function refuseReserved(project: string): void {
  if (isReservedProject(project)) {
    throw new Error(`project "${project}" is reserved for Agent Inbox; agents cannot read or write it`)
  }
}

function refuseReservedItem(db: Database.Database, id: string): void {
  const item = getItem(db, id)
  if (item) refuseReserved(item.project)
  // a relay connection's ask belongs to that connection alone (docs/relay.md), wherever it is filed
  if (item?.relay_conn) throw new Error('this item belongs to a relay connection; agents cannot answer or close it')
}

function requireActionShape(
  label: string,
  owner: ActionOwner | null | undefined,
  impact: string,
  options: QuestionOption[] | null | undefined,
): void {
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

function requireBlockedShape(
  label: string,
  status: string,
  note: string,
  nextStep: string,
  owner: ActionOwner | null | undefined,
  impact: string,
  options: QuestionOption[] | null | undefined,
): void {
  if (status !== 'blocked') return
  if (!note.trim() || !nextStep.trim()) {
    throw new Error(`blocked row "${label}" requires a one-sentence note (TL;DR) and one concrete next_step`)
  }
  requireActionShape(label, owner, impact, options)
}

// ── whose it is, in words (shared project) ──────────────────────────────────

function nameOf(db: Database.Database, person: string | null): string {
  return personName(db, person) ?? (person === null ? 'the owner' : 'another person')
}

/** `by` when the card or step is someone else's than the caller's; `answered_by` when someone else than its person answered it. */
function whose(
  db: Database.Database,
  caller: ToolCaller,
  person: string | null,
  answeredBy: Array<string | null>,
): { by?: string; answered_by?: string } {
  const out: { by?: string; answered_by?: string } = {}
  if (person !== caller.person) out.by = nameOf(db, person)
  const other = answeredBy.find((by) => by !== person)
  if (other !== undefined) out.answered_by = nameOf(db, other)
  return out
}

const itemAnswerers = (it: Item): Array<string | null> => [
  ...(it.reply != null ? [it.reply_by ?? null] : []),
  // a whitespace-only note is no answer: the store keeps no author for one
  ...(it.annotation?.trim() ? [it.annotation_by ?? null] : []),
]
const rowAnswerers = (r: Pick<BoardRow, 'annotation' | 'annotation_kind' | 'annotation_by' | 'handled_at' | 'handled_by'>): Array<string | null> => [
  ...(r.annotation || r.annotation_kind ? [r.annotation_by ?? null] : []),
  ...(r.handled_at ? [r.handled_by ?? null] : []),
]

/** Adds the two names when they apply; with owner-only data it returns the same object. */
function withWhose<T extends object>(o: T, names: { by?: string; answered_by?: string }): T {
  return names.by === undefined && names.answered_by === undefined ? o : { ...o, ...names }
}

// Issue #103 PR2 (§10) — issue_rel for a titled read, from the cache the
// viewer's poller fills; this process never reaches GitHub. Only certain
// identities, decided exactly as the viewer's chips decide them.
function boardIssueRelations(db: Database.Database, board: BoardWithRows): BoardIssueRelations | undefined {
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

const asRecord = (value: object): Record<string, unknown> => value as Record<string, unknown>

/**
 * Runs one of the nine question and plan tools for `caller`. Parses `args` with the tool's
 * schema (zod's error on bad input), checks the action shapes, passes `caller.person` to every
 * store call that takes one, and returns what the tool answers plus any new ask it made.
 */
export function runInboxTool(
  db: Database.Database,
  caller: ToolCaller,
  tool: SharedTool,
  args: unknown,
  ledger: ContextLedger,
): InboxToolResult {
  const person = caller.person
  switch (tool) {
    case 'flag': {
      const { kind, title, detail, next_step, action_owner, impact, next_after, context, stream, options } = z.object(TOOL_SCHEMAS.flag).parse(args)
      if (kind === 'question') requireActionShape(title, action_owner, impact ?? '', options)
      refuseReserved(caller.project)
      // issue #30 — a per-call `stream` override changes which BRANCH this item
      // was raised on, so the issue has to follow it. scope.issueFor owns the
      // override-then-infer precedence; branch-parsing policy never leaks in here.
      const branch = stream ?? caller.stream
      const id = insertItem(db, {
        project: caller.project,
        stream: branch,
        agent: caller.agent,
        repo: caller.repo,
        issue_ref: caller.issueRef(branch),
        // issue #157 — where the branch is pushed; only worth a git call when
        // there is a base repo to link against at all
        head_repo: caller.repo ? caller.headRepo(branch) : null,
        // issue #324 — the folder its repo-relative paths open against, read
        // live (worktrees and checkouts move); null when none is found
        repo_root: caller.repoRoot,
        // stamp the asking session so the viewer can tell "waiting" (this
        // session is still in /api/activity) from "parked" (agent long gone)
        session: caller.session,
        person,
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
      // issue #612: insertItem decided; say so, so the agent knows its flag asks the human
      const result = isHandoffInput(kind, next_step) ? { id, handoff: true } : { id }
      return kind === 'question' ? { result, newAsk: { kind: 'item', id } } : { result }
    }

    case 'resolve': {
      const { id, outcome, expected_response_revision } = z.object(TOOL_SCHEMAS.resolve).parse(args)
      refuseReservedItem(db, id)
      return { result: asRecord(resolveItem(db, id, outcome, { expectedRevision: expected_response_revision }, { person })) }
    }

    case 'answer': {
      const { id, text, context, kind } = z.object(TOOL_SCHEMAS.answer).parse(args)
      // no project scope check on purpose: an answering session's inferred project
      // can legitimately differ from the asking one (different cwd, subagent,
      // worktree), and losing the human's answer is worse than a cross-project
      // write only an id typo can cause. kind/status/precedence guard the rest.
      refuseReservedItem(db, id)
      return { result: asRecord(answerItem(db, id, text, context, kind, { person })) }
    }

    case 'pending': {
      const { full, project, item_id } = z.object(TOOL_SCHEMAS.pending).parse(args)
      refuseReserved(caller.project)
      const responseProject = project ?? caller.project
      refuseReserved(responseProject)
      const items = listPending(db, responseProject, { includeInformational: true, itemId: item_id, person })
        .filter((it) => it.kind === 'question'
          ? markReplySeen(db, it.id, it.replied_at, it.response_revision, caller.agent)
          : markItemAnnotationDelivered(db, it.id, it.response_revision, caller.agent))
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
      const rows = item_id === undefined ? listPendingRows(db, responseProject, { person }).filter((r) => {
        const version = { row: r.revision, board: r.board_revision }
        if ((r.annotation || r.annotation_kind) && !markAnnotationDelivered(db, r.row_id, r.annotated_at, caller.agent, version)) return false
        if (r.handled_at && !markHandledDelivered(db, r.row_id, r.handled_at, caller.agent, version)) return false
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
      return {
        result: {
          // the shared location's copies of each card's files, after the shaping; only the caller's own
          items: withSharedFiles(
            items.map((it) => withWhose(deliverContext(agentItem(it), itemKey(it.id), ledger, { full }), whose(db, caller, it.person ?? null, itemAnswerers(it)))),
            (it) => it.id,
            listSharedFilesFor(db, 'item', items.filter((it) => (it.person ?? null) === person).map((it) => it.id)),
          ),
          // a pending row's person columns are read for the names and not handed over
          rows: withSharedFiles(
            rows.map(({ person: rowPerson, annotation_by, handled_by, ...r }) => withWhose(
              deliverContext(r, rowKey(r.row_id), ledger, { full }),
              whose(db, caller, rowPerson ?? null, rowAnswerers({ ...r, annotation_by, handled_by })),
            )),
            (r) => r.row_id,
            listSharedFilesFor(db, 'row', rows.filter((r) => (r.person ?? null) === person).map((r) => r.row_id)),
          ),
        },
      }
    }

    case 'board_upsert': {
      const { title, board_version, issue, rows } = z.object(TOOL_SCHEMAS.board_upsert).parse(args)
      refuseReserved(caller.project)
      const issuePin = issue === undefined ? undefined : normalizeIssue(issue, caller.repo)
      const linked = rows.map((row) => ({ ...row, issue: row.issue === undefined ? undefined : normalizeIssue(row.issue, caller.repo) }))
      const existing = getBoardByTitle(db, caller.project, title)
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
        project: caller.project,
        stream: caller.stream,
        agent: caller.agent,
        title,
        rows: linked,
        expectedVersion: board_version,
        repo: caller.repo,
        issueRef: caller.issue,
        headRepo: caller.repo ? caller.headRepo(caller.stream) : null,
        // issue #324 — a null (none found) keeps the plan's stored folder
        repoRoot: caller.repoRoot,
        issuePin,
        // issue #306 — the writer's presence id, so the Dashboard puts the plan on its lane
        session: caller.session,
        person,
      })
      if (newActions.size === 0) return { result: asRecord(out) }
      const newAsks = getBoard(db, caller.project, title)?.rows
        // only the caller's own steps: another person's step is never this caller's ask to watch
        .filter((row) => row.status === 'blocked' && (row.person ?? null) === person && newActions.get(row.label) === row.action_version)
        .map((row): NewRowAsk => ({ kind: 'row', id: row.id, label: row.label, actionVersion: row.action_version })) ?? []
      return { result: asRecord(out), newAsks }
    }

    case 'board_row': {
      const { title, board_version, label, expected_revision, status, note, next_step, action_owner, impact, next_after, options, outcome, context, issue, waits_on } =
        z.object(TOOL_SCHEMAS.board_row).parse(args)
      refuseReserved(caller.project)
      const issueLink = issue === undefined ? undefined : normalizeIssue(issue, caller.repo)
      const existingBoard = getBoardByTitle(db, caller.project, title)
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
        project: caller.project,
        stream: caller.stream,
        agent: caller.agent,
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
        repo: caller.repo,
        issueRef: caller.issue,
        headRepo: caller.repo ? caller.headRepo(caller.stream) : null,
        repoRoot: caller.repoRoot,
        session: caller.session,
        person,
      })
      return newAsk
        ? { result: asRecord(out), newAsk: { kind: 'row', id: out.rowId, label, actionVersion: (existing?.action_version ?? 0) + 1 } }
        : { result: asRecord(out) }
    }

    case 'board_advance': {
      const { title, label, board_version, expected_revision, note, next_step, action_owner, impact, next_after, options, context } =
        z.object(TOOL_SCHEMAS.board_advance).parse(args)
      requireBlockedShape(label, 'blocked', note, next_step, action_owner, impact, options)
      refuseReserved(caller.project)
      const plan = getBoard(db, caller.project, title)
      const previous = plan?.rows.find((row) => row.label === label)
      const out = advanceBoardRow(db, {
        project: caller.project,
        title,
        label,
        agent: caller.agent,
        expectedBoardVersion: board_version,
        expectedRevision: expected_revision,
        note,
        next_step,
        action_owner,
        impact,
        next_after,
        options,
        context,
        person,
      })
      return {
        result: asRecord(out),
        ...(previous && out.ok ? { newAsk: { kind: 'row', id: previous.id, label: previous.label, actionVersion: out.action_version } as const } : {}),
        ...(plan ? { board: plan } : {}),
      }
    }

    case 'board_archive': {
      const { title, board_version } = z.object(TOOL_SCHEMAS.board_archive).parse(args)
      refuseReserved(caller.project)
      const board = findBoard(db, caller.project, title)
      const ok = board ? archiveBoard(db, board.id, board_version, person) : false
      return { result: { ok } }
    }

    case 'board_get': {
      const { title, full } = z.object(TOOL_SCHEMAS.board_get).parse(args)
      refuseReserved(caller.project)
      // issue #37 — per-ROW delivery, exactly like pending(). markBoardRead still
      // records "an agent read this board", but it no longer marks any annotation
      // seen: board-level read-marking is what silenced rows the agent never
      // looked at. The payload is built BEFORE stamping on purpose, so this read
      // still reports annotation_unseen: true for what it is handing over.
      // Shared project: only the caller's own steps are stamped. Another person's note or
      // "I did my part" is theirs to pick up, and the first stamp is the one that sticks.
      const deliver = (b: BoardWithRows): boolean => {
        for (const r of b.rows) {
          if ((r.person ?? null) !== caller.person) continue
          const version = { row: r.revision, board: b.revision }
          if ((r.annotation || r.annotation_kind) && !markAnnotationDelivered(db, r.id, r.annotated_at, caller.agent, version)) return false
          if (r.handled_at && !markHandledDelivered(db, r.id, r.handled_at, caller.agent, version)) return false
        }
        markBoardRead(db, b.id)
        return true
      }
      const rowWhose = (r: BoardRow) => whose(db, caller, r.person ?? null, rowAnswerers(r))
      // issue #42 — the shape is decided AFTER delivery, never instead of it:
      // every annotation in the payload is stamped exactly as before, whichever
      // form was asked for. Only agent-authored `context` changes hands here.
      // Retry the WHOLE snapshot: dropping one stale row would make a later
      // full-board upsert delete it. Bound retries rather than waiting forever.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (title === undefined) {
          const boards = listBoards(db).filter((b) => b.project === caller.project)
          if (!boards.every(deliver)) continue
          const summary = boards.map((b) => {
            const s = summariseBoard(b)
            return { ...s, rows: s.rows.map((row, i) => withWhose(row, rowWhose(b.rows[i]!))) }
          })
          return { result: full === true ? { boards: summary, full_requires_title: true } : { boards: summary } }
        }
        const board = getBoardByTitle(db, caller.project, title)
        if (board && !deliver(board)) continue
        if (!board) return { result: { found: false } }
        const shaped = shapeBoard(board, { full, ledger, issues: boardIssueRelations(db, board) })
        const rows = shaped.rows.map((row, i) => withWhose(row, rowWhose(board.rows[i]!)))
        // the shared location's copies go only with the caller's own steps: another person's are theirs
        const own = board.rows.filter((r) => (r.person ?? null) === person).map((r) => r.id)
        return {
          result: { ...shaped, rows: withSharedFiles(rows, (r) => r.id, listSharedFilesFor(db, 'row', own)) },
          board,
        }
      }
      throw new Error('Board responses changed during the read; retry board_get before acting or updating.')
    }
  }
}

// pending()'s default reply: what an agent needs to act on a poll, not the whole card.
//
// An agent polls twice a turn and every later turn re-reads those replies, so the default carries the
// human's words and the revision tokens the next call needs, and leaves the agent's own backstory out
// (options, detail, context). `full: true` and `item_id` keep the whole shapes as the recovery reads.
// Shaped from the entries the store and the hub produced, after the delivery stamps and the stale-text
// drop have run, so it changes nothing about what is delivered.
type Entry = Record<string, unknown>

const ITEM_ASKED = ['id', 'kind', 'title', 'snoozed_until', 'pinned_at'] as const
const ITEM_REPLIED = ['id', 'title', 'reply', 'reply_kind', 'response_revision', 'reply_context'] as const
const ITEM_NOTED = ['annotation', 'annotation_kind', 'annotated_at', 'response_revision'] as const
const ROW_KEPT = [
  'board_title', 'label', 'revision', 'board_revision', 'action_version', 'status', 'note', 'next_step',
  'annotation', 'annotation_kind', 'annotated_at', 'handled_at', 'snoozed_until', 'pinned_at',
] as const
// whose card or answer it is, in a shared project, and the shared location's copies of its files
const ALWAYS = ['by', 'answered_by', 'shared_files'] as const

interface LeanScope {
  project: string
  stream: string
  agent: string
  /** the calling session's id */
  session: string
  /** the project pending({project}) read */
  read: string
}

const present = (value: unknown): boolean => value !== null && value !== undefined && value !== ''
const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

function pick(entry: Entry, keys: readonly string[]): Entry {
  const out: Entry = {}
  for (const key of keys) if (present(entry[key])) out[key] = entry[key]
  return out
}

// a cleared note is an empty annotation with annotated_at set, and it keeps saying so
function withAnnotation(out: Entry, entry: Entry): Entry {
  if (!('annotation' in out) && present(entry['annotated_at']) && entry['annotation'] !== undefined) out['annotation'] = ''
  return out
}

// a card carries the human's reply, their note, or both: a question can have each. Every open question in
// the project is listed, so a card another session or stream raised says so; the caller's own do not.
export function leanItem(entry: Entry, scope: LeanScope): Entry {
  const replied = entry['kind'] === 'question' && present(entry['reply'])
  const noted = present(entry['annotated_at']) || present(entry['annotation'])
  const out = pick(entry, replied ? ITEM_REPLIED : ITEM_ASKED)
  // an unanswered question with response history still needs its revision for resolve
  if (!replied && Number(entry['response_revision']) > 0) out['response_revision'] = entry['response_revision']
  if (noted) Object.assign(out, withAnnotation(pick(entry, ITEM_NOTED), entry))
  if (present(entry['watch_stopped_at'])) Object.assign(out, { watch_stopped_at: entry['watch_stopped_at'], watch_stopped_until: entry['watch_stopped_until'] ?? null })
  for (const key of ['stream', 'agent', 'session'] as const) if (present(entry[key]) && entry[key] !== scope[key]) out[key] = entry[key]
  return { ...out, ...pick(entry, ALWAYS) }
}

export function leanRow(entry: Entry, scope: LeanScope): Entry {
  const out = withAnnotation(pick(entry, ROW_KEPT), entry)
  if (scope.read !== scope.project) Object.assign(out, pick(entry, ['project']))
  for (const key of ['stream', 'agent'] as const) if (present(entry[key]) && entry[key] !== scope[key]) out[key] = entry[key]
  return { ...out, ...pick(entry, ALWAYS) }
}
