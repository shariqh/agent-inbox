import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import {
  openDb,
  insertItem,
  acknowledgeHandoff,
  listOpenAsks,
  pinItem,
  snoozeItem,
  getItem,
  resolveItem,
  dismissItem,
  annotateItem,
  listItems,
  replyItem,
  answerItem,
  markReplySeen,
  listPending,
  upsertBoard as writeBoard,
  updateBoardRow as writeBoardRow,
  findBoard,
  archiveBoard as writeArchiveBoard,
  unarchiveBoard as writeUnarchiveBoard,
  annotateBoardRow,
  snoozeBoardRow,
  pinBoardRow,
  stopBoardRowWatch,
  markAnnotationDelivered,
  markRowHandled,
  clearRowHandled,
  markHandledDelivered,
  listPendingRows,
  listBoards,
  computeProgress,
  getBoard,
  getBoardByTitle,
  markBoardRead,
  upsertActivity,
  setActivityPlace,
  endActivity,
  listActivity,
  touchActivity,
  recordActivityCall,
  CLAIM_COLD_MS,
  advanceBoardRow,
  closeProject,
  reopenProject,
  listClosedProjects,
  closedProjects,
  upsertSourceLink,
  recordLinkFailure,
  listSourceLinks,
  listLinkTargets,
  pruneSourceLinks,
  listActivitySpans,
  recordHostEvent,
  HOST_TOOL_STAMP_MS,
} from '../src/store.js'
import type { BoardRow, BoardWithRows, RowStatus } from '../src/store.js'
import { scratchDir } from './scratch.js'
import { livenessTick } from '../src/mcp.js'

function freshDb(): Database.Database {
  const dir = scratchDir('inbox-')
  return openDb(join(dir, 'inbox.db'))
}

function boardState(db: Database.Database, project: string, title: string) {
  return [...listBoards(db), ...listBoards(db, { status: 'archived' })]
    .find((board) => board.project === project && board.title === title)
}

function upsertBoard(
  db: Database.Database,
  input: Parameters<typeof writeBoard>[1],
): ReturnType<typeof writeBoard> {
  const existing = boardState(db, input.project, input.title)
  const rows = input.rows.map((row) => {
    const current = existing?.rows.find((candidate) => candidate.label === row.label)
    return current && row.revision === undefined
      ? { ...row, revision: current.revision }
      : row
  })
  return writeBoard(db, {
    ...input,
    expectedVersion: input.expectedVersion ?? existing?.revision,
    rows,
  })
}

function updateBoardRow(
  db: Database.Database,
  input: Parameters<typeof writeBoardRow>[1],
): ReturnType<typeof writeBoardRow> {
  const existing = boardState(db, input.project, input.title)
  const row = existing?.rows.find((candidate) => candidate.label === input.label)
  return writeBoardRow(db, {
    ...input,
    expectedBoardVersion: input.expectedBoardVersion ?? existing?.revision,
    expectedRevision: input.expectedRevision ?? row?.revision,
  })
}

function archiveBoard(db: Database.Database, boardId: string): boolean {
  const board = [...listBoards(db), ...listBoards(db, { status: 'archived' })]
    .find((candidate) => candidate.id === boardId)
  return writeArchiveBoard(db, boardId, board?.revision ?? 1)
}

function unarchiveBoard(db: Database.Database, boardId: string): boolean {
  const board = [...listBoards(db), ...listBoards(db, { status: 'archived' })]
    .find((candidate) => candidate.id === boardId)
  return writeUnarchiveBoard(db, boardId, board?.revision ?? 1)
}

// What an agent's `pending()` does: read the item, then stamp pickup against the
// exact `replied_at` it just read (issue #37's compare-and-swap). Fixtures that
// only mean "the agent has picked this up" go through here so none of them has to
// know the guard's shape.
function pickUp(d: Database.Database, id: string): boolean {
  return markReplySeen(d, id, listItems(d).find((i) => i.id === id)!.replied_at)
}

describe('store', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('inserts an open item and reads it back', () => {
    const id = insertItem(db, { project: 'social-agent', stream: 'main', agent: 'claude-code', kind: 'question', title: 'double jump or wall climb?' })
    const items = listItems(db)
    expect(items).toHaveLength(1)
    const it0 = items[0]!
    expect(it0.id).toBe(id)
    expect(it0.status).toBe('open')
    expect(it0.kind).toBe('question')
    expect(it0.detail).toBe('')
    expect(it0.next_step).toBe('')
    expect(it0.annotation).toBeNull()
    expect(it0.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(it0.resolved_at).toBeNull()
  })

  it('resolve sets status + resolved_at, and is idempotent', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'copilot', kind: 'note', title: 'assumed X' })
    resolveItem(db, id)
    resolveItem(db, id) // no throw
    const it0 = listItems(db)[0]!
    expect(it0.status).toBe('resolved')
    expect(it0.resolved_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('dismiss sets status dismissed', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'claude-code', kind: 'note', title: 'tech debt here' })
    dismissItem(db, id)
    expect(listItems(db)[0]!.status).toBe('dismissed')
  })

  it('annotate stores human feedback on an open item', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'claude-code', kind: 'question', title: 'which db?' })
    annotateItem(db, id, 'use sqlite')
    expect(listItems(db)[0]!.annotation).toBe('use sqlite')
  })

  it('listItems filters by status and returns newest first', () => {
    const a = insertItem(db, { project: 'p', stream: '', agent: 'claude-code', kind: 'note', title: 'first' })
    const b = insertItem(db, { project: 'p', stream: '', agent: 'claude-code', kind: 'note', title: 'second' })
    resolveItem(db, a)
    expect(listItems(db).map((i) => i.title)).toEqual(['second', 'first'])
    expect(listItems(db, { status: 'open' }).map((i) => i.id)).toEqual([b])
    expect(listItems(db, { status: 'resolved' }).map((i) => i.id)).toEqual([a])
  })

  it('resolve on unknown id is a no-op', () => {
    resolveItem(db, 'nope') // must not throw
    expect(listItems(db)).toHaveLength(0)
  })

  it('open done-kind milestones dedupe by (project, title); other kinds never do', () => {
    const a = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'done', title: 'shipped v2' })
    const b = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'done', title: 'shipped v2' })
    expect(b).toBe(a)                       // same open milestone → same id
    expect(listItems(db)).toHaveLength(1)
    resolveItem(db, a)
    const c = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'done', title: 'shipped v2' })
    expect(c).not.toBe(a)                   // resolved → a fresh announcement is fine
    const d = insertItem(db, { project: 'other', stream: '', agent: 'x', kind: 'done', title: 'shipped v2' })
    expect(d).not.toBe(c)                   // scoped by project
    const q1 = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'question', title: 'same q' })
    const q2 = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'question', title: 'same q' })
    expect(q2).not.toBe(q1)                 // questions never dedupe
  })

  // #612 PR 1: the server decides when a done flag is a hand-off.
  describe('hand-offs', () => {
    const base = { project: 'p', stream: '', agent: 'x', kind: 'done' as const }
    const stored = (id: string) => listItems(db).find((i) => i.id === id)!

    it('marks a done flag with a real next step as a hand-off owned by the person', () => {
      const id = insertItem(db, { ...base, title: 'PR is up', next_step: 'Review the pull request.' })
      expect(stored(id).handoff).toBe(1)
      expect(stored(id).action_owner).toBe('task')
    })

    it('overrides a caller action_owner for a hand-off', () => {
      const id = insertItem(db, { ...base, title: 'PR is up', next_step: 'Review it.', action_owner: 'decision' })
      expect(stored(id).action_owner).toBe('task')
    })

    it.each([
      ['empty', ''],
      ['spaces', '   '],
      ['No action', 'No action'],
      ['no action needed', 'no action needed'],
      ['No further action', 'No further action.'],
      ['None', 'None'],
      ['N/A', 'N/A'],
      ['n/a with spaces', '  n/a  '],
      ['Nothing', 'Nothing to do'],
      ['No actions needed', 'No actions needed'],
      ['No further actions', 'No further actions.'],
      ['No-action', 'No-action'],
      ['FYI', 'FYI'],
      ['fyi lower case', 'fyi, shipped today'],
      ['an em dash', '—'],
      ['a hyphen', '-'],
      ['(none)', '(none)'],
      ['a quoted No action', '"No action"'],
      ['a backticked No action', '`No action`'],
      ['a bulleted No action', '- No action'],
      ['a no-break space', 'No\u00a0action'],
      ['a full-width No action', 'Ｎｏ ａｃｔｉｏｎ'],
      ['extra inner spaces', '  no   further \n action  '],
      // starts with "None": a milestone on purpose; the rule reads only the start
      ['None of the old data moved', 'None of the old data moved: check the import log'],
    ])('keeps %s a milestone', (_name, next_step) => {
      const id = insertItem(db, { ...base, title: `m ${_name}`, next_step })
      expect(stored(id).handoff).toBeNull()
      expect(stored(id).action_owner).toBeNull()
    })

    it.each([
      'Review the PR',
      'Now try the build',
      'Notify the team',
      'Nothingness is not a marker',
      'Notice the new button',
      'Normalize the config',
      'Fix-it ticket is open',
      '"Review" the PR',
    ])('makes %s a hand-off', (next_step) => {
      const id = insertItem(db, { ...base, title: `t ${next_step}`, next_step })
      expect(stored(id).handoff).toBe(1)
    })

    it('stores no options on a hand-off, and keeps a question’s', () => {
      const options = [{ label: 'Merge', recommended: true }, { label: 'Hold' }]
      const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.', options })
      const q = insertItem(db, { ...base, kind: 'question', title: 'q', next_step: 'Choose.', options })
      const m = insertItem(db, { ...base, title: 'm', next_step: 'No action', options })
      expect(stored(h).options).toBeNull()
      expect(stored(q).options).toEqual(options)
      expect(stored(m).options).toEqual(options)
    })

    it('treats a word that only starts like a marker as a real step', () => {
      const id = insertItem(db, { ...base, title: 'x', next_step: 'Nothingness is not a marker' })
      expect(stored(id).handoff).toBe(1)
      const id2 = insertItem(db, { ...base, title: 'y', next_step: 'Notice the new button' })
      expect(stored(id2).handoff).toBe(1)
    })

    it('never marks a question or a note, and keeps their action_owner', () => {
      const q = insertItem(db, { ...base, kind: 'question', title: 'q', next_step: 'Choose one.', action_owner: 'decision' })
      const n = insertItem(db, { ...base, kind: 'note', title: 'n', next_step: 'Read it.', action_owner: 'task' })
      expect(stored(q).handoff).toBeNull()
      expect(stored(q).action_owner).toBe('decision')
      expect(stored(n).handoff).toBeNull()
    })

    it('keeps the action_owner a milestone was given, with no marker', () => {
      const id = insertItem(db, { ...base, title: 'shipped', next_step: 'No action', action_owner: 'task' })
      expect(stored(id).handoff).toBeNull()
      expect(stored(id).action_owner).toBe('task')
    })

    it('dedupes a hand-off only against an open hand-off, and a milestone only against a milestone', () => {
      const h1 = insertItem(db, { ...base, title: 'same', next_step: 'Review it.' })
      const h2 = insertItem(db, { ...base, title: 'same', next_step: 'Review it again.' })
      expect(h2).toBe(h1)
      const m1 = insertItem(db, { ...base, title: 'same', next_step: 'No action' })
      expect(m1).not.toBe(h1)
      const m2 = insertItem(db, { ...base, title: 'same', next_step: 'None' })
      expect(m2).toBe(m1)
      resolveItem(db, h1)
      const h3 = insertItem(db, { ...base, title: 'same', next_step: 'Review it.' })
      expect(h3).not.toBe(h1)
      expect(listItems(db, { status: 'open' })).toHaveLength(2)
    })

    it('lists open hand-offs with open questions, never a milestone, note or closed item', () => {
      const q = insertItem(db, { ...base, kind: 'question', title: 'q' })
      const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.' })
      insertItem(db, { ...base, title: 'm', next_step: 'No action' })
      insertItem(db, { ...base, kind: 'note', title: 'n', next_step: 'Read it.' })
      const closed = insertItem(db, { ...base, title: 'closed', next_step: 'Review it.' })
      resolveItem(db, closed)
      expect(listOpenAsks(db).map((i) => i.id).sort()).toEqual([q, h].sort())
    })

    it('pins and snoozes an open hand-off, never a milestone or a closed one', () => {
      const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.' })
      const m = insertItem(db, { ...base, title: 'm', next_step: 'No action' })
      expect(pinItem(db, h, true)).toBe(true)
      expect(getItem(db, h)!.pinned_at).not.toBeNull()
      expect(pinItem(db, m, true)).toBe(false)
      expect(snoozeItem(db, h, new Date(Date.now() + 60_000).toISOString())).toBe(true)
      expect(getItem(db, h)!.pinned_at).toBeNull()
      acknowledgeHandoff(db, h)
      expect(pinItem(db, h, true)).toBe(false)
    })

    describe('acknowledgeHandoff', () => {
      it('resolves an open hand-off with the outcome Acknowledged', () => {
        const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.' })
        expect(acknowledgeHandoff(db, h)).toEqual({ ok: true })
        expect(getItem(db, h)).toMatchObject({ status: 'resolved', outcome: 'Acknowledged' })
        expect(getItem(db, h)!.resolved_at).not.toBeNull()
      })

      it('clears a pin when it resolves', () => {
        const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.' })
        pinItem(db, h, true)
        acknowledgeHandoff(db, h)
        expect(getItem(db, h)!.pinned_at).toBeNull()
      })

      it('refuses a question, a note, a milestone, a closed hand-off and an unknown id, and changes nothing', () => {
        const q = insertItem(db, { ...base, kind: 'question', title: 'q', next_step: 'Choose.' })
        const n = insertItem(db, { ...base, kind: 'note', title: 'n', next_step: 'Read it.' })
        const m = insertItem(db, { ...base, title: 'm', next_step: 'No action', action_owner: 'task' })
        const closed = insertItem(db, { ...base, title: 'c', next_step: 'Review it.' })
        dismissItem(db, closed)
        for (const id of [q, n, m, closed]) expect(acknowledgeHandoff(db, id), id).toEqual({ ok: false, reason: 'not_handoff' })
        expect(acknowledgeHandoff(db, 'nope')).toEqual({ ok: false, reason: 'not_found' })
        expect(listItems(db).filter((i) => i.outcome !== '')).toEqual([])
        expect(getItem(db, closed)!.status).toBe('dismissed')
      })

      it('does not acknowledge twice', () => {
        const h = insertItem(db, { ...base, title: 'h', next_step: 'Review it.' })
        expect(acknowledgeHandoff(db, h)).toEqual({ ok: true })
        expect(acknowledgeHandoff(db, h)).toEqual({ ok: false, reason: 'not_handoff' })
      })
    })

    it('leaves a hub that predates the column untouched: its done row with a real next step stays a milestone', () => {
      const path = join(scratchDir('inbox-pre-handoff-'), 'v131.db')
      const old = new Database(path)
      old.exec(readFileSync(new URL('./fixtures/v1.3.1-schema.sql', import.meta.url), 'utf8'))
      expect((old.prepare(`PRAGMA table_info(items)`).all() as Array<{ name: string }>).map((c) => c.name)).not.toContain('handoff')
      old.prepare(`INSERT INTO items (id, project, stream, agent, kind, title, next_step, action_owner, status, created_at, updated_at)
        VALUES ('old-done', 'p', '', 'x', 'done', 'Draft ready', 'Review the draft.', NULL, 'open', ?, ?)`)
        .run('2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
      old.close()
      const migrated = openDb(path)
      try {
        expect((migrated.prepare(`PRAGMA table_info(items)`).all() as Array<{ name: string }>).map((c) => c.name)).toContain('handoff')
        const item = getItem(migrated, 'old-done')!
        expect(item).toMatchObject({ handoff: null, action_owner: null, status: 'open', kind: 'done' })
        expect(listOpenAsks(migrated)).toEqual([])
        expect(acknowledgeHandoff(migrated, 'old-done')).toEqual({ ok: false, reason: 'not_handoff' })
      } finally {
        migrated.close()
      }
    })
  })
})

