import { describe, it, expect } from 'vitest'
import {
  classifyLiveness,
  isBlockedRowAttention,
  humanActedOnRow,
  awaitingAgentRows,
  isAskingQuestion,
  isAskingItem,
  isOpenHandoff,
  isWaitingAsk,
  laterEntries,
  attentionEntries,
  staleEntries,
  attentionCount,
  countsByProject,
  sortNeedsYou,
  STALE_MS,
  ESCALATE_MS,
  NOTE_AGE_MS,
  isOthersApproval,
  othersEntries,
} from '../public/attention.js'
import type { AttentionEntry, AttentionItem, AttentionBoard } from '../public/attention.js'
import { repliedEntries } from '../public/rowview.js'

const NOW = Date.parse('2026-07-24T12:00:00Z')

function item(id: string, over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id,
    project: 'api',
    kind: 'question',
    reply: null,
    session: null,
    created_at: '2026-07-24T11:00:00Z',
    ...over,
  }
}

const board: AttentionBoard = {
  id: 'b1',
  project: 'web',
  title: 'Rollout',
  rows: [
    { id: 'r1', label: 'deploy', status: 'blocked', annotation: null, annotation_unseen: false },
    { id: 'r2', label: 'dns', status: 'blocked', annotation: 'use cloudflare', annotation_unseen: false, annotation_seen_at: '2026-07-24T11:50:00Z' },
    { id: 'r3', label: 'certs', status: 'blocked', annotation: 'wildcard please', annotation_unseen: true, annotation_seen_at: null },
    { id: 'r4', label: 'smoke', status: 'done', annotation: null, annotation_unseen: false },
  ],
}

// Issue #36's shape, kept apart from `board` above so the #37 assertions keep
// asserting exactly what they always did. Every row here is a TASK the human was
// asked to go and do — which is what `blocked` turned out to mean in the wild —
// so the answer is a `handled_at` mark, not words.
const taskBoard: AttentionBoard = {
  id: 'b2',
  project: 'ops',
  title: 'Wave 0',
  rows: [
    { id: 't1', label: 'Paddle account', status: 'blocked', annotation: null, annotation_unseen: false },
    { id: 't2', label: 'Notion integration', status: 'blocked', annotation: null, annotation_unseen: false, handled_at: '2026-07-24T11:40:00Z' },
    { id: 't3', label: 'hero demo', status: 'blocked', annotation: null, annotation_unseen: false, handled_at: '2026-07-24T11:45:00Z', handled_seen_at: '2026-07-24T11:50:00Z' },
    { id: 't4', label: 'both', status: 'blocked', annotation: 'and I emailed them', annotation_unseen: true, handled_at: '2026-07-24T11:55:00Z' },
    { id: 't5', label: 'shipped', status: 'done', annotation: null, annotation_unseen: false, handled_at: '2026-07-24T11:30:00Z' },
  ],
}

describe('humanActedOnRow', () => {
  it('is true for an annotation, true for a mark, true for both, false for neither', () => {
    expect(humanActedOnRow(taskBoard.rows[0]!)).toBe(false)
    expect(humanActedOnRow(taskBoard.rows[1]!)).toBe(true)
    expect(humanActedOnRow(taskBoard.rows[3]!)).toBe(true)
    expect(humanActedOnRow(board.rows[1]!)).toBe(true)
  })

  it('an empty-string mark is no mark, exactly like an empty annotation', () => {
    expect(humanActedOnRow({ id: 'x', label: 'x', status: 'blocked', annotation: '', annotation_unseen: false, handled_at: '' })).toBe(false)
  })

  it('says nothing about status — that is the caller’s half of the rule', () => {
    expect(humanActedOnRow(taskBoard.rows[4]!)).toBe(true)
  })
})

// #36 requirement 2. Before this, the human's ONLY lever on a blocked row was a
// text box, and none of the four live blocked rows was a question — so a task
// they had actually gone and done stayed in the badge until an agent flipped the
// status, and if that session was over, forever.
describe('isBlockedRowAttention with the handled mark (#36)', () => {
  it('still counts a blocked row nobody has answered or done', () => {
    expect(isBlockedRowAttention(taskBoard.rows[0]!)).toBe(true)
  })
  it('drops a blocked row the human marked handled, with no agent round-trip', () => {
    expect(isBlockedRowAttention(taskBoard.rows[1]!)).toBe(false)
  })
  it('drops it whether or not an agent has collected the mark', () => {
    expect(isBlockedRowAttention(taskBoard.rows[2]!)).toBe(false)
  })
  it('an empty-string mark leaves the row in the badge', () => {
    expect(isBlockedRowAttention({ id: 'x', label: 'x', status: 'blocked', annotation: null, annotation_unseen: false, handled_at: '' })).toBe(true)
  })
})

// Requirement 3, the rule the whole surface turns on: NEVER remove the signal —
// relabel it. A marked row leaves the badge and lands in the awaiting-pickup
// foot, and only an agent flipping the status takes it off screen.
describe('awaitingAgentRows with the handled mark (#36)', () => {
  it('holds the marked blocked rows the badge just dropped', () => {
    expect(awaitingAgentRows([taskBoard]).map((e) => e.row.id)).toEqual(['t2', 't3', 't4'])
  })
  it('does not hold a marked row that is no longer blocked — the agent acknowledged it', () => {
    expect(awaitingAgentRows([taskBoard]).map((e) => e.row.id)).not.toContain('t5')
  })
  it('the two sets stay disjoint and together still cover every blocked row', () => {
    const attn = attentionEntries([], [taskBoard], NOW, new Set()).map((e) => (e.kind === 'row' ? e.row.id : ''))
    const foot = awaitingAgentRows([taskBoard]).map((e) => e.row.id)
    expect(attn.filter((id) => foot.includes(id))).toEqual([])
    expect([...attn, ...foot].sort()).toEqual(['t1', 't2', 't3', 't4'])
  })
})

