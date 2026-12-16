import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  advanceBoardRow,
  annotateBoardRow,
  annotateItem,
  answerItem,
  archiveBoard,
  clearRowHandled,
  dismissItem,
  getBoard,
  getBoardByTitle,
  insertItem,
  listBoards,
  listItems,
  listPending,
  listPendingRows,
  listUnansweredBoardRows,
  markAnnotationDelivered,
  markReplySeen,
  markRowHandled,
  openDb,
  pinBoardRow,
  pinItem,
  replyItem,
  resolveItem,
  snoozeBoardRow,
  snoozeItem,
  stopBoardRowWatch,
  stopItemWatch,
  getItem,
  unarchiveBoard,
  updateBoardRow as writeBoardRow,
  upsertBoard as writeBoard,
} from '../src/store.js'
import type { RowStatus } from '../src/store.js'
import { scratchDir } from './scratch.js'

function freshDb(): Database.Database {
  return openDb(join(scratchDir('lifecycle-'), 'inbox.db'))
}

function boardState(db: Database.Database, project: string, title: string) {
  return [...listBoards(db), ...listBoards(db, { status: 'archived' })]
    .find((board) => board.project === project && board.title === title)
}

function upsertBoard(db: Database.Database, input: Parameters<typeof writeBoard>[1]) {
  const existing = boardState(db, input.project, input.title)
  return writeBoard(db, {
    ...input,
    expectedVersion: input.expectedVersion ?? existing?.revision,
    rows: input.rows.map((row) => {
      const current = existing?.rows.find((candidate) => candidate.label === row.label)
      return current && row.revision === undefined
        ? { ...row, revision: current.revision }
        : row
    }),
  })
}

function updateBoardRow(db: Database.Database, input: Parameters<typeof writeBoardRow>[1]) {
  const existing = boardState(db, input.project, input.title)
  const row = existing?.rows.find((candidate) => candidate.label === input.label)
  return writeBoardRow(db, {
    ...input,
    expectedBoardVersion: input.expectedBoardVersion ?? existing?.revision,
    expectedRevision: input.expectedRevision ?? row?.revision,
  })
}

const HOLD_WRITE_LOCK = `
  import Database from 'better-sqlite3'
  const db = new Database(process.argv[1])
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  db.exec('BEGIN IMMEDIATE')
  db.prepare(\`
    INSERT INTO items (
      id, project, stream, agent, kind, title, detail, next_step, impact,
      next_after, status, created_at, updated_at
    ) VALUES (
      'during-migration', 'p', '', 'holder', 'note', 'concurrent write',
      '', '', '', '', 'open', '2026-08-07T00:00:00.000Z',
      '2026-08-07T00:00:00.000Z'
    )
  \`).run()
  process.stdout.write('locked\\n')
  setTimeout(() => {
    db.exec('COMMIT')
    db.close()
  }, 350)
`