describe('answer-back', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('items carry long-form context, defaulting to empty', () => {
    const id = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'which db?',
      next_step: 'Choose sqlite or postgres.',
      context: 'Migrating the auth service; hit this while wiring sessions. See PR #12. Current code assumes sqlite.',
    })
    expect(listItems(db).find((i) => i.id === id)!.context).toMatch(/auth service/)
    expect(listItems(db).find((i) => i.id === id)!.next_step).toBe('Choose sqlite or postgres.')
    const bare = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'no ctx' })
    expect(listItems(db).find((i) => i.id === bare)!.context).toBe('')
    expect(listItems(db).find((i) => i.id === bare)!.next_step).toBe('')
  })

  it('question options round-trip as structured data; absent options are null', () => {
    const id = insertItem(db, {
      project: 'p', stream: '', agent: 'a', kind: 'question', title: 'which db?',
      options: [
        { label: 'sqlite', detail: 'zero-config, single file; fine for local write rates', recommended: true },
        { label: 'postgres', detail: 'needs a server; overkill until remote mode' },
      ],
    })
    const item = listItems(db).find((i) => i.id === id)!
    expect(item.options).toHaveLength(2)
    expect(item.options![0]!.label).toBe('sqlite')
    expect(item.options![0]!.recommended).toBe(true)
    expect(item.options![1]!.detail).toMatch(/needs a server/)
    const plain = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'no opts' })
    expect(listItems(db).find((i) => i.id === plain)!.options).toBeNull()
  })

  it('replyItem stores the answer + optional context, stamps replied_at, and resets pickup', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    replyItem(db, id, 'sqlite', 'prefer low ops for now')
    let item = listItems(db)[0]!
    expect(item.reply).toBe('sqlite')
    expect(item.reply_context).toBe('prefer low ops for now')
    expect(item.replied_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(item.reply_seen_at).toBeNull()
    pickUp(db, id)
    expect(listItems(db)[0]!.reply_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    replyItem(db, id, 'actually postgres') // changing the answer resets pickup
    item = listItems(db)[0]!
    expect(item.reply).toBe('actually postgres')
    expect(item.reply_context).toBeNull()
    expect(item.reply_seen_at).toBeNull()
    replyItem(db, id, '') // clearing the answer reverts to unanswered (null, not '')
    expect(listItems(db)[0]!.reply).toBeNull()
    expect(listItems(db)[0]!.reply_context).toBeNull()
  })

  it('preserves multiline structure in item replies and context', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    const reply = 'Use a canary:\n\n1. Deploy to 10%\n2. Watch errors'
    const context = 'Checks:\n- latency\n- error rate'

    replyItem(db, id, reply, context)

    const stored = listItems(db)[0]!
    expect(stored.reply).toBe(reply)
    expect(stored.reply_context).toBe(context)
    expect(listPending(db, 'p')[0]!.reply).toBe(reply)
  })

  it('keeps a per-client high-water across intervening clients and preserves legacy arrival order', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    expect(replyItem(db, id, 'client A sequence 2', undefined, 'answer', {
      clientId: 'viewer-window-a',
      sequence: 2,
      actionId: 'action-a2',
    }).ok).toBe(true)
    expect(replyItem(db, id, 'other window', undefined, 'answer', {
      clientId: 'viewer-window-b',
      sequence: 1,
      actionId: 'action-b1',
    }).ok).toBe(true)
    expect(listItems(db).find((item) => item.id === id)?.reply).toBe('other window')
    expect(replyItem(db, id, 'late client A sequence 1', undefined, 'answer', {
      clientId: 'viewer-window-a',
      sequence: 1,
      actionId: 'action-a1',
    }).ok).toBe(false)
    expect(listItems(db).find((item) => item.id === id)?.reply).toBe('other window')

    expect(replyItem(db, id, 'legacy caller').ok).toBe(true)
    const visible = listItems(db).find((item) => item.id === id)
    expect(visible?.reply).toBe('legacy caller')
    expect(visible).not.toHaveProperty('reply_intent_client')
    expect(visible).not.toHaveProperty('reply_intent_sequence')
  })

  it('treats an exact action replay as success without rewriting reply delivery state', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    const intent = { clientId: 'cloned-window', sequence: 1, actionId: 'action-original' }
    expect(replyItem(db, id, 'original', undefined, 'answer', intent).ok).toBe(true)
    pickUp(db, id)
    const pickedUp = listItems(db).find((item) => item.id === id)!

    expect(replyItem(db, id, 'must not rewrite', undefined, 'answer', intent).ok).toBe(true)
    const replayed = listItems(db).find((item) => item.id === id)!
    expect(replayed.reply).toBe('original')
    expect(replayed.reply_seen_at).toBe(pickedUp.reply_seen_at)
    expect(replayed.updated_at).toBe(pickedUp.updated_at)

    expect(replyItem(db, id, 'distinct cloned-tab action', undefined, 'answer', {
      clientId: 'cloned-window',
      sequence: 1,
      actionId: 'action-from-clone',
    }).ok).toBe(true)
    expect(listItems(db).find((item) => item.id === id)?.reply).toBe('distinct cloned-tab action')

    expect(replyItem(db, id, 'late replay still must not rewrite', undefined, 'answer', intent).ok).toBe(true)
    expect(listItems(db).find((item) => item.id === id)?.reply).toBe('distinct cloned-tab action')
  })

  it('removes reply intent records when their retained item is deleted', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    expect(replyItem(db, id, 'answer', undefined, 'answer', {
      clientId: 'viewer-window-a',
      sequence: 1,
      actionId: 'action-a1',
    }).ok).toBe(true)
    expect(db.prepare(`SELECT COUNT(*) AS count FROM item_reply_intents WHERE item_id = ?`).get(id))
      .toEqual({ count: 1 })

    db.prepare(`DELETE FROM items WHERE id = ?`).run(id)
    expect(db.prepare(`SELECT COUNT(*) AS count FROM item_reply_intents WHERE item_id = ?`).get(id))
      .toEqual({ count: 0 })
  })

  it('backfills the normalized high-water ledger from legacy item intent columns', () => {
    const path = db.name
    db.exec(`ALTER TABLE items ADD COLUMN reply_intent_client TEXT`)
    db.exec(`ALTER TABLE items ADD COLUMN reply_intent_sequence INTEGER`)
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'legacy' })
    replyItem(db, id, 'newest legacy answer')
    db.prepare(`
      UPDATE items
         SET reply_intent_client = 'viewer-window-a',
             reply_intent_sequence = 5
       WHERE id = ?`).run(id)
    db.close()
    db = openDb(path)

    expect(replyItem(db, id, 'stale after upgrade', undefined, 'answer', {
      clientId: 'viewer-window-a',
      sequence: 1,
      actionId: 'action-after-upgrade',
    }).ok).toBe(false)
    expect(listItems(db).find((item) => item.id === id)?.reply).toBe('newest legacy answer')
  })

  // fix round 1: a stale client (or an explicit "change answer") must never be able to
  // silently revert a reply the agent has already picked up — replyItem refuses the
  // blank-clear once reply_seen_at is set, and reports the refusal via its return value
  // instead of quietly no-op-ing.
  it('refuses to blank out an already-picked-up reply, but still allows clearing one that has not been seen', () => {
    const id = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    replyItem(db, id, 'go left')
    pickUp(db, id)
    expect(replyItem(db, id, '').ok).toBe(false) // refused — signaled via the return value
    const item = listItems(db).find((i) => i.id === id)!
    expect(item.reply).toBe('go left') // the reply survives
    expect(item.reply_seen_at).not.toBeNull() // pickup state survives too

    // control: clearing a reply the agent has NOT yet picked up still works as before
    const id2 = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q2' })
    replyItem(db, id2, 'go right')
    expect(replyItem(db, id2, '').ok).toBe(true)
    expect(listItems(db).find((i) => i.id === id2)!.reply).toBeNull()

    // a genuine new answer (not a blank clear) still resets pickup even after it was seen —
    // only the destructive blank-clear is refused, not legitimate re-answering
    replyItem(db, id, 'go right instead')
    const changed = listItems(db).find((i) => i.id === id)!
    expect(changed.reply).toBe('go right instead')
    expect(changed.reply_seen_at).toBeNull()
  })

  // fix round 1 (hardening): replyItem's blank-clear guard must be ONE atomic
  // conditioned statement, not a SELECT followed by an unconditional UPDATE — the two
  // statements run in the SAME OS process, but the MCP server's `pending` tool calls
  // markReplySeen from a genuinely SEPARATE process on the same WAL-mode db file. This
  // proves the guard is race-safe by literally exercising two connections and forcing
  // the interleaving a plain sequential call cannot reproduce (a write committed fully
  // before or after the call is already correctly handled either way — only a write
  // landing INSIDE the guard's own statement sequence is the exploit window).
  it('an atomic guard survives markReplySeen from a second connection racing the blank-clear', () => {
    const dir = scratchDir('inbox-race-')
    const path = join(dir, 'inbox.db')
    const db1 = openDb(path)
    const db2 = new Database(path)
    db2.pragma('journal_mode = WAL')
    db2.pragma('busy_timeout = 5000')

    const id = insertItem(db1, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    replyItem(db1, id, 'go left')

    // Force the interleaving: intercept the first statement replyItem() prepares on db1
    // that touches reply_seen_at, and land the agent's pickup (via db2, a separate
    // connection) inside replyItem's own call — after its read completes (the old
    // SELECT-then-unconditional-UPDATE shape) or before its write executes (the fixed
    // single conditioned UPDATE) — whichever the implementation actually uses.
    const realPrepare = db1.prepare.bind(db1)
    let injected = false
    db1.prepare = ((sql: string) => {
      const stmt = realPrepare(sql)
      if (!injected && /reply_seen_at/.test(sql)) {
        injected = true
        const realGet = stmt.get.bind(stmt)
        const realRun = stmt.run.bind(stmt)
        stmt.get = ((...args: unknown[]) => {
          const result = realGet(...(args as []))
          pickUp(db2, id) // race lands right after the (stale) read
          return result
        }) as typeof stmt.get
        stmt.run = ((...args: unknown[]) => {
          pickUp(db2, id) // race lands right before the conditioned write
          return realRun(...(args as []))
        }) as typeof stmt.run
      }
      return stmt
    }) as typeof db1.prepare

    const { ok } = replyItem(db1, id, '')
    db1.prepare = realPrepare

    expect(ok).toBe(false) // refused — the concurrent pickup must win
    const item = listItems(db1).find((i) => i.id === id)!
    expect(item.reply).toBe('go left') // the reply survives
    expect(item.reply_seen_at).not.toBeNull() // pickup state survives too

    db2.close()
  })

  // issue #37 (the item half of the same class of bug). markReplySeen used to be
  // an unconditional `UPDATE items SET reply_seen_at = ? WHERE id = ?`, while
  // replyItem resets reply_seen_at = NULL from the VIEWER's process. Same T1–T4
  // interleaving as the board-row race below: the agent reads 'go left', the human
  // changes their answer to 'go right', the agent's stamp lands — and 'go right' is
  // now marked picked up by an agent that never saw it, and no future pending()
  // returns it. Forced with two real connections rather than reasoned about.
  it('markReplySeen refuses to stamp an answer the human replaced under the agent', async () => {
    const path = join(scratchDir('inbox-reply-race-'), 'inbox.db')
    const mcp = openDb(path)
    const viewer = new Database(path)
    viewer.pragma('journal_mode = WAL')
    viewer.pragma('busy_timeout = 5000')

    const id = insertItem(mcp, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'left or right?' })
    replyItem(viewer, id, 'go left')                                     // T1
    const read = listPending(mcp, 'p')[0]!                               // T2
    expect(read.reply).toBe('go left')
    await new Promise((r) => setTimeout(r, 5))
    replyItem(viewer, id, 'actually go right')                           // T3
    expect(markReplySeen(mcp, id, read.replied_at)).toBe(false)          // T4

    const item = listItems(mcp).find((i) => i.id === id)!
    expect(item.reply).toBe('actually go right')
    expect(item.reply_seen_at, 'the newest answer must stay deliverable').toBeNull()
    viewer.close()
    mcp.close()
  })

  // fix round 1: replyItem(id, '') on a nonexistent id now returns false (the old
  // unguarded SELECT found nothing, skipped the check, and the unconditional UPDATE
  // "succeeded" as a no-op returning true). The new atomic UPDATE's WHERE clause simply
  // matches zero rows, so info.changes is 0 — harmless, since ids always come from real
  // UI state, but noted so it doesn't read as a regression.
  it('replyItem blank-clear on a nonexistent id returns false (no matching row to update)', () => {
    expect(replyItem(db, 'does-not-exist', '').ok).toBe(false)
  })

  it('listPending returns open questions for a project, oldest first', () => {
    const a = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'question', title: 'first?' })
    insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'note', title: 'a note' })
    insertItem(db, { project: 'other', stream: '', agent: 'x', kind: 'question', title: 'elsewhere?' })
    const b = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'question', title: 'second?' })
    resolveItem(db, b)
    const answeredId = insertItem(db, { project: 'p', stream: '', agent: 'x', kind: 'question', title: 'third?' })
    replyItem(db, answeredId, 'go left')
    const pending = listPending(db, 'p')
    expect(pending.map((i) => i.id)).toEqual([a, answeredId]) // open questions only, oldest first
    expect(pending[1]!.reply).toBe('go left')
    expect(pending[1]!.reply_context).toBeNull()
  })

  it('openDb migrates a legacy items table missing the answer columns', () => {
    const path = join(scratchDir('inbox-legacy3-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT
      );
    `)
    legacy.close()
    const db2 = openDb(path)
    const id = insertItem(db2, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q', options: [{ label: 'x' }] })
    replyItem(db2, id, 'x', 'ship this today')
    expect(listItems(db2)[0]!.reply).toBe('x')
    expect(listItems(db2)[0]!.reply_context).toBe('ship this today')
    expect(listItems(db2)[0]!.options![0]!.label).toBe('x')
  })
})

// Issue #322: a reply says what it did. A replay of an intent the store already
// applied is answered from its record and writes nothing, so `ok` alone cannot
// tell a client whether its text is the answer. `wrote`, `replayed` and the
// answer the request left can.
describe('a reply reports what it did (#322)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const ask = (title = 'Release day?') => insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title })
  const answerOf = (id: string) => {
    const { replied_at, reply_source, reply_kind, reply, reply_context } = listItems(db).find((item) => item.id === id)!
    return { replied_at, reply_source, reply_kind, reply, reply_context }
  }
  const windowA = { clientId: 'window-a', sequence: 1, actionId: 'a-1' }

  it('reports a write and the answer it left, with or without an intent', () => {
    const id = ask()
    expect(replyItem(db, id, ' Tuesday ', ' after the freeze ', 'answer', windowA)).toEqual({
      ok: true, wrote: true, replayed: false,
      answer: { replied_at: expect.any(String), reply_source: 'inbox', reply_kind: 'answer', reply: 'Tuesday', reply_context: 'after the freeze' },
    })
    expect(replyItem(db, id, 'Which freeze?', undefined, 'clarify')).toEqual({
      ok: true, wrote: true, replayed: false,
      answer: { ...answerOf(id), reply_source: 'inbox', reply_kind: 'clarify', reply: 'Which freeze?', reply_context: null },
    })
    expect(replyItem(db, id, '')).toEqual({
      ok: true, wrote: true, replayed: false,
      answer: { ...answerOf(id), reply_source: null, reply_kind: null, reply: null, reply_context: null },
    })
    expect(answerOf(id).replied_at).not.toBeNull()
  })

  it('reports an exact replay as writing nothing, with the answer that stands now', () => {
    const id = ask()
    replyItem(db, id, 'Tuesday', undefined, 'answer', windowA)
    const landed = answerOf(id)
    expect(replyItem(db, id, 'Tuesday', undefined, 'answer', windowA))
      .toEqual({ ok: true, wrote: false, replayed: true, answer: landed })

    // another window answers after the replayed send landed
    replyItem(db, id, 'Later Y', 'from window B', 'answer', { clientId: 'window-b', sequence: 1, actionId: 'b-1' })
    const later = listItems(db).find((item) => item.id === id)!
    expect(replyItem(db, id, 'Tuesday', undefined, 'answer', windowA)).toEqual({
      ok: true, wrote: false, replayed: true,
      answer: { replied_at: later.replied_at, reply_source: 'inbox', reply_kind: 'answer', reply: 'Later Y', reply_context: 'from window B' },
    })
    // and the replay changed nothing, not even pickup or the content stamp
    expect(listItems(db).find((item) => item.id === id)).toEqual(later)

    // the agent records a chat answer once it picked Later Y up
    pickUp(db, id)
    expect(answerItem(db, id, 'Thursday, said in chat').ok).toBe(true)
    expect(replyItem(db, id, 'Tuesday', undefined, 'answer', windowA)).toMatchObject({
      ok: true, wrote: false, replayed: true,
      answer: { reply_source: 'agent', reply: 'Thursday, said in chat', reply_context: null },
    })
  })

  it('reports refusals as writing nothing, with the answer they left alone', () => {
    const id = ask()
    replyItem(db, id, 'Sequence 2', undefined, 'answer', { clientId: 'window-a', sequence: 2, actionId: 'a-2' })
    const kept = answerOf(id)
    // a late lower intent from the same window, then its replay
    const late = { clientId: 'window-a', sequence: 1, actionId: 'a-late' }
    expect(replyItem(db, id, 'Sequence 1', undefined, 'answer', late))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: kept })
    expect(replyItem(db, id, 'Sequence 1', undefined, 'answer', late))
      .toEqual({ ok: false, wrote: false, replayed: true, answer: kept })
    // a clear the agent already picked up
    pickUp(db, id)
    expect(replyItem(db, id, '')).toEqual({ ok: false, wrote: false, replayed: false, answer: kept })

    const closed = ask('Closed?')
    replyItem(db, closed, 'Before it closed')
    resolveItem(db, closed)
    expect(replyItem(db, closed, 'Too late', undefined, 'answer', windowA))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(closed) })
    expect(replyItem(db, closed, 'Too late').answer).toEqual(answerOf(closed))

    const note = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'FYI' })
    for (const target of [note, 'does-not-exist']) {
      expect(replyItem(db, target, 'Hello'), target).toEqual({ ok: false, wrote: false, replayed: false, answer: null })
      expect(replyItem(db, target, 'Hello', undefined, 'answer', windowA), target)
        .toEqual({ ok: false, wrote: false, replayed: false, answer: null })
    }
  })
})

// Issue #321: a page may send the answer it means to replace, the one it last
// showed. The write is then conditioned on that answer in its own statement: a
// newer one refuses it, reported as `answer_changed` with the answer that
// stands, so the human sees that reply before anything replaces it.
describe('a reply can expect the answer it replaces (#321)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const ask = (title = 'Release day?') => insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title })
  const item = (id: string) => listItems(db).find((candidate) => candidate.id === id)!
  const expectation = (id: string) => {
    const { replied_at, reply_source, reply_kind, reply } = item(id)
    return { replied_at, reply_source, reply_kind, reply }
  }
  const answerOf = (id: string) => ({ ...expectation(id), reply_context: item(id).reply_context })

  it('writes while the question still holds the expected answer, answered or not', () => {
    const id = ask()
    const unanswered = expectation(id)
    expect(replyItem(db, id, 'Tuesday', undefined, 'answer', { clientId: 'w', sequence: 1, actionId: 'w-1' }, unanswered))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Tuesday' } })
    expect(replyItem(db, id, 'Thursday', 'moved', 'answer', undefined, expectation(id)))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Thursday', reply_context: 'moved' } })
    expect(replyItem(db, id, 'Which day?', undefined, 'clarify', undefined, expectation(id)))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Which day?', reply_kind: 'clarify' } })
    expect(item(id).reply).toBe('Which day?')
  })

  it.each([
    ['another window', (id: string) => {
      expect(replyItem(db, id, 'Later Y', 'from window B', 'answer', { clientId: 'b', sequence: 1, actionId: 'b-1' }).ok).toBe(true)
    }],
    ['the agent in chat', (id: string) => { expect(answerItem(db, id, 'Said in chat').ok).toBe(true) }],
  ] as const)('refuses, with the answer that stands, once %s answered since', (_label, answerSince) => {
    const id = ask()
    const shown = expectation(id)
    answerSince(id)
    const after = item(id)
    const intent = { clientId: 'w', sequence: 1, actionId: 'w-1' }
    expect(replyItem(db, id, 'Original X', undefined, 'answer', intent, shown))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(id), reason: 'answer_changed' })
    expect(replyItem(db, id, 'Original X', undefined, 'answer', undefined, shown))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(id), reason: 'answer_changed' })
    expect(item(id), 'nothing was written, pickup included').toEqual(after)
    // the refused intent is spent: its replay is refused from the record
    expect(replyItem(db, id, 'Original X', undefined, 'answer', intent, expectation(id)))
      .toEqual({ ok: false, wrote: false, replayed: true, answer: answerOf(id) })
    // a send that expects the answer it was shown replaces it
    expect(replyItem(db, id, 'Original X', undefined, 'answer', { clientId: 'w', sequence: 2, actionId: 'w-2' }, expectation(id)))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Original X', reply_source: 'inbox' } })
  })

  it('tells two answers written in the same millisecond apart by their text', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const id = ask()
      replyItem(db, id, 'Earlier')
      const shown = expectation(id)
      replyItem(db, id, 'Later')
      expect(item(id).replied_at).toBe(shown.replied_at)
      expect(replyItem(db, id, 'Mine', undefined, 'answer', undefined, shown))
        .toMatchObject({ ok: false, wrote: false, reason: 'answer_changed', answer: { reply: 'Later' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('names no changed answer when the question closed, and a clear still keeps its own guard', () => {
    const closed = ask('Closed?')
    const shown = expectation(closed)
    replyItem(db, closed, 'Answered, then closed')
    resolveItem(db, closed)
    expect(replyItem(db, closed, 'Too late', undefined, 'answer', undefined, shown))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(closed) })
    expect(replyItem(db, closed, 'Too late', undefined, 'answer', { clientId: 'w', sequence: 1, actionId: 'w-1' }, shown))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(closed) })

    const read = ask('Read?')
    replyItem(db, read, 'go left')
    pickUp(db, read)
    expect(replyItem(db, read, '', undefined, 'answer', undefined, expectation(read)))
      .toEqual({ ok: false, wrote: false, replayed: false, answer: answerOf(read) })
    expect(item(read).reply).toBe('go left')
  })

  // A clear stamps replied_at, so no expectation matches a cleared question
  // exactly; but a question with no answer has nothing a send could replace.
  it('writes over a question with no answer, whatever its page expected', () => {
    const cleared = ask('Cleared before the page looked again?')
    const unanswered = expectation(cleared)
    replyItem(db, cleared, 'Later Y', undefined, 'answer', { clientId: 'b', sequence: 1, actionId: 'b-1' })
    replyItem(db, cleared, '', undefined, 'answer', { clientId: 'b', sequence: 2, actionId: 'b-2' })
    expect(item(cleared)).toMatchObject({ reply: null, reply_kind: null, replied_at: expect.any(String) })
    expect(replyItem(db, cleared, 'Mine', undefined, 'answer', { clientId: 'w', sequence: 1, actionId: 'w-1' }, unanswered))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Mine', reply_source: 'inbox' } })

    // an answer the page showed, cleared since, leaves nothing to replace either
    const shownThenCleared = ask('Shown, then cleared?')
    replyItem(db, shownThenCleared, 'Shown Y')
    const shown = expectation(shownThenCleared)
    replyItem(db, shownThenCleared, '')
    expect(replyItem(db, shownThenCleared, 'Mine', undefined, 'answer', undefined, shown))
      .toMatchObject({ ok: true, wrote: true, answer: { reply: 'Mine' } })

    // while an answer that stands still refuses an expectation of none
    const answered = ask('Answered since?')
    const none = expectation(answered)
    replyItem(db, answered, 'Later Y')
    expect(replyItem(db, answered, 'Mine', undefined, 'answer', undefined, none))
      .toMatchObject({ ok: false, wrote: false, reason: 'answer_changed', answer: { reply: 'Later Y' } })
  })
})

// issue #29 — dual-channel answers. The human can answer in the inbox card OR say it
// out loud in chat, in which case the agent that heard it records it with answerItem.
// The conflict rule is NOT wall-clock last-write-wins (a skewed clock or a delayed
// flush would let a stale chat answer clobber a fresh inbox one): the INBOX ALWAYS
// WINS. An agent may only record while nothing unread is waiting for it, and the
// human's own reply overwrites unconditionally. Both orderings therefore converge on
// the inbox answer, with no clock comparison to get wrong.
describe('dual-channel answers (#29)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const ask = (title = 'q'): string => insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title })
  const row = (id: string) => listItems(db).find((i) => i.id === id)!

  it('replyItem stamps the inbox channel, and a blank clear drops the source with the answer', () => {
    const id = ask()
    replyItem(db, id, 'sqlite')
    expect(row(id).reply_source).toBe('inbox')
    expect(replyItem(db, id, '').ok).toBe(true) // not picked up yet, so the clear is allowed
    expect(row(id).reply).toBeNull()
    expect(row(id).reply_source).toBeNull() // no answer means no channel
  })

  it('a legacy items table migrates to carry reply_source, defaulting to null', () => {
    const path = join(scratchDir('inbox-legacy-source-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT
      );
      INSERT INTO items (id, project, kind, title, created_at) VALUES ('old', 'p', 'question', 'legacy?', '2026-01-01T00:00:00.000Z');
    `)
    legacy.close()
    const migrated = openDb(path)
    expect(listItems(migrated).find((i) => i.id === 'old')!.reply_source).toBeNull()
    const fresh = insertItem(migrated, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })
    expect(answerItem(migrated, fresh, 'from chat').ok).toBe(true)
    expect(listItems(migrated).find((i) => i.id === fresh)!.reply_source).toBe('agent')
  })

  it('answerItem records a chat answer as already picked up, sourced to the agent, item still open', () => {
    const id = ask()
    expect(answerItem(db, id, 'use postgres', 'ship behind a flag')).toEqual({ ok: true, response_revision: 1 })
    const it = row(id)
    expect(it.reply).toBe('use postgres')
    expect(it.reply_context).toBe('ship behind a flag')
    expect(it.replied_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    // the agent IS the reader here — printing "waiting for agent pickup" for an
    // answer it authored itself would be a lie the card tells the human
    expect(it.reply_seen_at).toBe(it.replied_at)
    expect(it.reply_source).toBe('agent')
    expect(it.status).toBe('open') // recording an answer is not resolving; the agent still has to act
  })

  it('migrates response history and versions older-writer corrections without changing timestamps', () => {
    const path = join(scratchDir('inbox-response-revision-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT,
        reply TEXT, replied_at TEXT, reply_seen_at TEXT
      );
      INSERT INTO items (id, project, kind, title, created_at, reply, replied_at, annotation)
      VALUES
        ('answered', 'p', 'question', 'q', '2026-01-01T00:00:00.000Z', 'yes', '2026-01-01T00:00:00.000Z', NULL),
        ('cleared', 'p', 'question', 'q', '2026-01-01T00:00:00.000Z', NULL, '2026-01-01T00:00:00.000Z', NULL),
        ('annotated', 'p', 'question', 'q', '2026-01-01T00:00:00.000Z', NULL, NULL, 'stop'),
        ('unanswered', 'p', 'question', 'q', '2026-01-01T00:00:00.000Z', NULL, NULL, NULL);
    `)
    legacy.close()
    const migrated = openDb(path)
    try {
      const revisions = Object.fromEntries(listItems(migrated).map((item) => [item.id, item.response_revision]))
      expect(revisions).toEqual({ answered: 1, cleared: 1, annotated: 1, unanswered: 0 })
      const original = listItems(migrated).find((item) => item.id === 'answered')!
      // Model a still-running older viewer: its statement knows nothing of the new counter.
      migrated.prepare(`UPDATE items SET reply = ?, reply_seen_at = NULL WHERE id = 'answered'`).run('no')
      migrated.prepare(`UPDATE items SET reply = ?, reply_seen_at = NULL WHERE id = 'answered'`).run('yes')
      const current = listItems(migrated).find((item) => item.id === 'answered')!
      expect(current.response_revision).toBe(3)
      expect(current.replied_at).toBe(original.replied_at)
      expect(current.updated_at).toBe(original.updated_at)
      expect(markReplySeen(migrated, current.id, original.replied_at, original.response_revision)).toBe(false)
      expect(markReplySeen(migrated, current.id, current.replied_at, current.response_revision)).toBe(true)
      const reopened = openDb(path)
      try {
        expect(listItems(reopened).find((item) => item.id === 'answered')!.response_revision).toBe(3)
      } finally {
        reopened.close()
      }
    } finally {
      migrated.close()
    }
  })

  it('answerItem refuses an empty answer, an unknown id, a note and a resolved question, each with a reason', () => {
    const id = ask()
    expect(answerItem(db, id, '   ')).toEqual({ ok: false, reason: 'empty' })
    expect(row(id).reply).toBeNull() // an agent may RECORD an answer, never erase one
    expect(answerItem(db, 'does-not-exist', 'x')).toEqual({ ok: false, reason: 'not_found' })
    const note = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'fyi' })
    expect(answerItem(db, note, 'x')).toEqual({ ok: false, reason: 'not_a_question' })
    const closed = ask('closed?')
    resolveItem(db, closed)
    expect(answerItem(db, closed, 'x')).toEqual({ ok: false, reason: 'not_open' })
  })

  it('an unpicked-up inbox answer beats a chat answer — answerItem refuses and hands back what is waiting', () => {
    const id = ask()
    replyItem(db, id, 'from the inbox', 'and read the thread first')
    const out = answerItem(db, id, 'from chat')
    expect(out.ok).toBe(false)
    expect(out.reason).toBe('unread_inbox_answer')
    expect(out.reply).toBe('from the inbox')
    expect(out.reply_context).toBe('and read the thread first')
    const it = row(id)
    expect(it.reply).toBe('from the inbox')
    expect(it.reply_source).toBe('inbox')
    expect(it.reply_seen_at).toBeNull() // still waiting to be picked up via pending()
  })

  it('a fresh inbox answer always supersedes a chat-recorded one, resetting pickup and source', () => {
    const id = ask()
    expect(answerItem(db, id, 'from chat').ok).toBe(true)
    replyItem(db, id, 'no, the other way', 'I changed my mind')
    const it = row(id)
    expect(it.reply).toBe('no, the other way')
    expect(it.reply_context).toBe('I changed my mind')
    expect(it.reply_seen_at).toBeNull()
    expect(it.reply_source).toBe('inbox')
  })

  it('once the agent has picked the inbox answer up, a newer chat answer overwrites it — reply AND context', () => {
    const id = ask()
    replyItem(db, id, 'inbox answer', 'inbox context')
    pickUp(db, id)
    expect(answerItem(db, id, 'chat overrides').ok).toBe(true)
    const it = row(id)
    expect(it.reply).toBe('chat overrides')
    // deliberate, pinned: an agent may OVERWRITE a picked-up human answer (the human
    // said something newer out loud) but may never BLANK one. The stale context goes
    // with the stale answer rather than being left attached to a different reply.
    expect(it.reply_context).toBeNull()
    expect(it.reply_source).toBe('agent')
  })

  it('an answer from either channel survives resolve, and the final state converges on resolved', () => {
    const chat = ask('chat?')
    answerItem(db, chat, 'chat answer')
    resolveItem(db, chat)
    expect(row(chat).status).toBe('resolved')
    expect(row(chat).reply).toBe('chat answer')

    const inbox = ask('inbox?')
    replyItem(db, inbox, 'inbox answer')
    pickUp(db, inbox)
    resolveItem(db, inbox)
    expect(row(inbox).status).toBe('resolved')
    expect(row(inbox).reply).toBe('inbox answer')
  })

  // The precedence guard has to be ONE conditioned UPDATE, not SELECT-then-UPDATE and
  // not two UPDATEs: the viewer (its own OS process, its own connection to the same WAL
  // file) can land a reply INSIDE a multi-statement answerItem. A two-statement version
  // would leave the human's newest answer flagged "✓ picked up" — a lie — and
  // un-clearable by their own "Change answer" (replyItem's blank-clear refuses once
  // reply_seen_at is set). Same interception shape as the replyItem race pin above.
  it('the precedence guard is one atomic statement: a viewer replyItem racing from a second connection still wins the whole record', () => {
    const path = join(scratchDir('inbox-answer-race-'), 'inbox.db')
    const db1 = openDb(path) // the MCP server's connection
    const db2 = new Database(path) // the viewer's
    db2.pragma('journal_mode = WAL')
    db2.pragma('busy_timeout = 5000')

    const id = insertItem(db1, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q' })

    const realPrepare = db1.prepare.bind(db1)
    let injected = false
    db1.prepare = ((sql: string) => {
      const stmt = realPrepare(sql)
      if (!injected && /reply_seen_at/.test(sql)) {
        injected = true
        const realGet = stmt.get.bind(stmt)
        const realRun = stmt.run.bind(stmt)
        stmt.get = ((...args: unknown[]) => {
          // UPDATE ... RETURNING uses get too; land the reply before its write.
          if (!stmt.readonly) {
            replyItem(db2, id, 'from the inbox')
            return realGet(...(args as []))
          }
          const result = realGet(...(args as []))
          replyItem(db2, id, 'from the inbox') // race lands right after a (stale) read
          return result
        }) as typeof stmt.get
        stmt.run = ((...args: unknown[]) => {
          replyItem(db2, id, 'from the inbox') // race lands right before the conditioned write
          return realRun(...(args as []))
        }) as typeof stmt.run
      }
      return stmt
    }) as typeof db1.prepare

    const out = answerItem(db1, id, 'from chat')
    db1.prepare = realPrepare

    expect(out.ok).toBe(false)
    expect(out.reason).toBe('unread_inbox_answer')
    const it = listItems(db1).find((i) => i.id === id)!
    expect(it.reply).toBe('from the inbox') // the whole record is the human's, not a blend
    expect(it.reply_context).toBeNull()
    expect(it.reply_seen_at).toBeNull()
    expect(it.reply_source).toBe('inbox')

    db2.close()
  })
})

describe('live activity', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('upsert creates then updates one entry per session, stamping times', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: 'main', agent: 'claude-code', doing: 'migrating tests' })
    let live = listActivity(db)
    expect(live).toHaveLength(1)
    expect(live[0]!.doing).toBe('migrating tests')
    expect(live[0]!.last_doing).toBe('migrating tests')
    expect(live[0]!.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    upsertActivity(db, { session: 's1', project: 'p', stream: 'main', agent: 'claude-code', doing: 'running suite', detail: 'vitest run' })
    live = listActivity(db)
    expect(live).toHaveLength(1) // same session → same entry
    expect(live[0]!.doing).toBe('running suite')
    expect(live[0]!.last_doing).toBe('running suite')
    expect(live[0]!.detail).toBe('vitest run')
    expect(live[0]!.updated_at >= live[0]!.started_at).toBe(true)
  })

  it('children round-trip as a full-replace list', () => {
    upsertActivity(db, {
      session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'fan-out review',
      children: [
        { name: 'reviewer-bugs', doing: 'scanning store.ts', state: 'running' },
        { name: 'reviewer-perf', doing: 'profiling viewer', state: 'running' },
      ],
    })
    expect(listActivity(db)[0]!.children).toHaveLength(2)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'fan-out review', children: [{ name: 'reviewer-perf', doing: 'writing findings', state: 'finishing' }] })
    const kids = listActivity(db)[0]!.children
    expect(kids).toHaveLength(1) // full replace — finished child gone
    expect(kids[0]!.doing).toBe('writing findings')
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'synthesizing' })
    expect(listActivity(db)[0]!.children).toHaveLength(1) // omitted children = unchanged
  })

  it('presence rows are idle until a real report upgrades them, and can revert', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'session open', idle: true })
    expect(listActivity(db)[0]!.idle).toBe(true)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'migrating the store' })
    expect(listActivity(db)[0]!.idle).toBe(false)  // real report → active
    expect(listActivity(db)[0]!.doing).toBe('migrating the store')
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'session open', idle: true })
    expect(listActivity(db)[0]!.idle).toBe(true)   // effort done → back to idle presence
    expect(listActivity(db)[0]!.last_doing).toBe('migrating the store')
  })

  it('migrates a legacy claim or preserved idle detail into the historical synopsis atomically', () => {
    const path = join(scratchDir('inbox-legacy-activity-'), 'inbox.db')
    const legacy = new Database(path)
    const now = new Date().toISOString()
    legacy.exec(`
      CREATE TABLE activity (
        session TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown',
        doing TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        children TEXT,
        idle INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_call_at TEXT,
        ended_at TEXT
      );
    `)
    legacy.prepare(
      `INSERT INTO activity
         (session, project, agent, doing, detail, idle, started_at, updated_at, last_call_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy', 'p', 'claude-code', 'Preparing the release', '', 0, now, now, now)
    legacy.prepare(
      `INSERT INTO activity
         (session, project, agent, doing, detail, idle, started_at, updated_at, last_call_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy-idle', 'p', 'copilot', 'open', 'Waiting for GitHub Actions recovery', 1, now, now, now)
    legacy.close()

    const migrated = openDb(path)
    const live = listActivity(migrated)
    expect(live.find((a) => a.session === 'legacy')!.last_doing).toBe('Preparing the release')
    expect(live.find((a) => a.session === 'legacy-idle')!.last_doing).toBe('Waiting for GitHub Actions recovery')
    migrated.close()
  })

  it('active entries sort before idle ones', () => {
    upsertActivity(db, { session: 'idle-1', project: 'p', stream: '', agent: 'a', doing: 'session open', idle: true })
    upsertActivity(db, { session: 'busy-1', project: 'p', stream: '', agent: 'a', doing: 'working hard' })
    expect(listActivity(db).map((x) => x.session)).toEqual(['busy-1', 'idle-1'])
  })

  it('endActivity removes the entry from the live list', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'work' })
    endActivity(db, 's1')
    expect(listActivity(db)).toHaveLength(0)
    endActivity(db, 'never-existed') // no-op, no throw
  })

  it('stale entries drop out of the live list', () => {
    upsertActivity(db, { session: 'old', project: 'p', stream: '', agent: 'a', doing: 'ancient work' })
    // backdate the heartbeat well past the staleness window
    db.prepare(`UPDATE activity SET updated_at = ? WHERE session = ?`)
      .run(new Date(Date.now() - 60 * 60000).toISOString(), 'old')
    expect(listActivity(db)).toHaveLength(0)
    expect(listActivity(db, { staleMinutes: 90 })).toHaveLength(1) // window is configurable
  })
})

// ── issue #45: the claim decays, the session does not ────────────────────────
//
// The 5-minute heartbeat bumps the SAME `updated_at` the 15-minute cutoff reads,
// so while a process lives the cutoff is unreachable and a `doing` claim outlives
// the work it describes — rows were observed advertising a 2-day-old effort.
// The ROW is honest (that CLI really is running); the CLAIM is not. So there are
// now two stamps: `updated_at` = liveness (heartbeat OR real call), `last_call_at`
// = real MCP calls only. Expiring the row was the wrong fix — it would hide a
// live agent, and `classifyLiveness` would demote that agent's open question from
// "waiting" to "parked", so the badge would lose a genuinely blocked session.
describe('live activity — the doing claim decays, the presence row does not (#45)', () => {
  let db: Database.Database
  const START = Date.parse('2026-07-25T09:00:00.000Z')

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const claim = (session = 's1', doing = 'Executing Track B — 18-task viewer redesign'): void => {
    upsertActivity(db, { session, project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing, detail: 'task 7 of 18', children: [{ name: 'kid', doing: 'grep', state: 'done' }] })
    recordActivityCall(db, session) // status() heartbeats like every other tool call
  }

  it('a heartbeat keeps the session listed but never renews the claim', () => {
    claim()
    vi.setSystemTime(Date.now() + CLAIM_COLD_MS + 60_000)
    touchActivity(db, 's1') // the 5-minute timer in src/mcp.ts, exactly as it fires
    const live = listActivity(db)
    expect(live).toHaveLength(1)          // NOT expired — the CLI really is running
    expect(live[0]!.doing).toBe('open')
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.last_doing).toBe('Executing Track B — 18-task viewer redesign')
    expect(live[0]!.detail).toBe('')      // detail and children belong to the claim
    expect(live[0]!.children).toEqual([])
  })

  it('a long silent stretch BELOW the threshold keeps the claim — a big test run is still working', () => {
    claim()
    vi.setSystemTime(Date.now() + CLAIM_COLD_MS - 60_000)
    touchActivity(db, 's1')
    const live = listActivity(db)
    expect(live[0]!.doing).toBe('Executing Track B — 18-task viewer redesign')
    expect(live[0]!.idle).toBe(false)
    expect(live[0]!.children).toHaveLength(1)
  })

  it('a claim 25 minutes old is still live — the threshold is a real duration, not just CLAIM_COLD_MS', () => {
    // Every other assertion in this file writes CLAIM_COLD_MS ± 60s, so all of
    // them MOVE with the constant: 30 min → 5 min ships green through the lot.
    // Below is the dangerous direction — a 5-minute threshold would erase a true
    // claim during any ordinary six-minute silence, which is exactly what the
    // THRESHOLD paragraph argues 30 minutes buys protection against. 25 real
    // minutes is the floor, written as a number so it cannot follow the constant.
    // (The ceiling is already absolute: 'the FIRST call after a silence' below
    // waits 3 real hours, so 30 min → 300 min dies there.)
    claim()
    vi.setSystemTime(START + 25 * 60_000)
    touchActivity(db, 's1')
    const live = listActivity(db)[0]!
    expect(live.doing).toBe('Executing Track B — 18-task viewer redesign')
    expect(live.idle).toBe(false)
  })

  it('the FIRST call after a silence clears the stale claim instead of resurrecting it', () => {
    // Read-side decay alone is not enough: the observed rows belonged to CLIs
    // that were still polling. Any later tool call would have re-listed a
    // days-old claim as live work.
    claim()
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000)
    recordActivityCall(db, 's1') // a routine pending() poll, nothing else
    const live = listActivity(db)
    expect(live[0]!.doing).toBe('open')
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.last_doing).toBe('Executing Track B — 18-task viewer redesign')
    expect(live[0]!.children).toEqual([])
  })

  it('status({doing}) re-asserts immediately, however long the silence was', () => {
    claim()
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
    recordActivityCall(db, 's1') // heartbeat() runs FIRST in the status handler
    upsertActivity(db, { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing: 'reviewing #45' })
    const live = listActivity(db)
    expect(live[0]!.doing).toBe('reviewing #45')
    expect(live[0]!.idle).toBe(false)
    expect(live[0]!.detail).toBe('') // the decayed claim's detail did not survive into the new one
  })

  it('only a real call writes last_call_at; the timer moves liveness alone', () => {
    claim()
    const called = listActivity(db)[0]!.last_call_at
    expect(called).toBe(new Date(START).toISOString())
    vi.setSystemTime(Date.now() + 10 * 60_000)
    touchActivity(db, 's1')
    const live = listActivity(db)[0]!
    expect(live.last_call_at).toBe(called)          // untouched — this is the whole distinction
    expect(live.updated_at > called!).toBe(true)    // liveness DID move
  })

  it('a session that has never called anything is not born cold', () => {
    // registerPresence writes the row before any tool call, so last_call_at is
    // NULL and started_at stands in for it
    upsertActivity(db, { session: 'fresh', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    const live = listActivity(db)
    expect(live).toHaveLength(1)
    expect(live[0]!.last_call_at).toBeNull()
    expect(live[0]!.doing).toBe('open')
    expect(live[0]!.last_doing).toBe('')
  })

  it('long-idle sessions sink below recently active ones — the strip stays glanceable', () => {
    // DECIDED: a session idle for days keeps its row (removing it would hide a
    // live agent and demote its questions out of "waiting"), but it sorts last.
    //
    // The fixture is shaped so that EVERY order the query could hand back lists
    // `forgotten` FIRST — it is inserted first (rowid order) and its heartbeat
    // is the oldest of the three (the idx_activity_live index order). Only
    // sorting on the real-call stamp moves it to the bottom, so a comparator
    // that does nothing cannot pass by luck.
    upsertActivity(db, { session: 'forgotten', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    recordActivityCall(db, 'forgotten')
    vi.setSystemTime(Date.now() + 9 * 60 * 60_000)
    touchActivity(db, 'forgotten') // its CLI is alive, so the heartbeat keeps it listed
    vi.setSystemTime(Date.now() + 2 * 60_000)
    upsertActivity(db, { session: 'quiet', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    recordActivityCall(db, 'quiet')
    vi.setSystemTime(Date.now() + 2 * 60_000)
    upsertActivity(db, { session: 'busy', project: 'p', stream: '', agent: 'a', doing: 'shipping' })
    recordActivityCall(db, 'busy')
    expect(listActivity(db).map((x) => x.session)).toEqual(['busy', 'quiet', 'forgotten'])
  })

  it('a decayed session is still a LIVE session — the row, and its id, survive', () => {
    // public/attention.js classifies an item as "waiting" iff its session id is
    // in /api/activity. Expiring the row would silently downgrade a real
    // blocker; decaying the claim must not.
    claim()
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60_000)
    touchActivity(db, 's1')
    expect(listActivity(db).map((x) => x.session)).toEqual(['s1'])
  })
})

// ── issue #724: a claim that lists a running child is waiting, not idle ──────
//
// A coordinator that fans out and then waits on its workers or CI makes no Agent
// Inbox call for an hour, so its claim decayed under children that were still
// running. A status call that lists one running child now holds the claim until
// three hours after that call. The other ways a claim ends are unchanged.
describe('live activity — a claim holds while its listed children run (#724)', () => {
  let db: Database.Database
  const START = Date.parse('2026-07-25T09:00:00.000Z')
  const MIN = 60_000
  const scope = { project: 'garden', stream: 'main', agent: 'opencode' }

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const status = (children?: Array<{ name: string; doing: string; state?: string }>, extra: { doing?: string; idle?: boolean } = {}): void => {
    recordActivityCall(db, 'c1')
    upsertActivity(db, { session: 'c1', ...scope, doing: extra.doing ?? 'Running the fleet', ...(extra.idle ? { idle: true } : {}), ...(children ? { children } : {}) })
  }
  const at = (ms: number): void => {
    vi.setSystemTime(START + ms)
    touchActivity(db, 'c1')
  }
  const row = () => listActivity(db)[0]!
  const RUNNING = [{ name: 'writer', doing: 'fixing', state: 'running' }]

  it('holds at 31 minutes and at 2h59m, and decays at 3h01m', () => {
    status(RUNNING)
    at(31 * MIN)
    expect(row()).toMatchObject({ doing: 'Running the fleet', idle: false })
    expect(row().children).toHaveLength(1)
    at(2 * 60 * MIN + 59 * MIN)
    expect(row()).toMatchObject({ doing: 'Running the fleet', idle: false })
    at(3 * 60 * MIN + MIN)
    expect(row()).toMatchObject({ doing: 'open', idle: true, children: [] })
  })

  it('says until when it holds, and only while it holds', () => {
    status(RUNNING)
    at(31 * MIN)
    expect(row().claim_until).toBe(new Date(START + 3 * 60 * MIN).toISOString())
    at(3 * 60 * MIN + MIN)
    expect(row().claim_until).toBeUndefined()
  })

  it('a child with no state counts as running', () => {
    status([{ name: 'writer', doing: 'fixing' }])
    at(31 * MIN)
    expect(row().idle).toBe(false)
  })

  it.each(['done', 'Finished', 'failed', 'stopped', 'cancelled', 'canceled', 'merged', 'passed', 'shipped', 'resolved', 'closed', 'skipped', 'done (PR #12)'])('a child that reads %s does not hold the claim', (state) => {
    status([{ name: 'writer', doing: 'fixing', state }])
    at(31 * MIN)
    expect(row()).toMatchObject({ doing: 'open', idle: true })
    expect(row().claim_until).toBeUndefined()
  })

  it('one running child among finished ones still holds', () => {
    status([{ name: 'a', doing: 'x', state: 'done' }, { name: 'b', doing: 'y', state: 'in progress' }])
    at(45 * MIN)
    expect(row().idle).toBe(false)
  })

  it('a claim whose children are all finished decays at the normal time', () => {
    status([{ name: 'a', doing: 'x', state: 'done' }, { name: 'b', doing: 'y', state: 'failed' }])
    at(CLAIM_COLD_MS - MIN)
    expect(row().idle).toBe(false)
    at(CLAIM_COLD_MS + MIN)
    expect(row().idle).toBe(true)
  })

  it('a claim with no children decays at the normal time', () => {
    status()
    at(CLAIM_COLD_MS + MIN)
    expect(row().idle).toBe(true)
  })

  it('done ends the hold at once', () => {
    status(RUNNING)
    at(10 * MIN)
    recordActivityCall(db, 'c1')
    upsertActivity(db, { session: 'c1', ...scope, doing: 'open', idle: true, children: [] })
    expect(row()).toMatchObject({ doing: 'open', idle: true, children: [] })
    expect(row().claim_until).toBeUndefined()
    at(CLAIM_COLD_MS + 20 * MIN)
    expect(row().idle).toBe(true)
  })

  it('the next status call with no running child puts the normal rule back, counted from that call', () => {
    status(RUNNING)
    at(40 * MIN)
    status([{ name: 'writer', doing: 'fixing', state: 'done' }])
    at(40 * MIN + CLAIM_COLD_MS - MIN)
    expect(row().idle).toBe(false)
    at(40 * MIN + CLAIM_COLD_MS + MIN)
    expect(row().idle).toBe(true)
  })

  it('a status call that leaves children out keeps the listed children and the hold, counted from that call', () => {
    status(RUNNING)
    at(2 * 60 * MIN)
    status(undefined, { doing: 'Still waiting' })
    at(4 * 60 * MIN)
    expect(row()).toMatchObject({ doing: 'Still waiting', idle: false })
    expect(row().children).toHaveLength(1)
    at(5 * 60 * MIN + MIN)
    expect(row().idle).toBe(true)
  })

  it('a later call does not move the hold; once it passes, the normal rule counts from the last call', () => {
    status(RUNNING)
    at(2 * 60 * MIN + 50 * MIN)
    recordActivityCall(db, 'c1')
    at(3 * 60 * MIN + MIN)
    expect(row()).toMatchObject({ doing: 'Running the fleet', idle: false })
    expect(row().claim_until).toBeUndefined()
    at(3 * 60 * MIN + 21 * MIN)
    expect(row().idle).toBe(true)
  })

  it('the first call after the hold has passed clears a claim that is cold', () => {
    status(RUNNING)
    at(3 * 60 * MIN + MIN)
    recordActivityCall(db, 'c1')
    expect(row()).toMatchObject({ doing: 'open', idle: true, children: [] })
  })

  it('a call inside the hold does not clear the claim', () => {
    status(RUNNING)
    at(45 * MIN)
    recordActivityCall(db, 'c1')
    at(46 * MIN)
    expect(row()).toMatchObject({ doing: 'Running the fleet', idle: false })
    expect(row().children).toHaveLength(1)
  })

  it('registering presence leaves the hold alone', () => {
    status(RUNNING)
    at(10 * MIN)
    upsertActivity(db, { session: 'c1', ...scope, doing: 'open', idle: true, claim: false })
    at(45 * MIN)
    expect(row()).toMatchObject({ doing: 'Running the fleet', idle: false })
  })
})

// ── issue #744: the ribbon's span runs while the hold keeps the card working ──
//
// #724 held the claim for its running children, but the span still ended 30
// minutes after its last call, so the Today ribbon's bar stopped while the card
// said working. A span now runs while the hold applies and ends where it would
// have once the hold lapses or is cleared.
describe('activity spans follow a held claim (#744)', () => {
  let db: Database.Database
  const START = Date.parse('2026-07-25T09:00:00.000Z')
  const MIN = 60_000
  const HOUR = 60 * MIN
  const scope = { project: 'garden', stream: 'main', agent: 'opencode' }
  const RUNNING = [{ name: 'writer', doing: 'fixing', state: 'running' }]
  const iso = (ms: number): string => new Date(START + ms).toISOString()

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const status = (children?: Array<{ name: string; doing: string; state?: string }>, doing = 'Running the fleet'): void => {
    recordActivityCall(db, 'c1')
    upsertActivity(db, { session: 'c1', ...scope, doing, ...(children ? { children } : {}) })
  }
  const at = (ms: number): void => {
    vi.setSystemTime(START + ms)
    touchActivity(db, 'c1')
  }
  const spans = () => listActivitySpans(db).map((s) => ({ doing: s.doing, ended_at: s.ended_at, effective_ended_at: s.effective_ended_at }))

  it('a claim with a running child and no call for 45 minutes is still a running span, as the card says', () => {
    status(RUNNING)
    at(45 * MIN)
    expect(listActivity(db)[0]).toMatchObject({ doing: 'Running the fleet', idle: false })
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: null }])
    expect(listActivitySpans(db, { sinceMs: START + 40 * MIN })).toHaveLength(1)
  })

  it('once the hold lapses with no call, the span reads as ended at the hold end, and still overlaps a window after the cold cap', () => {
    status(RUNNING)
    at(4 * HOUR)
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: iso(3 * HOUR) }])
    const since = listActivitySpans(db, { sinceMs: START + 2 * HOUR })
    expect(since.map((s) => s.effective_ended_at)).toEqual([iso(3 * HOUR)])
  })

  it('a call inside the hold keeps the span open, and a last call within 30 minutes of the hold end ends it 30 minutes after that call', () => {
    status(RUNNING)
    at(45 * MIN)
    recordActivityCall(db, 'c1')
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: null }])
    at(2 * HOUR + 50 * MIN)
    recordActivityCall(db, 'c1')
    at(3 * HOUR + 10 * MIN)
    expect(spans()[0]!.effective_ended_at).toBeNull()
    at(4 * HOUR)
    expect(spans()[0]!.effective_ended_at).toBe(iso(3 * HOUR + 20 * MIN))
  })

  it('the first call after the hold lapses closes the span at the hold end, not at now', () => {
    status(RUNNING)
    at(4 * HOUR)
    recordActivityCall(db, 'c1')
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: iso(3 * HOUR), effective_ended_at: iso(3 * HOUR) }])
  })

  it('done or the session ending inside the hold closes the span then', () => {
    status(RUNNING)
    at(45 * MIN)
    upsertActivity(db, { session: 'c1', ...scope, doing: 'open', idle: true, children: [] })
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: iso(45 * MIN), effective_ended_at: iso(45 * MIN) }])
    status(RUNNING, 'Second round')
    at(2 * HOUR)
    endActivity(db, 'c1')
    expect(spans()[1]).toEqual({ doing: 'Second round', ended_at: iso(2 * HOUR), effective_ended_at: iso(2 * HOUR) })
  })

  it('a later status call with no running child clears the hold: the span ends 30 minutes after that call', () => {
    status(RUNNING)
    at(40 * MIN)
    status([{ name: 'writer', doing: 'fixing', state: 'done' }])
    at(40 * MIN + CLAIM_COLD_MS - MIN)
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: null }])
    at(4 * HOUR)
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: iso(40 * MIN + CLAIM_COLD_MS) }])
  })

  it('a new claim with no running child closes the held span at now and opens one that decays as before', () => {
    status(RUNNING)
    at(45 * MIN)
    status([{ name: 'writer', doing: 'fixing', state: 'done' }], 'Reviewing')
    at(4 * HOUR)
    expect(spans()).toEqual([
      { doing: 'Running the fleet', ended_at: iso(45 * MIN), effective_ended_at: iso(45 * MIN) },
      { doing: 'Reviewing', ended_at: null, effective_ended_at: iso(45 * MIN + CLAIM_COLD_MS) },
    ])
  })

  it.each([
    ['no children', undefined],
    ['only finished children', [{ name: 'writer', doing: 'fixing', state: 'done' }]],
  ])('a span with %s ends 30 minutes after its last call, as before', (_label, children) => {
    status(children)
    at(45 * MIN)
    expect(spans()).toEqual([{ doing: 'Running the fleet', ended_at: null, effective_ended_at: iso(CLAIM_COLD_MS) }])
    expect(listActivitySpans(db, { sinceMs: START + 40 * MIN })).toEqual([])
    recordActivityCall(db, 'c1')
    expect(spans()[0]!.ended_at).toBe(iso(CLAIM_COLD_MS))
  })

  it('pruning keeps an open span while its hold end is inside retention, and drops it once that has passed', () => {
    status(RUNNING)
    const DAY = 24 * HOUR
    const prune = (ms: number): void => {
      vi.setSystemTime(START + ms)
      upsertActivity(db, { session: 'other', ...scope, doing: 'other work' })
    }
    prune(90 * DAY + HOUR)
    expect(listActivitySpans(db).map((s) => s.session)).toContain('c1')
    prune(90 * DAY + 3 * HOUR + MIN)
    expect(listActivitySpans(db).map((s) => s.session)).not.toContain('c1')
  })
})

// ── registering presence is not claiming work ────────────────────────────────
//
// src/mcp.ts arms `setTimeout(registerPresence, 2000)` in case the initialize
// notification never arrives, and it fires UNCONDITIONALLY. Through a conflict
// clause that always wrote `doing`/`idle`, that silently wiped any claim made in
// a session's first two seconds — isolated with two real spawned servers
// differing only in when status() was called, and reproduced three times out of
// three (claim at ~0.6s, gone at ~2.4s). It also quietly contradicted the
// `status` description's "it re-asserts instantly": it does, unless you are a
// fast agent reporting your first phase immediately.
//
// So the write has two modes and the caller picks. CLAIMING is the default and is
// unchanged — `status({done:true})` legitimately reverts `doing` to 'open', so
// that path must keep clobbering. REGISTERING (`claim: false`) asserts only "this
// session is here": scope, liveness, not-ended. It never speaks for the agent.
describe('live activity — registering presence never overwrites a claim', () => {
  let db: Database.Database
  const START = Date.parse('2026-07-25T09:00:00.000Z')

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  // byte-for-byte what registerPresence sends
  const register = (session = 's1'): void => {
    upsertActivity(db, { session, project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing: 'open', idle: true, claim: false })
  }
  const workingOn = (doing: string): void => {
    upsertActivity(db, { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing, detail: 'reading store.ts', children: [{ name: 'kid', doing: 'grep' }] })
  }

  it('the registration write src/mcp.ts actually sends leaves doing, detail, children and idle untouched', () => {
    workingOn('planning the migration')
    vi.setSystemTime(START + 2000) // the handshake fallback, two seconds in
    register()
    const live = listActivity(db)[0]!
    expect(live.doing).toBe('planning the migration')
    expect(live.detail).toBe('reading store.ts')
    expect(live.children).toHaveLength(1)
    expect(live.idle).toBe(false)
    expect(live.last_doing).toBe('planning the migration')
  })

  it('claim: false ignores doing, detail, children and idle even when all four are supplied', () => {
    // The test above cannot see two of the four guards. registerPresence sends no
    // detail and no children, and `COALESCE(NULLIF(@detail,''), detail)` already
    // no-ops on an empty string — so dropping those guards passes it. The store's
    // contract is the stronger thing and this is what pins it: `claim: false`
    // means "I am not speaking for the agent", whatever the caller happens to
    // pass. A future registration path that starts sending a detail must not
    // become able to wipe one.
    workingOn('planning the migration')
    vi.setSystemTime(START + 2000)
    upsertActivity(db, {
      session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code',
      doing: 'open', detail: 'registered', children: [], idle: true, claim: false,
    })
    const live = listActivity(db)[0]!
    expect(live.doing).toBe('planning the migration')
    expect(live.detail).toBe('reading store.ts')
    expect(live.children).toHaveLength(1)
    expect(live.idle).toBe(false)
    expect(live.last_doing).toBe('planning the migration')
  })

  it('claim: false still refreshes scope and liveness, and un-ends the row', () => {
    // registration is not a no-op: it is how a session says where it is and that
    // it is still here. Only the CLAIM is off limits.
    upsertActivity(db, { session: 's1', project: 'stale-guess', stream: 'stale-branch', agent: 'stale-agent', doing: 'planning the migration' })
    const before = listActivity(db)[0]!
    endActivity(db, 's1')
    expect(listActivity(db)).toHaveLength(0)

    vi.setSystemTime(START + 2000)
    register()
    const after = listActivity(db)[0]!
    expect(after.project).toBe('agent-inbox')
    expect(after.stream).toBe('main')
    expect(after.agent).toBe('claude-code')
    expect(after.updated_at > before.updated_at).toBe(true)
    expect(after.doing).toBe('planning the migration')
  })

  it('claim: false on a session with no row yet writes the idle presence row', () => {
    register('fresh')
    const live = listActivity(db)
    expect(live).toHaveLength(1)
    expect(live[0]!.doing).toBe('open')
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.last_call_at).toBeNull() // registration is not a tool call
    expect(live[0]!.last_doing).toBe('')
  })

  it('the default is still claiming — status({done:true}) reverts doing to open', () => {
    workingOn('planning the migration')
    vi.setSystemTime(START + 60_000)
    // the done:true branch of the status handler, verbatim
    upsertActivity(db, { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing: 'open', idle: true, children: [] })
    const live = listActivity(db)[0]!
    expect(live.doing).toBe('open')
    expect(live.idle).toBe(true)
    expect(live.children).toEqual([])
    expect(live.last_doing).toBe('planning the migration')
  })
})

// ── issue #197: which Agent Inbox build each session runs ───────────────────
//
// Registration records the MCP server's own build on its presence row — its
// version and whether it runs from an installed agent runtime or a checkout — so
// Live can say which sessions still run an older build and what would update
// them. It rides on a write that already happens: it is never a liveness or work
// signal, a later write that does not carry it never clears it, and a legacy row
// reads NULL rather than a guess.
describe('live activity — the server build a session registered with (#197)', () => {
  let db: Database.Database
  const START = Date.parse('2026-10-17T09:00:00.000Z')
  const SCOPE = { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'copilot' } as const
  const BUILD = { server_version: '1.2.8', server_source: 'runtime' } as const

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const register = (build: Partial<typeof BUILD> = {}, session = 's1'): void => {
    upsertActivity(db, { ...SCOPE, session, doing: 'open', idle: true, claim: false, ...build })
  }
  const row = (session = 's1') => listActivity(db).find((a) => a.session === session)!

  it('registration persists the version and install source, and later writes that omit them keep both', () => {
    register(BUILD)
    expect(row()).toMatchObject(BUILD)
    vi.setSystemTime(START + 60_000)
    upsertActivity(db, { ...SCOPE, doing: 'Shipping the release', detail: 'step 2' }) // status({doing})
    expect(row()).toMatchObject(BUILD)
    upsertActivity(db, { ...SCOPE, doing: 'open', idle: true, children: [] }) // status({done:true})
    expect(row()).toMatchObject(BUILD)
    register() // the 2-second fallback, from a caller that sends no build
    recordActivityCall(db, 's1')
    touchActivity(db, 's1')
    expect(row()).toMatchObject(BUILD)
  })

  it('a session that never reported its build reads null for both, never a guess', () => {
    register()
    expect(row()).toMatchObject({ server_version: null, server_source: null })
  })

  it('is inert to liveness and work: the same stamps, claim and spans as a registration without it', () => {
    register(BUILD)
    register({}, 'plain')
    expect({ ...row(), session: 'plain', server_version: null, server_source: null }).toEqual(row('plain'))
    expect(row().last_call_at).toBeNull() // registration is still not a tool call
    expect(listActivitySpans(db)).toEqual([])

    // the liveness tick moves updated_at and nothing else
    vi.setSystemTime(START + 5 * 60_000)
    touchActivity(db, 's1')
    expect(row()).toMatchObject({
      updated_at: new Date(START + 5 * 60_000).toISOString(),
      last_call_at: null,
      ...BUILD,
    })
  })

  it('migrates a legacy activity table: existing rows read null until their session registers a build', () => {
    const path = join(scratchDir('inbox-legacy-build-'), 'inbox.db')
    const legacy = new Database(path)
    const now = new Date(START).toISOString()
    legacy.exec(`
      CREATE TABLE activity (
        session TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown',
        doing TEXT NOT NULL,
        last_doing TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        children TEXT,
        idle INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_call_at TEXT,
        ended_at TEXT
      );
    `)
    legacy.prepare(
      `INSERT INTO activity (session, project, agent, doing, idle, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('s1', 'agent-inbox', 'claude-code', 'open', 1, now, now)
    legacy.close()

    db = openDb(path)
    expect(row()).toMatchObject({ server_version: null, server_source: null })
    register(BUILD)
    expect(row()).toMatchObject(BUILD)
  })
})

// ── #617 PR 1: where a session runs. `machine` and `pane` ride the presence upsert and are
// kept on omission like the build; `desk` and `remote_session` can change or go away, so
// only setActivityPlace writes them, exactly, and moves no stamp ─────────────────────────
describe('live activity — where a session runs (#617)', () => {
  let db: Database.Database
  const START = Date.parse('2026-11-17T09:00:00.000Z')
  const SCOPE = { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code' } as const
  const PLACE = { machine: 'hub', pane: '%3' } as const

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const register = (place: { machine?: string; pane?: string } = {}, session = 's1'): void => {
    upsertActivity(db, { ...SCOPE, session, doing: 'open', idle: true, claim: false, ...place })
  }
  const row = (session = 's1') => listActivity(db).find((a) => a.session === session)!
  const stamps = (session = 's1') =>
    db.prepare(`SELECT started_at, updated_at, last_call_at, ended_at FROM activity WHERE session = ?`).get(session)

  it('serves each of the four only when it is set, and a row with none carries none of the keys', () => {
    register()
    for (const key of ['machine', 'desk', 'pane', 'remote_session']) expect(Object.keys(row()), key).not.toContain(key)
    register(PLACE)
    setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })
    expect(row()).toMatchObject({ machine: 'hub', pane: '%3', desk: 'api', remote_session: 'session_abc' })
    setActivityPlace(db, 's1', { desk: null, remote_session: null })
    expect(Object.keys(row())).not.toContain('desk')
    expect(Object.keys(row())).not.toContain('remote_session')
    expect(row()).toMatchObject(PLACE)
  })

  it('keeps machine and pane on omission, through claims, status, registration, calls and the tick', () => {
    register(PLACE)
    expect(row()).toMatchObject(PLACE)
    vi.setSystemTime(START + 60_000)
    upsertActivity(db, { ...SCOPE, doing: 'Shipping the release', detail: 'step 2' }) // status({doing}) from a caller that sends none
    expect(row()).toMatchObject(PLACE)
    upsertActivity(db, { ...SCOPE, doing: 'open', idle: true, children: [] })
    register()
    recordActivityCall(db, 's1')
    touchActivity(db, 's1')
    expect(row()).toMatchObject(PLACE)
  })

  it('writes a new machine or pane when the caller carries one, and one of the two leaves the other alone', () => {
    register(PLACE)
    register({ machine: 'laptop' })
    expect(row()).toMatchObject({ machine: 'laptop', pane: '%3' })
    register({ pane: '%9' })
    expect(row()).toMatchObject({ machine: 'laptop', pane: '%9' })
  })

  it('the upsert never names desk or remote_session: neither writes, clears nor creates them', () => {
    register(PLACE)
    setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })
    register(PLACE)
    upsertActivity(db, { ...SCOPE, doing: 'Shipping', ...PLACE })
    upsertActivity(db, { ...SCOPE, doing: 'open', idle: true, ...PLACE })
    expect(row()).toMatchObject({ desk: 'api', remote_session: 'session_abc' })
    // a row born from an upsert holds neither
    register(PLACE, 'fresh')
    expect(Object.keys(row('fresh'))).not.toContain('desk')
    const source = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
    const upsert = source.slice(source.indexOf('const upsertActivityTxn'), source.indexOf('export function upsertActivity('))
    expect(upsert).not.toMatch(/\bdesk\b|remote_session/)
  })

  it('setActivityPlace writes the exact values, nulls included, and moves no timestamp', () => {
    register(PLACE)
    recordActivityCall(db, 's1')
    const before = stamps()
    vi.setSystemTime(START + 10 * 60_000) // inside the presence window, so the row is still listed
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })).toBe(true)
    expect(row()).toMatchObject({ desk: 'api', remote_session: 'session_abc' })
    expect(stamps()).toEqual(before)
    // one value cleared, the other written: no COALESCE keeps the old one
    expect(setActivityPlace(db, 's1', { desk: null, remote_session: 'session_def' })).toBe(true)
    expect(row()).toMatchObject({ remote_session: 'session_def' })
    expect(Object.keys(row())).not.toContain('desk')
    expect(setActivityPlace(db, 's1', { desk: 'api2', remote_session: null })).toBe(true)
    expect(row()).toMatchObject({ desk: 'api2' })
    expect(Object.keys(row())).not.toContain('remote_session')
    expect(stamps()).toEqual(before)
  })

  it('setActivityPlace changes the row only when a value differs, and says whether it did', () => {
    register(PLACE)
    expect(setActivityPlace(db, 's1', { desk: null, remote_session: null })).toBe(false) // nothing to change
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: null })).toBe(true)
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: null })).toBe(false)
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })).toBe(true)
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })).toBe(false)
    expect(setActivityPlace(db, 's1', { desk: null, remote_session: 'session_abc' })).toBe(true)
    expect(Object.keys(row())).not.toContain('desk')
    // it is one statement that skips an unchanged row, so an unchanged reading writes nothing
    const source = readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
    expect(source.slice(source.indexOf('export function setActivityPlace'), source.indexOf('// heartbeat: keep a live'))).toMatch(/IS NOT/)
  })

  it('setActivityPlace leaves a field alone when it is undefined (a failed read), and still writes the other', () => {
    register(PLACE)
    setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })
    expect(setActivityPlace(db, 's1', { desk: undefined, remote_session: null })).toBe(true)
    expect(row()).toMatchObject({ desk: 'api' })
    expect(Object.keys(row())).not.toContain('remote_session')
    expect(setActivityPlace(db, 's1', { desk: undefined, remote_session: undefined })).toBe(false)
    expect(setActivityPlace(db, 's1', { remote_session: 'session_def' })).toBe(true)
    expect(row()).toMatchObject({ desk: 'api', remote_session: 'session_def' })
    expect(setActivityPlace(db, 's1', { desk: 'api2' })).toBe(true)
    expect(row()).toMatchObject({ desk: 'api2', remote_session: 'session_def' })
  })

  it('setActivityPlace touches no claim, no span and no other session, and says when there was no row', () => {
    register(PLACE)
    register(PLACE, 'other')
    upsertActivity(db, { ...SCOPE, doing: 'Shipping', detail: 'step 1' })
    const claim = row()
    const spans = listActivitySpans(db)
    expect(setActivityPlace(db, 's1', { desk: 'api', remote_session: null })).toBe(true)
    expect({ ...row(), desk: undefined }).toEqual({ ...claim, desk: undefined })
    expect(listActivitySpans(db)).toEqual(spans)
    expect(Object.keys(row('other'))).not.toContain('desk')
    expect(setActivityPlace(db, 'nobody', { desk: 'api', remote_session: null })).toBe(false)
    endActivity(db, 's1')
    expect(setActivityPlace(db, 's1', { desk: 'late', remote_session: null })).toBe(false)
  })

  it('migrates a legacy activity table: the four read absent until a session writes them', () => {
    const path = join(scratchDir('inbox-legacy-place-'), 'inbox.db')
    const legacy = new Database(path)
    const now = new Date(START).toISOString()
    legacy.exec(`
      CREATE TABLE activity (
        session TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT 'unknown',
        doing TEXT NOT NULL, last_doing TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', children TEXT,
        idle INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_call_at TEXT, ended_at TEXT
      );
    `)
    legacy.prepare(`INSERT INTO activity (session, project, agent, doing, idle, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('s1', 'agent-inbox', 'claude-code', 'open', 1, now, now)
    legacy.close()
    db = openDb(path)
    for (const key of ['machine', 'desk', 'pane', 'remote_session']) expect(Object.keys(row()), key).not.toContain(key)
    register(PLACE)
    setActivityPlace(db, 's1', { desk: 'api', remote_session: 'session_abc' })
    expect(row()).toMatchObject({ ...PLACE, desk: 'api', remote_session: 'session_abc' })
  })
})

// ── #705: the host's own session id on a row for one session of a shared server ──
describe('live activity — the host session (#705)', () => {
  let db: Database.Database | undefined
  afterEach(() => { db?.close(); db = undefined })
  const base = { project: 'agent-inbox', stream: 'main', agent: 'opencode', doing: 'open', idle: true, claim: false }

  it('migrates a legacy activity table: existing rows read no host_session, and a scoped write keeps it', () => {
    const path = join(scratchDir('inbox-legacy-host-session-'), 'inbox.db')
    const legacy = new Database(path)
    const now = new Date().toISOString()
    legacy.exec(`
      CREATE TABLE activity (
        session TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT 'unknown',
        doing TEXT NOT NULL, last_doing TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', children TEXT,
        idle INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_call_at TEXT, ended_at TEXT
      );
    `)
    legacy.prepare(`INSERT INTO activity (session, project, agent, doing, idle, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('old', 'agent-inbox', 'claude-code', 'open', 1, now, now)
    legacy.close()
    db = openDb(path)
    expect((db.prepare(`SELECT name FROM pragma_table_info('activity')`).pluck().all() as string[])).toContain('host_session')
    expect(listActivity(db).find((r) => r.session === 'old')).not.toHaveProperty('host_session')

    upsertActivity(db, { ...base, session: 'scoped', host_session: 'ses_A' })
    expect(listActivity(db).find((r) => r.session === 'scoped')!.host_session).toBe('ses_A')
    // a later write that does not name it keeps it, as the build fields are kept
    upsertActivity(db, { ...base, session: 'scoped', doing: 'Working', idle: false, claim: true })
    expect(listActivity(db).find((r) => r.session === 'scoped')).toMatchObject({ host_session: 'ses_A', doing: 'Working' })
    // and opening the migrated hub again changes nothing
    db.close()
    db = openDb(path)
    expect(listActivity(db).find((r) => r.session === 'scoped')!.host_session).toBe('ses_A')
  })
})

