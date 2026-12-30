// Shared project: the hub's side of a guest's agents. VIEWER PROCESS ONLY: nothing in the stdio MCP
// server's import graph may reach this module (test/prstate.test.ts). Only a scoped viewer (a guest's,
// built by the remote entry) registers its routes; the owner's paired devices and the loopback app
// never reach them. Design: docs/superpowers/specs/2026-12-10-shared-project-design.md, "The friend's
// agents reach the project" and "Keeping it safe".
//
// A guest's Mac hands its agents' question and plan calls to POST /api/shared/call. The call runs
// through the same core as the owner's own agents (src/inbox-tools.ts), as the guest's person, which
// is always the pairing that passed the gate and never anything the body says. Nothing runs until the
// owner turns that guest's agents on for the project (`agents` in remote.json). Limits and replayed
// call ids are kept here in memory, per person; the database work stays in src/store.ts.
//
// Also here, and apart from those: openSessionsRoute, the LOOPBACK app's read for main's check before
// it turns a guest's agents on (electron/remote-entry.cjs, oldSessionsIn). Only src/viewer-server.ts
// registers it, on the loopback app, behind the owner token; never a scoped viewer or the remote app.
import { z } from 'zod'
import type Database from 'better-sqlite3'
import type { Context, Handler, Hono } from 'hono'
import {
  NotYoursError, countOpenAsks, countOpenCards, countPersonSteps, findPerson, getBoardByTitle, getItem, isHandoffInput, listPeopleIn, listPersonAsks,
  listOpenSessions, notYours, ownerUsesRepo, personName, readSnapshotState, resolvePersonQuestions, sameSnapshotState, upsertPerson, whileInScope,
} from './store.js'
import type { SnapshotDomain, SnapshotReadState } from './store.js'
import { ownerTokenMatches } from './remote-pair.js'
import { ISSUE_FORMS, normalizeIssue, runInboxTool } from './inbox-tools.js'
import type { InboxToolResult, NewAsk, SharedTool, ToolCaller } from './inbox-tools.js'
import type { ContextLedger } from './shape.js'
import { isReservedProject } from '../public/reserved-projects.js'

/** The guest a request passed the gate with, as the remote entry knows it (its RemoteGuest). */
export interface SharedGuest {
  login: string
  name: string | null
  projects: readonly string[]
  /** the projects where the owner turned this guest's agents on; always a part of `projects` */
  agents: readonly string[]
}

const CALL_MAX = 256 * 1024
const LEAVE_MAX = 4 * 1024
const MINUTE_MS = 60_000
const WRITES_PER_MINUTE = 60
const READS_PER_MINUTE = 120
const OPEN_ASKS_MAX = 50
// a guest's volume, whatever it asks: open cards of any kind, and steps on plans of any status
const OPEN_CARDS_MAX = 200
const STEPS_MAX = 1000
// a guest's whole-plan write; the owner's own agents have no such bound
const ROWS_MAX = 200
const REPLAY_MS = 10 * 60_000
const REPLAY_MAX = 500
// what the kept answers of one person may hold in all; a read can be a whole plan
const REPLAY_BYTES = 8 * 1024 * 1024
const LEFT_OUTCOME = 'No longer shared'

const TOOLS = ['flag', 'resolve', 'answer', 'pending', 'board_upsert', 'board_row', 'board_advance', 'board_archive', 'board_get'] as const satisfies readonly SharedTool[]
const READS: ReadonlySet<SharedTool> = new Set(['pending', 'board_get'])

const plain = (max: number) => z.string().max(max).regex(/^[^\u0000-\u001f\u007f]*$/, 'must not hold control characters')
// the arguments that override who a call speaks for: a flag's branch, and pending's project
const IDENTITY_ARGS = ['stream', 'project'] as const
const IDENTITY = plain(255)
const repoName = z.string().max(200).regex(/^[\w.-]+\/[\w.-]+$/, 'must be owner/name')
const CALL = z.strictObject({
  call: z.uuid(),
  tool: z.enum(TOOLS),
  project: z.string().min(1).max(254),
  args: z.record(z.string(), z.unknown()),
  caller: z.strictObject({
    stream: plain(255),
    agent: plain(64).min(1),
    session: plain(128).min(1),
    repo: repoName.nullable().optional(),
    issue: z.number().int().positive().nullable().optional(),
    issue_ref: z.number().int().positive().nullable().optional(),
    head_repo: repoName.nullable().optional(),
  }),
})
const LEAVE = z.strictObject({ project: z.string().min(1).max(254) })
type Call = z.infer<typeof CALL>