describe('action lifecycle storage', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('waits for a concurrent writer before migration reads and preserves its commit', async () => {
    const path = join(scratchDir('migration-lock-'), 'inbox.db')
    openDb(path).close()

    const holder = spawn(process.execPath, ['--input-type=module', '-e', HOLD_WRITE_LOCK, path], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    holder.stderr.on('data', (chunk) => { stderr += String(chunk) })
    const exit = new Promise<number | null>((resolve) => holder.once('close', resolve))
    await new Promise<void>((resolve, reject) => {
      holder.stdout.once('data', (chunk) => {
        if (String(chunk) === 'locked\n') resolve()
        else reject(new Error(`unexpected lock-holder output: ${String(chunk)}`))
      })
      holder.once('error', reject)
      holder.once('close', (code) => reject(new Error(`lock holder exited before acquiring the lock (${code}): ${stderr}`)))
    })

    const started = Date.now()
    const migrated = openDb(path)
    const waitedMs = Date.now() - started
    expect(waitedMs).toBeGreaterThanOrEqual(150)
    expect(listItems(migrated).map((item) => item.id)).toContain('during-migration')
    migrated.close()
    expect(await exit, stderr).toBe(0)
  }, 10000)

  it('backfills legacy item/row timestamps from their existing creation records', () => {
    const path = join(scratchDir('lifecycle-migration-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open', annotation TEXT, created_at TEXT NOT NULL,
        resolved_at TEXT, context TEXT NOT NULL DEFAULT '', options TEXT, reply TEXT,
        reply_context TEXT, replied_at TEXT, reply_seen_at TEXT, reply_source TEXT,
        session TEXT, repo TEXT, issue_ref INTEGER
      );
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_read_at TEXT,
        repo TEXT, issue_ref INTEGER, UNIQUE(project, title)
      );
      CREATE TABLE board_rows (
        id TEXT PRIMARY KEY, board_id TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '', options TEXT,
        context TEXT NOT NULL DEFAULT '', annotation TEXT, annotated_at TEXT,
        annotation_seen_at TEXT, annotation_seen_by TEXT, handled_at TEXT,
        handled_seen_at TEXT, handled_seen_by TEXT, position INTEGER NOT NULL,
        UNIQUE(board_id, label)
      );
      INSERT INTO items (
        id, project, kind, title, created_at
      ) VALUES ('i1', 'p', 'question', 'Legacy item', '2026-08-01T10:00:00.000Z');
      INSERT INTO boards (
        id, project, title, status, created_at, updated_at
      ) VALUES ('b1', 'p', 'Legacy board', 'active', '2026-08-01T09:00:00.000Z', '2026-08-02T09:00:00.000Z');
      INSERT INTO board_rows (
        id, board_id, label, status, position
      ) VALUES ('r1', 'b1', 'Legacy row', 'tracked', 0);
    `)
    legacy.close()

    const migrated = openDb(path)
    expect(listItems(migrated)[0]!.updated_at).toBe('2026-08-01T10:00:00.000Z')
    const legacyBoard = getBoard(migrated, 'p', 'Legacy board')!
    expect(legacyBoard.revision).toBe(1)
    const row = legacyBoard.rows[0]!
    expect(row.created_at).toBe('2026-08-01T09:00:00.000Z')
    expect(row.updated_at).toBe('2026-08-02T09:00:00.000Z')
    expect(row.action_started_at).toBe('2026-08-01T09:00:00.000Z')
    expect(row.action_version).toBe(1)
    expect(row.revision).toBe(1)
    expect(row.history).toEqual([])
    migrated.close()
  })

  it('round-trips ownership, impact, next-after and content change stamps', () => {
    const itemId = insertItem(db, {
      project: 'p',
      stream: 'main',
      agent: 'claude',
      kind: 'question',
      title: 'Merge PR #42?',
      detail: 'All review gates are green.',
      next_step: 'Choose whether to merge.',
      action_owner: 'approval',
      impact: 'Unblocks the implementation PR.',
      next_after: 'The agent starts implementation.',
      options: [{ label: 'Merge', recommended: true }, { label: 'Hold' }],
    })
    const item = listItems(db).find((candidate) => candidate.id === itemId)!
    expect(item).toMatchObject({
      action_owner: 'approval',
      impact: 'Unblocks the implementation PR.',
      next_after: 'The agent starts implementation.',
      outcome: '',
      outcome_at: null,
      snoozed_until: null,
      reply_kind: null,
    })
    expect(item.updated_at).toBe(item.created_at)

    const { boardId } = upsertBoard(db, {
      project: 'p',
      stream: 'main',
      agent: 'claude',
      title: 'Launch',
      rows: [{
        label: 'Recruit partners',
        status: 'blocked',
        note: 'The outreach kit is ready.',
        next_step: 'Choose the tracker.',
        action_owner: 'decision',
        impact: 'Required before outreach starts.',
        next_after: 'Send the first three messages.',
        options: [{ label: 'People Pipeline', recommended: true }, { label: 'Scratchpad' }],
      }],
    })
    const row = getBoard(db, 'p', 'Launch')!.rows[0]!
    expect(row).toMatchObject({
      action_owner: 'decision',
      impact: 'Required before outreach starts.',
      next_after: 'Send the first three messages.',
      action_version: 1,
      history: [],
      outcome: '',
      outcome_at: null,
      snoozed_until: null,
      annotation_kind: null,
    })
    expect(row.created_at).toMatch(/^\d{4}-/)
    expect(row.updated_at).toBe(row.created_at)
    expect(row.action_started_at).toBe(row.created_at)
    expect(boardId).toBeTruthy()
  })

  it('records clarification/decline kinds and never treats delivery as content change', async () => {
    const itemId = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'Choose',
    })
    const beforeItem = listItems(db)[0]!.updated_at
    await new Promise((resolve) => setTimeout(resolve, 2))
    replyItem(db, itemId, 'Please clarify the exact decision.', undefined, 'clarify')
    let item = listItems(db)[0]!
    expect(item.reply_kind).toBe('clarify')
    expect(item.updated_at > beforeItem).toBe(true)
    const itemChangedAt = item.updated_at
    markReplySeen(db, itemId, item.replied_at)
    item = listItems(db)[0]!
    expect(item.updated_at).toBe(itemChangedAt)

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Decide', status: 'blocked' }],
    })
    let row = getBoard(db, 'p', 'B')!.rows[0]!
    const beforeRow = row.updated_at
    await new Promise((resolve) => setTimeout(resolve, 2))
    annotateBoardRow(db, row.id, 'Declined: not this quarter.', 'decline')
    row = getBoard(db, 'p', 'B')!.rows[0]!
    expect(row.annotation_kind).toBe('decline')
    expect(row.updated_at > beforeRow).toBe(true)
    const rowChangedAt = row.updated_at
    markAnnotationDelivered(db, row.id, row.annotated_at, 'claude-code')
    expect(getBoard(db, 'p', 'B')!.rows[0]!.updated_at).toBe(rowChangedAt)
  })

  it('snoozes and wakes items and rows as human-owned content state', () => {
    const itemId = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'Choose',
    })
    const until = new Date(Date.now() + 60 * 60_000).toISOString()
    expect(snoozeItem(db, itemId, until)).toBe(true)
    expect(listItems(db)[0]!.snoozed_until).toBe(until)
    expect(snoozeItem(db, itemId, null)).toBe(true)
    expect(listItems(db)[0]!.snoozed_until).toBeNull()

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Task', status: 'blocked' }],
    })
    const rowId = getBoard(db, 'p', 'B')!.rows[0]!.id
    expect(snoozeBoardRow(db, rowId, until)).toBe(true)
    expect(getBoard(db, 'p', 'B')!.rows[0]!.snoozed_until).toBe(until)
    expect(listPendingRows(db, 'p')[0]).toMatchObject({
      row_id: rowId,
      snoozed_until: until,
    })
    expect(snoozeBoardRow(db, rowId, null)).toBe(true)
    expect(getBoard(db, 'p', 'B')!.rows[0]!.snoozed_until).toBeNull()
  })

  // #160: annotateBoardRow stores the TRIMMED text, so a cleared note is '' with
  // no kind — still unanswered for listUnansweredBoardRows and attention.js, which
  // therefore keep offering Snooze on the row. The snooze write must agree.
  it('snoozes and wakes a blocked row whose annotation the human cleared', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Task', status: 'blocked' }],
    })
    let board = getBoard(db, 'p', 'B')!
    const rowId = board.rows[0]!.id
    expect(annotateBoardRow(db, rowId, 'Merge it', 'answer', board.rows[0]!.revision, board.revision)).toBe(true)
    board = getBoard(db, 'p', 'B')!
    expect(annotateBoardRow(db, rowId, '', 'answer', board.rows[0]!.revision, board.revision)).toBe(true)
    board = getBoard(db, 'p', 'B')!
    let row = board.rows[0]!
    expect(row).toMatchObject({ annotation: '', annotation_kind: null, handled_at: null })
    expect(listUnansweredBoardRows(db, 'p').map((candidate) => candidate.id)).toEqual([rowId])

    const until = new Date(Date.now() + 60 * 60_000).toISOString()
    expect(snoozeBoardRow(db, rowId, until, row.revision, board.revision)).toBe(true)
    board = getBoard(db, 'p', 'B')!
    row = board.rows[0]!
    expect(row.snoozed_until).toBe(until)

    expect(snoozeBoardRow(db, rowId, null, row.revision, board.revision)).toBe(true)
    expect(getBoard(db, 'p', 'B')!.rows[0]!.snoozed_until).toBeNull()
  })

  it('still refuses to snooze an answered, handled, unblocked or stale row', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [
        { label: 'Answered', status: 'blocked' },
        { label: 'Kind only', status: 'blocked' },
        { label: 'Handled', status: 'blocked' },
        { label: 'Not blocked', status: 'partial' },
        { label: 'Stale', status: 'blocked' },
      ],
    })
    const current = (label: string) => {
      const board = getBoard(db, 'p', 'B')!
      return { board, row: board.rows.find((candidate) => candidate.label === label)! }
    }
    const until = new Date(Date.now() + 60 * 60_000).toISOString()
    const snooze = (label: string) => {
      const { board, row } = current(label)
      return snoozeBoardRow(db, row.id, until, row.revision, board.revision)
    }

    annotateBoardRow(db, current('Answered').row.id, 'Merge it')
    expect(snooze('Answered')).toBe(false)

    // Shapes annotateBoardRow cannot write, built directly so each guard is pinned
    // on its own: a legacy answer from before annotation_kind existed (text, NULL
    // kind) and a kind without text. Raw SQL is allowed HERE, in a test; store.ts
    // remains the only door for production code.
    const setResponse = (label: string, annotation: string, kind: string | null) => {
      db.prepare(`UPDATE board_rows SET annotation = ?, annotation_kind = ? WHERE id = ?`)
        .run(annotation, kind, current(label).row.id)
    }
    setResponse('Answered', 'Merge it', null)
    expect(snooze('Answered')).toBe(false)
    setResponse('Kind only', '', 'clarify')
    expect(snooze('Kind only')).toBe(false)

    // The rest carry a cleared annotation, so only their other guard can refuse.
    for (const label of ['Handled', 'Not blocked', 'Stale']) annotateBoardRow(db, current(label).row.id, '')
    expect(markRowHandled(db, current('Handled').row.id)).toBe(true)
    expect(snooze('Handled')).toBe(false)
    expect(snooze('Not blocked')).toBe(false)

    const { board, row } = current('Stale')
    expect(snoozeBoardRow(db, row.id, until, row.revision - 1, board.revision)).toBe(false)
    expect(snoozeBoardRow(db, row.id, until, row.revision, board.revision - 1)).toBe(false)
    expect(current('Stale').row.snoozed_until).toBeNull()
    expect(snooze('Stale')).toBe(true)

    expect(getBoard(db, 'p', 'B')!.rows.map((candidate) => [candidate.label, candidate.snoozed_until])).toEqual([
      ['Answered', null], ['Kind only', null], ['Handled', null], ['Not blocked', null], ['Stale', until],
    ])
  })

  it('records outcomes when agents acknowledge items and rows', () => {
    const itemId = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'Ship?',
    })
    resolveItem(db, itemId, 'Merged PR #42 and dispatched implementation.')
    expect(listItems(db)[0]).toMatchObject({
      status: 'resolved',
      outcome: 'Merged PR #42 and dispatched implementation.',
    })
    expect(listItems(db)[0]!.outcome_at).toMatch(/^\d{4}-/)

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Ship', status: 'blocked' }],
    })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Ship',
      status: 'done', outcome: 'Release shipped successfully.',
    })
    expect(getBoard(db, 'p', 'B')).toBeUndefined()
    const archived = db.prepare(`SELECT outcome, outcome_at FROM board_rows WHERE label = 'Ship'`).get() as {
      outcome: string
      outcome_at: string
    }
    expect(archived.outcome).toBe('Release shipped successfully.')
    expect(archived.outcome_at).toMatch(/^\d{4}-/)
  })

  it('does not rewrite outcome timestamps when the same result is replayed', async () => {
    const itemId = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'Ship?',
    })
    resolveItem(db, itemId, 'Shipped.')
    const firstItem = listItems(db)[0]!
    await new Promise((resolve) => setTimeout(resolve, 2))
    resolveItem(db, itemId, 'Shipped.')
    const secondItem = listItems(db)[0]!
    expect(secondItem.outcome_at).toBe(firstItem.outcome_at)
    expect(secondItem.updated_at).toBe(firstItem.updated_at)

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Ship', status: 'blocked' }],
    })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Ship',
      status: 'partial', outcome: 'Canary shipped.',
    })
    let row = getBoard(db, 'p', 'B')!.rows[0]!
    const firstOutcomeAt = row.outcome_at
    const firstUpdatedAt = row.updated_at
    await new Promise((resolve) => setTimeout(resolve, 2))
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Ship',
      expectedRevision: row.revision,
      outcome: 'Canary shipped.',
    })
    row = getBoard(db, 'p', 'B')!.rows[0]!
    expect(row.outcome_at).toBe(firstOutcomeAt)
    expect(row.updated_at).toBe(firstUpdatedAt)
  })

  it('advances the same row atomically, archives the prior action, and rejects stale versions', () => {
    upsertBoard(db, {
      project: 'p',
      stream: 'main',
      agent: 'claude',
      title: 'Launch',
      rows: [{
        label: 'Outreach',
        status: 'blocked',
        note: 'The kit is ready.',
        next_step: 'Choose the tracker.',
        action_owner: 'decision',
        impact: 'Required before outreach starts.',
        next_after: 'Send the first three messages.',
        options: [{ label: 'People Pipeline', recommended: true }, { label: 'Scratchpad' }],
        context: 'Long-lived market proof context.',
      }],
    })
    let board = getBoard(db, 'p', 'Launch')!
    let row = board.rows[0]!
    annotateBoardRow(db, row.id, 'People Pipeline', 'answer')
    snoozeBoardRow(db, row.id, '2026-08-06T12:00:00.000Z')
    board = getBoard(db, 'p', 'Launch')!
    row = board.rows[0]!

    const advanced = advanceBoardRow(db, {
      project: 'p',
      title: 'Launch',
      label: 'Outreach',
      expectedBoardVersion: board.revision,
      expectedRevision: row.revision,
      note: 'The tracker is selected.',
      next_step: 'Send the first three personalized messages.',
      action_owner: 'task',
      impact: 'Starts the design-partner evidence loop.',
      next_after: 'Review replies and schedule interviews.',
      options: [],
    })
    expect(advanced).toEqual({ ok: true, action_version: 2, revision: row.revision + 1, board_version: getBoard(db, 'p', 'Launch')!.revision })

    board = getBoard(db, 'p', 'Launch')!
    row = board.rows[0]!
    expect(row).toMatchObject({
      status: 'blocked',
      action_version: 2,
      note: 'The tracker is selected.',
      action_owner: 'task',
      annotation: null,
      annotation_kind: null,
      annotation_seen_at: null,
      handled_at: null,
      snoozed_until: null,
      outcome: '',
      context: 'Long-lived market proof context.',
    })
    expect(row.options).toBeNull()
    expect(row.history).toHaveLength(1)
    expect(row.history[0]).toMatchObject({
      version: 1,
      note: 'The kit is ready.',
      response_kind: 'answer',
      response: 'People Pipeline',
      action_owner: 'decision',
    })

    const stale = advanceBoardRow(db, {
      project: 'p',
      title: 'Launch',
      label: 'Outreach',
      expectedBoardVersion: board.revision,
      expectedRevision: 1,
      note: 'Stale overwrite',
      next_step: 'Do not write this.',
      action_owner: 'task',
      impact: 'None',
      options: [],
    })
    expect(stale).toEqual({ ok: false, reason: 'version_mismatch', revision: row.revision })
    expect(getBoard(db, 'p', 'Launch')!.rows[0]!.note).toBe('The tracker is selected.')
  })

  it('uses the same archive-and-reset path for an ordinary nonblocked → blocked transition', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{
        label: 'Deploy',
        status: 'blocked',
        note: 'Choose the window.',
        next_step: 'Pick today or tomorrow.',
        action_owner: 'decision',
        impact: 'Schedules the release.',
        options: [{ label: 'Today' }, { label: 'Tomorrow' }],
      }],
    })
    const rowId = getBoard(db, 'p', 'B')!.rows[0]!.id
    annotateBoardRow(db, rowId, 'Tomorrow', 'answer')
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Deploy',
      status: 'partial', outcome: 'Tomorrow selected.',
    })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Deploy',
      status: 'blocked',
      note: 'The release candidate is ready.',
      next_step: 'Upload the notarized build.',
      action_owner: 'task',
      impact: 'Required before tomorrow’s release.',
      options: [],
    })
    const next = getBoard(db, 'p', 'B')!.rows[0]!
    expect(next.action_version).toBe(2)
    expect(next.annotation).toBeNull()
    expect(next.outcome).toBe('')
    expect(next.history).toHaveLength(1)
    expect(next.history[0]).toMatchObject({ response: 'Tomorrow', outcome: 'Tomorrow selected.' })
  })

  it('rejects stale agent and human writes after a row advances', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{
        label: 'Deploy',
        status: 'blocked',
        note: 'Choose.',
        next_step: 'Choose today or tomorrow.',
        action_owner: 'decision',
        impact: 'Schedules release.',
        options: [{ label: 'Today' }, { label: 'Tomorrow' }],
      }],
    })
    const board = getBoard(db, 'p', 'B')!
    const row = board.rows[0]!
    advanceBoardRow(db, {
      project: 'p',
      title: 'B',
      label: 'Deploy',
      expectedBoardVersion: board.revision,
      expectedRevision: 1,
      note: 'Window chosen.',
      next_step: 'Upload the build.',
      action_owner: 'task',
      impact: 'Required for release.',
    })

    expect(() => upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{
        label: 'Deploy',
        status: 'blocked',
        revision: 1,
        note: 'Stale action.',
        next_step: 'Do the old thing.',
        action_owner: 'task',
        impact: 'Wrong.',
      }],
    })).toThrow(/revision/)
    expect(annotateBoardRow(db, row.id, 'Stale answer', 'answer', 1)).toBe(false)
    expect(getBoard(db, 'p', 'B')!.rows[0]).toMatchObject({
      action_version: 2,
      note: 'Window chosen.',
      annotation: null,
    })
  })

  it('rejects a second browser response that targets the same stale row revision', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Choose', status: 'blocked' }],
    })
    const board = getBoard(db, 'p', 'B')!
    const row = board.rows[0]!
    expect(annotateBoardRow(db, row.id, 'First answer', 'answer', row.revision, board.revision)).toBe(true)
    expect(annotateBoardRow(db, row.id, 'Stale second answer', 'answer', row.revision, board.revision)).toBe(false)
    expect(getBoard(db, 'p', 'B')!.rows[0]!.annotation).toBe('First answer')
  })

  it('pins archive state to the board revision in both directions', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'One', status: 'tracked' }],
    })

    let board = getBoard(db, 'p', 'B')!
    const staleBoardRevision = board.revision
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Two',
      status: 'tracked',
    })
    board = getBoard(db, 'p', 'B')!
    expect(archiveBoard(db, board.id, staleBoardRevision)).toBe(false)
    expect(getBoard(db, 'p', 'B')).toBeDefined()

    const preArchiveRevision = board.revision
    expect(archiveBoard(db, board.id, preArchiveRevision)).toBe(true)
    const archived = listBoards(db, { status: 'archived' }).find((candidate) => candidate.id === board.id)!
    expect(() => writeBoardRow(db, {
      project: 'p',
      stream: '',
      agent: 'a',
      title: 'B',
      label: 'One',
      expectedBoardVersion: preArchiveRevision,
      expectedRevision: archived.rows[0]!.revision,
      note: 'Stale overwrite',
    })).toThrow(/board version/)
    expect(listBoards(db, { status: 'archived' }).find((candidate) => candidate.id === board.id)).toBeDefined()
  })

  it('rejects duplicate row labels before mutating lifecycle state', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{ label: 'Deploy', status: 'tracked' }],
    })
    const before = getBoard(db, 'p', 'B')!
    expect(() => writeBoard(db, {
      project: 'p',
      stream: '',
      agent: 'a',
      title: 'B',
      expectedVersion: before.revision,
      rows: [
        { label: 'Deploy', revision: before.rows[0]!.revision, status: 'partial' },
        { label: 'Deploy', revision: before.rows[0]!.revision, status: 'blocked' },
      ],
    })).toThrow(/duplicate/)
    expect(getBoard(db, 'p', 'B')).toMatchObject({
      revision: before.revision,
      rows: [{ status: 'tracked', revision: before.rows[0]!.revision }],
    })
  })

  it('preserves an omitted note and invalidates a blocked snapshot after acknowledgement', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{
        label: 'Deploy',
        status: 'blocked',
        note: 'Keep this TLDR.',
        next_step: 'Choose.',
        action_owner: 'decision',
        impact: 'Schedules release.',
        options: [{ label: 'Go' }, { label: 'Hold' }],
      }],
    })
    let board = getBoard(db, 'p', 'B')!
    const staleRevision = board.rows[0]!.revision
    const boardRevision = board.revision
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B',
      rows: [{
        label: 'Deploy',
        revision: staleRevision,
        status: 'blocked',
      }],
    })
    board = getBoard(db, 'p', 'B')!
    expect(board.rows[0]!.note).toBe('Keep this TLDR.')
    expect(board.rows[0]!.revision).toBe(staleRevision)
    expect(board.revision).toBe(boardRevision)

    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'Deploy',
      status: 'done', outcome: 'Acknowledged.',
    })
    board = [...listBoards(db), ...listBoards(db, { status: 'archived' })]
      .find((candidate) => candidate.title === 'B')!
    expect(board.rows[0]!.revision).toBeGreaterThan(staleRevision)
    expect(() => writeBoard(db, {
      project: 'p',
      stream: '',
      agent: 'a',
      title: 'B',
      expectedVersion: board.revision,
      rows: [{
        label: 'Deploy',
        revision: staleRevision,
        status: 'blocked',
        note: 'Stale reopen.',
        next_step: 'Do not reopen.',
        action_owner: 'task',
        impact: 'Wrong.',
      }],
    })).toThrow(/revision/)
  })

  // #158: a row's revision is the CAS token the native notification pins, so a
  // re-send that only MOVES a row must not version it. The board revision still
  // records the move, because it is what protects a full-table snapshot.
  describe('position-only re-sends (#158)', () => {
    const DEPLOY = {
      label: 'Deploy',
      status: 'blocked' as const,
      note: 'The release candidate is ready.',
      next_step: 'Choose the deploy window.',
      action_owner: 'decision' as const,
      impact: 'Schedules the release.',
      options: [{ label: 'Today', recommended: true }, { label: 'Tomorrow' }],
    }
    const UPLOAD = {
      label: 'Upload',
      status: 'blocked' as const,
      note: 'The build is notarized.',
      next_step: 'Upload the build to the store.',
      action_owner: 'task' as const,
      impact: 'Required before release.',
    }
    const tick = () => new Promise((resolve) => setTimeout(resolve, 2))
    const board = () => getBoard(db, 'p', 'B')!
    const labels = () => board().rows.map((row) => row.label)

    it('moves unchanged rows without a row revision or content stamp, but versions the board', async () => {
      upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [DEPLOY, UPLOAD] })
      const original = board()
      const [deploy, upload] = original.rows
      await tick()

      writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: original.revision,
        rows: [
          { label: 'Build', status: 'partial', note: 'CI is running.' },
          { label: 'Deploy', revision: deploy!.revision, status: 'blocked' },
          { label: 'Upload', revision: upload!.revision, status: 'blocked' },
        ],
      })
      const inserted = board()
      expect(labels()).toEqual(['Build', 'Deploy', 'Upload'])
      expect(inserted.revision).toBeGreaterThan(original.revision)
      for (const before of [deploy!, upload!]) {
        expect(inserted.rows.find((row) => row.id === before.id)).toMatchObject({
          revision: before.revision,
          updated_at: before.updated_at,
          action_version: before.action_version,
        })
      }
      await tick()

      // A pure swap changes nothing but order: only the board version records it.
      writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: inserted.revision,
        rows: [...inserted.rows].reverse().map((row) => ({ label: row.label, revision: row.revision, status: row.status })),
      })
      const swapped = board()
      expect(labels()).toEqual(['Upload', 'Deploy', 'Build'])
      expect(swapped.revision).toBeGreaterThan(inserted.revision)
      for (const before of inserted.rows) {
        expect(swapped.rows.find((row) => row.id === before.id)).toMatchObject({
          revision: before.revision,
          updated_at: before.updated_at,
        })
      }

      // Every row revision in the pre-swap snapshot is still current, so the
      // board version is the only thing that refuses it.
      expect(() => writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: inserted.revision,
        rows: inserted.rows.map((row) => ({ label: row.label, revision: row.revision, status: row.status })),
      })).toThrow(/board version mismatch/)
      expect(board()).toEqual(swapped)
    })

    it('still versions a moved row whose content changed', async () => {
      upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [DEPLOY, UPLOAD] })
      const original = board()
      const [deploy, upload] = original.rows
      await tick()

      writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: original.revision,
        rows: [
          { label: 'Upload', revision: upload!.revision, status: 'blocked' },
          { label: 'Deploy', revision: deploy!.revision, status: 'blocked', note: 'The window moved to Friday.' },
        ],
      })
      const after = board()
      const changed = after.rows.find((row) => row.id === deploy!.id)!
      expect(changed).toMatchObject({ position: 1, note: 'The window moved to Friday.', revision: deploy!.revision + 1 })
      expect(changed.updated_at > deploy!.updated_at).toBe(true)
      expect(after.rows.find((row) => row.id === upload!.id)).toMatchObject({
        position: 0,
        revision: upload!.revision,
        updated_at: upload!.updated_at,
      })
      expect(after.revision).toBeGreaterThan(original.revision)
    })

    it('refuses human writes pinned to the pre-move board revision, even with a current row revision', () => {
      upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [DEPLOY, UPLOAD] })
      const original = board()
      const [deploy, upload] = original.rows
      writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: original.revision,
        rows: [
          { label: 'Upload', revision: upload!.revision, status: 'blocked' },
          { label: 'Deploy', revision: deploy!.revision, status: 'blocked' },
        ],
      })
      const moved = board()
      const current = (id: string) => moved.rows.find((row) => row.id === id)!.revision
      expect(moved.revision).toBeGreaterThan(original.revision)

      expect(annotateBoardRow(db, deploy!.id, 'Today', 'answer', current(deploy!.id), original.revision)).toBe(false)
      expect(snoozeBoardRow(db, deploy!.id, '2099-01-01T00:00:00.000Z', current(deploy!.id), original.revision)).toBe(false)
      expect(markRowHandled(db, upload!.id, current(upload!.id), original.revision)).toBe(false)
      expect(clearRowHandled(db, upload!.id, current(upload!.id), original.revision)).toBe(false)
      expect(board()).toEqual(moved)

      // A response captured before the move needs only a refreshed board token.
      expect(annotateBoardRow(db, deploy!.id, 'Today', 'answer', deploy!.revision, moved.revision)).toBe(true)
      expect(markRowHandled(db, upload!.id, upload!.revision, board().revision)).toBe(true)
      expect(board().rows.map((row) => [row.label, row.annotation, Boolean(row.handled_at)])).toEqual([
        ['Upload', null, true],
        ['Deploy', 'Today', false],
      ])
    })

    it('lets board_row and board_advance use an unchanged row revision after a sibling move', () => {
      upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [DEPLOY, UPLOAD] })
      const original = board()
      const [deploy, upload] = original.rows
      writeBoard(db, {
        project: 'p', stream: '', agent: 'a', title: 'B',
        expectedVersion: original.revision,
        rows: [
          { label: 'Build', status: 'partial', note: 'CI is running.' },
          { label: 'Deploy', revision: deploy!.revision, status: 'blocked' },
          { label: 'Upload', revision: upload!.revision, status: 'blocked' },
        ],
      })

      writeBoardRow(db, {
        project: 'p', stream: '', agent: 'a', title: 'B', label: 'Deploy',
        expectedBoardVersion: board().revision,
        expectedRevision: deploy!.revision,
        impact: 'Customers are waiting on the fix.',
      })
      expect(board().rows.find((row) => row.id === deploy!.id)).toMatchObject({
        impact: 'Customers are waiting on the fix.',
        revision: deploy!.revision + 1,
      })

      expect(advanceBoardRow(db, {
        project: 'p',
        title: 'B',
        label: 'Upload',
        expectedBoardVersion: board().revision,
        expectedRevision: upload!.revision,
        note: 'The build is uploaded.',
        next_step: 'Confirm the store listing.',
        action_owner: 'task',
        impact: 'Required before release.',
      })).toEqual({ ok: true, action_version: upload!.action_version + 1, revision: upload!.revision + 1, board_version: board().revision })
      expect(labels()).toEqual(['Build', 'Deploy', 'Upload'])
    })
  })
})

// Issue #217 — "I'll take a while": the human tells a Copilot answer watcher to
// stop waiting, for good or until a time. Human-owned like annotation and
// handled_at, but NOT content: it never moves updated_at or either revision, so
// it neither re-announces the ask nor invalidates an agent's snapshot.
describe('watch stop (#217)', () => {
  let db: Database.Database
  const T0 = Date.parse('2026-10-19T12:00:00.000Z')
  const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
  const clock = (minutes: number) => vi.setSystemTime(T0 + minutes * 60_000)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    clock(0)
    db = freshDb()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  const question = () => insertItem(db, { project: 'p', stream: '', agent: 'copilot', kind: 'question', title: 'Choose' })
  const blocked = (label = 'Upload') => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B',
      rows: [...(getBoard(db, 'p', 'B')?.rows.filter((row) => row.label !== label)
        .map(({ label: other, status }) => ({ label: other, status })) ?? []),
      { label, status: 'blocked', note: 'Upload the build.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.' }],
    })
    return current(label)
  }
  const current = (label = 'Upload') => {
    const board = getBoard(db, 'p', 'B')!
    return { board, row: board.rows.find((row) => row.label === label)! }
  }
  const stopRow = (until: string | null, label = 'Upload') => {
    const { board, row } = current(label)
    return stopBoardRowWatch(db, row.id, until, row.revision, board.revision)
  }

  // A v1.3.x MCP process sharing the database after the upgrade: origin/main's
  // beginNewRowAction and advanceBoardRow statements, verbatim, from a second
  // connection whose code knows nothing of the #217 columns. Raw SQL is allowed
  // HERE, in a test, to stand in for that older writer.
  const olderServerAdvances = (rowId: string) => {
    const older = new Database(db.name)
    try {
      const row = older.prepare('SELECT action_version FROM board_rows WHERE id = ?').get(rowId) as { action_version: number }
      const now = new Date().toISOString()
      older.prepare(`
        UPDATE board_rows
           SET note = '', next_step = '', action_owner = NULL, impact = '', next_after = '', options = NULL,
               annotation = NULL, annotation_kind = NULL, annotated_at = NULL, annotation_seen_at = NULL,
               annotation_seen_by = NULL, handled_at = NULL, handled_seen_at = NULL, handled_seen_by = NULL,
               snoozed_until = NULL, outcome = '', outcome_at = NULL, action_started_at = ?, action_version = ?,
               revision = revision + 1, history = ?, updated_at = ?
         WHERE id = ?`).run(now, row.action_version + 1, '[]', now, rowId)
      older.prepare(`UPDATE board_rows SET status = 'blocked', note = ?, next_step = ?, action_owner = ?, impact = ?,
                       next_after = '', options = NULL, updated_at = ? WHERE id = ?`)
        .run('The next build is ready.', 'Install it.', 'task', 'Ships it.', now, rowId)
    } finally {
      older.close()
    }
  }

  it('an older server starting the next action carries over neither the stop nor the asker', () => {
    blocked()
    clock(5)
    expect(stopRow(null)).toBe(true)
    expect(current().row).toMatchObject({ action_agent: 'copilot', watch_stopped_at: at(5) })
    clock(10)
    olderServerAdvances(current().row.id)
    expect(current().row).toMatchObject({
      action_version: 2, watch_stopped_at: null, watch_stopped_until: null, action_agent: null,
    })
  })

  it('a write that leaves the action version alone keeps the stop and the asker', () => {
    blocked()
    expect(stopRow(at(60))).toBe(true)
    db.prepare('UPDATE board_rows SET action_version = action_version').run()
    expect(current().row).toMatchObject({ watch_stopped_until: at(60), action_agent: 'copilot' })
  })

  // The control the human sees must follow whoever raised THIS ask: a board's
  // agent is only its last writer, and only some agents run a watcher.
  it('records who raised each row action, whichever agent last wrote the board', () => {
    const ask = (label: string) => ({ label, status: 'blocked' as const, note: 'Needed.', next_step: 'Do it.', action_owner: 'task' as const, impact: 'Ships it.' })
    upsertBoard(db, { project: 'p', stream: '', agent: 'claude-code', title: 'B', rows: [ask('Deploy')] })
    expect(current('Deploy').row.action_agent).toBe('claude-code')

    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Docs', status: 'tracked' })
    expect(getBoard(db, 'p', 'B')!.agent).toBe('copilot')
    expect(current('Deploy').row.action_agent).toBe('claude-code')
    expect(current('Docs').row.action_agent).toBe('copilot')

    let { board, row } = current('Deploy')
    expect(advanceBoardRow(db, {
      project: 'p', title: 'B', label: 'Deploy', agent: 'copilot',
      expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'The fix is ready.', next_step: 'Deploy it.', action_owner: 'task', impact: 'Ships it.',
    })).toMatchObject({ ok: true })
    expect(current('Deploy').row.action_agent).toBe('copilot')

    updateBoardRow(db, { project: 'p', stream: '', agent: 'claude-code', title: 'B', label: 'Deploy', impact: 'Ships 1.4.' })
    expect(current('Deploy').row.action_agent).toBe('copilot')

    updateBoardRow(db, { project: 'p', stream: '', agent: 'claude-code', title: 'B', label: 'Deploy', status: 'partial' })
    upsertBoard(db, { project: 'p', stream: '', agent: 'claude-code', title: 'B', rows: [ask('Deploy'), { label: 'Docs', status: 'tracked' }] })
    expect(current('Deploy').row).toMatchObject({ action_version: 3, action_agent: 'claude-code' })

    ;({ board, row } = current('Deploy'))
    advanceBoardRow(db, {
      project: 'p', title: 'B', label: 'Deploy',
      expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'One more step.', next_step: 'Confirm it.', action_owner: 'task', impact: 'Ships it.',
    })
    expect(current('Deploy').row.action_agent, 'an advance that names no agent records none').toBeNull()
  })

  it('records who raised a question; one raised by an older server has no asker', () => {
    expect(getItem(db, question())!.action_agent).toBe('copilot')
    db.prepare(`INSERT INTO items (id, project, stream, agent, kind, title, status, created_at, updated_at)
                VALUES ('older', 'p', '', 'copilot', 'question', 'Raised by 1.3', 'open', ?, ?)`).run(at(0), at(0))
    expect(getItem(db, 'older')!.action_agent).toBeNull()
  })

  it('stops an open question for good or until a time, without touching content or its response version', () => {
    const id = question()
    clock(5)
    const before = getItem(db, id)!
    expect(stopItemWatch(db, id, at(120))).toBe(true)
    expect(getItem(db, id)).toEqual({ ...before, watch_stopped_at: at(5), watch_stopped_until: at(120) })

    clock(6)
    expect(stopItemWatch(db, id, at(180)), 'a deferral can still be moved').toBe(true)
    expect(stopItemWatch(db, id, null)).toBe(true)
    expect(getItem(db, id)).toMatchObject({ watch_stopped_at: at(6), watch_stopped_until: null })
    expect(getItem(db, id)!.updated_at).toBe(before.updated_at)
    expect(getItem(db, id)!.response_revision).toBe(before.response_revision)

    // A stop for good has already ended the watcher; a later deferral cannot revive it.
    clock(7)
    expect(stopItemWatch(db, id, at(240))).toBe(false)
    expect(stopItemWatch(db, id, null)).toBe(false)
    expect(getItem(db, id)).toMatchObject({ watch_stopped_at: at(6), watch_stopped_until: null })
  })

  it('refuses to stop an answered, closed or informational item', () => {
    const answered = question()
    replyItem(db, answered, 'Ship it')
    const resolved = question()
    resolveItem(db, resolved)
    const note = insertItem(db, { project: 'p', stream: '', agent: 'copilot', kind: 'note', title: 'FYI' })
    for (const id of [answered, resolved, note, 'missing']) expect(stopItemWatch(db, id, null), id).toBe(false)
    expect(listItems(db).every((item) => item.watch_stopped_at === null)).toBe(true)
  })

  it('pins a row stop to the row and board revisions without bumping either', () => {
    const { board, row } = blocked()
    clock(5)
    expect(stopBoardRowWatch(db, row.id, null, row.revision - 1, board.revision)).toBe(false)
    expect(stopBoardRowWatch(db, row.id, null, row.revision, board.revision - 1)).toBe(false)
    expect(current().row.watch_stopped_at).toBeNull()

    expect(stopBoardRowWatch(db, row.id, at(60), row.revision, board.revision)).toBe(true)
    const after = current()
    expect(after.row).toEqual({ ...row, watch_stopped_at: at(5), watch_stopped_until: at(60) })
    expect(after.board.revision).toBe(board.revision)
    // Unbumped pins stay valid for the human's next write and the agent's next upsert.
    expect(stopRow(null)).toBe(true)
    expect(current().row).toMatchObject({ watch_stopped_until: null, revision: row.revision })
    expect(stopRow(at(90)), 'a stop for good is final').toBe(false)
  })

  it('refuses to stop an answered, handled, unblocked or archived row', () => {
    blocked('Answered')
    blocked('Handled')
    blocked('Done later')
    annotateBoardRow(db, current('Answered').row.id, 'Uploaded')
    markRowHandled(db, current('Handled').row.id)
    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Done later', status: 'partial' })
    for (const label of ['Answered', 'Handled', 'Done later']) expect(stopRow(null, label), label).toBe(false)

    const { board } = current('Answered')
    archiveBoard(db, board.id, board.revision)
    const archived = listBoards(db, { status: 'archived' })[0]!
    const row = archived.rows.find((candidate) => candidate.label === 'Answered')!
    expect(stopBoardRowWatch(db, row.id, null, row.revision, archived.revision)).toBe(false)
  })

  it('survives routine agent upserts and row edits of the same blocked ask', () => {
    blocked()
    expect(stopRow(at(60))).toBe(true)
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B',
      rows: [{ label: 'Upload', status: 'blocked', note: 'Upload the signed build.' }],
    })
    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Upload', impact: 'Ships 1.4.' })
    expect(current().row).toMatchObject({
      note: 'Upload the signed build.', impact: 'Ships 1.4.', watch_stopped_until: at(60), action_version: 1,
    })
    expect(current().row.watch_stopped_at).not.toBeNull()
  })

  it('is cleared by a new ask: board_advance and an ordinary re-block', () => {
    blocked()
    expect(stopRow(null)).toBe(true)
    const { board, row } = current()
    expect(advanceBoardRow(db, {
      project: 'p', title: 'B', label: 'Upload', expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'The notarized build is ready.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.',
    })).toMatchObject({ ok: true, action_version: 2 })
    expect(current().row).toMatchObject({ action_version: 2, watch_stopped_at: null, watch_stopped_until: null })

    expect(stopRow(null)).toBe(true)
    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Upload', status: 'partial' })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Upload', status: 'blocked',
      note: 'One more upload.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.',
    })
    expect(current().row).toMatchObject({ action_version: 3, watch_stopped_at: null, watch_stopped_until: null })

    expect(stopRow(at(30))).toBe(true)
    upsertBoard(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', rows: [{ label: 'Upload', status: 'done' }] })
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B',
      rows: [{ label: 'Upload', status: 'blocked', note: 'Again.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.' }],
    })
    expect(current().row).toMatchObject({ action_version: 4, watch_stopped_at: null, watch_stopped_until: null })
  })
})

// Issue #247 — "Pin for later": the human sets an unanswered ask aside with no
// return time. Human-owned like the #217 watch stop and, like it, NOT content:
// a pin moves neither updated_at nor any revision. Two triggers clear it when
// the ask ends or a new action starts, so an older server's writes obey them too.
describe('pin for later (#247)', () => {
  let db: Database.Database
  const T0 = Date.parse('2026-10-21T12:00:00.000Z')
  const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
  const clock = (minutes: number) => vi.setSystemTime(T0 + minutes * 60_000)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    clock(0)
    db = freshDb()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  const question = (kind: 'question' | 'note' = 'question') =>
    insertItem(db, { project: 'p', stream: '', agent: 'copilot', kind, title: 'Choose' })
  const ask = (label: string) => ({
    label, status: 'blocked' as const, note: 'Upload the build.', next_step: 'Upload it.', action_owner: 'task' as const, impact: 'Ships it.',
  })
  const plan = (...labels: string[]) =>
    upsertBoard(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', rows: labels.map(ask) })
  // archived plans included: a pin outlives an archive
  const current = (label = 'Upload') => {
    const board = getBoardByTitle(db, 'p', 'B')!
    return { board, row: board.rows.find((row) => row.label === label)! }
  }
  const pinRow = (pinned: boolean, label = 'Upload') => {
    const { board, row } = current(label)
    return pinBoardRow(db, row.id, pinned, row.revision, board.revision)
  }
  const edit = (label: string, change: Omit<Parameters<typeof updateBoardRow>[1], 'project' | 'stream' | 'agent' | 'title' | 'label'>) =>
    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label, ...change })
  // the agent's full-table re-send of the plan as it stands, with some rows changed
  const resend = (changes: Record<string, { status?: RowStatus; note?: string }>, order?: string[]) => {
    const rows = current().board.rows
    return upsertBoard(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B',
      rows: (order ?? rows.map((row) => row.label)).map((label) => {
        const row = rows.find((candidate) => candidate.label === label)!
        return { label, status: row.status, note: row.note, ...changes[label] }
      }),
    })
  }

  it('pins an open question without touching its content or response version; a re-pin keeps the first time', () => {
    const id = question()
    clock(5)
    const before = getItem(db, id)!
    expect(pinItem(db, id, true)).toBe(true)
    expect(getItem(db, id)).toEqual({ ...before, pinned_at: at(5) })

    clock(6)
    expect(pinItem(db, id, true), 'pinning again is not a refusal').toBe(true)
    expect(getItem(db, id)!.pinned_at, 'and keeps the first time').toBe(at(5))

    expect(pinItem(db, id, false)).toBe(true)
    expect(getItem(db, id)).toEqual(before)
    expect(pinItem(db, id, false), 'nothing left to unpin').toBe(false)
  })

  it('refuses to pin an answered, closed or informational item', () => {
    const answered = question()
    replyItem(db, answered, 'Ship it')
    const clarified = question()
    replyItem(db, clarified, 'Which build?', undefined, 'clarify')
    const told = question()
    answerItem(db, told, 'Said in chat: ship it')
    const resolved = question()
    resolveItem(db, resolved)
    const dismissed = question()
    dismissItem(db, dismissed)
    const note = question('note')
    // a response kind with no words, as only an older or foreign writer leaves it
    const kindOnly = question()
    db.prepare(`UPDATE items SET reply_kind = 'decline' WHERE id = ?`).run(kindOnly)
    for (const id of [answered, clarified, told, resolved, dismissed, note, kindOnly, 'missing']) expect(pinItem(db, id, true), id).toBe(false)
    expect(listItems(db).map((item) => item.pinned_at)).toEqual(Array(7).fill(null))

    // a retracted answer leaves the question unanswered again
    const retracted = question()
    replyItem(db, retracted, 'Oops')
    replyItem(db, retracted, '')
    expect(pinItem(db, retracted, true)).toBe(true)
  })

  it('a pin clears a question’s snooze; a snooze with a time clears the pin; waking keeps it', () => {
    const id = question()
    expect(snoozeItem(db, id, at(60))).toBe(true)
    clock(5)
    const snoozed = getItem(db, id)!
    expect(pinItem(db, id, true)).toBe(true)
    expect(getItem(db, id)).toEqual({ ...snoozed, snoozed_until: null, pinned_at: at(5) })

    clock(6)
    expect(snoozeItem(db, id, null)).toBe(true)
    expect(getItem(db, id)).toMatchObject({ snoozed_until: null, pinned_at: at(5) })
    expect(snoozeItem(db, id, at(120))).toBe(true)
    expect(getItem(db, id)).toMatchObject({ snoozed_until: at(120), pinned_at: null })
  })

  it('clears a question’s pin when it is answered, recorded from chat or closed, and on nothing else', () => {
    const pinned = () => {
      const id = question()
      expect(pinItem(db, id, true)).toBe(true)
      return id
    }
    const ends: Array<[string, (id: string) => unknown]> = [
      ['an inbox answer', (id) => replyItem(db, id, 'Ship it')],
      ['a clarification', (id) => replyItem(db, id, 'Which build?', undefined, 'clarify')],
      ['a chat answer', (id) => answerItem(db, id, 'Said in chat: ship it')],
      ['resolve', (id) => resolveItem(db, id, 'Shipped.')],
      ['dismiss', (id) => dismissItem(db, id)],
    ]
    for (const [label, end] of ends) {
      const id = pinned()
      end(id)
      expect(getItem(db, id)!.pinned_at, label).toBeNull()
    }
    const keeps: Array<[string, (id: string) => unknown]> = [
      ['a note on the card', (id) => annotateItem(db, id, 'Looking at it tomorrow')],
      ['a pickup stamp', (id) => markReplySeen(db, id, null)],
      ['the watch stop', (id) => stopItemWatch(db, id, null)],
      ['waking a snooze', (id) => snoozeItem(db, id, null)],
      ['a retracted answer', (id) => replyItem(db, id, '')],
    ]
    for (const [label, keep] of keeps) {
      const id = pinned()
      keep(id)
      expect(getItem(db, id)!.pinned_at, label).toBe(at(0))
    }
  })

  // What an older server's write meets is the trigger, not this build's writer.
  // One column per statement, none of which names updated_at, so the trigger
  // must clear exactly on its listed events and move nothing else when it does.
  // Recursive triggers on: the inner UPDATE names only pinned_at, so neither
  // pin trigger, nor the response-revision trigger, can fire again from it.
  it.each<[string, string, boolean, number]>([
    ['a status change', `UPDATE items SET status = 'resolved' WHERE id = ?`, false, 0],
    ['a reply', `UPDATE items SET reply = 'Ship it' WHERE id = ?`, false, 1],
    ['a response kind', `UPDATE items SET reply_kind = 'decline' WHERE id = ?`, false, 1],
    ['an empty reply', `UPDATE items SET reply = '' WHERE id = ?`, true, 1],
    ['an unchanged status', `UPDATE items SET status = 'open' WHERE id = ?`, true, 0],
    ['an annotation', `UPDATE items SET annotation = 'Tomorrow' WHERE id = ?`, true, 1],
  ])('the question trigger on %s', (_label, sql, kept, responseWrites) => {
    const id = question()
    expect(pinItem(db, id, true)).toBe(true)
    const before = getItem(db, id)!
    db.pragma('recursive_triggers = ON')
    db.prepare(sql).run(id)
    const after = getItem(db, id)!
    expect(after.pinned_at).toBe(kept ? at(0) : null)
    expect(after.updated_at).toBe(before.updated_at)
    expect(after.response_revision).toBe(before.response_revision + responseWrites)
  })

  it('pins a blocked row against its row and board revisions without bumping either', () => {
    plan('Upload')
    const { board, row } = current()
    clock(5)
    expect(pinBoardRow(db, row.id, true, row.revision - 1, board.revision)).toBe(false)
    expect(pinBoardRow(db, row.id, true, row.revision, board.revision - 1)).toBe(false)
    expect(current().row.pinned_at).toBeNull()

    expect(pinBoardRow(db, row.id, true, row.revision, board.revision)).toBe(true)
    let after = current()
    expect(after.row).toEqual({ ...row, pinned_at: at(5) })
    expect(after.board).toMatchObject({ revision: board.revision, updated_at: board.updated_at })

    clock(6)
    expect(pinRow(true), 'pinning again is not a refusal').toBe(true)
    expect(current().row.pinned_at, 'and keeps the first time').toBe(at(5))

    expect(pinBoardRow(db, row.id, false, row.revision + 1, board.revision)).toBe(false)
    expect(pinBoardRow(db, row.id, false, row.revision, board.revision + 1)).toBe(false)
    expect(current().row.pinned_at).toBe(at(5))
    expect(pinRow(false)).toBe(true)
    after = current()
    expect(after.row).toEqual(row)
    expect(after.board).toMatchObject({ revision: board.revision, updated_at: board.updated_at })
    expect(pinRow(false), 'nothing left to unpin').toBe(false)
  })

  it('leaves an agent’s pre-pin snapshot valid, and its writes of the same ask keep the pin', () => {
    plan('Upload', 'Docs')
    const before = current()
    const docs = current('Docs').row
    expect(pinRow(true)).toBe(true)
    // the table the agent read before the pin, re-sent reordered with an edited note
    writeBoard(db, {
      project: 'p', stream: '', agent: 'copilot', title: 'B', expectedVersion: before.board.revision,
      rows: [
        { ...ask('Docs'), revision: docs.revision },
        { ...ask('Upload'), note: 'Upload the signed build.', revision: before.row.revision },
      ],
    })
    edit('Upload', { impact: 'Ships 1.5.' })
    expect(current().row).toMatchObject({
      note: 'Upload the signed build.', impact: 'Ships 1.5.', position: 1, action_version: 1, pinned_at: at(0),
    })
  })

  it('refuses to pin an answered, handled, unblocked, archived or missing row', () => {
    plan('Answered', 'Declined', 'Kind only', 'Handled', 'Moved on', 'Retracted', 'Archived')
    annotateBoardRow(db, current('Answered').row.id, 'Uploaded')
    annotateBoardRow(db, current('Declined').row.id, 'Not this release.', 'decline')
    // a response kind with no words, as only an older or foreign writer leaves it
    db.prepare(`UPDATE board_rows SET annotation_kind = 'decline' WHERE id = ?`).run(current('Kind only').row.id)
    markRowHandled(db, current('Handled').row.id)
    edit('Moved on', { status: 'partial' })
    for (const label of ['Answered', 'Declined', 'Kind only', 'Handled', 'Moved on']) expect(pinRow(true, label), label).toBe(false)

    // a cleared note leaves the row unanswered again (#160)
    annotateBoardRow(db, current('Retracted').row.id, 'Uploaded')
    annotateBoardRow(db, current('Retracted').row.id, '')
    expect(pinRow(true, 'Retracted')).toBe(true)

    const { board } = current('Archived')
    expect(archiveBoard(db, board.id, board.revision)).toBe(true)
    expect(pinRow(true, 'Archived'), 'an archived plan takes no row actions').toBe(false)
    expect(pinBoardRow(db, 'missing', true, 1, current().board.revision)).toBe(false)
    expect(current('Archived').row.pinned_at).toBeNull()
  })

  it('a pin clears a row’s snooze; a snooze with a time clears the pin; waking keeps it', () => {
    plan('Upload')
    let { board, row } = current()
    expect(snoozeBoardRow(db, row.id, at(60), row.revision, board.revision)).toBe(true)
    clock(5)
    const snoozed = current()
    expect(pinRow(true)).toBe(true)
    expect(current().row).toEqual({ ...snoozed.row, snoozed_until: null, pinned_at: at(5) })
    expect(current().board.revision).toBe(snoozed.board.revision)

    ;({ board, row } = current())
    expect(snoozeBoardRow(db, row.id, null, row.revision, board.revision)).toBe(true)
    expect(current().row.pinned_at, 'waking keeps the pin').toBe(at(5))
    ;({ board, row } = current())
    expect(snoozeBoardRow(db, row.id, at(120), row.revision, board.revision)).toBe(true)
    expect(current().row).toMatchObject({ snoozed_until: at(120), pinned_at: null })
  })

  it('clears a row’s pin when the human answers or completes it, or the agent moves the ask on', () => {
    const labels = ['answer', 'clarify', 'handled', 'unblocked', 'advanced', 'finished']
    plan(...labels, 'kept')
    for (const label of [...labels, 'kept']) expect(pinRow(true, label), label).toBe(true)

    annotateBoardRow(db, current('answer').row.id, 'Uploaded')
    annotateBoardRow(db, current('clarify').row.id, 'Which build?', 'clarify')
    markRowHandled(db, current('handled').row.id)
    edit('unblocked', { status: 'partial' })
    const { board, row } = current('advanced')
    expect(advanceBoardRow(db, {
      project: 'p', title: 'B', label: 'advanced', expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'The notarized build is ready.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.',
    })).toMatchObject({ ok: true, action_version: 2 })
    resend({ finished: { status: 'done' } })

    for (const label of labels) expect(current(label).row.pinned_at, label).toBeNull()
    expect(current('kept').row.pinned_at).toBe(at(0))
  })

  it('keeps a row’s pin through routine writes to the same ask, a cleared note, the watch stop and an archive', () => {
    plan('Upload', 'Docs')
    expect(pinRow(true)).toBe(true)
    resend({ Upload: { note: 'Upload the signed build.' } }, ['Docs', 'Upload'])
    edit('Upload', { impact: 'Ships 1.5.' })
    edit('Docs', { status: 'partial' })
    annotateBoardRow(db, current().row.id, '')
    let { board, row } = current()
    expect(stopBoardRowWatch(db, row.id, null, row.revision, board.revision)).toBe(true)
    expect(current().row.pinned_at).toBe(at(0))

    ;({ board } = current())
    expect(archiveBoard(db, board.id, board.revision)).toBe(true)
    expect(pinRow(false), 'an archived plan takes no row actions').toBe(false)
    expect(unarchiveBoard(db, board.id, current().board.revision)).toBe(true)
    ;({ row } = current())
    expect(row).toMatchObject({ note: 'Upload the signed build.', status: 'blocked', action_version: 1, pinned_at: at(0) })
  })

  it.each<[string, string, boolean]>([
    ['a status change', `UPDATE board_rows SET status = 'partial' WHERE id = ?`, false],
    ['a new action', `UPDATE board_rows SET action_version = action_version + 1 WHERE id = ?`, false],
    ['an answer', `UPDATE board_rows SET annotation = 'Uploaded' WHERE id = ?`, false],
    ['a response kind', `UPDATE board_rows SET annotation_kind = 'decline' WHERE id = ?`, false],
    ['a handled mark', `UPDATE board_rows SET handled_at = '2026-10-21T12:30:00.000Z' WHERE id = ?`, false],
    ['an unchanged status', `UPDATE board_rows SET status = 'blocked' WHERE id = ?`, true],
    ['an unchanged action version', `UPDATE board_rows SET action_version = action_version WHERE id = ?`, true],
    ['a cleared note', `UPDATE board_rows SET annotation = '' WHERE id = ?`, true],
    ['an agent note edit', `UPDATE board_rows SET note = 'Upload the signed build.' WHERE id = ?`, true],
    ['a snooze', `UPDATE board_rows SET snoozed_until = '2026-10-21T13:00:00.000Z' WHERE id = ?`, true],
  ])('the row trigger on %s', (_label, sql, kept) => {
    plan('Upload')
    expect(pinRow(true)).toBe(true)
    const before = current()
    db.pragma('recursive_triggers = ON')
    db.prepare(sql).run(before.row.id)
    const after = current()
    expect(after.row.pinned_at).toBe(kept ? at(0) : null)
    expect(after.row.revision).toBe(before.row.revision)
    expect(after.row.updated_at).toBe(before.row.updated_at)
    expect(after.board.revision).toBe(before.board.revision)
  })

  it('delivers a pinned ask to pending() on every poll until it ends', () => {
    plan('Upload', 'Docs')
    expect(listPendingRows(db, 'p')).toEqual([])
    expect(pinRow(true)).toBe(true)
    const rows = listPendingRows(db, 'p')
    expect(rows).toEqual([expect.objectContaining({ label: 'Upload', status: 'blocked', pinned_at: at(0) })])
    expect(listPendingRows(db, 'p'), 'delivery is not acknowledgement').toEqual(rows)
    edit('Upload', { status: 'partial', outcome: 'Uploaded it myself.' })
    expect(listPendingRows(db, 'p')).toEqual([])

    const id = question()
    expect(pinItem(db, id, true)).toBe(true)
    expect(listPending(db, 'p')).toEqual([expect.objectContaining({ id, pinned_at: at(0) })])
  })
})

// Issue #247 §5.4 — with the Later section on, "I'll take a while" also defers
// the ask in the inbox, in the same write: "Stop waiting" pins it, and "Back
// in …" snoozes it to the same time. One IMMEDIATE transaction applies both
// halves or neither, and each half keeps its own semantics: the watch stop
// stays #217's (not content, final once for good), the pin stays a pin (not
// content), and the snooze is exactly the More-responses snooze.
describe('the coupled "I’ll take a while" write (#247)', () => {
  let db: Database.Database
  const T0 = Date.parse('2026-10-21T12:00:00.000Z')
  const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
  const clock = (minutes: number) => vi.setSystemTime(T0 + minutes * 60_000)
  const DEFER = { defer: true }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    clock(0)
    db = freshDb()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  const question = (title = 'Choose', kind: 'question' | 'note' = 'question') =>
    insertItem(db, { project: 'p', stream: '', agent: 'copilot', kind, title })
  const ask = (label: string) => ({
    label, status: 'blocked' as const, note: 'Upload the build.', next_step: 'Upload it.', action_owner: 'task' as const, impact: 'Ships it.',
  })
  const plan = (title: string, ...labels: string[]) =>
    upsertBoard(db, { project: 'p', stream: '', agent: 'copilot', title, rows: labels.map(ask) })
  const current = (title = 'B', label = 'Upload') => {
    const board = getBoardByTitle(db, 'p', title)!
    return { board, row: board.rows.find((row) => row.label === label)! }
  }
  const stopRow = (until: string | null, opts?: { defer?: boolean }, title = 'B', label = 'Upload') => {
    const { board, row } = current(title, label)
    return stopBoardRowWatch(db, row.id, until, row.revision, board.revision, opts)
  }
  const withoutIdentity = <T extends { id: string }>({ id: _id, ...rest }: T) => rest

  it('"Stop waiting" stops a question’s watcher for good and pins it, moving no content stamp or response version', () => {
    const id = question()
    clock(5)
    const before = getItem(db, id)!
    expect(stopItemWatch(db, id, null, DEFER)).toBe(true)
    expect(getItem(db, id)).toEqual({ ...before, watch_stopped_at: at(5), watch_stopped_until: null, pinned_at: at(5) })
  })

  it('"Back in …" makes a question’s watcher wait quietly and snoozes it exactly as More would', () => {
    const coupled = question()
    const separate = question()
    expect(pinItem(db, coupled, true)).toBe(true)
    expect(pinItem(db, separate, true)).toBe(true)
    clock(5)
    expect(stopItemWatch(db, coupled, at(65), DEFER)).toBe(true)
    expect(stopItemWatch(db, separate, at(65))).toBe(true)
    expect(snoozeItem(db, separate, at(65))).toBe(true)
    const after = getItem(db, coupled)!
    expect(after).toMatchObject({
      watch_stopped_at: at(5), watch_stopped_until: at(65), snoozed_until: at(65), pinned_at: null, updated_at: at(5),
    })
    expect(withoutIdentity(after)).toEqual(withoutIdentity(getItem(db, separate)!))
  })

  it('without defer it is the #217 watch stop alone', () => {
    const id = question()
    clock(5)
    const before = getItem(db, id)!
    expect(stopItemWatch(db, id, at(65), { defer: false })).toBe(true)
    expect(getItem(db, id)).toEqual({ ...before, watch_stopped_at: at(5), watch_stopped_until: at(65) })
  })

  it('refuses an answered, closed, informational, missing or stopped-for-good question, and applies neither half', () => {
    const answered = question('answered')
    replyItem(db, answered, 'Ship it')
    const resolved = question('resolved')
    resolveItem(db, resolved)
    const note = question('note', 'note')
    const stopped = question('stopped')
    expect(stopItemWatch(db, stopped, null)).toBe(true)
    const before = listItems(db)
    clock(5)
    for (const id of [answered, resolved, note, stopped, 'missing']) {
      expect(stopItemWatch(db, id, null, DEFER), `${id} pin`).toBe(false)
      expect(stopItemWatch(db, id, at(65), DEFER), `${id} snooze`).toBe(false)
    }
    expect(listItems(db)).toEqual(before)
  })

  // The watch stop accepts a question whose response kind has no words, as only
  // an older or foreign writer leaves it; the pin does not. Neither half lands.
  it('rolls the watch stop back when the pin half is refused', () => {
    const id = question()
    db.prepare(`UPDATE items SET reply_kind = 'decline' WHERE id = ?`).run(id)
    const before = getItem(db, id)!
    clock(5)
    expect(stopItemWatch(db, id, null, DEFER)).toBe(false)
    expect(getItem(db, id)).toEqual(before)
    expect(stopItemWatch(db, id, null), 'the stop alone is still accepted').toBe(true)
  })

  it('"Stop waiting" stops a row’s watcher for good and pins it, moving neither revision nor a content stamp', () => {
    plan('B', 'Upload')
    const before = current()
    clock(5)
    expect(stopRow(null, DEFER)).toBe(true)
    const after = current()
    expect(after.row).toEqual({ ...before.row, watch_stopped_at: at(5), watch_stopped_until: null, pinned_at: at(5) })
    expect(after.board).toMatchObject({ revision: before.board.revision, updated_at: before.board.updated_at })
  })

  it('"Back in …" makes a row’s watcher wait quietly and snoozes it exactly as More would', () => {
    plan('A', 'Upload')
    plan('B', 'Upload')
    expect(pinBoardRow(db, current('A').row.id, true, current('A').row.revision, current('A').board.revision)).toBe(true)
    expect(pinBoardRow(db, current('B').row.id, true, current('B').row.revision, current('B').board.revision)).toBe(true)
    const before = { A: current('A'), B: current('B') }
    clock(5)
    expect(stopRow(at(65), DEFER, 'A')).toBe(true)
    expect(stopRow(at(65), {}, 'B')).toBe(true)
    const { board, row } = current('B')
    expect(snoozeBoardRow(db, row.id, at(65), row.revision, board.revision)).toBe(true)

    const coupled = current('A')
    expect(coupled.row).toMatchObject({
      watch_stopped_at: at(5), watch_stopped_until: at(65), snoozed_until: at(65), pinned_at: null,
      revision: before.A.row.revision + 1, updated_at: at(5),
    })
    expect(coupled.board.revision).toBe(before.A.board.revision + 1)
    expect(withoutIdentity(coupled.row)).toEqual(withoutIdentity(current('B').row))
    expect(current('B').board.revision).toBe(before.B.board.revision + 1)
  })

  it('refuses stale pins and an answered, handled, unblocked, archived or stopped-for-good row, and applies neither half', () => {
    plan('B', 'Upload', 'Answered', 'Handled', 'Moved on', 'Stopped')
    annotateBoardRow(db, current('B', 'Answered').row.id, 'Uploaded')
    markRowHandled(db, current('B', 'Handled').row.id)
    updateBoardRow(db, { project: 'p', stream: '', agent: 'copilot', title: 'B', label: 'Moved on', status: 'partial' })
    expect(stopRow(null, {}, 'B', 'Stopped')).toBe(true)
    plan('Archived', 'Upload')
    const archived = current('Archived')
    expect(archiveBoard(db, archived.board.id, archived.board.revision)).toBe(true)
    const before = [...listBoards(db), ...listBoards(db, { status: 'archived' })]
    clock(5)

    const { board, row } = current()
    for (const until of [null, at(65)]) {
      expect(stopBoardRowWatch(db, row.id, until, row.revision - 1, board.revision, DEFER), 'stale row').toBe(false)
      expect(stopBoardRowWatch(db, row.id, until, row.revision, board.revision - 1, DEFER), 'stale board').toBe(false)
      for (const label of ['Answered', 'Handled', 'Moved on', 'Stopped']) expect(stopRow(until, DEFER, 'B', label), label).toBe(false)
      expect(stopRow(until, DEFER, 'Archived'), 'archived').toBe(false)
      expect(stopBoardRowWatch(db, 'missing', until, 1, board.revision, DEFER), 'missing').toBe(false)
    }
    expect([...listBoards(db), ...listBoards(db, { status: 'archived' })]).toEqual(before)
  })

  // Neither half may outlive the other: a failure in the second half, here a
  // trigger standing in for any SQLite error, undoes the first.
  it.each<[string, string | null]>([
    ['the pin', null],
    ['the snooze', '2026-10-21T13:05:00.000Z'],
  ])('rolls back the watch stop when %s fails', (_label, until) => {
    const id = question()
    plan('B', 'Upload')
    const before = { item: getItem(db, id)!, boards: listBoards(db) }
    db.exec(`CREATE TEMP TRIGGER fail_item_deferral BEFORE UPDATE OF snoozed_until ON items
               BEGIN SELECT RAISE(ABORT, 'deferral failed'); END;
             CREATE TEMP TRIGGER fail_row_deferral BEFORE UPDATE OF snoozed_until ON board_rows
               BEGIN SELECT RAISE(ABORT, 'deferral failed'); END;`)
    clock(5)
    expect(() => stopItemWatch(db, id, until, DEFER)).toThrow('deferral failed')
    expect(() => stopRow(until, DEFER)).toThrow('deferral failed')
    expect(getItem(db, id)).toEqual(before.item)
    expect(listBoards(db)).toEqual(before.boards)
    expect(db.inTransaction).toBe(false)
  })

  it('leaves both halves to the triggers: a new action, an answer or a closure ends the deferral and the stop', () => {
    plan('B', 'Upload', 'Docs')
    expect(stopRow(null, DEFER)).toBe(true)
    expect(stopRow(at(65), DEFER, 'B', 'Docs')).toBe(true)
    expect(current('B', 'Upload').row).toMatchObject({ watch_stopped_at: at(0), pinned_at: at(0) })
    expect(current('B', 'Docs').row).toMatchObject({ watch_stopped_until: at(65), snoozed_until: at(65) })
    for (const label of ['Upload', 'Docs']) {
      const { board, row } = current('B', label)
      expect(advanceBoardRow(db, {
        project: 'p', title: 'B', label, expectedBoardVersion: board.revision, expectedRevision: row.revision,
        note: 'The notarized build is ready.', next_step: 'Upload it.', action_owner: 'task', impact: 'Ships it.',
      })).toMatchObject({ ok: true, action_version: 2 })
      expect(current('B', label).row, label).toMatchObject({
        watch_stopped_at: null, watch_stopped_until: null, pinned_at: null, snoozed_until: null,
      })
    }

    const answered = question()
    expect(stopItemWatch(db, answered, null, DEFER)).toBe(true)
    expect(getItem(db, answered)!.pinned_at).toBe(at(0))
    replyItem(db, answered, 'Ship it')
    expect(getItem(db, answered)!.pinned_at).toBeNull()
  })
})