// ── #306: the per-session call trace, 30 one-minute buckets on the activity row ──
describe('live activity — the call trace (#306)', () => {
  let db: Database.Database
  // a minute boundary, so `minute(n)` is exactly n minutes in
  const START = Date.parse('2026-10-28T09:00:00.000Z')
  const MINUTE = Math.floor(START / 60_000)
  const at = (minutes: number, seconds = 0): void => { vi.setSystemTime(START + minutes * 60_000 + seconds * 1000) }
  const SCOPE = { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'copilot' } as const

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    at(0)
    upsertActivity(db, { ...SCOPE, doing: 'open', idle: true, claim: false })
  })
  afterEach(() => { vi.useRealTimers() })

  const row = () => listActivity(db).find((a) => a.session === 's1')!
  const stored = () => db.prepare(`SELECT call_minute, call_counts FROM activity WHERE session = 's1'`).get()
  const calls = (n: number): void => { for (let i = 0; i < n; i++) recordActivityCall(db, 's1') }

  it('only a real call counts: registration, claims, the liveness tick and livenessTick never write a bucket', () => {
    expect(row()).not.toHaveProperty('calls')
    upsertActivity(db, { ...SCOPE, doing: 'Shipping', detail: 'step 1' })
    touchActivity(db, 's1')
    livenessTick(db, 's1')
    expect(stored()).toEqual({ call_minute: null, call_counts: null })
    calls(3)
    expect(row()).toMatchObject({ calls: [3], calls_at: MINUTE })
    const counted = stored()
    // twelve modelled hours of liveness ticks move liveness and never the trace
    for (let tick = 1; tick <= 144; tick++) {
      at(tick * 5)
      touchActivity(db, 's1')
      livenessTick(db, 's1')
      upsertActivity(db, { ...SCOPE, doing: 'open', idle: true, claim: false })
    }
    expect(stored()).toEqual(counted)
  })

  it('rolls forward a minute at a time, fills gaps with zeros and keeps 30 minutes at most', () => {
    calls(3)
    at(1, 30)
    calls(1)
    expect(row()).toMatchObject({ calls: [3, 1], calls_at: MINUTE + 1 })
    at(6)
    calls(2)
    expect(row()).toMatchObject({ calls: [3, 1, 0, 0, 0, 0, 2], calls_at: MINUTE + 6 })
    // 29 minutes on, the first bucket is still in the window; 30 drops it
    at(29)
    calls(1)
    expect(row().calls).toEqual([3, 1, 0, 0, 0, 0, 2, ...Array(22).fill(0), 1])
    at(30)
    calls(1)
    expect(row().calls).toEqual([1, 0, 0, 0, 0, 2, ...Array(22).fill(0), 1, 1])
    // a call every minute for 100 minutes never stores more than 30 buckets
    for (let m = 31; m < 131; m++) { at(m); calls(1) }
    expect(row()).toMatchObject({ calls: Array(30).fill(1), calls_at: MINUTE + 130 })
    // leading zeros are dropped, so a quiet stretch shrinks the stored text
    at(150)
    calls(1)
    expect(row().calls).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, ...Array(19).fill(0), 1])
    // a gap of the whole window or more starts over
    at(180)
    calls(2)
    expect(row()).toMatchObject({ calls: [2], calls_at: MINUTE + 180 })
    expect(stored()).toEqual({ call_minute: MINUTE + 180, call_counts: '2' })
  })

  it('a clock moved back counts the stored minute as now; one moved forward by days starts over', () => {
    calls(2)
    at(1)
    calls(1)
    at(-120) // NTP stepped the clock back two hours
    calls(1)
    expect(row()).toMatchObject({ calls: [2, 2], calls_at: MINUTE - 120 })
    at(-119)
    calls(1)
    expect(row()).toMatchObject({ calls: [2, 2, 1], calls_at: MINUTE - 119 })
    at(3 * 24 * 60)
    calls(1)
    expect(row()).toMatchObject({ calls: [1], calls_at: MINUTE + 3 * 24 * 60 })
  })

  it('is served only while its newest bucket is inside the window, and a count saturates at 999', () => {
    calls(1200)
    expect(row().calls).toEqual([999])
    at(29, 59)
    touchActivity(db, 's1') // the presence row itself lasts only while its liveness tick runs
    expect(row()).toMatchObject({ calls: [999], calls_at: MINUTE })
    at(30)
    expect(row()).not.toHaveProperty('calls')
    expect(row()).not.toHaveProperty('calls_at')
  })

  it('an unreadable stored trace reads as none, and the next call starts over', () => {
    calls(1)
    db.prepare(`UPDATE activity SET call_counts = 'x,1' WHERE session = 's1'`).run()
    expect(row()).not.toHaveProperty('calls')
    calls(1)
    expect(row()).toMatchObject({ calls: [1], calls_at: MINUTE })
  })

  it('a call for a session with no row, or an ended one, writes nothing', () => {
    recordActivityCall(db, 'nobody')
    endActivity(db, 's1')
    recordActivityCall(db, 's1')
    expect(db.prepare(`SELECT COUNT(*) FROM activity WHERE call_counts IS NOT NULL`).pluck().get()).toBe(0)
  })
})