type Reason = 'not_shared' | 'agents_off' | 'limit' | 'not_yours' | 'bad_request' | 'conflict'
interface Refusal { status: 403 | 409; body: { ok: false; reason: Reason; message: string } }
const refusal = (reason: Reason, message: string): Refusal =>
  ({ status: reason === 'not_shared' || reason === 'agents_off' || reason === 'not_yours' ? 403 : 409, body: { ok: false, reason, message } })

const NOT_SHARED = 'This project is not shared with you.'
const AGENTS_OFF = 'The owner has not turned on your agents in this project.'
const FOREIGN_ISSUE = 'Issue links in a shared project must use a repository the project already uses.'
const CHANGED = 'The plan changed since it was read: read it again with board_get, then retry with its current board_version and revisions.'

// The core's own refusals, each in fixed words: its messages can quote the caller's labels and titles,
// and none of the caller's input goes back out.
const ERROR_WORDS: Array<[RegExp, Reason, string]> = [
  [/version mismatch|revision mismatch|requires (board_version|revision|expected_revision)|changed during the read/, 'conflict', CHANGED],
  [/requires action_owner|requires 2-4 options|must omit options|requires a one-sentence note/, 'bad_request',
    'A blocked row or a question needs a note, a next_step, an action_owner and an impact; a decision or an approval needs 2-4 options, and a task none.'],
  [/^issue |invalid issue/, 'bad_request', `An issue must be one of: ${ISSUE_FORMS}.`],
  [/waits_on/, 'bad_request', 'waits_on names other rows of this plan, at most 20, without a cycle.'],
  [/duplicate board row label/, 'bad_request', 'Row labels must be unique.'],
  [/relay connection/, 'bad_request', 'This card belongs to a relay connection.'],
]

/** The first issue's path and zod's words for it; never the input, so never the keys zod found unexpected. */
function zodWords(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'The call is not valid.'
  const words = issue.code === 'unrecognized_keys' ? 'has a field that is not allowed' : issue.message.slice(0, 200)
  const path = issue.path.map(String).join('.')
  return path ? `${path}: ${words}` : words
}

/** What a thrown error answers, or null for one that is not a refusal (a 500 with no detail). */
function refusalFor(error: unknown): Refusal | null {
  if (error instanceof NotYoursError) return refusal('not_yours', error.message)
  if (error instanceof z.ZodError) return refusal('bad_request', zodWords(error))
  if (!(error instanceof Error) || error.constructor !== Error) return null
  const found = ERROR_WORDS.find(([pattern]) => pattern.test(error.message))
  return found ? refusal(found[1], found[2]) : refusal('bad_request', 'The call was refused.')
}

// ── per person, in memory ───────────────────────────────────────────────────

interface PersonState {
  writes: number[]
  reads: number[]
  /** answered call ids, oldest first, each with the answer it gave, as sent */
  answered: Map<string, { at: number; text: string }>
  /** the length of every kept answer */
  bytes: number
}

// one table per database, so two hubs in one process (tests) never share a person's limits
const STATE = new WeakMap<Database.Database, Map<string, PersonState>>()

function stateOf(db: Database.Database, person: string): PersonState {
  let people = STATE.get(db)
  if (!people) STATE.set(db, (people = new Map()))
  let state = people.get(person)
  if (!state) people.set(person, (state = { writes: [], reads: [], answered: new Map(), bytes: 0 }))
  return state
}