describe('sortNeedsYou with the handled mark (#36)', () => {
  it('sinks a marked row below an unanswered one, into the same foot as an annotated row', () => {
    const entries: AttentionEntry[] = [
      { kind: 'row', row: taskBoard.rows[1]!, board: taskBoard },   // marked
      { kind: 'row', row: taskBoard.rows[0]!, board: taskBoard },   // still asking
      { kind: 'row', row: board.rows[2]!, board },                  // annotated
    ]
    expect(sortNeedsYou(entries, NOW).map((e) => (e.kind === 'row' ? e.row.id : ''))).toEqual(['t1', 't2', 'r3'])
  })
})

describe('constants', () => {
  it('are the spec durations', () => {
    expect(STALE_MS).toBe(72 * 60 * 60 * 1000)
    expect(ESCALATE_MS).toBe(60 * 60 * 1000)
    expect(NOTE_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000)
  })
})

describe('classifyLiveness', () => {
  it('is waiting when the asking session is still live', () => {
    expect(classifyLiveness(item('a', { session: 's1' }), NOW, new Set(['s1']))).toBe('waiting')
  })
  it('is parked when no live session but younger than 72h', () => {
    expect(classifyLiveness(item('a', { session: 's1' }), NOW, new Set(['s2']))).toBe('parked')
    expect(classifyLiveness(item('a', { session: null }), NOW, new Set())).toBe('parked')
  })
  it('is stale when no live session and older than 72h', () => {
    const old = item('a', { created_at: new Date(NOW - STALE_MS - 1000).toISOString() })
    expect(classifyLiveness(old, NOW, new Set())).toBe('stale')
  })
  it('exactly 72h old is still parked, not stale', () => {
    const edge = item('a', { created_at: new Date(NOW - STALE_MS).toISOString() })
    expect(classifyLiveness(edge, NOW, new Set())).toBe('parked')
  })
  it('a live session beats age — an old item with a live agent is waiting', () => {
    const old = item('a', { session: 's1', created_at: new Date(NOW - STALE_MS - 1000).toISOString() })
    expect(classifyLiveness(old, NOW, new Set(['s1']))).toBe('waiting')
  })
  it('accepts an array of session ids as well as a Set', () => {
    expect(classifyLiveness(item('a', { session: 's1' }), NOW, ['s1'])).toBe('waiting')
  })
  // Documentation of intent for the #10 backstop, not a new mechanism: hook
  // items carry a Claude Code HARNESS session id, and `activity.session` only
  // ever holds a randomUUID minted by the MCP server. The join therefore always
  // misses, which is exactly what keeps a backstop out of 'waiting' — it is
  // 'parked', then 'stale' past STALE_MS — and so unable to escalate a rail
  // badge, however long the terminal stays blocked.
  it('a hook backstop, whose session id is from the harness id space, is parked', () => {
    const harness = item('h', { session: 'a1b2c3d4-claude-code-session', created_at: new Date(NOW - ESCALATE_MS * 6).toISOString() })
    expect(classifyLiveness(harness, NOW, new Set(['mcp-uuid-1', 'mcp-uuid-2']))).toBe('parked')
    expect(countsByProject([harness], [], NOW, new Set(['mcp-uuid-1']))).toEqual(new Map([['api', { total: 1, escalated: 0 }]]))
  })
})

// ── issues #36 + #37 ────────────────────────────────────────────────────────
// The human's ANSWER leaves the badge immediately; whether an agent picked it up
// is the agent's state, not the human's to-do. That is not a new rule — it is
// exactly what items already do (isAskingQuestion goes false the moment `reply`
// is non-empty; pickup is irrelevant to the count), and the un-picked-up state is
// relabeled rather than deleted (repliedEntries' dimmed foot).
//
// The old rule also made `annotation_unseen` — board mark-seen state written by
// a completely different process — an input to the badge, which is how a note
// could silently stop escalating a day later because some agent called
// board_get. Dropping that dependency removes the whole class of bug.
describe('isBlockedRowAttention', () => {
  it('counts a blocked row with no annotation — nobody has answered it', () => {
    expect(isBlockedRowAttention(board.rows[0]!)).toBe(true)
  })
  it('does NOT count a blocked row the human annotated and an agent picked up', () => {
    expect(isBlockedRowAttention(board.rows[1]!)).toBe(false)
  })
  it('does NOT count one whose annotation is still undelivered either — the human already acted', () => {
    // the old rule kept this in the badge, so annotating (the only lever the
    // viewer offers) never moved the number and the row was unclearable (#36)
    expect(isBlockedRowAttention(board.rows[2]!)).toBe(false)
  })
  it('ignores non-blocked rows', () => {
    expect(isBlockedRowAttention(board.rows[3]!)).toBe(false)
  })
  it('treats an empty-string annotation as no annotation', () => {
    expect(isBlockedRowAttention({ id: 'x', label: 'x', status: 'blocked', annotation: '', annotation_unseen: false })).toBe(true)
  })
  it('no longer reads annotation_unseen at all — board mark-seen state cannot move the badge', () => {
    const base = { id: 'x', label: 'x', status: 'blocked', annotation: 'answered' }
    expect(isBlockedRowAttention({ ...base, annotation_unseen: true })).toBe(false)
    expect(isBlockedRowAttention({ ...base, annotation_unseen: false })).toBe(false)
  })
})

// The other half of "never remove the signal — relabel it truthfully": the rows
// that LEFT the badge above are not gone, they are a separate rendered set, the
// exact shape repliedEntries has for items. Same module, so there is still ONE
// place that knows what a blocked row means (tenet 3).
describe('awaitingAgentRows', () => {
  it('holds exactly the annotated blocked rows the badge dropped', () => {
    expect(awaitingAgentRows([board]).map((e) => e.row.id)).toEqual(['r2', 'r3'])
  })
  it('carries the owning board, like every other row entry', () => {
    expect(awaitingAgentRows([board])[0]!.board.title).toBe('Rollout')
  })
  it('the two sets are disjoint and together cover every blocked row', () => {
    const attn = attentionEntries([], [board], NOW, new Set()).map((e) => (e.kind === 'row' ? e.row.id : ''))
    const foot = awaitingAgentRows([board]).map((e) => e.row.id)
    expect(attn.filter((id) => foot.includes(id))).toEqual([])
    expect([...attn, ...foot].sort()).toEqual(['r1', 'r2', 'r3'])
  })
  it('suppresses a closed project, exactly as the attention set does (issue #32)', () => {
    expect(awaitingAgentRows([board], ['web'])).toEqual([])
    expect(awaitingAgentRows([board], new Set(['web']))).toEqual([])
    expect(awaitingAgentRows([board], []).length).toBe(2)
  })
  it('tolerates missing input the way attentionEntries does', () => {
    expect(awaitingAgentRows(undefined)).toEqual([])
    expect(awaitingAgentRows([{ id: 'b', project: 'p', rows: undefined } as unknown as AttentionBoard])).toEqual([])
  })
})