// ── #306: boards.session, the MCP session that last wrote the plan ──────────
describe('boards.session (#306)', () => {
  let db: Database.Database
  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-10-28T09:00:00.000Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  const PLAN = { project: 'p', stream: 'main', agent: 'copilot', title: 'Plan' } as const
  const plan = () => boardState(db, 'p', 'Plan')!

  it('board writes stamp the writing session; another session’s write moves it; omission and null keep it; "" clears it', () => {
    upsertBoard(db, { ...PLAN, session: 'mcp-a', rows: [{ label: 'a', status: 'tracked' }] })
    expect(plan().session).toBe('mcp-a')
    updateBoardRow(db, { ...PLAN, session: 'mcp-b', label: 'a', status: 'partial' })
    expect(plan().session).toBe('mcp-b')
    upsertBoard(db, { ...PLAN, session: 'mcp-a', rows: [{ label: 'a', status: 'partial' }] })
    expect(plan().session).toBe('mcp-a')
    upsertBoard(db, { ...PLAN, rows: [{ label: 'a', status: 'done' }, { label: 'b', status: 'tracked' }] })
    updateBoardRow(db, { ...PLAN, session: null, label: 'b', status: 'partial' })
    expect(plan().session).toBe('mcp-a')
    updateBoardRow(db, { ...PLAN, session: '', label: 'b', status: 'tracked' })
    expect(plan().session).toBeNull()
    // a plan created by a single board_row is stamped too; one written with no session has none
    updateBoardRow(db, { ...PLAN, title: 'Row-made', session: 'mcp-c', label: 'x', status: 'tracked' })
    expect(boardState(db, 'p', 'Row-made')!.session).toBe('mcp-c')
    upsertBoard(db, { ...PLAN, title: 'Legacy', rows: [] })
    expect(boardState(db, 'p', 'Legacy')!.session).toBeNull()
  })

  it('a change of writer alone is not content: neither the board revision nor updated_at moves', () => {
    upsertBoard(db, { ...PLAN, session: 'mcp-a', rows: [{ label: 'a', status: 'tracked' }] })
    const before = plan()
    vi.setSystemTime(Date.parse('2026-10-28T09:05:00.000Z'))
    upsertBoard(db, { ...PLAN, session: 'mcp-b', rows: [{ label: 'a', status: 'tracked' }] })
    updateBoardRow(db, { ...PLAN, session: 'mcp-c', label: 'a', status: 'tracked' })
    expect(plan()).toMatchObject({ session: 'mcp-c', revision: before.revision, updated_at: before.updated_at })
  })

  it('board_advance and the human’s writes leave it alone', () => {
    upsertBoard(db, {
      ...PLAN, session: 'mcp-a',
      rows: [{ label: 'a', status: 'blocked', note: 'Ready.', next_step: 'Approve.', action_owner: 'task', impact: 'Ships.' }],
    })
    const board = plan()
    annotateBoardRow(db, board.rows[0]!.id, 'done', 'answer', board.rows[0]!.revision, board.revision)
    const now = plan()
    expect(advanceBoardRow(db, {
      project: 'p', title: 'Plan', label: 'a', agent: 'claude-code', expectedBoardVersion: now.revision,
      expectedRevision: now.rows[0]!.revision, note: 'Next.', next_step: 'Approve again.', action_owner: 'task', impact: 'Ships.',
    }).ok).toBe(true)
    expect(plan().session).toBe('mcp-a')
  })
})

// ── activity_spans: truthful claim intervals, additive and read-only ────────
describe('activity spans', () => {
  let db: Database.Database
  const START = Date.parse('2026-08-01T09:00:00.000Z')

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  it('migration is additive with no backfill — pre-existing activity rows produce no spans', () => {
    const path = join(scratchDir('inbox-legacy-spans-'), 'inbox.db')
    const legacy = new Database(path)
    const now = new Date().toISOString()
    legacy.exec(`
      CREATE TABLE activity (
        session TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown',
        doing TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        children TEXT,
        idle INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_call_at TEXT,
        ended_at TEXT
      );
    `)
    legacy.prepare(
      `INSERT INTO activity (session, project, agent, doing, idle, started_at, updated_at, last_call_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy', 'p', 'claude-code', 'shipping the release', 0, now, now, now)
    legacy.close()

    const migrated = openDb(path)
    expect(listActivitySpans(migrated)).toEqual([])
    migrated.close()
  })

  it('registration (claim: false) never creates a span, even with a meaningful-looking doing', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'reviewing PR', claim: false })
    expect(listActivitySpans(db)).toEqual([])
  })

  it('a meaningful claim opens exactly one span', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: 'main', agent: 'claude-code', doing: 'migrating tests' })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.session).toBe('s1')
    expect(spans[0]!.doing).toBe('migrating tests')
    expect(spans[0]!.started_at).toBe(new Date(START).toISOString())
    expect(spans[0]!.last_active_at).toBe(new Date(START).toISOString())
    expect(spans[0]!.ended_at).toBeNull()
    expect(spans[0]!.effective_ended_at).toBeNull() // still warm
  })

  it('an idle/empty/"open" doing never opens a span', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    expect(listActivitySpans(db)).toEqual([])
    upsertActivity(db, { session: 's2', project: 'p', stream: '', agent: 'a', doing: '' })
    expect(listActivitySpans(db)).toEqual([])
  })

  it('the same live claim asserted again does not spam a new row — it bumps last_active_at', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 5 * 60_000)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.started_at).toBe(new Date(START).toISOString())
    expect(spans[0]!.last_active_at).toBe(new Date(START + 5 * 60_000).toISOString())
    expect(spans[0]!.ended_at).toBeNull()
  })

  it('a changed claim truthfully closes the prior span (at now) and opens a new one', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 5 * 60_000)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'running suite' })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(2)
    expect(spans[0]!.doing).toBe('writing tests')
    expect(spans[0]!.ended_at).toBe(new Date(START + 5 * 60_000).toISOString())
    expect(spans[0]!.effective_ended_at).toBe(spans[0]!.ended_at)
    expect(spans[1]!.doing).toBe('running suite')
    expect(spans[1]!.started_at).toBe(new Date(START + 5 * 60_000).toISOString())
    expect(spans[1]!.ended_at).toBeNull()
  })

  it('an explicit idle/open/done claim closes the prior span and opens none', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 5 * 60_000)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.ended_at).toBe(new Date(START + 5 * 60_000).toISOString())
  })

  it('a stale prior span closes at last_active_at + CLAIM_COLD_MS, not at now, even without a heartbeat first', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    // silence past the cold threshold — no recordActivityCall/touchActivity in between
    vi.setSystemTime(START + CLAIM_COLD_MS + 60 * 60_000)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'open', idle: true })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.ended_at).toBe(new Date(START + CLAIM_COLD_MS).toISOString()) // capped, not "now"
  })

  it('reasserting the SAME claim text after a cold gap opens a fresh span rather than extending the old one', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + CLAIM_COLD_MS + 60 * 60_000)
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(2)
    expect(spans[0]!.ended_at).toBe(new Date(START + CLAIM_COLD_MS).toISOString())
    expect(spans[1]!.started_at).toBe(new Date(START + CLAIM_COLD_MS + 60 * 60_000).toISOString())
    expect(spans[1]!.ended_at).toBeNull()
  })

  // Issue #162. Presence takes the latest scope on every write, but a span compared
  // only `doing`: after register() or a branch checkout moved the session, the same
  // claim kept extending the OLD span, so Live said one project while history
  // credited the work to another.
  it.each([
    ['project', { project: 'proj-b' }],
    ['stream', { stream: 'feature' }],
    ['agent', { agent: 'copilot' }],
  ] as const)('re-claiming the same doing under a different %s closes the old-scope span and opens a new-scope one', (_field, change) => {
    const scope = { session: 's1', project: 'proj-a', stream: 'main', agent: 'claude-code' }
    upsertActivity(db, { ...scope, doing: 'Testing' })
    vi.setSystemTime(START + 5 * 60_000)
    upsertActivity(db, { ...scope, ...change, doing: 'Testing' })
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(2)
    expect(spans[0]).toMatchObject({ ...scope, doing: 'Testing', ended_at: new Date(START + 5 * 60_000).toISOString() })
    expect(spans[1]).toMatchObject({ ...scope, ...change, doing: 'Testing', started_at: new Date(START + 5 * 60_000).toISOString(), ended_at: null })
    expect(listActivity(db)[0]).toMatchObject({ ...scope, ...change }) // Live and history agree
  })

  it('registration (claim: false) into a new scope neither closes, extends nor re-scopes the open span', () => {
    upsertActivity(db, { session: 's1', project: 'proj-a', stream: 'main', agent: 'claude-code', doing: 'Testing' })
    const before = listActivitySpans(db)
    vi.setSystemTime(START + 5 * 60_000)
    // what register() sends through registerPresence after scope.override
    upsertActivity(db, { session: 's1', project: 'proj-b', stream: 'feature', agent: 'claude-code', doing: 'open', idle: true, claim: false })
    expect(listActivity(db)[0]!.project).toBe('proj-b')
    expect(listActivitySpans(db)).toEqual(before)
  })

  it('recordActivityCall while still warm bumps last_active_at on the open span', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 10 * 60_000)
    recordActivityCall(db, 's1')
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.last_active_at).toBe(new Date(START + 10 * 60_000).toISOString())
    expect(spans[0]!.ended_at).toBeNull()
  })

  it('recordActivityCall after going cold closes the span at the exact cap, never extending it to now', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 3 * 60 * 60_000) // 3 hours of silence, well past the cap
    recordActivityCall(db, 's1')
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.ended_at).toBe(new Date(START + CLAIM_COLD_MS).toISOString())
  })

  it('endActivity after a short stretch of work closes the span at "now"', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 5 * 60_000)
    endActivity(db, 's1')
    const spans = listActivitySpans(db)
    expect(spans[0]!.ended_at).toBe(new Date(START + 5 * 60_000).toISOString())
  })

  it('endActivity after hours of silence caps the close at last_active_at + CLAIM_COLD_MS, never overstating the work', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 6 * 60 * 60_000) // process exits after a long silence
    endActivity(db, 's1')
    const spans = listActivitySpans(db)
    expect(spans[0]!.ended_at).toBe(new Date(START + CLAIM_COLD_MS).toISOString())
  })

  it('a crashed session (nothing ever closes it) reads as capped at query time without mutating the stored row', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'a', doing: 'writing tests' })
    vi.setSystemTime(START + 2 * 24 * 60 * 60_000) // two days of silence, no heartbeat, no exit
    const spans = listActivitySpans(db)
    expect(spans).toHaveLength(1)
    expect(spans[0]!.ended_at).toBeNull() // the stored row is honest: nobody closed it
    expect(spans[0]!.effective_ended_at).toBe(new Date(START + CLAIM_COLD_MS).toISOString())
  })

  it('project and since filters include spans that started before the window but overlap it', () => {
    upsertActivity(db, { session: 'p1-old', project: 'proj-a', stream: '', agent: 'a', doing: 'first task' })
    vi.setSystemTime(START + 10 * 60_000)
    endActivity(db, 'p1-old') // ends inside what will be the "since" window
    vi.setSystemTime(START + 20 * 60_000)
    upsertActivity(db, { session: 'p1-new', project: 'proj-a', stream: '', agent: 'a', doing: 'second task' })
    upsertActivity(db, { session: 'other-project', project: 'proj-b', stream: '', agent: 'a', doing: 'unrelated' })

    const since = START + 15 * 60_000
    const spans = listActivitySpans(db, { project: 'proj-a', sinceMs: since })
    // p1-old started and ended before `since` → excluded; p1-new is ongoing → included
    expect(spans.map((s) => s.session)).toEqual(['p1-new'])
  })

  it('a span spanning the since boundary (started before, still open) is included as an overlap', () => {
    upsertActivity(db, { session: 'spanning', project: 'proj-a', stream: '', agent: 'a', doing: 'long task' })
    vi.setSystemTime(START + 30 * 60_000)
    const spans = listActivitySpans(db, { project: 'proj-a', sinceMs: START + 15 * 60_000 })
    expect(spans.map((s) => s.session)).toEqual(['spanning'])
  })

  it('90-day pruning drops old closed spans and kill-9-style stale open spans, keeping recent ones', () => {
    // A closed span far outside retention.
    upsertActivity(db, { session: 'ancient', project: 'p', stream: '', agent: 'a', doing: 'long ago' })
    endActivity(db, 'ancient')
    // A "kill -9" style span: opened, never closed, abandoned long enough that
    // even its capped effective end is outside retention.
    upsertActivity(db, { session: 'crashed', project: 'p', stream: '', agent: 'a', doing: 'never finished' })

    const past90 = START + 91 * 24 * 60 * 60_000 + CLAIM_COLD_MS + 60_000
    vi.setSystemTime(past90)
    // A fresh claim now, to trigger the opportunistic prune inside upsertActivity.
    upsertActivity(db, { session: 'recent', project: 'p', stream: '', agent: 'a', doing: 'current work' })

    const sessions = listActivitySpans(db).map((s) => s.session)
    expect(sessions).not.toContain('ancient')
    expect(sessions).not.toContain('crashed')
    expect(sessions).toContain('recent')
  })
})

// ── issue #161: the `sinceMs` overlap runs in SQL, with unchanged semantics ──
describe('activity spans: since overlap in SQL (issue #161)', () => {
  let db: Database.Database
  const NOW = Date.parse('2026-08-01T09:00:00.000Z')
  const DAY = 24 * 60 * 60_000
  const iso = (ms: number): string => new Date(ms).toISOString()

  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // Rows go in directly: these cases sit on exact millisecond boundaries that
  // the claim lifecycle cannot be steered onto.
  function insertSpan(span: { session: string; project?: string; started: number; lastActive: number; ended: number | null }): void {
    db.prepare(
      `INSERT INTO activity_spans (session, project, stream, agent, doing, started_at, last_active_at, ended_at)
       VALUES (?, ?, '', 'agent', 'work', ?, ?, ?)`,
    ).run(span.session, span.project ?? 'p', iso(span.started), iso(span.lastActive), span.ended === null ? null : iso(span.ended))
  }

  // The pre-#161 implementation, verbatim: read every retained span, then
  // apply the overlap filter in JavaScript.
  function referenceSpans(opts: { project?: string; sinceMs?: number } = {}): unknown[] {
    const nowMs = Date.now()
    const cold = new Date(nowMs - CLAIM_COLD_MS).toISOString()
    const capped = (lastActiveAt: string): string => {
      const cap = Date.parse(lastActiveAt) + CLAIM_COLD_MS
      return cap < nowMs ? new Date(cap).toISOString() : new Date(nowMs).toISOString()
    }
    const rows = db
      .prepare(
        `SELECT id, session, project, stream, agent, doing, started_at, last_active_at, ended_at
           FROM activity_spans
          WHERE (@project IS NULL OR project = @project)
          ORDER BY started_at ASC`,
      )
      .all({ project: opts.project ?? null }) as Array<{ last_active_at: string; ended_at: string | null }>
    const sinceIso = opts.sinceMs !== undefined ? new Date(opts.sinceMs).toISOString() : null
    const withEffectiveEnd = rows.map((r) => {
      const stillOpenButStale = r.ended_at === null && r.last_active_at < cold
      return { ...r, effective_ended_at: r.ended_at ?? (stillOpenButStale ? capped(r.last_active_at) : null) }
    })
    if (sinceIso === null) return withEffectiveEnd
    return withEffectiveEnd.filter((s) => s.effective_ended_at === null || s.effective_ended_at >= sinceIso)
  }

  it('keeps exactly the spans that overlap since, at every boundary', () => {
    const since = NOW - 30 * DAY
    insertSpan({ session: 'closed-before', started: since - 2 * DAY, lastActive: since - 2 * DAY, ended: since - 1 })
    insertSpan({ session: 'closed-at-since', started: since - DAY, lastActive: since - DAY, ended: since })
    insertSpan({ session: 'closed-recent', started: since + DAY, lastActive: since + DAY, ended: since + 2 * DAY })
    insertSpan({ session: 'stale-capped-before', started: since - 3 * DAY, lastActive: since - CLAIM_COLD_MS - 1, ended: null })
    insertSpan({ session: 'stale-capped-at-since', started: since - 3 * DAY, lastActive: since - CLAIM_COLD_MS, ended: null })
    insertSpan({ session: 'stale-capped-after', started: since - DAY, lastActive: since + DAY, ended: null })
    insertSpan({ session: 'stale-just-cold', started: NOW - DAY, lastActive: NOW - CLAIM_COLD_MS - 1, ended: null })
    insertSpan({ session: 'warm-at-cold', started: NOW - DAY, lastActive: NOW - CLAIM_COLD_MS, ended: null })
    insertSpan({ session: 'warm', started: since - 10 * DAY, lastActive: NOW - 60_000, ended: null })
    insertSpan({ session: 'other-project', project: 'q', started: since + DAY, lastActive: since + DAY, ended: since + 2 * DAY })

    const spans = listActivitySpans(db, { sinceMs: since })
    expect(spans).toEqual(referenceSpans({ sinceMs: since }))
    // Equal start times keep the full scan's insertion order.
    expect(spans.map((s) => [s.session, s.effective_ended_at])).toEqual([
      ['warm', null],
      ['stale-capped-at-since', iso(since)],
      ['closed-at-since', iso(since)],
      ['stale-capped-after', iso(since + DAY + CLAIM_COLD_MS)],
      ['closed-recent', iso(since + 2 * DAY)],
      ['other-project', iso(since + 2 * DAY)],
      ['stale-just-cold', iso(NOW - 1)],
      ['warm-at-cold', null],
    ])
    expect(listActivitySpans(db, { project: 'q', sinceMs: since }).map((s) => s.session)).toEqual(['other-project'])
    expect(listActivitySpans(db, { project: 'p', sinceMs: since })).toEqual(referenceSpans({ project: 'p', sinceMs: since }))
  })

  it('matches the full-scan filter over a seeded fixture for every since and project', () => {
    let seed = 161
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed / 2 ** 31
    }
    const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)]!
    const since = NOW - 30 * DAY
    const edges = [
      since, since - 1, since + 1,
      since - CLAIM_COLD_MS, since - CLAIM_COLD_MS - 1, since - CLAIM_COLD_MS + 1,
      NOW - CLAIM_COLD_MS, NOW - CLAIM_COLD_MS - 1, NOW - CLAIM_COLD_MS + 1,
      NOW, NOW - DAY, NOW - 89 * DAY, since + DAY,
    ]
    for (let i = 0; i < 400; i++) {
      const lastActive = random() < 0.6 ? pick(edges) : NOW - Math.floor(random() * 90 * DAY)
      const ended = random() < 0.5 ? null : random() < 0.6 ? pick(edges) : lastActive + Math.floor(random() * DAY)
      // Few distinct start times, so ties are common.
      insertSpan({ session: `s${i}`, project: pick(['p', 'q']), started: pick([lastActive - DAY, since - DAY, since]), lastActive, ended })
    }
    const sinces = [
      undefined, since, since + 0.5, since - 0.5, since - CLAIM_COLD_MS, NOW - CLAIM_COLD_MS, NOW, NOW + DAY, 0, -1,
      // Extended-year bounds compare as strings, exactly as before.
      Date.parse('0000-01-01T00:10:00.000Z'), Date.parse('+010000-01-01T00:10:00.000Z'), -8.64e15, 8.64e15,
    ]
    for (const sinceMs of sinces) {
      for (const project of [undefined, 'p', 'q', 'missing']) {
        expect(listActivitySpans(db, { project, sinceMs }), `since=${sinceMs} project=${project}`)
          .toEqual(referenceSpans({ project, sinceMs }))
      }
    }
  })

  it('reads only the overlapping rows, through the ended_at index', () => {
    const since = NOW - 30 * DAY
    for (let i = 0; i < 2000; i++) {
      const start = NOW - 89 * DAY + i * 60_000
      insertSpan({ session: `old-${i}`, started: start, lastActive: start, ended: start + 60_000 })
    }
    insertSpan({ session: 'abandoned', started: NOW - 80 * DAY, lastActive: NOW - 80 * DAY, ended: null })
    insertSpan({ session: 'stale', started: NOW - 2 * DAY, lastActive: NOW - 2 * DAY, ended: null })
    insertSpan({ session: 'recent', started: NOW - DAY, lastActive: NOW - DAY, ended: NOW - DAY + 60_000 })
    insertSpan({ session: 'warm', started: NOW - 60_000, lastActive: NOW - 60_000, ended: null })

    // Count what SQLite hands back to JavaScript, statement by statement.
    const reads: Array<{ source: string; params: unknown[]; rows: number }> = []
    const prepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation(((source: string) => {
      const statement = prepare(source)
      if (!/\bFROM activity_spans\b/.test(source)) return statement
      const all = statement.all.bind(statement) as (...params: unknown[]) => unknown[]
      statement.all = ((...params: unknown[]) => {
        const rows = all(...params)
        reads.push({ source, params, rows: rows.length })
        return rows
      }) as typeof statement.all
      return statement
    }) as typeof db.prepare)

    expect(listActivitySpans(db, { sinceMs: since }).map((s) => s.session)).toEqual(['stale', 'recent', 'warm'])
    expect(reads.map((read) => read.rows)).toEqual([3])
    const plan = (prepare(`EXPLAIN QUERY PLAN ${reads[0]!.source}`).all(...(reads[0]!.params as [])) as Array<{ detail: string }>)
      .map((step) => step.detail)
      .join('\n')
    expect(plan).not.toMatch(/\bSCAN (TABLE )?activity_spans\b/)
    expect(plan).toMatch(/USING INDEX idx_activity_spans_ended\b/)
  })
})

describe('boards', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const rows = [
    { label: 'theme', status: 'done' as const, note: 'both modes' },
    { label: 'stems', status: 'partial' as const },
    { label: 'mobile', status: 'tracked' as const, note: '#29' },
    { label: 'multi', status: 'missing' as const },
    { label: 'legacy', status: 'na' as const },
  ]

  it('upsert creates a board with rows, defaults note to empty', () => {
    const { boardId, rowCount } = upsertBoard(db, { project: 'p', stream: 'main', agent: 'claude-code', title: 'coverage', rows })
    expect(boardId).toBeTruthy()
    expect(rowCount).toBe(5)
    const board = listBoards(db)[0]!
    expect(board.title).toBe('coverage')
    expect(board.status).toBe('active')
    expect(board.rows.map((r) => r.label)).toEqual(['theme', 'stems', 'mobile', 'multi', 'legacy'])
    expect(board.rows[1]!.note).toBe('') // partial had no note
    expect(board.rows[1]!.next_step).toBe('')
    expect(board.rows[0]!.annotation).toBeNull()
  })

  it('upsert is idempotent by (project, title) and reconciles rows by label', () => {
    const first = upsertBoard(db, { project: 'p', stream: 'main', agent: 'claude-code', title: 'coverage', rows })
    const second = upsertBoard(db, {
      project: 'p', stream: 'other', agent: 'claude-code', title: 'coverage',
      rows: [
        { label: 'theme', status: 'done', note: 'still good' }, // updated note
        { label: 'stems', status: 'done' },                     // partial → done
        { label: 'new', status: 'missing' },                    // added
      ],                                                          // 'mobile','multi','legacy' dropped
    })
    expect(second.boardId).toBe(first.boardId)          // same board
    expect(listBoards(db)).toHaveLength(1)
    const board = listBoards(db)[0]!
    expect(board.rows.map((r) => r.label)).toEqual(['theme', 'stems', 'new'])
    expect(board.rows[0]!.note).toBe('still good')
    expect(board.rows[1]!.status).toBe('done')
    expect(board.stream).toBe('other')                  // last writer recorded
  })

  it('upsert preserves a human annotation on a surviving row', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows })
    const themeId = listBoards(db)[0]!.rows.find((r) => r.label === 'theme')!.id
    annotateBoardRow(db, themeId, 'look here')
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'theme', status: 'partial' }] })
    const theme = listBoards(db)[0]!.rows.find((r) => r.label === 'theme')!
    expect(theme.status).toBe('partial')      // agent content updated
    expect(theme.annotation).toBe('look here') // human note preserved
  })

  it('updateBoardRow updates one row, and creates board+row when absent (default status tracked)', () => {
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'fresh', label: 'deploy',
      note: 'pending', next_step: 'Approve the deploy window.',
    })
    const board = listBoards(db)[0]!
    expect(board.title).toBe('fresh')
    expect(board.rows[0]!.status).toBe('tracked') // default for a new row with no status
    expect(board.rows[0]!.note).toBe('pending')
    expect(board.rows[0]!.next_step).toBe('Approve the deploy window.')
    updateBoardRow(db, { project: 'p', stream: '', agent: 'a', title: 'fresh', label: 'deploy', status: 'partial' })
    const after = listBoards(db)[0]!.rows[0]!
    expect(after.status).toBe('partial')
    expect(after.note).toBe('pending') // note untouched when omitted
    expect(after.next_step).toBe('Approve the deploy window.') // next step untouched when omitted
  })

  it('rows carry an optional long-form context, defaulting to empty', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [
      { label: 'x', status: 'partial', context: 'tried A first; blocked on B — see PR #4' },
      { label: 'y', status: 'done' },
    ] })
    const b = listBoards(db)[0]!
    expect(b.rows[0]!.context).toBe('tried A first; blocked on B — see PR #4')
    expect(b.rows[1]!.context).toBe('')
  })

  it('upsert updates context like note, still preserving the human annotation', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing', context: 'v1' }] })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    annotateBoardRow(db, rowId, 'human note')
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'partial', context: 'v2' }] })
    const row = listBoards(db)[0]!.rows[0]!
    expect(row.context).toBe('v2')            // agent-owned, last write wins
    expect(row.annotation).toBe('human note') // human-owned, preserved
  })

  // Issue #42, the read-modify-write hole. Every document prescribes
  // board_get → board_upsert ("re-read the board before updating it",
  // "re-send the whole table"), and MCP reads no longer carry `context` at all —
  // they carry `context_chars`. So the table an agent faithfully re-sends has no
  // `context` field on any row. If an absent field meant DELETE, following the
  // documented flow would wipe every row's backstory. It means KEEP.
  it('a re-upsert that omits context keeps the stored text — omission is not deletion (#42)', () => {
    const backstory = 'tried A first; blocked on B — see PR #4'
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing', note: 'n1', context: backstory }] })
    annotateBoardRow(db, listBoards(db)[0]!.rows[0]!.id, 'human note')
    // exactly what an agent can rebuild from a shaped read: label, status, note — no context
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'partial', note: 'n2' }] })
    const row = listBoards(db)[0]!.rows[0]!
    expect(row.context).toBe(backstory) // survived the round-trip
    expect(row.status).toBe('partial')  // the fields it DID send still won
    expect(row.note).toBe('n2')
    expect(row.annotation).toBe('human note')
  })

  it('an explicit empty context clears it — deliberate erasure is still possible (#42)', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing', context: 'stale backstory' }] })
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing', context: '' }] })
    expect(listBoards(db)[0]!.rows[0]!.context).toBe('')
  })

  it('a re-upsert preserves an omitted next step, while an explicit empty string clears it', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{ label: 'Merge', status: 'blocked', note: 'Reviews complete.', next_step: 'Merge PR #42.' }],
    })
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{ label: 'Merge', status: 'blocked', note: 'Still ready.' }],
    })
    expect(listBoards(db)[0]!.rows[0]!.next_step).toBe('Merge PR #42.')

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{ label: 'Merge', status: 'partial', note: 'No longer waiting.', next_step: '' }],
    })
    expect(listBoards(db)[0]!.rows[0]!.next_step).toBe('')
  })

  it('blocked-row response options round-trip, survive omission, and clear explicitly', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{
        label: 'Merge',
        status: 'blocked',
        note: 'Reviews are complete.',
        next_step: 'Choose whether to merge PR #42.',
        options: [
          { label: 'Merge', detail: 'Start implementation now.', recommended: true },
          { label: 'Hold', detail: 'Keep the branch open.' },
        ],
      }],
    })
    expect(listBoards(db)[0]!.rows[0]!.options).toEqual([
      { label: 'Merge', detail: 'Start implementation now.', recommended: true },
      { label: 'Hold', detail: 'Keep the branch open.' },
    ])

    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{ label: 'Merge', status: 'blocked', note: 'Still ready.' }],
    })
    expect(listBoards(db)[0]!.rows[0]!.options?.map((option) => option.label)).toEqual(['Merge', 'Hold'])

    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'c', label: 'Merge', options: [],
    })
    expect(listBoards(db)[0]!.rows[0]!.options).toBeNull()
  })

  it('re-blocking starts a fresh action contract instead of reusing stale decision options', () => {
    upsertBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'c',
      rows: [{
        label: 'Merge',
        status: 'blocked',
        note: 'Reviews are complete.',
        next_step: 'Choose whether to merge PR #42.',
        options: [{ label: 'Merge', recommended: true }, { label: 'Hold' }],
      }],
    })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'c', label: 'Merge', status: 'partial',
    })
    updateBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'c', label: 'Merge',
      status: 'blocked', note: 'A new credential is required.', next_step: 'Provide the live API key.',
    })
    const row = listBoards(db)[0]!.rows[0]!
    expect(row.next_step).toBe('Provide the live API key.')
    expect(row.options).toBeNull()
  })

  // The row rule is NOT softened by the field rule: a label left out of the
  // table is still gone, annotation and all. That is what makes labels the
  // stable identity agents are told to keep.
  it('a ROW absent from an upsert is still deleted — only the FIELD rule changed (#42)', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [
      { label: 'x', status: 'missing', context: 'keep me' }, { label: 'y', status: 'missing', context: 'drop me' },
    ] })
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing' }] })
    const rows = listBoards(db)[0]!.rows
    expect(rows.map((r) => r.label)).toEqual(['x'])
    expect(rows[0]!.context).toBe('keep me')
  })

  it('updateBoardRow sets context, and leaves it when omitted', () => {
    updateBoardRow(db, { project: 'p', stream: '', agent: 'a', title: 'c', label: 'x', status: 'partial', context: 'long story' })
    expect(listBoards(db)[0]!.rows[0]!.context).toBe('long story')
    updateBoardRow(db, { project: 'p', stream: '', agent: 'a', title: 'c', label: 'x', status: 'missing' })
    const row = listBoards(db)[0]!.rows[0]!
    expect(row.status).toBe('missing')
    expect(row.context).toBe('long story') // untouched when omitted
  })

  it('openDb migrates a pre-context db by adding the column', () => {
    const path = join(scratchDir('inbox-legacy-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE board_rows (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        annotation TEXT,
        position INTEGER NOT NULL,
        UNIQUE(board_id, label)
      );
    `)
    legacy.close()
    const db2 = openDb(path)
    upsertBoard(db2, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'partial', context: 'why' }] })
    expect(listBoards(db2)[0]!.rows[0]!.context).toBe('why')
  })

  it('a board reaching 100% auto-archives; a later agent write reactivates it', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'ship it', rows: [
      { label: 'a', status: 'done' }, { label: 'b', status: 'done' },
    ] })
    expect(listBoards(db)).toHaveLength(0) // complete → straight to archived
    expect(listBoards(db, { status: 'archived' })[0]!.title).toBe('ship it')
    // the flicker case: the agent keeps working — board comes back
    updateBoardRow(db, { project: 'p', stream: '', agent: 'a', title: 'ship it', label: 'c', status: 'tracked' })
    expect(listBoards(db)[0]!.title).toBe('ship it')
    expect(listBoards(db, { status: 'archived' })).toHaveLength(0)
  })

  it('all-na boards do not auto-archive (countable 0 is not complete)', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'n/a only', rows: [{ label: 'x', status: 'na' }] })
    expect(listBoards(db)).toHaveLength(1)
  })

  it('archive hides a board from the default (active) list', () => {
    const { boardId } = upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows })
    archiveBoard(db, boardId)
    expect(listBoards(db)).toHaveLength(0)
    expect(listBoards(db, { status: 'archived' })).toHaveLength(1)
  })

  it('unarchive restores a board to the active list and bumps updated_at', () => {
    const { boardId } = upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows })
    archiveBoard(db, boardId)
    const archived = listBoards(db, { status: 'archived' })[0]!
    unarchiveBoard(db, boardId)
    expect(listBoards(db, { status: 'archived' })).toHaveLength(0)
    const active = listBoards(db)
    expect(active).toHaveLength(1)
    expect(active[0]!.status).toBe('active')
    expect(active[0]!.updated_at >= archived.updated_at).toBe(true)
  })

  it('computeProgress weights done=1, partial=0.5, missing/tracked=0, excludes na', () => {
    const board = (() => { upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows }); return listBoards(db)[0]! })()
    const p = board.progress
    expect(p.total).toBe(5)
    expect(p.na).toBe(1)
    expect(p.countable).toBe(4)                 // 5 - 1 na
    expect(p.done).toBe(1); expect(p.partial).toBe(1); expect(p.missing).toBe(1); expect(p.tracked).toBe(1)
    expect(p.fraction).toBeCloseTo((1 + 0.5) / 4) // 0.375
  })

  it('computeProgress of an empty board is fraction 0, not NaN', () => {
    expect(computeProgress([] as BoardRow[]).fraction).toBe(0)
  })

  it('blocked rows are countable, earn no credit, and are tallied for escalation', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [
      { label: 'shipped', status: 'done' },
      { label: 'needs human call', status: 'blocked', note: 'pick a vendor' },
    ] })
    const p = listBoards(db)[0]!.progress
    expect(p.blocked).toBe(1)
    expect(p.countable).toBe(2)          // blocked is real work, not n/a
    expect(p.fraction).toBeCloseTo(0.5)  // and it earns nothing until unblocked
    expect(listBoards(db)[0]!.rows[1]!.status).toBe('blocked')
  })
})

