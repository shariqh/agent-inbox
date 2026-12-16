// test/shape.test.ts
// Issue #42 — the payload SHAPING layer for MCP reads, unit-tested in isolation.
//
// The rule it exists to enforce, and the one this file must never let slip:
//
//   AGENT-AUTHORED `context` is the only thing that may be trimmed. The HUMAN's
//   `annotation` (and their `reply`/`reply_context`) is never omitted, on any
//   path, under any option. #37 exists to get the human's words to an agent;
//   #42 must not undo it while saving tokens.
//
// src/shape.ts is a pure module on purpose: trimming is a SHAPING concern, not a
// storage one, so it lives beside src/mcp.ts rather than inside src/store.ts —
// and the viewer's /api/boards path never routes through it (pinned in
// test/viewer.test.ts).
import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { advanceBoardRow, openDb, upsertBoard, listBoards, annotateBoardRow, listPendingRows, markAnnotationDelivered, markRowHandled, markHandledDelivered, pinBoardRow, stopBoardRowWatch } from '../src/store.js'
import type { BoardWithRows } from '../src/store.js'
import { trimContext, makeContextLedger, deliverContext, shapeBoard, summariseBoard, rowKey, itemKey, agentItem, withSharedFiles } from '../src/shape.js'
import { issueRelations } from '../src/issue-graph.js'
import { at, row as snapRow, snapshot } from './issue-fixtures.js'
import { scratchDir } from './scratch.js'

const LONG = 'why this row exists, at the length agents are told to write. '.repeat(12)

function boardWith(rows: Array<{
  label: string
  status: 'blocked' | 'tracked' | 'done' | 'partial' | 'na'
  note?: string
  next_step?: string
  options?: Array<{ label: string; detail?: string; recommended?: boolean }>
  context?: string
}>): {
  db: ReturnType<typeof openDb>
  board: BoardWithRows
} {
  const db = openDb(join(scratchDir('shape-'), 'inbox.db'))
  upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'rollout', rows })
  return { db, board: listBoards(db)[0]! }
}

describe('trimContext — the shape swap', () => {
  it('replaces the context text with its size and leaves every other field byte-identical', () => {
    const row = { id: 'r1', label: 'Merge', note: 'ready', context: 'the long story', annotation: 'merge it' }
    const out = trimContext(row)
    expect(out).not.toHaveProperty('context')
    expect(out.context_chars).toBe('the long story'.length)
    expect(out).toEqual({ id: 'r1', label: 'Merge', note: 'ready', annotation: 'merge it', context_chars: 14 })
  })

  it('counts CHARACTERS, not bytes — a size hint the agent can reason about', () => {
    // 'é' is one character and two UTF-8 bytes: a byte count would say 20
    const out = trimContext({ context: 'é'.repeat(10) })
    expect(out.context_chars).toBe(10)
  })

  // What the number IS, exactly: String.length — UTF-16 code units. An astral
  // character (emoji, most CJK extensions, musical symbols) counts 2, so this is
  // a SIZE HINT, not a character count, and the pin exists because 'é' is BMP
  // and cannot tell the two apart. The tool descriptions say "UTF-16 code units,
  // so an emoji counts 2" in those words; if this assertion is ever changed, the
  // descriptions have to change with it.
  it('is String.length — UTF-16 code units, so an astral emoji counts 2 (#42 F6)', () => {
    expect(trimContext({ context: '😀'.repeat(10) }).context_chars).toBe(20)
    expect([...'😀'.repeat(10)]).toHaveLength(10) // 10 code points, 20 units — the number reports units
  })

  it('emits no field at all when there is no context — absence means "nothing to fetch"', () => {
    const out = trimContext({ label: 'x', context: '' })
    expect(out).toEqual({ label: 'x' })
    expect('context_chars' in out).toBe(false)
  })

  it('never touches the human’s annotation, reply, or reply_context', () => {
    const out = trimContext({ context: LONG, annotation: 'do it my way', reply: 'yes', reply_context: 'but canary first' })
    expect(out.annotation).toBe('do it my way')
    expect(out.reply).toBe('yes')
    expect(out.reply_context).toBe('but canary first')
  })
})