describe('attentionEntries', () => {
  const items = [
    item('q1', { session: 's1', created_at: '2026-07-24T10:00:00Z' }),
    item('q2', { created_at: '2026-07-24T09:00:00Z' }),
    item('qStale', { created_at: '2026-07-20T00:00:00Z' }),
    item('qAnswered', { reply: 'yes' }),
    item('n1', { kind: 'note' }),
  ]
  const live = new Set(['s1'])

  it('includes unanswered non-stale questions with their liveness, plus UNANSWERED blocked rows', () => {
    const e = attentionEntries(items, [board], NOW, live)
    expect(e.map((x) => (x.kind === 'row' ? `row:${x.row.id}` : x.item.id))).toEqual(['q1', 'q2', 'row:r1'])
    const first = e[0]!
    expect(first.kind).toBe('item')
    if (first.kind === 'item') expect(first.liveness).toBe('waiting')
  })
  it('excludes stale, answered, and non-question items', () => {
    const ids = attentionEntries(items, [board], NOW, live).map((x) => (x.kind === 'item' ? x.item.id : ''))
    expect(ids).not.toContain('qStale')
    expect(ids).not.toContain('qAnswered')
    expect(ids).not.toContain('n1')
  })
  it('REGRESSION: a resolved question with no reply is not attention', () => {
    // resolve() closes an item without ever writing a reply. Keying only on
    // `reply` counts it forever and the badge can never reach zero.
    const resolved = [item('qResolved', { session: 's1', status: 'resolved' })]
    expect(attentionEntries(resolved, [], NOW, live)).toEqual([])
    expect(attentionCount(resolved, [], NOW, live)).toBe(0)
  })
  it('a dismissed question is not attention either', () => {
    expect(attentionCount([item('qDismissed', { status: 'dismissed' })], [], NOW, live)).toBe(0)
  })
  it('an explicitly open question still counts, and so does one with no status field', () => {
    expect(attentionCount([item('qOpen', { status: 'open' })], [], NOW, live)).toBe(1)
    expect(attentionCount([item('qNoStatus')], [], NOW, live)).toBe(1)
  })
  it('carries the owning board on row entries', () => {
    const rowEntry = attentionEntries([], [board], NOW, live)[0]!
    expect(rowEntry.kind).toBe('row')
    if (rowEntry.kind === 'row') expect(rowEntry.board.title).toBe('Rollout')
  })
  it('attentionCount matches the entry count', () => {
    expect(attentionCount(items, [board], NOW, live)).toBe(3)
  })
  it('returns zero when the only blocked row has been annotated — picked up or not', () => {
    const settled: AttentionBoard = { id: 'b2', project: 'web', title: 'Done deal', rows: [board.rows[1]!] }
    const waiting: AttentionBoard = { id: 'b3', project: 'web', title: 'Still waiting', rows: [board.rows[2]!] }
    expect(attentionCount([], [settled], NOW, live)).toBe(0)
    expect(attentionCount([], [waiting], NOW, live)).toBe(0)
  })
})

describe('closure by record in All (#787)', () => {
  const HUB = 'ab12cd34'
  const studioAsk = item(`${HUB}_q1`, { project: 'garden', mac: HUB })
  const laptopAsk = item('q2', { project: 'garden', mac: 'this' })
  const studioPlan: AttentionBoard = { ...board, id: `${HUB}_b1`, project: 'garden', mac: HUB, rows: board.rows.map((r) => ({ ...r, id: `${HUB}_${r.id}` })) }
  const ids = (closed: string[]) => attentionEntries([studioAsk, laptopAsk], [studioPlan], NOW, [], closed)
    .map((e) => (e.kind === 'row' ? e.row.id : e.item.id))

  it('closes a hub record by the hub\'s set only', () => {
    expect(ids([`${HUB}\u001fgarden`])).toEqual(['q2'])
    expect(ids(['garden'])).toEqual([`${HUB}_q1`, `${HUB}_r1`])
    expect(laterEntries([{ ...studioAsk, pinned_at: '2026-07-24T11:00:00Z' }], [], NOW, ['garden'])).toHaveLength(1)
    expect(laterEntries([{ ...studioAsk, pinned_at: '2026-07-24T11:00:00Z' }], [], NOW, [`${HUB}\u001fgarden`])).toHaveLength(0)
  })
})

describe('staleEntries', () => {
  const ancient = item('qStale', { created_at: new Date(NOW - STALE_MS - 60_000).toISOString() })

  it('a >72h question with no live session is ABSENT from attentionEntries but PRESENT in staleEntries', () => {
    expect(attentionEntries([ancient], [], NOW, new Set())).toEqual([])
    const fold = staleEntries([ancient], NOW, new Set())
    expect(fold).toHaveLength(1)
    expect(fold[0]!.item.id).toBe('qStale')
    expect(fold[0]!.liveness).toBe('stale')
  })
  it('a live session keeps an old question out of the stale fold and in the attention set', () => {
    const alive = item('qOld', { session: 's1', created_at: new Date(NOW - STALE_MS - 60_000).toISOString() })
    expect(staleEntries([alive], NOW, new Set(['s1']))).toEqual([])
    expect(attentionCount([alive], [], NOW, new Set(['s1']))).toBe(1)
  })
  it('never demotes a young question', () => {
    expect(staleEntries([item('q1')], NOW, new Set())).toEqual([])
  })
  it('never returns answered, resolved, or non-question items however old', () => {
    const old = new Date(NOW - STALE_MS - 60_000).toISOString()
    const noise = [
      item('answered', { reply: 'yes', created_at: old }),
      item('resolved', { status: 'resolved', created_at: old }),
      item('note', { kind: 'note', created_at: old }),
    ]
    expect(staleEntries(noise, NOW, new Set())).toEqual([])
  })
})