describe('unseen annotations', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  function seed(): { boardId: string; rowId: string } {
    const { boardId } = upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'missing' }] })
    return { boardId, rowId: listBoards(db)[0]!.rows[0]!.id }
  }

  it('an annotation on a never-read board is unseen and stamped', () => {
    const { rowId } = seed()
    annotateBoardRow(db, rowId, 'look here')
    const row = listBoards(db)[0]!.rows[0]!
    expect(row.annotated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(row.annotation_unseen).toBe(true)
  })

  it('rows without an annotation are never unseen', () => {
    seed()
    expect(listBoards(db)[0]!.rows[0]!.annotation_unseen).toBe(false)
  })

  // issue #37 turned this rule inside out, deliberately. `boards.last_read_at`
  // is BOARD-level: one board_get marked every row's annotation seen, including
  // rows the agent never looked at — and `board_get({})` (no title) did it to
  // every board in the project at once. That is how the wild "merge it" note
  // went quiet a day later with nobody having read it. Unseen is now per-ROW
  // (`board_rows.annotation_seen_at`, the honest model items already had), and
  // last_read_at keeps being written but has no semantic power left.
  it('markBoardRead no longer marks any row annotation seen — only a per-row delivery does', async () => {
    const { boardId, rowId } = seed()
    annotateBoardRow(db, rowId, 'first note')
    await new Promise((r) => setTimeout(r, 5)) // last_read_at will now be strictly LATER than annotated_at
    markBoardRead(db, boardId)
    const board = listBoards(db)[0]!
    expect(board.last_read_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(board.last_read_at! > board.rows[0]!.annotated_at!, 'the old rule would have called this seen').toBe(true)
    expect(board.rows[0]!.annotation_unseen).toBe(true)
    // …and the consequence that actually matters: it is still queued for delivery
    expect(listPendingRows(db, 'p').map((r) => r.annotation)).toEqual(['first note'])

    // the per-row stamp is the only thing that clears it
    markAnnotationDelivered(db, rowId, board.rows[0]!.annotated_at, 'claude-code')
    expect(listBoards(db)[0]!.rows[0]!.annotation_unseen).toBe(false)

    await new Promise((r) => setTimeout(r, 5))
    annotateBoardRow(db, rowId, 'second note') // a re-annotation re-raises it
    expect(listBoards(db)[0]!.rows[0]!.annotation_unseen).toBe(true)
  })

  it('getBoard derives the same unseen flag', () => {
    const { rowId } = seed()
    annotateBoardRow(db, rowId, 'psst')
    expect(getBoard(db, 'p', 'c')!.rows[0]!.annotation_unseen).toBe(true)
  })

  it('openDb migrates legacy tables missing last_read_at/annotated_at', () => {
    const path = join(scratchDir('inbox-legacy2-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(project, title)
      );
      CREATE TABLE board_rows (
        id TEXT PRIMARY KEY, board_id TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '', annotation TEXT,
        position INTEGER NOT NULL, UNIQUE(board_id, label)
      );
    `)
    legacy.close()
    const db2 = openDb(path)
    upsertBoard(db2, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'partial' }] })
    const rowId = listBoards(db2)[0]!.rows[0]!.id
    annotateBoardRow(db2, rowId, 'note')
    expect(listBoards(db2)[0]!.rows[0]!.annotation_unseen).toBe(true)
    markAnnotationDelivered(db2, rowId, listBoards(db2)[0]!.rows[0]!.annotated_at, 'a')
    expect(listBoards(db2)[0]!.rows[0]!.annotation_unseen).toBe(false)
  })
})

// ── issue #37 ────────────────────────────────────────────────────────────────
// Delivery is not acknowledgement. `annotation_seen_at` records ONE fact — this
// text was handed to some agent — and it silences nothing: the row stays blocked
// and on screen until an agent flips its status. That split is what makes it safe
// for pending() to stamp on return: worst case the human sees "delivered to X, no
// status change since", which is the truth, instead of the alarm vanishing.
describe('per-row annotation delivery (#37)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  function seed(rows: { label: string; status: 'blocked' | 'tracked' | 'partial' }[] = [{ label: 'x', status: 'blocked' }], title = 'c', project = 'p') {
    const { boardId } = upsertBoard(db, { project, stream: 's', agent: 'a', title, rows: rows.map((r) => ({ ...r, note: `note ${r.label}` })) })
    return { boardId, board: () => listBoards(db).find((b) => b.title === title && b.project === project)! }
  }

  // ── F1: rows are AT-LEAST-ONCE, exactly like items ────────────────────────
  // The queue used to be gated on the DELIVERY stamp, so the human's note went to
  // exactly ONE poll from ONE session. This repo fans out subagents constantly:
  // a sibling's incidental poll silently ate the answer, the manager that RAISED
  // the row never got it, and the human's screen then read "delivered to
  // claude-code" — the very signal that tells them to stop chasing it. Items
  // never had that hole because listPending is gated on the ACKNOWLEDGEMENT
  // (status='open'), not on reply_seen_at. Rows now match: the gate is the row
  // still being `blocked`, which is precisely the state the human is still
  // looking at, so the agent's queue and the human's screen go quiet on the SAME
  // event — the agent flipping the status.
  it('keeps handing a blocked row over until an agent ACKNOWLEDGES it (the fan-out hole)', () => {
    const { board } = seed([{ label: 'Merge', status: 'blocked' }, { label: 'QA', status: 'partial' }])
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'merge it')

    // a SUBAGENT polls first and is stamped as the one it went to
    const sub = listPendingRows(db, 'p')
    expect(sub.map((r) => r.annotation)).toEqual(['merge it'])
    markAnnotationDelivered(db, rowId, sub[0]!.annotated_at, 'claude-code')

    // …and the MANAGER — the session that actually raised the row — still gets it
    const manager = listPendingRows(db, 'p')
    expect(manager.map((r) => r.annotation), 'a sibling poll must not eat the human’s note').toEqual(['merge it'])

    // the ack — and only the ack — stops it. Not `done`: that would complete the
    // board and archive it, which would end the delivery for a second reason.
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Merge', status: 'partial' })
    expect(listPendingRows(db, 'p')).toEqual([])
  })

  // Re-delivery must be SELF-LABELLING or it is a firehose: an agent polling every
  // few seconds has to be able to tell "new to me" from "I have already been handed
  // this and have not acted yet". The delivery stamp is the discriminator, so it
  // rides in the payload.
  it('a re-delivered row carries the delivery stamp, so a reader can tell it is not fresh news', () => {
    const { board } = seed([{ label: 'Merge', status: 'blocked' }])
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'merge it')

    const first = listPendingRows(db, 'p')[0]!
    expect(first.annotation_seen_at, 'nobody has been handed it yet').toBeNull()
    expect(first.annotation_seen_by).toBeNull()
    markAnnotationDelivered(db, rowId, first.annotated_at, 'claude-code')

    const again = listPendingRows(db, 'p')[0]!
    expect(again.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(again.annotation_seen_by).toBe('claude-code')
  })

  // The human's chip reads "delivered to X 3h ago". That AGE is the evidence that
  // an agent has had the answer for three hours and done nothing — so a second
  // delivery must not refresh it, or the chip would read "delivered moments ago"
  // forever and hide exactly the failure it exists to show.
  it('a second delivery never re-dates or re-attributes the first one', async () => {
    const { board } = seed([{ label: 'Merge', status: 'blocked' }])
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'merge it')
    const stamped = board().rows[0]!.annotated_at
    markAnnotationDelivered(db, rowId, stamped, 'claude-code')
    const first = board().rows[0]!.annotation_seen_at

    await new Promise((r) => setTimeout(r, 5))
    markAnnotationDelivered(db, rowId, stamped, 'codex')
    expect(board().rows[0]!.annotation_seen_at, 'the delivered chip must keep ageing').toBe(first)
    expect(board().rows[0]!.annotation_seen_by).toBe('claude-code')
  })

  // The other half of the rule, and the reason it is not simply "always
  // re-deliver": a row that is NOT blocked has nothing to acknowledge — the note
  // is an aside, not an answer — so it is handed over once and then stays put.
  it('a note on a row that is not blocked is handed over exactly once', () => {
    const { board } = seed([{ label: 'x', status: 'tracked' }])
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'fyi, this one moved')
    const first = listPendingRows(db, 'p')
    expect(first.map((r) => r.annotation)).toEqual(['fyi, this one moved'])
    markAnnotationDelivered(db, rowId, first[0]!.annotated_at, 'claude-code')
    expect(listPendingRows(db, 'p')).toEqual([])
  })

  it('stamps the FIRST delivery only, recording WHO it went to', () => {
    const { board } = seed()
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'merge it')
    let row = board().rows[0]!
    expect(row.annotation_seen_at).toBeNull()
    expect(row.annotation_seen_by).toBeNull()

    expect(markAnnotationDelivered(db, rowId, row.annotated_at, 'claude-code')).toBe(true)
    row = board().rows[0]!
    expect(row.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(row.annotation_seen_by).toBe('claude-code')

    // A second reader is NORMAL now that a blocked row is at-least-once, so the
    // return value cannot mean "you were first" — it means only "the text you
    // read is still the text that is there". It says true, and the attribution
    // of the FIRST delivery is what survives.
    expect(markAnnotationDelivered(db, rowId, row.annotated_at, 'codex')).toBe(true)
    expect(board().rows[0]!.annotation_seen_by).toBe('claude-code')
  })

  it('re-annotating resets delivery in the SAME statement that writes the text', async () => {
    const { board } = seed()
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'wait for CI')
    markAnnotationDelivered(db, rowId, board().rows[0]!.annotated_at, 'claude-code')
    await new Promise((r) => setTimeout(r, 5))
    annotateBoardRow(db, rowId, 'merge it')
    const row = board().rows[0]!
    expect(row.annotation).toBe('merge it')
    expect(row.annotation_seen_at, 'a delivered stamp must never be inherited by newer text').toBeNull()
    expect(row.annotation_seen_by).toBeNull()
    expect(listPendingRows(db, 'p').map((r) => r.annotation)).toEqual(['merge it'])
  })

  it('delivering one row does not mark another row seen', () => {
    const { board } = seed([{ label: 'x', status: 'blocked' }, { label: 'y', status: 'blocked' }])
    const [rx, ry] = [board().rows[0]!, board().rows[1]!]
    annotateBoardRow(db, rx.id, 'do x')
    annotateBoardRow(db, ry.id, 'do y')
    markAnnotationDelivered(db, rx.id, board().rows[0]!.annotated_at, 'claude-code')
    expect(board().rows[0]!.annotation_unseen).toBe(false)
    expect(board().rows[1]!.annotation_unseen, 'reading one row must not consume the other').toBe(true)
    // Both are still queued — they are both still blocked, i.e. unacknowledged —
    // but the per-row stamps stay independent, and the queue SHOWS that: the one
    // that was delivered says so, the one that was not says nothing.
    const queued = new Map(listPendingRows(db, 'p').map((r) => [r.label, r.annotation_seen_by]))
    expect([...queued.keys()]).toEqual(['x', 'y'])
    expect(queued.get('x')).toBe('claude-code')
    expect(queued.get('y'), 'a delivery must not attribute a row nobody read').toBeNull()
  })

  // ── the T1–T4 interleaving, FORCED with two real connections ──────────────
  // T1 viewer annotates · T2 MCP SELECTs · T3 the human changes their mind ·
  // T4 MCP stamps. An unconditional stamp at T4 marks 'merge it' delivered to
  // nobody and no future poll ever returns it — the exact shape of the bug
  // replyItem's `AND reply_seen_at IS NULL` guard fixed for items.
  it('the delivery stamp refuses an annotation the human replaced under the reader', async () => {
    const path = join(scratchDir('inbox-row-race-'), 'inbox.db')
    const mcp = openDb(path)                        // the MCP server's process
    const viewer = new Database(path)               // the viewer's own process
    viewer.pragma('journal_mode = WAL')
    viewer.pragma('busy_timeout = 5000')

    upsertBoard(mcp, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Merge', status: 'blocked' }] })
    const rowId = listBoards(mcp)[0]!.rows[0]!.id
    annotateBoardRow(viewer, rowId, 'wait for CI')                 // T1
    const read = listPendingRows(mcp, 'p')[0]!              // T2
    expect(read.annotation).toBe('wait for CI')
    await new Promise((r) => setTimeout(r, 5))
    annotateBoardRow(viewer, rowId, 'merge it')                    // T3
    expect(markAnnotationDelivered(mcp, rowId, read.annotated_at, 'claude-code')).toBe(false) // T4

    const row = listBoards(mcp)[0]!.rows[0]!
    expect(row.annotation).toBe('merge it')
    expect(row.annotation_seen_at, 'the newest instruction must stay undelivered').toBeNull()
    expect(listPendingRows(mcp, 'p').map((r) => r.annotation)).toEqual(['merge it'])
    viewer.close()
    mcp.close()
  })

  it('listPendingRows is scoped to the project and to ACTIVE boards only', () => {
    const a = seed([{ label: 'x', status: 'blocked' }], 'mine', 'p')
    const other = seed([{ label: 'x', status: 'blocked' }], 'theirs', 'q')
    const gone = seed([{ label: 'x', status: 'blocked' }], 'archived', 'p')
    annotateBoardRow(db, a.board().rows[0]!.id, 'for p')
    annotateBoardRow(db, other.board().rows[0]!.id, 'for q')
    annotateBoardRow(db, gone.board().rows[0]!.id, 'for nobody')
    archiveBoard(db, gone.boardId)

    expect(listPendingRows(db, 'p').map((r) => r.annotation)).toEqual(['for p'])
    expect(listPendingRows(db, 'q').map((r) => r.annotation)).toEqual(['for q'])
    // an archived board is out of board_get too — one rule, not two
    expect(getBoard(db, 'p', 'archived')).toBeUndefined()
  })

  it('carries everything an agent needs to act without a second call', () => {
    const { boardId, board } = seed([{ label: 'Merge', status: 'blocked' }])
    annotateBoardRow(db, board().rows[0]!.id, 'merge it')
    const [row] = listPendingRows(db, 'p')
    expect(row).toMatchObject({
      board_id: boardId, board_title: 'c', project: 'p', stream: 's', agent: 'a',
      row_id: board().rows[0]!.id, label: 'Merge', status: 'blocked', note: 'note Merge', annotation: 'merge it',
    })
  })

  it('preserves multiline structure in pending board annotations', () => {
    const { board } = seed([{ label: 'Merge', status: 'blocked' }])
    const annotation = 'Proceed with safeguards:\n\n- keep rollback ready\n- pause on errors'
    annotateBoardRow(db, board().rows[0]!.id, annotation)

    expect(board().rows[0]!.annotation).toBe(annotation)
    expect(listPendingRows(db, 'p')[0]!.annotation).toBe(annotation)
  })

  it('an empty annotation is not pending work', () => {
    const { board } = seed()
    annotateBoardRow(db, board().rows[0]!.id, '')
    expect(listPendingRows(db, 'p')).toEqual([])
    expect(board().rows[0]!.annotation_unseen).toBe(false)
  })

  // upsertBoard's contract (docs/architecture/delivery-and-responses.md): the human's per-row notes are sacred and
  // survive a full re-upsert. #37 adds two more columns that must survive with them
  // — a re-upsert that reset the stamp would re-attribute the note to whoever
  // polled next and reset the "delivered 3h ago" age the human reads as evidence.
  it('upsertBoard clobbers neither the annotation nor its delivery state', () => {
    const { board } = seed([{ label: 'Merge', status: 'blocked' }])
    const rowId = board().rows[0]!.id
    annotateBoardRow(db, rowId, 'merge it')
    markAnnotationDelivered(db, rowId, board().rows[0]!.annotated_at, 'claude-code')
    const before = board().rows[0]!

    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Merge', status: 'blocked', note: 'still stuck' }] })
    const after = board().rows[0]!
    expect(after.note).toBe('still stuck')
    expect(after.annotation).toBe('merge it')
    expect(after.annotated_at).toBe(before.annotated_at)
    expect(after.annotation_seen_at).toBe(before.annotation_seen_at)
    expect(after.annotation_seen_by).toBe('claude-code')
    // It is still queued — an agent re-upserting the board while leaving the row
    // blocked has not acknowledged anything — but it is queued as an ALREADY
    // DELIVERED row, carrying the original stamp rather than reading as new.
    expect(listPendingRows(db, 'p').map((r) => r.annotation_seen_at)).toEqual([before.annotation_seen_at])

    // …and that surviving stamp is load-bearing: the moment the same upsert
    // acknowledges the row, the stamp is what keeps it from being re-delivered.
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Merge', status: 'partial', note: 'merging' }] })
    expect(listPendingRows(db, 'p'), 'an acknowledged row must not re-deliver').toEqual([])
  })

  // The backfill is the whole risk of this change. Without it every existing
  // annotation reads as undelivered on first open — the human's whole board
  // history lights up as "awaiting pickup" — and every already-read aside on a
  // non-blocked row is handed to a live agent that will act on it.
  //
  // What it no longer buys, since rows became at-least-once: a backfilled-as-seen
  // row that is STILL BLOCKED is delivered again, because a blocked row is by
  // definition unacknowledged. That is right, not a leak — such a row is also
  // still sitting in the human's Needs-you list right now. (There is exactly one
  // in the live DB: an unmerged "merge it".)
  it('openDb backfills annotation_seen_at from the OLD board-level rule, all four cases', () => {
    const path = join(scratchDir('inbox-seenat-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        last_read_at TEXT, UNIQUE(project, title)
      );
      CREATE TABLE board_rows (
        id TEXT PRIMARY KEY, board_id TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '', annotation TEXT,
        annotated_at TEXT, position INTEGER NOT NULL, UNIQUE(board_id, label)
      );
      -- board 'read' was read at T2; board 'never' was never read at all
      INSERT INTO boards VALUES ('b-read','p','','a','read','active','T0','T0','2026-07-02T00:00:00.000Z');
      INSERT INTO boards VALUES ('b-never','p','','a','never','active','T0','T0',NULL);
      -- 1 · annotated BEFORE the read → was SEEN. Deliberately NOT blocked: this
      --     is the row that proves the backfill still keeps an old, already-read
      --     aside away from a live agent.
      INSERT INTO board_rows VALUES ('r-seen','b-read','seen','tracked','','','old note','2026-07-01T00:00:00.000Z',0);
      -- 2 · annotated AFTER the read → was UNSEEN
      INSERT INTO board_rows VALUES ('r-after','b-read','after','blocked','','','new note','2026-07-03T00:00:00.000Z',1);
      -- 3 · pre-annotated_at legacy row on a read board → was SEEN (the NULL branch of withUnseen)
      INSERT INTO board_rows VALUES ('r-null','b-read','nullstamp','blocked','','','do this next',NULL,2);
      -- 4 · no annotation at all → nothing to see
      INSERT INTO board_rows VALUES ('r-none','b-read','none','blocked','','',NULL,NULL,3);
      -- 5 · annotated on a board nobody ever read → was UNSEEN
      INSERT INTO board_rows VALUES ('r-unread','b-never','unread','blocked','','','sure make the PR','2026-07-01T00:00:00.000Z',0);
    `)
    legacy.close()

    const db2 = openDb(path)
    const byId = new Map(listBoards(db2).flatMap((b) => b.rows.map((r) => [r.id, r] as const)))
    // previously SEEN → an honest stamp equal to the board's last_read_at
    expect(byId.get('r-seen')!.annotation_seen_at).toBe('2026-07-02T00:00:00.000Z')
    expect(byId.get('r-null')!.annotation_seen_at).toBe('2026-07-02T00:00:00.000Z')
    // previously UNSEEN → still undelivered
    expect(byId.get('r-after')!.annotation_seen_at).toBeNull()
    expect(byId.get('r-unread')!.annotation_seen_at).toBeNull()
    expect(byId.get('r-none')!.annotation_seen_at).toBeNull()
    // and the derived flag lands exactly where the OLD rule put it
    expect([...byId.values()].filter((r) => r.annotation_unseen).map((r) => r.label).sort()).toEqual(['after', 'unread'])
    // The first poll gets the two genuinely-unread notes PLUS the backfilled-seen
    // row that is still blocked — and NOT 'old note', the already-read aside on a
    // non-blocked row, which is what the backfill is still there to hold back.
    expect(listPendingRows(db2, 'p').map((r) => r.annotation).sort())
      .toEqual(['do this next', 'new note', 'sure make the PR'])

    // …and the legacy NULL annotated_at is still STAMPABLE: the version pin
    // compares with `IS`, not `=`, or that row could never earn a "delivered to"
    // attribution and the human's chip would read "awaiting pickup" forever.
    annotateBoardRowLegacyNull(db2)
    const legacyRow = listPendingRows(db2, 'p').find((r) => r.row_id === 'r-null')!
    expect(legacyRow.annotated_at).toBeNull()
    expect(markAnnotationDelivered(db2, 'r-null', null, 'claude-code')).toBe(true)
    const stamped = listBoards(db2).flatMap((b) => b.rows).find((r) => r.id === 'r-null')!
    expect(stamped.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(stamped.annotation_seen_by).toBe('claude-code')
    db2.close()
  })
})

// ── issue #36: the human's "I did my part" mark ─────────────────────────────
//
// Every blocked row in the wild was a TASK, not a question, and the viewer only
// offered a text box. `handled_at` is the missing lever. It mirrors `annotation`
// deliberately: sacred against upsertBoard, delivered through the same queue,
// reset by a NEW ask.
describe('row handled mark (#36)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  function seed(rows: { label: string; status: RowStatus }[] = [{ label: 'Paddle', status: 'blocked' }]) {
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: rows.map((r) => ({ ...r, note: `note ${r.label}` })) })
    return { board: () => listBoards(db).find((b) => b.title === 'c')!, rowId: (label = rows[0]!.label) => listBoards(db).find((b) => b.title === 'c')!.rows.find((r) => r.label === label)!.id }
  }

  it('marking stamps handled_at and leaves it undelivered', () => {
    const { board, rowId } = seed()
    expect(markRowHandled(db, rowId())).toBe(true)
    const row = board().rows[0]!
    expect(row.handled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(row.handled_seen_at).toBeNull()
    expect(row.handled_seen_by).toBeNull()
  })

  it('marking a row id that does not exist reports failure rather than silently succeeding', () => {
    seed()
    expect(markRowHandled(db, 'no-such-row')).toBe(false)
  })

  // THE invariant. The prescribed agent flow is board_get → board_upsert with the
  // whole table, so a re-send that dropped the mark would erase the human's action
  // on every routine refresh — #42's omitted-field-means-delete bug in a new hat.
  it('a full re-upsert that leaves the row blocked keeps the mark and its delivery state', () => {
    const { board, rowId } = seed()
    const id = rowId()
    markRowHandled(db, id)
    markHandledDelivered(db, id, board().rows[0]!.handled_at, 'claude-code')
    const before = board().rows[0]!

    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Paddle', status: 'blocked', note: 'still waiting on you' }] })
    const after = board().rows[0]!
    expect(after.note, 'the agent-owned field it DID send still wins').toBe('still waiting on you')
    expect(after.handled_at).toBe(before.handled_at)
    expect(after.handled_seen_at).toBe(before.handled_seen_at)
    expect(after.handled_seen_by).toBe('claude-code')
  })

  it('board_row leaving the row blocked keeps the mark too', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    const before = board().rows[0]!.handled_at
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Paddle', status: 'blocked', note: 'nudge' })
    expect(board().rows[0]!.handled_at).toBe(before)
  })

  it('a write that touches only note/context keeps the mark', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    const before = board().rows[0]!.handled_at
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Paddle', note: 'ping', context: 'why' })
    expect(board().rows[0]!.handled_at).toBe(before)
  })

  // The other half of the rule: acknowledging and then asking AGAIN is a new ask,
  // so it starts from nothing — the mark must not vouch for the second request.
  it('board_row acknowledging and then re-blocking clears the mark', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Paddle', status: 'partial' })
    expect(board().rows[0]!.handled_at, 'the ack alone does not need to clear it').not.toBeNull()
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Paddle', status: 'blocked', note: 'now the LIVE key please' })
    const row = board().rows[0]!
    expect(row.handled_at).toBeNull()
    expect(row.handled_seen_at).toBeNull()
    expect(row.handled_seen_by).toBeNull()
  })

  it('board_upsert acknowledging and then re-blocking clears the mark too', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'claude-code')
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Paddle', status: 'partial' }] })
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [{ label: 'Paddle', status: 'blocked', note: 'now the LIVE key please' }] })
    const row = board().rows[0]!
    expect(row.handled_at).toBeNull()
    expect(row.handled_seen_by).toBeNull()
  })

  it('re-blocking one row leaves another row’s mark alone', () => {
    const { board, rowId } = seed([{ label: 'Paddle', status: 'blocked' }, { label: 'Notion', status: 'blocked' }])
    markRowHandled(db, rowId('Paddle'))
    markRowHandled(db, rowId('Notion'))
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [
      { label: 'Paddle', status: 'partial' }, { label: 'Notion', status: 'blocked' },
    ] })
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'c', rows: [
      { label: 'Paddle', status: 'blocked' }, { label: 'Notion', status: 'blocked' },
    ] })
    expect(board().rows.find((r) => r.label === 'Paddle')!.handled_at).toBeNull()
    expect(board().rows.find((r) => r.label === 'Notion')!.handled_at).not.toBeNull()
  })

  it('the annotation and the mark are independent — neither write clears the other', () => {
    const { board, rowId } = seed()
    const id = rowId()
    annotateBoardRow(db, id, 'account is live, id 4471')
    markRowHandled(db, id)
    expect(board().rows[0]!.annotation).toBe('account is live, id 4471')
    annotateBoardRow(db, id, 'actually id 4472')
    expect(board().rows[0]!.handled_at).not.toBeNull()
  })

  // The undo. It may only work while the mark is still the human's own business:
  // once an agent has been handed it, un-marking cannot un-tell them.
  it('clearing an undelivered mark succeeds and wipes all three columns', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    expect(clearRowHandled(db, rowId())).toBe(true)
    const row = board().rows[0]!
    expect(row.handled_at).toBeNull()
    expect(row.handled_seen_at).toBeNull()
    expect(row.handled_seen_by).toBeNull()
  })

  it('clearing is refused once an agent has been handed the mark, and the mark survives the refusal', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'claude-code')
    expect(clearRowHandled(db, rowId())).toBe(false)
    expect(board().rows[0]!.handled_at, 'a refused clear must not half-apply').not.toBeNull()
    expect(board().rows[0]!.handled_seen_by).toBe('claude-code')
  })

  it('clearing an already-clear row reports success — a repeat must not read as a pickup', () => {
    const { rowId } = seed()
    expect(clearRowHandled(db, rowId())).toBe(true)
    expect(clearRowHandled(db, rowId())).toBe(true)
  })

  // markAnnotationDelivered's contract, for the mark: COALESCE so the FIRST
  // delivery's age is what the human reads, and a version pin so a re-mark made
  // between an agent's read and its stamp is not marked delivered.
  it('delivery stamps once and never moves, so the age stays evidence', async () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    expect(markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'claude-code')).toBe(true)
    const first = board().rows[0]!.handled_seen_at
    await new Promise((r) => setTimeout(r, 5))
    expect(markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'codex')).toBe(true)
    expect(board().rows[0]!.handled_seen_at).toBe(first)
    expect(board().rows[0]!.handled_seen_by).toBe('claude-code')
  })

  it('marking again after a delivery puts the row back to undelivered', async () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'claude-code')
    await new Promise((r) => setTimeout(r, 5))
    markRowHandled(db, rowId())
    expect(board().rows[0]!.handled_seen_at).toBeNull()
    expect(board().rows[0]!.handled_seen_by).toBeNull()
  })

  it('a re-mark under a reader’s feet is refused and stays undelivered', async () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    const read = board().rows[0]!.handled_at            // what the agent read
    await new Promise((r) => setTimeout(r, 5))
    markRowHandled(db, rowId())                         // the human re-marks
    expect(markHandledDelivered(db, rowId(), read, 'claude-code')).toBe(false)
    expect(board().rows[0]!.handled_seen_at).toBeNull()
  })

  it('a row carrying no mark cannot be stamped delivered', () => {
    const { board, rowId } = seed()
    expect(markHandledDelivered(db, rowId(), null, 'claude-code')).toBe(false)
    expect(board().rows[0]!.handled_seen_at).toBeNull()
  })

  // #36 requirement 4: a mark the agent cannot see is the same dead end the issue
  // is about. It rides the SAME queue as annotations, under the same rules.
  it('listPendingRows delivers a row whose only human input is the mark', () => {
    const { board, rowId } = seed()
    markRowHandled(db, rowId())
    const [queued] = listPendingRows(db, 'p')
    expect(queued).toMatchObject({ label: 'Paddle', status: 'blocked', annotation: null })
    expect(queued!.handled_at).toBe(board().rows[0]!.handled_at)
    expect(queued!.handled_seen_at).toBeNull()
  })

  it('a marked blocked row keeps being delivered until the agent flips the status', () => {
    const { board, rowId } = seed([{ label: 'Paddle', status: 'blocked' }, { label: 'QA', status: 'partial' }])
    markRowHandled(db, rowId('Paddle'))
    markHandledDelivered(db, rowId('Paddle'), board().rows[0]!.handled_at, 'claude-code')
    expect(listPendingRows(db, 'p').map((r) => r.label), 'delivery is not acknowledgement').toEqual(['Paddle'])
    updateBoardRow(db, { project: 'p', stream: 's', agent: 'a', title: 'c', label: 'Paddle', status: 'partial' })
    expect(listPendingRows(db, 'p')).toEqual([])
  })

  it('an undelivered mark on a NON-blocked row is delivered once, then stays put', () => {
    const { board, rowId } = seed([{ label: 'Paddle', status: 'partial' }])
    markRowHandled(db, rowId())
    expect(listPendingRows(db, 'p').map((r) => r.label)).toEqual(['Paddle'])
    markHandledDelivered(db, rowId(), board().rows[0]!.handled_at, 'claude-code')
    expect(listPendingRows(db, 'p')).toEqual([])
  })

  it('a row whose annotation is delivered but whose mark is not is still queued', () => {
    const { board, rowId } = seed([{ label: 'Paddle', status: 'partial' }])
    annotateBoardRow(db, rowId(), 'see the note')
    markAnnotationDelivered(db, rowId(), board().rows[0]!.annotated_at, 'claude-code')
    expect(listPendingRows(db, 'p'), 'the annotation alone would have gone quiet here').toEqual([])
    markRowHandled(db, rowId())
    expect(listPendingRows(db, 'p').map((r) => r.label)).toEqual(['Paddle'])
  })

  it('a row with neither an annotation nor a mark is not queued', () => {
    seed()
    expect(listPendingRows(db, 'p')).toEqual([])
  })

  it('openDb adds the three columns to a board_rows table that predates them', () => {
    const path = join(scratchDir('inbox-handled-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(project, title)
      );
      CREATE TABLE board_rows (
        id TEXT PRIMARY KEY, board_id TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '', annotation TEXT,
        position INTEGER NOT NULL, UNIQUE(board_id, label)
      );
    `)
    legacy.close()
    const db2 = openDb(path)
    upsertBoard(db2, { project: 'p', stream: '', agent: 'a', title: 'c', rows: [{ label: 'x', status: 'blocked' }] })
    const id = listBoards(db2)[0]!.rows[0]!.id
    expect(listBoards(db2)[0]!.rows[0]!.handled_at, 'a legacy row starts unmarked, not undefined').toBeNull()
    expect(markRowHandled(db2, id)).toBe(true)
    expect(listBoards(db2)[0]!.rows[0]!.handled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    db2.close()
  })
})

// Put the legacy row (annotated_at NULL) back into the undelivered state without
// touching its NULL stamp — annotateBoardRow would write one. Raw SQL is allowed
// HERE, in a test constructing a shape production can no longer produce; store.ts
// remains the only door for production code.
function annotateBoardRowLegacyNull(db: Database.Database): void {
  db.prepare(`UPDATE board_rows SET annotation_seen_at = NULL, annotation_seen_by = NULL WHERE id = 'r-null'`).run()
}

describe('getBoard (agent read)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('returns one board with rows + progress, scoped by project+title', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [
      { label: 'x', status: 'done' }, { label: 'y', status: 'partial' },
    ] })
    upsertBoard(db, { project: 'other', stream: '', agent: 'a', title: 'cov', rows: [{ label: 'z', status: 'missing' }] })
    const b = getBoard(db, 'p', 'cov')!
    expect(b.title).toBe('cov')
    expect(b.rows.map((r) => r.label)).toEqual(['x', 'y'])   // project-scoped, not 'other's row
    expect(b.progress.fraction).toBeCloseTo((1 + 0.5) / 2)
  })

  it('surfaces a human annotation and the row context to the reader', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [{ label: 'x', status: 'missing', context: 'backstory' }] })
    const rowId = getBoard(db, 'p', 'cov')!.rows[0]!.id
    annotateBoardRow(db, rowId, 'do this next')
    const row = getBoard(db, 'p', 'cov')!.rows[0]!
    expect(row.annotation).toBe('do this next')
    expect(row.context).toBe('backstory')
  })

  it('returns undefined for a missing or archived board', () => {
    expect(getBoard(db, 'p', 'nope')).toBeUndefined()
    const { boardId } = upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [{ label: 'x', status: 'done' }] })
    archiveBoard(db, boardId)
    expect(getBoard(db, 'p', 'cov')).toBeUndefined()
  })
})

// Issue #159 — the titled MCP board tools need a board WHATEVER its status
// (board_get hands back an archived board's CAS revisions; board_upsert and
// board_row demand board_version before a write reactivates it). They used to
// find one by loading every archived board in every project.
describe('getBoardByTitle (titled agent read, any status — issue #159)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('returns an active board exactly as getBoard does', () => {
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [
      { label: 'x', status: 'done' }, { label: 'y', status: 'partial' },
    ] })
    expect(getBoardByTitle(db, 'p', 'cov')).toEqual(getBoard(db, 'p', 'cov'))
  })

  it('returns an archived board with its rows and progress, while getBoard stays active-only', () => {
    const { boardId } = upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [
      { label: 'x', status: 'partial' }, { label: 'y', status: 'missing' },
    ] })
    archiveBoard(db, boardId)
    const archived = getBoardByTitle(db, 'p', 'cov')!
    expect(archived).toMatchObject({ id: boardId, status: 'archived', revision: 2 })
    expect(archived.rows.map((r) => r.label)).toEqual(['x', 'y'])
    expect(archived.progress.fraction).toBeCloseTo(0.5 / 2)
    // the same snapshot the old all-archived-boards scan produced
    expect(archived).toEqual(listBoards(db, { status: 'archived' })[0])
    expect(getBoard(db, 'p', 'cov')).toBeUndefined()
  })

  it('is scoped by project and title: a missing title, or the same title in another project, is undefined', () => {
    upsertBoard(db, { project: 'other', stream: '', agent: 'a', title: 'cov', rows: [{ label: 'z', status: 'missing' }] })
    expect(getBoardByTitle(db, 'p', 'cov')).toBeUndefined()
    expect(getBoardByTitle(db, 'other', 'nope')).toBeUndefined()
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'cov', rows: [{ label: 'x', status: 'done' }] })
    expect(getBoardByTitle(db, 'p', 'cov')).toMatchObject({ project: 'p', status: 'archived' })
    expect(getBoardByTitle(db, 'p', 'cov')!.rows.map((r) => r.label)).toEqual(['x'])
    expect(getBoardByTitle(db, 'other', 'cov')!.rows.map((r) => r.label)).toEqual(['z'])
  })
})

describe('item session (liveness)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('items record the asking session; absent session is null', () => {
    const asked = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'which db?', session: 'sess-42' })
    const anon = insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'no session' })
    const items = listItems(db)
    expect(items.find((i) => i.id === asked)!.session).toBe('sess-42')
    expect(items.find((i) => i.id === anon)!.session).toBeNull()
  })

  it('listPending surfaces the session on open questions', () => {
    insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q', session: 'sess-7' })
    expect(listPending(db, 'p')[0]!.session).toBe('sess-7')
  })

  it('openDb migrates a legacy items table missing the session column', () => {
    const path = join(scratchDir('inbox-legacy4-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT
      );
    `)
    legacy.close()
    const db2 = openDb(path)
    insertItem(db2, { project: 'p', stream: '', agent: 'a', kind: 'question', title: 'q', session: 'sess-legacy' })
    expect(listItems(db2)[0]!.session).toBe('sess-legacy')
  })
})