function prune(state: PersonState, now: number): void {
  const fresh = (at: number) => now - at < MINUTE_MS && at <= now
  state.writes = state.writes.filter(fresh)
  state.reads = state.reads.filter(fresh)
  for (const [id, entry] of state.answered) if (!(now - entry.at < REPLAY_MS && entry.at <= now)) forget(state, id)
}

function forget(state: PersonState, id: string): void {
  state.bytes -= state.answered.get(id)?.text.length ?? 0
  state.answered.delete(id)
}

function remember(state: PersonState, id: string, now: number, text: string): void {
  if (text.length > REPLAY_BYTES) return
  state.answered.set(id, { at: now, text })
  state.bytes += text.length
  while (state.answered.size > REPLAY_MAX || state.bytes > REPLAY_BYTES) forget(state, state.answered.keys().next().value!)
}

// ── the call ────────────────────────────────────────────────────────────────

// every call hands over the agent's context in full; the guest's own Mac decides what its agent sees
const EVERY_TIME: ContextLedger = { claim: () => true }

const textArg = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/**
 * At most how many asks this call adds: a question or a hand-off, or each step it moves into blocked (a
 * row sent as blocked that is not blocked now). An upper bound read from the arguments, before the core
 * runs; the core may still refuse the call.
 */
function asksAdded(db: Database.Database, tool: SharedTool, project: string, args: Record<string, unknown>): number {
  if (tool === 'flag') {
    const kind = args['kind']
    return kind === 'question' || (kind === 'done' && isHandoffInput('done', textArg(args['next_step']))) ? 1 : 0
  }
  if (tool !== 'board_upsert' && tool !== 'board_row' && tool !== 'board_advance') return 0
  const title = textArg(args['title'])
  const rows = title === undefined ? [] : getBoardByTitle(db, project, title)?.rows ?? []
  const newlyBlocked = (label: unknown) => !rows.some((row) => row.label === label && row.status === 'blocked')
  if (tool === 'board_advance') return newlyBlocked(args['label']) ? 1 : 0
  if (tool === 'board_row') return args['status'] === 'blocked' && newlyBlocked(args['label']) ? 1 : 0
  const sent = Array.isArray(args['rows']) ? args['rows'] : []
  return sent.filter((row: unknown) => {
    const fields = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    return fields['status'] === 'blocked' && newlyBlocked(fields['label'])
  }).length
}

/**
 * At most how many cards and steps this call adds: a flag's card, or each step it names that its plan
 * does not hold yet. An upper bound read from the arguments, before the core runs.
 */
function volumeAdded(db: Database.Database, tool: SharedTool, project: string, args: Record<string, unknown>): { cards: number; steps: number } {
  if (tool === 'flag') return { cards: 1, steps: 0 }
  if (tool !== 'board_upsert' && tool !== 'board_row') return { cards: 0, steps: 0 }
  const title = textArg(args['title'])
  const held = new Set((title === undefined ? [] : getBoardByTitle(db, project, title)?.rows ?? []).map((row) => row.label))
  const labels = tool === 'board_row'
    ? [args['label']]
    : (Array.isArray(args['rows']) ? args['rows'] : []).map((row: unknown) => (row && typeof row === 'object' ? (row as Record<string, unknown>)['label'] : undefined))
  return { cards: 0, steps: new Set(labels.filter((label) => !held.has(label as string))).size }
}

/** The issue arguments a call names: a plan's pin and each row's link. */
function issueArgs(tool: SharedTool, args: Record<string, unknown>): unknown[] {
  if (tool === 'board_row') return [args['issue']]
  if (tool !== 'board_upsert') return []
  const rows = Array.isArray(args['rows']) ? args['rows'] : []
  return [args['issue'], ...rows.map((row: unknown) => (row && typeof row === 'object' ? (row as Record<string, unknown>)['issue'] : undefined))]
}

/** The `/api/shared/asks` keys of the asks a call made: a new question, and each step it moved into blocked. */
function askKeys(out: Pick<InboxToolResult, 'newAsk' | 'newAsks'>): string[] {
  const key = (ask: NewAsk): string => (ask.kind === 'item' ? `item:${ask.id}` : `row:${ask.id}:${ask.actionVersion}`)
  return [...(out.newAsk ? [key(out.newAsk)] : []), ...(out.newAsks ?? []).map(key)]
}