describe('countsByProject', () => {
  it('totals per project and escalates blocked rows and >1h waiting items', () => {
    const items = [
      item('q1', { session: 's1', created_at: '2026-07-24T10:00:00Z' }), // waiting 2h → escalated
      item('q2', { session: 's1', created_at: '2026-07-24T11:45:00Z' }), // waiting 15m → not escalated
      item('q3', { created_at: '2026-07-23T00:00:00Z' }),                // parked, old → never escalates
    ]
    const m = countsByProject(items, [board], NOW, new Set(['s1']))
    expect(m.get('api')).toEqual({ total: 3, escalated: 1 })
    // only r1 is left in `web`: r2/r3 carry the human's answer and are out (#36)
    expect(m.get('web')).toEqual({ total: 1, escalated: 1 })
  })
  it('a parked item never escalates however old it is', () => {
    const parked = [item('p', { created_at: new Date(NOW - ESCALATE_MS * 10).toISOString() })]
    expect(countsByProject(parked, [], NOW, new Set())).toEqual(new Map([['api', { total: 1, escalated: 0 }]]))
  })
  // The honesty valve for the badge decision above: the rail's closed fold is
  // where a suppressed number is RELOCATED. If countsByProject suppressed too,
  // the fold would read 0 and an honest mute would become a silent one.
  it('still counts a closed project — the rail relocates the number, it never destroys it', () => {
    const items = [item('q1', { project: 'dead' })]
    expect(countsByProject(items, [], NOW, new Set()).get('dead')).toEqual({ total: 1, escalated: 0 })
  })

  it('an exactly-1h-old waiting item is not yet escalated (strict >)', () => {
    const items = [item('q', { created_at: new Date(NOW - ESCALATE_MS).toISOString(), session: 's1' })]
    const counts = countsByProject(items, [], NOW, new Set(['s1']))
    expect(counts.get('api')).toEqual({ total: 1, escalated: 0 })
  })
})

// ── issue #32: a closed project leaves the attention set entirely ────────────
// THE BADGE DECISION, for the record. Tenet 2: "a count that counts things
// nobody is waiting on is worse than no count at all. This tenet outranks
// completeness: when in doubt, a thing does not enter the attention set." §6
// already drops unanswered questions from the badge on a bare 72-hour
// heuristic; an explicit human close is stronger evidence than that heuristic,
// not weaker. So closure SUPPRESSES — and it does so HERE, in the one shared
// predicate (tenet 3), never re-implemented at each call site.
describe('closed projects are out of the attention set (issue #32)', () => {
  const q = item('q1', { project: 'dead', session: 's1' })
  const deadBoard: AttentionBoard = {
    id: 'b9', project: 'dead', title: 'Rollout',
    rows: [{ id: 'r9', label: 'deploy', status: 'blocked', annotation: null, annotation_unseen: false }],
  }

  it('attentionEntries drops an unanswered question in a closed project', () => {
    expect(attentionEntries([q], [], NOW, new Set(['s1']))).toHaveLength(1)
    expect(attentionEntries([q], [], NOW, new Set(['s1']), ['dead'])).toEqual([])
  })

  it('attentionEntries drops a blocked board row in a closed project', () => {
    expect(attentionEntries([], [deadBoard], NOW, new Set())).toHaveLength(1)
    expect(attentionEntries([], [deadBoard], NOW, new Set(), ['dead'])).toEqual([])
  })

  it('attentionCount lets the badge rest when the only attention is in a closed project', () => {
    expect(attentionCount([q], [deadBoard], NOW, new Set(['s1']), ['dead'])).toBe(0)
  })

  it('suppresses only the named project — everything else still counts', () => {
    const alive = item('q2', { project: 'live' })
    expect(attentionCount([q, alive], [deadBoard], NOW, new Set(['s1']), ['dead'])).toBe(1)
  })

  it('accepts the closed set as a Set or as an array (the API hands over JSON)', () => {
    expect(attentionCount([q], [], NOW, new Set(['s1']), new Set(['dead']))).toBe(0)
    expect(attentionCount([q], [], NOW, new Set(['s1']), ['dead'])).toBe(0)
  })

  it('an omitted closed list changes nothing — every existing 4-arg call site is unaffected', () => {
    expect(attentionCount([q], [deadBoard], NOW, new Set(['s1']))).toBe(2)
    expect(attentionCount([q], [deadBoard], NOW, new Set(['s1']), [])).toBe(2)
    expect(attentionCount([q], [deadBoard], NOW, new Set(['s1']), undefined)).toBe(2)
  })

  it('staleEntries is untouched by closure — the §6 fold is a different question', () => {
    const ancient = item('old', { project: 'dead', created_at: new Date(NOW - STALE_MS - 60_000).toISOString() })
    expect(staleEntries([ancient], NOW, new Set())).toHaveLength(1)
  })
})

