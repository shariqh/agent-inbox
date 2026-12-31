import Database from 'better-sqlite3'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdirSync } from 'node:fs'
import type { ServerSource } from './server-source.js'
import { isReservedProject } from '../public/reserved-projects.js'
import { PLACE_NAME, PLACE_PANE, PLACE_REMOTE_SESSION } from '../public/place.js'

export type Kind = 'question' | 'note' | 'done'
export type Status = 'open' | 'resolved' | 'dismissed'
// which channel the current answer came through: the human typed it into the
// inbox card, or an agent recorded what they said in chat (issue #29)
export type ReplySource = 'inbox' | 'agent'
export type ResponseKind = 'answer' | 'clarify' | 'decline'
export type ActionOwner = 'decision' | 'task' | 'approval'

// A proposed human response attached to a question item or decision-shaped
// blocked row; detail carries the tradeoff shown beside the choice.
export interface QuestionOption {
  label: string
  detail?: string
  recommended?: boolean
}

export interface Item {
  id: string
  project: string
  stream: string
  agent: string
  // The agent session that raised this item — lets the viewer tell whether the
  // asking agent is still alive (null on legacy rows and non-agent inserts).
  //
  // TWO ID SPACES LIVE IN THIS COLUMN. Normally it is an MCP session id (a
  // randomUUID minted in src/mcp.ts), which is also what `activity.session`
  // holds, so classifyLiveness can join them. A backstop item written by the
  // hooks runtime (src/hook.ts, issue #10) instead carries the *harness*
  // (Claude Code) session id, which is never in the activity table — so the
  // join always misses and the item can never classify 'waiting'. It gets
  // 'parked', and 'stale' once older than STALE_MS (72h); both are
  // non-escalating, which is the point. That degradation is deliberate and
  // load-bearing: a hook item can therefore never masquerade as a live blocked
  // agent or escalate a rail badge to red. Any future code that joins this
  // column against `activity` must know both spaces are here.
  session: string | null
  // shared project — whose card this is: a `people.id`, or NULL for the owner
  // (every card written before shared projects, and every card the owner's own
  // agents write). Nothing reads it yet.
  person: string | null
  // shared project — who answered: a `people.id`, or NULL for the owner (and for
  // an ask not yet answered). Nothing reads it yet.
  reply_by: string | null
  // shared project — who wrote the note on the card: a `people.id`, or NULL for the owner
  // (and for a card with no note).
  annotation_by: string | null
  kind: Kind
  title: string
  detail: string
  next_step: string
  action_owner: ActionOwner | null
  // issue #612 — 1 on a `done` item whose next_step asked the human to act (a
  // hand-off), set by insertItem alone; NULL on every other item, and on every
  // row written before the column.
  handoff: number | null
  impact: string
  next_after: string
  context: string
  status: Status
  annotation: string | null
  annotated_at: string | null
  annotation_seen_at: string | null
  annotation_seen_by: string | null
  options: QuestionOption[] | null
  reply: string | null
  reply_context: string | null
  replied_at: string | null
  reply_seen_at: string | null
  reply_source: ReplySource | null
  reply_kind: ResponseKind | null
  response_revision: number
  snoozed_until: string | null
  // issue #247 — the human's "Pin for later": set aside with no return time.
  // Human-owned and NOT content (see pinItem); a trigger clears it when the ask ends.
  pinned_at: string | null
  // issue #217 — the human's "I'll take a while" for a Copilot answer watcher:
  // stopped for good (`watch_stopped_until` NULL) or until a time. Human-owned
  // and NOT content: writing it moves neither updated_at nor response_revision.
  watch_stopped_at: string | null
  watch_stopped_until: string | null
  // issue #217 — who raised this ask, recorded only by writers that know the
  // watch stop. NULL on items an older server raised: its watcher ignores a stop.
  action_agent: string | null
  // issue #704 — when the server handed this ask's agent a watcher's launch
  // contract. NULL on an ask an older server raised, which issued none: the viewer
  // draws the wait-stop control only for an opencode ask that has it.
  watch_issued_at: string | null
  outcome: string
  outcome_at: string | null
  // issue #30 — the source-link identity inferred locally at write time:
  // `owner/name` for a github.com remote, and the issue number the BRANCH names.
  // Both null whenever the answer was not unambiguous, and null on every row
  // written before #30 (the additive migration backfills nothing — deliberately;
  // there is no way to know what a historical item's remote was).
  repo: string | null
  issue_ref: number | null
  // issue #157 — the `owner/name` this item's branch is PUSHED to, where its PR
  // must come from (`repo` is the base the PR is opened against). NULL when none
  // was inferred and on every row written before #157: a same-repository PR.
  // Issue #183: a `gh pr checkout` branch that tracks a pull request's ref and
  // pushes back where it fetches from records that ref (`refs/pull/<n>/head`)
  // instead, which no PR can verify against.
  head_repo: string | null
  // issue #324 — the folder of the repository the asking session ran in (its
  // `git rev-parse --show-toplevel`), against which the viewer resolves
  // repo-relative paths in the item's text. NULL when none was detected and on
  // every row an older server wrote: those paths then stay plain text. Viewer
  // only: agent reads never carry it (src/shape.ts).
  repo_root: string | null
  // the relay connection (`c_` + 32 hex) whose ask this is; NULL on every other item and on every
  // row an older process writes. Only the relay's own operations read or write such an item.
  relay_conn: string | null
  // the project a relay ask names for itself, for display only: the item stays in `@relay`, and every
  // rule on who may read or close it keys on that project and on relay_conn. NULL on every other item.
  relay_project: string | null
  created_at: string
  updated_at: string
  resolved_at: string | null
}

export interface NewItem {
  project: string
  stream: string
  agent: string
  session?: string
  /** shared project: a `people.id`; null or omitted is the owner */
  person?: string | null
  kind: Kind
  title: string
  detail?: string
  next_step?: string
  action_owner?: ActionOwner | null
  impact?: string
  next_after?: string
  context?: string
  options?: QuestionOption[]
  // optional on the WRITE shape: every pre-#30 call site passes neither
  repo?: string | null
  issue_ref?: number | null
  head_repo?: string | null
  repo_root?: string | null
  relay_conn?: string | null
  relay_project?: string | null
}

export function defaultDbPath(): string {
  return process.env.AGENT_INBOX_DB ?? join(homedir(), '.agent-inbox', 'inbox.db')
}

// Issue #412: `@sessions` and `@mesh` are reserved (isReservedProject, from the
// one list the page shares). The viewer shows them like any project, so
// attention is unchanged; every project-scoped reader below returns nothing.

export function openDb(path: string = defaultDbPath()): Database.Database {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  // Every process shares this file through WAL + busy_timeout, but SQLite never
  // waits when a deferred reader is promoted to the writer, so any transaction
  // whose first statement reads and that may later write must be `.immediate()`.
  db.pragma('busy_timeout = 5000')
  db.pragma('journal_mode = WAL')
  migrate(db)
  return db
}

// ── snapshot domains: which writes can change which snapshot (issue #297) ────
//
// The viewer retains one serialized body per conditional snapshot and answers
// 304 while its token holds (src/viewer.ts). The token used to be the whole
// connection's data_version and total_changes(), so EVERY commit rebuilt every
// body, the activity write behind each MCP call included. Now each snapshot
// names the domains its bytes are built from (SNAPSHOT_SOURCES in viewer.ts),
// and its token is their versions plus the schema cookie.
//
// A domain is one table, read whole or through some of its columns. TRIGGERS
// move its version, inside the writing statement's own transaction, never the
// callers: older servers and viewers share this file for days and run
// statements that know nothing of domains, and a trigger fires for those too
// (increment_item_response_revision's precedent). Hence:
//   - every insert and delete moves each domain of its table. An update moves a
//     whole-table domain when it sets any column, except that a delivery stamp
//     pending() re-applies on every poll moves it only when its value changed;
//     it moves a column domain only when one of the domain's values changed;
//   - a whole-table domain's update triggers cover every column its table has
//     when they are made, at the end of every migration, so whichever build
//     adds a column also adds a trigger that watches it. A column domain's
//     table fails test/snapshot-domains.test.ts when it gains a column, until
//     someone decides whether the domain reads it;
//   - a trigger is never dropped or redefined. Its name carries a hash of its
//     SQL, so a changed definition is a NEW trigger beside the old one, which
//     keeps older processes sharing the file exact (at worst it moves a version
//     for nothing). Nor is snapshot_domains or any row of it ever dropped,
//     reset or rewritten, nor a domain retired, since an older process may
//     still read it; a future rebuild of a watched table must re-create every
//     snapshot_ trigger the old table had, in the same transaction;
//   - versions only grow, and commit or roll back with the write, so equal
//     versions before and after a read prove that no write to the domain
//     committed in between. They start at a random 48-bit value. A domain
//     whose version proves nothing (no row, or a trigger missing:
//     untrustedDomains below) falls back to the commit token every snapshot
//     used before #297: rebuilt after any commit, a 304 otherwise.
// Tables no snapshot reads (presence, claim history, the hook and refresh
// leases, reply intents, the pre-#157 source_links) carry no trigger: a write
// there moves nothing, so presence, liveness and claims never rebuild a body.
interface SnapshotDomainSpec {
  readonly table: string
  /** omitted: every column, including any a later build adds (its migration adds a trigger watching it) */
  readonly columns?: readonly string[]
  /**
   * Of a whole-table domain: the delivery stamps pending() re-applies, unchanged,
   * on every poll (#37). Their triggers compare values, so a re-delivery moves
   * nothing; every other column moves the domain whenever a statement sets it.
   */
  readonly restamped?: readonly string[]
}

export const SNAPSHOT_DOMAINS = {
  items: { table: 'items', restamped: ['annotation_seen_at', 'annotation_seen_by', 'reply_seen_at'] },
  // what listLinkTargets() and closedProjects() read of an item; `person`: a friend's card counts only where its repository passes LOOKUP_OK
  items_links: { table: 'items', columns: ['created_at', 'head_repo', 'person', 'project', 'repo', 'status', 'stream'] },
  // ...and listIssueEntities(), which adds the issue, the id and content time
  items_issues: {
    table: 'items',
    columns: ['created_at', 'head_repo', 'id', 'issue_ref', 'person', 'project', 'repo', 'status', 'stream', 'updated_at'],
  },
  boards: { table: 'boards' },
  // closedProjects(): a plan created in a closed project reopens it (#32)
  boards_closure: { table: 'boards', columns: ['created_at', 'project'] },
  boards_links: { table: 'boards', columns: ['created_at', 'head_repo', 'person', 'project', 'repo', 'status', 'stream'] },
  boards_issues: {
    table: 'boards',
    columns: [
      'created_at', 'head_repo', 'id', 'issue_pin_number', 'issue_pin_repo', 'issue_ref', 'person', 'project', 'repo',
      'status', 'stream', 'updated_at',
    ],
  },
  board_rows: {
    table: 'board_rows',
    restamped: ['annotation_seen_at', 'annotation_seen_by', 'handled_seen_at', 'handled_seen_by'],
  },
  // a linked row of an active or archived plan (listIssueEntities)
  board_rows_issues: { table: 'board_rows', columns: ['board_id', 'id', 'issue_number', 'issue_repo', 'person', 'updated_at'] },
  projects: { table: 'projects' },
  issue_snapshots: { table: 'issue_snapshots' },
  source_links_by_head: { table: 'source_links_by_head' },
  // what issue identity (public/issue-key.js) reads of a cached PR
  source_links_by_head_issues: {
    table: 'source_links_by_head',
    columns: ['branch', 'closing_refs', 'fetched_at', 'head_repo', 'issue_number', 'repo'],
  },
  // issue #411 — pending() re-applies the first-delivery stamp on every poll
  session_messages: { table: 'session_messages', restamped: ['delivered_at', 'delivered_by'] },
  // issue #412 step 3 — driven-session launches (/api/launches)
  launches: { table: 'launches' },
  // issue #612 — requests (GET /api/requests arrives with the viewer, PR 4);
  // pending() re-applies the acknowledgement's delivery stamp on every poll
  requests: { table: 'requests', restamped: ['ack_delivered_at'] },
  // #755 — the names a guest's scope carries (guestScope in src/shared-calls.ts keeps it until this moves)
  people: { table: 'people' },
} as const satisfies Record<string, SnapshotDomainSpec>

export type SnapshotDomain = keyof typeof SNAPSHOT_DOMAINS

export interface SnapshotReadState {
  /** the schema cookie: any DDL, VACUUM or backup restore moves it */
  schemaVersion: number
  /**
   * Each domain's token: its version, or, when the version proves nothing (the
   * hub has no row for the domain, or lacks one of its triggers), the token
   * every snapshot used before #297, `commits:<data_version>:<total_changes()>`,
   * which moves with any commit from any connection.
   */
  domains: Record<SnapshotDomain, number | string>
  inTransaction: boolean
}

// One statement, so the schema cookie, every version and the commit fallback
// come from one read snapshot. A read inside a transaction can see uncommitted
// versions that a rollback takes back, and total_changes() counts writes a
// rollback undoes, so the viewer never publishes from one.
export function readSnapshotState(db: Database.Database): SnapshotReadState {
  const rows = db.prepare(`SELECT s.schema_version AS schemaVersion, c.data_version AS dataVersion,
      total_changes() AS totalChanges, d.domain AS domain, d.version AS version
    FROM pragma_schema_version AS s, pragma_data_version AS c LEFT JOIN snapshot_domains AS d ON 1`).all() as Array<{
    schemaVersion: number
    dataVersion: number
    totalChanges: number
    domain: string | null
    version: number | null
  }>
  const { schemaVersion, dataVersion, totalChanges } = rows[0]!
  const untrusted = untrustedDomains(db, schemaVersion)
  const versions = new Map(rows.map((row) => [row.domain, row.version]))
  const commits = `commits:${dataVersion}:${totalChanges}`
  const domains = Object.fromEntries(Object.keys(SNAPSHOT_DOMAINS).map((domain) => {
    const version = versions.get(domain)
    return [domain, typeof version === 'number' && !untrusted.has(domain) ? version : commits]
  })) as Record<SnapshotDomain, number | string>
  return { schemaVersion, domains, inTransaction: db.inTransaction }
}

// Equal tokens of these domains, read outside any transaction under one schema,
// prove that no write that could change what was read from them committed
// between the two reads. A domain whose version proves nothing carries the
// commit token instead, so it is read again after any commit.
export function sameSnapshotState(domains: readonly SnapshotDomain[], a: SnapshotReadState, b: SnapshotReadState): boolean {
  return !a.inTransaction && !b.inTransaction && a.schemaVersion === b.schemaVersion
    && domains.every((domain) => a.domains[domain] === b.domains[domain])
}

interface SnapshotTrigger {
  name: string
  domain: string
  sql: string
}

// A table, column or trigger name as an SQL identifier: double-quoted, with any
// quote in it doubled, so a column a later build names with an SQL keyword
// ("order", "group") cannot make every openDb throw.
const quoted = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`

// The triggers of each domain: one for inserts, one for deletes, and update
// triggers. SQLite compiles every trigger a statement may fire into that
// statement, and store.ts prepares its statements per call, so the update
// triggers are shaped by what they cost there:
//   - a whole-table domain has one trigger over every column its table has
//     when the triggers are made, at the end of every migration, so whichever
//     build adds a column also adds a trigger that watches it. It fires when a
//     statement SETS one of them, with no WHEN: comparing every column cost each
//     prepared statement ~25 µs. Its restamped columns are left out of it and
//     get one trigger each that fires only when the value changed;
//   - a column domain has one trigger over its own columns that fires only when
//     one of their values changed, so a write that restamps a plan's branch
//     with the same branch moves nothing.
// Rowids are never written by any statement (VACUUM renumbers them, but moves
// the schema cookie). The comparisons are BINARY so that a NOCASE column, if
// one is ever value-checked, cannot hide a change of case. Each name ends in a
// hash of the trigger's own text: an unchanged definition keeps its name, a
// changed one gets a new trigger beside the old one, and nothing here ever
// drops one.
function snapshotDomainTriggers(db: Database.Database): SnapshotTrigger[] {
  const triggers: SnapshotTrigger[] = []
  for (const [domain, spec] of Object.entries(SNAPSHOT_DOMAINS) as Array<[string, SnapshotDomainSpec]>) {
    const table = quoted(spec.table)
    const add = (event: string, when: string): void => {
      const body = `${when}
    BEGIN
      UPDATE snapshot_domains SET version = version + 1 WHERE domain = '${domain}';
    END`
      const name = `snapshot_${domain}_${event}_${createHash('sha256').update(body).digest('hex').slice(0, 12)}`
      triggers.push({ name, domain, sql: `CREATE TRIGGER IF NOT EXISTS ${quoted(name)}
    ${body}` })
    }
    const list = (columns: readonly string[]): string => columns.map(quoted).join(', ')
    const changed = (columns: readonly string[]): string =>
      columns.map((column) => `NEW.${quoted(column)} IS NOT OLD.${quoted(column)} COLLATE BINARY`).join(' OR ')
    add('insert', `AFTER INSERT ON ${table}`)
    add('delete', `AFTER DELETE ON ${table}`)
    if (spec.columns) {
      add('update', `AFTER UPDATE OF ${list(spec.columns)} ON ${table}
    WHEN ${changed(spec.columns)}`)
      continue
    }
    const columns = db.prepare(`SELECT name FROM pragma_table_info(?) ORDER BY cid`).pluck().all(spec.table) as string[]
    const restamped = new Set(spec.restamped)
    add('update', `AFTER UPDATE OF ${list(columns.filter((column) => !restamped.has(column)))} ON ${table}`)
    for (const column of columns.filter((name) => restamped.has(name))) {
      add(`update_${column}`, `AFTER UPDATE OF ${list([column])} ON ${table}
    WHEN ${changed([column])}`)
    }
  }
  return triggers
}

// Review of #368: a version proves something only while every trigger that
// moves it exists. One the hub lacks (dropped by hand, or not yet made for a
// column a later build added, since this process opened the hub long before)
// lets a write change the domain unseen. Such a domain falls back to the
// commit token in readSnapshotState: rebuilt after any commit, a 304
// otherwise, as before #297. Only an openDb that generates the same trigger
// text heals it: this build's, or a later one whose generator did not change.
// A later build whose generator did change makes triggers under other names,
// and the fallback lasts until a process of this build opens the hub. The
// triggers change only with the schema cookie, so this is decided once per
// cookie, and never remembered from inside a transaction: a rollback takes the
// cookie back, and a later commit can return it to the value it read.
const ALL_DOMAINS: ReadonlySet<string> = new Set(Object.keys(SNAPSHOT_DOMAINS))
const trustedSchemas = new WeakMap<Database.Database, { schemaVersion: number; untrusted: ReadonlySet<string> }>()

function untrustedDomains(db: Database.Database, schemaVersion: number): ReadonlySet<string> {
  const known = trustedSchemas.get(db)
  if (known?.schemaVersion === schemaVersion) return known.untrusted
  const existing = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).pluck().all() as string[])
  const untrusted = new Set(snapshotDomainTriggers(db).filter((trigger) => !existing.has(trigger.name)).map((trigger) => trigger.domain))
  // the schema moved under these reads, so they prove nothing
  if (db.prepare(`SELECT schema_version FROM pragma_schema_version`).pluck().get() !== schemaVersion) return ALL_DOMAINS
  if (!db.inTransaction) trustedSchemas.set(db, { schemaVersion, untrusted })
  return untrusted
}

// Last in runMigrations, after every column it may watch exists.
function migrateSnapshotDomains(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS snapshot_domains (
      domain TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`)
  // A version starts at a random 48-bit value (masked, since abs() overflows
  // on the lowest random()), so a row seeded again after a reset cannot climb
  // back to a version an idle viewer cached.
  const seed = db.prepare(`INSERT OR IGNORE INTO snapshot_domains (domain, version) VALUES (?, random() & 281474976710655)`)
  for (const domain of Object.keys(SNAPSHOT_DOMAINS)) seed.run(domain)
  // Every process opens the hub, so skip the statements whose trigger exists.
  const existing = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).pluck().all() as string[])
  for (const trigger of snapshotDomainTriggers(db)) if (!existing.has(trigger.name)) db.exec(trigger.sql)
}

function migrate(db: Database.Database): void {
  // Reserve the WAL writer before any migration reads. A deferred transaction
  // cannot wait when a stale read snapshot is promoted to a writer.
  db.transaction(() => runMigrations(db)).immediate()
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '',
      action_owner TEXT,
      impact TEXT NOT NULL DEFAULT '',
      next_after TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      annotation TEXT,
      annotated_at TEXT,
      annotation_seen_at TEXT,
      annotation_seen_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      reply_kind TEXT,
      response_revision INTEGER NOT NULL DEFAULT 0,
      snoozed_until TEXT,
      outcome TEXT NOT NULL DEFAULT '',
      outcome_at TEXT,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_items_status_project ON items(status, project);
    CREATE INDEX IF NOT EXISTS idx_items_created ON items(created_at);
    CREATE TABLE IF NOT EXISTS item_reply_intents (
      item_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      applied INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (item_id, client_id, action_id)
    );
    CREATE INDEX IF NOT EXISTS idx_item_reply_intents_high_water
      ON item_reply_intents(item_id, client_id, sequence);
    CREATE TRIGGER IF NOT EXISTS delete_item_reply_intents
      AFTER DELETE ON items
      BEGIN
        DELETE FROM item_reply_intents WHERE item_id = OLD.id;
      END;
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_read_at TEXT,
      UNIQUE(project, title)
    );
    CREATE TABLE IF NOT EXISTS board_rows (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '',
      action_owner TEXT,
      impact TEXT NOT NULL DEFAULT '',
      next_after TEXT NOT NULL DEFAULT '',
      options TEXT,
      context TEXT NOT NULL DEFAULT '',
      annotation TEXT,
      annotation_kind TEXT,
      annotated_at TEXT,
      snoozed_until TEXT,
      outcome TEXT NOT NULL DEFAULT '',
      outcome_at TEXT,
      created_at TEXT,
      updated_at TEXT,
      action_started_at TEXT,
      action_version INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      history TEXT,
      position INTEGER NOT NULL,
      UNIQUE(board_id, label)
    );
    CREATE INDEX IF NOT EXISTS idx_boards_status_project ON boards(status, project);
    CREATE INDEX IF NOT EXISTS idx_board_rows_board ON board_rows(board_id, position);
    CREATE TABLE IF NOT EXISTS activity (
      session TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      doing TEXT NOT NULL,
      last_doing TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      children TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_activity_live ON activity(ended_at, updated_at);
    CREATE TABLE IF NOT EXISTS activity_spans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session TEXT NOT NULL,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      doing TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      ended_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_spans_open ON activity_spans(session) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_activity_spans_project_started ON activity_spans(project, started_at);
    -- listActivitySpans' since overlap: a range over closed ends plus the
    -- open (NULL) group. Deliberately not last_active_at, which every call bumps.
    CREATE INDEX IF NOT EXISTS idx_activity_spans_ended ON activity_spans(ended_at);
    CREATE TABLE IF NOT EXISTS projects (
      project TEXT PRIMARY KEY,
      closed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_items_project_created ON items(project, created_at);
    CREATE TABLE IF NOT EXISTS source_links (
      repo TEXT NOT NULL,
      branch TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'github',
      pr_number INTEGER,
      pr_url TEXT,
      pr_title TEXT,
      pr_state TEXT,
      pr_head_sha TEXT,
      pr_draft INTEGER,
      review_decision TEXT,
      checks TEXT,
      issue_number INTEGER,
      issue_url TEXT,
      issue_title TEXT,
      preview_url TEXT,
      preview_environment TEXT,
      preview_deployment_id INTEGER,
      preview_updated_at TEXT,
      preview_error TEXT,
      tldr TEXT,
      fetched_at TEXT,
      checked_at TEXT NOT NULL,
      error TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (repo, branch)
    );
    CREATE TABLE IF NOT EXISTS source_links_by_head (
      repo TEXT NOT NULL,
      branch TEXT NOT NULL,
      head_repo TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'github',
      pr_number INTEGER,
      pr_url TEXT,
      pr_title TEXT,
      pr_state TEXT,
      pr_head_sha TEXT,
      pr_draft INTEGER,
      review_decision TEXT,
      checks TEXT,
      issue_number INTEGER,
      issue_url TEXT,
      issue_title TEXT,
      preview_url TEXT,
      preview_environment TEXT,
      preview_deployment_id INTEGER,
      preview_updated_at TEXT,
      preview_error TEXT,
      tldr TEXT,
      fetched_at TEXT,
      checked_at TEXT NOT NULL,
      error TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (repo, branch, head_repo)
    );
    CREATE TABLE IF NOT EXISTS issue_snapshots (
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      provider TEXT NOT NULL DEFAULT 'github',
      snapshot TEXT,
      fetched_at TEXT,
      checked_at TEXT NOT NULL,
      error TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (repo, number)
    );
    CREATE TABLE IF NOT EXISTS issue_refresh_claims (
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      owner TEXT NOT NULL,
      lease_until TEXT NOT NULL,
      PRIMARY KEY (repo, number)
    );
    CREATE TABLE IF NOT EXISTS hook_watch_claims (
      claim_key TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      claimed_at TEXT NOT NULL
    );
    -- issue #411 — the human's messages to one MCP session (see sendSessionMessage)
    CREATE TABLE IF NOT EXISTS session_messages (
      id TEXT PRIMARY KEY,
      session TEXT NOT NULL,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open',
      delivered_at TEXT,
      delivered_by TEXT,
      outcome TEXT NOT NULL DEFAULT '',
      closed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_session_messages_session ON session_messages(session, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_session_messages_closed ON session_messages(status, closed_at);
    -- issue #612 — the work the human asked one session to do (the requests section below).
    -- Older processes never name this table.
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'unknown',
      session TEXT NOT NULL,
      chat TEXT,
      turn TEXT,
      midturn INTEGER,
      origin TEXT NOT NULL,
      state TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      outcome TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '',
      parent TEXT,
      issue_repo TEXT,
      issue_number INTEGER,
      item TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      opened_at TEXT NOT NULL,
      filed_at TEXT,
      updated_at TEXT NOT NULL,
      closed_at TEXT,
      acked_at TEXT,
      ack_delivered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_requests_session ON requests(session, state, opened_at);
    CREATE INDEX IF NOT EXISTS idx_requests_chat ON requests(chat, state);
    CREATE INDEX IF NOT EXISTS idx_requests_closed ON requests(state, closed_at);
    -- issue #412 step 3 — a session Agent Inbox started and drives (see createLaunch).
    -- Older processes never name these tables.
    CREATE TABLE IF NOT EXISTS launches (
      id TEXT PRIMARY KEY,
      host TEXT NOT NULL,
      project TEXT NOT NULL,
      stream TEXT NOT NULL DEFAULT '',
      cwd TEXT NOT NULL,
      mode TEXT NOT NULL,
      model TEXT,
      reasoning_effort TEXT,
      budget_active_ms INTEGER,
      budget_tool_calls INTEGER,
      prompt TEXT NOT NULL,
      spec_version INTEGER NOT NULL,
      status TEXT NOT NULL,
      end_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      parked_at TEXT,
      park_reason TEXT,
      ended_at TEXT,
      stop_requested_at TEXT,
      acp_session TEXT,
      sessions TEXT,
      driver_pid INTEGER,
      child_pgid INTEGER,
      child_started_at TEXT,
      host_pid INTEGER,
      active_ms INTEGER NOT NULL DEFAULT 0,
      tool_calls INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_launches_status ON launches(status, updated_at);
    -- the approval asks a launch's driver filed in @sessions, by item, with the
    -- revision and options its signature covers (see fileLaunchAsk)
    CREATE TABLE IF NOT EXISTS launch_asks (
      item_id TEXT PRIMARY KEY,
      launch_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      options TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_launch_asks_launch ON launch_asks(launch_id);
    -- the shared location (Google Drive first): its one settings row, a copy per real path and a
    -- link per card path (the shared location section below). Nothing secret is stored here.
    -- Older processes never name these tables.
    CREATE TABLE IF NOT EXISTS shared_location (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      state TEXT NOT NULL DEFAULT 'disconnected',
      account_id TEXT,
      account_email TEXT,
      root_id TEXT,
      root_link TEXT,
      folders TEXT NOT NULL DEFAULT '{}',
      projects_all INTEGER NOT NULL DEFAULT 0,
      projects TEXT NOT NULL DEFAULT '[]',
      day TEXT,
      day_count INTEGER NOT NULL DEFAULT 0,
      day_bytes INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT,
      lease_until INTEGER,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_copies (
      real_path TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      name TEXT,
      state TEXT NOT NULL,
      reason TEXT,
      remote_id TEXT,
      link TEXT,
      size INTEGER,
      mtime_ms INTEGER,
      md5 TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_try_at INTEGER,
      sent_at INTEGER,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_links (
      kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      path TEXT NOT NULL,
      project TEXT NOT NULL,
      real_path TEXT NOT NULL,
      PRIMARY KEY (kind, entity_id, path)
    );
    CREATE INDEX IF NOT EXISTS shared_links_real_path ON shared_links(real_path);
  `)
  db.prepare(`INSERT OR IGNORE INTO shared_location (id, updated_at) VALUES (1, ?)`).run(new Date().toISOString())
  ensureColumn(db, 'board_rows', 'context', `TEXT NOT NULL DEFAULT ''`)
  ensureColumn(db, 'board_rows', 'annotated_at', 'TEXT')
  ensureColumn(db, 'boards', 'last_read_at', 'TEXT')
  ensureColumn(db, 'activity', 'idle', 'INTEGER NOT NULL DEFAULT 0')
  // issue #45 — the second activity stamp. NULL means "this session has not made
  // a tool call since the column existed": a brand-new presence row (registered
  // before the first call) and every row written by a server process still
  // running the old code. Both fall back to `started_at`, so a fresh connection
  // is never born cold and a days-old legacy claim is.
  ensureColumn(db, 'activity', 'last_call_at', 'TEXT')
  // issue #724 — until when a status call that listed a running child holds the
  // claim past the normal cold cutoff. NULL when it listed none.
  ensureColumn(db, 'activity', 'claim_hold_until', 'TEXT')
  // issue #744 — the same hold on the claim's open span, so the ribbon's span
  // runs while the card says working. NULL when the claim holds nothing.
  ensureColumn(db, 'activity_spans', 'held_until', 'TEXT')
  // issue #197 — the Agent Inbox build the session's MCP server runs, and
  // whether it runs from an installed agent runtime or a checkout, written by
  // that server's own presence and status writes. NULL on legacy rows and on
  // rows written by older servers: the viewer then shows nothing rather than a guess.
  // Display only, never a liveness or work signal.
  ensureColumn(db, 'activity', 'server_version', 'TEXT')
  ensureColumn(db, 'activity', 'server_source', 'TEXT')
  // issue #253 — the process that started this session's MCP server (Claude
  // Code, for a stdio server it spawned) and the server's own pid. A Claude
  // Code hook is a child of that same process, so its parent pid finds the
  // servers of its own session. NULL on legacy rows and on rows older servers
  // write: no hook links to them, and the hook watches the cwd project alone.
  ensureColumn(db, 'activity', 'host_pid', 'INTEGER')
  ensureColumn(db, 'activity', 'server_pid', 'INTEGER')
  migrateActivitySynopsis(db)
  ensureColumn(db, 'items', 'context', `TEXT NOT NULL DEFAULT ''`)
  ensureColumn(db, 'items', 'next_step', `TEXT NOT NULL DEFAULT ''`)
  ensureColumn(db, 'items', 'options', 'TEXT')
  ensureColumn(db, 'items', 'reply', 'TEXT')
  ensureColumn(db, 'items', 'reply_context', 'TEXT')
  ensureColumn(db, 'items', 'replied_at', 'TEXT')
  ensureColumn(db, 'items', 'reply_seen_at', 'TEXT')
  ensureColumn(db, 'items', 'reply_source', 'TEXT')
  ensureColumn(db, 'items', 'session', 'TEXT')
  ensureColumn(db, 'items', 'repo', 'TEXT')
  ensureColumn(db, 'items', 'issue_ref', 'INTEGER')
  // issue #157 — the head repository the branch is pushed to. NULL on every
  // legacy row: it then expects a same-repository PR (see listLinkTargets).
  ensureColumn(db, 'items', 'head_repo', 'TEXT')
  // the relay's asks: the connection each came through (src/relay-ops.ts). NULL on every other item
  // and on every row an older process writes: its INSERT never names it.
  ensureColumn(db, 'items', 'relay_conn', 'TEXT')
  db.exec(`CREATE INDEX IF NOT EXISTS idx_items_relay_conn ON items(relay_conn, created_at) WHERE relay_conn IS NOT NULL`)
  // the project a relay ask names, shown beside `@relay`; NULL on every row written before it
  ensureColumn(db, 'items', 'relay_project', 'TEXT')
  migrateReplyIntentLedger(db)
  ensureColumn(db, 'boards', 'repo', 'TEXT')
  ensureColumn(db, 'boards', 'issue_ref', 'INTEGER')
  ensureColumn(db, 'boards', 'head_repo', 'TEXT')
  ensureColumn(db, 'boards', 'revision', 'INTEGER NOT NULL DEFAULT 1')
  ensureColumn(db, 'board_rows', 'next_step', `TEXT NOT NULL DEFAULT ''`)
  ensureColumn(db, 'board_rows', 'options', 'TEXT')
  // issue #36 — the human's "I did my part" mark and its delivery mirror. Plain
  // additive columns: absence genuinely means "no value" (nobody has marked
  // anything), so unlike migrateAnnotationDelivery below there is nothing to
  // backfill and no flood to avoid.
  ensureColumn(db, 'board_rows', 'handled_at', 'TEXT')
  ensureColumn(db, 'board_rows', 'handled_seen_at', 'TEXT')
  ensureColumn(db, 'board_rows', 'handled_seen_by', 'TEXT')
  ensureColumn(db, 'source_links', 'pr_head_sha', 'TEXT')
  ensureColumn(db, 'source_links', 'preview_url', 'TEXT')
  ensureColumn(db, 'source_links', 'preview_environment', 'TEXT')
  ensureColumn(db, 'source_links', 'preview_deployment_id', 'INTEGER')
  ensureColumn(db, 'source_links', 'preview_updated_at', 'TEXT')
  ensureColumn(db, 'source_links', 'preview_error', 'TEXT')
  ensureColumn(db, 'source_links', 'revision', 'INTEGER NOT NULL DEFAULT 1')
  // issue #103 PR1b — every issue the cached PR closes, as JSON bound to the
  // fetched_at it was written with (see upsertSourceLink). NULL on legacy rows.
  ensureColumn(db, 'source_links_by_head', 'closing_refs', 'TEXT')
  // issue #217 — the human's stop for a Copilot answer watcher. Plain additive
  // columns: NULL means nobody asked the watcher to stop, so nothing to backfill.
  ensureColumn(db, 'items', 'watch_stopped_at', 'TEXT')
  ensureColumn(db, 'items', 'watch_stopped_until', 'TEXT')
  ensureColumn(db, 'board_rows', 'watch_stopped_at', 'TEXT')
  ensureColumn(db, 'board_rows', 'watch_stopped_until', 'TEXT')
  migrateRowActionWatchState(db)
  migrateActionLifecycle(db)
  migrateItemResponseRevision(db)
  migrateItemAnnotationDelivery(db)
  migrateAnnotationDelivery(db)
  // issue #103 PR2 — an explicit plan pin and row link, agent-owned. Plain
  // additive columns: no statement an older process runs names them, so its
  // writes keep them (test/mixed-version.test.ts), and nothing is backfilled.
  ensureColumn(db, 'boards', 'issue_pin_repo', 'TEXT')
  ensureColumn(db, 'boards', 'issue_pin_number', 'INTEGER')
  ensureColumn(db, 'board_rows', 'issue_repo', 'TEXT')
  ensureColumn(db, 'board_rows', 'issue_number', 'INTEGER')
  // issue #103 slice 2 — GitHub's issue dependencies, as JSON bound to the
  // fetched_at written beside them (see upsertIssueSnapshot). NULL on legacy
  // rows and after an older viewer's write: "unknown", never "no dependencies".
  ensureColumn(db, 'issue_snapshots', 'dependencies', 'TEXT')
  migratePinForLater(db)
  // issue #103 slice 2 (§4.3) — a row's agent-declared step dependencies, a
  // sorted JSON array of other rows' labels (NULL = none). Additive like PR2's
  // link columns: no statement an older process runs names it, so its writes
  // keep it (test/mixed-version.test.ts), and nothing is backfilled.
  ensureColumn(db, 'board_rows', 'waits_on', 'TEXT')
  // issue #324 — the repository folder repo-relative paths resolve against.
  // NULL on every legacy row and on every row an older server writes: its
  // statements never name the column, so they can neither set nor clear it.
  ensureColumn(db, 'items', 'repo_root', 'TEXT')
  ensureColumn(db, 'boards', 'repo_root', 'TEXT')
  // issue #612 — 1 marks a hand-off (a `done` item with a real next step). NULL
  // on every legacy row and on every row an older server writes: its INSERT
  // never names the column, so it stays a milestone there. No backfill.
  ensureColumn(db, 'items', 'handoff', 'INTEGER')
  // issue #306 — the call trace (written by recordActivityCall alone) and the
  // MCP session that last wrote a plan. NULL on every legacy row; no statement
  // an older process runs names them, so its writes neither clear nor fake them.
  ensureColumn(db, 'activity', 'call_minute', 'INTEGER')
  ensureColumn(db, 'activity', 'call_counts', 'TEXT')
  ensureColumn(db, 'boards', 'session', 'TEXT')
  // issue #411 — 1 when this session's MCP server delivers session messages,
  // written by its own presence and status writes. NULL on legacy rows and on
  // every row an older server writes: a send to such a session is refused.
  ensureColumn(db, 'activity', 'receives_messages', 'INTEGER')
  // issue #411 (channels spike) — 1 when this session's Claude Code was launched
  // naming this server as a channel, so a message pushes a turn at once. Written
  // by this build's presence writes only, kept on omission like the flag above.
  ensureColumn(db, 'activity', 'push_wake', 'INTEGER')
  // issue #466 — what the session's HOST reported through its hooks: when its
  // last turn started and ended, and when it last ran a tool. Written by
  // recordHostEvent alone; NULL on legacy rows, on rows no hook links to, and
  // on every row an older process writes (its statements never name them).
  // Evidence of work beside the claim, never liveness, a call or a claim.
  ensureColumn(db, 'activity', 'host_turn_at', 'TEXT')
  ensureColumn(db, 'activity', 'host_idle_at', 'TEXT')
  ensureColumn(db, 'activity', 'host_tool_at', 'TEXT')
  // issue #612 — 1 when this session's MCP server tracks requests. Nothing writes it
  // yet (PR 4 turns it on, with the viewer); NULL on every row an older server writes.
  ensureColumn(db, 'activity', 'tracks_requests', 'INTEGER')
  // issue #617 — where a session runs: its machine, tmux session (desk), tmux pane and Claude
  // Code Remote Control id. `machine` and `pane` ride the presence upsert, kept on omission
  // like the build; `desk` and `remote_session` change or go away, so only setActivityPlace
  // writes them. NULL on every row an older server writes: its statements never name them.
  // Nothing here checks a value: the writer does before it writes, and listActivity before it serves.
  ensureColumn(db, 'activity', 'machine', 'TEXT')
  ensureColumn(db, 'activity', 'desk', 'TEXT')
  ensureColumn(db, 'activity', 'pane', 'TEXT')
  ensureColumn(db, 'activity', 'remote_session', 'TEXT')
  // issue #705 — the host's own session id (opencode's `ai.opencode/sessionID`) on a
  // row that stands for one session of a shared server. NULL on every other row.
  ensureColumn(db, 'activity', 'host_session', 'TEXT')
  // issue #432 — a launch run in its own git worktree: the checkout it was made
  // from, the worktree (equal to cwd), its branch, the base commit and the
  // checkout's branch then, when it was removed, and the driver's turn-end
  // summary. NULL on every other launch and on every row an older driver
  // writes: its INSERT never names them.
  ensureColumn(db, 'launches', 'checkout_root', 'TEXT')
  ensureColumn(db, 'launches', 'worktree_path', 'TEXT')
  ensureColumn(db, 'launches', 'branch', 'TEXT')
  ensureColumn(db, 'launches', 'base_sha', 'TEXT')
  ensureColumn(db, 'launches', 'base_ref', 'TEXT')
  ensureColumn(db, 'launches', 'worktree_removed_at', 'TEXT')
  ensureColumn(db, 'launches', 'worktree_summary', 'TEXT')
  // #432 PR 5 — why a launch ended before its session was ready, in plain
  // words (at most 300 characters), for its row's "Didn't start". NULL on every
  // other end and on every row an older driver ends: its UPDATE never names it.
  ensureColumn(db, 'launches', 'end_detail', 'TEXT')
  // #586 phase 2 — the Copilot chat a launch continues (a lowercase UUID), written by
  // createLaunch for a `chat` spec and never changed. NULL on every other launch and on
  // every row an older driver writes: its INSERT never names it.
  ensureColumn(db, 'launches', 'chat_id', 'TEXT')
  migrateOptionalBudgets(db)
  migratePeople(db)
  migrateSharedJoins(db)
  migrateProjectIcons(db)
  // #586 phase 2 — one chat, one launch: at most one running, parked, or stopped-with-its-session
  // launch per chat. A row with no chat_id is never in it, so no older driver's write can hit it.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_launches_chat ON launches(chat_id) WHERE ${CHAT_HELD}`)
  // issue #297 — keep this last: its triggers name the columns added above
  migrateSnapshotDomains(db)
}

// Shared project, the friend's Mac — which of this Mac's projects is joined to a project on another
// Mac's Inbox (`hub` is the connection's id for that Mac, electron/remote-connect.cjs), and the wake
// mirror of the questions and blocked steps its agents made there: one row per ask, keyed by the
// hub's `/api/shared/asks` key, answered and closed as the app reads that list, seen when an agent's
// `pending` delivers it. Older processes never name these tables. Nothing here is a snapshot domain:
// no viewer route reads them, only the stdio server, the hooks and Electron main. A join's `pairing`
// (PR 3b) is the id of the app's pairing file it was made under: another app instance sharing this
// database has its own and never sweeps these. NULL, from a table made before the column, is never swept.
function migrateSharedJoins(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS joined_projects (
      project TEXT PRIMARY KEY,
      hub TEXT NOT NULL,
      hub_label TEXT NOT NULL,
      hub_project TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      pairing TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_joined_projects_hub ON joined_projects(hub);
    CREATE TABLE IF NOT EXISTS shared_asks (
      key TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      session TEXT NOT NULL,
      asked_at TEXT NOT NULL,
      answered_at TEXT,
      seen_at TEXT,
      closed_at TEXT,
      revision INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_shared_asks_open ON shared_asks(project) WHERE closed_at IS NULL;
  `)
  ensureColumn(db, 'joined_projects', 'pairing', 'TEXT')
  // PR 3b: the revision of the hub's answer last applied, so a changed answer wakes its agent again
  ensureColumn(db, 'shared_asks', 'revision', 'INTEGER')
}

// Shared project — who is who. `people` holds each other person who writes into this
// hub (and, in one reserved row, the owner's display name). The `person` columns say
// whose a card, plan or step is, and `reply_by`, `annotation_by` and `handled_by` who
// answered it (a card's note has `items.annotation_by`). NULL is the owner, so every row written before this, and every row an
// older server writes, is the owner's with nothing to backfill. The snapshot triggers
// of items, boards and board_rows watch every column, so migrateSnapshotDomains
// (which runs after this) picks these up with no change to SNAPSHOT_DOMAINS.
function migratePeople(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      login TEXT NOT NULL UNIQUE,
      name TEXT,
      updated_at TEXT NOT NULL
    )`)
  ensureColumn(db, 'items', 'person', 'TEXT')
  ensureColumn(db, 'items', 'reply_by', 'TEXT')
  ensureColumn(db, 'items', 'annotation_by', 'TEXT')
  ensureColumn(db, 'boards', 'person', 'TEXT')
  ensureColumn(db, 'board_rows', 'person', 'TEXT')
  ensureColumn(db, 'board_rows', 'annotation_by', 'TEXT')
  ensureColumn(db, 'board_rows', 'handled_by', 'TEXT')
  // An agent started before this update does not know whose a step is, and its whole-plan
  // write deletes every step it did not send. The database keeps another person's step
  // from a DELETE that is not the store's own: the store sets `removing` first, in the same
  // transaction (see deleteRow). The trigger guards DELETE only; it cannot see who writes.
  ensureColumn(db, 'board_rows', 'removing', 'INTEGER')
  // IF NOT EXISTS keeps a hub's existing trigger as it is: to change this definition, give it a new name.
  db.exec(`CREATE TRIGGER IF NOT EXISTS keep_other_persons_rows
      BEFORE DELETE ON board_rows
      WHEN OLD.person IS NOT NULL AND OLD.removing IS NOT 1
      BEGIN SELECT RAISE(IGNORE); END`)
}

// The reserved row that keeps the owner's display name. A real login is an email or a
// handle, never one that starts with `@`, so no person can take this row.
const OWNER_PERSON_ID = 'owner'
const OWNER_PERSON_LOGIN = '@owner'

/**
 * The id of the person with this login, made on first sight. The login is lowercased,
 * so one person has one id however it is cased, and the id never changes. A null name
 * keeps the name already stored; a name replaces it. A login that starts with `@` is
 * refused: it could take the reserved owner row.
 */
export function upsertPerson(db: Database.Database, login: string, name: string | null): string {
  const key = login.toLowerCase()
  if (key === '' || key.startsWith('@')) throw new Error(`not a person's login: ${JSON.stringify(login)}`)
  return db.transaction((): string => {
    const now = new Date().toISOString()
    const found = db.prepare(`SELECT id FROM people WHERE login = ?`).get(key) as { id: string } | undefined
    if (found) {
      db.prepare(`UPDATE people SET name = COALESCE(?, name), updated_at = ? WHERE id = ?`).run(name, now, found.id)
      return found.id
    }
    const id = `p_${randomBytes(8).toString('hex')}`
    db.prepare(`INSERT INTO people (id, login, name, updated_at) VALUES (?, ?, ?, ?)`).run(id, key, name, now)
    return id
  }).immediate()
}

/** Every person but the owner, oldest first. */
export function listPeople(db: Database.Database): Array<{ id: string; name: string | null }> {
  return db.prepare(`SELECT id, name FROM people WHERE id <> ? ORDER BY rowid`).all(OWNER_PERSON_ID) as Array<{ id: string; name: string | null }>
}

/** A person's display name: null id is the owner. Null when none is stored. */
export function personName(db: Database.Database, id: string | null): string | null {
  const row = db.prepare(`SELECT name FROM people WHERE id = ?`).get(id ?? OWNER_PERSON_ID) as { name: string | null } | undefined
  return row?.name ?? null
}

/** Store the owner's display name (null forgets it). */
export function setOwnerName(db: Database.Database, name: string | null): void {
  db.prepare(`INSERT INTO people (id, login, name, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`)
    .run(OWNER_PERSON_ID, OWNER_PERSON_LOGIN, name, new Date().toISOString())
}

/**
 * A write that reaches for another person's step, card or plan. `owner` is whose it is
 * (null is the owner); the message says so in words the other person's agent can pass on.
 */
export class NotYoursError extends Error {
  readonly owner: string | null
  constructor(message: string, owner: string | null) {
    super(message)
    this.name = 'NotYoursError'
    this.owner = owner
  }
}

export function notYours(db: Database.Database, owner: string | null, what: 'step' | 'card' | 'plan'): NotYoursError {
  const name = personName(db, owner) ?? (owner === null ? 'the owner' : 'another person')
  const advice = what === 'step' ? ` Leave it, or ask ${name}.` : ''
  return new NotYoursError(`This ${what} is ${name}'s.${advice}`, owner)
}

/**
 * The approval rule (shared project): an approval is the asker's person's to give, so a reply or a
 * note on an open question whose `action_owner` is `approval` comes only from the person the card
 * belongs to (`by`, null for the owner). Run inside the write's own transaction, so a card that
 * becomes an approval in between cannot slip through.
 */
function requireAsker(db: Database.Database, id: string, by: string | null): void {
  const card = db.prepare(`SELECT person FROM items WHERE id = ? AND kind = 'question' AND status = 'open' AND action_owner = 'approval'`)
    .get(id) as { person: string | null } | undefined
  if (card && (card.person ?? null) !== by) throw notYours(db, card.person ?? null, 'card')
}

/** The same rule for a step: a blocked step whose `action_owner` is `approval` is answered only by its own person. */
function requireRowAsker(db: Database.Database, rowId: string, by: string | null): void {
  const step = db.prepare(`SELECT person FROM board_rows WHERE id = ? AND status = 'blocked' AND action_owner = 'approval'`)
    .get(rowId) as { person: string | null } | undefined
  if (step && (step.person ?? null) !== by) throw notYours(db, step.person ?? null, 'step')
}

// Issue #479 — a launch's budgets are optional: NULL is no limit for that
// dimension. Hubs made before held both NOT NULL, which SQLite changes only by
// rebuilding the table: its own CREATE text (column order kept, so the snapshot
// trigger hashes stay the same) without the two NOT NULLs, every row copied,
// then every index and trigger it had, snapshot_ ones included, made again, all
// inside the migration's .immediate() transaction.
//
// An older driver reads a NULL budget as 0 (`tool_calls >= null`), so it would
// end such a launch as "budget used" on resume. The guard refuses its resume
// statement instead: every build before #479 moves `revision` by 1 there, and
// this build's resumeLaunch moves it by 2 for a launch with no limit. The older
// driver's UPDATE throws, its transaction rolls back and the row stays as it was.
function migrateOptionalBudgets(db: Database.Database): void {
  const required = db.prepare(`SELECT 1 FROM pragma_table_info('launches')
      WHERE name IN ('budget_active_ms', 'budget_tool_calls') AND "notnull" = 1`).get()
  if (required) {
    const table = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'launches'`).pluck().get() as string
    const loose = table.replace(/\b(budget_active_ms|budget_tool_calls) INTEGER NOT NULL\b/g, '$1 INTEGER')
    const rebuilt = loose.replace(/^CREATE TABLE\s+(?:"launches"|launches)\s*\(/, 'CREATE TABLE launches_rebuild (')
    if (rebuilt === loose || (loose.match(/\bbudget_(?:active_ms|tool_calls) INTEGER(?! NOT)/g) ?? []).length !== 2) {
      throw new Error('launches: unexpected table definition, cannot make its budgets optional')
    }
    const dependents = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'launches' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
      .pluck().all() as string[]
    db.exec(rebuilt)
    db.exec(`INSERT INTO launches_rebuild SELECT * FROM launches`)
    db.exec(`DROP TABLE launches`)
    db.exec(`ALTER TABLE launches_rebuild RENAME TO launches`)
    for (const sql of dependents) db.exec(sql)
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS launches_no_limit_resume_guard BEFORE UPDATE OF status ON launches
    WHEN NEW.status = 'running' AND OLD.status <> 'running'
      AND (NEW.budget_active_ms IS NULL OR NEW.budget_tool_calls IS NULL) AND NEW.revision <> OLD.revision + 2
    BEGIN
      SELECT RAISE(ABORT, 'this launch has no budget limit, which this driver cannot keep: resume it from a newer Agent Inbox');
    END`)
}

// Issue #247 — the human's "Pin for later". NULL means not pinned, so there is
// nothing to backfill. The resets are triggers, not writer code, so the writes
// of an older server sharing the file, which know nothing of pins, still end a
// pin when the ask ends or a new action starts (reset_row_action_watch_state's
// precedent). Each inner UPDATE names only pinned_at, which no trigger listens
// to, so neither can fire again, and neither moves updated_at or a revision.
function migratePinForLater(db: Database.Database): void {
  ensureColumn(db, 'items', 'pinned_at', 'TEXT')
  ensureColumn(db, 'board_rows', 'pinned_at', 'TEXT')
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS clear_row_pin_when_ask_ends
    AFTER UPDATE OF action_version, status, annotation, annotation_kind, handled_at ON board_rows
    WHEN NEW.pinned_at IS NOT NULL AND (
          NEW.action_version IS NOT OLD.action_version
       OR NEW.status IS NOT 'blocked'
       OR COALESCE(NEW.annotation, '') <> ''
       OR NEW.annotation_kind IS NOT NULL
       OR NEW.handled_at IS NOT NULL)
    BEGIN
      UPDATE board_rows SET pinned_at = NULL WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS clear_item_pin_when_ask_ends
    AFTER UPDATE OF status, reply, reply_kind ON items
    WHEN NEW.pinned_at IS NOT NULL AND (
          NEW.status IS NOT 'open'
       OR COALESCE(NEW.reply, '') <> ''
       OR NEW.reply_kind IS NOT NULL)
    BEGIN
      UPDATE items SET pinned_at = NULL WHERE id = NEW.id;
    END;
  `)
}

// Issue #217 — who raised the current ask, and the human's stop for it, belong
// to ONE action. Older servers sharing the file start new actions without
// knowing either column, so a trigger, not the writer, resets them whenever
// action_version moves: the stop never carries over, and the asker survives
// only when the same statement stamped it for the new version. No backfill:
// an unknown asker hides the stop control rather than guessing.
function migrateRowActionWatchState(db: Database.Database): void {
  ensureColumn(db, 'items', 'action_agent', 'TEXT')
  ensureColumn(db, 'board_rows', 'action_agent', 'TEXT')
  ensureColumn(db, 'board_rows', 'action_agent_version', 'INTEGER')
  // issue #704 — evidence that a watcher's contract was issued for the ask. Kept
  // out of the trigger below: a row's version makes it stale on its own.
  ensureColumn(db, 'items', 'watch_issued_at', 'TEXT')
  ensureColumn(db, 'board_rows', 'watch_issued_version', 'INTEGER')
  db.exec(`CREATE TRIGGER IF NOT EXISTS reset_row_action_watch_state
    AFTER UPDATE OF action_version ON board_rows
    WHEN NEW.action_version IS NOT OLD.action_version
    BEGIN
      UPDATE board_rows
         SET watch_stopped_at = NULL,
             watch_stopped_until = NULL,
             action_agent = CASE WHEN NEW.action_agent_version IS NEW.action_version THEN NEW.action_agent END,
             action_agent_version = CASE WHEN NEW.action_agent_version IS NEW.action_version THEN NEW.action_version END
       WHERE id = NEW.id;
    END`)
}

function migrateItemResponseRevision(db: Database.Database): void {
  if (!hasColumn(db, 'items', 'response_revision')) {
    db.exec(`ALTER TABLE items ADD COLUMN response_revision INTEGER NOT NULL DEFAULT 0`)
    db.exec(`UPDATE items SET response_revision = 1
      WHERE replied_at IS NOT NULL OR COALESCE(reply, '') <> '' OR COALESCE(annotation, '') <> ''`)
  }
  // A trigger also versions writes from an older viewer sharing this database.
  // Delivery stamps do not participate, and repeated same-millisecond replies do.
  db.exec(`CREATE TRIGGER IF NOT EXISTS increment_item_response_revision
    AFTER UPDATE OF reply, reply_context, reply_kind, reply_source, replied_at, annotation ON items
    BEGIN
      UPDATE items SET response_revision = OLD.response_revision + 1 WHERE id = NEW.id;
    END`)
}

function migrateItemAnnotationDelivery(db: Database.Database): void {
  const introduced = !hasColumn(db, 'items', 'annotation_seen_at')
  ensureColumn(db, 'items', 'annotated_at', 'TEXT')
  ensureColumn(db, 'items', 'annotation_seen_at', 'TEXT')
  ensureColumn(db, 'items', 'annotation_seen_by', 'TEXT')
  if (introduced) {
    // Legacy text has no trustworthy edit or pickup time. Only its existence
    // establishes response history; leave both timestamps unknown.
    db.exec(`UPDATE items SET response_revision = 1
      WHERE response_revision = 0 AND COALESCE(annotation, '') <> ''`)
  }
  // Older viewers write annotation + updated_at but know nothing of receipts.
  // Reset delivery in their write too, including same-millisecond replacements.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS reset_item_annotation_delivery
    AFTER UPDATE OF annotation ON items
    BEGIN
      UPDATE items
         SET annotated_at = NEW.updated_at, annotation_seen_at = NULL, annotation_seen_by = NULL
       WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS refuse_closed_item_annotations
    BEFORE UPDATE OF annotation ON items
    WHEN OLD.status <> 'open'
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `)
}

// Additive migration for DBs created before the column existed. Good enough for
// a column whose absence means "no value" — but NOT for one that needs seeding:
// a migration that must BACKFILL has to ask hasColumn() itself and put the ALTER
// and the UPDATE in ONE transaction, or a crash between them leaves the column
// present and permanently empty. migrateAnnotationDelivery is the worked example.
function ensureColumn(db: Database.Database, table: string, column: string, ddl: string): void {
  if (hasColumn(db, table, column)) return
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as { name: string }[]
  return cols.some((c) => c.name === column)
}

function migrateReplyIntentLedger(db: Database.Database): void {
  if (
    !hasColumn(db, 'items', 'reply_intent_client')
    || !hasColumn(db, 'items', 'reply_intent_sequence')
  ) return
  db.exec(`
    INSERT INTO item_reply_intents
      (item_id, client_id, action_id, sequence, applied, created_at)
    SELECT id,
           reply_intent_client,
           '__legacy_watermark__',
           reply_intent_sequence,
           1,
           created_at
      FROM items
     WHERE reply_intent_client IS NOT NULL
       AND reply_intent_client <> ''
       AND reply_intent_sequence IS NOT NULL
       AND reply_intent_sequence >= 1
    ON CONFLICT(item_id, client_id, action_id) DO UPDATE
      SET sequence = MAX(sequence, excluded.sequence)
  `)
}

// `doing` is the current claim and must decay; `last_doing` is display-only
// history for the idle row. Seed legacy claims (and preserved idle details) so
// upgrading does not erase the only synopsis they ever reported. ALTER +
// backfill stay atomic: a crash between them would leave every existing session
// with an empty history and no migration replay path.
function migrateActivitySynopsis(db: Database.Database): void {
  db.transaction(() => {
    if (!hasColumn(db, 'activity', 'last_doing')) {
      db.exec(`ALTER TABLE activity ADD COLUMN last_doing TEXT NOT NULL DEFAULT ''`)
    }
    db.exec(`
      UPDATE activity
         SET last_doing = CASE
               WHEN idle = 0 AND doing <> '' AND doing <> 'open' THEN doing
               ELSE detail
             END
       WHERE last_doing = ''
         AND (
           (idle = 0 AND doing <> '' AND doing <> 'open')
           OR (idle = 1 AND detail <> '')
         )`)
  })()
}

function migrateActionLifecycle(db: Database.Database): void {
  db.transaction(() => {
    const add = (table: string, column: string, ddl: string): void => {
      if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
    }
    add('items', 'action_owner', 'TEXT')
    add('items', 'impact', `TEXT NOT NULL DEFAULT ''`)
    add('items', 'next_after', `TEXT NOT NULL DEFAULT ''`)
    add('items', 'reply_kind', 'TEXT')
    add('items', 'snoozed_until', 'TEXT')
    add('items', 'outcome', `TEXT NOT NULL DEFAULT ''`)
    add('items', 'outcome_at', 'TEXT')
    add('items', 'updated_at', 'TEXT')

    add('board_rows', 'action_owner', 'TEXT')
    add('board_rows', 'impact', `TEXT NOT NULL DEFAULT ''`)
    add('board_rows', 'next_after', `TEXT NOT NULL DEFAULT ''`)
    add('board_rows', 'annotation_kind', 'TEXT')
    add('board_rows', 'snoozed_until', 'TEXT')
    add('board_rows', 'outcome', `TEXT NOT NULL DEFAULT ''`)
    add('board_rows', 'outcome_at', 'TEXT')
    add('board_rows', 'created_at', 'TEXT')
    add('board_rows', 'updated_at', 'TEXT')
    add('board_rows', 'action_started_at', 'TEXT')
    add('board_rows', 'action_version', 'INTEGER NOT NULL DEFAULT 1')
    add('board_rows', 'revision', 'INTEGER NOT NULL DEFAULT 1')
    add('board_rows', 'history', 'TEXT')

    db.exec(`
      UPDATE items
         SET updated_at = COALESCE(NULLIF(updated_at, ''), resolved_at, replied_at, created_at)
       WHERE updated_at IS NULL OR updated_at = '';

      UPDATE board_rows
         SET created_at = COALESCE(
               NULLIF(created_at, ''),
               (SELECT b.created_at FROM boards b WHERE b.id = board_rows.board_id)),
             updated_at = COALESCE(
               NULLIF(updated_at, ''),
               annotated_at,
               handled_at,
               (SELECT b.updated_at FROM boards b WHERE b.id = board_rows.board_id),
               (SELECT b.created_at FROM boards b WHERE b.id = board_rows.board_id)),
             action_started_at = COALESCE(
               NULLIF(action_started_at, ''),
               NULLIF(created_at, ''),
               (SELECT b.created_at FROM boards b WHERE b.id = board_rows.board_id)),
             action_version = COALESCE(action_version, 1),
             revision = COALESCE(revision, 1),
             history = COALESCE(history, '[]')
       WHERE created_at IS NULL OR created_at = ''
          OR updated_at IS NULL OR updated_at = ''
          OR action_started_at IS NULL OR action_started_at = ''
          OR history IS NULL;
    `)
  })()
}

// ── issue #37: board-level "read" → per-ROW "delivered" ──────────────────────
//
// `annotation_unseen` used to derive from BOARD-level `boards.last_read_at`, so
// one board_get marked every row's annotation seen — including rows the agent
// never looked at, and (title-less board_get) every board in the project at once.
// The per-row stamp is the honest model items already had via reply_seen_at.
//
// THE BACKFILL IS THE WHOLE RISK. Introduce the column NULL-for-all and every
// existing annotation reads as undelivered — so the first `pending()` poll hands
// week-old, already-superseded instructions ("merge it", "spec approved") to a
// live agent that will act on them. That is not a badge flood; it is an agent
// merging something. So the column is seeded from the EXACT inverse of the old
// withUnseen predicate, including its `annotated_at IS NULL` branch:
//   previously SEEN   → annotation_seen_at = the board's last_read_at (a real stamp)
//   previously UNSEEN → NULL, still deliverable
//
// ALTER + backfill are ONE transaction on purpose: a crash between them would
// leave the column present and empty forever, i.e. the flood, permanently, with
// no replay path. It runs inside migrate(), before any read path can touch it.
function migrateAnnotationDelivery(db: Database.Database): void {
  if (hasColumn(db, 'board_rows', 'annotation_seen_at')) {
    ensureColumn(db, 'board_rows', 'annotation_seen_by', 'TEXT')
    return
  }
  db.transaction(() => {
    db.exec(`ALTER TABLE board_rows ADD COLUMN annotation_seen_at TEXT`)
    if (!hasColumn(db, 'board_rows', 'annotation_seen_by')) db.exec(`ALTER TABLE board_rows ADD COLUMN annotation_seen_by TEXT`)
    db.exec(`
      UPDATE board_rows SET annotation_seen_at = (SELECT b.last_read_at FROM boards b WHERE b.id = board_rows.board_id)
       WHERE annotation IS NOT NULL AND annotation <> ''
         AND EXISTS (
           SELECT 1 FROM boards b
            WHERE b.id = board_rows.board_id
              AND b.last_read_at IS NOT NULL
              AND (board_rows.annotated_at IS NULL OR board_rows.annotated_at <= b.last_read_at))`)
  })()
}

// issue #612 — a `done` flag whose next_step asks the human to do something is
// a hand-off. A next step that STARTS WITH "No action" (also "No further
// action(s)", "No-action"), or is "None", "N/A", "Nothing" or "FYI", is an
// announcement and stays a milestone, as does an empty one. The server decides,
// once, when it writes. The text is NFKC-normalised, its whitespace collapsed
// and any leading punctuation (quotes, backticks, bullets, dashes, brackets)
// stripped first, so a decorated "No action" still reads as one. The rule reads
// only the start: "None of the old data moved: check the log" is a milestone
// too, which is acceptable. `\b` keeps "Notify the team" and "Nothingness" real.
const NO_ACTION_STEP = /^(no( further)?[ -]actions?|none|n\/a|nothing|fyi)\b/i

export function isHandoffInput(kind: Kind, nextStep: string | undefined): boolean {
  if (kind !== 'done') return false
  const step = (nextStep ?? '').normalize('NFKC').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '').trim()
  return step !== '' && !NO_ACTION_STEP.test(step)
}

export function insertItem(db: Database.Database, item: NewItem): string {
  const handoff = isHandoffInput(item.kind, item.next_step)
  // milestones are announcements — re-announcing the same open milestone
  // (agent retries, re-runs) must not stack duplicates. The lookup and the INSERT
  // share one IMMEDIATE transaction, so another process cannot announce the same
  // milestone between them; a duplicate gets the id that already exists. A
  // hand-off dedupes only against an open hand-off, and a milestone only against
  // a milestone (#612): the two are different asks.
  if (item.kind === 'done') {
    return db.transaction((): string => {
      const existing = db
        .prepare(`SELECT id FROM items WHERE kind = 'done' AND status = 'open' AND project = ? AND title = ?
                    AND ${handoff ? 'handoff = 1' : 'handoff IS NULL'}`)
        .get(item.project, item.title) as { id: string } | undefined
      return existing ? existing.id : insertItemRow(db, item, handoff)
    }).immediate()
  }
  return insertItemRow(db, item, false)
}

function insertItemRow(db: Database.Database, item: NewItem, handoff: boolean): string {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO items (
       id, project, stream, agent, action_agent, session, person, kind, title, detail, next_step,
       action_owner, handoff, impact, next_after, context, options, repo, issue_ref, head_repo, repo_root,
       relay_conn, relay_project, status, created_at, updated_at)
     VALUES (
       @id, @project, @stream, @agent, @agent, @session, @person, @kind, @title, @detail, @next_step,
       @action_owner, @handoff, @impact, @next_after, @context, @options, @repo, @issue_ref, @head_repo, @repo_root,
       @relay_conn, @relay_project, 'open', @created_at, @updated_at)`,
  ).run({
    id,
    project: item.project,
    stream: item.stream,
    agent: item.agent,
    session: item.session ?? null,
    person: item.person ?? null,
    kind: item.kind,
    title: item.title,
    detail: item.detail ?? '',
    next_step: item.next_step ?? '',
    action_owner: handoff ? 'task' : item.action_owner ?? null,
    handoff: handoff ? 1 : null,
    impact: item.impact ?? '',
    next_after: item.next_after ?? '',
    context: item.context ?? '',
    // a hand-off has nothing to choose between: its answer controls could never succeed (#612)
    options: !handoff && item.options?.length ? JSON.stringify(item.options) : null,
    repo: item.repo ?? null,
    issue_ref: item.issue_ref ?? null,
    head_repo: item.head_repo ?? null,
    repo_root: item.repo_root ?? null,
    relay_conn: item.relay_conn ?? null,
    relay_project: item.relay_project ?? null,
    created_at: now,
    updated_at: now,
  })
  return id
}

// The question's answer, whoever wrote it: what a client compares with the
// response it sent (#322).
export type ReplyAnswer = Pick<Item, 'replied_at' | 'reply_source' | 'reply_kind' | 'reply' | 'reply_context'>

// What one reply request did. `ok` is false when the write was refused, so a
// caller (the viewer's POST handler) can surface a refusal instead of a silent
// no-op; true when this request wrote, or repeats an intent the store already
// applied. Issue #322: that replay is answered from the intent's record and
// writes nothing, so `ok` alone cannot say whether the sent text is still the
// answer. `wrote` says whether THIS request changed the question, `replayed`
// that the store already held its intent (applied or refused), and `answer`
// is the question's answer once the request was done (null for no question).
// For an intent the answer is read in the same transaction as the decision;
// without one it is read just after the write, which nothing can undo, so a
// concurrent writer can only make it newer.
export interface ReplyResult {
  ok: boolean
  wrote: boolean
  replayed: boolean
  answer: ReplyAnswer | null
  // #321: refused because the open question no longer holds the expected answer
  reason?: 'answer_changed'
}

// Issue #321: the answer a page means to replace, the one it last showed. A
// reply that carries it is written only while the question still holds it, in
// the same conditioned statement, so a newer answer the page never showed (from
// another window, or an agent's chat answer) refuses the write instead of being
// replaced unseen. A question with no answer (never answered, or cleared, which
// moves replied_at) has nothing to replace, so it accepts any expectation.
// Without one a reply stays unconditional, as it always was.
export type ExpectedAnswer = Pick<Item, 'replied_at' | 'reply_source' | 'reply_kind' | 'reply'>

const EXPECTED_ANSWER_SQL = `(@expect = 0
  OR (replied_at IS @expectedAt AND reply_source IS @expectedSource
      AND reply_kind IS @expectedKind AND reply IS @expectedReply)
  OR (COALESCE(reply, '') = '' AND reply_kind IS NULL))`

// The approval rule (requireAsker) as one more condition on the write itself
const APPROVAL_RULE_SQL = `(action_owner IS NOT 'approval' OR person IS @by)`

export function replyItem(
  db: Database.Database,
  id: string,
  text: string,
  context?: string,
  kind: ResponseKind = 'answer',
  intent?: { clientId: string; sequence: number; actionId: string },
  expected?: ExpectedAnswer,
  /** shared project: who gives this answer, a `people.id`; null or omitted is the owner. Throws NotYoursError on another person's approval */
  by: string | null = null,
): ReplyResult {
  // a changed answer resets pickup — the agent must see the latest reply;
  // an empty answer reverts the question to unanswered (null, never '') — but
  // ONLY when the agent has not already picked the current reply up. Once
  // reply_seen_at is set, blanking the reply would silently erase an answer
  // the agent may already have read and acted on; refuse instead of losing
  // it. This is the authoritative guard — a client-side freshness check alone
  // is a TOCTOU window, not a fix (a stale client snapshot can still read
  // reply_seen_at as null right up until the request lands here).
  const reply = text.trim()
  const replyContext = context?.trim() ?? ''
  const now = new Date().toISOString()
  const params = {
    id,
    reply,
    replyContext: replyContext || null,
    kind,
    now,
    by,
    expect: expected ? 1 : 0,
    expectedAt: expected?.replied_at ?? null,
    expectedSource: expected?.reply_source ?? null,
    expectedKind: expected?.reply_kind ?? null,
    expectedReply: expected?.reply ?? null,
  }
  const applyReply = (): boolean => {
    if (!reply) {
    // atomic: the guard condition (reply_seen_at IS NULL) is checked and acted on in the
    // SAME statement as the write, so a concurrent markReplySeen from another connection
    // (e.g. the MCP server's `pending` handler, its own OS process) can never land in a
    // window between a read and a later, unconditional write — there is no such window.
      const info = db
        .prepare(`UPDATE items
                     SET reply = NULL, reply_context = NULL, replied_at = @now, reply_seen_at = NULL,
                         reply_source = NULL, reply_kind = NULL, reply_by = NULL, updated_at = @now
                   WHERE id = @id AND kind = 'question' AND status = 'open'
                     AND reply_seen_at IS NULL AND ${APPROVAL_RULE_SQL} AND ${EXPECTED_ANSWER_SQL}`)
        .run(params)
      return info.changes > 0
    }
    // Inbox replies remain higher precedence than agent-recorded chat answers.
    const info = db.prepare(`UPDATE items
                   SET reply = @reply, reply_context = @replyContext, replied_at = @now, reply_seen_at = NULL,
                       reply_source = 'inbox', reply_kind = @kind, reply_by = @by,
                       snoozed_until = NULL, pinned_at = NULL, updated_at = @now
                 WHERE id = @id AND kind = 'question' AND status = 'open'
                   AND ${APPROVAL_RULE_SQL} AND ${EXPECTED_ANSWER_SQL}`)
      .run(params)
    return info.changes > 0
  }
  const currentAnswer = (): ReplyAnswer | null => (db.prepare(`
      SELECT replied_at, reply_source, reply_kind, reply, reply_context
        FROM items
       WHERE id = ? AND kind = 'question'`)
    .get(id) as ReplyAnswer | undefined) ?? null

  // Read after a refused write, never to decide one: the open question holds
  // an answer, and not the expected one, so the expectation refused it (#321).
  const changed = (answer: ReplyAnswer | null): Pick<ReplyResult, 'reason'> =>
    expected && answer && (answer.reply || answer.reply_kind)
      && (answer.replied_at !== expected.replied_at || answer.reply_source !== expected.reply_source
        || answer.reply_kind !== expected.reply_kind || answer.reply !== expected.reply)
      ? { reason: 'answer_changed' }
      : {}
  const openQuestion = () => db.prepare(`SELECT id FROM items WHERE id = ? AND kind = 'question' AND status = 'open'`).get(id)

  if (!intent) {
    const wrote = applyReply()
    // a refusal by the approval rule is told after the fact, like answerItem's: the write itself
    // is the one conditioned statement, so no transaction (and no lock) wraps it
    if (!wrote) requireAsker(db, id, by)
    const answer = currentAnswer()
    return { ok: wrote, wrote, replayed: false, answer, ...(!wrote && openQuestion() ? changed(answer) : {}) }
  }
  return db.transaction((): ReplyResult => {
    requireAsker(db, id, by)
    if (!openQuestion()) return { ok: false, wrote: false, replayed: false, answer: currentAnswer() }
    const recorded = db.prepare(`
      SELECT applied
        FROM item_reply_intents
       WHERE item_id = ? AND client_id = ? AND action_id = ?`)
      .get(id, intent.clientId, intent.actionId) as { applied: number } | undefined
    if (recorded) return { ok: recorded.applied === 1, wrote: false, replayed: true, answer: currentAnswer() }

    const waterMark = db.prepare(`
      SELECT MAX(sequence) AS sequence
        FROM item_reply_intents
       WHERE item_id = ? AND client_id = ?`)
      .get(id, intent.clientId) as { sequence: number | null }
    const superseded = waterMark.sequence !== null && intent.sequence < waterMark.sequence
    const applied = superseded ? false : applyReply()
    db.prepare(`
      INSERT INTO item_reply_intents
        (item_id, client_id, action_id, sequence, applied, created_at)
      SELECT @id, @clientId, @actionId, @sequence, @applied, @now
       WHERE EXISTS (SELECT 1 FROM items WHERE id = @id)`)
      .run({
        id,
        clientId: intent.clientId,
        actionId: intent.actionId,
        sequence: intent.sequence,
        applied: applied ? 1 : 0,
        now,
      })
    const answer = currentAnswer()
    return { ok: applied, wrote: applied, replayed: false, answer, ...(applied || superseded ? {} : changed(answer)) }
  }).immediate()
}

// True means this snapshot is still current, not that this reader was first.
// MCP supplies the monotonic revision: timestamps alone cannot distinguish
// corrections made in the same millisecond. COALESCE preserves the first receipt.
// Full-question delivery opts into stamping both response halves atomically.
export function markReplySeen(
  db: Database.Database,
  id: string,
  repliedAt: string | null,
  expectedResponseRevision?: number,
  annotationReader?: string | null,
): boolean {
  const info = db
    .prepare(`UPDATE items SET reply_seen_at =
                CASE WHEN COALESCE(reply, '') <> '' THEN COALESCE(reply_seen_at, @now) ELSE reply_seen_at END,
              annotation_seen_at =
                CASE WHEN @annotations = 1 AND (annotated_at IS NOT NULL OR COALESCE(annotation, '') <> '')
                     THEN COALESCE(annotation_seen_at, @now) ELSE annotation_seen_at END,
              annotation_seen_by =
                CASE WHEN @annotations = 1 AND (annotated_at IS NOT NULL OR COALESCE(annotation, '') <> '')
                     THEN COALESCE(annotation_seen_by, @by) ELSE annotation_seen_by END
              WHERE id = @id AND kind = 'question' AND status = 'open'
                AND replied_at IS @repliedAt
                AND (@revision IS NULL OR response_revision = @revision)`)
    .run({
      id, repliedAt, revision: expectedResponseRevision ?? null, now: new Date().toISOString(),
      annotations: annotationReader === undefined ? 0 : 1, by: annotationReader ?? null,
    })
  return info.changes > 0
}

export function markItemAnnotationDelivered(
  db: Database.Database,
  id: string,
  expectedResponseRevision: number,
  by: string | null,
): boolean {
  const info = db.prepare(`UPDATE items SET annotation_seen_at =
                  CASE WHEN annotated_at IS NOT NULL OR COALESCE(annotation, '') <> ''
                       THEN COALESCE(annotation_seen_at, @now) ELSE annotation_seen_at END,
                annotation_seen_by =
                  CASE WHEN annotated_at IS NOT NULL OR COALESCE(annotation, '') <> ''
                       THEN COALESCE(annotation_seen_by, @by) ELSE annotation_seen_by END
              WHERE id = @id AND status = 'open' AND response_revision = @revision`)
    .run({ id, revision: expectedResponseRevision, by, now: new Date().toISOString() })
  return info.changes > 0
}

export type AnswerRefusal = 'empty' | 'not_found' | 'not_a_question' | 'not_open' | 'unread_inbox_answer' | 'not_yours'

export interface AnswerResult {
  ok: boolean
  reason?: AnswerRefusal
  response_revision?: number
  // on 'unread_inbox_answer': the answer that is waiting, so the caller can act
  // on it without a second round-trip
  reply?: string | null
  reply_context?: string | null
  reply_kind?: ResponseKind | null
}

// The agent-side answer channel (#29): an agent records onto the item what the
// human told it in chat. The precedence rule lives entirely in this statement's
// WHERE clause — an inbox answer the agent has NOT picked up outranks a chat
// answer, so this refuses rather than clobbering it; the human's own replyItem
// stays unconditional and outranks everything. Both orderings converge on the
// inbox answer without comparing clocks.
//
// An agent may RECORD an answer but never ERASE one: blank text is refused here,
// and blanking stays the human's guarded prerogative in replyItem. It MAY
// overwrite a human answer it has already picked up (they said something newer
// out loud) — that case is pinned in test/store.test.ts.
export function answerItem(
  db: Database.Database,
  id: string,
  text: string,
  context?: string,
  kind: ResponseKind = 'answer',
  /** shared project: a `people.id`; null or omitted is the owner. Only that person's own card can be answered */
  opts: { person?: string | null } = {},
): AnswerResult {
  const person = opts.person ?? null
  const reply = text.trim()
  if (!reply) return { ok: false, reason: 'empty' }
  const now = new Date().toISOString()
  // ONE conditioned UPDATE, never SELECT-then-UPDATE and never two UPDATEs: the
  // viewer writes to this same WAL file from its own OS process and can land a
  // reply between two statements. reply_seen_at = replied_at because the agent IS
  // the reader — rendering "waiting for agent pickup" for an answer it authored
  // itself would be a lie. Status stays 'open': recording is not resolving.
  const written = db
    .prepare(
      `UPDATE items
          SET reply = ?, reply_context = ?, replied_at = ?, reply_seen_at = ?,
              reply_source = 'agent', reply_kind = ?, reply_by = ?, snoozed_until = NULL, updated_at = ?
       WHERE id = ? AND kind = 'question' AND status = 'open' AND person IS ?
         AND (reply IS NULL OR reply = '' OR reply_seen_at IS NOT NULL)
       RETURNING response_revision + 1 AS response_revision`,
    )
    .get(reply, context?.trim() || null, now, now, kind, person, now, id, person) as { response_revision: number } | undefined
  // RETURNING sees the row before the response-revision AFTER trigger runs.
  if (written) return { ok: true, response_revision: written.response_revision }
  // Diagnosis is advisory and deliberately runs AFTER the write. Reading first to
  // decide would reopen exactly the TOCTOU window the conditioned UPDATE closes;
  // since nothing was written, a concurrent change here can only make the
  // explanation stale, never the stored state wrong.
  const row = db.prepare(`SELECT kind, status, person, reply, reply_context, reply_kind FROM items WHERE id = ?`).get(id) as
    | { kind: Kind; status: Status; person: string | null; reply: string | null; reply_context: string | null; reply_kind: ResponseKind | null }
    | undefined
  if (!row) return { ok: false, reason: 'not_found' }
  if (row.person !== person) return { ok: false, reason: 'not_yours' }
  if (row.kind !== 'question') return { ok: false, reason: 'not_a_question' }
  if (row.status !== 'open') return { ok: false, reason: 'not_open' }
  return {
    ok: false,
    reason: 'unread_inbox_answer',
    reply: row.reply,
    reply_context: row.reply_context,
    reply_kind: row.reply_kind,
  }
}

export function listPending(
  db: Database.Database,
  project: string,
  opts: { includeInformational?: boolean; itemId?: string; /** shared project: a `people.id`; null or omitted is the owner */ person?: string | null } = {},
): Item[] {
  // Hooks/backstops retain their question-only default. MCP explicitly opts in
  // to informational feedback, with a targeted recovery path after pickup.
  if (isReservedProject(project)) return []
  const rows = db
    .prepare(`SELECT * FROM items
      WHERE status = 'open' AND project = @project AND person IS @person
        AND ((@itemId IS NOT NULL AND id = @itemId)
             OR (@itemId IS NULL AND (
               kind = 'question'
               OR (@informational = 1 AND kind IN ('note', 'done')
                   AND annotation_seen_at IS NULL
                   AND (annotated_at IS NOT NULL OR COALESCE(annotation, '') <> '')))))
      ORDER BY created_at ASC`)
    .all({ project, itemId: opts.itemId ?? null, informational: opts.includeInformational ? 1 : 0, person: opts.person ?? null })
  return (rows as Array<Omit<Item, 'options'> & { options: string | null }>).map(parseItem)
}

type StoredItem = Omit<Item, 'options'> & {
  options: string | null
  reply_intent_client?: string | null
  reply_intent_sequence?: number | null
}

function parseItem(row: StoredItem): Item {
  const visible = { ...row }
  delete visible.reply_intent_client
  delete visible.reply_intent_sequence
  return { ...visible, options: parseOptions(row.options) }
}

function parseOptions(raw: string | null): QuestionOption[] | null {
  return raw ? (JSON.parse(raw) as QuestionOption[]) : null
}

export function getItem(db: Database.Database, id: string): Item | null {
  const row = db.prepare(`SELECT * FROM items WHERE id = ?`).get(id) as
    | (Omit<Item, 'options'> & { options: string | null })
    | undefined
  return row ? parseItem(row) : null
}

export type ResolveResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_open' | 'not_yours' | 'response_revision_required' | 'response_changed' }

// Viewer/hook closures remain explicit. MCP always supplies a guard, even when
// its caller omitted the revision; no shared-process read can authorize a sibling.
export function resolveItem(
  db: Database.Database,
  id: string,
  outcome?: string,
  responseGuard?: { expectedRevision?: number },
  /** shared project: a `people.id`; null or omitted is the owner. Only that person's own card can be resolved, unless `anyone`: the human's Resolve closes any card in the owner's Inbox */
  opts: { person?: string | null; anyone?: boolean } = {},
): ResolveResult {
  const person = opts.person ?? null
  const anyone = opts.anyone === true
  return db.transaction((): ResolveResult => {
    const now = new Date().toISOString()
    const text = outcome?.trim() ?? ''
    const info = db.prepare(`UPDATE items
                 SET status = 'resolved',
                     resolved_at = COALESCE(resolved_at, @now),
                     updated_at = CASE
                       WHEN status IS NOT 'resolved'
                         OR (@text <> '' AND outcome IS NOT @text)
                       THEN @now ELSE updated_at END,
                     outcome = CASE WHEN @text <> '' THEN @text ELSE outcome END,
                     outcome_at = CASE
                       WHEN @text = '' OR outcome IS @text THEN outcome_at
                       ELSE @now END
               WHERE id = @id AND (@anyone = 1 OR person IS @person)
                 AND (@guarded = 0 OR status IN ('open', 'resolved'))
                 AND (@guarded = 0
                      OR response_revision = @expected
                      OR (@expected IS NULL AND response_revision = 0))`)
      .run({
        now, text, id, person, anyone: anyone ? 1 : 0,
        guarded: responseGuard === undefined ? 0 : 1,
        expected: responseGuard?.expectedRevision ?? null,
      })
    if (info.changes > 0) {
      // #612: a hand-off that closes settles the review request linked to it
      settleLinkedRequest(db, id, false, now)
      return { ok: true }
    }
    const current = getItem(db, id)
    if (!current) return { ok: false, reason: 'not_found' }
    if (!anyone && (current.person ?? null) !== person) return { ok: false, reason: 'not_yours' }
    if (current.status === 'dismissed') return { ok: false, reason: 'not_open' }
    if (responseGuard?.expectedRevision === undefined) {
      return { ok: false, reason: 'response_revision_required' }
    }
    return { ok: false, reason: 'response_changed' }
  })()
}

// ── the relay's asks (src/relay-ops.ts) ──────────────────────────────────────
// Every statement names the connection, so a connection reaches only the items it asked.

/** This connection's open questions that have an answer, oldest first, at most `limit`. */
export function listRelayAnswered(db: Database.Database, conn: string, limit: number): Item[] {
  const rows = db.prepare(`SELECT * FROM items
      WHERE relay_conn = ? AND kind = 'question' AND status = 'open' AND COALESCE(reply, '') <> ''
      ORDER BY created_at ASC, rowid ASC LIMIT ?`).all(conn, limit) as StoredItem[]
  return rows.map(parseItem)
}

/** How many of this connection's open questions have no answer yet. */
export function countRelayUnanswered(db: Database.Database, conn: string): number {
  return db.prepare(`SELECT COUNT(*) FROM items
      WHERE relay_conn = ? AND kind = 'question' AND status = 'open' AND COALESCE(reply, '') = ''`).pluck().get(conn) as number
}

export type RelayResolveResult = { ok: true } | { ok: false; reason: 'not_found' | 'not_open' }

/** Closes one of this connection's own open items, in one conditioned statement; any other item reads not_found. */
export function resolveRelayItem(db: Database.Database, conn: string, id: string, outcome: string): RelayResolveResult {
  const now = new Date().toISOString()
  const text = outcome.trim()
  const info = db.prepare(`UPDATE items
      SET status = 'resolved', resolved_at = @now, updated_at = @now,
          outcome = CASE WHEN @text <> '' THEN @text ELSE outcome END,
          outcome_at = CASE WHEN @text <> '' THEN @now ELSE outcome_at END
      WHERE id = @id AND relay_conn = @conn AND status = 'open'`).run({ id, conn, now, text })
  if (info.changes > 0) return { ok: true }
  const found = db.prepare(`SELECT status FROM items WHERE id = ? AND relay_conn = ?`).get(id, conn)
  return { ok: false, reason: found ? 'not_open' : 'not_found' }
}

export function dismissItem(db: Database.Database, id: string): void {
  db.transaction((): void => {
    const now = new Date().toISOString()
    db.prepare(`UPDATE items SET status = 'dismissed', updated_at = ? WHERE id = ?`).run(now, id)
    // #612: so does a hand-off that is dismissed
    settleLinkedRequest(db, id, false, now)
  })()
}

// Issue #612: the human's Acknowledge. One IMMEDIATE transaction: only an open
// hand-off is resolved, with the outcome "Acknowledged"; anything else is
// refused and left as it was.
export type AcknowledgeResult = { ok: true } | { ok: false; reason: 'not_found' | 'not_handoff' }

export function acknowledgeHandoff(db: Database.Database, id: string): AcknowledgeResult {
  return db.transaction((): AcknowledgeResult => {
    const row = db.prepare(`SELECT kind, status, handoff FROM items WHERE id = ?`).get(id) as
      | { kind: Kind; status: Status; handoff: number | null }
      | undefined
    if (!row) return { ok: false, reason: 'not_found' }
    if (row.kind !== 'done' || row.handoff !== 1 || row.status !== 'open') return { ok: false, reason: 'not_handoff' }
    // #612: a review request's hand-off carries the request's outcome as its own, and the
    // request is settled as acknowledged (acked_at), which pending() tells its session once
    const request = db.prepare(`SELECT outcome FROM requests WHERE item = ? AND state = 'review'`).get(id) as { outcome: string } | undefined
    // Acknowledge is the human's action in the owner's Inbox, so it closes a friend's hand-off too
    const resolved = resolveItem(db, id, request?.outcome.trim() ? request.outcome : 'Acknowledged', undefined, { anyone: true })
    if (request && resolved.ok) {
      const now = new Date().toISOString()
      db.prepare(`UPDATE requests SET acked_at = COALESCE(acked_at, @now) WHERE item = @id AND state = 'done'`).run({ id, now })
    }
    return { ok: true }
  }).immediate()
}

/** `by` is who writes the note (a `people.id`; null or omitted is the owner); throws NotYoursError on another person's approval. */
export function annotateItem(db: Database.Database, id: string, text: string, by: string | null = null): boolean {
  const info = db.prepare(`UPDATE items SET annotation = @text,
                                              annotation_by = CASE WHEN trim(@text) <> '' THEN @by ELSE NULL END,
                                              updated_at = @now
                            WHERE id = @id AND status = 'open' AND (kind <> 'question' OR ${APPROVAL_RULE_SQL})`)
    .run({ text, now: new Date().toISOString(), id, by })
  if (info.changes > 0) return true
  requireAsker(db, id, by)
  return false
}

// A snooze with a time replaces a pin (#247); waking (null) leaves one alone.
export function snoozeItem(db: Database.Database, id: string, until: string | null): boolean {
  const info = db.prepare(`UPDATE items SET snoozed_until = @until,
                              pinned_at = CASE WHEN @until IS NOT NULL THEN NULL ELSE pinned_at END,
                              updated_at = @now
                            WHERE id = @id AND status = 'open'`)
    .run({ id, until, now: new Date().toISOString() })
  return info.changes > 0
}

// Issue #247 §5.4 — "I'll take a while" with the Later section on: the watch
// stop and the inbox deferral (a pin for `until` null, a snooze to `until`
// otherwise) land together or not at all.
interface StopWatchOptions {
  defer?: boolean
}

// A refused half is not an error, so it rolls the transaction back through this
// sentinel rather than an exception the caller would have to tell apart.
const DEFER_REFUSED = Symbol('defer refused')

// ONE IMMEDIATE transaction: the write lock is held from its BEGIN, so no other
// process can land between the halves. Each half is the existing conditioned
// write, pinned to the same revisions; the stop moves no revision, so the
// deferral checks exactly what the stop checked. Any refusal or error undoes
// both.
function stopAndDefer(db: Database.Database, stop: () => boolean, defer: () => boolean): boolean {
  const run = db.transaction((): true => {
    if (!stop() || !defer()) throw DEFER_REFUSED
    return true
  })
  try {
    return run.immediate()
  } catch (err) {
    if (err === DEFER_REFUSED) return false
    throw err
  }
}

// Issue #217 — the human tells the asking Copilot session to stop waiting on
// this question: for good (`until` null) or until a time. One conditioned
// statement, refused on an answered or closed question, and on a stop for
// good, which has already ended the watcher and therefore cannot be revised
// into a deferral that nothing would honour. An item is its own ask, so there
// is no newer action to pin against. Not content: updated_at stays put.
// `defer` (#247) also pins the question (stop for good) or snoozes it to the
// same time, exactly as pinItem or snoozeItem would, in the same transaction.
export function stopItemWatch(
  db: Database.Database,
  id: string,
  until: string | null,
  { defer = false }: StopWatchOptions = {},
): boolean {
  const stop = (): boolean => db.prepare(`UPDATE items SET watch_stopped_at = @now, watch_stopped_until = @until
                            WHERE id = @id AND kind = 'question' AND status = 'open'
                              AND COALESCE(reply, '') = ''
                              AND (watch_stopped_at IS NULL OR watch_stopped_until IS NOT NULL)`)
    .run({ id, until, now: new Date().toISOString() }).changes > 0
  if (!defer) return stop()
  return stopAndDefer(db, stop, () => (until === null ? pinItem(db, id, true) : snoozeItem(db, id, until)))
}

// Issue #704 — the server issued a watcher's launch contract for this question.
// Not content, like the #217 stop: updated_at and the response revision stay put.
export function markItemWatchIssued(db: Database.Database, id: string): boolean {
  return db.prepare(`UPDATE items SET watch_issued_at = ? WHERE id = ? AND watch_issued_at IS NULL`)
    .run(new Date().toISOString(), id).changes > 0
}

// ...and for this action of a row. Names the version, so a later action, which a
// server that issues no contract may start, is not covered by it.
export function markRowWatchIssued(db: Database.Database, rowId: string, actionVersion: number): boolean {
  return db.prepare(`UPDATE board_rows SET watch_issued_version = @version
                      WHERE id = @id AND action_version = @version AND watch_issued_version IS NOT @version`)
    .run({ id: rowId, version: actionVersion }).changes > 0
}

// Issue #247 — "Pin for later": the human sets an unanswered question (or, from
// #612, an open hand-off) aside
// with no return time, or (pinned false) brings it back. One conditioned
// statement each way. A re-pin keeps the first time, and a pin replaces a
// snooze. Not content, like the #217 watch stop: updated_at and the response
// revision stay put. An answer or a closure clears it through
// clear_item_pin_when_ask_ends, whichever server writes it.
export function pinItem(db: Database.Database, id: string, pinned: boolean): boolean {
  const info = pinned
    ? db.prepare(`UPDATE items SET pinned_at = COALESCE(pinned_at, @now), snoozed_until = NULL
                   WHERE id = @id AND status = 'open'
                     AND (kind = 'question' OR (kind = 'done' AND handoff = 1))
                     AND COALESCE(reply, '') = '' AND reply_kind IS NULL`)
      .run({ id, now: new Date().toISOString() })
    : db.prepare(`UPDATE items SET pinned_at = NULL WHERE id = @id AND pinned_at IS NOT NULL`).run({ id })
  return info.changes > 0
}

// ── #701: a guest's projects ────────────────────────────────────────────────
//
// A paired Mac the owner shares some projects with (a guest, src/viewer-remote.ts) reads through the
// same queries with its list. Undefined is the owner's: every project, and the SQL unchanged. A list
// adds a clause to the query itself, so every limit, count and "more" counts only what it lets
// through, and it never lets a reserved `@` project through, whatever the list names.
export type ProjectScope = readonly string[] | undefined

/** ` AND <column> IN (the list)`, or '' for the owner; its one parameter is scopeParam's. */
function scopeClause(column: string, scope: ProjectScope, param = '?'): string {
  return scope === undefined ? '' : ` AND ${column} IN (SELECT value FROM json_each(${param})) AND substr(${column}, 1, 1) <> '@'`
}
const scopeParam = (scope: ProjectScope): string[] => (scope === undefined ? [] : [JSON.stringify(scope)])

/**
 * A guest's write (#701): `act` runs only while what it acts on is in one of `projects`, an item, or a
 * row of the plan the request names. The check and `act` share one IMMEDIATE transaction, so a thing
 * that moved to another project since the guest saw it is never written. Null when it is not there,
 * which the caller answers exactly as it answers an unknown id.
 */
export function whileInScope<T>(db: Database.Database, projects: readonly string[], target: { item: string } | { row: string; plan: string }, act: () => T): T | null {
  return db.transaction((): T | null => {
    const found = 'item' in target
      ? db.prepare(`SELECT 1 FROM items WHERE id = ?${scopeClause('project', projects)}`).get(target.item, ...scopeParam(projects))
      : db.prepare(`SELECT 1 FROM board_rows r JOIN boards b ON b.id = r.board_id WHERE r.id = ? AND b.id = ?${scopeClause('b.project', projects)}`)
        .get(target.row, target.plan, ...scopeParam(projects))
    return found === undefined ? null : act()
  }).immediate()
}

// ── a guest's agents in a shared project (src/shared-calls.ts) ───────────────

/** Whether an owner's card or plan in `project` already uses `repo` (compared ignoring case). */
export function ownerUsesRepo(db: Database.Database, project: string, repo: string): boolean {
  return db.prepare(`SELECT 1 FROM items WHERE project = @project AND person IS NULL AND lower(repo) = lower(@repo)
                     UNION ALL
                     SELECT 1 FROM boards WHERE project = @project AND person IS NULL AND lower(repo) = lower(@repo)
                     LIMIT 1`).get({ project, repo }) !== undefined
}

/**
 * How many open asks this person has, in every project: open questions, hand-offs still waiting for an
 * acknowledge, and blocked steps of plans of any status. An archived plan that is not complete comes back
 * with its own person's next write, so its blocked steps are still possible asks; archiving frees no room.
 */
export function countOpenAsks(db: Database.Database, person: string): number {
  return db.prepare(`SELECT
      (SELECT COUNT(*) FROM items WHERE person = @person AND status = 'open' AND (kind = 'question' OR (kind = 'done' AND handoff = 1)))
    + (SELECT COUNT(*) FROM board_rows WHERE person = @person AND status = 'blocked')`)
    .pluck().get({ person }) as number
}

/** How many open cards of any kind this person has, in every project. */
export function countOpenCards(db: Database.Database, person: string): number {
  return db.prepare(`SELECT COUNT(*) FROM items WHERE person = ? AND status = 'open'`).pluck().get(person) as number
}

/** How many steps this person has, on plans of any status, in every project. */
export function countPersonSteps(db: Database.Database, person: string): number {
  return db.prepare(`SELECT COUNT(*) FROM board_rows WHERE person = ?`).pluck().get(person) as number
}

/** The person with this login (lowercased) and its stored name, or null; a read, never a write. */
export function findPerson(db: Database.Database, login: string): { id: string; name: string | null } | null {
  return (db.prepare(`SELECT id, name FROM people WHERE login = ?`).get(login.toLowerCase()) as { id: string; name: string | null } | undefined) ?? null
}

/** Closes this person's open questions in `project` with `outcome`, in one statement; how many it closed. */
export function resolvePersonQuestions(db: Database.Database, person: string, project: string, outcome: string): number {
  const now = new Date().toISOString()
  return db.prepare(`UPDATE items SET status = 'resolved', resolved_at = @now, updated_at = @now, outcome = @outcome, outcome_at = @now
                      WHERE person = @person AND project = @project AND kind = 'question' AND status = 'open'`)
    .run({ person, project, outcome, now }).changes
}

/**
 * This person's asks in `projects` (never an `@` one): each open question as `item:<id>`, and each
 * blocked step of an active plan as `row:<id>:<action_version>`. `answered` once the question has a
 * reply, or the step a note or "I've done my part". `revision` moves whenever the person's answer does
 * (shared project, PR 3b), so the friend's Mac wakes its agent again: a question's `response_revision`, and
 * for a step the later of its note's and its handled mark's times in ms (0 for neither). Not the row's own
 * `revision`, which an agent's edit of its step also moves.
 */
export function listPersonAsks(db: Database.Database, person: string, projects: readonly string[]): Array<{ key: string; answered: boolean; revision: number }> {
  const items = db.prepare(`SELECT id, COALESCE(trim(reply), '') <> '' AS answered, response_revision FROM items
                             WHERE person = ? AND kind = 'question' AND status = 'open'${scopeClause('project', projects)}
                             ORDER BY created_at ASC, rowid ASC`).all(person, ...scopeParam(projects)) as Array<{ id: string; answered: number; response_revision: number }>
  const rows = db.prepare(`SELECT r.id, r.action_version, r.annotated_at, r.handled_at,
                                  (COALESCE(trim(r.annotation), '') <> '' OR r.annotation_kind IS NOT NULL OR r.handled_at IS NOT NULL) AS answered
                             FROM board_rows r JOIN boards b ON b.id = r.board_id
                            WHERE r.person = ? AND r.status = 'blocked' AND b.status = 'active'${scopeClause('b.project', projects)}
                            ORDER BY r.updated_at ASC, r.id ASC`).all(person, ...scopeParam(projects)) as Array<{ id: string; action_version: number; annotated_at: string | null; handled_at: string | null; answered: number }>
  const ms = (at: string | null): number => (at === null ? 0 : Date.parse(at) || 0)
  return [
    ...items.map((it) => ({ key: `item:${it.id}`, answered: it.answered === 1, revision: it.response_revision })),
    ...rows.map((r) => ({ key: `row:${r.id}:${r.action_version}`, answered: r.answered === 1, revision: Math.max(ms(r.annotated_at), ms(r.handled_at)) })),
  ]
}

/** The named people whose cards, plans, steps or answers are in `projects` (never an `@` one), the owner's row aside. */
export function listPeopleIn(db: Database.Database, projects: readonly string[]): Array<{ id: string; name: string }> {
  const items = scopeClause('project', projects, '@projects')
  const boards = scopeClause('b.project', projects, '@projects')
  return db.prepare(`SELECT id, name FROM people WHERE id <> @owner AND name IS NOT NULL AND id IN (
                       SELECT person FROM items WHERE 1${items}
                       UNION SELECT reply_by FROM items WHERE 1${items}
                       UNION SELECT annotation_by FROM items WHERE 1${items}
                       UNION SELECT person FROM boards b WHERE 1${boards}
                       UNION SELECT r.person FROM board_rows r JOIN boards b ON b.id = r.board_id WHERE 1${boards}
                       UNION SELECT r.annotation_by FROM board_rows r JOIN boards b ON b.id = r.board_id WHERE 1${boards}
                       UNION SELECT r.handled_by FROM board_rows r JOIN boards b ON b.id = r.board_id WHERE 1${boards})
                     ORDER BY rowid`).all({ owner: OWNER_PERSON_ID, projects: JSON.stringify(projects) }) as Array<{ id: string; name: string }>
}

export function listItems(db: Database.Database, opts: { status?: Status; projects?: ProjectScope } = {}): Item[] {
  const scoped = scopeClause('project', opts.projects)
  const rows = opts.status
    ? db.prepare(`SELECT * FROM items WHERE status = ?${scoped} ORDER BY created_at DESC`).all(opts.status, ...scopeParam(opts.projects))
    : db.prepare(`SELECT * FROM items${scoped ? ` WHERE 1${scoped}` : ''} ORDER BY created_at DESC`).all(...scopeParam(opts.projects))
  return (rows as Array<Omit<Item, 'options'> & { options: string | null }>).map(parseItem)
}

// Issue #156: only the open questions (and, from #612, the open hand-offs), for the Electron dock watcher's 3-second
// poll, so its read never materializes or serializes closed history and notes.
// listItems(db) is served by a backwards walk of idx_items_created, which orders
// same-millisecond ties by descending rowid; this filtered read sorts in a temp
// b-tree instead, so it names that tiebreaker and keeps the watcher's results
// identical to the full read's (test/reply-watch.test.ts).
export function listOpenAsks(db: Database.Database, projects?: ProjectScope): Item[] {
  const rows = db.prepare(`SELECT * FROM items WHERE status = 'open' AND (kind = 'question' OR (kind = 'done' AND handoff = 1))${scopeClause('project', projects)}
    ORDER BY created_at DESC, rowid DESC`).all(...scopeParam(projects))
  return (rows as StoredItem[]).map(parseItem)
}

// Issue #184: the viewer's default item snapshot used to carry every closed item
// ever, re-sent in full whenever any item changed. A page carries every open
// item plus the `closedLimit` most recently TOUCHED closed items; `history`
// summarizes the rest so counts stay exact without them.
export interface ClosedHistoryGroup {
  project: string
  agent: string
  /** omitted closed items for this project and agent */
  items: number
  /** how many of them record an outcome */
  outcomes: number
  /** the newest Dashboard stamp (public/relay.js `stamp`) among those outcomes;
   *  null when none of the omitted items records one */
  latest: string | null
}

export interface ClosedHistorySummary {
  /** every closed (resolved or dismissed) item */
  total: number
  /** closed items the page carries */
  loaded: number
  /** No omitted item was touched after this instant (null: nothing omitted). A
   *  touch is the newest of the item's stamps, so it is never before the item's
   *  creation: whatever the page carries created after it is a complete,
   *  correctly ordered History prefix. */
  before: string | null
  older: ClosedHistoryGroup[]
}

export interface ItemsPage {
  items: Item[]
  history: ClosedHistorySummary
}

// Canonical ISO strings order chronologically as text; '' stands in for NULL
// because multi-argument max() is NULL when any argument is.
const CLOSED_TOUCHED_AT = `MAX(created_at, IFNULL(updated_at, ''), IFNULL(resolved_at, ''),
  IFNULL(outcome_at, ''), IFNULL(replied_at, ''), IFNULL(reply_seen_at, ''),
  IFNULL(annotated_at, ''), IFNULL(annotation_seen_at, ''))`
// The instant public/relay.js `stamp` orders Dashboard outcomes by: the first
// of these an item has (items carry no handled stamps).
const OUTCOME_STAMP = `COALESCE(outcome_at, reply_seen_at, annotation_seen_at, replied_at,
  annotated_at, updated_at, created_at)`

// `closedLimit`: the most recently touched closed items. `outcomeLimit`: the
// newest outcome-bearing closed items of projects the human has not closed (and
// any tied with the last), which a page always carries so the Dashboard's
// default lens never depends on omitted history, however many closures without
// an outcome (Inbox resolve/dismiss, hook sweeps) have taken the recent slots.
export function listItemsPage(db: Database.Database, closedLimit: number, outcomeLimit = 0, projects?: ProjectScope): ItemsPage {
  // Read-only, so a deferred transaction suffices: it pins one snapshot across
  // every statement, so the summary and the page can never disagree.
  return db.transaction((): ItemsPage => {
    const ranked = db.prepare(`SELECT rowid AS seq, id, project, agent, created_at,
        outcome <> '' AS has_outcome, ${CLOSED_TOUCHED_AT} AS touched_at, ${OUTCOME_STAMP} AS stamp_at
      FROM items WHERE status <> 'open'${scopeClause('project', projects)}
      ORDER BY touched_at DESC, rowid DESC`).all(...scopeParam(projects)) as Array<{
      seq: number
      id: string
      project: string
      agent: string
      created_at: string
      has_outcome: number
      touched_at: string
      stamp_at: string
    }>
    const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
    const kept = new Set(ranked.slice(0, Math.max(0, closedLimit)).map((row) => row.id))
    const closed = new Set(closedProjects(db, projects))
    const outcomes = ranked.filter((row) => row.has_outcome && !closed.has(row.project))
      .sort((a, b) => byName(b.stamp_at, a.stamp_at) || byName(b.created_at, a.created_at) || b.seq - a.seq)
    const edge = outcomes[Math.max(0, outcomeLimit) - 1]?.stamp_at
    for (const [index, row] of outcomes.entries()) {
      if (index >= outcomeLimit && row.stamp_at !== edge) break
      kept.add(row.id)
    }
    const omitted = ranked.filter((row) => !kept.has(row.id))
    const groups = new Map<string, ClosedHistoryGroup>()
    for (const row of omitted) {
      const key = JSON.stringify([row.project, row.agent])
      const group = groups.get(key) ?? { project: row.project, agent: row.agent, items: 0, outcomes: 0, latest: null }
      group.items += 1
      if (row.has_outcome) {
        group.outcomes += 1
        if (group.latest === null || row.stamp_at > group.latest) group.latest = row.stamp_at
      }
      groups.set(key, group)
    }
    // The same created_at-then-rowid order listItems walks, so a page is an
    // order-preserving subset of the complete list.
    const rows = db.prepare(`SELECT * FROM items
      WHERE (status = 'open'${scopeClause('project', projects)}) OR id IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC, rowid DESC`).all(...scopeParam(projects), JSON.stringify([...kept]))
    return {
      items: (rows as StoredItem[]).map(parseItem),
      history: {
        total: ranked.length,
        loaded: kept.size,
        before: omitted[0]?.touched_at ?? null,
        older: [...groups.values()].sort((a, b) => byName(a.project, b.project) || byName(a.agent, b.agent)),
      },
    }
  })()
}

// 'blocked' = the row needs human input and escalates into the attention layer
export type RowStatus = 'done' | 'partial' | 'missing' | 'tracked' | 'na' | 'blocked'

export interface RowActionHistory {
  version: number
  status: RowStatus
  note: string
  next_step: string
  action_owner: ActionOwner | null
  impact: string
  next_after: string
  options: QuestionOption[] | null
  response_kind: ResponseKind | null
  response: string | null
  response_at: string | null
  picked_up_at: string | null
  handled: boolean
  outcome: string
  outcome_at: string | null
  started_at: string
  ended_at: string
}

export interface Board {
  id: string
  project: string
  stream: string
  agent: string
  title: string
  status: 'active' | 'archived'
  revision: number
  // issue #30 — same locally-inferred link identity items carry; null on every
  // board written before #30
  repo: string | null
  issue_ref: number | null
  // issue #157 — as on items; null on every board written before #157
  head_repo: string | null
  // issue #324 — as on items, restamped by every board write that detected
  // one; a write that detected none keeps the stored folder
  repo_root: string | null
  // issue #306 — the MCP session that last wrote the plan with board_upsert or
  // board_row (a server process's presence id). The Dashboard puts the plan on
  // that session's lane. NULL before #306 and when the writer passed none.
  session: string | null
  // issue #103 PR2 — the plan's explicit issue pin, which outranks its PR and
  // branch issue (§4.2). Repository lowercased; both null when unpinned.
  issue_pin_repo: string | null
  issue_pin_number: number | null
  // shared project — whose plan this is: a `people.id`, or NULL for the owner.
  // Set when the plan is made and never moved by a later write.
  person: string | null
  created_at: string
  updated_at: string
  last_read_at: string | null
}

export interface BoardRow {
  id: string
  label: string
  status: RowStatus
  note: string
  next_step: string
  action_owner: ActionOwner | null
  impact: string
  next_after: string
  options: QuestionOption[] | null
  context: string
  annotation: string | null
  annotation_kind: ResponseKind | null
  annotated_at: string | null
  // issue #37 — DELIVERY, not acknowledgement: "this text was handed to some
  // agent", and who it went to. It silences nothing on the human's side; the row
  // stays blocked until an agent flips its status, which is the acknowledgement.
  annotation_seen_at: string | null
  annotation_seen_by: string | null
  // shared project — whose step this is, and who wrote its annotation and who marked
  // it handled: each a `people.id`, or NULL for the owner. Nothing reads them yet.
  person: string | null
  annotation_by: string | null
  handled_by: string | null
  // issue #36 — the human's OTHER answer on a blocked row: not words, but "I went
  // and did my part". Deliberately NOT called done: `status: 'done'` is the
  // AGENT's assertion that the row's work is finished, and only an agent may set
  // it. This says the human's half is finished and the row is now waiting on an
  // agent to acknowledge by flipping that status. Same delivery mirror as the
  // annotation, and for the same reason (#37): the age of `handled_seen_at` is
  // the evidence that an agent has known for three hours and done nothing.
  handled_at: string | null
  handled_seen_at: string | null
  handled_seen_by: string | null
  snoozed_until: string | null
  // issue #247 — the human's "Pin for later" for this ACTION (see pinBoardRow).
  // Cleared by a trigger when the ask ends or a new action starts.
  pinned_at: string | null
  // issue #217 — the human's stop for this ACTION's Copilot answer watcher (see
  // stopBoardRowWatch). Cleared only by a new action, never by a routine upsert.
  watch_stopped_at: string | null
  watch_stopped_until: string | null
  // issue #217 — the agent that raised this ACTION, stamped in the statement that
  // starts it. NULL when unknown: a legacy row, or an action an older server
  // started. Never the board's last writer, which can be another agent.
  action_agent: string | null
  // issue #704 — the action_version a watcher's launch contract was issued for.
  // It is stale by itself when a new action starts, so an older server that starts
  // one, and issues no contract, leaves the row without evidence.
  watch_issued_version: number | null
  // issue #103 PR2 — the row's explicit issue link, its only issue source.
  // Agent-owned row content; kept across board_advance and every status change.
  issue_repo: string | null
  issue_number: number | null
  // issue #103 slice 2 (§4) — labels of other rows of this plan that this row
  // waits on, sorted; null when none. Agent-owned like the issue link and kept
  // the same way. A label whose row was removed stays and resolves to nothing.
  waits_on: string[] | null
  outcome: string
  outcome_at: string | null
  created_at: string
  updated_at: string
  action_started_at: string
  action_version: number
  revision: number
  history: RowActionHistory[]
  position: number
  annotation_unseen: boolean
}

type BoardRowRecord = Omit<BoardRow, 'annotation_unseen' | 'options' | 'history' | 'waits_on'> & {
  options: string | null
  history: string | null
  waits_on: string | null
}

const ROW_COLUMNS = `
  id, label, status, note, next_step, action_owner, impact, next_after, options,
  context, annotation, annotation_kind, annotated_at, annotation_seen_at,
  annotation_seen_by, handled_at, handled_seen_at, handled_seen_by, snoozed_until,
  pinned_at, watch_stopped_at, watch_stopped_until, action_agent, watch_issued_version, issue_repo, issue_number,
  person, annotation_by, handled_by,
  waits_on, outcome, outcome_at, created_at, updated_at, action_started_at, action_version,
  revision, history, position`

// An annotation is "unseen" until it has been DELIVERED to an agent. Per-row and
// nothing else: `boards.last_read_at` is deliberately not an input any more
// (issue #37 / #36). Two inputs would disagree the first time a row is stamped
// individually while a board is stamped wholesale, and the disagreement would be
// invisible — nothing renders last_read_at.
//
// #36's `handled_at` gets NO derived twin here on purpose. `annotation_unseen`
// exists because "is there text an agent has not been handed" cannot be read off
// `annotation` alone — it needs the emptiness rule above. The mark has no such
// rule: `handled_at != null && handled_seen_at == null` says it exactly, and one
// less derived field is one less thing that can disagree with its own inputs.
function withUnseen(rows: BoardRowRecord[]): BoardRow[] {
  return rows.map((r) => ({
    ...r,
    options: parseOptions(r.options),
    history: parseHistory(r.history),
    waits_on: parseWaitsOn(r.waits_on),
    annotation_unseen: r.annotation != null && r.annotation !== '' && r.annotation_seen_at === null,
  }))
}

function parseHistory(raw: string | null): RowActionHistory[] {
  return raw ? (JSON.parse(raw) as RowActionHistory[]) : []
}

export interface Progress {
  done: number
  partial: number
  missing: number
  tracked: number
  na: number
  blocked: number
  total: number
  countable: number
  fraction: number
}

export interface BoardWithRows extends Board {
  rows: BoardRow[]
  progress: Progress
}

export interface NewBoardRow {
  label: string
  status: RowStatus
  revision?: number
  note?: string
  next_step?: string
  action_owner?: ActionOwner | null
  impact?: string
  next_after?: string
  options?: QuestionOption[]
  outcome?: string
  context?: string
  /** omitted keeps the stored link; null clears it */
  issue?: IssueLink | null
  /** issue #103 slice 2: labels of other rows of this plan; omitted keeps, [] clears */
  waits_on?: string[]
}

/** An issue an agent linked explicitly; MCP normalizes every accepted form to it. */
export interface IssueLink {
  repo: string
  number: number
}

// Validated and lowercased once, here, so every writer stores one form.
function issueLinkColumns(link: IssueLink | null): { repo: string | null; number: number | null } {
  if (link === null) return { repo: null, number: null }
  if (!validIssueSlug(link.repo) || !validIssueNumber(link.number)) {
    throw new Error(`invalid issue link: ${String(link.repo)}#${String(link.number)}`)
  }
  return { repo: link.repo.toLowerCase(), number: link.number }
}

// Omission is not deletion: undefined writes nothing. Returns whether it changed.
function setRowIssueLink(db: Database.Database, rowId: string, link: IssueLink | null | undefined, now: string): boolean {
  if (link === undefined) return false
  const { repo, number } = issueLinkColumns(link)
  const info = db.prepare(`UPDATE board_rows SET issue_repo = ?, issue_number = ?, updated_at = ?
                            WHERE id = ? AND (issue_repo IS NOT ? OR issue_number IS NOT ?)`)
    .run(repo, number, now, rowId, repo, number)
  return info.changes > 0
}

function setBoardIssuePin(db: Database.Database, boardId: string, pin: IssueLink | null | undefined): boolean {
  if (pin === undefined) return false
  const { repo, number } = issueLinkColumns(pin)
  const info = db.prepare(`UPDATE boards SET issue_pin_repo = ?, issue_pin_number = ?
                            WHERE id = ? AND (issue_pin_repo IS NOT ? OR issue_pin_number IS NOT ?)`)
    .run(repo, number, boardId, repo, number)
  return info.changes > 0
}

// ── issue #103 slice 2 (§4): a row's agent-declared step dependencies ───────
//
// waits_on names other rows of the SAME plan by label, the identity agents
// already keep stable (§4.4). It is never a human blocker and never attention:
// a row that waits on another step is tracked or partial.
const WAITS_ON_LIMIT = 20

// §4.2's shape rules, checked before anything is written. Duplicates collapse
// and order means nothing, so one form is stored: sorted. [] clears.
function waitsOnLabels(label: string, value: string[]): string[] {
  if (!Array.isArray(value) || value.some((target) => typeof target !== 'string')) {
    throw new Error(`waits_on of row "${label}" must be a list of row labels`)
  }
  if (value.length > WAITS_ON_LIMIT) {
    throw new Error(`waits_on of row "${label}" names ${value.length} rows; the limit is ${WAITS_ON_LIMIT}`)
  }
  if (value.includes('')) throw new Error(`waits_on of row "${label}" contains an empty label`)
  if (value.includes(label)) throw new Error(`waits_on of row "${label}" names the row itself`)
  return [...new Set(value)].sort()
}

function waitsOnColumn(labels: string[] | undefined): string | null {
  return labels?.length ? JSON.stringify(labels) : null
}

// Validated on read as on write; anything else reads as none, never a throw.
function parseWaitsOn(raw: string | null): string[] | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (Array.isArray(value) && value.length > 0 && value.length <= WAITS_ON_LIMIT
      && value.every((target) => typeof target === 'string' && target !== '')) return value as string[]
  } catch { /* unreadable: none */ }
  return null
}

// Omission is not deletion: undefined writes nothing. Returns whether it changed.
function setRowWaitsOn(db: Database.Database, rowId: string, labels: string[] | undefined, now: string): boolean {
  if (labels === undefined) return false
  const encoded = waitsOnColumn(labels)
  const info = db.prepare(`UPDATE board_rows SET waits_on = ?, updated_at = ? WHERE id = ? AND waits_on IS NOT ?`)
    .run(encoded, now, rowId, encoded)
  return info.changes > 0
}

/** Each row of a plan by label, with the labels it waits on. */
type PlanWaits = Map<string, string[]>

// In row order, so a refusal names the same cycle every time.
function planWaitsOn(db: Database.Database, boardId: string): PlanWaits {
  const rows = db.prepare(`SELECT label, waits_on FROM board_rows WHERE board_id = ? ORDER BY position ASC`)
    .all(boardId) as Array<{ label: string; waits_on: string | null }>
  return new Map(rows.map((r) => [r.label, parseWaitsOn(r.waits_on) ?? []]))
}

// §4.2, inside the writing transaction once its rows are written, so a refusal
// rolls the whole write back. Only what this write adds is checked: a label a
// row names for the first time must be a row of the plan, and no edge the write
// adds or revives (a returning row brings back the labels naming it) may close a
// cycle. A label stored earlier whose row is gone stays and is never re-checked,
// so a row naming a removed one never refuses someone else's routine write.
// Linear in the plan's rows and edges: this runs holding the hub's write lock.
function checkWaitsOn(db: Database.Database, boardId: string, before: PlanWaits, written: Map<string, string[]>): void {
  const after = planWaitsOn(db, boardId)
  for (const [label, labels] of written) {
    const stored = new Set(before.get(label))
    for (const target of labels) {
      if (!stored.has(target) && !after.has(target)) {
        throw new Error(`waits_on of row "${label}" names "${target}", but no row of this plan is labelled "${target}"`)
      }
    }
  }
  let components: Map<string, number> | undefined
  for (const [from, labels] of after) {
    for (const to of labels) {
      const resolvedBefore = before.has(to) && Boolean(before.get(from)?.includes(to))
      if (!after.has(to) || resolvedBefore) continue
      // An edge lies on a cycle exactly when its ends share a component, so the
      // path search runs once, for the first such edge: the one the error names.
      components ??= waitsOnComponents(after)
      if (components.get(from) !== components.get(to)) continue
      const path = waitsOnPath(after, to, from)
      if (path) throw new Error(`waits_on would create a cycle: ${[from, ...path].join(' → ')}`)
    }
  }
}

// Strongly connected components over rows that exist (Tarjan), iterative so a
// long chain cannot overflow the stack. Rows sharing a number reach each other.
function waitsOnComponents(plan: PlanWaits): Map<string, number> {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const component = new Map<string, number>()
  const stack: string[] = []
  let visited = 0
  let found = 0
  const visit = (row: string): void => {
    index.set(row, visited)
    low.set(row, visited++)
    stack.push(row)
  }
  for (const root of plan.keys()) {
    if (index.has(root)) continue
    visit(root)
    const frames = [{ row: root, edge: 0 }]
    while (frames.length) {
      const frame = frames[frames.length - 1]!
      const targets = plan.get(frame.row)!
      if (frame.edge < targets.length) {
        const to = targets[frame.edge++]!
        if (!plan.has(to)) continue
        if (!index.has(to)) {
          visit(to)
          frames.push({ row: to, edge: 0 })
        } else if (!component.has(to)) {
          // still on the stack: part of the component being built
          low.set(frame.row, Math.min(low.get(frame.row)!, index.get(to)!))
        }
        continue
      }
      frames.pop()
      const parent = frames[frames.length - 1]
      if (parent) low.set(parent.row, Math.min(low.get(parent.row)!, low.get(frame.row)!))
      if (low.get(frame.row) !== index.get(frame.row)) continue
      let member: string
      do {
        member = stack.pop()!
        component.set(member, found)
      } while (member !== frame.row)
      found++
    }
  }
  return component
}

// The shortest chain of waits_on from `start` to `goal` over rows that exist,
// both ends included; null when there is none.
function waitsOnPath(plan: PlanWaits, start: string, goal: string): string[] | null {
  const previous = new Map<string, string>()
  const queue = [start]
  const seen = new Set(queue)
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!
    if (at === goal) {
      const path = [at]
      for (let step = previous.get(at); step !== undefined; step = previous.get(step)) path.push(step)
      return path.reverse()
    }
    for (const next of plan.get(at) ?? []) {
      if (!plan.has(next) || seen.has(next)) continue
      seen.add(next)
      previous.set(next, at)
      queue.push(next)
    }
  }
  return null
}

export function findBoard(db: Database.Database, project: string, title: string): Board | undefined {
  return db.prepare(`SELECT * FROM boards WHERE project = ? AND title = ?`).get(project, title) as Board | undefined
}

const samePerson = (a: string | null | undefined, b: string | null | undefined): boolean => (a ?? null) === (b ?? null)

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v)
}

// Another person's step in a whole-plan write is an echo, not an edit: older agents send
// the whole table back. It passes when every field the write provides already holds what
// is stored. Its revision is not compared, and a field left out is not compared either.
function echoesStep(stored: BoardRow, r: NewBoardRow, waits: string[] | undefined): boolean {
  const text = (sent: string | undefined, kept: string): boolean => sent === undefined || sent === kept
  if (stored.status !== r.status) return false
  if (!text(r.note, stored.note) || !text(r.next_step, stored.next_step) || !text(r.impact, stored.impact)
    || !text(r.next_after, stored.next_after) || !text(r.context, stored.context)) return false
  if (r.action_owner !== undefined && r.action_owner !== stored.action_owner) return false
  if (r.options !== undefined && stableJson(r.options.length ? r.options : null) !== stableJson(stored.options)) return false
  if (r.outcome !== undefined && r.outcome.trim() !== stored.outcome) return false
  if (r.issue !== undefined) {
    const link = issueLinkColumns(r.issue)
    if (link.repo !== stored.issue_repo || link.number !== stored.issue_number) return false
  }
  return waits === undefined || waitsOnColumn(waits) === waitsOnColumn(stored.waits_on ?? undefined)
}

// The store's own delete of a step. Another person's step has a trigger that ignores any
// DELETE (older agents delete what they did not send); setting `removing` first, in the
// same transaction, is how the store lets its own delete through.
function deleteRow(db: Database.Database, row: { id: string; person: string | null }): void {
  if (row.person !== null) db.prepare(`UPDATE board_rows SET removing = 1 WHERE id = ?`).run(row.id)
  db.prepare(`DELETE FROM board_rows WHERE id = ?`).run(row.id)
}

interface UpsertBoardInput {
  project: string
  stream: string
  agent: string
  title: string
  rows: NewBoardRow[]
  expectedVersion?: number
  // optional on the WRITE shape: every pre-#30 call site passes neither
  repo?: string | null
  issueRef?: number | null
  headRepo?: string | null
  /** issue #324: null or omitted keeps the stored folder */
  repoRoot?: string | null
  /** issue #306: the writing MCP session; null or omitted keeps the stored one, '' clears it */
  session?: string | null
  /** issue #103 PR2: omitted keeps the stored pin; null clears it */
  issuePin?: IssueLink | null
  /** shared project: a `people.id`; null or omitted is the owner. Used when the plan is made and for rows added later; never moves an existing plan */
  person?: string | null
}

interface UpsertBoardResult {
  boardId: string
  rowCount: number
  /** the board's revision after this write, read in the same transaction */
  board_version: number
  rows: Array<{ label: string; revision: number }>
}

export function upsertBoard(db: Database.Database, input: UpsertBoardInput): UpsertBoardResult {
  const run = db.transaction((inp: UpsertBoardInput): UpsertBoardResult => {
    const labels = new Set(inp.rows.map((row) => row.label))
    if (labels.size !== inp.rows.length) throw new Error(`duplicate board row label in "${inp.title}"`)
    // refuse a bad link or waits_on shape before anything is written
    if (inp.issuePin) issueLinkColumns(inp.issuePin)
    for (const r of inp.rows) if (r.issue) issueLinkColumns(r.issue)
    const waits = new Map<string, string[]>()
    for (const r of inp.rows) if (r.waits_on !== undefined) waits.set(r.label, waitsOnLabels(r.label, r.waits_on))
    const now = new Date().toISOString()
    const before = findBoard(db, inp.project, inp.title)
    if (before && inp.expectedVersion !== before.revision) {
      throw new Error(`board version mismatch for "${inp.title}": expected ${String(inp.expectedVersion)}, found ${before.revision}`)
    }
    // shared project: only the plan's own person restamps it or moves its pin
    const writer = inp.person ?? null
    const planMine = !before || samePerson(before.person, writer)
    if (before && !planMine && inp.issuePin !== undefined) {
      const pin = issueLinkColumns(inp.issuePin)
      if (pin.repo !== before.issue_pin_repo || pin.number !== before.issue_pin_number) throw notYours(db, before.person, 'plan')
    }
    let boardChanged = !before
      || (planMine && (before.stream !== inp.stream
        || before.agent !== inp.agent
        || before.repo !== (inp.repo ?? null)
        || before.issue_ref !== (inp.issueRef ?? null)
        || before.head_repo !== (inp.headRepo ?? null)
        || rootChanged(before, inp.repoRoot)))
    const boardId = ensureBoard(db, inp, now)
    if (planMine) boardChanged = setBoardIssuePin(db, boardId, inp.issuePin) || boardChanged
    const existing = db.prepare(`SELECT id, label, status, note, position, action_version, revision, waits_on, person FROM board_rows WHERE board_id = ?`).all(boardId) as Array<{
      id: string
      label: string
      status: RowStatus
      note: string
      position: number
      action_version: number
      revision: number
      waits_on: string | null
      person: string | null
    }>
    const priorWaits: PlanWaits = new Map(existing.map((r) => [r.label, parseWaitsOn(r.waits_on) ?? []]))
    const idByLabel = new Map(existing.map((r) => [r.label, r]))
    const incoming = new Set<string>()
    // Another person's steps keep their slots; this writer's steps, in the order sent,
    // take the slots left, and any beyond them go at the end.
    const held = new Set(existing.filter((r) => !samePerson(r.person, writer)).map((r) => r.position))
    let nextSlot = 0
    const takeSlot = (): number => {
      while (held.has(nextSlot)) nextSlot++
      return nextSlot++
    }
    inp.rows.forEach((r) => {
      incoming.add(r.label)
      const prev = idByLabel.get(r.label)
      if (prev && !samePerson(prev.person, writer)) {
        const stored = withUnseen([db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE id = ?`).get(prev.id) as BoardRowRecord])[0]!
        if (!echoesStep(stored, r, waits.get(r.label))) throw notYours(db, prev.person, 'step')
        return
      }
      const i = takeSlot()
      if (prev) {
        const existingId = prev.id
        if (r.revision !== prev.revision) {
          throw new Error(`board row revision mismatch for "${r.label}": expected ${r.revision}, found ${prev.revision}`)
        }
        const newAction = r.status === 'blocked' && prev.status !== 'blocked'
        if (newAction) beginNewRowAction(db, existingId, now, inp.agent)
        let rowChanged = newAction
          || prev.status !== r.status
          || prev.note !== (r.note ?? prev.note)
        // Moving a row is not a change to the row (#158). Its revision is the CAS
        // token a native notification pins, and its updated_at means content
        // changed, so a move bumps neither. Only the board revision records it,
        // which still refuses any full-table snapshot taken before the move.
        const moved = prev.position !== i
        // annotation column is deliberately NOT touched — human notes survive
        db.prepare(`
          UPDATE board_rows
             SET status = @status,
                 note = @note,
                 position = @position,
                 updated_at = CASE
                   WHEN status IS NOT @status OR note IS NOT @note
                   THEN @now ELSE updated_at END
           WHERE id = @id`).run({
          status: r.status,
          note: r.note ?? prev.note,
          position: i,
          now,
          id: existingId,
        })
        // `next_step` is new and older agents do not know to echo it during a
        // full-table refresh. Omission therefore preserves it; an explicit ''
        // clears it, matching the context field's compatibility rule.
        rowChanged = updateRowTextField(db, existingId, 'next_step', r.next_step, now) || rowChanged
        rowChanged = updateRowTextField(db, existingId, 'impact', r.impact, now) || rowChanged
        rowChanged = updateRowTextField(db, existingId, 'next_after', r.next_after, now) || rowChanged
        if (r.action_owner !== undefined) {
          const info = db.prepare(`UPDATE board_rows SET action_owner = ?, updated_at = ? WHERE id = ? AND action_owner IS NOT ?`)
            .run(r.action_owner, now, existingId, r.action_owner)
          rowChanged = info.changes > 0 || rowChanged
        }
        if (r.options !== undefined) {
          const encoded = r.options.length ? JSON.stringify(r.options) : null
          const info = db.prepare(`UPDATE board_rows SET options = ?, updated_at = ? WHERE id = ? AND options IS NOT ?`)
            .run(encoded, now, existingId, encoded)
          rowChanged = info.changes > 0 || rowChanged
        }
        // OMITTING `context` KEEPS WHAT IS STORED; only an explicit '' clears it
        // (issue #42). The rule that a row ABSENT from an upsert is deleted is
        // about ROWS and is untouched — this is about a FIELD, and omission is
        // not deletion. It matters because the prescribed flow is read-then-
        // re-upsert (`board_get` → `board_upsert`) and MCP reads no longer carry
        // `context` at all: an agent re-sending exactly what it was handed would
        // wipe every row's backstory. Action fields, including note, preserve on
        // omission; explicit empty values are the only erasure.
        rowChanged = updateRowTextField(db, existingId, 'context', r.context, now) || rowChanged
        rowChanged = setRowIssueLink(db, existingId, r.issue, now) || rowChanged
        rowChanged = setRowWaitsOn(db, existingId, waits.get(r.label), now) || rowChanged
        if (r.outcome !== undefined) rowChanged = setRowOutcome(db, existingId, r.outcome, now) || rowChanged
        if (!newAction && rowChanged) incrementRowRevision(db, existingId)
        boardChanged = boardChanged || rowChanged || moved
      } else {
        boardChanged = true
        const issue = issueLinkColumns(r.issue ?? null)
        db.prepare(`
          INSERT INTO board_rows (
            id, board_id, label, status, note, next_step, action_owner, impact,
            next_after, options, context, outcome, outcome_at, created_at,
            updated_at, action_started_at, action_version, action_agent, action_agent_version,
            revision, history, position, issue_repo, issue_number, waits_on, person)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, 1, '[]', ?, ?, ?, ?, ?)`)
          .run(
            randomUUID(),
            boardId,
            r.label,
            r.status,
            r.note ?? '',
            r.next_step ?? '',
            r.action_owner ?? null,
            r.impact ?? '',
            r.next_after ?? '',
            r.options?.length ? JSON.stringify(r.options) : null,
            r.context ?? '',
            r.outcome?.trim() ?? '',
            r.outcome?.trim() ? now : null,
            now,
            now,
            now,
            inp.agent,
            i,
            issue.repo,
            issue.number,
            waitsOnColumn(waits.get(r.label)),
            inp.person ?? null,
          )
      }
    })
    for (const r of existing) {
      // a write that leaves out another person's step leaves that step alone
      if (incoming.has(r.label) || !samePerson(r.person, writer)) continue
      deleteRow(db, r)
      boardChanged = true
    }
    // only a row this write gave waits_on can close a cycle: a returning row
    // without one can be waited on, never wait on anything
    if (waits.size) checkWaitsOn(db, boardId, priorWaits, waits)
    boardChanged = syncBoardStatus(db, boardId, writer) || boardChanged
    if (before && boardChanged) bumpBoardRevision(db, boardId, now)
    return {
      boardId,
      rowCount: inp.rows.length,
      board_version: boardRevisionOf(db, boardId),
      rows: db.prepare(`SELECT label, revision FROM board_rows WHERE board_id = ? ORDER BY position`).all(boardId) as Array<{ label: string; revision: number }>,
    }
  })
  return run.immediate(input)
}

interface UpdateRowInput {
  project: string
  stream: string
  agent: string
  title: string
  label: string
  expectedBoardVersion?: number
  status?: RowStatus
  expectedRevision?: number
  note?: string
  next_step?: string
  action_owner?: ActionOwner | null
  impact?: string
  next_after?: string
  options?: QuestionOption[]
  outcome?: string
  context?: string
  repo?: string | null
  issueRef?: number | null
  headRepo?: string | null
  /** issue #324: null or omitted keeps the stored folder */
  repoRoot?: string | null
  /** issue #306: the writing MCP session; null or omitted keeps the stored one, '' clears it */
  session?: string | null
  /** issue #103 PR2: omitted keeps the stored link; null clears it */
  issue?: IssueLink | null
  /** issue #103 slice 2: labels of other rows of this plan; omitted keeps, [] clears */
  waits_on?: string[]
  /** shared project: a `people.id`; null or omitted is the owner. Used when the plan is made and for a row added now; never moves an existing plan or row */
  person?: string | null
}

type RowTextColumn = 'note' | 'next_step' | 'impact' | 'next_after' | 'context'

function updateRowTextField(
  db: Database.Database,
  rowId: string,
  column: RowTextColumn,
  value: string | undefined,
  now: string,
): boolean {
  if (value === undefined) return false
  const info = db.prepare(`UPDATE board_rows SET ${column} = ?, updated_at = ? WHERE id = ? AND ${column} IS NOT ?`)
    .run(value, now, rowId, value)
  return info.changes > 0
}

function setRowOutcome(db: Database.Database, rowId: string, outcome: string, now: string): boolean {
  const text = outcome.trim()
  const info = db.prepare(`UPDATE board_rows
                 SET outcome_at = CASE
                       WHEN @text = '' THEN NULL
                       ELSE @now END,
                     updated_at = @now,
                     outcome = @text
               WHERE id = @id AND outcome IS NOT @text`)
    .run({ text, now, id: rowId })
  return info.changes > 0
}

function incrementRowRevision(db: Database.Database, rowId: string): number {
  const row = db.prepare(`UPDATE board_rows SET revision = revision + 1 WHERE id = ? RETURNING revision`)
    .get(rowId) as { revision: number } | undefined
  if (!row) throw new Error(`board row not found: ${rowId}`)
  return row.revision
}

function boardRevisionOf(db: Database.Database, boardId: string): number {
  return (db.prepare(`SELECT revision FROM boards WHERE id = ?`).get(boardId) as { revision: number }).revision
}

function bumpBoardRevision(db: Database.Database, boardId: string, now: string): number {
  const board = db.prepare(`UPDATE boards SET revision = revision + 1, updated_at = ? WHERE id = ? RETURNING revision`)
    .get(now, boardId) as { revision: number } | undefined
  if (!board) throw new Error(`board not found: ${boardId}`)
  return board.revision
}

function latestIso(...values: Array<string | null>): string | null {
  let latest: { value: string; at: number } | null = null
  for (const value of values) {
    if (!value) continue
    const at = Date.parse(value)
    if (!Number.isFinite(at)) continue
    if (!latest || at > latest.at) latest = { value, at }
  }
  return latest?.value ?? null
}

// The asker is stamped in the SAME statement that moves action_version, which is
// what lets reset_row_action_watch_state keep it while clearing the stop.
function beginNewRowAction(db: Database.Database, rowId: string, now: string, agent: string | null): number {
  const raw = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE id = ?`).get(rowId) as BoardRowRecord | undefined
  if (!raw) throw new Error(`board row not found: ${rowId}`)
  const row = withUnseen([raw])[0]!
  const responseKind = row.annotation_kind ?? (row.annotation || row.handled_at ? 'answer' : null)
  const snapshot: RowActionHistory = {
    version: row.action_version,
    status: row.status,
    note: row.note,
    next_step: row.next_step,
    action_owner: row.action_owner,
    impact: row.impact,
    next_after: row.next_after,
    options: row.options,
    response_kind: responseKind,
    response: row.annotation,
    response_at: latestIso(row.annotated_at, row.handled_at),
    picked_up_at: latestIso(row.annotation_seen_at, row.handled_seen_at),
    handled: Boolean(row.handled_at),
    outcome: row.outcome,
    outcome_at: row.outcome_at,
    started_at: row.action_started_at,
    ended_at: now,
  }
  const history = [...row.history, snapshot]
  const nextVersion = row.action_version + 1
  db.prepare(`
    UPDATE board_rows
       SET note = '',
           next_step = '',
           action_owner = NULL,
           impact = '',
           next_after = '',
           options = NULL,
           annotation = NULL,
           annotation_kind = NULL,
           annotated_at = NULL,
           annotation_seen_at = NULL,
           annotation_seen_by = NULL,
           annotation_by = NULL,
           handled_at = NULL,
           handled_seen_at = NULL,
           handled_seen_by = NULL,
           handled_by = NULL,
           snoozed_until = NULL,
           pinned_at = NULL,
           outcome = '',
           outcome_at = NULL,
           action_started_at = ?,
           action_version = ?,
           action_agent = ?,
           action_agent_version = ?,
           revision = revision + 1,
           history = ?,
           updated_at = ?
     WHERE id = ?`)
    .run(now, nextVersion, agent, nextVersion, JSON.stringify(history), now, rowId)
  return nextVersion
}

export interface AdvanceBoardRowInput {
  project: string
  title: string
  label: string
  // the asking agent of the new action; omitted, it is recorded as unknown
  agent?: string
  expectedBoardVersion: number
  expectedRevision: number
  note: string
  next_step: string
  action_owner: ActionOwner
  impact: string
  next_after?: string
  options?: QuestionOption[]
  context?: string
  /** shared project: a `people.id`; null or omitted is the owner. Only that person's own step can be advanced */
  person?: string | null
}

export type AdvanceBoardRowResult =
  | { ok: true; action_version: number; revision: number; board_version: number }
  | {
      ok: false
      reason: 'not_found' | 'version_mismatch' | 'board_version_mismatch'
      revision?: number
      board_revision?: number
    }

export function advanceBoardRow(
  db: Database.Database,
  input: AdvanceBoardRowInput,
): AdvanceBoardRowResult {
  const run = db.transaction((inp: AdvanceBoardRowInput): AdvanceBoardRowResult => {
    const board = findBoard(db, inp.project, inp.title)
    if (!board || board.status !== 'active') return { ok: false, reason: 'not_found' }
    if (board.revision !== inp.expectedBoardVersion) {
      return { ok: false, reason: 'board_version_mismatch', board_revision: board.revision }
    }
    const raw = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE board_id = ? AND label = ?`)
      .get(board.id, inp.label) as BoardRowRecord | undefined
    if (!raw) return { ok: false, reason: 'not_found' }
    const row = withUnseen([raw])[0]!
    if (!samePerson(row.person, inp.person)) throw notYours(db, row.person, 'step')
    if (row.revision !== inp.expectedRevision) {
      return { ok: false, reason: 'version_mismatch', revision: row.revision }
    }
    const now = new Date().toISOString()
    const version = beginNewRowAction(db, row.id, now, inp.agent ?? null)
    db.prepare(`
      UPDATE board_rows
         SET status = 'blocked',
             note = ?,
             next_step = ?,
             action_owner = ?,
             impact = ?,
             next_after = ?,
             options = ?,
             context = CASE WHEN ? IS NULL THEN context ELSE ? END,
             updated_at = ?
       WHERE id = ?`)
      .run(
        inp.note,
        inp.next_step,
        inp.action_owner,
        inp.impact,
        inp.next_after ?? '',
        inp.options?.length ? JSON.stringify(inp.options) : null,
        inp.context ?? null,
        inp.context ?? null,
        now,
        row.id,
      )
    syncBoardStatus(db, board.id, inp.person)
    const boardVersion = bumpBoardRevision(db, board.id, now)
    const revision = (db.prepare(`SELECT revision FROM board_rows WHERE id = ?`).get(row.id) as { revision: number }).revision
    return { ok: true, action_version: version, revision, board_version: boardVersion }
  })
  return run.immediate(input)
}

interface UpdateBoardRowResult {
  boardId: string
  rowId: string
  /** the board's revision and this row's revision after the write, read in the same transaction */
  board_version: number
  revision: number
}

export function updateBoardRow(db: Database.Database, input: UpdateRowInput): UpdateBoardRowResult {
  const rowResult = (db: Database.Database, boardId: string, rowId: string): UpdateBoardRowResult => ({
    boardId,
    rowId,
    board_version: boardRevisionOf(db, boardId),
    revision: (db.prepare(`SELECT revision FROM board_rows WHERE id = ?`).get(rowId) as { revision: number }).revision,
  })
  const run = db.transaction((inp: UpdateRowInput): UpdateBoardRowResult => {
    const issue = inp.issue === undefined ? undefined : issueLinkColumns(inp.issue)
    const waits = inp.waits_on === undefined ? undefined : waitsOnLabels(inp.label, inp.waits_on)
    const now = new Date().toISOString()
    const before = findBoard(db, inp.project, inp.title)
    if (before && inp.expectedBoardVersion !== before.revision) {
      throw new Error(`board version mismatch for "${inp.title}": expected ${String(inp.expectedBoardVersion)}, found ${before.revision}`)
    }
    const metadataChanged = Boolean(before) && samePerson(before!.person, inp.person) && (
      before!.stream !== inp.stream
      || before!.agent !== inp.agent
      || before!.repo !== (inp.repo ?? null)
      || before!.issue_ref !== (inp.issueRef ?? null)
      || before!.head_repo !== (inp.headRepo ?? null)
      || rootChanged(before!, inp.repoRoot)
    )
    const boardId = ensureBoard(db, inp, now)
    const priorWaits = waits === undefined ? undefined : planWaitsOn(db, boardId)
    const existing = db.prepare(`SELECT id, status, action_version, revision, person FROM board_rows WHERE board_id = ? AND label = ?`).get(boardId, inp.label) as {
      id: string
      status: RowStatus
      action_version: number
      revision: number
      person: string | null
    } | undefined
    if (existing) {
      if (!samePerson(existing.person, inp.person)) throw notYours(db, existing.person, 'step')
      if (inp.expectedRevision !== existing.revision) {
        throw new Error(`board row revision mismatch for "${inp.label}": expected ${inp.expectedRevision}, found ${existing.revision}`)
      }
      let newAction = false
      let rowChanged = false
      if (inp.status !== undefined) {
        newAction = inp.status === 'blocked' && existing.status !== 'blocked'
        if (newAction) beginNewRowAction(db, existing.id, now, inp.agent)
        const info = db.prepare(`UPDATE board_rows SET status = ?, updated_at = ? WHERE id = ? AND status IS NOT ?`)
          .run(inp.status, now, existing.id, inp.status)
        rowChanged = newAction || info.changes > 0
      }
      rowChanged = updateRowTextField(db, existing.id, 'note', inp.note, now) || rowChanged
      rowChanged = updateRowTextField(db, existing.id, 'next_step', inp.next_step, now) || rowChanged
      rowChanged = updateRowTextField(db, existing.id, 'impact', inp.impact, now) || rowChanged
      rowChanged = updateRowTextField(db, existing.id, 'next_after', inp.next_after, now) || rowChanged
      if (inp.action_owner !== undefined) {
        const info = db.prepare(`UPDATE board_rows SET action_owner = ?, updated_at = ? WHERE id = ? AND action_owner IS NOT ?`)
          .run(inp.action_owner, now, existing.id, inp.action_owner)
        rowChanged = info.changes > 0 || rowChanged
      }
      if (inp.options !== undefined) {
        const encoded = inp.options.length ? JSON.stringify(inp.options) : null
        const info = db.prepare(`UPDATE board_rows SET options = ?, updated_at = ? WHERE id = ? AND options IS NOT ?`)
          .run(encoded, now, existing.id, encoded)
        rowChanged = info.changes > 0 || rowChanged
      }
      rowChanged = updateRowTextField(db, existing.id, 'context', inp.context, now) || rowChanged
      rowChanged = setRowIssueLink(db, existing.id, inp.issue, now) || rowChanged
      rowChanged = setRowWaitsOn(db, existing.id, waits, now) || rowChanged
      if (inp.outcome !== undefined) rowChanged = setRowOutcome(db, existing.id, inp.outcome, now) || rowChanged
      if (priorWaits && waits) checkWaitsOn(db, boardId, priorWaits, new Map([[inp.label, waits]]))
      if (!newAction && rowChanged) incrementRowRevision(db, existing.id)
      const boardChanged = syncBoardStatus(db, boardId, inp.person) || rowChanged || metadataChanged
      if (boardChanged) bumpBoardRevision(db, boardId, now)
      return rowResult(db, boardId, existing.id)
    }
    const rowId = randomUUID()
    const pos = (db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM board_rows WHERE board_id = ?`).get(boardId) as { p: number }).p
    db.prepare(`
      INSERT INTO board_rows (
        id, board_id, label, status, note, next_step, action_owner, impact,
        next_after, options, context, outcome, outcome_at, created_at, updated_at,
        action_started_at, action_version, action_agent, action_agent_version, revision, history, position,
        issue_repo, issue_number, waits_on, person)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, 1, '[]', ?, ?, ?, ?, ?)`)
      .run(
        rowId,
        boardId,
        inp.label,
        inp.status ?? 'tracked',
        inp.note ?? '',
        inp.next_step ?? '',
        inp.action_owner ?? null,
        inp.impact ?? '',
        inp.next_after ?? '',
        inp.options?.length ? JSON.stringify(inp.options) : null,
        inp.context ?? '',
        inp.outcome?.trim() ?? '',
        inp.outcome?.trim() ? now : null,
        now,
        now,
        now,
        inp.agent,
        pos,
        issue?.repo ?? null,
        issue?.number ?? null,
        waitsOnColumn(waits),
        inp.person ?? null,
      )
    if (priorWaits && waits) checkWaitsOn(db, boardId, priorWaits, new Map([[inp.label, waits]]))
    syncBoardStatus(db, boardId, inp.person)
    if (before) bumpBoardRevision(db, boardId, now)
    return rowResult(db, boardId, rowId)
  })
  return run.immediate(input)
}

// After every agent write, a board's active/archived status follows its
// completeness: 100% (with countable rows) → archived immediately (the human's
// chosen lifecycle); anything less → active, which also resurrects an archived
// board the agent is still writing to (the "flickered to 100% mid-update" case).
// Shared project: only the plan's own person's write resurrects it. Anyone else's
// (`writer`, a `people.id`, null for the owner) is refused, and the caller's
// transaction rolls the whole write back.
function syncBoardStatus(db: Database.Database, boardId: string, writer: string | null | undefined): boolean {
  const rows = db.prepare(`SELECT status FROM board_rows WHERE board_id = ?`).all(boardId) as { status: RowStatus }[]
  const p = computeProgress(rows as BoardRow[])
  const complete = p.countable > 0 && p.fraction === 1
  const next = complete ? 'archived' : 'active'
  const current = db.prepare(`SELECT status, person FROM boards WHERE id = ?`).get(boardId) as { status: 'active' | 'archived'; person: string | null } | undefined
  if (!current || current.status === next) return false
  if (current.status === 'archived' && !samePerson(current.person, writer)) {
    const name = personName(db, current.person) ?? (current.person === null ? 'the owner' : 'another person')
    throw new NotYoursError(`This plan is archived. Ask ${name}.`, current.person)
  }
  db.prepare(`UPDATE boards SET status = ?, updated_at = ? WHERE id = ?`)
    .run(next, new Date().toISOString(), boardId)
  return true
}

// Find-or-create the board row and stamp the last writer. Shared by upsertBoard/updateBoardRow.
function ensureBoard(
  db: Database.Database,
  inp: {
    project: string; stream: string; agent: string; title: string
    repo?: string | null; issueRef?: number | null; headRepo?: string | null; repoRoot?: string | null
    session?: string | null
    person?: string | null
  },
  now: string,
): string {
  const board = findBoard(db, inp.project, inp.title)
  // #30's repo/issue_ref (and #157's head_repo) are restamped on every write,
  // exactly like stream and agent — the board follows whoever is writing to it
  // now. They belong on the `boards` row and nowhere near board_rows, whose
  // annotation column is the human's and must survive every re-upsert untouched.
  // #324's repo_root follows the writer too, but only when its session found
  // one: COALESCE keeps the stored folder through a write that detected none.
  // #306's session follows the writer the same way (null keeps, '' clears), but
  // a change of writer alone is not content: it moves neither updated_at nor,
  // in the callers, the board revision, so a sibling's board_version stays good.
  const session = inp.session === '' ? null : inp.session ?? undefined
  if (board) {
    // shared project: another person's write adds steps; it does not restamp the plan
    if (!samePerson(board.person, inp.person)) return board.id
    db.prepare(`UPDATE boards
                   SET stream = ?, agent = ?, repo = ?, issue_ref = ?, head_repo = ?, repo_root = COALESCE(?, repo_root),
                       session = CASE WHEN ? THEN ? ELSE session END,
                       updated_at = CASE
                         WHEN stream IS NOT ? OR agent IS NOT ? OR repo IS NOT ? OR issue_ref IS NOT ? OR head_repo IS NOT ?
                           OR repo_root IS NOT COALESCE(?, repo_root)
                         THEN ? ELSE updated_at END
                 WHERE id = ?`)
      .run(
        inp.stream,
        inp.agent,
        inp.repo ?? null,
        inp.issueRef ?? null,
        inp.headRepo ?? null,
        inp.repoRoot ?? null,
        session === undefined ? 0 : 1,
        session ?? null,
        inp.stream,
        inp.agent,
        inp.repo ?? null,
        inp.issueRef ?? null,
        inp.headRepo ?? null,
        inp.repoRoot ?? null,
        now,
        board.id,
      )
    return board.id
  }
  const boardId = randomUUID()
  db.prepare(`INSERT INTO boards (id, project, stream, agent, title, repo, issue_ref, head_repo, repo_root, session, person, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`)
    .run(boardId, inp.project, inp.stream, inp.agent, inp.title, inp.repo ?? null, inp.issueRef ?? null, inp.headRepo ?? null, inp.repoRoot ?? null, session ?? null, inp.person ?? null, now, now)
  return boardId
}

// Issue #324: whether a write moves the plan's repository folder. A write that
// detected none never does (ensureBoard keeps the stored one).
function rootChanged(before: Board, repoRoot: string | null | undefined): boolean {
  return repoRoot != null && before.repo_root !== repoRoot
}

/** The owner (person null) may archive any plan; anyone else only a plan of their own. */
export function archiveBoard(db: Database.Database, boardId: string, expectedRevision: number, person: string | null = null): boolean {
  if (person !== null) {
    const plan = db.prepare(`SELECT person FROM boards WHERE id = ?`).get(boardId) as { person: string | null } | undefined
    if (plan && plan.person !== person) throw notYours(db, plan.person, 'plan')
  }
  const info = db.prepare(`UPDATE boards
                              SET status = 'archived', revision = revision + 1, updated_at = ?
                            WHERE id = ? AND revision = ?`)
    .run(new Date().toISOString(), boardId, expectedRevision)
  return info.changes > 0
}

export function unarchiveBoard(db: Database.Database, boardId: string, expectedRevision: number): boolean {
  const info = db.prepare(`UPDATE boards
                              SET status = 'active', revision = revision + 1, updated_at = ?
                            WHERE id = ? AND revision = ?`)
    .run(new Date().toISOString(), boardId, expectedRevision)
  return info.changes > 0
}

// New text resets delivery IN THE SAME STATEMENT that writes it (the replyItem
// invariant, for rows). Split them and a re-annotation of an already-delivered
// row inherits the old stamp and is never handed to anyone.
export function annotateBoardRow(
  db: Database.Database,
  rowId: string,
  text: string,
  kind: ResponseKind = 'answer',
  expectedRevision?: number,
  expectedBoardRevision?: number,
  /** shared project: who writes the answer, a `people.id`; null or omitted is the owner. Throws NotYoursError on another person's approval */
  by: string | null = null,
): boolean {
  const now = new Date().toISOString()
  const annotation = text.trim()
  const answerKind = annotation ? kind : null
  const run = db.transaction((): boolean => {
    requireRowAsker(db, rowId, by)
    // An answer ends a pin (#247) exactly where clear_row_pin_when_ask_ends
    // would; a cleared note answers nothing and leaves it.
    const row = db.prepare(`UPDATE board_rows
                               SET annotation = ?, annotation_kind = ?, annotated_at = ?, annotation_by = ?,
                                   annotation_seen_at = NULL, annotation_seen_by = NULL,
                                   snoozed_until = NULL,
                                   pinned_at = CASE WHEN ? IS NOT NULL THEN NULL ELSE pinned_at END,
                                   updated_at = ?, revision = revision + 1
                             WHERE id = ? AND (? IS NULL OR revision = ?)
                               AND EXISTS (
                                 SELECT 1 FROM boards b
                                  WHERE b.id = board_rows.board_id
                                    AND b.status = 'active'
                                    AND (? IS NULL OR b.revision = ?))
                             RETURNING board_id`)
      .get(
        annotation,
        answerKind,
        now,
        answerKind === null ? null : by,
        answerKind,
        now,
        rowId,
        expectedRevision ?? null,
        expectedRevision ?? null,
        expectedBoardRevision ?? null,
        expectedBoardRevision ?? null,
      ) as { board_id: string } | undefined
    if (!row) return false
    bumpBoardRevision(db, row.board_id, now)
    return true
  })
  return run.immediate()
}

export function snoozeBoardRow(
  db: Database.Database,
  rowId: string,
  until: string | null,
  expectedRevision?: number,
  expectedBoardRevision?: number,
): boolean {
  const now = new Date().toISOString()
  const run = db.transaction((): boolean => {
    // Unanswered means empty-or-NULL, as in listUnansweredBoardRows and
    // attention.js: annotateBoardRow stores a cleared note as '' (#160).
    // A snooze with a time replaces a pin (#247); waking (null) leaves one alone.
    const row = db.prepare(`UPDATE board_rows
                               SET snoozed_until = ?,
                                   pinned_at = CASE WHEN ? IS NOT NULL THEN NULL ELSE pinned_at END,
                                   updated_at = ?, revision = revision + 1
                             WHERE id = ? AND status = 'blocked'
                               AND (? IS NULL OR revision = ?)
                               AND COALESCE(annotation, '') = '' AND annotation_kind IS NULL
                               AND handled_at IS NULL
                               AND EXISTS (
                                 SELECT 1 FROM boards b
                                  WHERE b.id = board_rows.board_id
                                    AND b.status = 'active'
                                    AND (? IS NULL OR b.revision = ?))
                             RETURNING board_id`)
      .get(
        until,
        until,
        now,
        rowId,
        expectedRevision ?? null,
        expectedRevision ?? null,
        expectedBoardRevision ?? null,
        expectedBoardRevision ?? null,
      ) as { board_id: string } | undefined
    if (!row) return false
    bumpBoardRevision(db, row.board_id, now)
    return true
  })
  return run.immediate()
}

// Issue #217 — the row twin of stopItemWatch, pinned like every human row action
// to the row AND board revisions the human was looking at, so a stale click can
// never stop a newer ask that reused this stable row id. Unlike snooze it bumps
// neither revision nor updated_at: it changes nothing an agent writes, so an
// agent's board_get → board_upsert snapshot stays valid and a native
// notification is not re-announced. The one reset is a new action, by any
// writer (reset_row_action_watch_state). `defer` (#247) also pins the row
// (stop for good) or snoozes it to the same time against the same revisions,
// exactly as pinBoardRow or snoozeBoardRow would, in the same transaction: the
// snooze half moves the revisions as any snooze does, the pin half moves none.
export function stopBoardRowWatch(
  db: Database.Database,
  rowId: string,
  until: string | null,
  expectedRevision: number,
  expectedBoardRevision: number,
  { defer = false }: StopWatchOptions = {},
): boolean {
  const stop = (): boolean => db.prepare(`UPDATE board_rows SET watch_stopped_at = @now, watch_stopped_until = @until
                            WHERE id = @id AND status = 'blocked' AND revision = @revision
                              AND COALESCE(annotation, '') = '' AND annotation_kind IS NULL
                              AND handled_at IS NULL
                              AND (watch_stopped_at IS NULL OR watch_stopped_until IS NOT NULL)
                              AND EXISTS (
                                SELECT 1 FROM boards b
                                 WHERE b.id = board_rows.board_id
                                   AND b.status = 'active'
                                   AND b.revision = @boardRevision)`)
    .run({ id: rowId, until, revision: expectedRevision, boardRevision: expectedBoardRevision, now: new Date().toISOString() })
    .changes > 0
  if (!defer) return stop()
  return stopAndDefer(db, stop, () => (until === null
    ? pinBoardRow(db, rowId, true, expectedRevision, expectedBoardRevision)
    : snoozeBoardRow(db, rowId, until, expectedRevision, expectedBoardRevision)))
}

// Issue #247 — the row twin of pinItem, pinned like every human row action to
// the row AND board revisions the human saw, so a stale click can never pin or
// unpin a newer ask that reused this stable row id. Like the #217 watch stop it
// bumps neither revision nor updated_at: a pin changes nothing an agent writes,
// so an agent's board_get → board_upsert snapshot stays valid and a native
// notification keyed by revision is not re-announced. A new action, an answer,
// a handled mark or a move out of blocked clears it (clear_row_pin_when_ask_ends).
export function pinBoardRow(
  db: Database.Database,
  rowId: string,
  pinned: boolean,
  expectedRevision: number,
  expectedBoardRevision: number,
): boolean {
  const pins = { id: rowId, revision: expectedRevision, boardRevision: expectedBoardRevision }
  const info = pinned
    ? db.prepare(`UPDATE board_rows SET pinned_at = COALESCE(pinned_at, @now), snoozed_until = NULL
                   WHERE id = @id AND status = 'blocked' AND revision = @revision
                     AND COALESCE(annotation, '') = '' AND annotation_kind IS NULL
                     AND handled_at IS NULL
                     AND EXISTS (
                       SELECT 1 FROM boards b
                        WHERE b.id = board_rows.board_id
                          AND b.status = 'active'
                          AND b.revision = @boardRevision)`)
      .run({ ...pins, now: new Date().toISOString() })
    : db.prepare(`UPDATE board_rows SET pinned_at = NULL
                   WHERE id = @id AND pinned_at IS NOT NULL AND revision = @revision
                     AND EXISTS (
                       SELECT 1 FROM boards b
                        WHERE b.id = board_rows.board_id
                          AND b.status = 'active'
                          AND b.revision = @boardRevision)`)
      .run(pins)
  return info.changes > 0
}

// ── issue #36: the human's "I did my part" mark ─────────────────────────────
//
// WHY IT IS NOT A STATUS. The task-shaped blockers that motivated #36 — "create
// the Paddle account", "register the Notion integration", "record the hero
// demo" — do not want words, they want DONE. Decision-shaped blockers now carry
// direct options and land as an annotation instead; this field remains the
// human's completion signal for TASKS. `status: 'done'` is the agent's assertion
// about the ROW and only agents may write it, so the human's half needs its own
// field. This is that field.
//
// THE INVARIANT: `upsertBoard` can never clear it, exactly like `annotation`.
// The prescribed agent flow is a full-table re-send, so "any write mentioning
// this row drops the mark" would erase the human's action on every routine
// refresh — the omitted-field-means-delete failure #42 had to fix at the root,
// wearing a different hat.
export function markRowHandled(
  db: Database.Database,
  rowId: string,
  expectedRevision?: number,
  expectedBoardRevision?: number,
  /** shared project: who did their part, a `people.id`; null or omitted is the owner. Throws NotYoursError on another person's approval */
  by: string | null = null,
): boolean {
  // New mark, new delivery — the same statement, for annotateBoardRow's reason:
  // split them and a re-mark on an already-delivered row inherits the old stamp
  // and reads "delivered" to the human before anyone has been told.
  const now = new Date().toISOString()
  const run = db.transaction((): boolean => {
    requireRowAsker(db, rowId, by)
    const row = db.prepare(`UPDATE board_rows
                 SET handled_at = ?, handled_by = ?, handled_seen_at = NULL, handled_seen_by = NULL,
                     snoozed_until = NULL, pinned_at = NULL, updated_at = ?, revision = revision + 1
               WHERE id = ? AND (? IS NULL OR revision = ?)
                 AND EXISTS (
                   SELECT 1 FROM boards b
                    WHERE b.id = board_rows.board_id
                      AND b.status = 'active'
                      AND (? IS NULL OR b.revision = ?))
               RETURNING board_id`)
      .get(
        now,
        by,
        now,
        rowId,
        expectedRevision ?? null,
        expectedRevision ?? null,
        expectedBoardRevision ?? null,
        expectedBoardRevision ?? null,
      ) as { board_id: string } | undefined
    if (!row) return false
    bumpBoardRevision(db, row.board_id, now)
    return true
  })
  return run.immediate()
}

// The undo, and the ONLY thing that can take the mark back. Guarded in the SAME
// statement it writes (replyItem's blank-guard precedent, not a read-then-write):
// the MCP server stamps delivery from its own OS process, so a check up here
// would be a TOCTOU window rather than a guard. `false` = an agent has already
// been handed the mark — un-marking cannot un-tell them, so refuse and let the
// caller say so out loud instead of pretending it worked.
//
// It does NOT require the mark to still be there: clearing an already-clear row
// reports success, so two tabs (or a double click) can never turn a harmless
// repeat into a "somebody picked this up" lie.
export function clearRowHandled(
  db: Database.Database,
  rowId: string,
  expectedRevision?: number,
  expectedBoardRevision?: number,
  /** shared project: who takes the mark back, a `people.id`; null or omitted is the owner. Throws NotYoursError on another person's approval */
  by: string | null = null,
): boolean {
  const now = new Date().toISOString()
  const run = db.transaction((): boolean => {
    requireRowAsker(db, rowId, by)
    const row = db.prepare(`UPDATE board_rows
                 SET handled_at = NULL, handled_by = NULL, handled_seen_at = NULL, handled_seen_by = NULL,
                     updated_at = ?, revision = revision + 1
               WHERE id = ? AND handled_seen_at IS NULL
                 AND (? IS NULL OR revision = ?)
                 AND EXISTS (
                   SELECT 1 FROM boards b
                    WHERE b.id = board_rows.board_id
                      AND b.status = 'active'
                      AND (? IS NULL OR b.revision = ?))
               RETURNING board_id`)
      .get(
        now,
        rowId,
        expectedRevision ?? null,
        expectedRevision ?? null,
        expectedBoardRevision ?? null,
        expectedBoardRevision ?? null,
      ) as { board_id: string } | undefined
    if (!row) return false
    bumpBoardRevision(db, row.board_id, now)
    return true
  })
  return run.immediate()
}

// markAnnotationDelivered's twin, same COALESCE (the stamp records the FIRST
// delivery and never moves, because its AGE is the evidence the human's card
// shows) and same version pin (the viewer can re-mark from another process
// between an agent's read and its stamp).
//
// Stricter in one place: `handled_at IS NOT NULL`. markAnnotationDelivered
// deliberately tolerates a NULL pin because real pre-`annotated_at` rows exist in
// the wild; this column has no legacy, so a NULL pin can only mean "you are
// stamping a row that carries no mark" and is refused.
export function markHandledDelivered(
  db: Database.Database,
  rowId: string,
  handledAt: string | null,
  by: string | null,
  version?: { row: number; board: number },
): boolean {
  const info = db
    .prepare(`UPDATE board_rows SET handled_seen_at = COALESCE(handled_seen_at, ?),
                                    handled_seen_by = COALESCE(handled_seen_by, ?)
               WHERE id = ? AND handled_at IS NOT NULL AND handled_at IS ?
                 AND (? IS NULL OR revision = ?)
                 AND (? IS NULL OR EXISTS (
                   SELECT 1 FROM boards b WHERE b.id = board_rows.board_id AND b.revision = ?))`)
    .run(new Date().toISOString(), by, rowId, handledAt,
      version?.row ?? null, version?.row ?? null, version?.board ?? null, version?.board ?? null)
  return info.changes > 0
}

// The ONE rule that decides when the human's mark dies: a NEW ask, and nothing
// else — a row that was NOT blocked and now is. Re-sending a row that is already
// blocked is not an acknowledgement (both board tool descriptions say so) and
// must therefore not reset anything, or every routine full-table refresh would
// quietly undo the human's action. Flipping the status is the acknowledgement;
// blocking it again afterwards is a fresh request, so it starts from nothing.
// The rows-shaped twin of markReplySeen, version-pinned for the same reason: the
// viewer writes annotations from its own OS process, so a SELECT-then-UPDATE
// would stamp text that no longer exists and bury the human's newest instruction
// forever. ONE statement, pinning the exact version the caller read.
//
// The return value means EXACTLY ONE THING: the text you read is still the text
// that is there, so it is safe to hand over. `false` = the human replaced it
// under you — drop it, and the newer text stays queued. It deliberately does NOT
// mean "you were the first reader": since rows became at-least-once (F1 below),
// a re-delivery is normal and must not be mistaken for a lost race.
//
// COALESCE, not a plain SET, is what keeps those two apart. The stamp records the
// FIRST delivery and never moves, because its age is what the human's chip shows
// ("delivered to claude-code 3h ago") — and that age is the evidence that an
// agent has had the answer for three hours and done nothing. Re-stamping every
// poll would make it read "delivered moments ago" forever and hide precisely the
// failure it exists to show.
//
// `IS`, not `=`: annotated_at is NULL on rows written before that column existed
// (real ones exist in the wild), and `annotated_at = NULL` is never true — a `=`
// pin would leave every legacy annotation unstampable, so it would never earn a
// "delivered to" attribution at all.
export function markAnnotationDelivered(
  db: Database.Database,
  rowId: string,
  annotatedAt: string | null,
  by: string | null,
  version?: { row: number; board: number },
): boolean {
  const info = db
    .prepare(`UPDATE board_rows SET annotation_seen_at = COALESCE(annotation_seen_at, ?),
                                    annotation_seen_by = COALESCE(annotation_seen_by, ?)
               WHERE id = ? AND annotated_at IS ?
                 AND (? IS NULL OR revision = ?)
                 AND (? IS NULL OR EXISTS (
                   SELECT 1 FROM boards b WHERE b.id = board_rows.board_id AND b.revision = ?))`)
    .run(new Date().toISOString(), by, rowId, annotatedAt,
      version?.row ?? null, version?.row ?? null, version?.board ?? null, version?.board ?? null)
  return info.changes > 0
}

// DECORATION since issue #37: "when did an agent last read this board" is a
// legitimate fact and the annotation-delivery migration's only input (dropping
// the column would make that backfill unreplayable), so it stays and keeps being
// written — but it no longer marks anything seen. Nothing outside store.ts has
// ever CONSUMED it; it is merely carried along in the board payload.
export function markBoardRead(db: Database.Database, boardId: string): void {
  db.prepare(`UPDATE boards SET last_read_at = ? WHERE id = ?`).run(new Date().toISOString(), boardId)
}

// ── issue #37: the delivery queue for what the human said on a board row ────
//
// The human's per-row note used to be reachable only by an agent independently
// choosing to call board_get — guidance in a document, not a delivery mechanism.
// This is what `pending()` adds to its payload, project-scoped exactly as items
// are, so every agent already polling picks them up with no new discipline.
//
// It carries BOTH shapes the human can answer a row in (issue #36): the
// `annotation` (words) and the `handled_at` mark (they went and DID it). A mark
// the agent cannot see is the same dead end as an undeliverable note, so the two
// ride the same queue and the same at-least-once rule below.
//
// ACTIVE boards only, matching board_get (getBoard returns undefined for an
// archived board). syncBoardStatus auto-archives a board the moment it hits 100%,
// so an annotation on a completed board stays where the human left it rather than
// being re-delivered out of context.
//
// GATED ON THE ACKNOWLEDGEMENT, NOT ON THE DELIVERY STAMP — this is F1, and it is
// what makes rows AT-LEAST-ONCE like items instead of at-most-once. `listPending`
// keeps returning an answered question until the agent `resolve`s it; gating rows
// on `annotation_seen_at` instead meant the human's note went to exactly ONE poll
// from ONE session. This repo fans out subagents constantly, so a sibling's
// incidental poll silently ate the answer, the session that RAISED the row never
// received it, and the human's screen then read "delivered to claude-code" — the
// one signal that tells them to stop chasing it. The same window opened on a
// crash or client timeout between the stamp and the response.
//
// So: a row is pending while it is UNACKNOWLEDGED — some part of what the human
// left has not been handed over, OR it is still `blocked`. `blocked` is exactly the state the human is
// still looking at (public/attention.js keeps an annotated blocked row on screen
// in the awaiting-pickup foot until an agent flips it), so the agent's queue and
// the human's screen now go quiet on the SAME event. One rule, both surfaces.
//
// The two halves are deliberate, not a special case:
//   · blocked   → the human is waiting on you. Re-delivered until you flip the
//                 status with board_row, which IS the acknowledgement. An agent
//                 that acted without flipping keeps being told — and so does the
//                 human, who still sees the row. Neither is silently dropped.
//   · anything  → nothing to acknowledge; the note is an aside, not an answer.
//     else        Handed over once, then it stays put. Without this half a
//                 months-old aside on a live board would be a permanent firehose.
// The payload carries the delivery stamp so a re-delivery is self-labelling: an
// agent polling every few seconds can tell "new to me" from "I already have this".
export interface PendingRow {
  board_id: string
  board_title: string
  board_revision: number
  project: string
  stream: string
  agent: string
  row_id: string
  label: string
  status: RowStatus
  note: string
  next_step: string
  action_owner: ActionOwner | null
  impact: string
  next_after: string
  options: QuestionOption[] | null
  context: string
  // NULLABLE since #36: a row can reach this queue carrying only the human's
  // `handled_at` mark and no words at all. An agent that keys on `annotation`
  // being a string would then silently skip the very thing it is being told.
  annotation: string | null
  annotation_kind: ResponseKind | null
  annotated_at: string | null
  annotation_seen_at: string | null
  annotation_seen_by: string | null
  handled_at: string | null
  handled_seen_at: string | null
  handled_seen_by: string | null
  snoozed_until: string | null
  pinned_at: string | null
  outcome: string
  outcome_at: string | null
  action_started_at: string
  action_version: number
  revision: number
  updated_at: string
  // shared project — whose step this is and who answered it (NULL is the owner); the core
  // reads them to name the people and does not hand them to the agent
  person: string | null
  annotation_by: string | null
  handled_by: string | null
}

export function getActiveBoardRow(db: Database.Database, rowId: string): BoardRow | undefined {
  const row = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows
    WHERE id = ? AND EXISTS (
      SELECT 1 FROM boards WHERE boards.id = board_rows.board_id AND boards.status = 'active'
    )`).get(rowId) as BoardRowRecord | undefined
  return row ? withUnseen([row])[0] : undefined
}

// #634: one row of any plan, active or archived, with its plan, as listBoards reads both: every plan
// the remote entry's routes show (GET /api/boards and /api/boards/archived). The remote entry's file
// route reads the row's links against its plan, as the page does (src/remote-file.ts).
export function getBoardRowWithPlan(db: Database.Database, rowId: string): { row: BoardRow; board: Board } | undefined {
  // one snapshot, so the row and its plan agree
  return db.transaction((): { row: BoardRow; board: Board } | undefined => {
    const row = db.prepare(`SELECT board_id, ${ROW_COLUMNS} FROM board_rows WHERE id = ?`).get(rowId) as (BoardRowRecord & { board_id: string }) | undefined
    if (!row) return undefined
    const board = db.prepare(`SELECT * FROM boards WHERE id = ? AND status IN ('active', 'archived')`).get(row.board_id) as Board | undefined
    if (!board) return undefined
    const { board_id: _boardId, ...record } = row
    return { row: withUnseen([record])[0]!, board }
  })()
}

export function listUnansweredBoardRows(
  db: Database.Database,
  project: string,
  /** shared project: a `people.id`; null or omitted is the owner */
  opts: { person?: string | null } = {},
): Array<Pick<BoardRow, 'id' | 'action_version'>> {
  if (isReservedProject(project)) return []
  return db.prepare(`SELECT r.id, r.action_version
    FROM board_rows r JOIN boards b ON b.id = r.board_id
    WHERE b.project = ? AND b.status = 'active' AND r.status = 'blocked'
      AND COALESCE(r.annotation, '') = '' AND r.annotation_kind IS NULL
      AND r.handled_at IS NULL AND r.person IS ?`).all(project, opts.person ?? null) as Array<Pick<BoardRow, 'id' | 'action_version'>>
}

export function listPendingRows(
  db: Database.Database,
  project: string,
  /** shared project: a `people.id`; null or omitted is the owner */
  opts: { person?: string | null } = {},
): PendingRow[] {
  if (isReservedProject(project)) return []
  const now = new Date().toISOString()
  const rows = db
    .prepare(
      `SELECT b.id AS board_id, b.title AS board_title, b.revision AS board_revision,
              b.project AS project, b.stream AS stream, b.agent AS agent,
              r.id AS row_id, r.label AS label, r.status AS status, r.note AS note,
              r.next_step AS next_step, r.action_owner AS action_owner, r.impact AS impact,
              r.next_after AS next_after, r.options AS options, r.context AS context,
              r.annotation AS annotation, r.annotation_kind AS annotation_kind,
              r.annotated_at AS annotated_at,
              r.annotation_seen_at AS annotation_seen_at, r.annotation_seen_by AS annotation_seen_by,
              r.handled_at AS handled_at, r.handled_seen_at AS handled_seen_at,
              r.handled_seen_by AS handled_seen_by, r.snoozed_until AS snoozed_until,
              r.pinned_at AS pinned_at,
              r.outcome AS outcome, r.outcome_at AS outcome_at,
              r.action_started_at AS action_started_at, r.action_version AS action_version,
              r.revision AS revision,
              r.updated_at AS updated_at,
              r.person AS person, r.annotation_by AS annotation_by, r.handled_by AS handled_by
         FROM board_rows r JOIN boards b ON b.id = r.board_id
        WHERE b.project = ? AND b.status = 'active' AND r.person IS ?
          AND (r.snoozed_until > ?
               OR (r.pinned_at IS NOT NULL AND r.status = 'blocked')
               OR r.annotation_kind IS NOT NULL
               OR (r.annotation IS NOT NULL AND r.annotation <> '')
               OR r.handled_at IS NOT NULL)
          AND (r.snoozed_until > ?
               OR r.status = 'blocked'
               OR ((r.annotation_kind IS NOT NULL OR (r.annotation IS NOT NULL AND r.annotation <> ''))
                   AND r.annotation_seen_at IS NULL)
               OR (r.handled_at IS NOT NULL AND r.handled_seen_at IS NULL))
        ORDER BY b.updated_at DESC, r.position ASC`,
    )
    .all(project, opts.person ?? null, now, now) as Array<Omit<PendingRow, 'options'> & { options: string | null }>
  return rows.map((row) => ({ ...row, options: parseOptions(row.options) }))
}

export function computeProgress(rows: BoardRow[]): Progress {
  const counts = { done: 0, partial: 0, missing: 0, tracked: 0, na: 0, blocked: 0 }
  for (const r of rows) counts[r.status]++
  const total = rows.length
  const countable = total - counts.na
  const fraction = countable > 0 ? (counts.done + 0.5 * counts.partial) / countable : 0
  return { ...counts, total, countable, fraction }
}

export function listBoards(db: Database.Database, opts: { status?: 'active' | 'archived'; projects?: ProjectScope } = {}): BoardWithRows[] {
  const status = opts.status ?? 'active'
  const boards = db.prepare(`SELECT * FROM boards WHERE status = ?${scopeClause('project', opts.projects)} ORDER BY updated_at DESC`)
    .all(status, ...scopeParam(opts.projects)) as Board[]
  const rowStmt = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE board_id = ? ORDER BY position ASC`)
  return boards.map((b) => {
    const rows = withUnseen(rowStmt.all(b.id) as BoardRowRecord[])
    return { ...b, rows, progress: computeProgress(rows) }
  })
}

// Issue #373: the archived plans with these ids, each exactly as listBoards'
// archived list has it: every plan field, every row with all of its background
// and `progress`. What a plan lingering in the viewer's Plans tab is drawn from,
// so the poll need not read every archived plan for it. Ids that name no
// archived plan are left out. Read-only, so a deferred transaction suffices: it
// pins one snapshot, so a plan's fields, rows and progress always agree.
export function listArchivedPlans(db: Database.Database, ids: readonly string[], projects?: ProjectScope): BoardWithRows[] {
  return db.transaction((): BoardWithRows[] => {
    const boards = db.prepare(`SELECT * FROM boards WHERE status = 'archived'
      AND id IN (SELECT value FROM json_each(?))${scopeClause('project', projects)} ORDER BY updated_at DESC`).all(JSON.stringify(ids), ...scopeParam(projects)) as Board[]
    const rowStmt = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE board_id = ? ORDER BY position ASC`)
    return boards.map((b) => {
      const rows = withUnseen(rowStmt.all(b.id) as BoardRowRecord[])
      return { ...b, rows, progress: computeProgress(rows) }
    })
  })()
}

// Issue #287: the plans for the Electron dock watcher's 3-second poll. Of a plan,
// the shared predicate and the response watch read only its blocked rows, so
// this keeps listBoards' active plans that hold one, in its order, each narrowed
// to those rows; every plan field, `progress` over all its rows included, is
// listBoards' (test/reply-watch.test.ts pins that the dock derives the same
// results from either). It runs listBoards' plan statement, so ties keep its
// order, and never parses or serializes another row, which the default
// representation would cost in Electron main after every write.
export function listBoardsWithBlockedRows(db: Database.Database, projects?: ProjectScope): BoardWithRows[] {
  const boards = db.prepare(`SELECT * FROM boards WHERE status = ?${scopeClause('project', projects)} ORDER BY updated_at DESC`)
    .all('active', ...scopeParam(projects)) as Board[]
  const rowStmt = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows
    WHERE board_id = ? AND status = 'blocked' ORDER BY position ASC`)
  const statusStmt = db.prepare(`SELECT status FROM board_rows WHERE board_id = ?`)
  const out: BoardWithRows[] = []
  for (const b of boards) {
    const rows = withUnseen(rowStmt.all(b.id) as BoardRowRecord[])
    if (rows.length) out.push({ ...b, rows, progress: computeProgress(statusStmt.all(b.id) as BoardRow[]) })
  }
  return out
}

// Issue #299: what the viewer's poll carries of archived plans. The full list
// (/api/boards/archived: every row, with all of its background) is read only
// while a surface needs it. This keeps every archived plan, in listBoards'
// order, with every plan field and `progress` over all of its rows, but only
// the rows the poll's own surfaces read, each with only the fields they read:
//   - every row that links an issue, with its identity and content times:
//     Agent Inbox activity labels (public/issues.js) say "Done here" for the
//     issues archived plans name;
//   - each project's `outcomeLimit` newest outcome-bearing rows, and any tied
//     with the last, with their outcome, the stamps public/relay.js `stamp`
//     orders it by and what a Handoffs outcome card shows of its action
//     (note, next step, owner and options): the Dashboard's recent outcomes,
//     provable for any lens without an agent filter, and Handoffs' cards, the
//     same as the complete list draws them.
// `omitted` counts the outcome-bearing rows whose outcome a plan leaves out,
// with the newest Dashboard stamp among them, so every outcome count stays exact.
export interface ArchivedRowBrief {
  id: string
  label: string
  status: RowStatus
  issue_repo: string | null
  issue_number: number | null
  /** shared project: whose step this is (a `people.id`; null is the owner's); the page draws another person's paths as plain text */
  person: string | null
  created_at: string
  updated_at: string
}

export interface ArchivedOutcomeBrief extends ArchivedRowBrief {
  outcome: string
  outcome_at: string | null
  annotation_seen_at: string | null
  handled_seen_at: string | null
  annotated_at: string | null
  handled_at: string | null
  // what a Handoffs outcome card shows besides it (relaySummaryText, actionOwnerLabel)
  note: string
  next_step: string
  action_owner: ActionOwner | null
  options: QuestionOption[] | null
}

export interface ArchivedPlanBrief extends Board {
  rows: Array<ArchivedRowBrief | ArchivedOutcomeBrief>
  progress: Progress
  omitted: {
    /** outcome-bearing rows whose outcome `rows` leaves out */
    outcomes: number
    /** the newest Dashboard stamp among them; null when none */
    latest: string | null
  }
}

export interface ArchivedSummary {
  plans: ArchivedPlanBrief[]
}

// The instant public/relay.js `stamp` orders a row's outcome by: the first of
// these a row has (rows carry no reply stamps). A row with none of them falls
// back to its plan's updated_at, so an omitted outcome always has a bound.
const ROW_OUTCOME_STAMP = `COALESCE(r.outcome_at, r.annotation_seen_at, r.handled_seen_at, r.annotated_at,
  r.handled_at, r.updated_at, r.created_at, b.updated_at)`

// A carried row that is not one of its project's newest outcomes: its identity
// and content times, which is all issue activity reads.
function rowIdentity(row: ArchivedRowBrief): ArchivedRowBrief {
  const { id, label, status, issue_repo, issue_number, person, created_at, updated_at } = row
  return { id, label, status, issue_repo, issue_number, person, created_at, updated_at }
}

export function listArchivedSummary(db: Database.Database, outcomeLimit: number, projects?: ProjectScope): ArchivedSummary {
  // Read-only, so a deferred transaction suffices: it pins one snapshot across
  // every statement, so a plan's rows, progress and omissions always agree.
  return db.transaction((): ArchivedSummary => {
    // listBoards' plan statement, so ties keep its order
    const boards = db.prepare(`SELECT * FROM boards WHERE status = ?${scopeClause('project', projects)} ORDER BY updated_at DESC`)
      .all('archived', ...scopeParam(projects)) as Board[]
    const rows = db.prepare(`SELECT r.board_id AS board_id, r.id AS id, r.status AS status, b.project AS project,
        r.issue_number IS NOT NULL AS linked, r.outcome <> '' AS has_outcome, ${ROW_OUTCOME_STAMP} AS stamp_at
      FROM board_rows r JOIN boards b ON b.id = r.board_id
      WHERE b.status = 'archived'${scopeClause('b.project', projects)}`).all(...scopeParam(projects)) as Array<{
      board_id: string
      id: string
      status: RowStatus
      project: string
      linked: number
      has_outcome: number
      stamp_at: string
    }>
    const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
    // each project's newest outcomes, and any tied with the last
    const recent = new Set<string>()
    const outcomesByProject = new Map<string, typeof rows>()
    for (const row of rows) {
      if (!row.has_outcome) continue
      const outcomes = outcomesByProject.get(row.project) ?? []
      outcomes.push(row)
      outcomesByProject.set(row.project, outcomes)
    }
    for (const outcomes of outcomesByProject.values()) {
      outcomes.sort((a, b) => byName(b.stamp_at, a.stamp_at))
      const edge = outcomes[outcomeLimit - 1]?.stamp_at
      for (const [index, row] of outcomes.entries()) {
        if (index >= outcomeLimit && row.stamp_at !== edge) break
        recent.add(row.id)
      }
    }
    const carried = new Set([...rows.filter((row) => row.linked).map((row) => row.id), ...recent])
    const statuses = new Map<string, Array<{ status: RowStatus }>>()
    const omitted = new Map<string, ArchivedPlanBrief['omitted']>()
    for (const row of rows) {
      const own = statuses.get(row.board_id) ?? []
      own.push({ status: row.status })
      statuses.set(row.board_id, own)
      if (!row.has_outcome || recent.has(row.id)) continue
      const left = omitted.get(row.board_id) ?? { outcomes: 0, latest: null }
      left.outcomes += 1
      if (left.latest === null || row.stamp_at > left.latest) left.latest = row.stamp_at
      omitted.set(row.board_id, left)
    }
    const kept = new Map<string, ArchivedPlanBrief['rows']>()
    const brief = db.prepare(`SELECT board_id, id, label, status, issue_repo, issue_number, person, created_at, updated_at,
        outcome, outcome_at, annotation_seen_at, handled_seen_at, annotated_at, handled_at,
        note, next_step, action_owner, options
      FROM board_rows WHERE id IN (SELECT value FROM json_each(?))
      ORDER BY position ASC`).all(JSON.stringify([...carried])) as Array<
      Omit<ArchivedOutcomeBrief, 'options'> & { board_id: string; options: string | null }>
    for (const { board_id: boardId, options, ...row } of brief) {
      const own = kept.get(boardId) ?? []
      // options parsed as the complete list parses them (withUnseen)
      own.push(recent.has(row.id) ? { ...row, options: parseOptions(options) } : rowIdentity(row))
      kept.set(boardId, own)
    }
    return {
      plans: boards.map((b) => ({
        ...b,
        rows: kept.get(b.id) ?? [],
        progress: computeProgress((statuses.get(b.id) ?? []) as BoardRow[]),
        omitted: omitted.get(b.id) ?? { outcomes: 0, latest: null },
      })),
    }
  })()
}

// ── live activity: ephemeral presence, one row per session ──────────────────

export interface ActivityChild {
  name: string
  doing: string
  state?: string
}

export interface Activity {
  session: string
  project: string
  stream: string
  agent: string
  doing: string
  /** Most recent explicit non-idle claim (or legacy idle detail); display only. */
  last_doing: string
  detail: string
  children: ActivityChild[]
  idle: boolean
  started_at: string
  updated_at: string
  /** last REAL MCP call (issue #45). NULL until this session makes one. */
  last_call_at: string | null
  /** Issue #724 — until when the claim holds past its last call, because the last status call listed a running child. Present only while it holds. */
  claim_until?: string
  /** The Agent Inbox build the session's MCP server runs (issue #197). NULL when unknown. */
  server_version: string | null
  /** Where that server runs from: 'runtime' or 'checkout' (issue #197). NULL when unknown. */
  server_source: string | null
  /**
   * Issue #306 — MCP calls per minute, oldest first, the last one counting the
   * minute `calls_at` (minutes since the epoch). At most 30, with no leading
   * zeros; present only while `calls_at` is inside the 30-minute window.
   */
  calls?: number[]
  calls_at?: number
  /** Issue #411 — present, and true, only when this session's server delivers session messages. */
  receives_messages?: true
  /**
   * Issue #411 (channels) — present, and true, only when this session's Claude
   * Code was launched with a channel flag naming this server, so a message is
   * pushed into it at once. Evidence, not proof: Claude Code acknowledges nothing.
   */
  push_wake?: true
  /**
   * Issue #411 (PR 2) — present, and true, only while a Claude hook watch that
   * also wakes for session messages is armed for this session's Claude Code
   * process: an `m1:` lease on `host:<host_pid>` claimed within the last 30
   * minutes (the watch window is 29). Evidence, like `push_wake`.
   */
  wakes?: true
  /**
   * Issue #412 — present, and true, only while an Agent Inbox driver holds this
   * session's `driven:` lease, refreshed within the last 90 s: a message is
   * pushed into it as a new turn.
   */
  driven?: true
  /**
   * Issue #412 step 3 — with `driven`: the launch the driver runs, and, while
   * a turn runs, since when and whether it waits on an approval (the
   * composer's Queued states, §5.3). Served only while present.
   */
  driven_launch?: string
  driven_turn?: { state: 'turn' | 'approval'; since: string }
  /** Issue #466 — the host's hook stamps (turn started, turn ended, tool ran). Served only while set. */
  host_turn_at?: string
  host_idle_at?: string
  host_tool_at?: string
  /**
   * Issue #617 — where the session runs: the machine, its tmux session (desk) and pane, and
   * the Claude Code Remote Control id. Each is served only while set AND matching its pattern
   * (src/session-place.ts). The store checks nothing on write: the product's writer checks
   * before it writes, and `listActivity` checks again before it serves.
   */
  machine?: string
  desk?: string
  pane?: string
  remote_session?: string
  /**
   * Issue #705 — the host's own id for the session this row stands for, when one server
   * process serves several (opencode's `ai.opencode/sessionID`). Served only while set.
   */
  host_session?: string
}

export interface ActivityUpdate {
  session: string
  project: string
  stream: string
  agent: string
  doing: string
  detail?: string
  children?: ActivityChild[]
  idle?: boolean
  /**
   * Is this write SPEAKING FOR THE AGENT, or merely saying the session is here?
   *
   * Default `true` — CLAIMING — and that half is unchanged: `status({doing})`
   * asserts a claim and `status({done:true})` legitimately revokes one back to
   * `doing: 'open'`, so both must overwrite whatever was there.
   *
   * `false` — REGISTERING — is the presence path in src/mcp.ts, which runs on the
   * initialize handshake AND on an unconditional 2-second fallback. It refreshes
   * scope, `updated_at` and `ended_at` only; `doing`, `last_doing`, `detail`,
   * `children` and `idle` are left exactly as the agent last set them. Without
   * this, a
   * `status({doing})` made in a session's first two seconds was wiped by the
   * fallback two seconds later.
   */
  claim?: boolean
  /**
   * The Agent Inbox build this session's MCP server runs, and where it runs
   * from (issue #197). Written in either mode; a write that omits either keeps
   * the stored value, so only a caller that knows it can set it and none can
   * clear it.
   */
  server_version?: string
  server_source?: ServerSource
  /**
   * The process that started this session's MCP server and the server's own
   * pid (issue #253), which let a Claude Code hook find the servers of its own
   * session. Kept on omission, like the build fields.
   */
  host_pid?: number
  server_pid?: number
  /** Issue #411 — this server delivers session messages. Kept on omission. */
  receives_messages?: boolean
  /** Issue #411 (channels) — a message is pushed into this session. Kept on omission. */
  push_wake?: boolean
  /**
   * Issue #617 — the machine and tmux pane, which never change while the server runs.
   * Kept on omission, like the build. `desk` and `remote_session` are deliberately NOT
   * here: they can change or go away, so only setActivityPlace writes them.
   */
  machine?: string
  pane?: string
  /** Issue #705 — the host's session id, on a row for one session of a shared server. Kept on omission. */
  host_session?: string
}

// One statement for the `activity` presence row, plus (when this write is a
// real claim, not mere registration) a span transition — both inside the same
// transaction, so a crash between them can never leave a claim recorded in one
// table and not the other. See "── activity spans" below for the span rules.
const upsertActivityTxn = (db: Database.Database, a: ActivityUpdate): void => {
  const now = new Date().toISOString()
  const nowMs = Date.now()
  const holdUntil = a.claim === false || a.idle ? null : claimHoldUntil(db, a, nowMs)
  // One statement, two modes. Registration can create idle presence but can
  // neither replace a live claim nor write its historical caption.
  db.prepare(
    `INSERT INTO activity (session, project, stream, agent, doing, last_doing, detail, children, idle, claim_hold_until, started_at, updated_at, server_version, server_source, host_pid, server_pid, receives_messages, push_wake, machine, pane, host_session)
     VALUES (
       @session, @project, @stream, @agent, @doing,
       CASE WHEN @claim = 1 AND @idle = 0 AND @doing <> '' AND @doing <> 'open' THEN @doing ELSE '' END,
       @detail, @children, @idle, @hold_until, @now, @now, @server_version, @server_source, @host_pid, @server_pid, @receives_messages, @push_wake, @machine, @pane, @host_session
     )
     ON CONFLICT(session) DO UPDATE SET
       project = @project, stream = @stream, agent = @agent,
       doing    = CASE WHEN @claim = 1 THEN @doing ELSE doing END,
       last_doing = CASE
         WHEN @claim = 1 AND @idle = 0 AND @doing <> '' AND @doing <> 'open' THEN @doing
         ELSE last_doing
       END,
       detail   = CASE WHEN @claim = 1 THEN COALESCE(NULLIF(@detail, ''), detail) ELSE detail END,
       children = CASE WHEN @claim = 1 THEN COALESCE(@children, children) ELSE children END,
       idle     = CASE WHEN @claim = 1 THEN @idle ELSE idle END,
       claim_hold_until = CASE WHEN @claim = 1 THEN @hold_until ELSE claim_hold_until END,
       server_version = COALESCE(@server_version, server_version),
       server_source  = COALESCE(@server_source, server_source),
       host_pid   = COALESCE(@host_pid, host_pid),
       server_pid = COALESCE(@server_pid, server_pid),
       receives_messages = COALESCE(@receives_messages, receives_messages),
       push_wake = COALESCE(@push_wake, push_wake),
       machine = COALESCE(@machine, machine),
       pane = COALESCE(@pane, pane),
       host_session = COALESCE(@host_session, host_session),
       updated_at = @now, ended_at = NULL`,
  ).run({
    session: a.session,
    project: a.project,
    stream: a.stream,
    agent: a.agent,
    doing: a.doing,
    detail: a.detail ?? '',
    children: a.children ? JSON.stringify(a.children) : null,
    idle: a.idle ? 1 : 0,
    hold_until: holdUntil,
    claim: a.claim === false ? 0 : 1,
    server_version: a.server_version ?? null,
    server_source: a.server_source ?? null,
    host_pid: a.host_pid ?? null,
    server_pid: a.server_pid ?? null,
    receives_messages: a.receives_messages === undefined ? null : a.receives_messages ? 1 : 0,
    push_wake: a.push_wake === undefined ? null : a.push_wake ? 1 : 0,
    machine: a.machine ?? null,
    pane: a.pane ?? null,
    host_session: a.host_session ?? null,
    now,
  })
  // Registration (`claim: false`) never touches spans — it is not speaking for
  // the agent, so it must not open, extend or close one.
  if (a.claim !== false) {
    const isMeaningful = !a.idle && a.doing !== '' && a.doing !== 'open'
    transitionClaimSpan(db, {
      session: a.session,
      project: a.project,
      stream: a.stream,
      agent: a.agent,
      doing: a.doing,
      isMeaningful,
      holdUntil,
      nowIso: now,
      nowMs,
    })
  }
  // housekeeping: rows dead (ended or silent) for over a day serve no one
  const dayAgo = new Date(nowMs - 24 * 60 * 60000).toISOString()
  db.prepare(`DELETE FROM activity WHERE (ended_at IS NOT NULL AND ended_at < ?) OR updated_at < ?`).run(dayAgo, dayAgo)
  pruneActivitySpans(db, { nowMs })
}

export function upsertActivity(db: Database.Database, a: ActivityUpdate): void {
  db.transaction(() => upsertActivityTxn(db, a)).immediate()
}

/**
 * Shared project: every session of `project` that has not ended, however long it has been idle (no
 * staleness cutoff, unlike listActivity), with what main's check before a guest's agents go on needs:
 * the server's version, machine and pid, and when the row last moved. Read only by the loopback app.
 */
export function listOpenSessions(db: Database.Database, project: string): Array<{
  session: string; project: string; server_version: string | null; server_pid: number | null; machine: string | null; updated_at: string
}> {
  return db.prepare(`SELECT session, project, server_version, server_pid, machine, updated_at FROM activity
                      WHERE ended_at IS NULL AND project = ? ORDER BY session`).all(project) as ReturnType<typeof listOpenSessions>
}

export function endActivity(db: Database.Database, session: string): void {
  db.transaction(() => {
    const now = new Date().toISOString()
    const nowMs = Date.now()
    db.prepare(`UPDATE activity SET ended_at = ? WHERE session = ?`).run(now, session)
    closeOpenSpan(db, session, nowMs)
  })()
}

// Issue #617 — the two place values that can change or go away while a session runs: its tmux
// session name and its Remote Control id. One UPDATE that writes EXACTLY what it is given, nulls
// included (no COALESCE), so a renamed or closed tmux session is cleared at the next reading. A
// field that is undefined is left as stored: it is a read that failed, which says nothing. The
// UPDATE matches only a live row where a given value differs (`IS NOT` treats NULL as a value), so
// a reading equal to the stored place writes nothing, and a row that was swept and recreated with
// nulls gets its place back from the same reading. It names no other column: never `updated_at`
// (liveness), `last_call_at`, a claim or a span, so a place re-read can neither keep a session
// listed nor revive a cold claim (#45). Returns whether it changed the row.
//
// Issue #704 — `pane` is the one place value that never changes while a server runs, so the
// presence upsert keeps it. It can be given here too, for a host whose server cannot own its
// pane (opencode's shared service): null clears one a row got before the host was known.
export function setActivityPlace(db: Database.Database, session: string, place: { desk?: string | null; remote_session?: string | null; pane?: string | null }): boolean {
  const setDesk = place.desk !== undefined ? 1 : 0
  const setRemote = place.remote_session !== undefined ? 1 : 0
  const setPane = place.pane !== undefined ? 1 : 0
  if (!setDesk && !setRemote && !setPane) return false
  return db.prepare(
    `UPDATE activity SET
       desk = CASE WHEN @set_desk = 1 THEN @desk ELSE desk END,
       remote_session = CASE WHEN @set_remote = 1 THEN @remote_session ELSE remote_session END,
       pane = CASE WHEN @set_pane = 1 THEN @pane ELSE pane END
     WHERE session = @session AND ended_at IS NULL
       AND ((@set_desk = 1 AND desk IS NOT @desk) OR (@set_remote = 1 AND remote_session IS NOT @remote_session)
         OR (@set_pane = 1 AND pane IS NOT @pane))`,
  ).run({
    session, set_desk: setDesk, set_remote: setRemote, set_pane: setPane,
    desk: place.desk ?? null, remote_session: place.remote_session ?? null, pane: place.pane ?? null,
  }).changes > 0
}

// heartbeat: keep a live session's row from going stale without changing it.
// LIVENESS ONLY (issue #45) — this is what the 5-minute timer in src/mcp.ts
// calls, and it must never touch `last_call_at`, or the two stamps collapse back
// into one and a `doing` claim becomes immortal again.
export function touchActivity(db: Database.Database, session: string): void {
  db.prepare(`UPDATE activity SET updated_at = ? WHERE session = ? AND ended_at IS NULL`).run(new Date().toISOString(), session)
}

// ── issue #45: how long a `doing` claim outlives its last real MCP call ──────
//
// 30 minutes, and the number is a floor on "silent but genuinely working", not a
// guess at "idle". An agent can work for a long stretch without touching this
// server at all — a 10-minute test run, a build, a heads-down edit loop — and a
// claim killed under a session that is still working is a new lie, so the
// threshold is deliberately generous: 6x the heartbeat interval, comfortably past
// the longest single Bash timeout, and past any fan-out gap (a subagent's calls
// are served by the parent CLI's process, so siblings bump this same row). What
// it buys is a bound: the claim can be wrong for half an hour instead of days,
// and any `status({doing})` re-asserts it instantly.
export const CLAIM_COLD_MS = 30 * 60000

const claimCutoff = (nowMs: number): string => new Date(nowMs - CLAIM_COLD_MS).toISOString()

// ── issue #724: a claim that lists a running child is waiting, not idle ──────
//
// A coordinator that fans out to subagents or CI then waits makes no call of its
// own for as long as they run, so the 30-minute cutoff cleared a claim whose
// listed children were still working. A `status` call whose resulting children
// include a running one holds the claim until this long after that call; the
// session ending, `done`, or a later status call listing none ends the hold at
// once, and the normal cutoff applies from then on.
export const CLAIM_HOLD_MS = 3 * 60 * 60000

// `state` is free text the agent chooses; only these read as over. No state, or
// any other word (running, in progress, waiting), is a child still working.
const CHILD_OVER = /^(done|finished|complete|completed|failed|failure|error|errored|stopped|cancelled|canceled|killed|aborted|exited|ended|succeeded|success|merged|passed|shipped|resolved|closed|skipped)\b/i

export function childIsRunning(child: ActivityChild): boolean {
  return !CHILD_OVER.test((child.state ?? '').trim())
}

function claimHoldUntil(db: Database.Database, a: ActivityUpdate, nowMs: number): string | null {
  const children = a.children ?? parseChildren(
    (db.prepare(`SELECT children FROM activity WHERE session = ? AND ended_at IS NULL`).pluck().get(a.session) as string | null | undefined) ?? null)
  return children.some(childIsRunning) ? new Date(nowMs + CLAIM_HOLD_MS).toISOString() : null
}

function parseChildren(text: string | null): ActivityChild[] {
  try { return text ? (JSON.parse(text) as ActivityChild[]) : [] } catch { return [] }
}

// A claim has lapsed when its last real call is past the cutoff and no hold
// (#724) reaches now. Binds @cold and @now.
const LAPSED = `(COALESCE(last_call_at, started_at) < @cold AND COALESCE(claim_hold_until, '') < @now)`

// How long a presence row outlives its last liveness tick (5 minutes apart):
// past this, its server crashed rather than went quiet.
const PRESENCE_STALE_MINUTES = 15

// A REAL tool call: proof the agent is doing something, not just running.
//
// It writes both stamps, and it is also where a claim that already went cold is
// CLEARED rather than renewed. That half is not optional: decaying only on read
// would let any later poll re-list a two-day-old `doing` as live work, which is
// exactly the observed failure — the stale rows belonged to CLIs that were still
// calling. Expressed as one conditional UPDATE (never SELECT-then-UPDATE) so the
// clear and the stamp cannot be split. `last_doing` deliberately stays out of
// this UPDATE: it is a historical caption, never a current claim.
//
// Issue #306: it is also the ONLY writer of the call trace, so the trace counts
// work and never liveness. It reads the stored buckets before it writes, so the
// transaction is .immediate(): the write lock is held from the read on.
export function recordActivityCall(db: Database.Database, session: string): void {
  db.transaction(() => {
    const now = new Date().toISOString()
    const nowMs = Date.now()
    const cold = claimCutoff(nowMs)
    const prior = db.prepare(`SELECT call_minute, call_counts FROM activity WHERE session = ? AND ended_at IS NULL`)
      .get(session) as { call_minute: number | null; call_counts: string | null } | undefined
    const trace = countCall(prior?.call_minute ?? null, prior?.call_counts ?? null, Math.floor(nowMs / 60000))
    db.prepare(
      `UPDATE activity SET
         doing    = CASE WHEN ${LAPSED} THEN 'open' ELSE doing END,
         detail   = CASE WHEN ${LAPSED} THEN ''     ELSE detail END,
         children = CASE WHEN ${LAPSED} THEN NULL   ELSE children END,
         idle     = CASE WHEN ${LAPSED} THEN 1      ELSE idle END,
         claim_hold_until = CASE WHEN ${LAPSED} THEN NULL ELSE claim_hold_until END,
         last_call_at = @now,
         call_minute = @minute, call_counts = @counts,
         updated_at = @now
       WHERE session = @session AND ended_at IS NULL`,
    ).run({ session, now, cold, ...trace })
    // Mirror the same warm/cold split onto the open span, if any: still warm or
    // held (#744) just proves continued work (bump last_active_at to now); already
    // cold closes it at the exact cap it went stale at — never extended to now, or
    // a routine poll after a long silence would overstate how long it ran.
    const open = openSpan(db, session)
    if (open) {
      if (spanIsStale(open, nowMs)) {
        db.prepare(`UPDATE activity_spans SET ended_at = ? WHERE id = ?`)
          .run(cappedSpanEnd(open, nowMs), open.id)
      } else {
        db.prepare(`UPDATE activity_spans SET last_active_at = ? WHERE id = ?`).run(now, open.id)
      }
    }
  }).immediate()
}

// ── issue #306: the call trace, 30 one-minute buckets on the activity row ────
//
// `call_counts` is the counts as comma-separated text, oldest first, and
// `call_minute` the minute (since the epoch) the LAST one counts. A write rolls
// the window forward to now: a gap appends that many empty minutes, at most 30
// are kept, and leading empty minutes are dropped, so the text stays short and
// never grows. A stored minute ahead of the clock (it was moved back) counts as
// now, as a draft's future stamp does (#279). A count saturates at 999, which
// bounds what /api/activity carries per session.
export const CALL_TRACE_MINUTES = 30
const CALL_COUNT_CAP = 999

function parseCallCounts(text: string | null): number[] | null {
  const parts = text ? text.split(',') : []
  if (!parts.length || parts.length > CALL_TRACE_MINUTES || !parts.every((part) => /^\d{1,3}$/.test(part))) return null
  return parts.map(Number)
}

function countCall(minute: number | null, text: string | null, now: number): { minute: number; counts: string } {
  let counts = parseCallCounts(text) ?? []
  const gap = minute === null ? CALL_TRACE_MINUTES : now - minute
  if (gap >= CALL_TRACE_MINUTES) counts = []
  else if (gap > 0) counts = [...counts, ...Array<number>(gap).fill(0)]
  if (!counts.length) counts.push(0)
  counts[counts.length - 1] = Math.min(CALL_COUNT_CAP, counts[counts.length - 1]! + 1)
  counts = counts.slice(-CALL_TRACE_MINUTES)
  return { minute: now, counts: counts.slice(counts.findIndex((count) => count > 0)).join(',') }
}

// #411: how long after its claim a message-capable hook watch counts as armed.
// The watch waits up to a day (AGENT_INBOX_WATCH_SECS, #580) and re-stamps its
// claim every 5 minutes (refreshHookWatch), so a live one stays inside this.
const WAKE_LEASE_MS = 30 * 60000

export function listActivity(db: Database.Database, opts: { staleMinutes?: number; projects?: ProjectScope } = {}): Activity[] {
  const now = Date.now()
  const cutoff = new Date(now - (opts.staleMinutes ?? PRESENCE_STALE_MINUTES) * 60000).toISOString()
  const cold = claimCutoff(now)
  const nowIso = new Date(now).toISOString()
  // #411: the lease a message-capable Claude hook watch holds for this
  // session's Claude Code process (`m1:` marks it; older hooks claim the same
  // key without it). #477: or a Copilot message watcher's lease for this
  // session. Each key is unique, so the joins add no row.
  const rows = db
    .prepare(`SELECT a.session, a.project, a.stream, a.agent, a.doing, a.last_doing, a.detail, a.children, a.idle, a.started_at, a.updated_at,
                     a.last_call_at, a.claim_hold_until, a.server_version, a.server_source, a.call_minute, a.call_counts, a.receives_messages, a.push_wake,
                     a.host_turn_at, a.host_idle_at, a.host_tool_at, a.machine, a.desk, a.pane, a.remote_session, a.host_session,
                     (w.claim_key IS NOT NULL OR c.claim_key IS NOT NULL) AS wakes, (d.claim_key IS NOT NULL) AS driven,
                     substr(d.token, 1, 36) AS driven_launch, t.token AS turn_token, t.claimed_at AS turn_since
              FROM activity a
              LEFT JOIN hook_watch_claims w
                ON a.host_pid IS NOT NULL AND w.claim_key = 'host:' || a.host_pid
               AND substr(w.token, 1, 3) = 'm1:' AND w.claimed_at >= ?
              LEFT JOIN hook_watch_claims c
                ON c.claim_key = 'copilot-messages:' || a.session AND c.claimed_at >= ?
              LEFT JOIN hook_watch_claims d
                ON d.claim_key = 'driven:' || a.session AND d.claimed_at >= ?
              LEFT JOIN hook_watch_claims t
                ON d.claim_key IS NOT NULL AND t.claim_key = 'driver-turn:' || substr(d.token, 1, 36)
              WHERE a.ended_at IS NULL AND a.updated_at >= ?${scopeClause('a.project', opts.projects)}`)
    .all(new Date(now - WAKE_LEASE_MS).toISOString(), freshLeaseCutoff(now), freshLeaseCutoff(now), cutoff, ...scopeParam(opts.projects)) as Array<Omit<Activity, 'children' | 'idle' | 'receives_messages' | 'push_wake' | 'wakes' | 'driven' | 'driven_launch' | 'driven_turn' | 'host_turn_at' | 'host_idle_at' | 'host_tool_at' | 'machine' | 'desk' | 'pane' | 'remote_session' | 'host_session'> & {
      children: string | null; idle: number; claim_hold_until: string | null; call_minute: number | null; call_counts: string | null; receives_messages: number | null; push_wake: number | null
      host_turn_at: string | null; host_idle_at: string | null; host_tool_at: string | null
      machine: string | null; desk: string | null; pane: string | null; remote_session: string | null; host_session: string | null
      wakes: number; driven: number; driven_launch: string | null; turn_token: string | null; turn_since: string | null
    }>
  const nowMinute = Math.floor(now / 60000)
  // The row is kept whatever happens here — the session really is present, and
  // public/attention.js classifies an item as "waiting" iff its session id is in
  // this list, so dropping the row would silently downgrade a live blocker. Only
  // the CLAIM decays.
  const out = rows.map(({ claim_hold_until, call_minute, call_counts, receives_messages, push_wake, wakes, driven, driven_launch, turn_token, turn_since, host_turn_at, host_idle_at, host_tool_at, machine, desk, pane, remote_session, host_session, ...r }): Activity => {
    const held = claim_hold_until !== null && claim_hold_until > nowIso
    const live = held || (r.last_call_at ?? r.started_at) >= cold
    // #306: the trace is served only while its newest minute is in the window
    const calls = call_minute !== null && nowMinute - call_minute < CALL_TRACE_MINUTES ? parseCallCounts(call_counts) : null
    return {
      ...r,
      idle: live ? r.idle === 1 : true,
      doing: live ? r.doing : 'open',
      detail: live ? r.detail : '',
      children: live && r.children ? (JSON.parse(r.children) as ActivityChild[]) : [],
      ...(held ? { claim_until: claim_hold_until } : {}),
      ...(calls ? { calls, calls_at: call_minute! } : {}),
      ...(receives_messages === 1 ? { receives_messages: true as const } : {}),
      ...(host_turn_at ? { host_turn_at } : {}),
      ...(host_idle_at ? { host_idle_at } : {}),
      ...(host_tool_at ? { host_tool_at } : {}),
      // a stored value that fails its pattern is left out, as if it were null: the store checks nothing on write
      ...(machine && PLACE_NAME.test(machine) ? { machine } : {}),
      ...(desk && PLACE_NAME.test(desk) ? { desk } : {}),
      ...(pane && PLACE_PANE.test(pane) ? { pane } : {}),
      ...(remote_session && PLACE_REMOTE_SESSION.test(remote_session) ? { remote_session } : {}),
      ...(host_session ? { host_session } : {}),
      ...(push_wake === 1 ? { push_wake: true as const } : {}),
      ...(wakes === 1 ? { wakes: true as const } : {}),
      ...(driven === 1 ? { driven: true as const } : {}),
      ...(driven === 1 && driven_launch && LAUNCH_ID.test(driven_launch) ? { driven_launch } : {}),
      ...(driven === 1 && turn_token && turn_since && turn_token.startsWith(`${driven_launch}:`)
        ? { driven_turn: { state: turn_token.endsWith('|approval') ? 'approval' as const : 'turn' as const, since: turn_since } }
        : {}),
    }
  })
  // Working sessions first (longest-running first, as before). Everything else
  // sorts by how recently it actually did something, so the terminal somebody
  // left open on Tuesday sits at the bottom of the fold instead of the top.
  const lastActive = (a: Activity): string => a.last_call_at ?? a.started_at
  return out.sort((a, b) => {
    if (a.idle !== b.idle) return a.idle ? 1 : -1
    if (a.idle) return lastActive(a) < lastActive(b) ? 1 : lastActive(a) > lastActive(b) ? -1 : 0
    return a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : 0
  })
}

// ── issue #253: what a Claude Code hook may know about its own session ──────
//
// The hook and the session's stdio MCP server are both children of the Claude
// Code process, and the server records that parent as `host_pid`. These reads
// find a live session's servers by it: only rows still refreshed by their
// heartbeat and not ended, as in listActivity. Whether each server process is
// still running is the caller's check, not the store's.
export interface HostSession {
  session: string
  project: string
  /** what the session reports as (`claude-code`, `copilot`, or another client's own name) */
  agent: string
  server_pid: number | null
  /** when the session registered: the hooks pick the newest server that tracks requests (#612) */
  started_at: string
  /** 1 when the server tracks requests (#612); NULL on an older server's row */
  tracks_requests: number | null
}

export function listHostSessions(db: Database.Database, hostPid: number): HostSession[] {
  const cutoff = new Date(Date.now() - PRESENCE_STALE_MINUTES * 60000).toISOString()
  return db
    .prepare(`SELECT session, project, agent, server_pid, started_at, tracks_requests FROM activity
               WHERE host_pid = ? AND ended_at IS NULL AND updated_at >= ?
               ORDER BY started_at ASC, session ASC`)
    .all(hostPid, cutoff) as HostSession[]
}

// ── issue #466: what a session's host reports through its hooks ─────────────
//
// A hook linked to its session's servers (#253) stamps their presence rows:
// a turn started (`turn`), a turn ended (`idle`) or a tool ran (`tool`). One
// conditioned UPDATE, live rows only. It names no other column: never
// `updated_at` (liveness), `last_call_at`, the call trace or a claim, so host
// work can never revive a claim that went cold (#45). A tool stamp lands at
// most once per HOST_TOOL_STAMP_MS a row, which bounds the writes (and the
// viewer repaints) a busy session costs.
export const HOST_TOOL_STAMP_MS = 30_000
const HOST_COLUMN = { turn: 'host_turn_at', idle: 'host_idle_at', tool: 'host_tool_at' } as const

export function recordHostEvent(db: Database.Database, sessions: readonly string[], kind: keyof typeof HOST_COLUMN, nowMs = Date.now()): number {
  if (sessions.length === 0) return 0
  const column = HOST_COLUMN[kind]
  return db.prepare(`UPDATE activity SET ${column} = @now
                      WHERE session IN (SELECT value FROM json_each(@sessions)) AND ended_at IS NULL
                        AND (@tool = 0 OR host_tool_at IS NULL OR host_tool_at <= @throttle)`).run({
    now: new Date(nowMs).toISOString(),
    sessions: JSON.stringify(sessions),
    tool: kind === 'tool' ? 1 : 0,
    throttle: new Date(nowMs - HOST_TOOL_STAMP_MS).toISOString(),
  }).changes
}

// Issue #412 step 3 — the server pids of these sessions' presence rows that
// have not ended, for a resumed driver to tell which of its launch's earlier
// sessions are gone.
export function liveSessionServers(db: Database.Database, sessions: readonly string[]): Array<{ session: string; server_pid: number | null }> {
  if (sessions.length === 0) return []
  return db.prepare(`SELECT session, server_pid FROM activity
                      WHERE ended_at IS NULL AND session IN (SELECT value FROM json_each(?))
                      ORDER BY session ASC`).all(JSON.stringify(sessions)) as Array<{ session: string; server_pid: number | null }>
}

// Issue #477 — this session's server pid while its presence is live: not ended,
// and ticked within the staleness window, so a SIGKILLed server whose pid was
// reused still reads as gone. Undefined once it is not.
export function liveSessionServer(db: Database.Database, session: string): { server_pid: number | null } | undefined {
  const cutoff = new Date(Date.now() - PRESENCE_STALE_MINUTES * 60000).toISOString()
  return db.prepare(`SELECT server_pid FROM activity WHERE session = ? AND ended_at IS NULL AND updated_at >= ?`)
    .get(session, cutoff) as { server_pid: number | null } | undefined
}

// The open questions these MCP sessions raised, whatever project each was
// filed under, except a reserved one (#412): a driver files its approval
// alerts under the driven session's id, and no hook may wake on them.
export function listSessionQuestions(db: Database.Database, sessions: readonly string[]): Item[] {
  if (sessions.length === 0) return []
  const rows = db
    .prepare(`SELECT * FROM items
               WHERE status = 'open' AND kind = 'question'
                 AND session IN (SELECT value FROM json_each(?))
               ORDER BY created_at ASC`)
    .all(JSON.stringify(sessions)) as StoredItem[]
  return rows.filter((row) => !isReservedProject(row.project)).map(parseItem)
}

// The Claude hook's answer-watcher lease: one row per watched host (or harness
// session). A newer Stop's claim replaces the token, so the older watcher sees
// it has lost the lease at its next poll and exits. Release deletes only the
// caller's own token, so a watcher can never drop a newer watcher's lease.
// Leases a killed watcher left behind are pruned after a day.
export function claimHookWatch(db: Database.Database, key: string, token: string): void {
  const now = Date.now()
  db.transaction(() => {
    db.prepare(`DELETE FROM hook_watch_claims WHERE claimed_at < ?`).run(new Date(now - 24 * 60 * 60000).toISOString())
    db.prepare(`INSERT INTO hook_watch_claims (claim_key, token, claimed_at) VALUES (?, ?, ?)
                ON CONFLICT(claim_key) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at`)
      .run(key, token, new Date(now).toISOString())
  }).immediate()
}

// #580: a watcher that waits up to a day re-stamps its own lease every few
// minutes, so the Agents view's WAKE_LEASE_MS window keeps seeing it; a token
// that no longer holds the key (a newer Stop took it) changes nothing.
export function refreshHookWatch(db: Database.Database, key: string, token: string): boolean {
  return db.prepare(`UPDATE hook_watch_claims SET claimed_at = ? WHERE claim_key = ? AND token = ?`)
    .run(new Date().toISOString(), key, token).changes === 1
}

export function holdsHookWatch(db: Database.Database, key: string, token: string): boolean {
  return db.prepare(`SELECT 1 FROM hook_watch_claims WHERE claim_key = ? AND token = ?`).get(key, token) !== undefined
}

export function releaseHookWatch(db: Database.Database, key: string, token: string): void {
  db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ? AND token = ?`).run(key, token)
}

// Issue #477 — a Copilot CLI session's message watcher holds
// `copilot-messages:<session>`, one per MCP session. The first live copy keeps
// it and refreshes it every 30 s; a second copy is refused, and a killed
// watcher's lease goes stale after 90 s. One conditioned statement, so two
// launches cannot both take it.
const messageWatchKey = (session: string): string => `copilot-messages:${session}`

export function holdMessageWatch(db: Database.Database, session: string, token: string): boolean {
  const nowMs = Date.now()
  return db.prepare(`INSERT INTO hook_watch_claims (claim_key, token, claimed_at) VALUES (?, ?, ?)
                     ON CONFLICT(claim_key) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at
                     WHERE hook_watch_claims.token = excluded.token OR hook_watch_claims.claimed_at < ?`)
    .run(messageWatchKey(session), token, new Date(nowMs).toISOString(), freshLeaseCutoff(nowMs)).changes === 1
}

export function messageWatchRunning(db: Database.Database, session: string): boolean {
  return db.prepare(`SELECT 1 FROM hook_watch_claims WHERE claim_key = ? AND claimed_at >= ?`)
    .get(messageWatchKey(session), freshLeaseCutoff(Date.now())) !== undefined
}

export function releaseMessageWatch(db: Database.Database, session: string, token: string): void {
  releaseHookWatch(db, messageWatchKey(session), token)
}

// ── issue #412: the leases of a driver and the sessions it drives ───────────
//
// A driver (`agent-inbox-driver`) runs one agent child over ACP and holds, in
// hook_watch_claims (no snapshot reads it, so refreshes rebuild nothing):
// `driver:<pid>` for itself, `driven:<session>` for each MCP session it linked
// by ancestry, and reads `driver-stop:<launch id>`, the Stop the runtime CLI
// writes. Every token is `<launch id>:<driver pid>:<nonce>`, so a lease's
// identity is the launch. A lease is fresh for 90 s; the driver refreshes every
// 30 s. Design: docs/superpowers/specs/2026-10-31-driven-sessions-design.md
// §5.1, §6 and §7.
const DRIVER_LEASE_FRESH_MS = 90_000
const LAUNCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const LEASE_NONCE = /^[A-Za-z0-9_-]{1,64}$/

export interface DriverLease {
  launchId: string
  pid: number
  nonce: string
}

export type DriverSlotResult =
  | { ok: true }
  | { ok: false; running: Array<{ launch: string; pid: number }> }

function driverToken(lease: DriverLease): string {
  if (!LAUNCH_ID.test(lease.launchId)) throw new Error('launch id must be a lowercase UUID')
  if (!Number.isInteger(lease.pid) || lease.pid <= 0) throw new Error('driver pid must be a positive integer')
  if (!LEASE_NONCE.test(lease.nonce)) throw new Error('lease nonce must be 1-64 letters, digits, - or _')
  return `${lease.launchId}:${lease.pid}:${lease.nonce}`
}

function freshLeaseCutoff(nowMs: number): string {
  return new Date(nowMs - DRIVER_LEASE_FRESH_MS).toISOString()
}

// A driver's start: at most `max` drivers per host, counted from the fresh
// `driver:` leases inside this one .immediate() transaction, so two starts
// cannot both see a free slot. A refusal names the launches already running.
// Only Copilot is driven in #412, so every driver lease counts; per-host caps come with Claude (#421).
export function claimDriverSlot(db: Database.Database, lease: DriverLease, max: number): DriverSlotResult {
  const token = driverToken(lease)
  const nowMs = Date.now()
  return db.transaction((): DriverSlotResult => {
    db.prepare(`DELETE FROM hook_watch_claims WHERE claimed_at < ?`).run(new Date(nowMs - 24 * 60 * 60000).toISOString())
    const others = db.prepare(`SELECT token FROM hook_watch_claims
                                WHERE claim_key LIKE 'driver:%' AND claimed_at >= ? AND token <> ?
                                ORDER BY claimed_at ASC`)
      .pluck().all(freshLeaseCutoff(nowMs), token) as string[]
    if (others.length >= max) {
      return {
        ok: false,
        running: others.map((t) => {
          const [launch = '', pid = ''] = t.split(':')
          return { launch, pid: Number(pid) }
        }),
      }
    }
    db.prepare(`INSERT INTO hook_watch_claims (claim_key, token, claimed_at) VALUES (?, ?, ?)
                ON CONFLICT(claim_key) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at`)
      .run(`driver:${lease.pid}`, token, new Date(nowMs).toISOString())
    return { ok: true }
  }).immediate()
}

// The driver's 30-second refresh: its own `driver:` lease, plus exactly the
// given `driven:` sessions. A session another launch holds freshly is not
// taken; a session this driver held but no longer names is released. Returns
// whether the driver still holds its own lease (false: another process took the
// key, so it must stop) and the sessions it now holds.
export function holdDriverLeases(
  db: Database.Database,
  lease: DriverLease,
  sessions: readonly string[],
): { driver: boolean; held: string[] } {
  const token = driverToken(lease)
  const nowMs = Date.now()
  const now = new Date(nowMs).toISOString()
  return db.transaction(() => {
    const driver = db.prepare(`UPDATE hook_watch_claims SET claimed_at = ? WHERE claim_key = ? AND token = ?`)
      .run(now, `driver:${lease.pid}`, token).changes === 1
    const wanted = new Set(sessions)
    const mine = db.prepare(`SELECT claim_key FROM hook_watch_claims WHERE token = ? AND claim_key LIKE 'driven:%'`)
      .pluck().all(token) as string[]
    for (const key of mine) {
      if (!wanted.has(key.slice('driven:'.length))) {
        db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ? AND token = ?`).run(key, token)
      }
    }
    const held: string[] = []
    const take = db.prepare(`INSERT INTO hook_watch_claims (claim_key, token, claimed_at) VALUES (?, ?, ?)
                              ON CONFLICT(claim_key) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at
                              WHERE hook_watch_claims.token = excluded.token OR hook_watch_claims.claimed_at < ?`)
    for (const session of wanted) {
      if (take.run(`driven:${session}`, token, now, freshLeaseCutoff(nowMs)).changes === 1) held.push(session)
    }
    return { driver, held }
  }).immediate()
}

// Every lease this driver process holds, its turn state, and its launch's Stop
// and Interrupt requests. Compare-and-delete by token, so a newer driver's
// leases are never dropped.
export function releaseDriverLeases(db: Database.Database, lease: DriverLease): void {
  const token = driverToken(lease)
  db.prepare(`DELETE FROM hook_watch_claims WHERE token = ? OR claim_key IN (?, ?, ?, ?)
                 OR (claim_key = ? AND substr(token, 1, length(?)) = ?)`)
    .run(token, `driver-stop:${lease.launchId}`, `driver-interrupt:${lease.launchId}`, `driver-park:${lease.launchId}`,
      `driver-handoff:${lease.launchId}`, `driver-turn:${lease.launchId}`, `${token}|`, `${token}|`)
}

// Issue #412 step 3 (§5.3): whether the driver's turn runs, and whether it
// waits on an approval, for the composer's Queued states. One claim per launch,
// `driver-turn:<launch id>`, its time the turn's start; null ends it. Written
// only when the state changes; no snapshot reads hook_watch_claims.
export function markDriverTurn(db: Database.Database, lease: DriverLease, state: 'turn' | 'approval' | null, since?: string): void {
  const token = driverToken(lease)
  const key = `driver-turn:${lease.launchId}`
  if (state === null) {
    db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ? AND substr(token, 1, length(?)) = ?`).run(key, `${token}|`, `${token}|`)
    return
  }
  db.prepare(`INSERT INTO hook_watch_claims (claim_key, token, claimed_at) VALUES (?, ?, ?)
              ON CONFLICT(claim_key) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at`)
    .run(key, `${token}|${state}`, since ?? new Date().toISOString())
}

// Interrupt and send (§5.3): the page sends the message, then asks the
// running launch's driver to interrupt its turn; the driver takes the request
// once (takeLaunchInterrupt), cancels the turn and sends the message framed
// with the interrupt notice. The human's own capability, like Stop.
export function requestLaunchInterrupt(db: Database.Database, id: string): boolean {
  if (!LAUNCH_ID.test(id)) return false
  return db.transaction(() => {
    const running = db.prepare(`SELECT 1 FROM launches WHERE id = ? AND status = 'running' AND stop_requested_at IS NULL`).get(id) !== undefined
    if (running) claimHookWatch(db, `driver-interrupt:${id}`, 'interrupt')
    return running
  }).immediate()
}

export function takeLaunchInterrupt(db: Database.Database, launchId: string): boolean {
  return db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ?`).run(`driver-interrupt:${launchId}`).changes > 0
}

// Park now (§7): the human asks a running launch to park as the idle timeout
// would, keeping its session to resume. The driver takes the request once and
// parks at its next idle point: no turn running and no ask open.
export function requestLaunchPark(db: Database.Database, id: string): boolean {
  if (!LAUNCH_ID.test(id)) return false
  return db.transaction(() => {
    const running = db.prepare(`SELECT 1 FROM launches WHERE id = ? AND status = 'running' AND stop_requested_at IS NULL`).get(id) !== undefined
    if (running) claimHookWatch(db, `driver-park:${id}`, 'park')
    return running
  }).immediate()
}

export function takeLaunchPark(db: Database.Database, launchId: string): boolean {
  return db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ?`).run(`driver-park:${launchId}`).changes > 0
}

// Take over in Terminal (step 5, §3.5): the launch leaves Agent Inbox for a
// terminal `copilot --resume=<ACP session>`, so two writers never share the
// session. A running launch's driver is asked (a `driver-handoff:` request it
// takes once, set up and with its task sent): it cancels the turn, answers open
// approvals cancelled, closes Copilot and ends the launch `handed_off` with the
// session kept (handOffLaunch). A parked launch has no driver, so it is handed
// off here at once. A handed-off launch is ended: nothing resumes, pushes to or
// approves for it again. Polled by main, so the answer for one already handed
// off carries what its terminal needs.
export type LaunchHandOff =
  | { ok: true; state: 'requested' }
  | { ok: true; state: 'handed_off'; session: string; cwd: string; model: string | null; effort: string | null }
  | { ok: false; reason: 'unknown' | 'ended' | 'stopping' | 'lost' | 'no_session' }

export function handOffForTerminal(db: Database.Database, id: string): LaunchHandOff {
  if (!LAUNCH_ID.test(id)) return { ok: false, reason: 'unknown' }
  return db.transaction((): LaunchHandOff => {
    const row = db.prepare(`SELECT status, end_reason, stop_requested_at, acp_session FROM launches WHERE id = ?`).get(id) as
      { status: LaunchStatus; end_reason: string | null; stop_requested_at: string | null; acp_session: string | null } | undefined
    if (!row) return { ok: false, reason: 'unknown' }
    if (row.status === 'running') {
      if (row.stop_requested_at !== null) return { ok: false, reason: 'stopping' }
      if (!launchDriverAlive(db, id)) return { ok: false, reason: 'lost' }
      claimHookWatch(db, `driver-handoff:${id}`, 'handoff')
      return { ok: true, state: 'requested' }
    }
    if (row.status === 'parked') {
      const now = new Date().toISOString()
      // conditioned: still parked, with a session Copilot persisted, so a resume racing this cannot also take it
      const changed = db.prepare(`UPDATE launches SET status = 'ended', end_reason = 'handed_off', ended_at = ?, parked_at = NULL, park_reason = NULL,
                                         updated_at = ?, revision = revision + 1
                                   WHERE id = ? AND status = 'parked' AND acp_session IS NOT NULL`).run(now, now, id).changes === 1
      if (!changed) return { ok: false, reason: 'no_session' }
    } else if (row.end_reason === 'stopped') {
      // a stopped launch that could be resumed (full resume) can go to a terminal instead
      const now = new Date().toISOString()
      const changed = db.prepare(`UPDATE launches SET end_reason = 'handed_off', updated_at = ?, revision = revision + 1
                                   WHERE id = ? AND ${RESUMABLE_END}`).run(now, id).changes === 1
      if (!changed) return { ok: false, reason: row.acp_session ? 'ended' : 'no_session' }
    } else if (row.end_reason !== 'handed_off') {
      return { ok: false, reason: 'ended' }
    }
    const done = db.prepare(`SELECT acp_session, cwd, model, reasoning_effort FROM launches WHERE id = ? AND end_reason = 'handed_off'`).get(id) as
      { acp_session: string | null; cwd: string; model: string | null; reasoning_effort: string | null } | undefined
    if (!done?.acp_session) return { ok: false, reason: 'no_session' }
    return { ok: true, state: 'handed_off', session: done.acp_session, cwd: done.cwd, model: done.model, effort: done.reasoning_effort }
  }).immediate()
}

export function takeLaunchHandOff(db: Database.Database, launchId: string): boolean {
  return db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ?`).run(`driver-handoff:${launchId}`).changes > 0
}

// Main gave up waiting (a driver too old to know the request, or one still
// starting): the request goes, so a later driver of this launch never hands off unasked.
export function withdrawLaunchHandOff(db: Database.Database, id: string): boolean {
  if (!LAUNCH_ID.test(id)) return false
  return takeLaunchHandOff(db, id)
}

// Step 2's Stop, written by the runtime CLI (`driver-cli.js stop <launch id>`).
export function requestDriverStop(db: Database.Database, launchId: string): void {
  if (!LAUNCH_ID.test(launchId)) throw new Error('launch id must be a lowercase UUID')
  claimHookWatch(db, `driver-stop:${launchId}`, 'stop')
}

// Either Stop: step 2's lease, or step 3's `stop_requested_at` on the launch (requestLaunchStop).
export function driverStopRequested(db: Database.Database, launchId: string): boolean {
  return db.prepare(`SELECT 1 FROM hook_watch_claims WHERE claim_key = ?
                     UNION ALL SELECT 1 FROM launches WHERE id = ? AND stop_requested_at IS NOT NULL`)
    .get(`driver-stop:${launchId}`, launchId) !== undefined
}

// The hub's commit counter as this connection sees it: it moves when another
// connection commits, so a driver polls it once a second to learn the human sent
// a message, answered an ask, or asked it to stop (§2). A failing read is how the
// driver learns it cannot see the hub (fail closed, §7).
export function hubDataVersion(db: Database.Database): number {
  return db.pragma('data_version', { simple: true }) as number
}

// The human's answers a driver pings its sessions about (§5.3): open questions
// these sessions raised and blocked rows of plans they wrote, answered and not
// yet picked up. A reserved project is never included: approvals are answered on
// the driver's own terminal. The key moves with each new response, so one answer
// is pinged once.
export interface SessionAnswer {
  key: string
  title: string
}

export function listAnsweredSessionAsks(db: Database.Database, sessions: readonly string[]): SessionAnswer[] {
  if (sessions.length === 0) return []
  const list = JSON.stringify(sessions)
  const items = db.prepare(`SELECT id, response_revision, title, project FROM items
                             WHERE status = 'open' AND kind = 'question'
                               AND session IN (SELECT value FROM json_each(?))
                               AND (COALESCE(reply, '') <> '' OR reply_kind IS NOT NULL)
                               AND reply_seen_at IS NULL
                             ORDER BY replied_at ASC, id ASC`)
    .all(list) as Array<{ id: string; response_revision: number; title: string; project: string }>
  const rows = db.prepare(`SELECT r.id, r.revision, r.label, b.project FROM board_rows r JOIN boards b ON b.id = r.board_id
                            WHERE b.status = 'active' AND r.status = 'blocked'
                              AND b.session IN (SELECT value FROM json_each(?))
                              -- shared project: a session is woken only by asks of its own person; the plan's
                              -- session is its person's, so another person's step on it never wakes that session
                              AND r.person IS b.person
                              AND (((COALESCE(r.annotation, '') <> '' OR r.annotation_kind IS NOT NULL) AND r.annotation_seen_at IS NULL)
                                   OR (r.handled_at IS NOT NULL AND r.handled_seen_at IS NULL))
                            ORDER BY r.updated_at ASC, r.id ASC`)
    .all(list) as Array<{ id: string; revision: number; label: string; project: string }>
  return [
    ...items.filter((it) => !isReservedProject(it.project)).map((it) => ({ key: `item:${it.id}:${it.response_revision}`, title: it.title })),
    ...rows.filter((r) => !isReservedProject(r.project)).map((r) => ({ key: `row:${r.id}:${r.revision}`, title: r.label })),
  ]
}

// Whether a driver holds this MCP session's fresh `driven:` lease: its server
// is told "woken automatically" and hands out no watch contract (§5.3).
export function isDrivenSession(db: Database.Database, session: string): boolean {
  return db.prepare(`SELECT 1 FROM hook_watch_claims WHERE claim_key = ? AND claimed_at >= ?`)
    .get(`driven:${session}`, freshLeaseCutoff(Date.now())) !== undefined
}

// ── issue #412 step 3: launches ─────────────────────────────────────────────
//
// A launch is one session Agent Inbox started and drives: Electron main starts a
// detached driver (`driver-cli.js run <launch id> <hub db>`) with a spec on fd 3,
// and the DRIVER writes the row once it holds its slot, so a refused start
// leaves none. The row holds launch facts only: what the spec said, the status
// (running, parked or ended), why it ended, and the progress the driver reports
// (its child's process group and start, the native host, the MCP sessions it
// linked, the active time and tool calls it counted). No clock-derived state:
// whether a running launch's driver is alive comes from its `driver:` lease,
// read fresh (launchDriverAlive). /api/launches carries every column but the
// prompt, the process ids and the ACP session id; the prompt is served per
// launch. Design: docs/superpowers/specs/2026-10-31-driven-sessions-design.md §6
// and §7.
export type LaunchStatus = 'running' | 'parked' | 'ended'

export interface LaunchRecord {
  id: string
  host: string
  project: string
  stream: string
  cwd: string
  mode: string
  model: string | null
  reasoning_effort: string | null
  /** #479: null is no limit. */
  budget_active_ms: number | null
  budget_tool_calls: number | null
  prompt: string
  spec_version: number
  status: LaunchStatus
  end_reason: string | null
  created_at: string
  updated_at: string
  parked_at: string | null
  /** Why the launch was parked, when it was not for idling: a resume that could not load its session. */
  park_reason: string | null
  ended_at: string | null
  stop_requested_at: string | null
  acp_session: string | null
  /** The MCP sessions the launch's drivers linked by ancestry, in link order. */
  sessions: string[]
  driver_pid: number | null
  child_pgid: number | null
  child_started_at: string | null
  host_pid: number | null
  active_ms: number
  tool_calls: number
  revision: number
  /** #432: the checkout a launch's worktree was made from; null for a launch run in its folder. */
  checkout_root: string | null
  /** #432: the launch's worktree, equal to `cwd`; null for a launch run in its folder. */
  worktree_path: string | null
  branch: string | null
  base_sha: string | null
  /** The checkout's branch when the worktree was made, as a full ref; null on a detached HEAD. */
  base_ref: string | null
  worktree_removed_at: string | null
  worktree_summary: string | null
  /** #432 PR 5: why it ended before its session was ready, in plain words; null otherwise. */
  end_detail: string | null
  /** #586 phase 2: the Copilot chat this launch continues; null for a launch started fresh here. */
  chat_id: string | null
}

/** What /api/launches serves of a launch: no prompt, process ids or ACP session id. */
export type Launch = Omit<LaunchRecord, 'prompt' | 'driver_pid' | 'child_pgid' | 'child_started_at' | 'host_pid' | 'acp_session' | 'worktree_summary'> & {
  /** Whether a parked launch can load its ACP session again (it was prompted). */
  resumable: boolean
  /** #432 §6: the driver's last summary of its worktree, or null (none yet, or unreadable). */
  worktree_summary: Record<string, unknown> | null
}

// ended launches /api/launches carries, newest first; every running and parked one is carried,
// and so are up to as many ended ones whose worktree is kept (#432)
const RECENT_ENDED_LAUNCHES = 50
const LAUNCH_RETENTION_MS = 30 * 24 * 60 * 60000

function parseLaunch(row: Omit<LaunchRecord, 'sessions'> & { sessions: string | null }): LaunchRecord {
  let sessions: string[] = []
  try {
    const parsed: unknown = row.sessions === null ? [] : JSON.parse(row.sessions)
    if (Array.isArray(parsed)) sessions = parsed.filter((s): s is string => typeof s === 'string')
  } catch { /* unreadable: none */ }
  return { ...row, sessions }
}

export function launchView(record: LaunchRecord): Launch {
  const { prompt: _prompt, driver_pid: _driver, child_pgid: _pgid, child_started_at: _start, host_pid: _host, acp_session, worktree_summary, ...rest } = record
  let summary: Record<string, unknown> | null = null
  try {
    const parsed: unknown = worktree_summary === null ? null : JSON.parse(worktree_summary)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) summary = parsed as Record<string, unknown>
  } catch { /* unreadable: none */ }
  return { ...rest, resumable: acp_session !== null, worktree_summary: summary }
}

export interface NewLaunch {
  id: string
  host: 'copilot'
  project: string
  stream: string
  cwd: string
  mode: string
  model?: string | null
  reasoningEffort?: string | null
  /** #479: null is no limit. */
  budgetActiveMs: number | null
  budgetToolCalls: number | null
  prompt: string
  specVersion: number
  driverPid: number
  /** #432: the worktree the driver made for it; `cwd` is its path. */
  worktree?: { checkoutRoot: string; branch: string; baseSha: string; baseRef: string | null }
  /** #586 phase 2: the Copilot chat a `chat` spec continues, a lowercase UUID. */
  chatId?: string
}

// an ended launch whose worktree is still on disk (#432): never pruned, always listed
const WORKTREE_KEPT = `worktree_path IS NOT NULL AND worktree_removed_at IS NULL`
// #586 phase 2: a chat launch that holds its chat: running, parked, or stopped with its session
// (RESUMABLE_END without its worktree term, since a chat launch never has one). The unique index
// idx_launches_chat and listLaunches' chat clause share it.
const LAUNCH_HOLDS = `(status <> 'ended' OR (end_reason = 'stopped' AND acp_session IS NOT NULL))`
const CHAT_HELD = `chat_id IS NOT NULL AND ${LAUNCH_HOLDS}`

// The driver's start, after it claimed its slot: one row, status running. In
// the same transaction, ended launches older than 30 days are removed with
// their asks' mapping; their ids are returned so the driver removes their log
// folders too (§8: logs are pruned with the launch). Throws on a reused id.
export function createLaunch(db: Database.Database, launch: NewLaunch): { pruned: string[] } {
  if (!LAUNCH_ID.test(launch.id)) throw new Error('launch id must be a lowercase UUID')
  if (launch.chatId !== undefined && !LAUNCH_ID.test(launch.chatId)) throw new Error('chat id must be a lowercase UUID')
  const nowMs = Date.now()
  const now = new Date(nowMs).toISOString()
  return db.transaction(() => {
    const pruned = db.prepare(`DELETE FROM launches WHERE status = 'ended' AND ended_at < ? AND NOT (${WORKTREE_KEPT}) RETURNING id`)
      .pluck().all(new Date(nowMs - LAUNCH_RETENTION_MS).toISOString()) as string[]
    const forget = db.prepare(`DELETE FROM launch_asks WHERE launch_id = ?`)
    for (const id of pruned) forget.run(id)
    const worktree = launch.worktree
    db.prepare(`INSERT INTO launches (
        id, host, project, stream, cwd, mode, model, reasoning_effort, budget_active_ms, budget_tool_calls,
        prompt, spec_version, status, created_at, updated_at, driver_pid,
        checkout_root, worktree_path, branch, base_sha, base_ref, chat_id)
      VALUES (@id, @host, @project, @stream, @cwd, @mode, @model, @effort, @activeMs, @toolCalls,
        @prompt, @specVersion, 'running', @now, @now, @driverPid,
        @checkoutRoot, @worktreePath, @branch, @baseSha, @baseRef, @chatId)`).run({
      id: launch.id, host: launch.host, project: launch.project, stream: launch.stream, cwd: launch.cwd,
      mode: launch.mode, model: launch.model ?? null, effort: launch.reasoningEffort ?? null,
      activeMs: launch.budgetActiveMs, toolCalls: launch.budgetToolCalls, prompt: launch.prompt,
      specVersion: launch.specVersion, now, driverPid: launch.driverPid,
      checkoutRoot: worktree?.checkoutRoot ?? null, worktreePath: worktree ? launch.cwd : null,
      branch: worktree?.branch ?? null, baseSha: worktree?.baseSha ?? null, baseRef: worktree?.baseRef ?? null,
      chatId: launch.chatId ?? null,
    })
    return { pruned: pruned.sort() }
  }).immediate()
}

export function getLaunch(db: Database.Database, id: string): LaunchRecord | null {
  if (!LAUNCH_ID.test(id)) return null
  const row = db.prepare(`SELECT * FROM launches WHERE id = ?`).get(id) as (Omit<LaunchRecord, 'sessions'> & { sessions: string | null }) | undefined
  return row ? parseLaunch(row) : null
}

export function listLaunches(db: Database.Database): Launch[] {
  const rows = db.prepare(`SELECT * FROM launches WHERE status <> 'ended'
      OR id IN (SELECT id FROM launches WHERE status = 'ended' ORDER BY ended_at DESC, id DESC LIMIT @limit)
      OR id IN (SELECT id FROM launches WHERE status = 'ended' AND ${WORKTREE_KEPT} ORDER BY ended_at DESC, id DESC LIMIT @limit)
      OR (status = 'ended' AND ${CHAT_HELD})
    ORDER BY created_at DESC, id DESC`).all({ limit: RECENT_ENDED_LAUNCHES }) as Array<Omit<LaunchRecord, 'sessions'> & { sessions: string | null }>
  return rows.map((row) => launchView(parseLaunch(row)))
}

/**
 * #586 phase 2: the launch that is this Copilot chat, as /api/launches serves it: one whose `chat_id` or ACP session
 * is the id (a chat that is any launch's session is never continued a second time). A launch that holds the chat
 * (running, parked, or stopped with its session: CHAT_HELD's status part, with or without a `chat_id`) comes first,
 * and the newest breaks ties, so an older launch holding the chat through its session beats a newer ended one.
 * Read-only; null when none.
 */
export function launchForChat(db: Database.Database, chatId: string): Launch | null {
  if (!LAUNCH_ID.test(chatId)) return null
  const row = db.prepare(`SELECT * FROM launches WHERE chat_id = @id OR acp_session = @id
      ORDER BY CASE WHEN ${LAUNCH_HOLDS} THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 1`)
    .get({ id: chatId }) as (Omit<LaunchRecord, 'sessions'> & { sessions: string | null }) | undefined
  return row ? launchView(parseLaunch(row)) : null
}

// Step 5 (full resume): an ended launch that can be resumed. Only the human's
// Stop, with the session Copilot persisted, in a worktree still on disk: never
// one handed off to a terminal, lost, failed, ended by a budget (its budgets are
// per-launch totals, §7) or ended for its permissions.
const RESUMABLE_END = `status = 'ended' AND end_reason = 'stopped' AND acp_session IS NOT NULL
                       AND (worktree_path IS NULL OR worktree_removed_at IS NULL)`
// #451: one a budget ended, likewise kept, resumes only with a new allowance the human confirmed
const BUDGET_END = `status = 'ended' AND end_reason IN ('budget:active_time', 'budget:tool_calls') AND acp_session IS NOT NULL
                    AND (worktree_path IS NULL OR worktree_removed_at IS NULL)`

/**
 * #451: what main's confirmation added to a budget-ended launch's totals, bound to the row
 * `revision` it showed, so an allowance never lands on a launch that changed since.
 */
export interface BudgetRaise {
  revision: number
  activeMs: number
  toolCalls: number
}

/** What a resumed stopped launch was, so a refused start restores it exactly (restoreStoppedLaunch). */
export interface StoppedEnd {
  ended_at: string | null
  end_reason: string | null
  end_detail: string | null
  stop_requested_at: string | null
  driver_pid: number | null
  budget_active_ms: number | null
  budget_tool_calls: number | null
}

// A resumed launch's driver takes its row back, parked or resumably ended →
// running, in one statement, so two Resume clicks cannot both start a driver on
// it. `resumedFrom` says which, so a refused start puts it back as it was, and
// `previous` holds an ended launch's end for that. #451: with a `raise`, only a
// budget-ended launch still at the confirmed revision is taken, its totals rise by
// exactly the allowance, and both must then exceed what it used. #479: a budget with
// no limit stays NULL, and its resume moves `revision` by 2 (the guard in
// migrateOptionalBudgets refuses an older driver's, which moves it by 1).
export function resumeLaunch(
  db: Database.Database,
  id: string,
  driverPid: number,
  raise?: BudgetRaise,
): (LaunchRecord & { resumedFrom: 'parked' | 'ended'; previous: StoppedEnd | null }) | null {
  if (!LAUNCH_ID.test(id)) return null
  const where = raise
    ? `id = @id AND revision = @revision AND ${BUDGET_END}
       AND (budget_active_ms IS NULL OR budget_active_ms + @addActive > active_ms)
       AND (budget_tool_calls IS NULL OR budget_tool_calls + @addCalls > tool_calls)`
    : `id = @id AND (status = 'parked' OR (${RESUMABLE_END}))`
  const params = { id, revision: raise?.revision ?? 0, addActive: raise?.activeMs ?? 0, addCalls: raise?.toolCalls ?? 0 }
  return db.transaction(() => {
    const prior = db.prepare(`SELECT status, ended_at, end_reason, end_detail, stop_requested_at, driver_pid, budget_active_ms, budget_tool_calls
                                FROM launches WHERE ${where}`).get(params) as (StoppedEnd & { status: LaunchStatus }) | undefined
    const before = prior?.status
    if (!prior || (before !== 'parked' && before !== 'ended')) return null
    const row = db.prepare(`UPDATE launches
                               SET status = 'running', parked_at = NULL, park_reason = NULL, ended_at = NULL, end_reason = NULL, end_detail = NULL,
                                   stop_requested_at = NULL, driver_pid = @pid, updated_at = @now,
                                   revision = revision + CASE WHEN budget_active_ms IS NULL OR budget_tool_calls IS NULL THEN 2 ELSE 1 END,
                                   budget_active_ms = budget_active_ms + @addActive, budget_tool_calls = budget_tool_calls + @addCalls
                             WHERE ${where}
                         RETURNING *`).get({ ...params, pid: driverPid, now: new Date().toISOString() }) as (Omit<LaunchRecord, 'sessions'> & { sessions: string | null }) | undefined
    // a Take over asked of an earlier driver that never took it is stale: this resume was asked after it
    if (row) db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key = ?`).run(`driver-handoff:${id}`)
    if (!row) return null
    const { status: _status, ...end } = prior
    return { ...parseLaunch(row), resumedFrom: before, previous: before === 'ended' ? end : null }
  }).immediate()
}

// A refused resume of an ended launch puts its end (and #451 its budgets) back
// exactly as they were, only while this driver still holds the row it took (running, its pid).
export function restoreStoppedLaunch(db: Database.Database, id: string, driverPid: number, previous: StoppedEnd): boolean {
  return db.prepare(`UPDATE launches
                        SET status = 'ended', ended_at = @ended_at, end_reason = @end_reason, end_detail = @end_detail,
                            stop_requested_at = @stop_requested_at, driver_pid = @previous_pid,
                            budget_active_ms = @budget_active_ms, budget_tool_calls = @budget_tool_calls, updated_at = @now, revision = revision + 1
                      WHERE id = @id AND status = 'running' AND driver_pid = @driver_pid`).run({
    ...previous, previous_pid: previous.driver_pid, id, driver_pid: driverPid, now: new Date().toISOString(),
  }).changes === 1
}

export interface LaunchProgress {
  childPgid?: number
  childStartedAt?: string
  hostPid?: number
  sessions?: readonly string[]
  activeMs?: number
  toolCalls?: number
}

// What a running launch's driver reports as it learns it. Only the fields given
// are written, and only while the launch runs.
export function recordLaunchProgress(db: Database.Database, id: string, progress: LaunchProgress): boolean {
  const fields: Array<[string, unknown]> = []
  if (progress.childPgid !== undefined) fields.push(['child_pgid', progress.childPgid])
  if (progress.childStartedAt !== undefined) fields.push(['child_started_at', progress.childStartedAt])
  if (progress.hostPid !== undefined) fields.push(['host_pid', progress.hostPid])
  if (progress.sessions !== undefined) fields.push(['sessions', JSON.stringify([...progress.sessions])])
  if (progress.activeMs !== undefined) fields.push(['active_ms', Math.max(0, Math.round(progress.activeMs))])
  if (progress.toolCalls !== undefined) fields.push(['tool_calls', Math.max(0, Math.round(progress.toolCalls))])
  if (fields.length === 0) return false
  // usage only ever grows: a driver's counters start from the row, and a write
  // that knows less never takes the totals back
  const set = fields.map(([column]) => (column === 'active_ms' || column === 'tool_calls' ? `${column} = MAX(${column}, ?)` : `${column} = ?`)).join(', ')
  return db.prepare(`UPDATE launches SET ${set}, updated_at = ?, revision = revision + 1 WHERE id = ? AND status = 'running'`)
    .run(...fields.map(([, value]) => value), new Date().toISOString(), id).changes === 1
}

// Park, not end (§7): the driver closed its idle child and exits; the row keeps
// the ACP session (null when the session was never prompted, so it cannot be
// loaded) and forgets the processes. A Stop that arrived meanwhile ends it.
export function parkLaunch(
  db: Database.Database,
  id: string,
  park: { acpSession: string | null; activeMs: number; toolCalls: number; reason?: string; forgetSession?: boolean },
): LaunchStatus | null {
  // a null session never erases the stored one (a park before a resume knew its
  // session must keep it); only a session Copilot said does not exist is forgotten
  const now = new Date().toISOString()
  const row = db.prepare(`UPDATE launches
                             SET status = CASE WHEN stop_requested_at IS NULL THEN 'parked' ELSE 'ended' END,
                                 end_reason = CASE WHEN stop_requested_at IS NULL THEN NULL ELSE 'stopped' END,
                                 parked_at = CASE WHEN stop_requested_at IS NULL THEN @now ELSE NULL END,
                                 park_reason = CASE WHEN stop_requested_at IS NULL THEN @reason ELSE NULL END,
                                 ended_at = CASE WHEN stop_requested_at IS NULL THEN NULL ELSE @now END,
                                 acp_session = CASE WHEN @forget = 1 THEN @acp ELSE COALESCE(@acp, acp_session) END, active_ms = MAX(active_ms, @activeMs), tool_calls = MAX(tool_calls, @toolCalls),
                                 driver_pid = NULL, child_pgid = NULL, child_started_at = NULL, host_pid = NULL,
                                 updated_at = @now, revision = revision + 1
                           WHERE id = @id AND status = 'running'
                       RETURNING status`).get({
    now, id, acp: park.acpSession, activeMs: Math.max(0, Math.round(park.activeMs)), toolCalls: Math.max(0, Math.round(park.toolCalls)),
    reason: park.reason ?? null, forget: park.forgetSession === true ? 1 : 0,
  }) as { status: LaunchStatus } | undefined
  return row?.status ?? null
}

// Take over in Terminal (§3.5), the driver's end: Copilot has exited, so the
// session is the terminal's now. Only a running launch with the session
// Copilot persisted; a Stop that arrived meanwhile still ends it as stopped.
export function handOffLaunch(
  db: Database.Database,
  id: string,
  end: { acpSession: string; activeMs: number; toolCalls: number },
): boolean {
  const now = new Date().toISOString()
  return db.prepare(`UPDATE launches
                        SET status = 'ended', end_reason = CASE WHEN stop_requested_at IS NULL THEN 'handed_off' ELSE 'stopped' END,
                            acp_session = @acp, ended_at = @now, parked_at = NULL, park_reason = NULL,
                            active_ms = MAX(active_ms, @activeMs), tool_calls = MAX(tool_calls, @toolCalls),
                            driver_pid = NULL, child_pgid = NULL, child_started_at = NULL, host_pid = NULL,
                            updated_at = @now, revision = revision + 1
                      WHERE id = @id AND status = 'running'`).run({
    now, id, acp: end.acpSession, activeMs: Math.max(0, Math.round(end.activeMs)), toolCalls: Math.max(0, Math.round(end.toolCalls)),
  }).changes === 1
}

// step 5 (full resume): `acpSession`, the session Copilot persisted, is kept so a
// stopped launch can be resumed; a null one never erases a stored one, unless
// `forgetSession` (#586 phase 2: Copilot said the chat does not exist, -32002)
export function endLaunch(
  db: Database.Database,
  id: string,
  end: { reason: string; activeMs?: number; toolCalls?: number; detail?: string | null; acpSession?: string | null; forgetSession?: boolean },
): boolean {
  const now = new Date().toISOString()
  return db.prepare(`UPDATE launches
                        SET status = 'ended', end_reason = @reason, end_detail = @detail, ended_at = @now, parked_at = NULL, park_reason = NULL,
                            acp_session = CASE WHEN @forget = 1 THEN @acp ELSE COALESCE(@acp, acp_session) END,
                            active_ms = MAX(active_ms, COALESCE(@activeMs, 0)), tool_calls = MAX(tool_calls, COALESCE(@toolCalls, 0)),
                            updated_at = @now, revision = revision + 1
                      WHERE id = @id AND status <> 'ended'`).run({
    now, id, reason: end.reason, detail: end.detail ? Array.from(end.detail).slice(0, 300).join('') : null,
    activeMs: end.activeMs === undefined ? null : Math.max(0, Math.round(end.activeMs)),
    toolCalls: end.toolCalls ?? null, acp: end.acpSession ?? null, forget: end.forgetSession === true ? 1 : 0,
  }).changes === 1
}

// Stop (§6): idempotent and not pinned, because per-turn usage writes move the
// revision. A running launch gets `stop_requested_at` once (its driver polls it
// and stops in order); a parked one has no driver, so it ends here. Returns what
// the launch is now: 'stopping', 'ended', or null for an unknown or ended one.
export function requestLaunchStop(db: Database.Database, id: string): 'stopping' | 'ended' | null {
  if (!LAUNCH_ID.test(id)) throw new Error('launch id must be a lowercase UUID')
  const now = new Date().toISOString()
  return db.transaction((): 'stopping' | 'ended' | null => {
    const status = db.prepare(`SELECT status FROM launches WHERE id = ?`).pluck().get(id) as LaunchStatus | undefined
    if (status === 'running') {
      db.prepare(`UPDATE launches SET stop_requested_at = ?, updated_at = ?, revision = revision + 1
                   WHERE id = ? AND status = 'running' AND stop_requested_at IS NULL`).run(now, now, id)
      return 'stopping'
    }
    if (status === 'parked') {
      db.prepare(`UPDATE launches SET status = 'ended', end_reason = 'stopped', stop_requested_at = ?, ended_at = ?,
                         parked_at = NULL, park_reason = NULL, updated_at = ?, revision = revision + 1
                   WHERE id = ? AND status = 'parked'`).run(now, now, now, id)
      return 'ended'
    }
    return null
  }).immediate()
}

// #432 PR 5: the reasoning effort a launch actually runs with, once the driver
// fell back to none because Copilot refused the model's effort; only a launch
// that left it to Copilot's setting.
export function recordLaunchEffort(db: Database.Database, id: string, effort: string): boolean {
  return db.prepare(`UPDATE launches SET reasoning_effort = ?, updated_at = ?, revision = revision + 1
                      WHERE id = ? AND reasoning_effort IS NULL`).run(effort, new Date().toISOString(), id).changes === 1
}

// #432 §6: the driver's summary of its launch's worktree, written only when
// something but its time changed, so /api/launches is rebuilt only then. One
// conditioned statement; a malformed stored summary is replaced.
export function recordWorktreeSummary(
  db: Database.Database,
  id: string,
  summary: { v: 1; at: string; head: string; branch: string; ahead: number; behind: number; files: number; dirty: number },
): boolean {
  const json = JSON.stringify(summary)
  return db.prepare(`UPDATE launches SET worktree_summary = @json, updated_at = @now, revision = revision + 1
                      WHERE id = @id AND worktree_path IS NOT NULL AND worktree_removed_at IS NULL
                        AND (worktree_summary IS NULL OR NOT json_valid(worktree_summary)
                             OR json_remove(worktree_summary, '$.at') IS NOT json_remove(@json, '$.at'))`)
    .run({ json, now: new Date().toISOString(), id }).changes === 1
}

// #432: the launch's worktree is gone from disk (an undo after a refused start,
// or Remove worktree). Once only; the branch is never touched here.
export function markWorktreeRemoved(db: Database.Database, id: string): boolean {
  const now = new Date().toISOString()
  return db.prepare(`UPDATE launches SET worktree_removed_at = ?, updated_at = ?, revision = revision + 1
                      WHERE id = ? AND worktree_path IS NOT NULL AND worktree_removed_at IS NULL`).run(now, now, id).changes === 1
}

// #478: Forget, after main's own confirmation at this revision. The row is
// deleted, as the 30-day prune does, so no older viewer or main can list it
// again and no older driver can resume it; its asks' mapping and the requests
// and leases keyed to it go with it. Only an ended launch whose worktree is
// removed, or that never had one. The caller removes its log folders.
export type ForgetLaunchResult = { ok: true } | { ok: false; reason: 'unknown' | 'not_ended' | 'worktree_kept' | 'revision' }

export function forgetLaunch(db: Database.Database, id: string, revision: number): ForgetLaunchResult {
  if (!LAUNCH_ID.test(id)) return { ok: false, reason: 'unknown' }
  return db.transaction((): ForgetLaunchResult => {
    const gone = db.prepare(`DELETE FROM launches WHERE id = ? AND revision = ? AND status = 'ended' AND NOT (${WORKTREE_KEPT})`)
      .run(id, revision).changes === 1
    if (gone) {
      db.prepare(`DELETE FROM launch_asks WHERE launch_id = ?`).run(id)
      db.prepare(`DELETE FROM hook_watch_claims WHERE claim_key IN (?, ?, ?, ?, ?) OR substr(token, 1, 37) = ?`)
        .run(...['stop', 'interrupt', 'park', 'handoff', 'turn'].map((kind) => `driver-${kind}:${id}`), `${id}:`)
      return { ok: true }
    }
    const row = db.prepare(`SELECT status, worktree_path, worktree_removed_at FROM launches WHERE id = ?`).get(id) as
      { status: LaunchStatus; worktree_path: string | null; worktree_removed_at: string | null } | undefined
    if (!row) return { ok: false, reason: 'unknown' }
    if (row.status !== 'ended') return { ok: false, reason: 'not_ended' }
    if (row.worktree_path !== null && row.worktree_removed_at === null) return { ok: false, reason: 'worktree_kept' }
    return { ok: false, reason: 'revision' }
  }).immediate()
}

// Whether a launch's driver holds a fresh `driver:` lease: a running launch
// whose driver does not is lost (crashed or killed).
export function launchDriverAlive(db: Database.Database, id: string): boolean {
  if (!LAUNCH_ID.test(id)) return false
  return db.prepare(`SELECT 1 FROM hook_watch_claims WHERE claim_key LIKE 'driver:%' AND substr(token, 1, 37) = ? AND claimed_at >= ?`)
    .get(`${id}:`, freshLeaseCutoff(Date.now())) !== undefined
}

// ── a launch's approval asks (§4.2–4.3) ─────────────────────────────────────
//
// An app launch files each ask as an `approval` question in `@sessions` and
// records, in launch_asks (which no snapshot reads), the launch it belongs to,
// the response revision at filing and the options it offers by id. Electron
// main signs an approval over exactly that revision and option (launch-sign.ts),
// and the driver accepts nothing else.
export interface LaunchAskOption {
  optionId: string
  label: string
}

export function fileLaunchAsk(
  db: Database.Database,
  launchId: string,
  item: NewItem,
  options: readonly LaunchAskOption[],
): { itemId: string; revision: number } {
  if (!LAUNCH_ID.test(launchId)) throw new Error('launch id must be a lowercase UUID')
  if (!isReservedProject(item.project)) throw new Error('a launch ask lives in a reserved project')
  return db.transaction(() => {
    const itemId = insertItemRow(db, item, false)
    const revision = db.prepare(`SELECT response_revision FROM items WHERE id = ?`).pluck().get(itemId) as number
    db.prepare(`INSERT INTO launch_asks (item_id, launch_id, revision, options, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(itemId, launchId, revision, JSON.stringify(options), new Date().toISOString())
    return { itemId, revision }
  }).immediate()
}

// The ask's end, whatever settled it: the item resolved with the outcome and its
// mapping removed, so nothing can be signed for it any more.
export function settleLaunchAsk(db: Database.Database, itemId: string, outcome: string): void {
  db.transaction(() => {
    resolveItem(db, itemId, outcome)
    db.prepare(`DELETE FROM launch_asks WHERE item_id = ?`).run(itemId)
  }).immediate()
}

// Whether this item is an app launch's approval ask (still mapped in
// launch_asks): only Electron main's signed answer counts for it, so the
// viewer's ordinary reply and note routes refuse it rather than record an
// answer nothing will act on.
export function isLaunchAsk(db: Database.Database, itemId: string): boolean {
  return db.prepare(`SELECT 1 FROM launch_asks WHERE item_id = ?`).get(itemId) !== undefined
}

export interface LaunchAskReply {
  item_id: string
  status: Status
  reply: string | null
  reply_context: string | null
  response_revision: number
}

// The current answer on each of a launch's asks, for its driver to verify.
export function listLaunchAskReplies(db: Database.Database, launchId: string): LaunchAskReply[] {
  return db.prepare(`SELECT a.item_id, i.status, i.reply, i.reply_context, i.response_revision
                       FROM launch_asks a JOIN items i ON i.id = a.item_id
                      WHERE a.launch_id = ? ORDER BY a.created_at ASC, a.item_id ASC`).all(launchId) as LaunchAskReply[]
}

// Close on a lost launch (§6, §7): only while the launch still says running and
// no driver holds its fresh lease, re-checked inside this .immediate()
// transaction, it ends the launch (`lost`), resolves its open asks and returns
// the child's process group and start identity, which Electron main kills only
// when that process still started then.
export type CloseLostResult =
  | { ok: true; childPgid: number | null; childStartedAt: string | null }
  | { ok: false; reason: 'unknown' | 'not_running' | 'driver_alive' }

export function closeLostLaunch(db: Database.Database, id: string): CloseLostResult {
  if (!LAUNCH_ID.test(id)) return { ok: false, reason: 'unknown' }
  return db.transaction((): CloseLostResult => {
    const row = db.prepare(`SELECT status, child_pgid, child_started_at FROM launches WHERE id = ?`).get(id) as
      { status: LaunchStatus; child_pgid: number | null; child_started_at: string | null } | undefined
    if (!row) return { ok: false, reason: 'unknown' }
    if (row.status !== 'running') return { ok: false, reason: 'not_running' }
    if (launchDriverAlive(db, id)) return { ok: false, reason: 'driver_alive' }
    const now = new Date().toISOString()
    db.prepare(`UPDATE launches SET status = 'ended', end_reason = 'lost', ended_at = ?, updated_at = ?, revision = revision + 1
                 WHERE id = ? AND status = 'running'`).run(now, now, id)
    const asks = db.prepare(`SELECT item_id FROM launch_asks WHERE launch_id = ?`).pluck().all(id) as string[]
    for (const item of asks) resolveItem(db, item, 'Session lost: its driver stopped.')
    db.prepare(`DELETE FROM launch_asks WHERE launch_id = ?`).run(id)
    return { ok: true, childPgid: row.child_pgid, childStartedAt: row.child_started_at }
  }).immediate()
}

// What Electron main signs an approval over (§4.3): the ask's launch, the
// response revision at filing and the options it offers, with the item's
// current state. Null when the ask is not a launch's, or is settled.
export interface LaunchAsk {
  item_id: string
  launch_id: string
  filed_revision: number
  options: LaunchAskOption[]
  response_revision: number
}

export function getLaunchAsk(db: Database.Database, itemId: string): LaunchAsk | null {
  const row = db.prepare(`SELECT a.item_id, a.launch_id, a.revision AS filed_revision, a.options, i.response_revision
                            FROM launch_asks a JOIN items i ON i.id = a.item_id
                           WHERE a.item_id = ? AND i.status = 'open' AND i.kind = 'question'`)
    .get(itemId) as (Omit<LaunchAsk, 'options'> & { options: string }) | undefined
  if (!row) return null
  let options: LaunchAskOption[] = []
  try {
    const parsed: unknown = JSON.parse(row.options)
    if (Array.isArray(parsed)) {
      options = parsed.filter((o): o is LaunchAskOption => typeof o === 'object' && o !== null
        && typeof (o as LaunchAskOption).optionId === 'string' && typeof (o as LaunchAskOption).label === 'string')
    }
  } catch { /* unreadable: no option can be answered */ }
  return { ...row, options }
}

// Main's signed answer (§4.3): `reply = <option id>`, `reply_context = <signature>`,
// written only while the ask is open at the revision the page showed and offers
// that option. The signature is the authority, and the driver checks it; this
// write proves nothing by itself.
export type LaunchAskAnswerResult = { ok: true } | { ok: false; reason: 'unknown' | 'revision' | 'option' | 'signature' }

export function answerLaunchAsk(
  db: Database.Database,
  itemId: string,
  answer: { revision: number; optionId: string; signature: string },
): LaunchAskAnswerResult {
  if (!/^[0-9a-f]{64}$/.test(answer.signature)) return { ok: false, reason: 'signature' }
  return db.transaction((): LaunchAskAnswerResult => {
    const ask = getLaunchAsk(db, itemId)
    if (!ask) return { ok: false, reason: 'unknown' }
    if (ask.response_revision !== answer.revision) return { ok: false, reason: 'revision' }
    if (!ask.options.some((o) => o.optionId === answer.optionId)) return { ok: false, reason: 'option' }
    const written = replyItem(db, itemId, answer.optionId, answer.signature)
    return written.ok ? { ok: true } : { ok: false, reason: 'unknown' }
  }).immediate()
}

// The folders a launch may start in from a project the hub knows (§8): every
// repository folder an item or plan recorded (#324), with the newest project
// name seen there, at most 200. A launch's own worktree is not one (#432): its
// sessions record it as their repo_root.
export function listLaunchFolders(db: Database.Database): Array<{ root: string; project: string }> {
  return db.prepare(`SELECT root, project FROM (
      SELECT repo_root AS root, project, MAX(created_at) AS at FROM (
        SELECT repo_root, project, created_at FROM items WHERE repo_root IS NOT NULL AND repo_root <> ''
        UNION ALL
        SELECT repo_root, project, created_at FROM boards WHERE repo_root IS NOT NULL AND repo_root <> ''
      ) GROUP BY repo_root
    ) WHERE project NOT IN ('@sessions', '@mesh')
        AND root NOT IN (SELECT worktree_path FROM launches WHERE worktree_path IS NOT NULL)
      ORDER BY at DESC, root ASC LIMIT 200`).all() as Array<{ root: string; project: string }>
}

// ── issue #411: the human's messages to one MCP session ─────────────────────
//
// A message addresses one MCP server's `session` (one CLI process, subagents
// included) and is delivered only to it: every read and write the MCP side
// makes is conditioned on the caller's own session id, which no tool accepts as
// an argument. Its text never changes once sent, so the status is the only pin
// delivery needs. The first-delivery stamp never moves and is not an
// acknowledgement: an open message comes back on every pending() until the
// addressed session acks it. Design:
// docs/superpowers/specs/2026-10-30-session-messages-design.md.
export const MESSAGE_MAX_TEXT = 4000
const MESSAGE_MAX_OPEN = 20
const MESSAGE_MAX_OPEN_TEXT = 8000
export const MESSAGE_MAX_OUTCOME = 240
// closed messages /api/messages carries, newest first
const RECENT_CLOSED_MESSAGES = 100
const MESSAGE_RETENTION_MS = 30 * 24 * 60 * 60000

export type SessionMessageStatus = 'open' | 'acknowledged' | 'withdrawn'

export interface SessionMessage {
  id: string
  session: string
  project: string
  stream: string
  agent: string
  text: string
  created_at: string
  revision: number
  status: SessionMessageStatus
  delivered_at: string | null
  delivered_by: string | null
  outcome: string
  closed_at: string | null
}

export type SendMessageRefusal =
  | 'id_conflict' | 'session_gone' | 'session_cannot_receive' | 'too_many_open' | 'too_much_open'

export type SendMessageResult =
  | { ok: true; message: SessionMessage; replayed: boolean }
  | { ok: false; reason: SendMessageRefusal }

export type MessageChangeResult =
  | { ok: true; message: SessionMessage }
  | { ok: false; reason: 'not_found' | 'revision_changed' }
  | { ok: false; reason: 'not_open'; status: SessionMessageStatus; outcome: string }

const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function validMessageId(id: unknown): id is string {
  return typeof id === 'string' && MESSAGE_ID.test(id)
}

export function validMessageText(text: unknown): text is string {
  return typeof text === 'string' && text.trim() !== '' && text.length <= MESSAGE_MAX_TEXT
}

function getSessionMessage(db: Database.Database, id: string): SessionMessage | undefined {
  return db.prepare(`SELECT * FROM session_messages WHERE id = ?`).get(id) as SessionMessage | undefined
}

// The human's send, from the viewer. One .immediate() transaction: it reads
// before it writes. An exact replay (same id, session and text) is answered
// before any other check, so a retry of an unconfirmed send succeeds even when
// the message filled the caps or the session has since ended.
export function sendSessionMessage(
  db: Database.Database,
  input: { id: string; session: string; text: string },
): SendMessageResult {
  if (!validMessageId(input.id)) throw new Error('message id must be a lowercase UUID')
  if (!validMessageText(input.text)) throw new Error(`message text must be 1-${MESSAGE_MAX_TEXT} characters`)
  return db.transaction((): SendMessageResult => {
    const existing = getSessionMessage(db, input.id)
    if (existing) {
      return existing.session === input.session && existing.text === input.text
        ? { ok: true, message: existing, replayed: true }
        : { ok: false, reason: 'id_conflict' }
    }
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    // every send but a replay prunes the hub's month-old messages first, so old
    // open ones never count toward this session's caps
    const old = new Date(nowMs - MESSAGE_RETENTION_MS).toISOString()
    db.prepare(`DELETE FROM session_messages
                 WHERE (status <> 'open' AND closed_at < ?) OR (status = 'open' AND created_at < ?)`).run(old, old)
    const cutoff = new Date(nowMs - PRESENCE_STALE_MINUTES * 60000).toISOString()
    const presence = db.prepare(`SELECT project, stream, agent, receives_messages FROM activity
                                  WHERE session = ? AND ended_at IS NULL AND updated_at >= ?`)
      .get(input.session, cutoff) as { project: string; stream: string; agent: string; receives_messages: number | null } | undefined
    if (!presence) return { ok: false, reason: 'session_gone' }
    if (presence.receives_messages !== 1) return { ok: false, reason: 'session_cannot_receive' }
    const open = db.prepare(`SELECT text FROM session_messages WHERE session = ? AND status = 'open'`)
      .pluck().all(input.session) as string[]
    if (open.length >= MESSAGE_MAX_OPEN) return { ok: false, reason: 'too_many_open' }
    if (open.reduce((sum, text) => sum + text.length, 0) + input.text.length > MESSAGE_MAX_OPEN_TEXT) {
      return { ok: false, reason: 'too_much_open' }
    }
    db.prepare(`INSERT INTO session_messages (id, session, project, stream, agent, text, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(input.id, input.session, presence.project, presence.stream, presence.agent, input.text, now)
    return { ok: true, message: getSessionMessage(db, input.id)!, replayed: false }
  }).immediate()
}

// The open messages addressed to this session, oldest first.
export function listPendingMessages(db: Database.Database, session: string): SessionMessage[] {
  return db.prepare(`SELECT * FROM session_messages WHERE session = ? AND status = 'open'
                      ORDER BY created_at ASC, id ASC`).all(session) as SessionMessage[]
}

// The first delivery to the addressed session. COALESCE keeps the first stamp,
// whose age is the human's evidence; true means the message is still open, so
// it is safe to hand over (a withdrawn one is dropped). Not an acknowledgement.
export function markMessageDelivered(db: Database.Database, id: string, session: string, reader: string): boolean {
  return db.prepare(`UPDATE session_messages
                        SET delivered_at = COALESCE(delivered_at, ?), delivered_by = COALESCE(delivered_by, ?)
                      WHERE id = ? AND session = ? AND status = 'open'`)
    .run(new Date().toISOString(), reader, id, session).changes === 1
}

function messageRefusal(db: Database.Database, id: string, session?: string): MessageChangeResult {
  const message = getSessionMessage(db, id)
  // another session's message reads as not found: its existence is not this caller's to learn
  if (!message || (session !== undefined && message.session !== session)) return { ok: false, reason: 'not_found' }
  if (message.status !== 'open') return { ok: false, reason: 'not_open', status: message.status, outcome: message.outcome }
  return { ok: false, reason: 'revision_changed' }
}

// The addressed session's acknowledgement, with its one-line outcome.
export function ackMessage(db: Database.Database, input: { id: string; session: string; outcome: string }): MessageChangeResult {
  const outcome = input.outcome.trim()
  if (!outcome || outcome.length > MESSAGE_MAX_OUTCOME) throw new Error(`outcome must be 1-${MESSAGE_MAX_OUTCOME} characters`)
  return db.transaction((): MessageChangeResult => {
    const changed = db.prepare(`UPDATE session_messages
                                   SET status = 'acknowledged', outcome = ?, closed_at = ?, revision = revision + 1
                                 WHERE id = ? AND session = ? AND status = 'open'`)
      .run(outcome, new Date().toISOString(), input.id, input.session).changes
    return changed === 1 ? { ok: true, message: getSessionMessage(db, input.id)! } : messageRefusal(db, input.id, input.session)
  }).immediate()
}

// The human takes an open message back, pinned to the revision they saw.
export function withdrawSessionMessage(db: Database.Database, id: string, revision: number): MessageChangeResult {
  return db.transaction((): MessageChangeResult => {
    const changed = db.prepare(`UPDATE session_messages
                                   SET status = 'withdrawn', closed_at = ?, revision = revision + 1
                                 WHERE id = ? AND status = 'open' AND revision = ?`)
      .run(new Date().toISOString(), id, revision).changes
    return changed === 1 ? { ok: true, message: getSessionMessage(db, id)! } : messageRefusal(db, id)
  }).immediate()
}

// GET /api/messages: every open message, oldest first, and the newest closed
// ones. Built from the database alone, so a store token validates it.
export function listSessionMessages(db: Database.Database, projects?: ProjectScope): { open: SessionMessage[]; closed: SessionMessage[] } {
  const scoped = scopeClause('project', projects)
  return {
    open: db.prepare(`SELECT * FROM session_messages WHERE status = 'open'${scoped} ORDER BY created_at ASC, id ASC`)
      .all(...scopeParam(projects)) as SessionMessage[],
    closed: db.prepare(`SELECT * FROM session_messages WHERE status <> 'open'${scoped} ORDER BY closed_at DESC, id DESC LIMIT ?`)
      .all(...scopeParam(projects), RECENT_CLOSED_MESSAGES) as SessionMessage[],
  }
}

// Issue #412 — a driver pushes the text itself, so it needs the open messages
// of the sessions it drives with their text (listOpenMessages carries ids only).
export function listOpenMessagesWithText(db: Database.Database, sessions: readonly string[]): SessionMessage[] {
  if (sessions.length === 0) return []
  return db.prepare(`SELECT * FROM session_messages
                      WHERE status = 'open' AND session IN (SELECT value FROM json_each(?))
                      ORDER BY created_at ASC, id ASC`).all(JSON.stringify(sessions)) as SessionMessage[]
}

export type ReaddressResult =
  | { ok: true; moved: string[] }
  | { ok: false; reason: 'same_session' | 'from_live' | 'not_one_launch' | 'target_not_launch_host' }

// Issue #412 (§5.2) — the one exception to #411's "a message to an ended session
// is not re-addressed": proof by launch. A driver that proved by ancestry that
// `from` (ended) and `to` (live) are one launch's sessions moves `from`'s open
// messages to `to`. One .immediate() transaction, conditioned on `from` being
// ended (its presence ended or gone, or its server process dead as the driver
// reports), on both `driven:` leases carrying `launchId` (whichever driver
// process wrote them), and on `to` being live with `host_pid` = the launch's
// own native host, never a nested CLI. No other path re-addresses.
export function readdressMessages(
  db: Database.Database,
  input: { from: string; to: string; launchId: string; hostPid: number; fromServerDead?: boolean },
): ReaddressResult {
  if (!LAUNCH_ID.test(input.launchId)) throw new Error('launch id must be a lowercase UUID')
  if (input.from === input.to) return { ok: false, reason: 'same_session' }
  return db.transaction((): ReaddressResult => {
    const from = db.prepare(`SELECT ended_at FROM activity WHERE session = ?`).get(input.from) as { ended_at: string | null } | undefined
    if (from && from.ended_at === null && input.fromServerDead !== true) return { ok: false, reason: 'from_live' }
    const launchOf = (session: string): string | undefined => {
      const token = db.prepare(`SELECT token FROM hook_watch_claims WHERE claim_key = ?`).pluck().get(`driven:${session}`) as string | undefined
      return token?.split(':')[0]
    }
    if (launchOf(input.from) !== input.launchId || launchOf(input.to) !== input.launchId) return { ok: false, reason: 'not_one_launch' }
    const to = db.prepare(`SELECT host_pid FROM activity WHERE session = ? AND ended_at IS NULL`).get(input.to) as { host_pid: number | null } | undefined
    if (!to || to.host_pid !== input.hostPid) return { ok: false, reason: 'target_not_launch_host' }
    const moved = db.prepare(`UPDATE session_messages SET session = ? WHERE session = ? AND status = 'open' RETURNING id`)
      .pluck().all(input.to, input.from) as string[]
    return { ok: true, moved: moved.sort() }
  }).immediate()
}

// What a Claude Code hook may know: which messages to its linked servers are
// still open. Ids only; a hook never reads or prints the text.
export function listOpenMessages(db: Database.Database, sessions: readonly string[]): Array<{ id: string; session: string }> {
  if (sessions.length === 0) return []
  return db.prepare(`SELECT id, session FROM session_messages
                      WHERE status = 'open' AND session IN (SELECT value FROM json_each(?))
                      ORDER BY created_at ASC, id ASC`).all(JSON.stringify(sessions)) as Array<{ id: string; session: string }>
}

// ── issue #612: requests, the work the human asked one session to do ─────────
//
// One record per thing the person asked a session. In a Claude Code chat with
// the hooks a prompt opens an `unfiled` request (PR 3); an agent files it, keeps
// a one-line note and closes it with an outcome, or declares one itself with the
// `request` tool. A closed request that asks the person to look is `review`, with
// a hand-off item (§3.1) in Needs you; a finished one writes a resolved outcome
// item, so Just landed and History need nothing new. No prompt text is ever
// stored. Every write the tool makes is scoped to the calling server's own
// session: another session's request reads `not_found`. Nothing here writes
// `activity.tracks_requests`: the capability is turned on in PR 4. Design:
// docs/superpowers/specs/2026-11-15-requests-design.md.
export type RequestState = 'unfiled' | 'open' | 'review' | 'done' | 'dropped' | 'reply' | 'merged'
export type RequestOrigin = 'prompt' | 'agent'

const REQUEST_MAX_OPEN = 50
const REQUEST_PAGE = 20
const REQUEST_TITLE_MAX = 120
const REQUEST_NOTE_MAX = 240
const REQUEST_OUTCOME_MAX = 240
const REQUEST_NEXT_STEP_MAX = 180
const REQUEST_RETENTION_MS = 30 * 24 * 60 * 60000
const REQUEST_QUICK_RETENTION_MS = 24 * 60 * 60000
const REQUEST_ID_TEXT = /^[A-Za-z0-9_-]{1,64}$/
const REQUEST_CHAT = /^claude:[A-Za-z0-9_-]{1,64}$/
const REQUEST_ID_PREFIX = /^[0-9a-f-]{8,36}$/

interface RequestRow {
  id: string
  project: string
  stream: string
  agent: string
  session: string
  chat: string | null
  turn: string | null
  midturn: number | null
  origin: RequestOrigin
  state: RequestState
  title: string
  note: string
  outcome: string
  next_step: string
  parent: string | null
  issue_repo: string | null
  issue_number: number | null
  item: string | null
  revision: number
  opened_at: string
  filed_at: string | null
  updated_at: string
  closed_at: string | null
  acked_at: string | null
  ack_delivered_at: string | null
}

/** What a tool call answers for a request. */
export interface RequestBrief {
  id: string
  short: string
  state: RequestState
  title: string
  note: string
}

/** What pending() hands a session of its unfiled and open requests. */
export interface RequestSummary extends RequestBrief {
  issue?: string
  origin: RequestOrigin
  opened_at: string
  updated_at: string
}

export type RequestRefusal =
  | 'not_found' | 'ambiguous_id' | 'not_unfiled' | 'not_open' | 'parent_not_open' | 'title_required'
  | 'next_step_required' | 'too_many_open' | 'review_cannot_be_dropped'

/** Why openPromptRequest opened nothing: the hook logs it (`request: cap`) and goes on. */
export type OpenPromptRefusal = 'bad_chat' | 'bad_turn' | 'session_not_live' | 'reserved_project' | 'cap'
export type OpenPromptResult = { ok: true; id: string; short: string } | { ok: false; reason: OpenPromptRefusal }

export type RequestChange =
  | { ok: true; request: RequestBrief }
  | { ok: false; reason: RequestRefusal; state?: RequestState }

// The short id is the first 8 characters of the id, and the full id where another request of
// the same session shares them (§3.2), so a short id always resolves to its own request.
function shortFor(db: Database.Database, session: string, id: string): string {
  const prefix = id.slice(0, 8)
  const clash = db.prepare(`SELECT 1 FROM requests WHERE session = ? AND substr(id, 1, 8) = ? AND id <> ? LIMIT 1`).get(session, prefix, id)
  return clash ? id : prefix
}
const brief = (db: Database.Database, row: Pick<RequestRow, 'id' | 'session' | 'state' | 'title' | 'note'>): RequestBrief =>
  ({ id: row.id, short: shortFor(db, row.session, row.id), state: row.state, title: row.title, note: row.note })
const issueText = (row: Pick<RequestRow, 'issue_repo' | 'issue_number'>): string | undefined =>
  row.issue_repo !== null && row.issue_number !== null ? `${row.issue_repo}#${row.issue_number}` : undefined

function requestTitle(title: string): string {
  const text = title.trim()
  if (!text || text.length > REQUEST_TITLE_MAX) throw new Error(`title must be 1-${REQUEST_TITLE_MAX} characters`)
  return text
}

function requestNote(note: string): string {
  const text = note.trim()
  if (text.length > REQUEST_NOTE_MAX) throw new Error(`note must be at most ${REQUEST_NOTE_MAX} characters`)
  return text
}

function getRequestRow(db: Database.Database, id: string): RequestRow | undefined {
  return db.prepare(`SELECT * FROM requests WHERE id = ?`).get(id) as RequestRow | undefined
}

// Retention (§3.2). Run at the start of every request open, as messages prune on
// send and launches on create: finished work after 30 days, replies and merges
// after one, never-finished work 30 days after its last touch, and a review
// 30 days after it was closed once its item is no longer open.
export function pruneRequests(db: Database.Database, nowMs = Date.now()): number {
  return db.prepare(`DELETE FROM requests
                      WHERE (state IN ('done', 'dropped') AND closed_at < @month)
                         OR (state IN ('reply', 'merged') AND closed_at < @day)
                         OR (state IN ('unfiled', 'open') AND updated_at < @month)
                         OR (state = 'review'
                             AND NOT EXISTS (SELECT 1 FROM items WHERE items.id = requests.item AND items.status = 'open')
                             AND COALESCE((SELECT COALESCE(resolved_at, updated_at) FROM items WHERE items.id = requests.item), closed_at) < @month)`)
    .run({ month: new Date(nowMs - REQUEST_RETENTION_MS).toISOString(), day: new Date(nowMs - REQUEST_QUICK_RETENTION_MS).toISOString() })
    .changes
}

// A session is live while its presence row is not ended and was refreshed inside
// the presence window. `serverMustRun` also asks that its server process, when
// the row names one, still runs (a crash leaves the row fresh for a while).
function sessionLive(db: Database.Database, session: string, serverMustRun: boolean, nowMs = Date.now()): boolean {
  const cutoff = new Date(nowMs - PRESENCE_STALE_MINUTES * 60000).toISOString()
  const row = db.prepare(`SELECT server_pid FROM activity WHERE session = ? AND ended_at IS NULL AND updated_at >= ?`)
    .get(session, cutoff) as { server_pid: number | null } | undefined
  if (!row) return false
  if (!serverMustRun || row.server_pid === null || !Number.isInteger(row.server_pid) || row.server_pid <= 0) return true
  try {
    process.kill(row.server_pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function openRequests(db: Database.Database, session: string): number {
  return db.prepare(`SELECT count(*) FROM requests WHERE session = ? AND state IN ('unfiled', 'open')`).pluck().get(session) as number
}

/**
 * The prompt hook's door (PR 3). One .immediate() transaction: it prunes, checks
 * the cap, copies project, stream and agent from the target's live presence row
 * and inserts an `unfiled` request of origin `prompt`. It answers `{ ok: true, id,
 * short }`, where `short` is the full id when its first 8 characters are not unique
 * among the session's requests, or `{ ok: false, reason }` and writes nothing:
 * `bad_chat` or `bad_turn` (not a harness id), `session_not_live` (no presence row,
 * ended or stale), `reserved_project`, or `cap` (50 unfiled and open requests
 * already). The caller logs the reason (`request: cap`) and goes on.
 */
export function openPromptRequest(
  db: Database.Database,
  input: { session: string; chat: string; turn?: string | null; midturn?: boolean },
): OpenPromptResult {
  if (!REQUEST_CHAT.test(input.chat)) return { ok: false, reason: 'bad_chat' }
  if (input.turn !== undefined && input.turn !== null && !REQUEST_ID_TEXT.test(input.turn)) return { ok: false, reason: 'bad_turn' }
  return db.transaction((): OpenPromptResult => {
    const nowMs = Date.now()
    pruneRequests(db, nowMs)
    const cutoff = new Date(nowMs - PRESENCE_STALE_MINUTES * 60000).toISOString()
    const presence = db.prepare(`SELECT project, stream, agent FROM activity WHERE session = ? AND ended_at IS NULL AND updated_at >= ?`)
      .get(input.session, cutoff) as { project: string; stream: string; agent: string } | undefined
    if (!presence) return { ok: false, reason: 'session_not_live' }
    if (isReservedProject(presence.project)) return { ok: false, reason: 'reserved_project' }
    if (openRequests(db, input.session) >= REQUEST_MAX_OPEN) return { ok: false, reason: 'cap' }
    const id = randomUUID()
    const now = new Date(nowMs).toISOString()
    db.prepare(`INSERT INTO requests (id, project, stream, agent, session, chat, turn, midturn, origin, state, opened_at, updated_at)
                VALUES (@id, @project, @stream, @agent, @session, @chat, @turn, @midturn, 'prompt', 'unfiled', @now, @now)`)
      .run({ id, ...presence, session: input.session, chat: input.chat, turn: input.turn ?? null, midturn: input.midturn ? 1 : null, now })
    return { ok: true, id, short: shortFor(db, input.session, id) }
  }).immediate()
}

/**
 * The agent's own declaration (the `request` tool's `open`): an `open` request of
 * origin `agent`, in the scope the tool inferred. Past 50 unfiled and open ones
 * the session gets `too_many_open`.
 */
export function openAgentRequest(
  db: Database.Database,
  input: { session: string; project: string; stream: string; agent: string; title: string; note?: string; issue?: IssueLink | null },
): { ok: true; request: RequestBrief } | { ok: false; reason: 'too_many_open' | 'title_required' } {
  if (isReservedProject(input.project)) throw new Error(`project "${input.project}" is reserved for Agent Inbox; agents cannot open requests there`)
  if (input.title.trim() === '') return { ok: false, reason: 'title_required' }
  const title = requestTitle(input.title)
  const note = requestNote(input.note ?? '')
  const link = issueLinkColumns(input.issue ?? null)
  return db.transaction((): { ok: true; request: RequestBrief } | { ok: false; reason: 'too_many_open' | 'title_required' } => {
    const nowMs = Date.now()
    pruneRequests(db, nowMs)
    if (openRequests(db, input.session) >= REQUEST_MAX_OPEN) return { ok: false, reason: 'too_many_open' }
    const id = randomUUID()
    const now = new Date(nowMs).toISOString()
    db.prepare(`INSERT INTO requests (id, project, stream, agent, session, origin, state, title, note, issue_repo, issue_number, opened_at, filed_at, updated_at)
                VALUES (@id, @project, @stream, @agent, @session, 'agent', 'open', @title, @note, @issue_repo, @issue_number, @now, @now, @now)`)
      .run({ id, project: input.project, stream: input.stream, agent: input.agent, session: input.session, title, note, issue_repo: link.repo, issue_number: link.number, now })
    return { ok: true, request: brief(db, { id, session: input.session, state: 'open', title, note }) }
  }).immediate()
}

/**
 * An id is the full id or a prefix of at least 8 characters that is unique among
 * the session's own requests, whatever their states. Another session's request
 * is `not_found`, by full id or prefix.
 */
export function resolveRequestId(
  db: Database.Database,
  session: string,
  id: string,
): { ok: true; id: string } | { ok: false; reason: 'not_found' | 'ambiguous_id' } {
  if (!REQUEST_ID_PREFIX.test(id)) return { ok: false, reason: 'not_found' }
  const found = db.prepare(`SELECT id FROM requests WHERE session = @session AND substr(id, 1, @length) = @id ORDER BY id LIMIT 2`)
    .pluck().all({ session, length: id.length, id }) as string[]
  if (found.length === 0) return { ok: false, reason: 'not_found' }
  if (found.length > 1) return { ok: false, reason: 'ambiguous_id' }
  return { ok: true, id: found[0]! }
}

/** This session's unfiled and open requests, oldest first, at most one page, and how many are past it. */
export function listSessionRequests(db: Database.Database, session: string): { requests: RequestSummary[]; more: number } {
  const rows = db.prepare(`SELECT * FROM requests WHERE session = ? AND state IN ('unfiled', 'open') ORDER BY opened_at ASC, id ASC`)
    .all(session) as RequestRow[]
  return {
    requests: rows.slice(0, REQUEST_PAGE).map((row) => {
      const issue = issueText(row)
      return { ...brief(db, row), ...(issue ? { issue } : {}), origin: row.origin, opened_at: row.opened_at, updated_at: row.updated_at }
    }),
    more: Math.max(0, rows.length - REQUEST_PAGE),
  }
}

type RequestLookup = { ok: true; row: RequestRow } | { ok: false; reason: 'not_found' | 'ambiguous_id' }

function lookupRequest(db: Database.Database, session: string, id: string): RequestLookup {
  const resolved = resolveRequestId(db, session, id)
  if (!resolved.ok) return resolved
  return { ok: true, row: getRequestRow(db, resolved.id)! }
}

/**
 * `file`: an `unfiled` request becomes `open` (as new, with a title), `merged`
 * into an open request of this session (as part_of; its note becomes the
 * parent's note and the parent's updated_at moves) or `reply` (closed at once).
 * A request that is not `unfiled` answers `not_unfiled` with its state, so a
 * repeated call is harmless.
 */
export function fileRequest(
  db: Database.Database,
  input: { session: string; id: string; as: 'new' | 'part_of' | 'reply'; title?: string; parent?: string; issue?: IssueLink | null; note?: string },
): RequestChange {
  return db.transaction((): RequestChange => {
    const found = lookupRequest(db, input.session, input.id)
    if (!found.ok) return found
    const row = found.row
    if (row.state !== 'unfiled') return { ok: false, reason: 'not_unfiled', state: row.state }
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    if (input.as === 'new') {
      if (input.title === undefined || input.title.trim() === '') return { ok: false, reason: 'title_required' }
      const title = requestTitle(input.title)
      const note = requestNote(input.note ?? '')
      const link = issueLinkColumns(input.issue ?? null)
      db.prepare(`UPDATE requests SET state = 'open', title = @title, note = @note, issue_repo = @issue_repo, issue_number = @issue_number,
                         filed_at = @now, updated_at = @now, revision = revision + 1 WHERE id = @id`)
        .run({ id: row.id, title, note, issue_repo: link.repo, issue_number: link.number, now })
    } else if (input.as === 'part_of') {
      const named = input.parent === undefined ? undefined : lookupRequest(db, input.session, input.parent)
      if (named && !named.ok && named.reason === 'ambiguous_id') return named
      if (!named || !named.ok || named.row.state !== 'open' || named.row.id === row.id) return { ok: false, reason: 'parent_not_open' }
      const note = input.note === undefined ? undefined : requestNote(input.note)
      db.prepare(`UPDATE requests SET note = COALESCE(@note, note), updated_at = @now, revision = revision + 1 WHERE id = @parent`)
        .run({ parent: named.row.id, note: note === undefined || note === '' ? null : note, now })
      db.prepare(`UPDATE requests SET state = 'merged', parent = @parent, filed_at = @now, closed_at = @now, updated_at = @now, revision = revision + 1 WHERE id = @id`)
        .run({ id: row.id, parent: named.row.id, now })
    } else {
      db.prepare(`UPDATE requests SET state = 'reply', filed_at = @now, closed_at = @now, updated_at = @now, revision = revision + 1 WHERE id = @id`)
        .run({ id: row.id, now })
    }
    return { ok: true, request: brief(db, getRequestRow(db, row.id)!) }
  }).immediate()
}

/**
 * `update`: an `open` request's note, title or issue. A field left out is kept;
 * a note of "" and an issue of null clear theirs. A call that names none writes
 * nothing.
 */
export function updateRequest(
  db: Database.Database,
  input: { session: string; id: string; note?: string; title?: string; issue?: IssueLink | null },
): RequestChange {
  const title = input.title === undefined ? undefined : requestTitle(input.title)
  const note = input.note === undefined ? undefined : requestNote(input.note)
  return db.transaction((): RequestChange => {
    const found = lookupRequest(db, input.session, input.id)
    if (!found.ok) return found
    const row = found.row
    if (row.state !== 'open') return { ok: false, reason: 'not_open', state: row.state }
    if (title === undefined && note === undefined && input.issue === undefined) return { ok: true, request: brief(db, row) }
    const link = input.issue === undefined ? null : issueLinkColumns(input.issue)
    db.prepare(`UPDATE requests SET title = COALESCE(@title, title), note = COALESCE(@note, note),
                       issue_repo = CASE WHEN @setIssue = 1 THEN @issue_repo ELSE issue_repo END,
                       issue_number = CASE WHEN @setIssue = 1 THEN @issue_number ELSE issue_number END,
                       updated_at = @now, revision = revision + 1 WHERE id = @id`)
      .run({
        id: row.id, title: title ?? null, note: note ?? null, setIssue: input.issue === undefined ? 0 : 1,
        issue_repo: link?.repo ?? null, issue_number: link?.number ?? null, now: new Date().toISOString(),
      })
    return { ok: true, request: brief(db, getRequestRow(db, row.id)!) }
  }).immediate()
}

/** The scope fields `flag` stamps on an item, which a request's item carries too. */
export interface RequestItemScope {
  /** the scope at close, as `flag` takes it: the item is in the project the session is in now */
  project?: string
  stream?: string
  agent?: string
  repo?: string | null
  issue_ref?: number | null
  head_repo?: string | null
  repo_root?: string | null
}

// The item a close writes carries the scope at CLOSE, every field from that one moment, as
// `flag` stamps its items; the request row keeps the project and stream it opened in. With no
// scope given the item falls back to the request's own project, stream and agent.
function itemScope(row: RequestRow, scope: RequestItemScope = {}): Pick<NewItem, 'project' | 'stream' | 'agent' | 'session' | 'repo' | 'issue_ref' | 'head_repo' | 'repo_root'> {
  return {
    project: scope.project ?? row.project, stream: scope.stream ?? row.stream, agent: scope.agent ?? row.agent, session: row.session,
    repo: scope.repo ?? null, issue_ref: scope.issue_ref ?? null, head_repo: scope.head_repo ?? null, repo_root: scope.repo_root ?? null,
  }
}

/**
 * `close`: an `open` request (or an `unfiled` one, given a title, which files it
 * as new in the same transaction) ends as `done`, `dropped` or, with `review`
 * and a real next step, `review`. One .immediate() transaction writes the
 * request and its item, so neither exists without the other: `done` inserts a
 * resolved outcome item (no dedupe, so Just landed and History show it), `review`
 * inserts an open hand-off item (§3.1) in Needs you, `dropped` writes none.
 * `requests.item` names the item.
 */
export function closeRequest(
  db: Database.Database,
  input: {
    session: string; id: string; outcome: string; state?: 'done' | 'dropped'; review?: boolean; next_step?: string; title?: string
    scope?: RequestItemScope
  },
): RequestChange {
  const outcome = input.outcome.trim()
  if (!outcome || outcome.length > REQUEST_OUTCOME_MAX) throw new Error(`outcome must be 1-${REQUEST_OUTCOME_MAX} characters`)
  const nextStep = (input.next_step ?? '').trim()
  if (nextStep.length > REQUEST_NEXT_STEP_MAX) throw new Error(`next_step must be at most ${REQUEST_NEXT_STEP_MAX} characters`)
  const title = input.title !== undefined && input.title.trim() !== '' ? requestTitle(input.title) : undefined
  const review = input.review === true
  return db.transaction((): RequestChange => {
    const found = lookupRequest(db, input.session, input.id)
    if (!found.ok) return found
    const row = found.row
    if (row.state === 'unfiled') {
      if (title === undefined) return { ok: false, reason: 'title_required' }
    } else if (row.state !== 'open') {
      return { ok: false, reason: 'not_open', state: row.state }
    }
    if (review && input.state === 'dropped') return { ok: false, reason: 'review_cannot_be_dropped' }
    // a next step that says "No action" asks nothing of the person, so it is no hand-off
    if (review && !isHandoffInput('done', nextStep)) return { ok: false, reason: 'next_step_required' }
    const now = new Date().toISOString()
    const finalTitle = title ?? row.title
    const state: RequestState = review ? 'review' : input.state === 'dropped' ? 'dropped' : 'done'
    let item: string | null = null
    if (review) {
      item = insertItemRow(db, { ...itemScope(row, input.scope), kind: 'done', title: finalTitle, detail: outcome, next_step: nextStep }, true)
    } else if (state === 'done') {
      item = insertItemRow(db, { ...itemScope(row, input.scope), kind: 'done', title: finalTitle, next_step: 'No action' }, false)
      db.prepare(`UPDATE items SET status = 'resolved', resolved_at = @now, outcome = @outcome, outcome_at = @now WHERE id = @id`)
        .run({ id: item, outcome, now })
    }
    db.prepare(`UPDATE requests SET state = @state, title = @title, outcome = @outcome, next_step = @next_step, item = @item,
                       filed_at = COALESCE(filed_at, @now), closed_at = @now, updated_at = @now, revision = revision + 1
                 WHERE id = @id`)
      .run({ id: row.id, state, title: finalTitle, outcome, next_step: review ? nextStep : '', item, now })
    return { ok: true, request: brief(db, getRequestRow(db, row.id)!) }
  }).immediate()
}

// A hand-off item that is closed settles the review request linked to it:
// `done` (closed from then: its 30 days and its 24 hours in the panel run from
// the settlement), with `acked_at` only when the person pressed Acknowledge. Called inside
// the closing statement's own transaction, so the item and the request move
// together. A request already settled, or in any other state, is left alone.
function settleLinkedRequest(db: Database.Database, itemId: string, acknowledged: boolean, now: string): void {
  db.prepare(`UPDATE requests SET state = 'done', acked_at = CASE WHEN @acked = 1 THEN COALESCE(acked_at, @now) ELSE acked_at END,
                     closed_at = @now, updated_at = @now, revision = revision + 1
               WHERE item = @item AND state = 'review'`)
    .run({ item: itemId, acked: acknowledged ? 1 : 0, now })
}

/**
 * The reviews this session's person acknowledged since the last delivery, each
 * handed over once: `ack_delivered_at` is stamped (COALESCE, so the first stamp
 * stays) in the same statement that reads them. A resolve or a dismiss is not an
 * acknowledgement and is never delivered. A subagent's poll can take one first;
 * that is acceptable because it is informational.
 */
export function markAcksDelivered(db: Database.Database, session: string): Array<{ id: string; short: string; title: string; acked_at: string }> {
  const rows = db.prepare(`UPDATE requests SET ack_delivered_at = COALESCE(ack_delivered_at, @now)
                            WHERE session = @session AND acked_at IS NOT NULL AND ack_delivered_at IS NULL
                        RETURNING id, title, acked_at`)
    .all({ session, now: new Date().toISOString() }) as Array<{ id: string; title: string; acked_at: string }>
  return rows
    .sort((a, b) => (a.acked_at < b.acked_at ? -1 : a.acked_at > b.acked_at ? 1 : a.id < b.id ? -1 : 1))
    .map((row) => ({ id: row.id, short: shortFor(db, session, row.id), title: row.title, acked_at: row.acked_at }))
}

/**
 * What a Claude Code hook may know about the unfiled requests of its linked
 * servers: ids, the turn they opened in and their `midturn` flag, oldest first.
 * Never a title or a note, and never the chat.
 */
export function listUnfiledRequests(
  db: Database.Database,
  sessions: readonly string[],
): Array<{ id: string; short: string; session: string; turn: string | null; midturn: boolean; opened_at: string }> {
  if (sessions.length === 0) return []
  const rows = db.prepare(`SELECT id, session, turn, midturn, opened_at FROM requests
                            WHERE state = 'unfiled' AND session IN (SELECT value FROM json_each(?))
                            ORDER BY opened_at ASC, id ASC`)
    .all(JSON.stringify(sessions)) as Array<{ id: string; session: string; turn: string | null; midturn: number | null; opened_at: string }>
  return rows.map((row) => ({ id: row.id, short: shortFor(db, row.session, row.id), session: row.session, turn: row.turn, midturn: row.midturn === 1, opened_at: row.opened_at }))
}

/**
 * The one way a request changes session (§3.8). One .immediate() transaction
 * moves the `unfiled` and `open` requests of `chat` whose session is not `to`
 * and is not live (ended, older than the presence window, absent, or with a dead
 * server process) onto `to`, which must be live itself. A live session's
 * requests are never taken. Only the address and the revision change.
 */
export function adoptChatRequests(db: Database.Database, input: { chat: string; to: string }): { moved: string[] } {
  if (!REQUEST_CHAT.test(input.chat)) return { moved: [] }
  return db.transaction((): { moved: string[] } => {
    if (!sessionLive(db, input.to, true)) return { moved: [] }
    const rows = db.prepare(`SELECT id, session FROM requests WHERE chat = ? AND state IN ('unfiled', 'open') AND session <> ?`)
      .all(input.chat, input.to) as Array<{ id: string; session: string }>
    const live = new Map<string, boolean>()
    const moved: string[] = []
    for (const row of rows) {
      if (!live.has(row.session)) live.set(row.session, sessionLive(db, row.session, true))
      if (live.get(row.session)) continue
      db.prepare(`UPDATE requests SET session = ?, revision = revision + 1 WHERE id = ?`).run(input.to, row.id)
      moved.push(row.id)
    }
    return { moved: moved.sort() }
  }).immediate()
}

/** A request as the viewer reads it (GET /api/requests, PR 4): never its chat, turn or delivery stamp. */
export interface RequestView {
  id: string
  short: string
  project: string
  stream: string
  agent: string
  session: string
  origin: RequestOrigin
  state: RequestState
  title: string
  note: string
  outcome: string
  next_step: string
  parent: string | null
  issue?: string
  item: string | null
  revision: number
  opened_at: string
  filed_at: string | null
  updated_at: string
  closed_at: string | null
  acked_at: string | null
}

const RECENT_CLOSED_REQUESTS = 100

/**
 * The viewer's read: the `unfiled`, `open` and `review` requests oldest first,
 * and the `done` and `dropped` ones closed in the last 24 hours, newest first, at
 * most 100. `reply` and `merged` are never served. A `review` whose item is no
 * longer open (an older server resolved or dismissed it, and so settled nothing)
 * reads as `done`, closed when the item was.
 */
export function listRequests(db: Database.Database): { open: RequestView[]; closed: RequestView[] } {
  const nowMs = Date.now()
  const rows = db.prepare(`SELECT r.*, i.status AS item_status, COALESCE(i.resolved_at, i.updated_at) AS item_closed_at
                             FROM requests r LEFT JOIN items i ON i.id = r.item
                            WHERE r.state IN ('unfiled', 'open', 'review')
                               OR (r.state IN ('done', 'dropped') AND r.closed_at >= @cutoff)`)
    .all({ cutoff: new Date(nowMs - REQUEST_QUICK_RETENTION_MS).toISOString() }) as Array<RequestRow & { item_status: string | null; item_closed_at: string | null }>
  const open: RequestView[] = []
  const closed: RequestView[] = []
  for (const { item_status, item_closed_at, chat: _chat, turn: _turn, midturn: _midturn, ack_delivered_at: _delivered, issue_repo, issue_number, ...row } of rows) {
    const settled = row.state === 'review' && item_status !== 'open'
    const view: RequestView = {
      ...row, short: shortFor(db, row.session, row.id), ...(settled ? { state: 'done' as const, closed_at: item_closed_at ?? row.closed_at } : {}),
      ...(issueText({ issue_repo, issue_number }) ? { issue: issueText({ issue_repo, issue_number }) } : {}),
    }
    if (view.state === 'done' || view.state === 'dropped') {
      if (view.closed_at !== null && view.closed_at >= new Date(nowMs - REQUEST_QUICK_RETENTION_MS).toISOString()) closed.push(view)
    } else {
      open.push(view)
    }
  }
  const byOpened = (a: RequestView, b: RequestView): number => (a.opened_at < b.opened_at ? -1 : a.opened_at > b.opened_at ? 1 : a.id < b.id ? -1 : 1)
  const byClosed = (a: RequestView, b: RequestView): number => (a.closed_at! < b.closed_at! ? 1 : a.closed_at! > b.closed_at! ? -1 : a.id < b.id ? 1 : -1)
  return { open: open.sort(byOpened), closed: closed.sort(byClosed).slice(0, RECENT_CLOSED_REQUESTS) }
}

/**
 * The viewer's Close for a request whose chat is gone (§3.7): dropped, with the
 * outcome "Closed from Agent Inbox", pinned to the revision the person saw.
 * Refused while its session is live, and for anything but an unfiled or open
 * request. Writes no item.
 */
export function dropOrphanRequest(
  db: Database.Database,
  input: { id: string; revision: number },
): { ok: true } | { ok: false; reason: 'not_found' | 'not_open' | 'session_live' | 'revision_changed' } {
  return db.transaction((): { ok: true } | { ok: false; reason: 'not_found' | 'not_open' | 'session_live' | 'revision_changed' } => {
    const row = getRequestRow(db, input.id)
    if (!row) return { ok: false, reason: 'not_found' }
    if (row.state !== 'unfiled' && row.state !== 'open') return { ok: false, reason: 'not_open' }
    if (sessionLive(db, row.session, true)) return { ok: false, reason: 'session_live' }
    if (row.revision !== input.revision) return { ok: false, reason: 'revision_changed' }
    const now = new Date().toISOString()
    db.prepare(`UPDATE requests SET state = 'dropped', outcome = 'Closed from Agent Inbox', filed_at = COALESCE(filed_at, @now),
                       closed_at = @now, updated_at = @now, revision = revision + 1 WHERE id = @id`)
      .run({ id: row.id, now })
    return { ok: true }
  }).immediate()
}

// ── activity spans: truthful claim intervals, read-only for the dashboard ────
//
// `activity` is presence — one row per session, overwritten in place, with no
// history. A span records WHEN a meaningful, non-idle `doing` claim started and
// (once it ends) stopped, so a dashboard can draw "who worked on what, when"
// without changing a single bit of the existing attention/liveness semantics
// above. A span is additive and derived: nothing here is read by
// `listActivity`, `classifyLiveness` or any attention path.
//
// "Meaningful" mirrors the exact `last_doing` predicate already in
// `upsertActivityTxn`: a live claim (`claim !== false`), not idle, and a
// `doing` that is neither empty nor the synthetic `'open'` placeholder.
// Registration (`claim: false`) never reaches span code at all — see the call
// site in `upsertActivityTxn`.
export interface ActivitySpan {
  id: number
  session: string
  project: string
  stream: string
  agent: string
  doing: string
  started_at: string
  last_active_at: string
  ended_at: string | null
  /**
   * `ended_at` when the span is closed. For a still-open span: `null` while it
   * is genuinely warm (still within `CLAIM_COLD_MS` of `last_active_at`), or
   * the read-time cold cap (`last_active_at + CLAIM_COLD_MS`) once it has gone
   * stale without anything (a heartbeat, a call, a clean exit) closing it —
   * the kill-9 case. Never mutates the row; purely a read-time projection.
   * #744: a held claim's span stays warm, and caps no earlier than, its hold.
   */
  effective_ended_at: string | null
}

// A crash, a `kill -9`, a laptop closing mid-task — none of them call
// `endActivity`. Without a cap, that open span would silently claim work all
// the way up to whenever `listActivitySpans` happens to be read. The cap
// matches `recordActivityCall`'s and `listActivity`'s own decay: an untouched
// claim is only ever truthful up to `last_active_at + CLAIM_COLD_MS`.
//
// #744: or up to its hold, when that is later, as `listActivity` keeps the claim.
interface SpanEnds { last_active_at: string; held_until: string | null }

function cappedSpanEnd(span: SpanEnds, nowMs: number): string {
  const cap = Math.max(Date.parse(span.last_active_at) + CLAIM_COLD_MS, Date.parse(span.held_until ?? '') || -Infinity)
  return cap < nowMs ? new Date(cap).toISOString() : new Date(nowMs).toISOString()
}

// Past the cold cutoff and not held: what `listActivity` shows as no longer working.
function spanIsStale(span: SpanEnds, nowMs: number): boolean {
  return span.last_active_at < claimCutoff(nowMs) && !(span.held_until !== null && span.held_until > new Date(nowMs).toISOString())
}

type OpenSpan = Pick<ActivitySpan, 'id' | 'project' | 'stream' | 'agent' | 'doing' | 'last_active_at'> & { held_until: string | null }

function openSpan(db: Database.Database, session: string): OpenSpan | undefined {
  return db
    .prepare(`SELECT id, project, stream, agent, doing, last_active_at, held_until FROM activity_spans WHERE session = ? AND ended_at IS NULL`)
    .get(session) as OpenSpan | undefined
}

function closeOpenSpan(db: Database.Database, session: string, nowMs: number): void {
  const open = openSpan(db, session)
  if (!open) return
  db.prepare(`UPDATE activity_spans SET ended_at = ? WHERE id = ?`).run(cappedSpanEnd(open, nowMs), open.id)
}

interface ClaimSpanInput {
  session: string
  project: string
  stream: string
  agent: string
  doing: string
  isMeaningful: boolean
  holdUntil: string | null
  nowIso: string
  nowMs: number
}

// The one place that decides span lifecycle for a real (`claim !== false`)
// activity write. There are exactly four outcomes, and the "stale" case is not
// a fifth branch bolted on — it falls out of comparing against the SAME cold
// cutoff `recordActivityCall`/`listActivity` already use:
//   • no open span, meaningful doing   → open one
//   • no open span, not meaningful     → nothing to do
//   • open span, same doing in the same scope (project, stream, agent), still
//     warm → same live claim: bump last_active_at, no new row
//   • open span, otherwise (doing or scope changed, now idle/open/done, OR the
//     prior span already went cold) → close the prior span truthfully (capped,
//     so a stale close can never read as "worked until now") and, if this write
//     is itself meaningful, open a fresh span — this is also how a claim
//     reasserted after a cold gap gets its own new interval instead of
//     silently extending the old one across the gap.
// Scope is part of a claim's identity (#162). Presence takes the latest scope on
// every write, so comparing `doing` alone kept crediting a claim re-reported after
// register() or a branch checkout to the OLD project and stream.
// #744: the span takes this write's hold as `activity.claim_hold_until` does, so
// a claim that lists no running child clears it.
function transitionClaimSpan(db: Database.Database, input: ClaimSpanInput): void {
  const { session, project, stream, agent, doing, isMeaningful, holdUntil, nowIso, nowMs } = input
  const open = openSpan(db, session)
  if (open) {
    const sameScope = open.project === project && open.stream === stream && open.agent === agent
    const sameLiveClaim = isMeaningful && open.doing === doing && sameScope && !spanIsStale(open, nowMs)
    if (sameLiveClaim) {
      db.prepare(`UPDATE activity_spans SET last_active_at = ?, held_until = ? WHERE id = ?`).run(nowIso, holdUntil, open.id)
      return
    }
    db.prepare(`UPDATE activity_spans SET ended_at = ? WHERE id = ?`).run(cappedSpanEnd(open, nowMs), open.id)
  }
  if (isMeaningful) {
    db.prepare(
      `INSERT INTO activity_spans (session, project, stream, agent, doing, started_at, last_active_at, ended_at, held_until)
       VALUES (@session, @project, @stream, @agent, @doing, @now, @now, NULL, @held_until)`,
    ).run({ session, project, stream, agent, doing, now: nowIso, held_until: holdUntil })
  }
}

// 90 days is a generous, opportunistic backstop — not a feature. It exists so
// that a crash-only session (never ended, never heartbeated again) cannot
// accumulate rows forever; it rides along on the same cleanup pass as the
// day-old `activity` sweep, so there is no separate timer or table to forget.
const ACTIVITY_SPAN_RETENTION_MS = 90 * 24 * 60 * 60000

function pruneActivitySpans(db: Database.Database, opts: { nowMs?: number } = {}): void {
  const nowMs = opts.nowMs ?? Date.now()
  const closedCutoff = new Date(nowMs - ACTIVITY_SPAN_RETENTION_MS).toISOString()
  db.prepare(`DELETE FROM activity_spans WHERE ended_at IS NOT NULL AND ended_at < ?`).run(closedCutoff)
  // A still-open span whose EFFECTIVE (capped) end already fell out of
  // retention is a kill-9 leftover: last_active_at + CLAIM_COLD_MS < cutoff,
  // and its hold (#744), if any, ended before the cutoff too.
  const staleOpenCutoff = new Date(nowMs - ACTIVITY_SPAN_RETENTION_MS - CLAIM_COLD_MS).toISOString()
  db.prepare(`DELETE FROM activity_spans WHERE ended_at IS NULL AND last_active_at < ? AND COALESCE(held_until, '') < ?`)
    .run(staleOpenCutoff, closedCutoff)
}

// Read-only, for the dashboard. `project`/`sinceMs` narrow the result, but
// deliberately by OVERLAP, not by start time: a span that started before the
// window but is still open (or closed inside it) is still relevant to "what
// happened since sinceMs", so it must not be filtered out just because it
// started earlier.
//
// The overlap runs in SQL (issue #161), so only overlapping rows are read, with
// the comparisons the old JavaScript filter made: a closed span overlaps when
// `ended_at >= since`; an open one while warm (`last_active_at >= cold`) or
// while its capped end still reaches `since`. Stamps are fixed-width
// toISOString() values, so that end (`last_active_at + CLAIM_COLD_MS`, below
// now once stale) reaches `since` exactly when `last_active_at` reaches
// `since - CLAIM_COLD_MS`. An extended-year `since` ('+010000-…') sorts below
// every four-digit stamp, so it admits every stale span, as before. `id` pins
// the tie order the old full scan produced, whatever plan the index allows.
// #744: a held span is warm while `held_until > now`, and its end is the later
// of that cap and `held_until`, so it also reaches `since` when `held_until` does.
export function listActivitySpans(
  db: Database.Database,
  opts: { project?: string; sinceMs?: number; projects?: ProjectScope } = {},
): ActivitySpan[] {
  const nowMs = Date.now()
  const cold = claimCutoff(nowMs)
  const select = `SELECT id, session, project, stream, agent, doing, started_at, last_active_at, ended_at, held_until
         FROM activity_spans
        WHERE (@project IS NULL OR project = @project)${scopeClause('project', opts.projects, '@projects')}`
  const project = opts.project ?? null
  const scoped = opts.projects === undefined ? {} : { projects: JSON.stringify(opts.projects) }
  let rows: Array<Omit<ActivitySpan, 'effective_ended_at'> & { held_until: string | null }>
  if (opts.sinceMs === undefined) {
    rows = db.prepare(`${select} ORDER BY started_at ASC, id ASC`).all({ project, ...scoped }) as typeof rows
  } else {
    const sinceDate = new Date(opts.sinceMs)
    const since = sinceDate.toISOString()
    const staleSince = /^\d{4}-/.test(since) ? new Date(sinceDate.getTime() - CLAIM_COLD_MS).toISOString() : ''
    rows = db
      .prepare(
        `${select}
          AND (ended_at >= @since
               OR (ended_at IS NULL AND (last_active_at >= @cold OR held_until > @now
                                         OR last_active_at >= @staleSince OR held_until >= @since)))
        ORDER BY started_at ASC, id ASC`,
      )
      .all({ project, since, cold, now: new Date(nowMs).toISOString(), staleSince, ...scoped }) as typeof rows
  }
  return rows.map(({ held_until, ...r }): ActivitySpan => {
    const stillOpenButStale = r.ended_at === null && spanIsStale({ last_active_at: r.last_active_at, held_until }, nowMs)
    return { ...r, effective_ended_at: r.ended_at ?? (stillOpenButStale ? cappedSpanEnd({ last_active_at: r.last_active_at, held_until }, nowMs) : null) }
  })
}

export function getBoard(db: Database.Database, project: string, title: string): BoardWithRows | undefined {
  const board = findBoard(db, project, title)
  if (!board || board.status !== 'active') return undefined
  return boardWithRows(db, board)
}

// Issue #159 — ONE board by (project, title) WHATEVER its status. The titled MCP
// tools need an archived board too: board_get hands back its CAS revisions, and
// board_upsert/board_row demand board_version before a write reactivates it.
// They used to fall back to listBoards({ status: 'archived' }), loading and
// parsing every archived board in every project to find this one; this is the
// unique-key lookup plus that board's rows. getBoard() stays active-only.
export function getBoardByTitle(db: Database.Database, project: string, title: string): BoardWithRows | undefined {
  const board = findBoard(db, project, title)
  return board ? boardWithRows(db, board) : undefined
}

function boardWithRows(db: Database.Database, board: Board): BoardWithRows {
  const rows = withUnseen(
    db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE board_id = ? ORDER BY position ASC`).all(board.id) as BoardRowRecord[],
  )
  return { ...board, rows, progress: computeProgress(rows) }
}

// ── source links: the cached live PR state, one row per (repo, branch) (#30) ──
//
// Written ONLY by the viewer process (src/prstate.ts, which shells out to `gh`);
// read by the viewer's /api/links and joined in the frontend against each item's
// own repo + stream. Keyed per BRANCH rather than per item so N items raised on
// one branch cost one `gh` call, and a merge updates all of them at once.
//
// Issue #157: a branch NAME is only unique within the repository it is pushed
// to, and `gh pr list --head` matches it in every fork. So the key is really
// (repo, branch, head_repo): the base the PR is searched in, the branch, and the
// head repository the cached PR was verified to come from. That lives in
// `source_links_by_head`. The original `source_links` table never recorded a
// head, so none of its rows can be verified (some are exactly the fork PRs #157
// is about); it is left in place only because older processes sharing this file
// still read and write it. Nothing here touches it. Changing its PRIMARY KEY in
// place would need a table rebuild, and that would break those processes'
// `ON CONFLICT(repo, branch)` upserts the moment any newer process migrated.

export interface SourcePreview {
  preview_url: string | null
  preview_environment: string | null
  preview_deployment_id: number | null
  preview_updated_at: string | null
  preview_error: string | null
}

export interface SourceLink extends SourcePreview {
  repo: string
  branch: string
  head_repo: string
  provider: string
  pr_number: number | null
  pr_url: string | null
  pr_title: string | null
  pr_state: string | null
  pr_head_sha: string | null
  pr_draft: boolean
  review_decision: string | null
  checks: string | null
  issue_number: number | null
  issue_url: string | null
  issue_title: string | null
  /**
   * issue #103: JSON `{ fetched_at, refs: [{ repo, number }] }`, every issue the
   * PR closes. Valid only while its fetched_at equals the row's: an older
   * process's upsert moves fetched_at without touching it, which unbinds it.
   */
  closing_refs: string | null
  tldr: string | null
  // when the last SUCCESSFUL fetch landed vs when we last tried at all — the
  // gap between them is exactly how stale a still-rendered good row is
  fetched_at: string | null
  checked_at: string
  error: string | null
  revision: number
}

export interface NewSourceLink extends Partial<SourcePreview> {
  repo: string
  branch: string
  // omitted means `repo` itself: the same-repository expectation
  head_repo?: string
  provider?: string
  pr_number?: number | null
  pr_url?: string | null
  pr_title?: string | null
  pr_state?: string | null
  pr_head_sha?: string | null
  pr_draft?: boolean
  review_decision?: string | null
  checks?: string | null
  issue_number?: number | null
  issue_url?: string | null
  issue_title?: string | null
  /** omitted or null: no record (a branch with no PR, or an unreadable list) */
  closing_refs?: Array<{ repo: string; number: number }> | null
  tldr?: string | null
}

export interface LinkTarget {
  repo: string
  branch: string
  // the EFFECTIVE expected head: the recorded head_repo, else `repo` itself
  head_repo: string
}

// a cache row unchecked for this long belongs to a branch nobody works on
const LINK_TTL_DAYS = 30
// hard ceiling on how many branches one refresh pass can ever consider
const MAX_LINK_TARGETS = 50

// The cache key. A '/' is legal in a slug and in a branch name, so the separator
// is a byte neither can contain (public/source.js keys its index the same way).
const linkKey = (repo: string, branch: string, head: string): string => `${repo}\u0000${branch}\u0000${head}`

// The closing references as stored: bound to the fetched_at written beside
// them. Any invalid reference voids the record, as parsePrPayload does.
function closingRefsRecord(refs: NewSourceLink['closing_refs'], fetchedAt: string): string | null {
  if (!Array.isArray(refs)) return null
  if (!refs.every((ref) => validIssueSlug(ref?.repo) && validIssueNumber(ref?.number))) return null
  return JSON.stringify({ fetched_at: fetchedAt, refs: refs.map(({ repo, number }) => ({ repo, number })) })
}

// A successful fetch: writes every field, stamps BOTH timestamps and clears the
// error. Housekeeping rides along, mirroring upsertActivity's day-old sweep.
export function upsertSourceLink(db: Database.Database, link: NewSourceLink): number {
  const now = new Date().toISOString()
  const result = db.prepare(
    `INSERT INTO source_links_by_head (repo, branch, head_repo, provider, pr_number, pr_url, pr_title, pr_state, pr_head_sha, pr_draft,
       review_decision, checks, issue_number, issue_url, issue_title, closing_refs, tldr, fetched_at, checked_at, error,
       preview_url, preview_environment, preview_deployment_id, preview_updated_at, preview_error)
     VALUES (@repo, @branch, @head_repo, @provider, @pr_number, @pr_url, @pr_title, @pr_state, @pr_head_sha, @pr_draft,
       @review_decision, @checks, @issue_number, @issue_url, @issue_title, @closing_refs, @tldr, @now, @now, NULL,
       @preview_url, @preview_environment, @preview_deployment_id, @preview_updated_at, @preview_error)
     ON CONFLICT(repo, branch, head_repo) DO UPDATE SET
       provider = @provider, pr_number = @pr_number, pr_url = @pr_url, pr_title = @pr_title,
       pr_state = @pr_state, pr_head_sha = @pr_head_sha, pr_draft = @pr_draft, review_decision = @review_decision, checks = @checks,
       issue_number = @issue_number, issue_url = @issue_url, issue_title = @issue_title, closing_refs = @closing_refs, tldr = @tldr,
       preview_url = @preview_url, preview_environment = @preview_environment,
       preview_deployment_id = @preview_deployment_id, preview_updated_at = @preview_updated_at,
       preview_error = @preview_error, revision = source_links_by_head.revision + 1,
       fetched_at = @now, checked_at = @now, error = NULL
     RETURNING revision`,
  ).get({
    repo: link.repo,
    branch: link.branch,
    head_repo: link.head_repo ?? link.repo,
    provider: link.provider ?? 'github',
    pr_number: link.pr_number ?? null,
    pr_url: link.pr_url ?? null,
    pr_title: link.pr_title ?? null,
    pr_state: link.pr_state ?? null,
    pr_head_sha: link.pr_head_sha ?? null,
    pr_draft: link.pr_draft ? 1 : 0,
    review_decision: link.review_decision ?? null,
    checks: link.checks ?? null,
    issue_number: link.issue_number ?? null,
    issue_url: link.issue_url ?? null,
    issue_title: link.issue_title ?? null,
    closing_refs: closingRefsRecord(link.closing_refs, now),
    preview_url: link.preview_url ?? null,
    preview_environment: link.preview_environment ?? null,
    preview_deployment_id: link.preview_deployment_id ?? null,
    preview_updated_at: link.preview_updated_at ?? null,
    preview_error: link.preview_error ?? null,
    tldr: link.tldr ?? null,
    now,
  }) as { revision: number }
  pruneSourceLinks(db)
  return result.revision
}

// A slow preview lookup must not overwrite a newer PR snapshot or failure.
export function setSourcePreview(
  db: Database.Database,
  target: { repo: string; branch: string; head_repo?: string; revision: number },
  preview: SourcePreview,
): boolean {
  return db.prepare(
    `UPDATE source_links_by_head SET preview_url = @preview_url, preview_environment = @preview_environment,
       preview_deployment_id = @preview_deployment_id, preview_updated_at = @preview_updated_at,
       preview_error = @preview_error, revision = revision + 1
     WHERE repo = @repo AND branch = @branch AND head_repo = @head_repo AND revision = @revision`,
  ).run({
    repo: target.repo, branch: target.branch, head_repo: target.head_repo ?? target.repo,
    revision: target.revision, ...preview,
  }).changes > 0
}

// A failed fetch keeps ordinary PR history, but invalidates its actionable
// preview: a URL whose current-head provenance cannot be refreshed is not safe
// to present as the change the human is being asked to approve.
// Every column except the key and checked_at is nullable precisely so this
// INSERT half can succeed for a branch that has never been fetched.
export function recordLinkFailure(
  db: Database.Database,
  f: { repo: string; branch: string; head_repo?: string; error: string },
): void {
  db.prepare(
    `INSERT INTO source_links_by_head (repo, branch, head_repo, checked_at, error) VALUES (@repo, @branch, @head_repo, @now, @error)
     ON CONFLICT(repo, branch, head_repo) DO UPDATE SET checked_at = @now, error = @error,
       preview_url = NULL, preview_environment = NULL, preview_deployment_id = NULL,
       preview_updated_at = NULL, preview_error = NULL, revision = source_links_by_head.revision + 1`,
  ).run({ repo: f.repo, branch: f.branch, head_repo: f.head_repo ?? f.repo, error: f.error, now: new Date().toISOString() })
}

// ── what a friend's card may make this Mac look up (shared project) ──────────
//
// The hub looks up GitHub with the owner's own sign-in. A card or plan with a `person` (a friend's, never the
// owner's) may name any repository, so it counts only where its repository is one an OWNER card or plan in the
// same project uses (the rule src/shared-calls.ts applies when it writes, checked again here because the owner
// may stop using a repository later). `repo` must be set; `head_repo` and a plan's pin repository, when set, pass
// too. The owner's own cards are never filtered.

/** SQL: an owner's card or plan of `project` uses the repository in `repo` (both are SQL expressions). */
const OWNER_USES = (repo: string, project: string): string =>
  `(EXISTS (SELECT 1 FROM items ow WHERE ow.project = ${project} AND ow.person IS NULL AND lower(ow.repo) = lower(${repo}))
    OR EXISTS (SELECT 1 FROM boards ow WHERE ow.project = ${project} AND ow.person IS NULL AND lower(ow.repo) = lower(${repo})))`

/** SQL: whether the optional repository in `repo` is empty or one the owner uses in `project`. */
const EMPTY_OR_OWNER = (repo: string, project: string): string => `(${repo} IS NULL OR ${repo} = '' OR ${OWNER_USES(repo, project)})`

/** SQL: the item or plan `alias` is the owner's, or its repositories pass the rule above. */
const LOOKUP_OK = (alias: string, pin = false): string =>
  `(${alias}.person IS NULL OR (${alias}.repo IS NOT NULL AND ${alias}.repo <> '' AND ${OWNER_USES(`${alias}.repo`, `${alias}.project`)}
    AND ${EMPTY_OR_OWNER(`${alias}.head_repo`, `${alias}.project`)}${pin ? ` AND ${EMPTY_OR_OWNER(`${alias}.issue_pin_repo`, `${alias}.project`)}` : ''}))`

// #701: with a guest's projects, only the branches their items and plans record, matched as
// listLinkTargets matches a branch to its cache row (two projects on one branch share its chip)
export function listSourceLinks(db: Database.Database, projects?: ProjectScope): SourceLink[] {
  const recorded = (table: string) => `EXISTS (SELECT 1 FROM ${table} e WHERE e.repo = s.repo AND e.stream = s.branch
    AND COALESCE(NULLIF(e.head_repo, ''), e.repo) = s.head_repo AND ${LOOKUP_OK('e')}${scopeClause('e.project', projects)})`
  const shared = projects === undefined ? '' : ` WHERE ${recorded('items')} OR ${recorded('boards')}`
  const rows = db.prepare(`SELECT * FROM source_links_by_head s${shared} ORDER BY repo ASC, branch ASC, head_repo ASC`)
    .all(...scopeParam(projects), ...scopeParam(projects)) as Array<
    Omit<SourceLink, 'pr_draft'> & { pr_draft: number | null }
  >
  const active = rows.some((r) => r.preview_url)
    ? new Set(listLinkTargets(db).map((target) => linkKey(target.repo, target.branch, target.head_repo)))
    : null
  return rows.map((r) => ({
    ...r,
    pr_draft: r.pr_draft === 1,
    ...((r.preview_url && !active?.has(linkKey(r.repo, r.branch, r.head_repo))) ? {
      preview_url: null, preview_environment: null, preview_deployment_id: null,
      preview_updated_at: null, preview_error: null,
    } : {}),
  }))
}

// Which (repo, branch, head_repo) triples are worth spending a `gh` call on: the
// branches OPEN items and ACTIVE boards actually sit on, with the repository each
// expects its PR's head to come from (#157). A row that recorded no head (every
// row written before #157, or one with no github.com push remote or origin)
// expects a same-repository PR: its effective head is its own base `repo`. A
// resolved item's branch stops being refreshed but keeps whatever it last cached.
// A `gh pr checkout` branch of a fork PR without maintainer edits (#183)
// recorded the pull request ref it tracks, `refs/pull/<n>/head`, as its head.
// It names no repository, so no listed PR could verify: it is no target at all,
// and with no cache row its items show no PR chip.
//
// #32 × #30: a project the human CLOSED is retired from the poller too — it kept
// spawning a `gh` subprocess every 60s and kept eating the shared per-tick budget,
// diluting the refresh rate for projects still in use. Its cached chips survive
// untouched, so a peek still shows what it last knew. The closed set is DERIVED,
// so this asks closedProjects() rather than reading closed_at: a project that
// un-closed itself when an agent flagged in it resumes polling with no other
// change. A branch a closed project SHARES with a live one keeps being refreshed —
// the live project is still rendering that chip.
//
// Shared project: the owner's cards and plans only. A friend's branch is stored with its person's
// prefix (`p_…/`), so it never names a real branch, and its rows must not crowd the owner's out
// of the MAX_LINK_TARGETS cut.
export function listLinkTargets(db: Database.Database): LinkTarget[] {
  const rows = db
    .prepare(
      `SELECT project, repo, stream AS branch, COALESCE(NULLIF(head_repo, ''), repo) AS head_repo
         FROM items e  WHERE status = 'open'   AND repo IS NOT NULL AND repo <> '' AND stream <> '' AND e.person IS NULL
       UNION
       SELECT project, repo, stream AS branch, COALESCE(NULLIF(head_repo, ''), repo) AS head_repo
         FROM boards e WHERE status = 'active' AND repo IS NOT NULL AND repo <> '' AND stream <> '' AND e.person IS NULL
       ORDER BY repo ASC, branch ASC, head_repo ASC`,
    )
    .all() as Array<LinkTarget & { project: string }>
  const closed = new Set(closedProjects(db))
  // the UNION dedupes per project; the cache key is the triple, so the collapse
  // to one target per (repo, branch, head_repo) happens here instead
  const seen = new Set<string>()
  const targets: LinkTarget[] = []
  for (const row of rows) {
    if (closed.has(row.project)) continue
    if (row.head_repo.startsWith('refs/pull/')) continue
    const key = linkKey(row.repo, row.branch, row.head_repo)
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({ repo: row.repo, branch: row.branch, head_repo: row.head_repo })
  }
  return targets.slice(0, MAX_LINK_TARGETS)
}

export function pruneSourceLinks(db: Database.Database, opts: { nowMs?: number } = {}): void {
  const cutoff = new Date((opts.nowMs ?? Date.now()) - LINK_TTL_DAYS * 24 * 60 * 60000).toISOString()
  db.prepare(`DELETE FROM source_links_by_head WHERE checked_at < ?`).run(cutoff)
}

// ── a joined project on the friend's Mac (shared project, PR 3) ────────────────
// The SQL of src/shared-local.ts, which checks every value before it reaches these.

export interface JoinedProjectRow { project: string; hub: string; hub_label: string; hub_project: string; joined_at: string }

/** Joins `project` to `hubProject` on hub `hub` under pairing `pairing`, replacing an earlier join of the same project. */
export function putJoinedProject(db: Database.Database, row: JoinedProjectRow & { pairing: string }): void {
  db.prepare(`INSERT INTO joined_projects (project, hub, hub_label, hub_project, joined_at, pairing)
              VALUES (@project, @hub, @hub_label, @hub_project, @joined_at, @pairing)
              ON CONFLICT(project) DO UPDATE SET hub = excluded.hub, hub_label = excluded.hub_label,
                hub_project = excluded.hub_project, joined_at = excluded.joined_at, pairing = excluded.pairing`).run(row)
}

export function getJoinedProject(db: Database.Database, project: string): JoinedProjectRow | null {
  return (db.prepare(`SELECT project, hub, hub_label, hub_project, joined_at FROM joined_projects WHERE project = ?`).get(project) as JoinedProjectRow | undefined) ?? null
}

/** The joins made under pairing `pairing`, by project. */
export function listJoinedProjects(db: Database.Database, pairing: string): Array<{ project: string; hub: string; hub_project: string }> {
  return db.prepare(`SELECT project, hub, hub_project FROM joined_projects WHERE pairing = ? ORDER BY project`).all(pairing) as Array<{ project: string; hub: string; hub_project: string }>
}

/**
 * Drops the join of one project, the joins of pairing `pairing` to hub `hub`, or those of `pairing` to any hub
 * but `except` (every hub when null), and closes their open asks, in one transaction; the number of joins dropped.
 */
export function dropJoinedProjects(
  db: Database.Database, by: { project: string } | { pairing: string; hub: string } | { pairing: string; except: string | null }, now: string,
): number {
  const where = 'project' in by ? 'project = @project' : 'hub' in by ? 'pairing = @pairing AND hub = @hub' : 'pairing = @pairing AND hub IS NOT @except'
  return db.transaction((): number => {
    db.prepare(`UPDATE shared_asks SET closed_at = @now
                 WHERE closed_at IS NULL AND project IN (SELECT project FROM joined_projects WHERE ${where})`).run({ ...by, now })
    return db.prepare(`DELETE FROM joined_projects WHERE ${where}`).run(by).changes
  }).immediate()
}

/** Records an ask made on the hub; false when its key is already recorded. */
export function insertSharedAsk(db: Database.Database, key: string, project: string, session: string, now: string): boolean {
  return db.prepare(`INSERT OR IGNORE INTO shared_asks (key, project, session, asked_at) VALUES (?, ?, ?, ?)`).run(key, project, session, now).changes === 1
}

/**
 * The hub's list of a person's open asks, applied to the open asks of the projects joined to `hub`:
 * a listed answer is marked answered once, and an ask the list leaves out is closed, unless it was
 * recorded at or after `listedAt` (the list was read before it existed). Each ask's `revision` is kept;
 * one that differs from the kept one on an answer already seen marks it unseen again, so its session is
 * woken for the changed answer (PR 3b); an unseen answer listed unanswered under a new revision was undone, so
 * it is unanswered again. The first revision read is only kept. Read first: the write lock is
 * taken only when an ask would change, as main applies the list every few seconds and it mostly changes nothing.
 */
export function applySharedAsks(
  db: Database.Database, hub: string, asks: ReadonlyArray<{ key: string; answered: boolean; revision: number }>, listedAt: string, now: string,
): { answered: number; closed: number } {
  type Open = { key: string; asked_at: string; answered_at: string | null; seen_at: string | null; revision: number | null }
  const listed = new Map(asks.map((ask) => [ask.key, ask]))
  const readOpen = () => db.prepare(`SELECT a.key, a.asked_at, a.answered_at, a.seen_at, a.revision FROM shared_asks a JOIN joined_projects j ON j.project = a.project
                                      WHERE j.hub = ? AND a.closed_at IS NULL`).all(hub) as Open[]
  const change = (ask: Open): 'answer' | 'unanswer' | 'revision' | 'close' | null => {
    const state = listed.get(ask.key)
    if (state === undefined) return ask.asked_at < listedAt ? 'close' : null
    const changed = ask.revision !== null && ask.revision !== state.revision
    if (state.answered && (ask.answered_at === null || (changed && ask.seen_at !== null))) return 'answer'
    // an answer undone before any session saw it ("I've done my part" taken back): nothing is left to wake for
    if (!state.answered && changed && ask.answered_at !== null && ask.seen_at === null) return 'unanswer'
    return ask.revision !== state.revision ? 'revision' : null
  }
  if (!readOpen().some((ask) => change(ask) !== null)) return { answered: 0, closed: 0 }
  return db.transaction(() => {
    const answer = db.prepare(`UPDATE shared_asks SET answered_at = COALESCE(answered_at, @now), seen_at = NULL, revision = @revision
                                WHERE key = @key AND closed_at IS NULL`)
    const keep = db.prepare(`UPDATE shared_asks SET revision = @revision WHERE key = @key AND closed_at IS NULL`)
    const unanswer = db.prepare(`UPDATE shared_asks SET answered_at = NULL, revision = @revision WHERE key = @key AND closed_at IS NULL AND seen_at IS NULL`)
    const close = db.prepare(`UPDATE shared_asks SET closed_at = ? WHERE key = ? AND closed_at IS NULL AND asked_at < ?`)
    let answered = 0
    let closed = 0
    for (const ask of readOpen()) {
      const what = change(ask)
      const revision = listed.get(ask.key)?.revision
      if (what === 'answer') answered += answer.run({ key: ask.key, now, revision }).changes
      else if (what === 'unanswer') unanswer.run({ key: ask.key, revision })
      else if (what === 'revision') keep.run({ key: ask.key, revision })
      else if (what === 'close') closed += close.run(now, ask.key, listedAt).changes
    }
    return { answered, closed }
  }).immediate()
}

/**
 * The open asks of the projects joined to hub `hub`: 'none', 'unseen' while one is not yet seen (unanswered,
 * or answered and not delivered), or 'seen' when every one is answered and seen. The app reads the hub's list
 * quickly while one is unseen, slowly while all are seen, and not at all while there are none (PR 3b).
 */
export function hubSharedAskState(db: Database.Database, hub: string): 'none' | 'unseen' | 'seen' {
  const row = db.prepare(`SELECT COUNT(*) AS open, COALESCE(SUM(a.seen_at IS NULL), 0) AS unseen FROM shared_asks a JOIN joined_projects j ON j.project = a.project
                           WHERE j.hub = ? AND a.closed_at IS NULL`).get(hub) as { open: number; unseen: number }
  return row.open === 0 ? 'none' : row.unseen > 0 ? 'unseen' : 'seen'
}

export interface SharedAskRow {
  key: string; project: string; session: string; asked_at: string; answered_at: string | null; seen_at: string | null; closed_at: string | null
}

export function getSharedAsk(db: Database.Database, key: string): SharedAskRow | null {
  return (db.prepare(`SELECT key, project, session, asked_at, answered_at, seen_at, closed_at FROM shared_asks WHERE key = ?`).get(key) as SharedAskRow | undefined) ?? null
}

/** The answered, unseen, open asks the sessions `sessions` made, oldest first. */
export function listAnsweredSharedAsks(db: Database.Database, sessions: readonly string[]): Array<{ key: string; project: string; session: string }> {
  if (sessions.length === 0) return []
  return db.prepare(`SELECT key, project, session FROM shared_asks
                      WHERE session IN (SELECT value FROM json_each(?)) AND answered_at IS NOT NULL AND seen_at IS NULL AND closed_at IS NULL
                      ORDER BY asked_at, key`).all(JSON.stringify(sessions)) as Array<{ key: string; project: string; session: string }>
}

/**
 * The open asks in `projects` no session has seen yet, oldest first, with each one's session and whether it is
 * answered: the hooks pick out those whose session's server is gone (PR 3b).
 */
export function listUnseenSharedAsksIn(db: Database.Database, projects: readonly string[]): Array<{ key: string; project: string; session: string; answered: boolean }> {
  if (projects.length === 0) return []
  return (db.prepare(`SELECT key, project, session, answered_at IS NOT NULL AS answered FROM shared_asks
                       WHERE project IN (SELECT value FROM json_each(?)) AND seen_at IS NULL AND closed_at IS NULL
                       ORDER BY asked_at, rowid`).all(JSON.stringify(projects)) as Array<{ key: string; project: string; session: string; answered: number }>)
    .map((ask) => ({ ...ask, answered: ask.answered === 1 }))
}

/**
 * Marks seen each open ask of `asks` (its key and the session that made it), and answered too where the app had
 * not marked it yet (the answer was delivered first). One statement per ask; the number marked.
 */
export function markSharedAsksSeen(db: Database.Database, asks: ReadonlyArray<{ key: string; session: string }>, now: string): number {
  const seen = db.prepare(`UPDATE shared_asks SET answered_at = COALESCE(answered_at, @now), seen_at = @now
                            WHERE key = @key AND session = @session AND seen_at IS NULL AND closed_at IS NULL`)
  return db.transaction((): number => asks.reduce((n, { key, session }) => n + seen.run({ key, session, now }).changes, 0)).immediate()
}

/** Whether session `session`'s server still runs: its presence is live and its process, when named, is there (PR 3b). */
export function sessionServerLive(db: Database.Database, session: string): boolean {
  return sessionLive(db, session, true)
}

// ── GitHub issue snapshots: the sub-issue cache (issue #103, PR1a) ──────────
//
// One cached GitHub answer per repo-qualified issue: the issue, its ancestor
// walk and its ordered children, as ONE validated JSON document replaced
// atomically, like a source_links_by_head row (design §4.3). The viewer's
// poller (PR1b) is the only production writer; src/issue-graph.ts reconciles
// what listIssueSnapshots returns, and /api/issues serves the result.
//
// The key is the REQUESTED owner/name#number. `repo` is COLLATE NOCASE because
// GitHub compares slugs case-insensitively, so a differently cased request
// reuses the row; equal numbers in different repositories never meet.
//
// THE ATTEMPT RULE: a write applies only when its attempt STARTED after the
// stored checked_at, so a slow answer from an older attempt can never replace a
// newer success or failure. It is the WHERE clause of one upsert, never a read
// followed by a write, so two viewers sharing the hub cannot interleave inside it.
//
// Slice 2 adds a second section in its own column, `dependencies`: GitHub's
// "blocked by" and "blocking" lists, fetched with the snapshot, written in the
// same statement and BOUND to that fetch's fetched_at. The v1 snapshot keeps
// its shape, so an older viewer still reads every row; its writes unbind the
// section instead of erasing it, and this build never trusts an unbound one.

export type IssueState = 'OPEN' | 'CLOSED'
export type IssueStateReason = 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE' | 'REOPENED'
/** Soft: GitHub could not be asked. Hard: GitHub answered no (§5.8). */
export type IssueError =
  | 'offline' | 'rate-limit' | 'gh-failed' | 'no-gh' | 'auth'
  | 'not-found' | 'forbidden' | 'moved'

export interface IssueFacts {
  /** GitHub's own casing of nameWithOwner */
  repo: string
  number: number
  title: string
  state: IssueState
  state_reason: IssueStateReason | null
}

/** subIssuesSummary; requested only for the root's immediate parent and its children (§5.6). */
export interface IssueCounts {
  children_total: number
  children_completed: number
}

export type IssueRelative = IssueFacts & Partial<IssueCounts>

export type IssueHierarchy =
  | { status: 'ok'; total: number; completed: number; truncated: boolean; children: IssueRelative[] }
  | { status: 'unavailable' }

/** Snapshot JSON, version 1 (§4.3). */
export interface IssueSnapshot {
  v: 1
  issue: IssueFacts
  /** the walk upwards: [0] is the immediate parent, the only one with counts */
  ancestors: IssueRelative[]
  /** 'top': the walk reached an issue with no parent. 'limit': the last one's parent was not read. */
  ancestors_end: 'top' | 'limit'
  hierarchy: IssueHierarchy
}

/** One direction of an issue's GitHub dependencies (slice 2 §5.3). */
export interface IssueDependencyList {
  /** from issueDependenciesSummary: the open ones, and all of them (open and closed) */
  open: number
  total: number
  /** GitHub has more, or an entry was dropped: never evidence that an issue left the list */
  truncated: boolean
  /** the issues visible to the token, in key order (GitHub's order means nothing here) */
  list: IssueFacts[]
}

/** The dependency section fetched with a snapshot (slice 2 §5.3); `unavailable` carries no lists. */
export type IssueDependencies =
  | { status: 'ok'; blocked_by: IssueDependencyList; blocking: IssueDependencyList }
  | { status: 'unavailable' }

export interface IssueSnapshotRow {
  /** the requested owner/name, as first stored */
  repo: string
  number: number
  provider: string
  /** null before the first success, after a hard failure, or when the stored JSON is unreadable */
  snapshot: IssueSnapshot | null
  /**
   * Slice 2: the dependency section, only while it is valid, readable beside a
   * readable snapshot and BOUND to this row's fetched_at. null when it is
   * missing, unbound (an older viewer refreshed the row since) or unreadable:
   * "unknown", never "no dependencies".
   */
  dependencies: IssueDependencies | null
  /** start time of the attempt that produced `snapshot` */
  fetched_at: string | null
  /** start time of the latest applied attempt, whatever its outcome */
  checked_at: string
  error: string | null
  /** derived from `error`; a code this build does not know counts as soft */
  failure: 'soft' | 'hard' | null
  revision: number
}

/** The link fields of one open item, one active or archived plan, or one linked row of such a plan (§4.4). */
export interface IssueEntity {
  kind: 'item' | 'plan' | 'row'
  id: string
  project: string
  /** the project is in the EFFECTIVE closed set (#32) */
  project_closed: boolean
  /** an archived plan or a row of one; always false for an item */
  archived: boolean
  /** null for a row: a row's only issue source is its explicit link */
  repo: string | null
  stream: string
  head_repo: string | null
  issue_ref: number | null
  /** PR2: a plan's pin; null for items and rows */
  issue_pin_repo: string | null
  issue_pin_number: number | null
  /** PR2: a row's link; null for items and plans */
  issue_repo: string | null
  issue_number: number | null
  /** content time; a legacy item without updated_at falls back to created_at */
  updated_at: string
}

const ISSUE_SOFT_ERRORS = new Set(['offline', 'rate-limit', 'gh-failed', 'no-gh', 'auth'])
const ISSUE_HARD_ERRORS = new Set(['not-found', 'forbidden', 'moved'])
const ISSUE_HARD_ERRORS_SQL = [...ISSUE_HARD_ERRORS].map((code) => `'${code}'`).join(', ')
const ISSUE_STATES = new Set(['OPEN', 'CLOSED'])
const ISSUE_STATE_REASONS = new Set(['COMPLETED', 'NOT_PLANNED', 'DUPLICATE', 'REOPENED'])
// GraphQL Int, the largest issue number GitHub can name
const ISSUE_NUMBER_MAX = 2_147_483_647
// src/prstate.ts's TITLE_MAX (300) plus the ellipsis its clip() appends
const ISSUE_TITLE_MAX = 301
// GitHub's eight hierarchy levels, and its 100 sub-issues per parent
const ISSUE_ANCESTORS_MAX = 8
const ISSUE_CHILDREN_MAX = 100
// GitHub's 50 issues per dependency relationship type (slice 2 §2)
const ISSUE_DEPENDENCIES_MAX = 50
// a snapshot row unchecked for this long belongs to an issue nobody links
const ISSUE_TTL_DAYS = 30
// The attempt rule compares stored times as TEXT, so only this one canonical
// form (Date#toISOString) is accepted.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

// parseRepoSlug's character class, without `.` or `..` as either part
// (resolvePreviewPayload's rule): a slug that could be read as a path is refused.
function validIssueSlug(repo: unknown): repo is string {
  return typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo)
    && repo.split('/').every((part) => part !== '.' && part !== '..')
}

function validIssueNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= ISSUE_NUMBER_MAX
}

const validIssueCount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= ISSUE_NUMBER_MAX

function plainRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null
}

// One issue of a snapshot, rebuilt from its validated fields alone, so nothing
// else a caller attached (a body, a URL) is ever stored. `withCounts` says
// whether this position may carry child counts at all.
function issueRelative(value: unknown, withCounts: boolean): IssueRelative | null {
  const v = plainRecord(value)
  if (!v) return null
  const { repo, number, title, state, state_reason: reason } = v
  if (!validIssueSlug(repo) || !validIssueNumber(number)) return null
  if (typeof title !== 'string' || title.length > ISSUE_TITLE_MAX) return null
  if (typeof state !== 'string' || !ISSUE_STATES.has(state)) return null
  if (reason !== null && (typeof reason !== 'string' || !ISSUE_STATE_REASONS.has(reason))) return null
  const facts: IssueRelative = {
    repo, number, title, state: state as IssueState, state_reason: reason as IssueStateReason | null,
  }
  const hasTotal = 'children_total' in v
  const hasCompleted = 'children_completed' in v
  if (!hasTotal && !hasCompleted) return facts
  const { children_total: total, children_completed: completed } = v
  if (!withCounts || !validIssueCount(total) || !validIssueCount(completed) || completed > total) return null
  return { ...facts, children_total: total, children_completed: completed }
}

function issueRelatives(value: unknown, max: number, withCounts: (index: number) => boolean): IssueRelative[] | null {
  if (!Array.isArray(value) || value.length > max) return null
  const out: IssueRelative[] = []
  for (const [index, entry] of value.entries()) {
    const node = issueRelative(entry, withCounts(index))
    if (!node) return null
    out.push(node)
  }
  return out
}

function issueHierarchy(value: unknown): IssueHierarchy | null {
  const v = plainRecord(value)
  if (v?.status === 'unavailable') return { status: 'unavailable' }
  if (v?.status !== 'ok') return null
  const { total, completed, truncated } = v
  if (!validIssueCount(total) || !validIssueCount(completed) || completed > total) return null
  if (typeof truncated !== 'boolean') return null
  const children = issueRelatives(v.children, ISSUE_CHILDREN_MAX, () => true)
  return children ? { status: 'ok', total, completed, truncated, children } : null
}

// The v1 validator, on write and on read. The issue must carry the number it
// was requested under; its repository may differ, because GitHub follows
// repository redirects (§4.1).
function issueSnapshot(value: unknown, number: number): IssueSnapshot | null {
  const v = plainRecord(value)
  if (!v || v.v !== 1) return null
  const issue = issueRelative(v.issue, false)
  if (!issue || issue.number !== number) return null
  const ancestors = issueRelatives(v.ancestors, ISSUE_ANCESTORS_MAX, (index) => index === 0)
  if (!ancestors) return null
  const end = v.ancestors_end
  if (end !== 'top' && !(end === 'limit' && ancestors.length > 0)) return null
  const hierarchy = issueHierarchy(v.hierarchy)
  return hierarchy ? { v: 1, issue, ancestors, ancestors_end: end, hierarchy } : null
}

function readIssueSnapshot(text: string | null, number: number): IssueSnapshot | null {
  if (text === null) return null
  try {
    return issueSnapshot(JSON.parse(text), number)
  } catch {
    return null
  }
}

function issueDependencyList(value: unknown): IssueDependencyList | null {
  const v = plainRecord(value)
  if (!v) return null
  const { open, total, truncated } = v
  if (!validIssueCount(open) || !validIssueCount(total) || open > total) return null
  if (typeof truncated !== 'boolean') return null
  const list = issueRelatives(v.list, ISSUE_DEPENDENCIES_MAX, () => false)
  return list ? { open, total, truncated, list } : null
}

// The slice-2 dependency section's validator, on write and on read, rebuilt
// from its validated fields alone. An unavailable section carries no lists.
function issueDependencies(value: unknown): IssueDependencies | null {
  const v = plainRecord(value)
  if (v?.status === 'unavailable') return { status: 'unavailable' }
  if (v?.status !== 'ok') return null
  const blockedBy = issueDependencyList(v.blocked_by)
  const blocking = issueDependencyList(v.blocking)
  return blockedBy && blocking ? { status: 'ok', blocked_by: blockedBy, blocking } : null
}

// A section is read only while BOUND: its own fetched_at must equal the row's.
// An older viewer's success moves the row's fetched_at without knowing this
// column, and an older hard failure clears it, so either one unbinds the
// section rather than erasing it (slice 2 §5.3, the closing_refs precedent).
function readIssueDependencies(text: string | null, fetchedAt: string | null): IssueDependencies | null {
  if (text === null || fetchedAt === null) return null
  try {
    const v = plainRecord(JSON.parse(text))
    return v && v.v === 1 && v.fetched_at === fetchedAt ? issueDependencies(v) : null
  } catch {
    return null
  }
}

function issueRowKey(repo: unknown, number: unknown): { repo: string; number: number } {
  if (!validIssueSlug(repo) || !validIssueNumber(number)) {
    throw new Error(`invalid issue key: ${String(repo)}#${String(number)}`)
  }
  return { repo, number }
}

function issueAttempt(startedAt: unknown): string {
  if (typeof startedAt !== 'string' || !ISO_INSTANT.test(startedAt)
    || new Date(Date.parse(startedAt)).toISOString() !== startedAt) {
    throw new Error(`invalid issue attempt time: ${String(startedAt)}`)
  }
  return startedAt
}

// A successful refresh. Returns false when the attempt rule refused it. The
// dependency section (slice 2) is written in the SAME statement, bound to this
// attempt's fetched_at; omitted, the column is cleared and reads as "unknown".
export function upsertIssueSnapshot(
  db: Database.Database,
  input: { repo: string; number: number; snapshot: IssueSnapshot; dependencies?: IssueDependencies; startedAt: string },
): boolean {
  const key = issueRowKey(input.repo, input.number)
  const startedAt = issueAttempt(input.startedAt)
  const snapshot = issueSnapshot(input.snapshot, key.number)
  if (!snapshot) throw new Error(`invalid issue snapshot for ${key.repo}#${key.number}`)
  const dependencies = input.dependencies === undefined ? null : issueDependencies(input.dependencies)
  if (input.dependencies !== undefined && !dependencies) throw new Error(`invalid issue dependencies for ${key.repo}#${key.number}`)
  const applied = db.prepare(
    `INSERT INTO issue_snapshots (repo, number, snapshot, dependencies, fetched_at, checked_at, error)
     VALUES (@repo, @number, @snapshot, @dependencies, @startedAt, @startedAt, NULL)
     ON CONFLICT(repo, number) DO UPDATE SET
       snapshot = excluded.snapshot, dependencies = excluded.dependencies,
       fetched_at = excluded.fetched_at, checked_at = excluded.checked_at,
       error = NULL, revision = issue_snapshots.revision + 1
     WHERE excluded.checked_at > issue_snapshots.checked_at`,
  ).run({
    ...key,
    snapshot: JSON.stringify(snapshot),
    dependencies: dependencies && JSON.stringify({ v: 1, fetched_at: startedAt, ...dependencies }),
    startedAt,
  }).changes > 0
  if (applied) pruneIssueSnapshots(db)
  return applied
}

// A failed refresh, under the same attempt rule. A soft failure (we could not
// ask) keeps the LAST ANSWER, whatever it was: the snapshot and its fetched_at,
// or a hard failure's code, so it only advances checked_at. Without that, the
// next offline tick would erase the evidence rule 6 (src/issue-graph.ts) needs,
// and titles GitHub refused would come back from other issues' older lists. A
// hard failure clears the snapshot and fetched_at IN THIS SAME STATEMENT: there
// is no moment at which GitHub has said no and the cached titles are readable.
// Clearing fetched_at alone unbinds the dependency section (an older build's
// hard failure does only that); this build clears the column as well.
export function recordIssueFailure(
  db: Database.Database,
  input: { repo: string; number: number; error: IssueError; startedAt: string },
): boolean {
  const key = issueRowKey(input.repo, input.number)
  const startedAt = issueAttempt(input.startedAt)
  const hard = ISSUE_HARD_ERRORS.has(input.error)
  if (!hard && !ISSUE_SOFT_ERRORS.has(input.error)) throw new Error(`invalid issue error: ${String(input.error)}`)
  return db.prepare(
    `INSERT INTO issue_snapshots (repo, number, checked_at, error) VALUES (@repo, @number, @startedAt, @error)
     ON CONFLICT(repo, number) DO UPDATE SET
       checked_at = excluded.checked_at,
       error = CASE WHEN @hard = 0 AND issue_snapshots.error IN (${ISSUE_HARD_ERRORS_SQL})
                    THEN issue_snapshots.error ELSE excluded.error END,
       snapshot = CASE WHEN @hard = 1 THEN NULL ELSE issue_snapshots.snapshot END,
       dependencies = CASE WHEN @hard = 1 THEN NULL ELSE issue_snapshots.dependencies END,
       fetched_at = CASE WHEN @hard = 1 THEN NULL ELSE issue_snapshots.fetched_at END,
       revision = issue_snapshots.revision + 1
     WHERE excluded.checked_at > issue_snapshots.checked_at`,
  ).run({ ...key, startedAt, error: input.error, hard: hard ? 1 : 0 }).changes > 0
}

// Every row, parsed. Invalid JSON or an invalid shape (including a snapshot
// version this build does not know) reads as "no snapshot" and never throws:
// one corrupt row must not take down /api/issues. The dependency section reads
// the same way, and only beside a readable snapshot: nothing else anchors it.
export function listIssueSnapshots(db: Database.Database): IssueSnapshotRow[] {
  const rows = db.prepare(
    `SELECT repo, number, provider, snapshot, dependencies, fetched_at, checked_at, error, revision
       FROM issue_snapshots ORDER BY repo, number`,
  ).all() as Array<Omit<IssueSnapshotRow, 'snapshot' | 'dependencies' | 'failure'> & {
    snapshot: string | null
    dependencies: string | null
  }>
  return rows.map((r) => {
    const snapshot = readIssueSnapshot(r.snapshot, r.number)
    return {
      ...r,
      snapshot,
      dependencies: snapshot ? readIssueDependencies(r.dependencies, r.fetched_at) : null,
      failure: r.error === null ? null : ISSUE_HARD_ERRORS.has(r.error) ? 'hard' : 'soft',
    }
  })
}

// What can link an issue: open items, active and archived plans, and the rows
// of those plans that carry an explicit link (PR2). Closed items are History
// and keep their plain chip.
//
// Shared project: the owner's entities come first, all of them; then at most
// FRIEND_ISSUE_ENTITIES of other people's cards, plans and steps, the most recently
// changed, so a friend's volume never crowds the owner's issue lookups out.
const FRIEND_ISSUE_ENTITIES = 20
export function listIssueEntities(db: Database.Database, projects?: ProjectScope): IssueEntity[] {
  // a friend's card, plan or step is looked up only where its repositories pass LOOKUP_OK; a step by its own issue link's
  const rows = db.prepare(
    `SELECT 'item' AS kind, id, project, 0 AS archived, repo, stream, head_repo, issue_ref,
            NULL AS issue_pin_repo, NULL AS issue_pin_number, NULL AS issue_repo, NULL AS issue_number,
            COALESCE(updated_at, created_at) AS updated_at, person IS NOT NULL AS friend
       FROM items e WHERE status = 'open' AND ${LOOKUP_OK('e')}${scopeClause('project', projects)}
     UNION ALL
     SELECT 'plan' AS kind, id, project, status = 'archived' AS archived, repo, stream, head_repo, issue_ref,
            issue_pin_repo, issue_pin_number, NULL AS issue_repo, NULL AS issue_number,
            updated_at, person IS NOT NULL AS friend
       FROM boards e WHERE status IN ('active', 'archived') AND ${LOOKUP_OK('e', true)}${scopeClause('project', projects)}
     UNION ALL
     SELECT 'row' AS kind, r.id, b.project, b.status = 'archived' AS archived, NULL AS repo, '' AS stream,
            NULL AS head_repo, NULL AS issue_ref, NULL AS issue_pin_repo, NULL AS issue_pin_number,
            r.issue_repo, r.issue_number, r.updated_at, r.person IS NOT NULL AS friend
       FROM board_rows r JOIN boards b ON b.id = r.board_id
      WHERE b.status IN ('active', 'archived') AND r.issue_number IS NOT NULL
        AND (r.person IS NULL OR (r.issue_repo IS NOT NULL AND ${OWNER_USES('r.issue_repo', 'b.project')}))${scopeClause('b.project', projects)}
     ORDER BY kind, id`,
  ).all(...scopeParam(projects), ...scopeParam(projects), ...scopeParam(projects)) as Array<Omit<IssueEntity, 'archived' | 'project_closed'> & { archived: number; friend: number }>
  const closed = new Set(closedProjects(db, projects))
  const friends = rows.filter((r) => r.friend === 1)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
    .slice(0, FRIEND_ISSUE_ENTITIES)
  return [...rows.filter((r) => r.friend !== 1), ...friends]
    .map(({ friend: _friend, ...r }) => ({ ...r, archived: r.archived === 1, project_closed: closed.has(r.project) }))
}

export function pruneIssueSnapshots(db: Database.Database, opts: { nowMs?: number } = {}): void {
  const cutoff = new Date((opts.nowMs ?? Date.now()) - ISSUE_TTL_DAYS * 24 * 60 * 60000).toISOString()
  db.prepare(`DELETE FROM issue_snapshots WHERE checked_at < ?`).run(cutoff)
}

// ── refresh claims: one viewer fetches a key at a time (issue #103 PR1b) ────
//
// The attempt rule orders writes but cannot stop two viewers sharing this hub
// (a checkout viewer and the packaged app) from fetching the same batch. A
// claim is a lease: the viewer that holds a live one is the only one that asks
// GitHub about that key until it completes or the lease expires (§5.5). Both
// calls are ONE .immediate() transaction: a deferred one would read before it
// writes, and two viewers could both see a key unclaimed.

/** One queued key, with the checked_at its caller saw (null: never fetched). */
export interface IssueClaimKey {
  repo: string
  number: number
  checked_at: string | null
}

export interface IssueRefreshResult {
  repo: string
  number: number
  /** start time of the attempt, for the attempt rule */
  startedAt: string
  snapshot?: IssueSnapshot
  /** slice 2: the dependency section fetched with `snapshot` */
  dependencies?: IssueDependencies
  error?: IssueError
}

// Walks the caller's queue in order, skipping a key another viewer holds or
// refreshed since the caller read it, and leases up to `limit` keys.
export function claimIssueRefresh(
  db: Database.Database,
  input: { owner: string; queue: IssueClaimKey[]; limit: number; leaseMs: number; nowMs: number },
): IssueClaimKey[] {
  if (typeof input.owner !== 'string' || !input.owner) throw new Error('invalid claim owner')
  const now = new Date(input.nowMs).toISOString()
  const leaseUntil = new Date(input.nowMs + input.leaseMs).toISOString()
  const held = db.prepare(`SELECT 1 FROM issue_refresh_claims WHERE repo = ? AND number = ?`).pluck()
  const checked = db.prepare(`SELECT checked_at FROM issue_snapshots WHERE repo = ? AND number = ?`).pluck()
  const lease = db.prepare(`INSERT INTO issue_refresh_claims (repo, number, owner, lease_until) VALUES (?, ?, ?, ?)`)
  return db.transaction((): IssueClaimKey[] => {
    db.prepare(`DELETE FROM issue_refresh_claims WHERE lease_until <= ?`).run(now)
    const claimed: IssueClaimKey[] = []
    const seen = new Set<string>()
    for (const entry of input.queue) {
      if (claimed.length >= input.limit) break
      if (!validIssueSlug(entry.repo) || !validIssueNumber(entry.number)) continue
      const id = `${entry.repo.toLowerCase()}#${entry.number}`
      if (seen.has(id)) continue
      seen.add(id)
      if (held.get(entry.repo, entry.number) !== undefined) continue
      const stored = (checked.get(entry.repo, entry.number) as string | undefined) ?? null
      if (stored !== entry.checked_at) continue
      lease.run(entry.repo, entry.number, input.owner, leaseUntil)
      claimed.push({ repo: entry.repo, number: entry.number, checked_at: entry.checked_at })
    }
    return claimed
  }).immediate()
}

// Applies each result under the attempt rule, then releases this owner's
// leases on those keys (never another owner's). A snapshot that fails the v1
// validator, or a dependency section that fails its own, is recorded as a soft
// gh-failed instead: one throw would roll back the whole batch, and the same
// keys would be claimed and refetched every tick.
// Returns how many results the attempt rule applied.
export function completeIssueRefresh(
  db: Database.Database,
  input: {
    owner: string
    results: IssueRefreshResult[]
    /** told of each result the validators refused, which was recorded as gh-failed */
    onInvalid?: (key: { repo: string; number: number }) => void
  },
): number {
  const release = db.prepare(`DELETE FROM issue_refresh_claims WHERE repo = ? AND number = ? AND owner = ?`)
  return db.transaction((): number => {
    let applied = 0
    for (const r of input.results) {
      if (!validIssueSlug(r.repo) || !validIssueNumber(r.number)) continue
      let done: boolean
      if (r.snapshot) {
        const valid = issueSnapshot(r.snapshot, r.number) !== null
          && (r.dependencies === undefined || issueDependencies(r.dependencies) !== null)
        if (!valid) input.onInvalid?.({ repo: r.repo, number: r.number })
        done = valid
          ? upsertIssueSnapshot(db, {
              repo: r.repo, number: r.number, snapshot: r.snapshot, dependencies: r.dependencies, startedAt: r.startedAt,
            })
          : recordIssueFailure(db, { repo: r.repo, number: r.number, error: 'gh-failed', startedAt: r.startedAt })
      } else {
        done = recordIssueFailure(db, { repo: r.repo, number: r.number, error: r.error ?? 'gh-failed', startedAt: r.startedAt })
      }
      if (done) applied++
      release.run(r.repo, r.number, input.owner)
    }
    return applied
  }).immediate()
}

// ── project closure: retiring a dead project tab without losing it (issue #32) ──
//
// Sparse by design: a row exists ONLY for a project the human explicitly closed.
// Closing is PRESENTATION ONLY — nothing is deleted, no item or board is touched,
// and every one of them comes straight back the moment the project is reopened.

export interface ClosedProject {
  project: string
  closed_at: string
}

// Idempotent: re-closing after an implicit reopen simply re-stamps closed_at.
// A reserved project is refused (false): closing `@sessions` would mute every
// driven session's approvals (#412).
export function closeProject(db: Database.Database, project: string): boolean {
  if (isReservedProject(project)) return false
  db.prepare(
    `INSERT INTO projects (project, closed_at) VALUES (?, ?)
     ON CONFLICT(project) DO UPDATE SET closed_at = excluded.closed_at`,
  ).run(project, new Date().toISOString())
  return true
}

export function reopenProject(db: Database.Database, project: string): void {
  db.prepare(`DELETE FROM projects WHERE project = ?`).run(project)
}

// The RAW rows, newest closure first — including projects the derived rule below
// has already reopened (nothing deletes those; the table is bounded by how many
// projects a human has ever closed, which is tiny). Anyone who wants the
// EFFECTIVE closed set must call closedProjects(), never this.
export function listClosedProjects(db: Database.Database): ClosedProject[] {
  return db.prepare(`SELECT project, closed_at FROM projects ORDER BY closed_at DESC`).all() as ClosedProject[]
}

// The EFFECTIVE closed set. Reopen is DERIVED, never written: a project stops
// being closed as soon as new CONTENT is created in it STRICTLY AFTER the close.
//
// Strictly after, and the millisecond boundary is deliberate. Both stamps are
// millisecond-resolution, so a close and a write can genuinely tie, and a tie
// resolves in favour of the human's explicit act. `>=` is the worse trade in both
// directions: closing a project in the same millisecond an item lands — the
// ordinary flow, since you close a project *because* something just finished in
// it — would leave it open, so the × click visibly does nothing and does nothing
// again on every retry while an agent keeps writing. `>` costs one missed
// un-close in a genuine tie, and the next write in any later millisecond undoes
// it by itself. (Contrast sweepStale's deliberately INCLUSIVE `>=`, whose
// inclusivity exists so MAX_AGE_MS=0 can mean "clear every backstop".)
// test/store.test.ts pins the boundary in both directions on a frozen clock.
//
// WHY derived rather than deleting the row inside insertItem: insertItem is the
// one path that must never lose a flag (CLAUDE.md; docs/architecture/mcp-server.md),
// and this way it gains no new write and no new failure mode; there is no
// window in which the item exists but the un-close has not run yet; and one rule
// covers boards and every future writer for free.
//
// created_at and closed_at are both ISO-8601 UTC strings from
// `new Date().toISOString()` everywhere in this file, so lexicographic `>` is
// chronologically correct — that is the load-bearing assumption here.
//
// Deliberately NOT reopening on: a board merely re-upserted (ensureBoard moves
// updated_at, never created_at) or a live session appearing (presence is not
// attention). KNOWN LIMITATION, accepted: an agent already blocked on a question
// raised BEFORE the close creates nothing new while it polls pending(), so
// closing that project mutes a genuinely-live blocking question until fresh
// content arrives. Closing is the human's explicit act, and one new flag undoes
// it — but "nothing can be permanently muted" is not true of that one case, and
// saying otherwise would be an overclaim.
//
// A reserved project (#412) is never closed, even when an older viewer sharing
// the hub wrote the row: closing `@sessions` would mute every driver's approvals.
export function closedProjects(db: Database.Database, projects?: ProjectScope): string[] {
  const rows = db
    .prepare(
      `SELECT p.project FROM projects p
        WHERE NOT EXISTS (SELECT 1 FROM items  i WHERE i.project = p.project AND i.created_at > p.closed_at)
          AND NOT EXISTS (SELECT 1 FROM boards b WHERE b.project = p.project AND b.created_at > p.closed_at)${scopeClause('p.project', projects)}
        ORDER BY p.project`,
    )
    .all(...scopeParam(projects)) as { project: string }[]
  return rows.map((r) => r.project).filter((project) => !isReservedProject(project))
}

// ── a project's picture: one row per project ─────────────────────────────────
//
// `picked` is a PNG the person chose, and always wins; `letters` = 1 is the person's Use letters, which no
// search replaces until Find again. Otherwise the picture found in one of the project's recorded git folders
// (src/project-icons.ts, viewer process only) is drawn from its cached copy `found_bytes`, of type `mime`;
// `found_file` is relative to `found_root`. `search_result` is one word for Settings, and `v` the first 12
// hex of a SHA-256 over the drawn bytes, NULL while letters are drawn. Not a snapshot domain: the routes tag
// the bytes they send.
function migrateProjectIcons(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS project_icons (
      project TEXT PRIMARY KEY, picked BLOB, letters INTEGER NOT NULL DEFAULT 0, found_file TEXT, found_root TEXT,
      found_size INTEGER, found_mtime TEXT, found_bytes BLOB, mime TEXT, searched_at TEXT, search_result TEXT, v TEXT
    )`)
}

export type IconSearchResult = 'found' | 'none' | 'skipped' | 'too_large' | 'no_folder'
export interface ProjectIcon {
  project: string; picked: Buffer | null; letters: number; found_file: string | null; found_root: string | null; found_size: number | null
  found_mtime: string | null; found_bytes: Buffer | null; mime: string | null; searched_at: string | null; search_result: IconSearchResult | null; v: string | null
}
export interface FoundIcon { root: string; file: string; size: number; mtime: string; bytes: Buffer; mime: string }
const ICON_COLUMNS = ['project', 'picked', 'letters', 'found_file', 'found_root', 'found_size', 'found_mtime', 'found_bytes', 'mime', 'searched_at', 'search_result', 'v']
const NO_ICON: Omit<ProjectIcon, 'project'> = {
  picked: null, letters: 0, found_file: null, found_root: null, found_size: null, found_mtime: null, found_bytes: null, mime: null, searched_at: null, search_result: null, v: null,
}

export function getProjectIcon(db: Database.Database, project: string): ProjectIcon | null {
  return (db.prepare(`SELECT * FROM project_icons WHERE project = ?`).get(project) as ProjectIcon | undefined) ?? null
}

/** Each project's row without its bytes: what the search reads to decide what to queue. */
export function projectIconStates(db: Database.Database): Map<string, Omit<ProjectIcon, 'picked' | 'found_bytes'> & { picked: number }> {
  const rows = db.prepare(`SELECT project, picked IS NOT NULL AS picked, letters, found_file, found_root, found_size, found_mtime, mime,
      searched_at, search_result, v FROM project_icons`).all() as Array<Omit<ProjectIcon, 'picked' | 'found_bytes'> & { picked: number }>
  return new Map(rows.map((row) => [row.project, row]))
}

// One project's row with `change`, and its `v` from what it now draws, in one transaction.
function writeProjectIcon(db: Database.Database, project: string, change: Partial<ProjectIcon>): void {
  db.transaction(() => {
    const row = { ...NO_ICON, ...getProjectIcon(db, project), ...change, project }
    const drawn = row.picked ?? (row.letters ? null : row.found_bytes)
    row.v = drawn ? createHash('sha256').update(drawn).digest('hex').slice(0, 12) : null
    db.prepare(`INSERT OR REPLACE INTO project_icons (${ICON_COLUMNS.join(', ')}) VALUES (${ICON_COLUMNS.map((c) => `@${c}`).join(', ')})`).run(row)
  }).immediate()
}

export const pickProjectIcon = (db: Database.Database, project: string, png: Buffer): void => writeProjectIcon(db, project, { picked: png, letters: 0 })
export const useProjectLetters = (db: Database.Database, project: string): void => writeProjectIcon(db, project, { picked: null, letters: 1 })
export const findProjectIconAgain = (db: Database.Database, project: string): void => writeProjectIcon(db, project, { letters: 0 })

/**
 * A finished search: what it found (kept relative to its root), or why nothing, and when it began, taken
 * before it read the roots, so a root recorded while it ran is still newer than the search.
 */
export function recordIconSearch(db: Database.Database, project: string, found: FoundIcon | null, result: IconSearchResult, searchedAt = new Date().toISOString()): void {
  writeProjectIcon(db, project, {
    found_root: found?.root ?? null, found_file: found?.file ?? null, found_size: found?.size ?? null, found_mtime: found?.mtime ?? null,
    found_bytes: found?.bytes ?? null, mime: found?.mime ?? null, searched_at: searchedAt, search_result: result,
  })
}

/** `{ project: v }` for each project that draws a picture, cut by scope: revisions only, no bytes or paths. */
export function projectIconRevisions(db: Database.Database, scope: ProjectScope): Record<string, string> {
  const rows = db.prepare(`SELECT project, v FROM project_icons WHERE v IS NOT NULL${scopeClause('project', scope)} ORDER BY project`)
    .all(...scopeParam(scope)) as Array<{ project: string; v: string }>
  return Object.fromEntries(rows.map((row) => [row.project, row.v]))
}

/** The bytes a project draws and their type, or null: no picture, or out of scope. */
export function drawnProjectIcon(db: Database.Database, project: string, scope: ProjectScope): { bytes: Buffer; mime: string; v: string } | null {
  const row = db.prepare(`SELECT picked, letters, found_bytes, mime, v FROM project_icons WHERE project = ? AND v IS NOT NULL${scopeClause('project', scope)}`)
    .get(project, ...scopeParam(scope)) as Pick<ProjectIcon, 'picked' | 'letters' | 'found_bytes' | 'mime' | 'v'> | undefined
  if (!row) return null
  if (row.picked) return { bytes: row.picked, mime: 'image/png', v: row.v! }
  return row.found_bytes && row.mime ? { bytes: row.found_bytes, mime: row.mime, v: row.v! } : null
}

/** Settings' source line for each project with a row: where its picture comes from, and the last search. */
export function projectIconDetails(db: Database.Database): Array<{ project: string; from: 'picked' | 'letters' | 'found' | null; found_file: string | null; search_result: IconSearchResult | null }> {
  return [...projectIconStates(db).values()].sort((a, b) => (a.project < b.project ? -1 : 1)).map((row) => ({
    project: row.project,
    from: row.picked ? 'picked' : row.letters ? 'letters' : row.v ? 'found' : null,
    found_file: row.found_file,
    search_result: row.search_result,
  }))
}

/**
 * Every recorded git folder of every project, with the first and last time an item or plan named it, newest
 * first: the folders the picture search may read. Launch worktrees and the reserved projects are left out, as
 * in listLaunchFolders.
 */
export function projectRoots(db: Database.Database): Array<{ project: string; root: string; first_at: string; last_at: string }> {
  return db.prepare(`SELECT project, repo_root AS root, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM (
        SELECT repo_root, project, created_at FROM items WHERE repo_root IS NOT NULL AND repo_root <> ''
        UNION ALL
        SELECT repo_root, project, created_at FROM boards WHERE repo_root IS NOT NULL AND repo_root <> ''
      ) WHERE project NOT IN ('@sessions', '@mesh')
        AND repo_root NOT IN (SELECT worktree_path FROM launches WHERE worktree_path IS NOT NULL)
      GROUP BY project, repo_root ORDER BY last_at DESC, root ASC`).all() as Array<{ project: string; root: string; first_at: string; last_at: string }>
}

// ── the shared location: a card's files copied to the person's Google Drive ─────
//
// One settings row (id 1, made by the migration; nothing secret), a copy per real path
// (shared_copies) and a link per path a card names (shared_links). The viewer's job and routes are
// the only writers; no snapshot reads these tables. The orphan rule: a copy no link names is
// deleted, unless Drive already holds it (remote_id), so the same Drive file is replaced if a card
// names it again. Architecture notes: docs/architecture/remote-inbox.md.

export type SharedState = 'disconnected' | 'connected' | 'needs_reconnect'
export type SharedCopyState = 'waiting' | 'uploading' | 'shared' | 'failed'
export interface SharedSettings {
  state: SharedState
  account_id: string | null
  account_email: string | null
  root_id: string | null
  root_link: string | null
  folders: Record<string, string>
  projects_all: boolean
  projects: string[]
  day: string | null
  day_count: number
  day_bytes: number
  lease_owner: string | null
  lease_until: number | null
  updated_at: string
}
export interface SharedCopy {
  real_path: string
  project: string
  name: string | null
  state: SharedCopyState
  reason: string | null
  remote_id: string | null
  link: string | null
  size: number | null
  mtime_ms: number | null
  md5: string | null
  attempts: number
  next_try_at: number | null
  sent_at: number | null
  updated_at: string
}
export interface SharedFileView { path: string; state: SharedCopyState; reason?: string; link?: string }

/** Uploads started per hub day, failed ones included. */
export const SHARED_DAY_FILES = 300
/** Bytes of the uploads started per hub day (500 MB). */
export const SHARED_DAY_BYTES = 524_288_000
const COPY_COLUMNS = ['project', 'name', 'state', 'reason', 'remote_id', 'link', 'size', 'mtime_ms', 'md5', 'attempts', 'next_try_at', 'sent_at'] as const
// whether the project in `column` is turned on
const sharedOn = (column: string): string =>
  `(SELECT projects_all = 1 OR ${column} IN (SELECT value FROM json_each(projects)) FROM shared_location WHERE id = 1)`
// whether a card that is still open (an open item, or a row of an active plan) of a project turned on
// names the copy: the condition for listing, starting and rechecking an upload. A closed card keeps its
// links only so it can still show its copy.
// A friend's card (`person` set) never counts: a link a hub recorded for one is as good as none.
const LINKED_ON = `EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path AND ${sharedOn('l.project')} AND CASE l.kind
    WHEN 'item' THEN EXISTS (SELECT 1 FROM items i WHERE i.id = l.entity_id AND i.status = 'open' AND i.person IS NULL)
    ELSE EXISTS (SELECT 1 FROM board_rows r JOIN boards b ON b.id = r.board_id
      WHERE r.id = l.entity_id AND b.status = 'active' AND r.person IS NULL AND b.person IS NULL) END)`

export function getSharedLocation(db: Database.Database): SharedSettings {
  const { id: _id, folders, projects_all, projects, ...row } = db.prepare(`SELECT * FROM shared_location WHERE id = 1`).get() as
    Omit<SharedSettings, 'folders' | 'projects_all' | 'projects'> & { id: number; folders: string; projects_all: number; projects: string }
  return { ...row, folders: JSON.parse(folders) as Record<string, string>, projects_all: projects_all === 1, projects: JSON.parse(projects) as string[] }
}

/** The sign-in's state; an account field left out keeps its value. */
export function setSharedConnection(db: Database.Database, s: { state: SharedState; account_id?: string | null; account_email?: string | null }): void {
  db.prepare(`UPDATE shared_location SET state = @state, updated_at = @now,
      account_id = CASE WHEN @setId = 1 THEN @id ELSE account_id END,
      account_email = CASE WHEN @setEmail = 1 THEN @email ELSE account_email END WHERE id = 1`)
    .run({ state: s.state, now: new Date().toISOString(), setId: s.account_id === undefined ? 0 : 1, id: s.account_id ?? null,
      setEmail: s.account_email === undefined ? 0 : 1, email: s.account_email ?? null })
}

export function setSharedFolders(db: Database.Database, f: { root_id: string | null; root_link: string | null; folders: Record<string, string> }): void {
  db.prepare(`UPDATE shared_location SET root_id = ?, root_link = ?, folders = ? WHERE id = 1`).run(f.root_id, f.root_link, JSON.stringify(f.folders))
}

/** Disconnect: forgets the account, the folders and every copy and link; the projects and the day's counts stay. */
export function clearSharedAccount(db: Database.Database): void {
  db.transaction(() => {
    db.prepare(`UPDATE shared_location SET state = 'disconnected', account_id = NULL, account_email = NULL, root_id = NULL,
        root_link = NULL, folders = '{}', updated_at = ? WHERE id = 1`).run(new Date().toISOString())
    db.prepare(`DELETE FROM shared_links`).run()
    db.prepare(`DELETE FROM shared_copies`).run()
  }).immediate()
}

// The orphan rule, inside the caller's transaction. A copy Drive does not hold yet, and that no card
// of its own project names any more, first moves to the project of its oldest link (with a new name
// to choose), so a project turned off gives no folder its name. A copy whose upload is running is left
// alone: the next pass after it ends keeps it if Drive then holds it, and deletes it if not.
function dropOrphanCopies(db: Database.Database): void {
  db.prepare(`UPDATE shared_copies AS c SET name = NULL,
      project = (SELECT l.project FROM shared_links l WHERE l.real_path = c.real_path ORDER BY l.rowid LIMIT 1)
    WHERE remote_id IS NULL AND state <> 'uploading'
      AND NOT EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path AND l.project = c.project)
      AND EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path)`).run()
  db.prepare(`DELETE FROM shared_copies AS c WHERE remote_id IS NULL AND state <> 'uploading'
      AND NOT EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path)`).run()
}

/** The projects whose cards' files are copied; the links of a project now off go, then the orphan rule. */
export function chooseSharedProjects(db: Database.Database, p: { all: boolean; names: string[] }): void {
  const names = JSON.stringify([...new Set(p.names)].sort())
  db.transaction(() => {
    db.prepare(`UPDATE shared_location SET projects_all = @all, projects = @names, updated_at = @now
      WHERE id = 1 AND (projects_all IS NOT @all OR projects IS NOT @names)`).run({ all: p.all ? 1 : 0, names, now: new Date().toISOString() })
    db.prepare(`DELETE FROM shared_links WHERE NOT ${sharedOn('shared_links.project')}`).run()
    dropOrphanCopies(db)
  }).immediate()
}

/**
 * The job's lease, extended to `nowMs + ms` unless refused. `held`: it is this owner's, expired or not,
 * and nothing is reset. `taken`: it was free, or another owner's had expired, so every upload left
 * `uploading` belonged to a job that is gone, and each waits again (keeping its place in the queue).
 * `refused`: another owner's lease is live.
 */
export function claimSharedLease(db: Database.Database, owner: string, nowMs: number, ms: number): 'held' | 'taken' | 'refused' {
  return db.transaction((): 'held' | 'taken' | 'refused' => {
    const lease = db.prepare(`SELECT lease_owner, lease_until FROM shared_location WHERE id = 1`).get() as { lease_owner: string | null; lease_until: number | null }
    const mine = lease.lease_owner === owner
    if (!mine && lease.lease_owner !== null && lease.lease_until !== null && lease.lease_until > nowMs) return 'refused'
    db.prepare(`UPDATE shared_location SET lease_owner = ?, lease_until = ? WHERE id = 1`).run(owner, nowMs + ms)
    if (mine) return 'held'
    db.prepare(`UPDATE shared_copies SET state = 'waiting' WHERE state = 'uploading'`).run()
    return 'taken'
  }).immediate()
}

// whether the hub day @day starts the counts over: a day LATER than the stored one does, and so does a stored
// day more than one day ahead (a clock that was once ahead); a clock set back by up to a day keeps counting
// against the stored day
const NEW_DAY = `(day IS NULL OR @day > day OR day > date(@day, '+1 day'))`

/** Counts one upload of `bytes` against the hub day `day`, or answers false when the day's files or bytes are used up. */
export function takeSharedDayToken(db: Database.Database, day: string, bytes: number): boolean {
  return db.prepare(`UPDATE shared_location SET day = CASE WHEN ${NEW_DAY} THEN @day ELSE day END,
      day_count = CASE WHEN ${NEW_DAY} THEN 1 ELSE day_count + 1 END,
      day_bytes = CASE WHEN ${NEW_DAY} THEN @bytes ELSE day_bytes + @bytes END
    WHERE id = 1 AND CASE WHEN ${NEW_DAY} THEN @bytes <= @max ELSE day_count < @files AND day_bytes + @bytes <= @max END`)
    .run({ day, bytes, files: SHARED_DAY_FILES, max: SHARED_DAY_BYTES }).changes === 1
}

/** What is left of the hub day `day`: its files and bytes (a day that starts the counts over has them all). Writes nothing. */
export function sharedDayLeft(db: Database.Database, day: string): { files: number; bytes: number } {
  const s = db.prepare(`SELECT ${NEW_DAY} AS fresh, day_count, day_bytes FROM shared_location WHERE id = 1`).get({ day }) as { fresh: number; day_count: number; day_bytes: number }
  const fresh = s.fresh === 1
  return { files: SHARED_DAY_FILES - (fresh ? 0 : s.day_count), bytes: SHARED_DAY_BYTES - (fresh ? 0 : s.day_bytes) }
}

/** The most open projects the status lists, and the longest name: the projects route's own limits. */
const OPEN_PROJECTS_MAX = 200
const PROJECT_NAME_MAX = 200

/**
 * The projects of the open cards the page shows (open questions, notes and hand-offs) and of the active plans, sorted, without a
 * closed or reserved project, for the status route: the paired Mac's Settings offers them to tick, since the hub has no route that
 * lists them. A name the projects route would refuse (empty, over 200 characters, a control character) is left out; the list stops at 200.
 */
export function openProjects(db: Database.Database): string[] {
  const rows = db.prepare(
    `SELECT project FROM items WHERE status = 'open' AND (kind IN ('question', 'note') OR (kind = 'done' AND handoff = 1))
     UNION SELECT project FROM boards WHERE status = 'active' ORDER BY project`,
  ).all() as Array<{ project: string }>
  const closed = new Set(closedProjects(db))
  return rows.map((r) => r.project)
    .filter((name) => name.length >= 1 && name.length <= PROJECT_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) && !isReservedProject(name) && !closed.has(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, OPEN_PROJECTS_MAX)
}

/**
 * The cards whose files may be copied: open items not written by a hook, and rows of active plans, of projects turned on and not
 * reserved. Never another person's (`person` set): a path on a friend's card means nothing on this Mac, so it is never copied.
 */
export function listSharedCandidates(db: Database.Database): { items: Item[]; rows: Array<{ row: BoardRow; board: Board }> } {
  return db.transaction(() => {
    const items = (db.prepare(`SELECT * FROM items WHERE status = 'open' AND agent <> 'hook' AND person IS NULL AND ${sharedOn('items.project')}
      ORDER BY created_at, rowid`).all() as StoredItem[]).filter((row) => !isReservedProject(row.project)).map(parseItem)
    const boards = (db.prepare(`SELECT * FROM boards WHERE status = 'active' AND person IS NULL AND ${sharedOn('boards.project')} ORDER BY created_at, rowid`)
      .all() as Board[]).filter((board) => !isReservedProject(board.project))
    const read = db.prepare(`SELECT ${ROW_COLUMNS} FROM board_rows WHERE board_id = ? AND person IS NULL ORDER BY position`)
    return { items, rows: boards.flatMap((board) => withUnseen(read.all(board.id) as BoardRowRecord[]).map((row) => ({ row, board }))) }
  })()
}

/** One card's file links, as the rule found them. */
export interface SharedCard { kind: 'item' | 'row'; id: string; project: string; links: Array<{ path: string; real_path: string }> }

// a link of a deleted item or row, of a friend's card or step, or of a project turned off (a closed card keeps its links)
const PRUNABLE = `NOT ${sharedOn('shared_links.project')}
  OR (kind = 'item' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.id = shared_links.entity_id AND i.person IS NULL))
  OR (kind = 'row' AND NOT EXISTS (SELECT 1 FROM board_rows r JOIN boards b ON b.id = r.board_id
    WHERE r.id = shared_links.entity_id AND r.person IS NULL AND b.person IS NULL))`
// a copy the orphan rule would move or delete
const ORPHAN = `remote_id IS NULL AND state <> 'uploading'
  AND NOT EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path AND l.project = c.project)`

/**
 * Makes each card's links equal its list; a new real path gets a waiting copy. With `prune` (the full
 * pass), the links of a deleted item or row, or of a project turned off, go too. Then the orphan rule.
 * It compares with a plain read and writes only what differs, all in one transaction; with nothing to
 * change it writes nothing and opens no write transaction.
 */
export function recordSharedCards(db: Database.Database, cards: SharedCard[], nowIso: string, opts: { prune?: boolean } = {}): void {
  const had = new Map<string, Map<string, { project: string; real_path: string }>>()
  for (const link of db.prepare(`SELECT kind, entity_id, path, project, real_path FROM shared_links`).all() as
    Array<{ kind: string; entity_id: string; path: string; project: string; real_path: string }>) {
    const key = `${link.kind} ${link.entity_id}`
    had.set(key, (had.get(key) ?? new Map<string, { project: string; real_path: string }>()).set(link.path, link))
  }
  const copies = new Set(db.prepare(`SELECT real_path FROM shared_copies`).pluck().all() as string[])
  const drop: Array<[string, string, string]> = []
  const put: Array<[string, string, string, string, string]> = []
  const fresh: Array<[string, string]> = []
  for (const card of cards) {
    const links = had.get(`${card.kind} ${card.id}`) ?? new Map<string, { project: string; real_path: string }>()
    const want = new Map(card.links.map((link) => [link.path, link.real_path]))
    for (const path of links.keys()) if (!want.has(path)) drop.push([card.kind, card.id, path])
    for (const [path, real] of want) {
      const old = links.get(path)
      if (old === undefined || old.project !== card.project || old.real_path !== real) put.push([card.kind, card.id, path, card.project, real])
      if (!copies.has(real)) {
        copies.add(real)
        fresh.push([real, card.project])
      }
    }
  }
  const prunable = opts.prune === true && db.prepare(`SELECT EXISTS (SELECT 1 FROM shared_links WHERE ${PRUNABLE})`).pluck().get() === 1
  const orphans = db.prepare(`SELECT EXISTS (SELECT 1 FROM shared_copies c WHERE ${ORPHAN})`).pluck().get() === 1
  if (drop.length === 0 && put.length === 0 && fresh.length === 0 && !prunable && !orphans) return
  db.transaction(() => {
    const del = db.prepare(`DELETE FROM shared_links WHERE kind = ? AND entity_id = ? AND path = ?`)
    for (const link of drop) del.run(...link)
    const upsert = db.prepare(`INSERT INTO shared_links (kind, entity_id, path, project, real_path) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (kind, entity_id, path) DO UPDATE SET project = excluded.project, real_path = excluded.real_path`)
    for (const link of put) upsert.run(...link)
    const copy = db.prepare(`INSERT OR IGNORE INTO shared_copies (real_path, project, state, updated_at) VALUES (?, ?, 'waiting', ?)`)
    for (const [real, project] of fresh) copy.run(real, project, nowIso)
    if (opts.prune === true) db.prepare(`DELETE FROM shared_links WHERE ${PRUNABLE}`).run()
    dropOrphanCopies(db)
  }).immediate()
}

/**
 * Waiting and failed copies that are due and that an open card of a project turned on names, the longest
 * waiting first. A copy that gave up (`gave_up`) is due once a day; the recheck may set it waiting sooner.
 */
export function listDueSharedCopies(db: Database.Database, nowMs: number, limit: number): SharedCopy[] {
  return db.prepare(`SELECT * FROM shared_copies c WHERE (state = 'waiting' AND (next_try_at IS NULL OR next_try_at <= @now)
      OR state = 'failed' AND next_try_at <= @now)
    AND ${LINKED_ON} ORDER BY updated_at, real_path LIMIT @limit`).all({ now: nowMs, limit }) as SharedCopy[]
}

/** Writes `patch` to the copy only while it is in the `expected` state; `updated_at` is now unless the patch gives one. */
export function updateSharedCopy(db: Database.Database, realPath: string, expected: SharedCopyState, patch: Partial<SharedCopy>): boolean {
  const values: Record<string, unknown> = { real_path: realPath, expected, updated_at: patch.updated_at ?? new Date().toISOString() }
  const sets = ['updated_at = @updated_at']
  for (const column of COPY_COLUMNS) {
    if (patch[column] === undefined) continue
    sets.push(`${column} = @${column}`)
    values[column] = patch[column]
  }
  return db.prepare(`UPDATE shared_copies SET ${sets.join(', ')} WHERE real_path = @real_path AND state = @expected`).run(values).changes === 1
}

/**
 * Moves a copy from `expected` to uploading, only while a card of a project turned on still names it:
 * a project turned off, or a path gone from its card, stops the upload at once (the orphan rule has
 * already run for it). False when nothing was written.
 */
export function startSharedUpload(db: Database.Database, realPath: string, expected: SharedCopyState, nowIso: string): boolean {
  return db.prepare(`UPDATE shared_copies AS c SET state = 'uploading', reason = NULL, updated_at = ?
    WHERE real_path = ? AND state = ? AND ${LINKED_ON}`).run(nowIso, realPath, expected).changes === 1
}

/**
 * The hourly recheck, of the copies an open card of a project turned on names: shared copies sent
 * between the two times, inclusive, then the copies that gave up.
 */
export function listSharedRecheck(db: Database.Database, sentBeforeMs: number, sentAfterMs: number): SharedCopy[] {
  return db.prepare(`SELECT * FROM shared_copies c WHERE (state = 'shared' AND sent_at <= ? AND sent_at >= ? OR state = 'failed' AND reason = 'gave_up')
    AND ${LINKED_ON} ORDER BY state = 'failed', sent_at, real_path`).all(sentBeforeMs, sentAfterMs) as SharedCopy[]
}

/** The Drive id of an upload whose copy another viewer took over meanwhile: kept only where the copy has none yet. */
export function keepSharedRemoteId(db: Database.Database, realPath: string, remoteId: string): boolean {
  return db.prepare(`UPDATE shared_copies SET remote_id = ? WHERE real_path = ? AND remote_id IS NULL`).run(remoteId, realPath).changes === 1
}

export function sharedNameTaken(db: Database.Database, project: string, name: string): boolean {
  return db.prepare(`SELECT 1 FROM shared_copies WHERE project = ? AND name = ? LIMIT 1`).get(project, name) !== undefined
}

/** The copies cards name, by state (waiting includes uploading), and the failed ones by reason, most first. */
export function sharedCounts(db: Database.Database): { shared: number; waiting: number; failed: number; failures: Array<{ reason: string; count: number }> } {
  const rows = db.prepare(`SELECT state, reason, COUNT(*) AS count FROM shared_copies c
    WHERE EXISTS (SELECT 1 FROM shared_links l WHERE l.real_path = c.real_path) GROUP BY state, reason`).all() as
    Array<{ state: SharedCopyState; reason: string | null; count: number }>
  const total = (...states: SharedCopyState[]): number => rows.filter((r) => states.includes(r.state)).reduce((sum, r) => sum + r.count, 0)
  const failures = rows.filter((r) => r.state === 'failed').map((r) => ({ reason: r.reason ?? 'refused', count: r.count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
  return { shared: total('shared'), waiting: total('waiting', 'uploading'), failed: total('failed'), failures }
}

type SharedLinkRow = { kind: 'item' | 'row'; id: string; path: string; state: SharedCopyState; reason: string | null; link: string | null }
const SHARED_LINK_ROWS = `SELECT l.kind, l.entity_id AS id, l.path, c.state, c.reason, c.link FROM shared_links l JOIN shared_copies c ON c.real_path = l.real_path`

// a link as cards and agents see it: the failure word when failed, needs_reconnect on a copy that waits for it
function sharedView(row: SharedLinkRow, reconnect: boolean): SharedFileView {
  const view: SharedFileView = { path: row.path, state: row.state }
  if (row.state === 'failed' && row.reason !== null) view.reason = row.reason
  else if (reconnect && (row.state === 'waiting' || row.state === 'uploading')) view.reason = 'needs_reconnect'
  if (row.link !== null) view.link = row.link
  return view
}
const needsReconnect = (db: Database.Database): boolean => db.prepare(`SELECT state FROM shared_location WHERE id = 1`).pluck().get() === 'needs_reconnect'

/** The newest `limit` links, newest first, and how many more there are. */
export function listSharedFiles(db: Database.Database, limit: number): { files: Array<SharedFileView & { kind: 'item' | 'row'; id: string }>; more: number } {
  return db.transaction(() => {
    const reconnect = needsReconnect(db)
    const rows = db.prepare(`${SHARED_LINK_ROWS} ORDER BY l.rowid DESC LIMIT ?`).all(limit) as SharedLinkRow[]
    const total = db.prepare(`SELECT COUNT(*) FROM shared_links l JOIN shared_copies c ON c.real_path = l.real_path`).pluck().get() as number
    return { files: rows.map((row) => ({ kind: row.kind, id: row.id, ...sharedView(row, reconnect) })), more: total - rows.length }
  })()
}

/** The links of these items or rows, by id, in the order they were made; an id with none is absent. */
export function listSharedFilesFor(db: Database.Database, kind: 'item' | 'row', ids: string[]): Map<string, SharedFileView[]> {
  return db.transaction(() => {
    const reconnect = needsReconnect(db)
    const rows = db.prepare(`${SHARED_LINK_ROWS} WHERE l.kind = ? AND l.entity_id IN (SELECT value FROM json_each(?)) ORDER BY l.rowid`)
      .all(kind, JSON.stringify(ids)) as SharedLinkRow[]
    const files = new Map<string, SharedFileView[]>()
    for (const row of rows) files.set(row.id, [...(files.get(row.id) ?? []), sharedView(row, reconnect)])
    return files
  })()
}