// WHOSE first time is it? Nothing here can answer that, and the tests say so.
// `annotation_seen_at` is per-ROW and `annotation_seen_by` is a CLIENT NAME
// shared by every sibling, so the persisted stamp cannot. Neither can the
// ledger: it is per-PROCESS, one stdio server is long-lived, and a subagent's
// calls are served by its parent's process — so a fan-out SHARES a ledger and
// the first sibling to poll consumes the delivery. What makes that safe is the
// recovery path, pinned below: `full` always returns the text.
describe('makeContextLedger — first delivery is per PROCESS', () => {
  it('hands the text over once, then reports it already delivered', () => {
    const ledger = makeContextLedger()
    expect(ledger.claim(rowKey('r1'), LONG)).toBe(true)
    expect(ledger.claim(rowKey('r1'), LONG)).toBe(false)
    expect(ledger.claim(rowKey('r1'), LONG)).toBe(false)
  })

  it('a DIFFERENT process starts empty — its own first delivery still carries the text', () => {
    const a = makeContextLedger()
    const b = makeContextLedger()
    expect(a.claim(rowKey('r1'), LONG)).toBe(true)
    expect(b.claim(rowKey('r1'), LONG)).toBe(true)
  })

  it('re-ships when the TEXT changes — new text was never delivered', () => {
    const ledger = makeContextLedger()
    expect(ledger.claim(rowKey('r1'), 'first draft')).toBe(true)
    expect(ledger.claim(rowKey('r1'), 'rewritten')).toBe(true)
    expect(ledger.claim(rowKey('r1'), 'rewritten')).toBe(false)
  })

  it('namespaces rows and items so two ids can never collide', () => {
    const ledger = makeContextLedger()
    expect(rowKey('x')).not.toBe(itemKey('x'))
    expect(ledger.claim(rowKey('x'), LONG)).toBe(true)
    expect(ledger.claim(itemKey('x'), LONG)).toBe(true)
  })

  it('claims nothing for an empty context — there is nothing to hand over', () => {
    const ledger = makeContextLedger()
    expect(ledger.claim(rowKey('r1'), '')).toBe(false)
  })
})