describe('sortNeedsYou', () => {
  it('orders blocked rows, then waiting oldest-first, then parked oldest-first, then answered at the foot', () => {
    const entries: AttentionEntry[] = [
      { kind: 'item', item: item('parkedNew', { created_at: '2026-07-24T11:30:00Z' }), liveness: 'parked' },
      { kind: 'item', item: item('answered', { reply: 'ok' }), liveness: 'parked' },
      { kind: 'item', item: item('waitNew', { created_at: '2026-07-24T11:00:00Z' }), liveness: 'waiting' },
      { kind: 'row', row: board.rows[0]!, board },
      { kind: 'item', item: item('parkedOld', { created_at: '2026-07-24T08:00:00Z' }), liveness: 'parked' },
      { kind: 'item', item: item('waitOld', { created_at: '2026-07-24T09:00:00Z' }), liveness: 'waiting' },
      { kind: 'row', row: board.rows[2]!, board },
    ]
    const out = sortNeedsYou(entries, NOW).map((e) => (e.kind === 'row' ? `row:${e.row.id}` : e.item.id))
    // r3 carries the human's annotation, so it joins `answered` in bucket 3 — the
    // dimmed awaiting-pickup foot. ONE ordering rule covers both nouns (#37).
    expect(out).toEqual(['row:r1', 'waitOld', 'waitNew', 'parkedOld', 'parkedNew', 'answered', 'row:r3'])
  })

  it('sinks an annotated row to the awaiting-pickup foot, below every parked question', () => {
    const entries: AttentionEntry[] = [
      { kind: 'row', row: board.rows[2]!, board },                                        // annotated → foot
      { kind: 'item', item: item('parked', { created_at: '2026-07-24T11:30:00Z' }), liveness: 'parked' },
      { kind: 'row', row: board.rows[0]!, board },                                        // unanswered → top
    ]
    const out = sortNeedsYou(entries, NOW).map((e) => (e.kind === 'row' ? `row:${e.row.id}` : e.item.id))
    expect(out).toEqual(['row:r1', 'parked', 'row:r3'])
  })
  it('is stable for entries in the same bucket with equal timestamps', () => {
    const entries: AttentionEntry[] = [
      { kind: 'item', item: item('a'), liveness: 'parked' },
      { kind: 'item', item: item('b'), liveness: 'parked' },
      { kind: 'item', item: item('c'), liveness: 'parked' },
    ]
    expect(sortNeedsYou(entries, NOW).map((e) => (e.kind === 'item' ? e.item.id : ''))).toEqual(['a', 'b', 'c'])
  })
  it('does not mutate the input array', () => {
    const entries: AttentionEntry[] = [
      { kind: 'item', item: item('a', { created_at: '2026-07-24T11:00:00Z' }), liveness: 'parked' },
      { kind: 'row', row: board.rows[0]!, board },
    ]
    sortNeedsYou(entries, NOW)
    expect(entries[0]!.kind).toBe('item')
  })
})

// Fix round 2 (I1): the old review deck used to run its own second attention
// predicate. Re-validating a deck entry against the live data needs the SAME
// "is this question still asking?" rule the attention set uses, so it has to be
// exported rather than re-implemented (as `!i.reply` was) at the call site.
describe('isAskingQuestion is exported so no second predicate has to be written', () => {
  it('is true only for an open, unanswered question', () => {
    expect(isAskingQuestion(item('a'))).toBe(true)
    expect(isAskingQuestion(item('b', { reply: 'go' }))).toBe(false)
    expect(isAskingQuestion(item('c', { status: 'resolved' }))).toBe(false)
    expect(isAskingQuestion(item('d', { kind: 'note' }))).toBe(false)
  })
  it('treats an absent status as open (hand-built fixtures, legacy rows)', () => {
    const legacy = { ...item('e') } as AttentionItem
    delete (legacy as { status?: string }).status
    expect(isAskingQuestion(legacy)).toBe(true)
  })
})

// #612: a `done` flag with a real next step is stored as a hand-off. It asks the
// person for something, but no agent is blocked on it.
describe('hand-offs (#612)', () => {
  const handoff = (id: string, over: Partial<AttentionItem> = {}): AttentionItem =>
    item(id, { kind: 'done', handoff: 1, action_owner: 'task', next_step: 'Review it.', ...over })

  it('isOpenHandoff is true only for an open done item with the marker', () => {
    expect(isOpenHandoff(handoff('a'))).toBe(true)
    expect(isOpenHandoff(handoff('b', { status: 'resolved' }))).toBe(false)
    expect(isOpenHandoff(handoff('c', { status: 'dismissed' }))).toBe(false)
    expect(isOpenHandoff(handoff('d', { handoff: null }))).toBe(false)
    expect(isOpenHandoff(handoff('e', { kind: 'note' }))).toBe(false)
    expect(isOpenHandoff(item('f'))).toBe(false)
  })

  it('isAskingQuestion stays question-only; isAskingItem takes both', () => {
    expect(isAskingQuestion(handoff('a'))).toBe(false)
    expect(isAskingItem(handoff('a'), NOW)).toBe(true)
    expect(isAskingItem(item('q'), NOW)).toBe(true)
    expect(isAskingItem(handoff('b', { pinned_at: '2026-07-24T11:30:00Z' }), NOW)).toBe(false)
  })

  it('is in attention beside a question, as a parked entry', () => {
    const out = attentionEntries([item('q'), handoff('h')], [], NOW, [])
    expect(out.map((e) => e.kind === 'item' && e.item.id).sort()).toEqual(['h', 'q'])
    expect(attentionCount([handoff('h')], [], NOW, [])).toBe(1)
  })

  it('is never waiting, even when its session is live, and so never escalates', () => {
    const h = handoff('h', { session: 's1', created_at: '2026-07-24T08:00:00Z' })
    expect(classifyLiveness(h, NOW, new Set(['s1']))).toBe('parked')
    const [entry] = attentionEntries([h], [], NOW, new Set(['s1']))
    expect(entry).toMatchObject({ kind: 'item', liveness: 'parked' })
    expect(countsByProject([h], [], NOW, new Set(['s1'])).get('api')).toEqual({ total: 1, escalated: 0 })
    // the same ask as a question would be waiting and escalated
    const q = item('q', { session: 's1', created_at: '2026-07-24T08:00:00Z' })
    expect(countsByProject([q], [], NOW, new Set(['s1'])).get('api')).toEqual({ total: 1, escalated: 1 })
  })

  it('sorts below an ask an agent is waiting on, even when its own session is live', () => {
    const waiting = item('q', { session: 's1', created_at: '2026-07-24T11:00:00Z' })
    const h = handoff('h', { session: 's2', created_at: '2026-07-24T06:00:00Z' })
    const out = sortNeedsYou(attentionEntries([h, waiting], [], NOW, new Set(['s1', 's2'])), NOW)
    expect(out.map((e) => e.kind === 'item' && e.item.id)).toEqual(['q', 'h'])
  })

  it('moves to the stale fold after 72 hours with no live session, as a question does', () => {
    const old = new Date(NOW - STALE_MS - 1000).toISOString()
    const h = handoff('h', { created_at: old })
    expect(attentionEntries([h], [], NOW, [])).toEqual([])
    expect(staleEntries([h], NOW, []).map((e) => e.item.id)).toEqual(['h'])
    expect(classifyLiveness(h, NOW, new Set(['x']))).toBe('stale')
  })

  it('stays parked, never stale, past 72 hours while its session is live; stale once the session is gone', () => {
    const old = new Date(NOW - STALE_MS - 60 * 60_000).toISOString()
    const h = handoff('h', { session: 's1', created_at: old })
    expect(classifyLiveness(h, NOW, new Set(['s1']))).toBe('parked')
    expect(attentionEntries([h], [], NOW, new Set(['s1'])).map((e) => e.kind === 'item' && e.liveness)).toEqual(['parked'])
    expect(staleEntries([h], NOW, new Set(['s1']))).toEqual([])
    // the session is gone: it ages into the stale fold, as a question does
    expect(classifyLiveness(h, NOW, new Set())).toBe('stale')
    expect(attentionEntries([h], [], NOW, new Set())).toEqual([])
    expect(staleEntries([h], NOW, new Set()).map((e) => e.item.id)).toEqual(['h'])
  })

  it('moves to Later when snoozed or pinned, with the same reasons as a question', () => {
    const snoozed = handoff('s', { snoozed_until: '2026-07-24T18:00:00Z' })
    const pinned = handoff('p', { pinned_at: '2026-07-24T11:30:00Z' })
    expect(attentionEntries([snoozed, pinned], [], NOW, [])).toEqual([])
    expect(laterEntries([snoozed, pinned], [], NOW).map((e) => [e.kind === 'item' && e.item.id, e.later]))
      .toEqual([['s', 'snoozed'], ['p', 'pinned']])
    // an expired snooze is back in attention
    expect(attentionEntries([handoff('s', { snoozed_until: '2026-07-24T11:00:00Z' })], [], NOW, [])).toHaveLength(1)
  })

  it('leaves attention once acknowledged, and a milestone never enters it', () => {
    expect(attentionEntries([handoff('h', { status: 'resolved' })], [], NOW, [])).toEqual([])
    expect(laterEntries([handoff('h', { status: 'resolved', pinned_at: '2026-07-24T11:30:00Z' })], [], NOW)).toEqual([])
    // action_owner 'task' and a next step, but no marker: still a milestone
    const milestone = item('m', { kind: 'done', action_owner: 'task', next_step: 'Review it.' })
    expect(attentionEntries([milestone], [], NOW, [])).toEqual([])
    expect(staleEntries([milestone], NOW, [])).toEqual([])
    expect(laterEntries([{ ...milestone, pinned_at: '2026-07-24T11:30:00Z' }], [], NOW)).toEqual([])
  })

  it('respects a closed project', () => {
    expect(attentionEntries([handoff('h')], [], NOW, [], ['api'])).toEqual([])
  })
})