// ── issue #32: close / reopen a project ──────────────────────────────────────
// Closure is PRESENTATION state, stored sparsely (one row per project the human
// actually closed). Reopen is DERIVED, never written: a project stops being
// closed the moment new CONTENT is created in it. That keeps insertItem
// byte-identical — the fail-open flag path gains no new write and no new failure
// mode — and makes the reopen atomic with the very insert that raises the
// question.
//
// Timestamp note: created_at/closed_at are ISO-8601 UTC strings with millisecond
// resolution and the predicate is strict `>`. Any test that CLOSES and then
// writes must sleep ≥2ms between the two, or both stamps can land in the same
// millisecond and the write will not read as "after". Tests that write and THEN
// close need no sleep — equal stamps correctly leave the project closed.
//
// Those sleeps AVOID the tie; the frozen-clock test below PINS it, in both
// directions, so the choice of `>` over `>=` is a decision on the record rather
// than an accident of wall-clock timing. (Executed: `>=` breaks the very first
// test in this block — insert, then close in the same millisecond, and the
// project never closes at all.)
describe('project close / reopen (issue #32)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const tick = () => new Promise((r) => setTimeout(r, 5))

  it('closeProject closes a project and closedProjects reports it', () => {
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'q' })
    closeProject(db, 'dead')
    expect(closedProjects(db)).toEqual(['dead'])
  })

  it('reopenProject clears the closure', () => {
    closeProject(db, 'dead')
    reopenProject(db, 'dead')
    expect(closedProjects(db)).toEqual([])
    expect(listClosedProjects(db)).toEqual([])
  })

  it('a new item created after closed_at implicitly reopens the project', async () => {
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'old' })
    closeProject(db, 'dead')
    expect(closedProjects(db)).toEqual(['dead'])
    await tick()
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'new' })
    expect(closedProjects(db)).toEqual([])
  })

  it('an item created BEFORE closed_at leaves the project closed', async () => {
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'old' })
    await tick()
    closeProject(db, 'dead')
    expect(closedProjects(db)).toEqual(['dead'])
  })

  it('a NEW board created after closed_at implicitly reopens the project', async () => {
    closeProject(db, 'dead')
    await tick()
    upsertBoard(db, { project: 'dead', stream: '', agent: 'a', title: 'rollout', rows: [{ label: 'x', status: 'tracked' }] })
    expect(closedProjects(db)).toEqual([])
  })

  it('a board merely re-upserted after closed_at does NOT reopen it (updated_at moves, created_at does not)', async () => {
    upsertBoard(db, { project: 'dead', stream: '', agent: 'a', title: 'rollout', rows: [{ label: 'x', status: 'tracked' }] })
    await tick()
    closeProject(db, 'dead')
    await tick()
    upsertBoard(db, { project: 'dead', stream: '', agent: 'a', title: 'rollout', rows: [{ label: 'x', status: 'done' }] })
    expect(closedProjects(db)).toEqual(['dead'])
  })

  it('a live session in a closed project does NOT reopen it — presence is not attention', async () => {
    closeProject(db, 'dead')
    await tick()
    upsertActivity(db, { session: 's1', project: 'dead', stream: '', agent: 'a', doing: 'poking around' })
    expect(closedProjects(db)).toEqual(['dead'])
  })

  it('closing again after an implicit reopen re-closes it', async () => {
    closeProject(db, 'dead')
    await tick()
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'new' })
    expect(closedProjects(db)).toEqual([])
    await tick()
    closeProject(db, 'dead')
    expect(closedProjects(db)).toEqual(['dead'])
  })

  // The 1ms boundary, pinned rather than left to the wall clock. Ties resolve in
  // favour of the human's explicit act: `>=` would mean an agent writing in the
  // very millisecond of the click makes the × visibly do nothing, and repeat on
  // every retry while that agent keeps writing. `>` costs one missed un-close,
  // which the next write (any later millisecond) undoes on its own.
  it('an item created in the SAME millisecond as the close leaves it closed; one millisecond later reopens it', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-26T12:00:00.000Z'))
      closeProject(db, 'dead')
      insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'same tick' })
      // the stamps really are byte-identical — otherwise this asserts nothing
      expect(listItems(db)[0]!.created_at).toBe(listClosedProjects(db)[0]!.closed_at)
      expect(closedProjects(db)).toEqual(['dead'])
      vi.advanceTimersByTime(1)
      insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'one ms later' })
      expect(closedProjects(db)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('closeProject is idempotent — one row per project, never a duplicate', () => {
    closeProject(db, 'dead')
    closeProject(db, 'dead')
    expect(listClosedProjects(db)).toHaveLength(1)
    expect(closedProjects(db)).toEqual(['dead'])
  })

  it('closing deletes nothing — items and boards survive intact', () => {
    insertItem(db, { project: 'dead', stream: '', agent: 'a', kind: 'question', title: 'still here' })
    upsertBoard(db, { project: 'dead', stream: '', agent: 'a', title: 'board', rows: [{ label: 'x', status: 'tracked' }] })
    const itemsBefore = listItems(db)
    const boardsBefore = listBoards(db)
    closeProject(db, 'dead')
    expect(listItems(db)).toHaveLength(itemsBefore.length)
    expect(listBoards(db)).toHaveLength(boardsBefore.length)
    expect(listItems(db)[0]!.title).toBe('still here')
    expect(listBoards(db)[0]!.rows[0]!.label).toBe('x')
  })

  it('closedProjects is sorted and scopes per project — closing one leaves the others open', () => {
    closeProject(db, 'zed')
    closeProject(db, 'alpha')
    expect(closedProjects(db)).toEqual(['alpha', 'zed'])
    insertItem(db, { project: 'live', stream: '', agent: 'a', kind: 'question', title: 'q' })
    expect(closedProjects(db)).toEqual(['alpha', 'zed'])
  })

  it('listClosedProjects returns the raw rows, newest closure first, including implicitly-reopened ones', async () => {
    closeProject(db, 'alpha')
    await tick()
    closeProject(db, 'zed')
    await tick()
    insertItem(db, { project: 'alpha', stream: '', agent: 'a', kind: 'question', title: 'back' })
    expect(listClosedProjects(db).map((c) => c.project)).toEqual(['zed', 'alpha'])
    // …which is exactly why a consumer that wants the EFFECTIVE set must use
    // closedProjects(), not this raw list
    expect(closedProjects(db)).toEqual(['zed'])
    expect(listClosedProjects(db)[0]!.closed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})

// ── issue #30: source links ──────────────────────────────────────────────────
// items/boards carry the LOCALLY inferred link identity (repo + issue_ref);
// source_links caches the live PR state the viewer process fetches with `gh`,
// ONE row per (repo, branch) rather than one per item.

describe('items and boards carry the link identity they were raised on', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  it('an item records repo and issue_ref, and defaults both to null', () => {
    insertItem(db, { project: 'agent-inbox', stream: '30-x', agent: 'a', kind: 'question', title: 'q', repo: 'shariqh/agent-inbox', issue_ref: 30 })
    insertItem(db, { project: 'agent-inbox', stream: '', agent: 'a', kind: 'note', title: 'n' })
    const withLink = listItems(db).find((i) => i.title === 'q')!
    expect(withLink.repo).toBe('shariqh/agent-inbox')
    expect(withLink.issue_ref).toBe(30)
    const without = listItems(db).find((i) => i.title === 'n')!
    expect(without.repo).toBeNull()
    expect(without.issue_ref).toBeNull()
  })

  // ensureBoard hits UPDATE for every re-upsert, so a board test that only
  // exercises the update path would pass while a FRESH board carries nulls
  it('a board created fresh carries the repo/issue_ref, not only one that was re-upserted', () => {
    upsertBoard(db, { project: 'agent-inbox', stream: '30-x', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'shariqh/agent-inbox', issueRef: 30 })
    const fresh = listBoards(db)[0]!
    expect(fresh.repo).toBe('shariqh/agent-inbox')
    expect(fresh.issue_ref).toBe(30)
  })

  it('a re-upsert restamps the link identity, like stream and agent', () => {
    upsertBoard(db, { project: 'agent-inbox', stream: 'main', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }] })
    expect(listBoards(db)[0]!.repo).toBeNull()
    upsertBoard(db, { project: 'agent-inbox', stream: '30-x', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'shariqh/agent-inbox', issueRef: 30 })
    expect(listBoards(db)[0]!.repo).toBe('shariqh/agent-inbox')
    expect(listBoards(db)[0]!.issue_ref).toBe(30)
  })

  it('board_row\'s single-row path stamps it too, board_rows gains no columns', () => {
    updateBoardRow(db, { project: 'agent-inbox', stream: '30-x', agent: 'a', title: 'cov', label: 'a', status: 'tracked', repo: 'shariqh/agent-inbox', issueRef: 30 })
    const b = listBoards(db)[0]!
    expect(b.repo).toBe('shariqh/agent-inbox')
    expect(Object.keys(b.rows[0]!)).not.toContain('repo')
  })

  it('openDb migrates legacy items/boards tables missing repo/issue_ref', () => {
    const path = join(scratchDir('inbox-legacy30-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT
      );
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(project, title)
      );
      INSERT INTO items (id, project, kind, title, created_at) VALUES ('old', 'p', 'question', 'legacy?', '2026-01-01T00:00:00.000Z');
    `)
    legacy.close()
    const migrated = openDb(path)
    // every pre-#30 row reads back with null link identity — the honest answer,
    // and the reason the feature renders nothing for the existing inbox
    expect(listItems(migrated).find((i) => i.id === 'old')!.repo).toBeNull()
    expect(listItems(migrated).find((i) => i.id === 'old')!.issue_ref).toBeNull()
    insertItem(migrated, { project: 'p', stream: '30-x', agent: 'a', kind: 'question', title: 'new', repo: 'o/n', issue_ref: 30 })
    expect(listItems(migrated).find((i) => i.title === 'new')!.repo).toBe('o/n')
    upsertBoard(migrated, { project: 'p', stream: '30-x', agent: 'a', title: 't', rows: [], repo: 'o/n', issueRef: 30 })
    expect(findBoard(migrated, 'p', 't')!.repo).toBe('o/n')
  })

  // issue #157 — beside the BASE repo (where the PR is searched for) items and
  // boards record the HEAD repo their branch is pushed to (where the PR must
  // come from). Restamped on every board write, exactly like repo and issue_ref.
  it('items and boards record the expected head repository, null when none was inferred', () => {
    insertItem(db, { project: 'p', stream: 'feature', agent: 'a', kind: 'question', title: 'q', repo: 'upstream/x', head_repo: 'me/x' })
    insertItem(db, { project: 'p', stream: 'feature', agent: 'a', kind: 'note', title: 'n', repo: 'upstream/x' })
    expect(listItems(db).find((i) => i.title === 'q')!.head_repo).toBe('me/x')
    expect(listItems(db).find((i) => i.title === 'n')!.head_repo).toBeNull()
    upsertBoard(db, { project: 'p', stream: 'feature', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'upstream/x', headRepo: 'me/x' })
    expect(findBoard(db, 'p', 'cov')!.head_repo).toBe('me/x')
    updateBoardRow(db, { project: 'p', stream: 'feature', agent: 'a', title: 'cov', label: 'a', status: 'done', repo: 'upstream/x', headRepo: 'other/x' })
    expect(findBoard(db, 'p', 'cov')!.head_repo).toBe('other/x')
    upsertBoard(db, { project: 'p', stream: 'feature', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'done' }], repo: 'upstream/x' })
    expect(findBoard(db, 'p', 'cov')!.head_repo).toBeNull()
  })

  it('openDb gives legacy items/boards a NULL head_repo, and new writes persist one', () => {
    const path = join(scratchDir('inbox-legacy157-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', kind TEXT NOT NULL, title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        annotation TEXT, created_at TEXT NOT NULL, resolved_at TEXT, repo TEXT, issue_ref INTEGER
      );
      CREATE TABLE boards (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT 'unknown', title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        repo TEXT, issue_ref INTEGER, UNIQUE(project, title)
      );
      INSERT INTO items (id, project, stream, kind, title, created_at, repo) VALUES ('old', 'p', 'feature', 'question', 'legacy?', '2026-01-01T00:00:00.000Z', 'o/n');
      INSERT INTO boards (id, project, stream, title, created_at, updated_at, repo) VALUES ('b-old', 'p', 'feature', 'legacy', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'o/n');
    `)
    legacy.close()
    const migrated = openDb(path)
    expect(listItems(migrated).find((i) => i.id === 'old')!.head_repo).toBeNull()
    expect(findBoard(migrated, 'p', 'legacy')!.head_repo).toBeNull()
    // a legacy row can only ever expect a same-repository PR
    expect(listLinkTargets(migrated)).toEqual([{ repo: 'o/n', branch: 'feature', head_repo: 'o/n' }])
    insertItem(migrated, { project: 'p', stream: 'feature', agent: 'a', kind: 'question', title: 'new', repo: 'o/n', head_repo: 'me/n' })
    expect(listItems(migrated).find((i) => i.title === 'new')!.head_repo).toBe('me/n')
    upsertBoard(migrated, { project: 'p', stream: 'feature', agent: 'a', title: 'legacy', rows: [], repo: 'o/n', headRepo: 'me/n' })
    expect(findBoard(migrated, 'p', 'legacy')!.head_repo).toBe('me/n')
  })

  // issue #324 — the folder of the repository the writing session runs in, so
  // the viewer can open repo-relative paths. An item gets it at insert. A board
  // write restamps it like stream and repo, except that a write whose session
  // could not detect one keeps the stored folder instead of clearing it.
  it('items and boards record their repository folder; a board write that has none keeps it', () => {
    const ROOT = '/Users/s/Development/agent-inbox'
    const WORKTREE = '/Users/s/Development/worktrees/issue-324'
    insertItem(db, { project: 'p', stream: 'f', agent: 'a', kind: 'question', title: 'q', repo_root: ROOT })
    insertItem(db, { project: 'p', stream: 'f', agent: 'a', kind: 'note', title: 'n' })
    expect(listItems(db).find((i) => i.title === 'q')!.repo_root).toBe(ROOT)
    expect(listItems(db).find((i) => i.title === 'n')!.repo_root).toBeNull()

    upsertBoard(db, { project: 'p', stream: 'f', agent: 'a', title: 'plan', rows: [{ label: 'a', status: 'tracked' }], repoRoot: ROOT })
    upsertBoard(db, { project: 'p', stream: 'f', agent: 'a', title: 'other', rows: [{ label: 'a', status: 'tracked' }] })
    expect(findBoard(db, 'p', 'plan')!.repo_root).toBe(ROOT)
    expect(findBoard(db, 'p', 'other')!.repo_root).toBeNull()

    // no folder detected (null or omitted): the stored one stays, and the write changed nothing
    const before = findBoard(db, 'p', 'plan')!
    upsertBoard(db, { project: 'p', stream: 'f', agent: 'a', title: 'plan', rows: [{ label: 'a', status: 'tracked' }], repoRoot: null })
    updateBoardRow(db, { project: 'p', stream: 'f', agent: 'a', title: 'plan', label: 'a', status: 'tracked' })
    expect(findBoard(db, 'p', 'plan')).toMatchObject({ repo_root: ROOT, revision: before.revision, updated_at: before.updated_at })

    // a write from another folder restamps it, and that is a change to the plan
    updateBoardRow(db, { project: 'p', stream: 'f', agent: 'a', title: 'plan', label: 'a', status: 'tracked', repoRoot: WORKTREE })
    expect(findBoard(db, 'p', 'plan')).toMatchObject({ repo_root: WORKTREE, revision: before.revision + 1 })
    upsertBoard(db, { project: 'p', stream: 'f', agent: 'a', title: 'plan', rows: [{ label: 'a', status: 'tracked' }], repoRoot: ROOT })
    expect(findBoard(db, 'p', 'plan')).toMatchObject({ repo_root: ROOT, revision: before.revision + 2 })

    // board_advance restamps nothing on the plan, so it keeps the folder too
    const plan = findBoard(db, 'p', 'plan')!
    const row = getBoard(db, 'p', 'plan')!.rows[0]!
    expect(advanceBoardRow(db, {
      project: 'p', title: 'plan', label: 'a', agent: 'a', expectedBoardVersion: plan.revision, expectedRevision: row.revision,
      note: 'Next step.', next_step: 'Do it.', action_owner: 'task', impact: 'Ships it.',
    })).toMatchObject({ ok: true })
    expect(findBoard(db, 'p', 'plan')!.repo_root).toBe(ROOT)
  })
})