describe('deliverContext — first delivery carries it, re-delivery does not', () => {
  it('ships the context once per process and the size thereafter', () => {
    const ledger = makeContextLedger()
    const row = { row_id: 'r1', annotation: 'merge it', context: LONG }
    const first = deliverContext(row, rowKey(row.row_id), ledger)
    expect(first).toHaveProperty('context', LONG)
    const second = deliverContext(row, rowKey(row.row_id), ledger)
    expect(second).not.toHaveProperty('context')
    expect((second as { context_chars: number }).context_chars).toBe(LONG.length)
  })

  it('re-delivers the human’s annotation IN FULL every single time (constraint A)', () => {
    const ledger = makeContextLedger()
    const row = { row_id: 'r1', annotation: 'merge it — but rebase first', context: LONG }
    for (let i = 0; i < 5; i++) {
      expect(deliverContext(row, rowKey(row.row_id), ledger).annotation).toBe('merge it — but rebase first')
    }
  })

  // THE RECOVERY GUARANTEE (#42 F2/F3). The ledger is per-PROCESS and a fan-out
  // shares it, so "already delivered" can be true of a sibling and false of you:
  // the manager below is handed `context_chars` for text it has never seen.
  // Because that is unfixable — MCP gives no subagent identity to key on — the
  // loss must be RECOVERABLE instead, and this is the pin that makes the ledger
  // an optimisation rather than a delivery guarantee it cannot keep.
  it('full: true returns the text however drained the ledger is — the loss is always recoverable', () => {
    const ledger = makeContextLedger() // one process, shared by a manager and its subagents
    const row = { row_id: 'r1', annotation: 'merge it', context: LONG }
    deliverContext(row, rowKey(row.row_id), ledger) // a sibling polls first and consumes the delivery
    expect(deliverContext(row, rowKey(row.row_id), ledger)).not.toHaveProperty('context')
    for (let i = 0; i < 3; i++) {
      expect(deliverContext(row, rowKey(row.row_id), ledger, { full: true })).toHaveProperty('context', LONG)
    }
  })

  it('recovers an ITEM’s context too — pending() is the only read items have', () => {
    const ledger = makeContextLedger()
    const item = { id: 'i1', reply: 'go ahead', context: LONG }
    deliverContext(item, itemKey(item.id), ledger)
    expect(deliverContext(item, itemKey(item.id), ledger)).not.toHaveProperty('context')
    expect(deliverContext(item, itemKey(item.id), ledger, { full: true })).toHaveProperty('context', LONG)
  })

  it('a full delivery is still a delivery — the next ordinary poll does not re-ship it', () => {
    const ledger = makeContextLedger()
    const row = { row_id: 'r1', context: LONG }
    expect(deliverContext(row, rowKey(row.row_id), ledger, { full: true })).toHaveProperty('context', LONG)
    expect(deliverContext(row, rowKey(row.row_id), ledger)).not.toHaveProperty('context')
  })

  it('full: false is the default shape, not a second hatch', () => {
    const ledger = makeContextLedger()
    const row = { row_id: 'r1', context: LONG }
    deliverContext(row, rowKey(row.row_id), ledger)
    expect(deliverContext(row, rowKey(row.row_id), ledger, { full: false })).not.toHaveProperty('context')
  })
})

describe('shapeBoard — board_get({title})', () => {
  it('omits row context by default and reports its size instead', () => {
    const { board } = boardWith([{
      label: 'Merge', status: 'blocked', note: 'ready',
      next_step: 'Approve the merge.', context: LONG,
    }])
    const out = shapeBoard(board, { ledger: makeContextLedger() })
    expect(out.rows[0]).not.toHaveProperty('context')
    expect((out.rows[0] as { context_chars: number }).context_chars).toBe(LONG.length)
    expect(out.rows[0]!.note).toBe('ready') // the one-line summary always rides along
    expect(out.rows[0]!.next_step).toBe('Approve the merge.')
    expect(out.title).toBe('rollout')
    expect(out.progress.total).toBe(1)
  })

  it('full: true returns the real text', () => {
    const { board } = boardWith([{ label: 'Merge', status: 'blocked', context: LONG }])
    const out = shapeBoard(board, { full: true, ledger: makeContextLedger() })
    expect((out.rows[0] as { context: string }).context).toBe(LONG)
  })

  it('never sends action history to agents, only its count', () => {
    const { db, board } = boardWith([{
      label: 'Merge',
      status: 'blocked',
      note: 'ready',
      next_step: 'Choose.',
      context: LONG,
    }])
    annotateBoardRow(db, board.rows[0]!.id, 'yes')
    const answered = listBoards(db)[0]!.rows[0]!
    const answeredBoard = listBoards(db)[0]!
    advanceBoardRow(db, {
      project: 'p',
      title: 'rollout',
      label: 'Merge',
      expectedBoardVersion: answeredBoard.revision,
      expectedRevision: answered.revision,
      note: 'approved',
      next_step: 'Do the next task.',
      action_owner: 'task',
      impact: 'Moves the rollout forward.',
    })
    const fresh = listBoards(db)[0]!
    for (const opts of [{ ledger: makeContextLedger() }, { full: true, ledger: makeContextLedger() }]) {
      const out = shapeBoard(fresh, opts)
      expect(out.rows[0]).not.toHaveProperty('history')
      expect(out.rows[0]).toHaveProperty('history_count', 1)
    }
  })

  it('full: true records the delivery, so pending() does not re-ship what this session just read', () => {
    const { board } = boardWith([{ label: 'Merge', status: 'blocked', context: LONG }])
    const ledger = makeContextLedger()
    shapeBoard(board, { full: true, ledger })
    const row = { row_id: board.rows[0]!.id, context: LONG }
    expect(deliverContext(row, rowKey(row.row_id), ledger)).not.toHaveProperty('context')
  })

  it('the DEFAULT form claims nothing — it handed no text over, so pending() still must', () => {
    const { board } = boardWith([{ label: 'Merge', status: 'blocked', context: LONG }])
    const ledger = makeContextLedger()
    shapeBoard(board, { ledger })
    const row = { row_id: board.rows[0]!.id, context: LONG }
    expect(deliverContext(row, rowKey(row.row_id), ledger)).toHaveProperty('context', LONG)
  })

  it('carries the human’s annotation and its delivery stamps in BOTH forms', () => {
    const { db, board } = boardWith([{ label: 'Merge', status: 'blocked', context: LONG }])
    annotateBoardRow(db, board.rows[0]!.id, 'merge it')
    const fresh = listBoards(db)[0]!
    for (const opts of [{ ledger: makeContextLedger() }, { full: true, ledger: makeContextLedger() }]) {
      const out = shapeBoard(fresh, opts)
      expect(out.rows[0]!.annotation).toBe('merge it')
      expect(out.rows[0]!.annotation_unseen).toBe(true)
    }
  })
})