// Shared project (#701), task 4.3: one predicate decides both the Needs you list and every count
// for whoever reads this Inbox. The owner counts the asks with no person; a guest counts its own
// person's, and the owner's in projects where its agents are off; nobody counts an approval that is
// not their person's. Omitted, every ask counts, as before.
describe('whose asks count (#701, task 4.3)', () => {
  const FRIEND = 'p_0123456789abcdef'
  const OTHER = 'p_fedcba9876543210'
  const OWNER = { guest: false, self: null, agents: [] as string[] }
  const guest = (agents: string[] = []) => ({ guest: true, self: FRIEND, agents })
  const asks = [
    item('mine', { project: 'garden' }),
    item('mine-ok', { project: 'garden', action_owner: 'approval' }),
    item('friend-q', { project: 'garden', person: FRIEND }),
    item('friend-ok', { project: 'garden', person: FRIEND, action_owner: 'approval' }),
    item('other-q', { project: 'garden', person: OTHER }),
    item('shed-q', { project: 'shed' }),
  ]
  const plan: AttentionBoard = { id: 'b9', project: 'garden', title: 'Seeds', rows: [
    { id: 'r-mine', status: 'blocked', annotation: null, annotation_unseen: false },
    { id: 'r-friend', status: 'blocked', annotation: null, annotation_unseen: false, person: FRIEND },
    { id: 'r-friend-ok', status: 'blocked', annotation: null, annotation_unseen: false, person: FRIEND, action_owner: 'approval' },
    { id: 'r-mine-ok', status: 'blocked', annotation: null, annotation_unseen: false, action_owner: 'approval' },
  ] }
  const ids = (entries: Array<{ kind: string; item?: { id: string }; row?: { id: string } }>) =>
    entries.map((e) => (e.kind === 'row' ? e.row!.id : e.item!.id)).sort()

  it('the owner counts only the asks with no person, approvals included', () => {
    expect(ids(attentionEntries(asks, [plan], NOW, [], [], OWNER))).toEqual(['mine', 'mine-ok', 'r-mine', 'r-mine-ok', 'shed-q'])
    expect(attentionCount(asks, [plan], NOW, [], [], OWNER)).toBe(5)
  })

  it('a guest counts its own person\'s asks, and the owner\'s questions where its agents are off', () => {
    // agents off everywhere: the owner's questions count as before shared projects, the owner's approvals never
    expect(ids(attentionEntries(asks, [plan], NOW, [], [], guest()))).toEqual(['friend-ok', 'friend-q', 'mine', 'r-friend', 'r-friend-ok', 'r-mine', 'shed-q'])
    // agents on in garden: there it counts its own person's only
    expect(ids(attentionEntries(asks, [plan], NOW, [], [], guest(['garden'])))).toEqual(['friend-ok', 'friend-q', 'r-friend', 'r-friend-ok', 'shed-q'])
  })

  it('no reader ever counts an approval that is not their person\'s, nor a third person\'s ask', () => {
    for (const viewer of [OWNER, guest(), guest(['garden'])]) {
      const counted = ids(attentionEntries(asks, [plan], NOW, [], [], viewer))
      expect(counted.filter((id) => id === 'other-q'), JSON.stringify(viewer)).toEqual([])
      for (const id of viewer.guest ? ['mine-ok', 'r-mine-ok'] : ['friend-ok', 'r-friend-ok']) expect(counted, id).not.toContain(id)
    }
  })

  it('a guest whose person the hub has not said counts only the owner\'s questions where its agents are off', () => {
    const unknown = { guest: true, self: null, agents: [] as string[] }
    expect(ids(attentionEntries(asks, [plan], NOW, [], [], unknown))).toEqual(['mine', 'r-mine', 'shed-q'])
  })

  it('the rail, the stale fold and Later follow the same reader', () => {
    expect(countsByProject(asks, [plan], NOW, [], OWNER).get('garden')).toEqual({ total: 4, escalated: 2 })
    const old = '2026-07-20T11:00:00Z'
    const stale = [item('s-mine', { created_at: old }), item('s-friend', { created_at: old, person: FRIEND })]
    expect(staleEntries(stale, NOW, [], OWNER).map((e) => e.item.id)).toEqual(['s-mine'])
    const until = '2026-07-25T00:00:00Z'
    const later = [item('l-mine', { snoozed_until: until }), item('l-friend', { snoozed_until: until, person: FRIEND })]
    expect(laterEntries(later, [], NOW, [], OWNER).map((e) => (e.kind === 'item' ? e.item.id : ''))).toEqual(['l-mine'])
  })

  it('the asks that do not count for the reader are listed apart, never lost', () => {
    expect(ids(othersEntries(asks, [plan], NOW, [], [], OWNER))).toEqual(['friend-ok', 'friend-q', 'other-q', 'r-friend', 'r-friend-ok'])
    expect(ids(othersEntries(asks, [plan], NOW, [], [], guest(['garden'])))).toEqual(['mine', 'mine-ok', 'other-q', 'r-mine', 'r-mine-ok'])
    // a snoozed, stale or answered ask of someone else's is theirs too (an answered one stays until it
    // is resolved: PR 4 re-review, Minor A); a closed one is not
    const old = '2026-07-20T11:00:00Z'
    const more = [item('f-old', { created_at: old, person: FRIEND }), item('f-snoozed', { snoozed_until: '2026-07-25T00:00:00Z', person: FRIEND }),
      item('f-answered', { reply: 'yes', person: FRIEND }), item('f-closed', { status: 'resolved', person: FRIEND })]
    expect(ids(othersEntries(more, [], NOW, [], [], OWNER))).toEqual(['f-answered', 'f-old', 'f-snoozed'])
    // a closed project's are out, as everywhere; no reader, nothing apart
    expect(othersEntries(asks, [plan], NOW, [], ['garden'], OWNER)).toEqual([])
    expect(othersEntries(asks, [plan], NOW, [])).toEqual([])
  })

  it('every open unanswered ask is in exactly one of attention, the stale fold, Later or apart', () => {
    const old = '2026-07-20T11:00:00Z'
    const until = '2026-07-25T00:00:00Z'
    const all = [...asks, item('s-mine', { created_at: old }), item('l-mine', { snoozed_until: until }), item('f-old', { created_at: old, person: FRIEND })]
    for (const viewer of [OWNER, guest(), guest(['garden'])]) {
      const parts = [
        ...ids(attentionEntries(all, [plan], NOW, [], [], viewer)),
        ...ids(staleEntries(all, NOW, [], viewer)),
        ...ids(laterEntries(all, [plan], NOW, [], viewer)),
        ...ids(othersEntries(all, [plan], NOW, [], [], viewer)),
      ].sort()
      expect(parts, JSON.stringify(viewer)).toEqual([...all.map((i) => i.id), ...plan.rows.map((r) => r.id)].sort())
    }
  })

  // the pin the brief asks for: with no other person's things present, the owner's counts are
  // exactly today's, whatever reads them
  it('with no other person\'s things, the owner\'s every count is byte-identical to reading with no reader', () => {
    const old = '2026-07-20T11:00:00Z'
    const owners = [
      item('q1'), item('q2', { session: 's1' }), item('q3', { action_owner: 'approval' }), item('q4', { created_at: old }),
      item('q5', { snoozed_until: '2026-07-25T00:00:00Z' }), item('q6', { pinned_at: '2026-07-24T10:00:00Z' }),
      item('h1', { kind: 'done', handoff: 1 }), item('n1', { kind: 'note' }), item('a1', { reply: 'ok' }),
    ]
    const boards = [board, plan].map((b) => ({ ...b, rows: b.rows.filter((r) => !('person' in r)) }))
    const live = ['s1']
    expect(JSON.stringify(attentionEntries(owners, boards, NOW, live, ['web'], OWNER))).toBe(JSON.stringify(attentionEntries(owners, boards, NOW, live, ['web'])))
    expect(JSON.stringify(attentionEntries(owners, boards, NOW, live, [], OWNER))).toBe(JSON.stringify(attentionEntries(owners, boards, NOW, live)))
    expect(attentionCount(owners, boards, NOW, live, [], OWNER)).toBe(attentionCount(owners, boards, NOW, live))
    expect([...countsByProject(owners, boards, NOW, live, OWNER)]).toEqual([...countsByProject(owners, boards, NOW, live)])
    expect(JSON.stringify(staleEntries(owners, NOW, live, OWNER))).toBe(JSON.stringify(staleEntries(owners, NOW, live)))
    expect(JSON.stringify(laterEntries(owners, boards, NOW, [], OWNER))).toBe(JSON.stringify(laterEntries(owners, boards, NOW)))
    expect(othersEntries(owners, boards, NOW, live, [], OWNER)).toEqual([])
  })

  // PR 4 final review, F4: the blocked rows a person answered follow the same reader
  it('awaitingAgentRows follows the reader: another person\'s answered step is not in the reader\'s foot', () => {
    const answered: AttentionBoard = { id: 'b8', project: 'garden', title: 'Beds', rows: [
      { id: 'a-mine', status: 'blocked', annotation: 'done', annotation_unseen: true },
      { id: 'a-friend', status: 'blocked', annotation: 'done', annotation_unseen: true, person: FRIEND },
    ] }
    expect(ids(awaitingAgentRows([answered], [], OWNER))).toEqual(['a-mine'])
    expect(ids(awaitingAgentRows([answered], [], guest(['garden'])))).toEqual(['a-friend'])
    expect(ids(awaitingAgentRows([answered], [], guest()))).toEqual(['a-friend', 'a-mine'])
    expect(ids(awaitingAgentRows([answered]))).toEqual(['a-friend', 'a-mine'])
    const owners = [board, plan].map((b) => ({ ...b, rows: b.rows.filter((r) => !('person' in r)) }))
    expect(JSON.stringify(awaitingAgentRows(owners, ['web'], OWNER))).toBe(JSON.stringify(awaitingAgentRows(owners, ['web'])))
  })

  // PR 4 re-review, Minor A: an answer given from the fold does not make the ask vanish from Home
  it('another person\'s answered, unresolved asks stay apart, after the unanswered ones; each answered ask is in the foot or apart', () => {
    const answered = [item('a-mine', { reply: 'ok' }), item('a-friend', { reply: 'ok', person: FRIEND }), item('q-friend', { person: FRIEND })]
    const steps: AttentionBoard = { id: 'b7', project: 'garden', title: 'Beds', rows: [
      { id: 's-mine', status: 'blocked', annotation: 'done', annotation_unseen: true },
      { id: 's-friend', status: 'blocked', annotation: 'done', annotation_unseen: true, person: FRIEND },
    ] }
    const apart = othersEntries(answered, [steps], NOW, [], [], OWNER)
    expect(apart.map((e) => (e.kind === 'row' ? e.row.id : e.item.id))).toEqual(['q-friend', 'a-friend', 's-friend'])
    for (const viewer of [OWNER, guest(), guest(['garden'])]) {
      const foot = [
        ...repliedEntries(answered as never, NOW, new Set<string>(), viewer).map((e) => (e.kind === 'item' ? e.item.id : '')),
        ...awaitingAgentRows([steps], [], viewer).map((e) => e.row.id),
      ]
      const others = ids(othersEntries(answered, [steps], NOW, [], [], viewer)).filter((id) => id !== 'q-friend' && id !== 'q-mine')
      expect([...foot, ...others].sort(), JSON.stringify(viewer)).toEqual(['a-friend', 'a-mine', 's-friend', 's-mine'])
    }
  })

  it('isOthersApproval: an approval whose person is not the reader\'s', () => {
    expect(isOthersApproval(OWNER, { action_owner: 'approval', person: FRIEND })).toBe(true)
    expect(isOthersApproval(OWNER, { action_owner: 'approval', person: null })).toBe(false)
    expect(isOthersApproval(OWNER, { action_owner: 'decision', person: FRIEND })).toBe(false)
    expect(isOthersApproval(guest(), { action_owner: 'approval' })).toBe(true)
    expect(isOthersApproval(guest(), { action_owner: 'approval', person: FRIEND })).toBe(false)
  })
})