/** The friend's own session and branch in what the core answers, where it echoes them. */
function unprefixed(value: unknown, prefix: string): unknown {
  if (Array.isArray(value)) return value.map((each) => unprefixed(each, prefix))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [
    key,
    (key === 'session' || key === 'stream') && typeof each === 'string' && each.startsWith(prefix) ? each.slice(prefix.length) : unprefixed(each, prefix),
  ]))
}

function runCall(db: Database.Database, guest: SharedGuest, person: string, body: Call, state: PersonState, now: number): Refusal | { status: 200; body: object } {
  const { tool, project, caller } = body
  // every call counts, a refused one too, so a Mac that keeps calling while the switch is off is slowed
  const budget = READS.has(tool) ? { list: state.reads, max: READS_PER_MINUTE } : { list: state.writes, max: WRITES_PER_MINUTE }
  if (budget.list.length >= budget.max) return refusal('limit', 'Too many calls in the last minute; wait, then try again.')
  budget.list.push(now)
  if (isReservedProject(project) || !guest.projects.includes(project)) return refusal('not_shared', NOT_SHARED)
  if (!guest.agents.includes(project)) return refusal('agents_off', AGENTS_OFF)

  const args: Record<string, unknown> = { ...body.args }
  if (tool === 'board_upsert' && Array.isArray(args['rows']) && args['rows'].length > ROWS_MAX) {
    return refusal('bad_request', `A plan written from a shared project holds at most ${ROWS_MAX} rows in one call.`)
  }
  // every open ask counts, questions, hand-offs and blocked steps alike, with those this call may add
  const adds = asksAdded(db, tool, project, args)
  if (adds > 0 && countOpenAsks(db, person) + adds > OPEN_ASKS_MAX) {
    return refusal('limit', `You may have at most ${OPEN_ASKS_MAX} open questions, hand-offs and blocked steps; close some before asking more.`)
  }
  // and the volume, whatever it asks
  const volume = volumeAdded(db, tool, project, args)
  if (volume.cards > 0 && countOpenCards(db, person) + volume.cards > OPEN_CARDS_MAX) {
    return refusal('limit', `You may have at most ${OPEN_CARDS_MAX} open cards; close some before adding more.`)
  }
  if (volume.steps > 0 && countPersonSteps(db, person) + volume.steps > STEPS_MAX) {
    return refusal('limit', `You may have at most ${STEPS_MAX} steps across your plans; remove some before adding more.`)
  }

  // an argument that says who the call speaks for is a short plain name, as the caller's own are
  for (const key of IDENTITY_ARGS) {
    if (args[key] !== undefined && !IDENTITY.safeParse(args[key]).success) {
      return refusal('bad_request', `${key}: must be text of at most 255 characters with no control characters`)
    }
  }
  // the project is the call's: an argument naming another is refused, and pending reads the call's
  if (args['project'] !== undefined && args['project'] !== project) return refusal('bad_request', 'project: must be the call\'s project')
  if (tool === 'pending') args['project'] = project
  // the person's id goes before every session and branch it stores, so no guest names an owner's
  const prefix = `${person}/`
  if (tool === 'flag' && typeof args['stream'] === 'string') args['stream'] = `${prefix}${args['stream']}`

  // GitHub: only repositories the owner's own cards and plans in this project already use
  const repo = caller.repo && ownerUsesRepo(db, project, caller.repo) ? caller.repo : null
  const headRepo = repo && caller.head_repo && ownerUsesRepo(db, project, caller.head_repo) ? caller.head_repo : null
  for (const issue of issueArgs(tool, args)) {
    if (typeof issue !== 'string' || issue.trim() === '') continue
    let link: { repo: string } | null
    try {
      link = normalizeIssue(issue, repo)
    } catch {
      return refusal('bad_request', `An issue must be one of: ${ISSUE_FORMS}.`)
    }
    if (link && !ownerUsesRepo(db, project, link.repo)) return refusal('bad_request', FOREIGN_ISSUE)
  }

  const stream = `${prefix}${caller.stream}`
  const toolCaller: ToolCaller = {
    project,
    stream,
    agent: caller.agent,
    session: `${prefix}${caller.session}`,
    person,
    repo,
    issue: repo ? caller.issue ?? null : null,
    issueRef: (branch) => (repo && branch === stream ? caller.issue_ref ?? null : null),
    headRepo: () => headRepo,
    repoRoot: null,
  }
  try {
    const run = () => runInboxTool(db, toolCaller, tool, args, EVERY_TIME)
    // a card named by id is answered only in the call's project; any other reads as unknown
    const id = args['id']
    const out = (tool === 'answer' || tool === 'resolve') && typeof id === 'string'
      ? whileInScope(db, [project], { item: id }, run) ?? { result: { ok: false, reason: 'not_found' } }
      : run()
    const result = out.result
    // every not_yours leaves in one shape: the refusal a thrown NotYoursError gives
    if (typeof id === 'string' && (result as { ok?: unknown; reason?: unknown }).ok === false && (result as { reason?: unknown }).reason === 'not_yours') {
      return refusal('not_yours', notYours(db, getItem(db, id)?.person ?? null, 'card').message)
    }
    // only the result leaves the hub, with the keys of the asks the call made (as GET /api/shared/asks names
    // them) so the guest's Mac can wake its agent: never the plan the core read or the asks themselves
    return { status: 200, body: { ok: true, result: unprefixed(result, prefix), asks: askKeys(out) } }
  } catch (error) {
    const refused = refusalFor(error)
    if (refused) return refused
    throw error
  }
}