describe('source links', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })

  const good = {
    repo: 'shariqh/agent-inbox', branch: '30-x', provider: 'github',
    pr_number: 41, pr_url: 'https://github.com/shariqh/agent-inbox/pull/41',
    pr_title: 'source + PR links', pr_state: 'OPEN', pr_draft: false,
    review_decision: 'APPROVED', checks: 'passing',
    issue_number: 30, issue_url: 'https://github.com/shariqh/agent-inbox/issues/30',
    issue_title: 'source + PR links', tldr: 'links the inbox to its PR',
  }

  it('upsertSourceLink is idempotent by (repo, branch) and stamps fetched_at', () => {
    upsertSourceLink(db, good)
    upsertSourceLink(db, { ...good, pr_state: 'MERGED', pr_title: 'source + PR links (merged)' })
    const links = listSourceLinks(db)
    expect(links).toHaveLength(1)
    expect(links[0]!.pr_state).toBe('MERGED')
    expect(links[0]!.pr_title).toBe('source + PR links (merged)')
    expect(links[0]!.fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(links[0]!.checked_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(links[0]!.error).toBeNull()
  })

  it('reads pr_draft back as a boolean, false when it was never written', () => {
    upsertSourceLink(db, { ...good, pr_draft: true })
    expect(listSourceLinks(db)[0]!.pr_draft).toBe(true)
    upsertSourceLink(db, { ...good, pr_draft: false })
    expect(listSourceLinks(db)[0]!.pr_draft).toBe(false)
    recordLinkFailure(db, { repo: 'a/b', branch: 'x', error: 'no-gh' })
    expect(listSourceLinks(db).find((l) => l.repo === 'a/b')!.pr_draft).toBe(false)
  })

  // the naive "upsert with nulls" implementation blanks a merged PR the moment
  // the laptop goes offline — that is the bug this test exists to prevent
  it('recordLinkFailure never blanks a previously good row — only checked_at and error move', () => {
    upsertSourceLink(db, good)
    const before = listSourceLinks(db)[0]!
    recordLinkFailure(db, { repo: good.repo, branch: good.branch, error: 'offline' })
    const after = listSourceLinks(db)[0]!
    expect(after.pr_number).toBe(41)
    expect(after.pr_title).toBe('source + PR links')
    expect(after.pr_state).toBe('OPEN')
    expect(after.tldr).toBe('links the inbox to its PR')
    expect(after.fetched_at).toBe(before.fetched_at)
    expect(after.error).toBe('offline')
    expect(after.checked_at >= before.checked_at).toBe(true)
    // and a later success clears the error again
    upsertSourceLink(db, good)
    expect(listSourceLinks(db)[0]!.error).toBeNull()
  })

  // recordLinkFailure runs inside the poller tick; a NOT NULL constraint on any
  // omitted column would make the very first failure for a new branch throw
  it('recordLinkFailure inserts a bare row for a branch it has never seen, without throwing', () => {
    expect(() => recordLinkFailure(db, { repo: 'a/b', branch: 'never-seen', error: 'no-gh' })).not.toThrow()
    const row = listSourceLinks(db)[0]!
    expect(row.error).toBe('no-gh')
    expect(row.pr_number).toBeNull()
    expect(row.fetched_at).toBeNull()
    expect(row.checked_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('listLinkTargets returns distinct repo+branch pairs from OPEN items and ACTIVE boards, and skips rows with no repo', () => {
    insertItem(db, { project: 'p', stream: '30-x', agent: 'a', kind: 'question', title: 'q1', repo: 'o/n', issue_ref: 30 })
    insertItem(db, { project: 'p', stream: '30-x', agent: 'a', kind: 'note', title: 'q2', repo: 'o/n', issue_ref: 30 })
    insertItem(db, { project: 'p', stream: '', agent: 'a', kind: 'note', title: 'no branch', repo: 'o/n' })
    insertItem(db, { project: 'p', stream: 'b', agent: 'a', kind: 'note', title: 'no repo' })
    const resolved = insertItem(db, { project: 'p', stream: 'gone', agent: 'a', kind: 'question', title: 'old', repo: 'o/n', issue_ref: 1 })
    resolveItem(db, resolved)
    upsertBoard(db, { project: 'p', stream: 'board-branch', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'o/n', issueRef: 2 })
    const targets = listLinkTargets(db)
    expect(targets).toContainEqual({ repo: 'o/n', branch: '30-x', head_repo: 'o/n' })
    expect(targets).toContainEqual({ repo: 'o/n', branch: 'board-branch', head_repo: 'o/n' })
    // two items on ONE branch is ONE target — that is the whole point of caching
    // per (repo, branch) instead of per item
    expect(targets.filter((t) => t.branch === '30-x')).toHaveLength(1)
    expect(targets.map((t) => t.branch)).not.toContain('')
    expect(targets.map((t) => t.branch)).not.toContain('b')
    expect(targets.map((t) => t.branch)).not.toContain('gone')
  })

  // #32 × #30: closing a project retires its branches from the poller. The closed
  // set is DERIVED, so this must go through closedProjects() — reading closed_at
  // directly would keep polling a project that has already un-closed itself.
  it('drops a CLOSED project\'s branches, and picks them up again on either kind of reopen', async () => {
    insertItem(db, { project: 'live', stream: 'a', agent: 'a', kind: 'question', title: 'q', repo: 'o/n' })
    insertItem(db, { project: 'dead', stream: 'b', agent: 'a', kind: 'question', title: 'q', repo: 'o/n' })
    expect(listLinkTargets(db).map((t) => t.branch)).toEqual(['a', 'b'])
    closeProject(db, 'dead')
    expect(listLinkTargets(db).map((t) => t.branch)).toEqual(['a'])
    // the explicit reopen …
    reopenProject(db, 'dead')
    expect(listLinkTargets(db).map((t) => t.branch)).toEqual(['a', 'b'])
    // … and the derived one: new content after closed_at
    closeProject(db, 'dead')
    expect(listLinkTargets(db).map((t) => t.branch)).toEqual(['a'])
    await new Promise((r) => setTimeout(r, 5))
    insertItem(db, { project: 'dead', stream: 'b', agent: 'a', kind: 'note', title: 'back', repo: 'o/n' })
    expect(listLinkTargets(db).map((t) => t.branch)).toEqual(['a', 'b'])
  })

  it('keeps a branch a closed project shares with a live one, and drops an ACTIVE board\'s branch too', () => {
    insertItem(db, { project: 'live', stream: 'shared', agent: 'a', kind: 'question', title: 'q', repo: 'o/n' })
    insertItem(db, { project: 'dead', stream: 'shared', agent: 'a', kind: 'question', title: 'q', repo: 'o/n' })
    upsertBoard(db, { project: 'dead', stream: 'board-br', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'o/n' })
    closeProject(db, 'dead')
    expect(listLinkTargets(db)).toEqual([{ repo: 'o/n', branch: 'shared', head_repo: 'o/n' }])
  })

  it('caps the target list so a huge inbox cannot turn into an unbounded gh fan-out', () => {
    for (let i = 0; i < 60; i++) {
      insertItem(db, { project: 'p', stream: `br-${i}`, agent: 'a', kind: 'question', title: `q${i}`, repo: 'o/n', issue_ref: 1 })
    }
    expect(listLinkTargets(db).length).toBe(50)
  })

  // issue #157 — a branch NAME is only unique within the repository it is pushed
  // to. The target and the cache row therefore carry the expected head too.
  it('listLinkTargets carries each expected head; a row with none expects a same-repository PR', () => {
    insertItem(db, { project: 'p', stream: 'f', agent: 'a', kind: 'question', title: 'legacy', repo: 'o/n' })
    insertItem(db, { project: 'p', stream: 'f', agent: 'a', kind: 'question', title: 'same', repo: 'o/n', head_repo: 'o/n' })
    insertItem(db, { project: 'p', stream: 'f', agent: 'a', kind: 'question', title: 'fork', repo: 'o/n', head_repo: 'me/n' })
    upsertBoard(db, { project: 'p', stream: 'f', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'o/n', headRepo: 'me/n' })
    expect(listLinkTargets(db)).toEqual([
      { repo: 'o/n', branch: 'f', head_repo: 'me/n' },
      { repo: 'o/n', branch: 'f', head_repo: 'o/n' },
    ])
  })

  // issue #183 — a branch that tracks a pull request's head ref (gh pr checkout
  // of a fork PR without maintainer edits) records that ref as its head. It names
  // no repository, so no listed PR could ever verify: spend no gh call on it,
  // while a same-named branch of the base repository keeps its own target.
  it('listLinkTargets spends no gh call on a branch whose head is a pull request ref', () => {
    insertItem(db, { project: 'review', stream: 'patch-1', agent: 'a', kind: 'question', title: 'pull', repo: 'o/n', head_repo: 'refs/pull/7/head' })
    upsertBoard(db, { project: 'review', stream: 'patch-1', agent: 'a', title: 'cov', rows: [{ label: 'a', status: 'tracked' }], repo: 'o/n', headRepo: 'refs/pull/7/head' })
    expect(listLinkTargets(db)).toEqual([])
    insertItem(db, { project: 'p', stream: 'patch-1', agent: 'a', kind: 'question', title: 'own', repo: 'o/n', head_repo: 'o/n' })
    expect(listLinkTargets(db)).toEqual([{ repo: 'o/n', branch: 'patch-1', head_repo: 'o/n' }])
  })

  it('keeps one cache row per expected head, and a write with no head records the same-repository one', () => {
    upsertSourceLink(db, good)
    upsertSourceLink(db, { ...good, head_repo: 'me/agent-inbox', pr_number: 52 })
    recordLinkFailure(db, { repo: good.repo, branch: good.branch, head_repo: 'me/agent-inbox', error: 'offline' })
    expect(listSourceLinks(db).map((l) => [l.head_repo, l.pr_number, l.error])).toEqual([
      ['me/agent-inbox', 52, 'offline'],
      ['shariqh/agent-inbox', 41, null],
    ])
  })

  // the pre-#157 cache never recorded which repository its PR's head came from,
  // so none of its rows can be verified — and some are exactly the fork PRs this
  // fix exists to stop showing. Older processes may still write that table.
  it('never serves a row from the unverifiable pre-#157 source_links cache', () => {
    const path = join(scratchDir('inbox-legacy157-links-'), 'inbox.db')
    const legacy = new Database(path)
    legacy.exec(`
      CREATE TABLE source_links (
        repo TEXT NOT NULL, branch TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'github',
        pr_number INTEGER, pr_url TEXT, pr_title TEXT, pr_state TEXT, pr_draft INTEGER,
        review_decision TEXT, checks TEXT, issue_number INTEGER, issue_url TEXT, issue_title TEXT,
        tldr TEXT, fetched_at TEXT, checked_at TEXT NOT NULL, error TEXT,
        PRIMARY KEY (repo, branch)
      );
      INSERT INTO source_links (repo, branch, pr_number, issue_number, checked_at)
        VALUES ('cli/cli', 'trunk', 14481, 9999, '${new Date().toISOString()}');
    `)
    legacy.close()
    const migrated = openDb(path)
    insertItem(migrated, { project: 'p', stream: 'trunk', agent: 'a', kind: 'question', title: 'q', repo: 'cli/cli' })
    expect(listSourceLinks(migrated)).toEqual([])
  })

  it('pruneSourceLinks keeps freshly-checked rows and drops ones unchecked for 30 days', () => {
    upsertSourceLink(db, good)
    recordLinkFailure(db, { repo: 'o/other', branch: 'x', error: 'no-gh' })
    pruneSourceLinks(db)
    expect(listSourceLinks(db)).toHaveLength(2) // nothing is a month old yet
    // the clock moves, never the row: checked_at is stamped inside the store
    pruneSourceLinks(db, { nowMs: Date.now() + 31 * 24 * 60 * 60000 })
    expect(listSourceLinks(db)).toHaveLength(0)
  })
})

// Issue #154. A DEFERRED transaction that reads first holds a WAL read snapshot,
// and SQLite never runs the busy handler when that reader is promoted to the
// writer: another connection holding the write lock fails it with SQLITE_BUSY at
// once, and a commit that lands after its read fails it with SQLITE_BUSY_SNAPSHOT.
// busy_timeout only protects a transaction that reserves the writer before it reads.
describe('read-then-write transactions reserve the WAL writer (#154)', () => {
  const HOLD_MS = 500
  const betterSqlite3 = createRequire(import.meta.url).resolve('better-sqlite3')
  // A second OS process (the viewer, a hook, a sibling MCP server) that takes the
  // write lock, runs optional `sql` inside it and says `held`. It keeps the lock
  // until the test asks for release by creating `releaseFile` (a synchronous
  // write, so it lands even while the test's own thread is blocked in SQLite),
  // then commits HOLD_MS later and says `released <monotonic ns>`, stamped just
  // before COMMIT. Timing from the moment the test RECEIVED `held` flaked on busy
  // runners (#316): the lock could already be gone by then. Never asked, it gives
  // up after FAKE_WAIT_LIMIT_S (default 120 s) and exits 124, so an orphan ends (#286).
  const HOLD_WRITER = `
    const fs = require('node:fs')
    const Database = require(process.argv[1])
    const db = new Database(process.argv[2])
    db.pragma('busy_timeout = 5000')
    db.exec('BEGIN IMMEDIATE')
    if (process.argv[5]) db.exec(process.argv[5])
    process.stdout.write('held\\n')
    const giveUp = Date.now() + Number(process.env.FAKE_WAIT_LIMIT_S || 120) * 1000
    const poll = setInterval(() => {
      if (fs.existsSync(process.argv[4])) {
        clearInterval(poll)
        setTimeout(() => {
          const stamp = process.hrtime.bigint()
          db.exec('COMMIT')
          db.close()
          process.stdout.write('released ' + stamp + '\\n')
        }, Number(process.argv[3]))
      } else if (Date.now() > giveUp) {
        process.exit(124)
      }
    }, 5)
  `

  interface HeldLock {
    /** Ask the holder to commit HOLD_MS from now; returns at once. */
    release: () => void
    /** The holder's monotonic clock just before its COMMIT. */
    released: Promise<bigint>
    exit: Promise<{ code: number | null; stderr: string }>
  }

  async function holdWriteLock(path: string, sql = ''): Promise<HeldLock> {
    const releaseFile = join(scratchDir('inbox-lock-release-'), 'release')
    const holder = spawn(process.execPath, ['-e', HOLD_WRITER, betterSqlite3, path, String(HOLD_MS), releaseFile, sql], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let stdout = ''
    holder.stderr.on('data', (chunk) => { stderr += String(chunk) })
    const exit = new Promise<{ code: number | null; stderr: string }>((resolve) => {
      holder.once('close', (code) => resolve({ code, stderr }))
    })
    const line = (wanted: RegExp): Promise<RegExpMatchArray> => new Promise((resolve, reject) => {
      const check = (): boolean => {
        const match = stdout.match(wanted)
        if (match) resolve(match)
        return Boolean(match)
      }
      if (check()) return
      const onData = (): void => { if (check()) holder.stdout.off('data', onData) }
      holder.stdout.on('data', onData)
      holder.once('error', reject)
      void exit.then(({ code }) => { if (!check()) reject(new Error(`lock holder exited (${code}) before ${wanted}: ${stdout}${stderr}`)) })
    })
    holder.stdout.on('data', (chunk) => { stdout += String(chunk) })
    await line(/^held\n/)
    const released = line(/^held\nreleased (\d+)\n/).then((match) => BigInt(match[1]!))
    released.catch(() => {}) // a test that never releases still awaits exit
    return { release: () => { writeFileSync(releaseFile, '') }, released, exit }
  }

  // Run `between` once, inside the store call, right after the first statement
  // whose SQL matches `pattern` has returned its read and before anything writes.
  function afterFirstRead(db: Database.Database, pattern: RegExp, between: () => void): () => void {
    const realPrepare = db.prepare.bind(db)
    let fired = false
    db.prepare = ((source: string) => {
      const stmt = realPrepare(source)
      if (!fired && pattern.test(source)) {
        const realGet = stmt.get.bind(stmt)
        stmt.get = ((...args: unknown[]) => {
          const row = realGet(...(args as []))
          if (!fired) {
            fired = true
            between()
          }
          return row
        }) as typeof stmt.get
      }
      return stmt
    }) as typeof db.prepare
    return () => { db.prepare = realPrepare }
  }

  // One thread cannot wait for a lock it holds itself, so the in-process second
  // connection runs with busy_timeout 0: SQLITE_BUSY means it would have queued.
  function busyOrCommitted(write: () => void): 'busy' | 'committed' {
    try {
      write()
      return 'committed'
    } catch (err) {
      if ((err as { code?: string }).code === 'SQLITE_BUSY') return 'busy'
      throw err
    }
  }

  function seeded(): { path: string; db: Database.Database; board: BoardWithRows } {
    const path = join(scratchDir('inbox-writer-'), 'inbox.db')
    const db = openDb(path)
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [{ label: 'one', status: 'tracked' }] })
    return { path, db, board: getBoard(db, 'p', 'B')! }
  }

  // Each writer, called with exactly the versions the agent last read.
  const upsertAsRead = (db: Database.Database, board: BoardWithRows): void => {
    writeBoard(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', expectedVersion: board.revision,
      rows: [{ label: 'one', revision: board.rows[0]!.revision, status: 'partial', note: 'written' }],
    })
  }
  const updateRowAsRead = (db: Database.Database, board: BoardWithRows): void => {
    writeBoardRow(db, {
      project: 'p', stream: '', agent: 'a', title: 'B', label: 'one',
      expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision,
      status: 'partial', note: 'written',
    })
  }
  const writes: Array<[string, typeof upsertAsRead]> = [['upsertBoard', upsertAsRead], ['updateBoardRow', updateRowAsRead]]

  it.each(writes)('%s waits out another process\'s write lock, then writes', async (_name, write) => {
    const { path, db, board } = seeded()
    const { release, released, exit } = await holdWriteLock(path)

    // The lock is certainly held here: the holder commits only HOLD_MS after this
    // request. The write must queue behind it (busy_timeout), never fail at once.
    release()
    const started = process.hrtime.bigint()
    write(db, board)
    const finished = process.hrtime.bigint()
    const releasedAt = await released

    expect(started < releasedAt, 'the write started while the holder still had the lock').toBe(true)
    expect(finished > releasedAt, 'the write completed only after the holder released the lock').toBe(true)
    expect(getBoard(db, 'p', 'B')!.rows[0]).toMatchObject({ status: 'partial', note: 'written' })
    expect(await exit).toMatchObject({ code: 0 })
    db.close()
  })

  it.each(writes)('a commit cannot land between %s\'s read and its write', (_name, write) => {
    const { path, db, board } = seeded()
    const other = openDb(path)
    other.pragma('busy_timeout = 0')
    const unrelated = { project: 'p', stream: '', agent: 'b', kind: 'note' as const, title: 'unrelated write' }
    let raced: 'busy' | 'committed' | undefined
    const restore = afterFirstRead(db, /^SELECT \* FROM boards WHERE project = \? AND title = \?$/, () => {
      raced = busyOrCommitted(() => { insertItem(other, unrelated) })
    })
    try {
      write(db, board)
    } finally {
      restore()
    }

    expect(raced, 'a concurrent writer queues behind the transaction instead of landing inside it').toBe('busy')
    insertItem(other, unrelated)
    expect(getBoard(db, 'p', 'B')!.rows[0]).toMatchObject({ status: 'partial', note: 'written' })
    expect(listItems(db).map((item) => item.title)).toEqual(['unrelated write'])
    other.close()
    db.close()
  })

  // The waiting writer reads only once it owns the lock, so a revision bumped by
  // the holder is a genuine CAS refusal: the same error as ever, never a lock error.
  it('upsertBoard that waited still refuses a board version bumped under the lock', async () => {
    const { path, db, board } = seeded()
    const { release, exit } = await holdWriteLock(path, `UPDATE boards SET revision = revision + 1 WHERE id = '${board.id}'`)

    release()
    expect(() => { upsertAsRead(db, board) })
      .toThrow(`board version mismatch for "B": expected ${board.revision}, found ${board.revision + 1}`)
    expect(await exit).toMatchObject({ code: 0 })
    expect(getBoard(db, 'p', 'B')!.rows[0]).toMatchObject({ status: 'tracked', note: '' })
    db.close()
  })

  it('updateBoardRow that waited still refuses a row revision bumped under the lock', async () => {
    const { path, db, board } = seeded()
    const row = board.rows[0]!
    const { release, exit } = await holdWriteLock(path, `UPDATE board_rows SET revision = revision + 1 WHERE id = '${row.id}'`)

    release()
    expect(() => { updateRowAsRead(db, board) })
      .toThrow(`board row revision mismatch for "one": expected ${row.revision}, found ${row.revision + 1}`)
    expect(await exit).toMatchObject({ code: 0 })
    expect(getBoard(db, 'p', 'B')!.rows[0]).toMatchObject({ status: 'tracked', note: '' })
    db.close()
  })

  // #103 slice 2 (§4.2): waits_on is checked against the plan as it stands once
  // the write owns the lock, so a dependency committed while it waited counts.
  it('updateBoardRow that waited refuses the cycle a waits_on committed under the lock would close', async () => {
    const path = join(scratchDir('inbox-writer-'), 'inbox.db')
    const db = openDb(path)
    upsertBoard(db, { project: 'p', stream: '', agent: 'a', title: 'B', rows: [{ label: 'one', status: 'tracked' }, { label: 'two', status: 'tracked' }] })
    const board = getBoard(db, 'p', 'B')!
    const { release, exit } = await holdWriteLock(path, `UPDATE board_rows SET waits_on = '["one"]' WHERE label = 'two'`)

    release()
    expect(() => {
      writeBoardRow(db, {
        project: 'p', stream: '', agent: 'a', title: 'B', label: 'one',
        expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision, waits_on: ['two'],
      })
    }).toThrow('waits_on would create a cycle: one → two → one')
    expect(await exit).toMatchObject({ code: 0 })
    expect(getBoard(db, 'p', 'B')!.rows.map((r) => r.waits_on)).toEqual([null, ['one']])
    db.close()
  })

  it('the same milestone announced from two connections at once is ONE row with ONE id', () => {
    const path = join(scratchDir('inbox-milestone-'), 'inbox.db')
    const db = openDb(path)
    const other = openDb(path)
    other.pragma('busy_timeout = 0')
    const milestone = { project: 'p', stream: '', agent: 'a', kind: 'done' as const, title: 'shipped v2' }
    const ids: string[] = []
    let queued = false
    // the second announcement arrives right after the first one's lookup missed
    const restore = afterFirstRead(db, /kind = 'done'/, () => {
      queued = busyOrCommitted(() => { ids.push(insertItem(other, milestone)) }) === 'busy'
    })
    try {
      ids.push(insertItem(db, milestone))
    } finally {
      restore()
    }
    if (queued) ids.push(insertItem(other, milestone)) // what the waiting second process does next

    const open = listItems(db, { status: 'open' }).filter((item) => item.kind === 'done')
    expect(open).toHaveLength(1)
    expect(ids).toEqual([open[0]!.id, open[0]!.id])
    other.close()
    db.close()
  })
})

// Issue #103 PR2 — explicit plan pins and row links (§4.2, §10). They are
// agent-owned fields with the omission rule: undefined keeps, null clears.
describe('plan and row issue links (#103 PR2)', () => {
  let db: Database.Database
  beforeEach(() => { db = freshDb() })
  const base = { project: 'p', stream: '120-work', agent: 'a', title: 'AHP' }
  const link = (number: number, repo = 'Shariqh/Agent-Inbox') => ({ repo, number })
  const row = (label = 'Adapter') => getBoard(db, 'p', 'AHP')!.rows.find((r) => r.label === label)!

  it('stores a pin and row links normalized, and keeps them when a full upsert omits issue', () => {
    upsertBoard(db, { ...base, issuePin: link(117), rows: [{ label: 'Adapter', status: 'tracked', issue: link(120) }, { label: 'Plain', status: 'tracked' }] })
    const board = getBoard(db, 'p', 'AHP')!
    expect(board).toMatchObject({ issue_pin_repo: 'shariqh/agent-inbox', issue_pin_number: 117 })
    expect(row()).toMatchObject({ issue_repo: 'shariqh/agent-inbox', issue_number: 120 })
    expect(row('Plain')).toMatchObject({ issue_repo: null, issue_number: null })

    const before = { board: board.revision, row: row().revision, updated: row().updated_at }
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 60_000)
      upsertBoard(db, { ...base, rows: [{ label: 'Adapter', status: 'tracked' }, { label: 'Plain', status: 'tracked' }] })
    } finally {
      vi.useRealTimers()
    }
    const after = getBoard(db, 'p', 'AHP')!
    expect(after).toMatchObject({ issue_pin_repo: 'shariqh/agent-inbox', issue_pin_number: 117, revision: before.board })
    expect(row()).toMatchObject({ issue_repo: 'shariqh/agent-inbox', issue_number: 120, revision: before.row, updated_at: before.updated })
  })

  it('null clears a pin and a link; a link change bumps the row revision and updated_at, a pin change the board revision', () => {
    upsertBoard(db, { ...base, issuePin: link(117), rows: [{ label: 'Adapter', status: 'tracked', issue: link(120) }] })
    const r0 = row()
    const b0 = getBoard(db, 'p', 'AHP')!.revision
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 60_000)
      upsertBoard(db, { ...base, rows: [{ label: 'Adapter', status: 'tracked', issue: link(121) }] })
      expect(row()).toMatchObject({ issue_number: 121, revision: r0.revision + 1 })
      expect(row().updated_at > r0.updated_at).toBe(true)
      expect(getBoard(db, 'p', 'AHP')!.revision).toBe(b0 + 1)

      vi.setSystemTime(Date.now() + 60_000)
      upsertBoard(db, { ...base, issuePin: link(118), rows: [{ label: 'Adapter', status: 'tracked' }] })
      expect(getBoard(db, 'p', 'AHP')).toMatchObject({ issue_pin_number: 118, revision: b0 + 2 })
      expect(row().revision).toBe(r0.revision + 1)

      upsertBoard(db, { ...base, issuePin: null, rows: [{ label: 'Adapter', status: 'tracked', issue: null }] })
      expect(getBoard(db, 'p', 'AHP')).toMatchObject({ issue_pin_repo: null, issue_pin_number: null })
      expect(row()).toMatchObject({ issue_repo: null, issue_number: null, revision: r0.revision + 2 })

      // the same value again changes nothing
      const settled = { board: getBoard(db, 'p', 'AHP')!.revision, row: row().revision }
      upsertBoard(db, { ...base, issuePin: null, rows: [{ label: 'Adapter', status: 'tracked', issue: null }] })
      expect(getBoard(db, 'p', 'AHP')!.revision).toBe(settled.board)
      expect(row().revision).toBe(settled.row)
    } finally {
      vi.useRealTimers()
    }
  })

  it('board_row links, keeps on omission and clears on null', () => {
    updateBoardRow(db, { ...base, label: 'Adapter', status: 'tracked', issue: link(120) })
    expect(row()).toMatchObject({ issue_repo: 'shariqh/agent-inbox', issue_number: 120 })
    const r1 = row().revision
    updateBoardRow(db, { ...base, label: 'Adapter', note: 'Still going.' })
    expect(row()).toMatchObject({ issue_number: 120, revision: r1 + 1 })
    updateBoardRow(db, { ...base, label: 'Adapter', issue: link(121, 'o/r') })
    expect(row()).toMatchObject({ issue_repo: 'o/r', issue_number: 121, revision: r1 + 2 })
    updateBoardRow(db, { ...base, label: 'Adapter', issue: null })
    expect(row()).toMatchObject({ issue_repo: null, issue_number: null, revision: r1 + 3 })
  })

  it('refuses a link the store cannot normalize, before writing anything', () => {
    for (const bad of [link(0), link(2147483648), link(1.5), link(5, 'no-slash'), link(5, 'o/..'), link(5, 'o/r x')]) {
      expect(() => upsertBoard(db, { ...base, rows: [{ label: 'Adapter', status: 'tracked', issue: bad }] })).toThrow(/invalid issue link/)
      expect(() => upsertBoard(db, { ...base, issuePin: bad, rows: [] })).toThrow(/invalid issue link/)
      expect(() => updateBoardRow(db, { ...base, label: 'Adapter', issue: bad })).toThrow(/invalid issue link/)
    }
    expect(findBoard(db, 'p', 'AHP')).toBeUndefined()
  })

  it('a reblock and board_advance keep the link; a link change never touches the human fields', () => {
    upsertBoard(db, { ...base, rows: [{ label: 'Adapter', status: 'tracked', issue: link(120) }] })
    const blocked = { status: 'blocked' as const, note: 'Pick one.', next_step: 'Choose.', action_owner: 'task' as const, impact: 'Unblocks it.' }
    upsertBoard(db, { ...base, rows: [{ label: 'Adapter', ...blocked }] })
    expect(row()).toMatchObject({ status: 'blocked', action_version: 2, issue_number: 120 })
    updateBoardRow(db, { ...base, label: 'Adapter', status: 'partial' })
    updateBoardRow(db, { ...base, label: 'Adapter', ...blocked })
    expect(row()).toMatchObject({ status: 'blocked', action_version: 3, issue_number: 120 })

    // the human answers, marks their part done, an agent picks both up
    expect(annotateBoardRow(db, row().id, 'Use the adapter.')).toBe(true)
    expect(markRowHandled(db, row().id)).toBe(true)
    const r = row()
    expect(markAnnotationDelivered(db, r.id, r.annotated_at, 'copilot', { row: r.revision, board: getBoard(db, 'p', 'AHP')!.revision })).toBe(true)
    expect(markHandledDelivered(db, r.id, r.handled_at, 'copilot', { row: r.revision, board: getBoard(db, 'p', 'AHP')!.revision })).toBe(true)
    const human = (x: BoardRow) => [x.annotation, x.annotation_kind, x.annotated_at, x.annotation_seen_at, x.annotation_seen_by, x.handled_at, x.handled_seen_at, x.handled_seen_by]
    const answered = human(row())
    upsertBoard(db, { ...base, rows: [{ label: 'Adapter', status: 'blocked', issue: link(121) }] })
    expect(human(row())).toEqual(answered)
    updateBoardRow(db, { ...base, label: 'Adapter', issue: link(122) })
    expect(human(row())).toEqual(answered)
    expect(row().issue_number).toBe(122)

    const out = advanceBoardRow(db, {
      project: 'p', title: 'AHP', label: 'Adapter', agent: 'a',
      expectedBoardVersion: getBoard(db, 'p', 'AHP')!.revision, expectedRevision: row().revision,
      note: 'Next: review it.', next_step: 'Review.', action_owner: 'task', impact: 'Ships it.',
    })
    expect(out.ok).toBe(true)
    expect(row()).toMatchObject({ annotation: null, handled_at: null, issue_repo: 'shariqh/agent-inbox', issue_number: 122 })
  })
})