describe('a held ask (U1)', () => {
  const blocked = (id: string, over: Record<string, unknown> = {}) => ({ id, label: `Step ${id}`, status: 'blocked', ...over })
  const board = (rows: unknown[]) => ({ id: 'b1', project: 'api', title: 'Spring plan', rows }) as unknown as AttentionBoard

  it('isWaitingAsk is true for an open unanswered question, an open hand-off and a blocked row no one acted on', () => {
    expect(isWaitingAsk(item('q1'), 'item')).toBe(true)
    expect(isWaitingAsk(item('h1', { kind: 'done', handoff: 1 } as Partial<AttentionItem>), 'item')).toBe(true)
    expect(isWaitingAsk(blocked('r1') as never, 'row')).toBe(true)
    expect(isWaitingAsk(item('q2', { reply: 'Yes' }), 'item')).toBe(false)
    expect(isWaitingAsk(item('q3', { status: 'resolved' } as Partial<AttentionItem>), 'item')).toBe(false)
    expect(isWaitingAsk(blocked('r2', { handled_at: '2026-07-24T11:00:00Z' }) as never, 'row')).toBe(false)
    expect(isWaitingAsk(blocked('r3', { status: 'doing' }) as never, 'row')).toBe(false)
  })

  it('isWaitingAsk ignores onHold and Later', () => {
    expect(isWaitingAsk(item('q1', { onHold: true }), 'item')).toBe(true)
    expect(isWaitingAsk(blocked('r1', { onHold: true }) as never, 'row')).toBe(true)
    expect(isWaitingAsk(item('q4', { pinned_at: '2026-07-24T11:00:00Z' } as Partial<AttentionItem>), 'item')).toBe(true)
  })

  it('a held question, hand-off or row is not waiting anywhere', () => {
    const held = item('q1', { onHold: true })
    const handoff = item('h1', { kind: 'done', handoff: 1, onHold: true } as Partial<AttentionItem>)
    expect(isAskingQuestion(held, NOW)).toBe(false)
    expect(isAskingItem(held, NOW)).toBe(false)
    expect(isOpenHandoff(handoff)).toBe(false)
    expect(isBlockedRowAttention(blocked('r1', { onHold: true }) as never, NOW)).toBe(false)
  })

  it('drops the held ones from the entries and the counts, and keeps the rest', () => {
    const items = [item('q1', { onHold: true }), item('q2')]
    const boards = [board([blocked('r1', { onHold: true }), blocked('r2')])]
    const ids = attentionEntries(items, boards, NOW, []).map((e) => (e.kind === 'row' ? e.row.id : e.item.id))
    expect(ids.sort()).toEqual(['q2', 'r2'])
    expect(attentionCount(items, boards, NOW, [])).toBe(2)
    expect(countsByProject(items, boards, NOW, []).get('api')).toEqual(expect.objectContaining({ total: 2 }))
    expect(staleEntries([item('q5', { onHold: true, created_at: '2026-07-01T12:00:00Z' } as Partial<AttentionItem>)], NOW, []).length).toBe(0)
  })
})