/**
 * The guest's person: the pairing's login, never the body's. Read first, and written (upsertPerson) only
 * when the person is missing or remote.json gives a name the table does not hold, so a poll takes no write lock.
 */
function personOf(db: Database.Database, guest: SharedGuest): string {
  const found = findPerson(db, guest.login)
  return found && (guest.name === null || found.name === guest.name) ? found.id : upsertPerson(db, guest.login, guest.name)
}

// ── the routes ──────────────────────────────────────────────────────────────

/** The body as text, at most `max` bytes of strict UTF-8 JSON; null otherwise. Never reads past the limit. */
export async function readBody(c: Context, max: number): Promise<string | null> {
  const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') return null
  const length = c.req.header('content-length')
  if (length !== undefined && !(/^\d{1,9}$/.test(length) && Number(length) <= max)) return null
  const chunks: Uint8Array[] = []
  let total = 0
  const body = c.req.raw.body
  if (body) {
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    return null
  }
}

function parseJson(text: string | null): unknown {
  if (text === null) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * Registers POST /api/shared/call, POST /api/shared/leave and GET /api/shared/asks on a guest's
 * scoped viewer. `guestOf` is the gate's answer for the request; without a guest each answers a bare 403.
 */
export function sharedCallRoutes(app: Hono, db: Database.Database, guestOf: (c: Context) => SharedGuest | null): void {
  const send = (c: Context, answer: Refusal) => c.json(answer.body, answer.status)
  const sendText = (c: Context, text: string) => c.body(text, 200, { 'Content-Type': 'application/json' })

  app.post('/api/shared/call', async (c) => {
    const guest = guestOf(c)
    if (!guest) return c.text('Forbidden', 403)
    const value = parseJson(await readBody(c, CALL_MAX))
    if (value === undefined) return send(c, refusal('bad_request', 'The call must be one JSON object of at most 256 KiB.'))
    const parsed = CALL.safeParse(value)
    if (!parsed.success) return send(c, refusal('bad_request', zodWords(parsed.error)))
    // the person is the pairing's that passed the gate, never the body's
    const person = personOf(db, guest)
    const now = Date.now()
    const state = stateOf(db, person)
    prune(state, now)
    // a call id seen in the last ten minutes gets the answer it got, whatever the rules say now
    const replay = state.answered.get(parsed.data.call)
    if (replay) return sendText(c, replay.text)
    const answer = runCall(db, guest, person, parsed.data, state, now)
    if (answer.status !== 200) return send(c, answer)
    // only an answer that ran is kept: a refused call may be sent again with the same id
    const text = JSON.stringify(answer.body)
    remember(state, parsed.data.call, now, text)
    return sendText(c, text)
  })

  app.post('/api/shared/leave', async (c) => {
    const guest = guestOf(c)
    if (!guest) return c.text('Forbidden', 403)
    const parsed = LEAVE.safeParse(parseJson(await readBody(c, LEAVE_MAX)))
    if (!parsed.success) return send(c, refusal('bad_request', 'The body must be { "project": name }.'))
    const { project } = parsed.data
    if (isReservedProject(project) || !guest.projects.includes(project)) return send(c, refusal('not_shared', NOT_SHARED))
    const person = personOf(db, guest)
    return c.json({ ok: true, resolved: resolvePersonQuestions(db, person, project, LEFT_OUTCOME) })
  })

  app.get('/api/shared/asks', (c) => {
    const guest = guestOf(c)
    if (!guest) return c.text('Forbidden', 403)
    const person = personOf(db, guest)
    return c.json({ asks: guest.agents.length === 0 ? [] : listPersonAsks(db, person, guest.agents) })
  })
}

type GuestScope = Readonly<{ person: string; agents: readonly string[]; names: Readonly<Record<string, string>> }>

// #755: what guestScope reads from: the people's names, and who has a card, plan, step or answer in a project
const SCOPE_DOMAINS = ['people', 'items', 'boards', 'board_rows'] as const satisfies readonly SnapshotDomain[]
// #755: each guest's last scope, by login: kept while the guest's own fields and SCOPE_DOMAINS stand still
const SCOPES = new WeakMap<Database.Database, Map<string, { guest: string; state: SnapshotReadState; scope: GuestScope }>>()

/**
 * What a guest's /api/version adds to `scope`: its person, where its agents are on, and the names of
 * the people of its projects (the owner's under `owner`, and its own), never anyone else on the hub.
 * #755: every guest request reads it (the scope tag), so it is kept, one per guest, until the guest's
 * remote.json entry or a write to SCOPE_DOMAINS changes what it would read.
 */
export function guestScope(db: Database.Database, guest: SharedGuest): GuestScope {
  let kept = SCOPES.get(db)
  if (!kept) SCOPES.set(db, kept = new Map())
  const key = JSON.stringify([guest.name, guest.projects, guest.agents])
  const before = readSnapshotState(db)
  const hit = kept.get(guest.login)
  if (hit && hit.guest === key && sameSnapshotState(SCOPE_DOMAINS, hit.state, before)) return hit.scope
  kept.delete(guest.login)
  const person = personOf(db, guest)
  const names: Record<string, string> = {}
  const owner = personName(db, null)
  if (owner !== null) names['owner'] = owner
  for (const each of listPeopleIn(db, guest.projects)) names[each.id] = each.name
  const own = personName(db, person)
  if (own !== null) names[person] = own
  const scope = { person, agents: [...guest.agents], names }
  // personOf may have written the person: kept only when nothing it read from moved meanwhile
  if (sameSnapshotState(SCOPE_DOMAINS, before, readSnapshotState(db))) kept.set(guest.login, { guest: key, state: before, scope })
  return scope
}

/**
 * GET /api/remote-entry/sessions?project=<name> on the loopback app, with the owner token: every open
 * session of the project, idle or not (src/store.ts listOpenSessions). Main decides from it whether an
 * old session is still there; the 15-minute cutoff of /api/activity would miss one left open in a terminal.
 */
export function openSessionsRoute(db: Database.Database, ownerToken: string): Handler {
  return (c) => {
    if (!ownerTokenMatches(c.req.header('x-agent-inbox-owner'), ownerToken)) return c.text('Forbidden', 403)
    const project = c.req.query('project')
    if (project === undefined || project === '' || project.length > 254) return c.json({ error: 'bad_project' }, 400, { 'Cache-Control': 'no-store' })
    return c.json(listOpenSessions(db, project), 200, { 'Cache-Control': 'no-store' })
  }
}