// Issue #103 slice 2, PR C (§4) — agent-declared step dependencies. waits_on
// names other rows of the SAME plan by label: agent-owned row content with the
// omission rule (undefined keeps, [] clears), checked inside the writing
// transaction and kept across board_advance and every status change.
describe('step dependencies: waits_on (#103 slice 2 PR C)', () => {
  let db: Database.Database
  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => { vi.useRealTimers() })
  const base = { project: 'p', stream: 'release', agent: 'a', title: 'Release' }
  const plan = () => getBoard(db, 'p', 'Release')!
  const row = (label: string) => plan().rows.find((r) => r.label === label)!
  const waits = () => Object.fromEntries(plan().rows.map((r) => [r.label, r.waits_on]))
  const tick = () => { vi.setSystemTime(Date.now() + 60_000) }
  // Build, Sign and Publish, in that order; a label given here writes that row's waits_on
  const steps = (waitsOn: Record<string, string[]> = {}) => ['Build', 'Sign', 'Publish'].map((label) => ({
    label, status: 'tracked' as const, ...(label in waitsOn ? { waits_on: waitsOn[label] } : {}),
  }))

  it('stores waits_on sorted and de-duplicated, and a full upsert that omits it keeps it', () => {
    upsertBoard(db, { ...base, rows: steps({ Sign: ['Build'], Publish: ['Sign', 'Build', 'Sign'] }) })
    expect(waits()).toEqual({ Build: null, Sign: ['Build'], Publish: ['Build', 'Sign'] })
    const before = { board: plan().revision, row: row('Publish').revision, at: row('Publish').updated_at }

    tick()
    upsertBoard(db, { ...base, rows: steps() })
    expect(waits()).toEqual({ Build: null, Sign: ['Build'], Publish: ['Build', 'Sign'] })
    // the same labels in another order are no change either
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Sign', 'Build'] }) })
    expect(plan().revision).toBe(before.board)
    expect(row('Publish')).toMatchObject({ revision: before.row, updated_at: before.at })
  })

  it('a change bumps the row revision, its updated_at and the board revision; [] clears it', () => {
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Sign'] }) })
    const first = row('Publish')
    const board = plan().revision

    tick()
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Build', 'Sign'] }) })
    expect(row('Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: first.revision + 1 })
    expect(row('Publish').updated_at > first.updated_at).toBe(true)
    expect(plan().revision).toBe(board + 1)

    upsertBoard(db, { ...base, rows: steps({ Publish: [] }) })
    expect(row('Publish')).toMatchObject({ waits_on: null, revision: first.revision + 2 })
    expect(plan().revision).toBe(board + 2)
    // clearing what is already clear changes nothing, and no other row moved
    upsertBoard(db, { ...base, rows: steps({ Publish: [] }) })
    expect(plan().revision).toBe(board + 2)
    expect([row('Build').revision, row('Sign').revision]).toEqual([1, 1])
  })

  it('board_row sets it, keeps it on omission and clears it with []; a new row may name existing ones', () => {
    upsertBoard(db, { ...base, rows: steps() })
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Sign', 'Build'] })
    expect(row('Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: 2 })
    updateBoardRow(db, { ...base, label: 'Publish', status: 'partial', note: 'Signing first.' })
    expect(row('Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: 3 })
    updateBoardRow(db, { ...base, label: 'Announce', waits_on: ['Publish'] })
    expect(row('Announce')).toMatchObject({ status: 'tracked', waits_on: ['Publish'], revision: 1 })
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: [] })
    expect(row('Publish')).toMatchObject({ waits_on: null, revision: 4 })
  })

  it('a board_row re-send of the same labels, reordered or repeated, changes nothing', () => {
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Build', 'Sign'] }) })
    const before = { board: plan().revision, row: row('Publish').revision, at: row('Publish').updated_at, build: row('Build').revision }

    tick()
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Sign', 'Build', 'Sign'] })
    updateBoardRow(db, { ...base, label: 'Publish', status: 'tracked', note: '', waits_on: ['Build', 'Sign', 'Build'] })
    updateBoardRow(db, { ...base, label: 'Build', waits_on: [] })
    expect(plan().revision).toBe(before.board)
    expect(row('Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: before.row, updated_at: before.at })
    expect(row('Build')).toMatchObject({ waits_on: null, revision: before.build })
  })

  // Review of #265: the cycle search ran once per added edge, so one large write
  // held the hub's write lock for seconds (this plan took 5 s+), long enough for
  // another process's write to give up on busy_timeout.
  it('checks a 1000-row plan, each row naming its 20 previous rows, in well under the lock budget', () => {
    const label = (i: number) => `Step ${i}`
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      label: label(i), status: 'tracked' as const,
      waits_on: Array.from({ length: Math.min(20, i) }, (_, k) => label(i - 1 - k)),
    }))
    const started = performance.now()
    upsertBoard(db, { ...base, rows })
    // every row reaches the first one, so it cannot wait on the last
    expect(() => updateBoardRow(db, { ...base, label: label(0), waits_on: [label(999)] }))
      .toThrow(/^waits_on would create a cycle: Step 0 → Step 999 → .* → Step 0$/)
    updateBoardRow(db, { ...base, label: label(999), waits_on: [label(500), label(0)] })
    const elapsed = performance.now() - started
    expect(row(label(999)).waits_on).toEqual([label(0), label(500)])
    expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(2000)
  }, 30_000)

  it('refuses an unknown label, the row itself, more than 20 labels and an empty label, writing nothing', () => {
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Sign'] }) })
    const stored = JSON.stringify(plan())
    const refusals: Array<[string, () => unknown, string]> = [
      ['an unknown label', () => upsertBoard(db, { ...base, rows: steps({ Publish: ['Ship'] }) }),
        'waits_on of row "Publish" names "Ship", but no row of this plan is labelled "Ship"'],
      ['a row this upsert removes', () => upsertBoard(db, { ...base, rows: [{ label: 'Publish', status: 'tracked', waits_on: ['Build'] }] }),
        'waits_on of row "Publish" names "Build", but no row of this plan is labelled "Build"'],
      ['an unknown label through board_row', () => updateBoardRow(db, { ...base, label: 'Sign', waits_on: ['Build', 'Ship'] }),
        'waits_on of row "Sign" names "Ship", but no row of this plan is labelled "Ship"'],
      ['the row itself', () => upsertBoard(db, { ...base, rows: steps({ Sign: ['Build', 'Sign'] }) }),
        'waits_on of row "Sign" names the row itself'],
      ['the row itself through board_row', () => updateBoardRow(db, { ...base, label: 'Sign', waits_on: ['Sign'] }),
        'waits_on of row "Sign" names the row itself'],
      ['21 labels', () => updateBoardRow(db, { ...base, label: 'Sign', waits_on: Array.from({ length: 21 }, (_, i) => `Step ${i}`) }),
        'waits_on of row "Sign" names 21 rows; the limit is 20'],
      ['an empty label', () => upsertBoard(db, { ...base, rows: steps({ Sign: ['Build', ''] }) }),
        'waits_on of row "Sign" contains an empty label'],
      ['a row of another plan', () => upsertBoard(db, { ...base, title: 'Announce', rows: [{ label: 'Post', status: 'tracked', waits_on: ['Publish'] }] }),
        'waits_on of row "Post" names "Publish", but no row of this plan is labelled "Publish"'],
    ]
    for (const [why, write, message] of refusals) expect(write, why).toThrow(message)
    expect(JSON.stringify(plan())).toBe(stored)
    expect(findBoard(db, 'p', 'Announce')).toBeUndefined()

    // a refused board_row creates neither its plan nor its row
    expect(() => updateBoardRow(db, { ...base, title: 'Other', label: 'a', waits_on: ['b'] })).toThrow(/names "b"/)
    expect(findBoard(db, 'p', 'Other')).toBeUndefined()

    // twenty is the limit, not one under it
    const many = Array.from({ length: 20 }, (_, i) => `Step ${i}`)
    upsertBoard(db, { ...base, title: 'Wide', rows: [...many.map((label) => ({ label, status: 'tracked' as const })), { label: 'Last', status: 'tracked', waits_on: many }] })
    expect(getBoard(db, 'p', 'Wide')!.rows.at(-1)!.waits_on).toEqual([...many].sort())
  })

  it('refuses a cycle with an error that names it, and writes nothing', () => {
    upsertBoard(db, { ...base, rows: steps({ Sign: ['Build'], Publish: ['Sign'] }) })
    const stored = JSON.stringify(plan())
    expect(() => updateBoardRow(db, { ...base, label: 'Build', waits_on: ['Publish'] }))
      .toThrow('waits_on would create a cycle: Build → Publish → Sign → Build')
    expect(() => upsertBoard(db, { ...base, rows: steps({ Build: ['Sign'] }) }))
      .toThrow('waits_on would create a cycle: Build → Sign → Build')
    // two new rows that name each other in one upsert
    expect(() => upsertBoard(db, {
      ...base,
      rows: [...steps(), { label: 'X', status: 'tracked', waits_on: ['Y'] }, { label: 'Y', status: 'tracked', waits_on: ['X'] }],
    })).toThrow('waits_on would create a cycle: X → Y → X')
    expect(JSON.stringify(plan())).toBe(stored)
  })

  it('keeps a label whose row was removed, never re-checks it, and checks cycles when the row comes back', () => {
    upsertBoard(db, { ...base, rows: steps({ Sign: ['Build'], Publish: ['Build', 'Sign'] }) })
    // a later upsert drops Build; the rows that name it keep the label
    upsertBoard(db, { ...base, rows: [{ label: 'Sign', status: 'partial' }, { label: 'Publish', status: 'tracked' }] })
    expect(waits()).toEqual({ Sign: ['Build'], Publish: ['Build', 'Sign'] })

    // re-sending the stored labels, a routine write and dropping another label all succeed
    upsertBoard(db, { ...base, rows: [{ label: 'Sign', status: 'partial', waits_on: ['Build'] }, { label: 'Publish', status: 'tracked', waits_on: ['Sign', 'Build'] }] })
    updateBoardRow(db, { ...base, label: 'Sign', note: 'Waiting for a build.' })
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Build'] })
    expect(waits()).toEqual({ Sign: ['Build'], Publish: ['Build'] })
    // ...while a label named for the first time is still checked
    expect(() => updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Build', 'Ship'] })).toThrow(/names "Ship"/)

    // Build comes back waiting on Publish: the revived Publish → Build closes a cycle
    const stored = JSON.stringify(plan())
    expect(() => upsertBoard(db, {
      ...base,
      rows: [{ label: 'Build', status: 'tracked', waits_on: ['Publish'] }, { label: 'Sign', status: 'partial' }, { label: 'Publish', status: 'tracked' }],
    })).toThrow('waits_on would create a cycle: Build → Publish → Build')
    expect(JSON.stringify(plan())).toBe(stored)
    // without that, Build simply returns and both labels resolve again
    updateBoardRow(db, { ...base, label: 'Build', status: 'done' })
    expect(waits()).toEqual({ Sign: ['Build'], Publish: ['Build'], Build: null })
  })

  it('a cycle already stored is not this write’s to fix: unrelated writes pass, an edge onto it is refused', () => {
    upsertBoard(db, { ...base, rows: steps({ Sign: ['Build'] }) })
    // only a raw write can store one: this build refuses it, and older builds write no waits_on
    db.prepare(`UPDATE board_rows SET waits_on = '["Sign"]' WHERE label = 'Build'`).run()
    expect(waits()).toEqual({ Build: ['Sign'], Sign: ['Build'], Publish: null })
    updateBoardRow(db, { ...base, label: 'Sign', status: 'partial' })
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Sign'] }) })
    expect(row('Publish').waits_on).toEqual(['Sign'])
    expect(() => updateBoardRow(db, { ...base, label: 'Sign', waits_on: ['Build', 'Publish'] }))
      .toThrow('waits_on would create a cycle: Sign → Publish → Sign')
  })

  it('a reblock and board_advance keep it; human writes never touch it, and its writes never touch theirs', () => {
    upsertBoard(db, { ...base, rows: steps({ Publish: ['Sign'] }) })
    const blocked = { status: 'blocked' as const, note: 'Approve the release.', next_step: 'Approve it.', action_owner: 'task' as const, impact: 'Ships it.' }
    upsertBoard(db, { ...base, rows: [...steps().slice(0, 2), { label: 'Publish', ...blocked }] })
    expect(row('Publish')).toMatchObject({ status: 'blocked', action_version: 2, waits_on: ['Sign'] })
    updateBoardRow(db, { ...base, label: 'Publish', status: 'partial' })
    updateBoardRow(db, { ...base, label: 'Publish', ...blocked })
    expect(row('Publish')).toMatchObject({ status: 'blocked', action_version: 3, waits_on: ['Sign'] })

    // every human write on the ask leaves it alone
    const r = () => row('Publish')
    const version = () => plan().revision
    expect(pinBoardRow(db, r().id, true, r().revision, version())).toBe(true)
    expect(stopBoardRowWatch(db, r().id, null, r().revision, version())).toBe(true)
    expect(snoozeBoardRow(db, r().id, new Date(Date.now() + 3_600_000).toISOString(), r().revision, version())).toBe(true)
    expect(annotateBoardRow(db, r().id, 'Approved.')).toBe(true)
    expect(markRowHandled(db, r().id)).toBe(true)
    expect(markAnnotationDelivered(db, r().id, r().annotated_at, 'copilot', { row: r().revision, board: version() })).toBe(true)
    expect(markHandledDelivered(db, r().id, r().handled_at, 'copilot', { row: r().revision, board: version() })).toBe(true)
    expect(r().waits_on).toEqual(['Sign'])

    // and a waits_on write keeps every human field
    const human = (x: BoardRow) => [x.annotation, x.annotation_kind, x.annotated_at, x.annotation_seen_at, x.annotation_seen_by, x.handled_at, x.handled_seen_at, x.handled_seen_by]
    const answered = human(r())
    upsertBoard(db, { ...base, rows: [...steps().slice(0, 2), { label: 'Publish', status: 'blocked', waits_on: ['Build', 'Sign'] }] })
    expect(human(r())).toEqual(answered)
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Build'] })
    expect(human(r())).toEqual(answered)

    const out = advanceBoardRow(db, {
      project: 'p', title: 'Release', label: 'Publish', agent: 'a',
      expectedBoardVersion: version(), expectedRevision: r().revision,
      note: 'Now announce it.', next_step: 'Approve the post.', action_owner: 'task', impact: 'Tells users.',
    })
    expect(out.ok).toBe(true)
    expect(r()).toMatchObject({ action_version: 4, annotation: null, handled_at: null, waits_on: ['Build'] })
  })

  it('reads an unreadable stored value as none without throwing, and checks every label written over it', () => {
    upsertBoard(db, { ...base, rows: steps() })
    const wide = JSON.stringify(Array.from({ length: 21 }, (_, i) => `Step ${i}`))
    for (const raw of ['not json', '{"Sign":true}', '"Sign"', '[]', '[1]', '[""]', wide]) {
      db.prepare(`UPDATE board_rows SET waits_on = ? WHERE label = 'Publish'`).run(raw)
      expect(row('Publish').waits_on, raw).toBeNull()
      expect(listBoards(db)[0]!.rows.find((r) => r.label === 'Publish')!.waits_on, raw).toBeNull()
    }
    expect(() => updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Step 0'] })).toThrow(/names "Step 0"/)
    updateBoardRow(db, { ...base, label: 'Publish', waits_on: ['Sign'] })
    expect(row('Publish').waits_on).toEqual(['Sign'])
  })
})

// #466: a hook's host stamps are a third kind of evidence. They never move
// liveness, a call, the call trace, a claim or a span, and never revive a claim.
describe('host stamps (#466)', () => {
  let db: Database.Database
  const START = Date.parse('2026-11-05T09:00:00.000Z')
  beforeEach(() => {
    db = freshDb()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(START)
  })
  afterEach(() => { vi.useRealTimers() })

  const raw = (session: string) => db.prepare(`SELECT * FROM activity WHERE session = ?`).get(session) as Record<string, unknown>

  it('stamps only the live rows it names, and touches nothing else on them', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'Fixing it' })
    recordActivityCall(db, 's1')
    upsertActivity(db, { session: 'other', project: 'p', stream: '', agent: 'claude-code', doing: 'open', idle: true })
    upsertActivity(db, { session: 'gone', project: 'p', stream: '', agent: 'claude-code', doing: 'open', idle: true })
    endActivity(db, 'gone')
    const before = raw('s1')
    const spans = listActivitySpans(db, {})
    vi.setSystemTime(START + 60_000)
    expect(recordHostEvent(db, ['s1', 'gone'], 'turn')).toBe(1)
    const after = raw('s1')
    expect(after.host_turn_at).toBe(new Date(START + 60_000).toISOString())
    expect({ ...after, host_turn_at: null }).toEqual(before)
    expect(raw('other').host_turn_at).toBeNull()
    expect(raw('gone').host_turn_at).toBeNull()
    expect(listActivitySpans(db, {})).toEqual(spans)
    expect(recordHostEvent(db, [], 'idle')).toBe(0)
  })

  it('writes a tool stamp at most once per HOST_TOOL_STAMP_MS a row', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'open', idle: true })
    expect(recordHostEvent(db, ['s1'], 'tool')).toBe(1)
    vi.setSystemTime(START + HOST_TOOL_STAMP_MS - 1)
    expect(recordHostEvent(db, ['s1'], 'tool')).toBe(0)
    vi.setSystemTime(START + HOST_TOOL_STAMP_MS)
    expect(recordHostEvent(db, ['s1'], 'tool')).toBe(1)
    // turns and idles are never throttled
    expect(recordHostEvent(db, ['s1'], 'turn')).toBe(1)
    expect(recordHostEvent(db, ['s1'], 'turn')).toBe(1)
  })

  it('serves the stamps only once set, and never revives a cold claim', () => {
    upsertActivity(db, { session: 's1', project: 'p', stream: '', agent: 'claude-code', doing: 'Old work' })
    recordActivityCall(db, 's1')
    expect(listActivity(db)[0]).not.toHaveProperty('host_turn_at')
    vi.setSystemTime(START + CLAIM_COLD_MS + 60_000)
    touchActivity(db, 's1')
    recordHostEvent(db, ['s1'], 'turn')
    recordHostEvent(db, ['s1'], 'tool')
    const row = listActivity(db)[0]!
    expect(row).toMatchObject({ doing: 'open', idle: true, host_turn_at: new Date(Date.now()).toISOString(), host_tool_at: new Date(Date.now()).toISOString() })
    expect(row).not.toHaveProperty('host_idle_at')
    expect(row.last_call_at).toBe(new Date(START).toISOString())
  })
})