describe('summariseBoard — board_get() with no title', () => {
  it('keeps title, label, status, note and the human’s annotation; drops row context', () => {
    const { db, board } = boardWith([
      {
        label: 'Merge', status: 'blocked', note: 'ready when you are',
        next_step: 'Approve the merge.',
        options: [{ label: 'Merge', recommended: true }, { label: 'Hold' }],
        context: LONG,
      },
      { label: 'QA', status: 'tracked', context: LONG },
    ])
    annotateBoardRow(db, board.rows[0]!.id, 'merge it')
    markAnnotationDelivered(db, board.rows[0]!.id, listBoards(db)[0]!.rows[0]!.annotated_at, 'claude-code')
    const out = summariseBoard(listBoards(db)[0]!)

    expect(out.title).toBe('rollout')
    expect(out.rows.map((r) => r.label)).toEqual(['Merge', 'QA'])
    expect(out.rows[0]!.status).toBe('blocked')
    expect(out.rows[0]!.note).toBe('ready when you are')
    expect(out.rows[0]!.next_step).toBe('Approve the merge.')
    expect(out.rows[0]!.options?.map((option) => option.label)).toEqual(['Merge', 'Hold'])
    expect(out.rows[0]!.annotation).toBe('merge it')
    expect(out.rows[0]!.annotation_seen_by).toBe('claude-code')
    expect(out.rows[0]!.annotation_unseen).toBe(false)
    expect(JSON.stringify(out)).not.toContain('why this row exists') // no row context anywhere
    expect(out.rows[0]!.context_chars).toBe(LONG.length)
  })

  // The summary's whole job is "what are my boards" — how far along each one is
  // answers half of that in nine numbers, and it is the one field here that a
  // mutation could blank without any other assertion noticing (#42 F4).
  it('carries the board’s real progress, not a placeholder', () => {
    const { board } = boardWith([
      { label: 'a', status: 'done' },
      { label: 'b', status: 'partial' },
      { label: 'c', status: 'blocked' },
      { label: 'd', status: 'na' },
    ])
    expect(summariseBoard(board).progress).toEqual({
      done: 1, partial: 1, missing: 0, tracked: 0, na: 1, blocked: 1,
      total: 4, countable: 3, fraction: 0.5,
    })
  })

  it('spends nothing on absent fields — no empty note, no null annotation block', () => {
    const { board } = boardWith([{ label: 'QA', status: 'tracked' }])
    const out = summariseBoard(board)
    expect(out.rows[0]).toMatchObject({ label: 'QA', status: 'tracked', action_version: 1 })
    expect(out.rows[0]!.updated_at).toMatch(/^\d{4}-/)
    expect(out.rows[0]!.action_started_at).toMatch(/^\d{4}-/)
  })

  // #36 — the mark is the human's word too. A summary that dropped it would send
  // an agent back to board_get for the one fact that decides what it does next.
  it('carries the handled mark and its delivery stamps when the row has one', () => {
    const { db, board } = boardWith([{ label: 'Paddle', status: 'blocked', note: '~15 min KYC' }])
    markRowHandled(db, board.rows[0]!.id)
    markHandledDelivered(db, board.rows[0]!.id, listBoards(db)[0]!.rows[0]!.handled_at, 'claude-code')
    const out = summariseBoard(listBoards(db)[0]!)
    expect(out.rows[0]!.handled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(out.rows[0]!.handled_seen_by).toBe('claude-code')
  })

  // #217 — an agent surveying its boards should see that the human said "I'll
  // take a while" rather than expect a watcher to wake it; others pay nothing.
  it('carries the human’s watch stop only on a row that has one', () => {
    const { db, board } = boardWith([
      { label: 'Install test', status: 'blocked', note: 'Install 1.4' },
      { label: 'Sign', status: 'blocked', note: 'Sign 1.4' },
    ])
    const row = board.rows[0]!
    expect(stopBoardRowWatch(db, row.id, null, row.revision, board.revision)).toBe(true)
    const out = summariseBoard(listBoards(db)[0]!)
    expect(out.rows[0]).toMatchObject({ watch_stopped_at: expect.stringMatching(/^\d{4}-/), watch_stopped_until: null })
    expect(out.rows[1]).not.toHaveProperty('watch_stopped_at')
    expect(out.rows[1]).not.toHaveProperty('watch_stopped_until')
  })

  // #247 — likewise a pin: the human set the ask aside, with no time. Shown
  // beside a snooze; a row without one pays nothing.
  it('carries the human’s pin only on a row that has one', () => {
    const { db, board } = boardWith([
      { label: 'Install test', status: 'blocked', note: 'Install 1.5' },
      { label: 'Sign', status: 'blocked', note: 'Sign 1.5' },
    ])
    const row = board.rows[0]!
    expect(pinBoardRow(db, row.id, true, row.revision, board.revision)).toBe(true)
    const out = summariseBoard(listBoards(db)[0]!)
    expect(out.rows[0]).toMatchObject({ pinned_at: expect.stringMatching(/^\d{4}-/) })
    expect(out.rows[1]).not.toHaveProperty('pinned_at')
  })

  it('an unmarked row spends nothing on the mark either — no three null fields', () => {
    const { db, board } = boardWith([{ label: 'QA', status: 'tracked' }])
    void board
    expect(summariseBoard(listBoards(db)[0]!).rows[0]).toMatchObject({
      label: 'QA', status: 'tracked', action_version: 1,
    })
  })

  it('delivers no context, so it claims nothing from the ledger (it cannot starve a later poll)', () => {
    const { db, board } = boardWith([{ label: 'Merge', status: 'blocked', context: LONG }])
    annotateBoardRow(db, board.rows[0]!.id, 'merge it')
    const ledger = makeContextLedger()
    summariseBoard(listBoards(db)[0]!)
    const pending = listPendingRows(db, 'p')[0]!
    expect(deliverContext(pending, rowKey(pending.row_id), ledger)).toHaveProperty('context', LONG)
  })
})

// The blanket sweep: whatever else a read path does to a payload, the human's
// words come out the other side intact. This is the test that fails if ANY
// shaping function is ever taught to drop an annotation.
describe('constraint A — no shaping path may drop the human’s annotation', () => {
  it('every MCP-read shape carries the exact annotation text', () => {
    const { db, board } = boardWith([{ label: 'Merge', status: 'blocked', note: 'ready', context: LONG }])
    annotateBoardRow(db, board.rows[0]!.id, 'merge it — but rebase first')
    const fresh = listBoards(db)[0]!
    const pending = listPendingRows(db, 'p')[0]!
    const ledger = makeContextLedger()

    const payloads: unknown[] = [
      shapeBoard(fresh, { ledger: makeContextLedger() }),
      shapeBoard(fresh, { full: true, ledger: makeContextLedger() }),
      summariseBoard(fresh),
      deliverContext(pending, rowKey(pending.row_id), ledger), // first delivery
      deliverContext(pending, rowKey(pending.row_id), ledger), // re-delivery
      deliverContext(pending, rowKey(pending.row_id), ledger, { full: true }), // the recovery hatch
      trimContext(pending),
    ]
    for (const p of payloads) expect(JSON.stringify(p)).toContain('merge it — but rebase first')
  })

  // #36's half of the same constraint: the mark is a human-authored fact with no
  // text to search for, so a shaping path could drop it without tripping the
  // sweep above. Pin it by name.
  it('every MCP-read shape carries the handled mark', () => {
    const { db, board } = boardWith([{ label: 'Paddle', status: 'blocked', note: 'KYC', context: LONG }])
    markRowHandled(db, board.rows[0]!.id)
    const fresh = listBoards(db)[0]!
    const stamp = fresh.rows[0]!.handled_at!
    const pending = listPendingRows(db, 'p')[0]!
    const ledger = makeContextLedger()

    const payloads: unknown[] = [
      shapeBoard(fresh, { ledger: makeContextLedger() }),
      shapeBoard(fresh, { full: true, ledger: makeContextLedger() }),
      summariseBoard(fresh),
      deliverContext(pending, rowKey(pending.row_id), ledger),
      deliverContext(pending, rowKey(pending.row_id), ledger),
      deliverContext(pending, rowKey(pending.row_id), ledger, { full: true }),
      trimContext(pending),
    ]
    for (const p of payloads) expect(JSON.stringify(p)).toContain(stamp)
  })
})

// Issue #103 PR2 (§10, Q5): a titled read echoes each explicit link as the
// normalized string and adds `issue_rel`, keys and counts only, when the
// cache knows something. The title-less summary and pending() stay unchanged.
describe('issue links and issue_rel — titled board_get only (#103 PR2)', () => {
  const REPO = 'shariqh/agent-inbox'
  function linkedBoard() {
    const db = openDb(join(scratchDir('shape-issue-'), 'inbox.db'))
    upsertBoard(db, {
      project: 'p', stream: 's', agent: 'a', title: 'AHP', issuePin: { repo: REPO, number: 117 },
      rows: [
        { label: 'Input', status: 'tracked', issue: { repo: REPO, number: 120 } },
        { label: 'Unknown', status: 'tracked', issue: { repo: REPO, number: 999 } },
        { label: 'Plain', status: 'partial' },
      ],
    })
    return { db, board: listBoards(db)[0]! }
  }
  const snapshots = [
    snapRow(`${REPO}#117`, snapshot(`${REPO}#117`, { children: [`${REPO}#120`, `${REPO}#121`], total: 10, completed: 3 }), at(50)),
    snapRow(`${REPO}#120`, snapshot(`${REPO}#120`, { ancestors: [`${REPO}#117`] }), at(10)),
  ]

  it('issueRelations: keys and counts, freshness, and no titles; nothing for an uncached key', () => {
    const rel = issueRelations(snapshots, [`${REPO}#117`, `${REPO}#120`, `${REPO}#999`], Date.parse(at(60)))
    expect(Object.fromEntries(rel)).toEqual({
      [`${REPO}#117`]: { key: `${REPO}#117`, children: { total: 10, done: 3 }, checked_at: at(50), stale: false, unavailable: false },
      [`${REPO}#120`]: { key: `${REPO}#120`, parent: `${REPO}#117`, children: { total: 0, done: 0 }, checked_at: at(10), stale: true, unavailable: false },
    })
    expect(JSON.stringify(Object.fromEntries(rel))).not.toMatch(/Title of/)
  })

  it('issueRelations: an unavailable hierarchy, a hard failure and a week-old snapshot say unavailable and draw nothing', () => {
    const rel = issueRelations([
      snapRow(`${REPO}#1`, snapshot(`${REPO}#1`, { unavailable: true }), at(55)),
      snapRow(`${REPO}#2`, null, null, { error: 'not-found', checkedAt: at(56) }),
      snapRow(`${REPO}#3`, snapshot(`${REPO}#3`, { children: [`${REPO}#4`] }), at(-8 * 24 * 60), { checkedAt: at(58) }),
      snapRow(`${REPO}#5`, null, null, { error: 'offline', checkedAt: at(57) }),
    ], [`${REPO}#1`, `${REPO}#2`, `${REPO}#3`, `${REPO}#5`], Date.parse(at(60)))
    expect(rel.get(`${REPO}#1`)).toEqual({ key: `${REPO}#1`, checked_at: at(55), stale: false, unavailable: true })
    // nothing was ever fetched successfully, so nothing is fresh
    expect(rel.get(`${REPO}#2`)).toEqual({ key: `${REPO}#2`, checked_at: at(56), stale: true, unavailable: true })
    expect(rel.get(`${REPO}#3`)).toEqual({ key: `${REPO}#3`, checked_at: at(58), stale: true, unavailable: true })
    // a soft failure before any success cached nothing
    expect(rel.has(`${REPO}#5`)).toBe(false)
  })

  it('shapeBoard echoes links as strings and carries issue_rel only where given; raw link columns never reach the agent', () => {
    const { board } = linkedBoard()
    const rel = issueRelations(snapshots, [`${REPO}#117`, `${REPO}#120`, `${REPO}#999`], Date.parse(at(60)))
    const input = board.rows.find((r) => r.label === 'Input')!
    const out = shapeBoard(board, {
      ledger: makeContextLedger(),
      issues: { plan: rel.get(`${REPO}#117`), rows: new Map([[input.id, rel.get(`${REPO}#120`)!]]) },
    })
    expect(out).toMatchObject({ issue: `${REPO}#117`, issue_rel: { key: `${REPO}#117`, children: { total: 10, done: 3 } } })
    const byLabel = (label: string) => out.rows.find((r) => r.label === label)!
    expect(byLabel('Input')).toMatchObject({ issue: `${REPO}#120`, issue_rel: { parent: `${REPO}#117` } })
    expect(byLabel('Unknown')).toMatchObject({ issue: `${REPO}#999` })
    expect(byLabel('Unknown')).not.toHaveProperty('issue_rel')
    expect(byLabel('Plain')).not.toHaveProperty('issue')
    const text = JSON.stringify(out)
    expect(text).not.toMatch(/issue_pin_repo|issue_pin_number|issue_repo|"issue_number"|Title of/)

    // no cache: no issue_rel anywhere, the links still echo
    const bare = shapeBoard(board, { ledger: makeContextLedger() })
    expect(bare).toMatchObject({ issue: `${REPO}#117` })
    expect(JSON.stringify(bare)).not.toMatch(/issue_rel/)
  })

  it('an unlinked board keeps its previous key order, rows where they always were', () => {
    const { board } = boardWith([{ label: 'Plain', status: 'tracked' }])
    const { issue_pin_repo: _repo, issue_pin_number: _number, repo_root: _root, session: _session, person: _person, ...before } = { ...board, rows: [] }
    // the unset link columns and the unread time are left out of a titled read; the rest keeps its order
    const { last_read_at: _read, repo: _r, issue_ref: _i, head_repo: _h, ...kept } = before
    expect(Object.keys(shapeBoard(board, { ledger: makeContextLedger() }))).toEqual(Object.keys(kept))
    expect(Object.keys(shapeBoard(board, { full: true, ledger: makeContextLedger() }))).toEqual(Object.keys(before))
  })

  it('the title-less summary carries neither links nor issue_rel', () => {
    const { board } = linkedBoard()
    expect(JSON.stringify(summariseBoard(board))).not.toMatch(/issue/)
  })
})

// Issue #324 — the folder an item or a plan was written from is for the viewer
// alone, which resolves repo-relative paths against it. No agent read carries
// it: not pending()'s items, not a titled board_get, not the summary.
describe('the repository folder never reaches an agent (#324)', () => {
  const ROOT = '/Users/s/Development/agent-inbox'

  it('shapeBoard and summariseBoard drop it from the plan, and agentItem from an item', () => {
    const db = openDb(join(scratchDir('shape-root-'), 'inbox.db'))
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'plan', repoRoot: ROOT, rows: [{ label: 'Row', status: 'tracked', context: LONG }] })
    const board = listBoards(db)[0]!
    expect(board.repo_root).toBe(ROOT)
    for (const out of [shapeBoard(board, { ledger: makeContextLedger() }), shapeBoard(board, { full: true, ledger: makeContextLedger() }), summariseBoard(board)]) {
      expect(out).not.toHaveProperty('repo_root')
      expect(JSON.stringify(out)).not.toContain(ROOT)
    }
    const item = { id: 'i1', title: 'q', context: LONG, repo: 'o/n', repo_root: ROOT }
    expect(agentItem(item)).toEqual({ id: 'i1', title: 'q', context: LONG, repo: 'o/n' })
  })
})

// Issue #306 — a plan's `session` is the writing server's presence id, for the
// Dashboard's lanes alone. No agent read carries it.
describe('the plan’s writing session never reaches an agent (#306)', () => {
  it('shapeBoard and summariseBoard drop it', () => {
    const db = openDb(join(scratchDir('shape-session-'), 'inbox.db'))
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'plan', session: 'mcp-1234', rows: [{ label: 'Row', status: 'tracked' }] })
    const board = listBoards(db)[0]!
    expect(board.session).toBe('mcp-1234')
    for (const out of [shapeBoard(board, { ledger: makeContextLedger() }), shapeBoard(board, { full: true, ledger: makeContextLedger() }), summariseBoard(board)]) {
      expect(out).not.toHaveProperty('session')
      expect(JSON.stringify(out)).not.toContain('mcp-1234')
    }
  })
})

// The shared location (§10): a card the hub copied a file for gains shared_files, after the shaping
describe('withSharedFiles — shared copies on pending and a titled board_get', () => {
  const files = new Map([['b', [{ path: '/tmp/x/spec.md', state: 'shared' as const, link: 'https://drive.google.com/file/d/1/view' }]], ['c', []]])

  it('adds shared_files only to an entry with copies, leaving the rest and the order as they are', () => {
    const list = [{ id: 'a', title: 'one' }, { id: 'b', title: 'two' }, { id: 'c', title: 'three' }]
    const out = withSharedFiles(list, (x) => x.id, files)
    expect(out).toEqual([
      { id: 'a', title: 'one' },
      { id: 'b', title: 'two', shared_files: [{ path: '/tmp/x/spec.md', state: 'shared', link: 'https://drive.google.com/file/d/1/view' }] },
      { id: 'c', title: 'three' },
    ])
    expect(out[0]).toBe(list[0])
    expect(list[1]).not.toHaveProperty('shared_files')
  })

  it('returns the same list when nothing was copied', () => {
    const list = [{ row_id: 'r1' }]
    expect(withSharedFiles(list, (x) => x.row_id, new Map())).toBe(list)
  })
})
