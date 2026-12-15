import { describe, expect, it } from 'vitest'
import { buildDashboard } from '../public/dashboard.js'
import { indexLinks } from '../public/source.js'
import { attentionEntries, sortNeedsYou, sortRail } from '../public/attention.js'
import type { DashboardModel } from '../public/dashboard.js'

const NOW = Date.parse('2026-08-24T20:00:00.000Z')

const ask = (id: string, created: string, extra: Record<string, unknown> = {}) => ({
  id, project: 'alpha', agent: 'copilot', kind: 'question', status: 'open', title: id,
  created_at: created, reply: null, ...extra,
})
const ids = (entries: DashboardModel['waitingEntries']): string[] =>
  entries.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id)

// #454 A.2: the rail is retired; the model carries the attention set and how
// many asks wait in Later (the Needs you lane's "Later N ›").
describe('the attention set and Later count (#303, #454)', () => {
  const items = [
    ask('parked-old', '2026-08-24T12:00:00.000Z'),
    ask('waiting-new', '2026-08-24T19:00:00.000Z', { session: 'live' }),
    ask('waiting-old', '2026-08-24T18:00:00.000Z', { session: 'live' }),
    ask('snoozed', '2026-08-24T11:00:00.000Z', { snoozed_until: '2026-08-25T00:00:00.000Z' }),
    ask('pinned', '2026-08-24T11:00:00.000Z', { pinned_at: '2026-08-24T19:00:00.000Z' }),
    ask('closed', '2026-08-24T11:00:00.000Z', { project: 'retired' }),
  ]
  const boards = [{
    id: 'b', project: 'alpha', title: 'Plan', rows: [
      { id: 'blocked', label: 'Approve', status: 'blocked', position: 0, annotation: null, annotation_unseen: false },
      { id: 'tracked', label: 'Build', status: 'tracked', position: 1, annotation: null, annotation_unseen: false },
    ],
  }]
  const input = {
    items, boards, archived: [], activity: [], nowMs: NOW, liveSessionIds: ['live'], closedProjects: ['retired'],
  }

  it('holds exactly the attention set, deferred asks only counted', () => {
    const model = buildDashboard(input)
    expect(ids(model.waitingEntries).sort()).toEqual(ids(attentionEntries(items, boards, NOW, ['live'], ['retired'])).sort())
    expect(model.waitingEntries).toHaveLength(model.signals.waiting)
    expect(model.later).toBe(2)
    expect('rail' in model).toBe(false)
  })

  // dashboard lanes design §3.2: the lane is the attention set in sortRail order, each entry once
  it('gives the Needs you lane the attention set in sortRail order, and no Now strip', () => {
    const model = buildDashboard(input)
    expect(ids(model.needsYou)).toEqual(ids(sortRail(model.waitingEntries as never, NOW) as never))
    expect(ids(model.needsYou).slice(0, 2)).toEqual(['waiting-old', 'waiting-new'])
    expect(new Set(ids(model.needsYou)).size).toBe(model.signals.waiting)
    expect(model).not.toHaveProperty('now')
  })

  it('sortRail ranks asks an agent is waiting on first without changing membership (the session cards’ ask order)', () => {
    const entries = attentionEntries(items, boards, NOW, ['live'], ['retired'])
    expect(new Set(sortRail(entries, NOW))).toEqual(new Set(entries))
    expect(ids(sortRail(entries, NOW))).toEqual(['waiting-old', 'waiting-new', ...ids(sortNeedsYou(entries, NOW)
      .filter((entry) => !(entry.kind === 'item' && entry.liveness === 'waiting')))])
  })
})

describe('buildDashboard', () => {
  it('projects current data through the existing ownership and live models', () => {
    const model = buildDashboard({
      items: [
        {
          id: 'needs',
          project: 'alpha',
          kind: 'question',
          status: 'open',
          title: 'Merge?',
          created_at: '2026-08-24T18:00:00.000Z',
          reply: null,
        },
        {
          id: 'agent',
          project: 'alpha',
          kind: 'question',
          status: 'open',
          title: 'Publish?',
          created_at: '2026-08-24T17:00:00.000Z',
          reply: 'Publish',
          reply_kind: 'answer',
          replied_at: '2026-08-24T18:30:00.000Z',
        },
        {
          id: 'done',
          project: 'alpha',
          kind: 'question',
          status: 'resolved',
          title: 'Ship?',
          created_at: '2026-08-23T17:00:00.000Z',
          outcome: 'Release shipped.',
          outcome_at: '2026-08-24T19:00:00.000Z',
        },
        {
          id: 'closed',
          project: 'closed-project',
          kind: 'question',
          status: 'open',
          title: 'Hidden',
          created_at: '2026-08-24T18:00:00.000Z',
          reply: null,
        },
      ],
      boards: [{
        id: 'plan',
        project: 'alpha',
        title: 'Launch',
        rows: [],
      }],
      archived: [{
        id: 'archive',
        project: 'alpha',
        title: 'Finished rollout',
        rows: [{
          id: 'row-done',
          label: 'Canary',
          status: 'done',
          annotation: null,
          annotation_unseen: false,
          outcome: 'Canary reached 100%.',
          outcome_at: '2026-08-24T19:30:00.000Z',
        }],
      }],
      activity: [
        {
          session: 'working',
          project: 'alpha',
          agent: 'copilot',
          doing: 'Implementing dashboard',
          idle: false,
          started_at: '2026-08-24T18:00:00.000Z',
          last_call_at: '2026-08-24T19:59:00.000Z',
        },
        {
          session: 'quiet',
          project: 'alpha',
          agent: 'claude-code',
          doing: 'open',
          idle: true,
          started_at: '2026-08-24T16:00:00.000Z',
          last_call_at: '2026-08-24T17:00:00.000Z',
        },
      ],
      nowMs: NOW,
      liveSessionIds: new Set(['working', 'quiet']),
      closedProjects: ['closed-project'],
    })

    expect(model.signals).toEqual({
      waiting: 1,
      withAgents: 1,
      plans: 1,
      outcomes: 2,
      projects: 1,
    })
    expect(model.waitingEntries).toEqual([expect.objectContaining({ kind: 'item' })])
    expect(model.later).toBe(0)
    expect(model.lanes.map((lane) => lane.session)).toEqual(['working'])
    expect(model.idleConnections).toBe(1)
    expect(model.recentOutcomes.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id))
      .toEqual(['row-done', 'done'])
  })

  it('counts subagents only under visible working lanes', () => {
    const model = buildDashboard({
      items: [],
      boards: [],
      archived: [],
      activity: [
        {
          session: 'manager',
          project: 'alpha',
          agent: 'copilot',
          doing: 'Coordinating',
          idle: false,
          children: [
            {
              name: 'worker-a',
              doing: 'Testing',
              project: 'closed-project',
              agent: 'claude',
            },
            { name: 'worker-b', doing: 'Reviewing', state: 'idle' },
          ],
          started_at: '2026-08-24T18:00:00.000Z',
          last_call_at: '2026-08-24T19:59:00.000Z',
        },
        {
          session: 'quiet',
          project: 'alpha',
          agent: 'copilot',
          doing: 'open',
          idle: true,
          children: [{ name: 'stale-worker', doing: 'Must not count' }],
          started_at: '2026-08-24T16:00:00.000Z',
          last_call_at: '2026-08-24T17:00:00.000Z',
        },
        {
          session: 'malformed',
          project: 'alpha',
          agent: 'copilot',
          doing: 'Working without a valid child list',
          idle: false,
          children: { name: 'not-an-array' },
          started_at: '2026-08-24T18:30:00.000Z',
          last_call_at: '2026-08-24T19:58:00.000Z',
        },
        {
          session: 'closed-manager',
          project: 'closed-project',
          agent: 'copilot',
          doing: 'Hidden with its children',
          idle: false,
          children: [
            {
              name: 'closed-worker-a',
              doing: 'Hidden',
              project: 'alpha',
              agent: 'copilot',
            },
            { name: 'closed-worker-b', doing: 'Hidden' },
          ],
          started_at: '2026-08-24T18:00:00.000Z',
          last_call_at: '2026-08-24T19:57:00.000Z',
        },
      ],
      nowMs: NOW,
      liveSessionIds: new Set(['manager', 'quiet', 'malformed', 'closed-manager']),
      closedProjects: ['closed-project'],
    })

    expect(model.lanes.flatMap((lane) => lane.children.map((child) => child.name))).toEqual(['worker-a', 'worker-b'])
    expect(model.idleConnections).toBe(1)
    expect(model.lanes.map((lane) => lane.session)).toEqual(['manager', 'malformed'])
  })

  it('returns an empty, honest model when no work exists', () => {
    const model = buildDashboard({
      items: [],
      boards: [],
      archived: [],
      activity: [],
      nowMs: NOW,
      liveSessionIds: new Set(),
    })

    expect(model.signals).toEqual({
      waiting: 0,
      withAgents: 0,
      plans: 0,
      outcomes: 0,
      projects: 0,
    })
    expect(model.lanes).toEqual([])
    expect(model.needsYou).toEqual([])
    expect(model.idleConnections).toBe(0)
    expect(model.recentOutcomes).toEqual([])
    expect(model.plansInProgress).toEqual([])
  })

  // Dashboard lanes PR 6 (§3.5): the lane reads the active plans the frame
  // holds, closed projects left out; an archived plan never reaches it.
  it('plansInProgress leaves out closed projects and archived plans', () => {
    const open = (id: string, project: string) => ({
      id, project, agent: 'copilot', title: id, status: 'active', updated_at: '2026-08-24T19:00:00.000Z',
      progress: { done: 0, partial: 0, countable: 1 }, rows: [{ id: `${id}-r`, label: 'Step', status: 'missing' }],
    })
    const model = buildDashboard({
      items: [],
      boards: [open('alphaOpen', 'alpha'), open('betaOpen', 'beta')] as never,
      archived: [{ ...open('alphaArchived', 'alpha'), status: 'archived' }] as never,
      activity: [],
      nowMs: NOW,
      liveSessionIds: new Set(),
      closedProjects: ['beta'],
    })
    expect(model.plansInProgress.map((plan) => plan.id)).toEqual(['alphaOpen'])
  })

  // Issue #184: the page omits older closed items; the summary keeps every count
  // exact, and recent outcomes list only what nothing omitted could outrank.
  it('counts omitted outcomes and projects, and lists only outcomes no omitted item can outrank', () => {
    const outcome = (id: string, at: string) => ({
      id, project: 'alpha', kind: 'question', status: 'resolved', title: id,
      created_at: '2026-08-20T00:00:00.000Z', outcome: `${id} done`, outcome_at: at,
    })
    const input = {
      items: [outcome('newest', '2026-08-24T19:00:00.000Z'), outcome('boundary', '2026-08-24T12:00:00.000Z')],
      boards: [],
      archived: [{
        id: 'archive', project: 'alpha', title: 'Rollout',
        rows: [{
          id: 'row', label: 'Canary', status: 'done', annotation: null, annotation_unseen: false,
          outcome: 'Shipped.', outcome_at: '2026-08-24T18:00:00.000Z',
        }],
      }],
      activity: [],
      nowMs: NOW,
      liveSessionIds: new Set<string>(),
    }
    const complete = buildDashboard(input)
    expect(buildDashboard({ ...input, history: { older: { items: 0, outcomes: 0, latest: null, projects: [], agents: [] } } }))
      .toEqual(complete)
    expect(complete.recentOutcomesComplete).toBe(true)

    const paged = buildDashboard({
      ...input,
      history: { older: { items: 5, outcomes: 2, latest: '2026-08-24T12:00:00.000Z', projects: ['alpha', 'archive-only'], agents: ['copilot'] } },
    })
    expect(paged.signals.outcomes).toBe(complete.signals.outcomes + 2)
    expect(paged.signals.projects).toBe(2)
    expect(paged.recentOutcomes.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id))
      .toEqual(['newest', 'row'])
    expect(paged.recentOutcomesComplete).toBe(false)

    // The Dashboard lists four: once four are proven, omitted history is not needed.
    const proven = buildDashboard({
      ...input,
      items: ['19', '18', '17', '16'].map((hour) => outcome(`at-${hour}`, `2026-08-24T${hour}:00:00.000Z`)),
      archived: [],
      history: { older: { items: 9, outcomes: 9, latest: '2026-08-24T12:00:00.000Z', projects: ['alpha'], agents: ['copilot'] } },
    })
    expect(proven.recentOutcomes).toHaveLength(4)
    expect(proven.recentOutcomesComplete).toBe(true)
  })

  // Issue #299: archived plans in brief carry only their projects' newest
  // outcomes and say what they omit; the counts stay exact, and the Dashboard
  // says which omitted source, read, would prove its list.
  it('counts outcomes archived plans omit, and names which omission keeps the list unproven', () => {
    const outcome = (id: string, at: string) => ({
      id, project: 'alpha', kind: 'question', status: 'resolved', title: id,
      created_at: '2026-08-20T00:00:00.000Z', outcome: `${id} done`, outcome_at: at,
    })
    const plan = (rows: Array<[string, string]>) => ({
      id: 'archive', project: 'alpha', title: 'Rollout',
      rows: rows.map(([id, at]) => ({
        id, label: id, status: 'done' as const, annotation: null, annotation_unseen: false, outcome: `${id} shipped.`, outcome_at: at,
      })),
    })
    const base = { boards: [], activity: [], nowMs: NOW, liveSessionIds: new Set<string>() }
    const none = { items: 0, outcomes: 0, latest: null, projects: [], agents: [] }
    const ids = (model: ReturnType<typeof buildDashboard>) =>
      model.recentOutcomes.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id)

    // Four carried outcomes newer than everything the brief omits: proven.
    const proven = buildDashboard({
      ...base,
      items: [outcome('item', '2026-08-24T10:00:00.000Z')],
      archived: [plan([['r19', '2026-08-24T19:00:00.000Z'], ['r18', '2026-08-24T18:00:00.000Z'],
        ['r17', '2026-08-24T17:00:00.000Z'], ['r16', '2026-08-24T16:00:00.000Z']])],
      history: { older: none, archived: { outcomes: 3, latest: '2026-08-24T15:00:00.000Z' } },
    })
    expect(proven.signals.outcomes).toBe(8)
    expect(ids(proven)).toEqual(['r19', 'r18', 'r17', 'r16'])
    expect(proven.recentOutcomesComplete).toBe(true)
    expect(proven.recentOutcomesWait).toEqual({ history: false, archived: false })

    // An omitted archived outcome newer than the third: only the archived plans can prove it.
    const archivedWait = buildDashboard({
      ...base,
      items: [outcome('item', '2026-08-24T10:00:00.000Z')],
      archived: [plan([['r19', '2026-08-24T19:00:00.000Z'], ['r18', '2026-08-24T18:00:00.000Z']])],
      history: { older: none, archived: { outcomes: 2, latest: '2026-08-24T17:30:00.000Z' } },
    })
    expect(archivedWait.signals.outcomes).toBe(5)
    expect(ids(archivedWait)).toEqual(['r19', 'r18'])
    expect(archivedWait.recentOutcomesComplete).toBe(false)
    expect(archivedWait.recentOutcomesWait).toEqual({ history: false, archived: true })

    // Both omit something; the list waits on whichever source alone cannot be proven.
    const both = buildDashboard({
      ...base,
      items: [outcome('item', '2026-08-24T10:00:00.000Z')],
      archived: [plan([['r19', '2026-08-24T19:00:00.000Z'], ['r18', '2026-08-24T18:00:00.000Z'],
        ['r17', '2026-08-24T17:00:00.000Z'], ['r16', '2026-08-24T16:00:00.000Z']])],
      history: {
        older: { items: 1, outcomes: 1, latest: '2026-08-24T18:30:00.000Z', projects: ['alpha'], agents: ['copilot'] },
        archived: { outcomes: 1, latest: '2026-08-24T12:00:00.000Z' },
      },
    })
    expect(both.signals.outcomes).toBe(7)
    expect(ids(both)).toEqual(['r19'])
    expect(both.recentOutcomesWait).toEqual({ history: true, archived: false })
  })
})

describe('Just landed and the ribbon markers (#305)', () => {
  const base = { boards: [], archived: [], activity: [], nowMs: NOW, liveSessionIds: new Set<string>() }
  const pr = { repo: 'acme/app', stream: 'feat-x' }
  const ids = (model: ReturnType<typeof buildDashboard>) =>
    model.recentOutcomes.map((entry) => entry.kind === 'item' ? entry.item.id : entry.row.id)
  const landed = (id: string, at: string, extra: Record<string, unknown> = {}) => ({
    id, project: 'alpha', kind: 'question', status: 'resolved', title: id,
    created_at: '2026-08-24T08:00:00.000Z', outcome: `${id} done`, outcome_at: at, ...extra,
  })

  const open = (branch: string, extra: Record<string, unknown> = {}) =>
    indexLinks([{ repo: 'acme/app', branch, pr_number: 7, pr_state: 'OPEN', ...extra }] as unknown as Parameters<typeof indexLinks>[0])

  it('never lists an outcome on an open ask\'s open PR, and still counts it', () => {
    const items = [
      ask('merge-x', '2026-08-24T19:30:00.000Z', pr),
      landed('x-landed', '2026-08-24T19:00:00.000Z', pr),
      landed('other-pr', '2026-08-24T18:00:00.000Z', { repo: 'acme/app', stream: 'feat-y' }),
      landed('fork-head', '2026-08-24T17:00:00.000Z', { ...pr, head_repo: 'fork/app' }),
    ]
    const model = buildDashboard({ ...base, items, links: open('feat-x') })
    expect(ids(model)).toEqual(['other-pr', 'fork-head'])
    expect(model.recentOutcomesHidden).toBe(1)
    expect(model.signals.outcomes).toBe(3)
    expect(model.recentOutcomesComplete).toBe(true)
    // A branch with no PR, or a PR that is no longer open, hides nothing.
    for (const links of [null, open('feat-x', { pr_state: 'MERGED' })]) {
      const plain = buildDashboard({ ...base, items, links })
      expect(ids(plain)).toEqual(['x-landed', 'other-pr', 'fork-head'])
      expect(plain.recentOutcomesHidden).toBe(0)
    }
    // Once the ask is answered, its PR's outcome is listed again.
    const answered = buildDashboard({
      ...base, links: open('feat-x'),
      items: [ask('merge-x', '2026-08-24T19:30:00.000Z', { ...pr, status: 'resolved' }), landed('x-landed', '2026-08-24T19:00:00.000Z', pr)],
    })
    expect(ids(answered)).toEqual(['x-landed'])
  })

  // #305 review: one open ask on `main` used to hide every outcome on `main`,
  // and the list it left unproven read older history on every tick.
  it('proves the newest four exactly as before, whatever Just landed leaves out', () => {
    const main = { repo: 'acme/app', stream: 'main' }
    const items = [
      ask('on-main', '2026-08-24T19:30:00.000Z', main),
      ...['19', '18', '17', '16', '15'].map((hour) => landed(`at-${hour}`, `2026-08-24T${hour}:00:00.000Z`, main)),
    ]
    const older = { items: 70, outcomes: 70, latest: '2026-08-24T12:00:00.000Z', projects: ['alpha'], agents: ['copilot'] }
    const plain = buildDashboard({ ...base, items, history: { older } })
    expect(ids(plain)).toEqual(['at-19', 'at-18', 'at-17', 'at-16'])
    expect(plain.recentOutcomesComplete).toBe(true)
    expect(plain.recentOutcomesWait).toEqual({ history: false, archived: false })
    // With an open PR on main, the same four are proven and the same nothing is read.
    const waiting = buildDashboard({ ...base, items, history: { older }, links: open('main') })
    expect(ids(waiting)).toEqual([])
    expect(waiting.recentOutcomesHidden).toBe(4)
    expect(waiting.recentOutcomesComplete).toBe(true)
    expect(waiting.recentOutcomesWait).toEqual(plain.recentOutcomesWait)
  })

  it('marks a plan row\'s answered asks too, current and earlier, never a plain row', () => {
    const model = buildDashboard({
      ...base,
      items: [],
      boards: [{
        id: 'b', project: 'beta', title: 'Plan', rows: [
          { id: 'answered', label: 'Approve', status: 'done', action_owner: 'approval', annotation: 'Yes', annotation_unseen: false,
            action_started_at: '2026-08-24T15:00:00.000Z',
            history: [{ started_at: '2026-08-24T10:00:00.000Z', action_owner: 'decision', response: 'A' }, { started_at: '2026-08-24T12:00:00.000Z' }] },
          { id: 'plain', label: 'Build', status: 'done', action_started_at: '2026-08-24T11:00:00.000Z', annotation: null, annotation_unseen: false },
        ],
      }],
    })
    expect(model.marks.asks.map((mark) => [mark.key, mark.at, mark.open])).toEqual([
      ['row:answered:0', Date.parse('2026-08-24T10:00:00.000Z'), false],
      ['row:answered', Date.parse('2026-08-24T15:00:00.000Z'), false],
    ])
  })

  // #612: a hand-off is an ask in Needs you, so it is marked like one; a milestone never is
  it('marks a hand-off, open while it waits and in Later, and never a milestone', () => {
    const handoff = (id: string, extra: Record<string, unknown> = {}) => ({
      id, project: 'alpha', kind: 'done', handoff: 1, status: 'open', title: id, next_step: 'Review it.',
      created_at: '2026-08-24T10:00:00.000Z', ...extra,
    })
    const model = buildDashboard({
      ...base,
      items: [
        handoff('waiting'),
        handoff('pinned', { pinned_at: '2026-08-24T10:30:00.000Z' }),
        handoff('acknowledged', { status: 'resolved', outcome: 'Acknowledged', outcome_at: '2026-08-24T11:00:00.000Z' }),
        { id: 'milestone', project: 'alpha', kind: 'done', status: 'open', title: 'milestone', next_step: 'No action', created_at: '2026-08-24T09:00:00.000Z' },
      ],
    })
    const asks = Object.fromEntries(model.marks.asks.map((mark) => [mark.key, mark.open]))
    expect(asks).toEqual({ 'item:waiting': true, 'item:pinned': true, 'item:acknowledged': false })
    expect(model.signals.waiting).toBe(1)
  })

  it('marks every question and every open ask, open only through the attention set or Later', () => {
    const model = buildDashboard({
      ...base,
      items: [
        ask('open', '2026-08-24T19:00:00.000Z'),
        ask('answered', '2026-08-24T18:00:00.000Z', { reply: 'yes' }),
        ask('pinned', '2026-08-24T17:00:00.000Z', { pinned_at: '2026-08-24T17:30:00.000Z' }),
        landed('done', '2026-08-24T16:00:00.000Z'),
        { id: 'note', project: 'alpha', kind: 'note', status: 'open', title: 'note', created_at: '2026-08-24T15:00:00.000Z' },
      ],
      boards: [{
        id: 'b', project: 'beta', title: 'Plan', rows: [
          { id: 'blocked', label: 'Approve', status: 'blocked', action_started_at: '2026-08-24T14:00:00.000Z', annotation: null, annotation_unseen: false },
        ],
      }],
    })
    const asks = Object.fromEntries(model.marks.asks.map((mark) => [mark.key, [mark.project, mark.at, mark.open]]))
    expect(asks).toEqual({
      'item:open': ['alpha', Date.parse('2026-08-24T19:00:00.000Z'), true],
      'item:answered': ['alpha', Date.parse('2026-08-24T18:00:00.000Z'), false],
      'item:pinned': ['alpha', Date.parse('2026-08-24T17:00:00.000Z'), true],
      'item:done': ['alpha', Date.parse('2026-08-24T08:00:00.000Z'), false],
      'row:blocked': ['beta', Date.parse('2026-08-24T14:00:00.000Z'), true],
    })
    expect(model.marks.outcomes.map((mark) => [mark.key, mark.at])).toEqual([['item:done', Date.parse('2026-08-24T16:00:00.000Z')]])
    expect(model.marks).toMatchObject({ asksAfter: null, outcomesAfter: null })
    const paged = buildDashboard({
      ...base, items: [],
      history: { older: { items: 2, outcomes: 1, latest: '2026-08-24T12:00:00.000Z', projects: ['alpha'] }, before: '2026-08-24T13:00:00.000Z' },
    })
    expect(paged.marks).toMatchObject({ asksAfter: '2026-08-24T13:00:00.000Z', outcomesAfter: '2026-08-24T12:00:00.000Z' })
  })
})

// #701 task 4.3: Home's model counts for its reader, as every other count does
describe('whose asks the model counts (#701, task 4.3)', () => {
  const FRIEND = 'p_0123456789abcdef'
  const OWNER = { guest: false, self: null, agents: [] as string[] }
  const items = [
    ask('mine', '2026-08-24T18:00:00.000Z'),
    ask('theirs', '2026-08-24T18:00:00.000Z', { person: FRIEND }),
    ask('theirs-later', '2026-08-24T18:00:00.000Z', { person: FRIEND, snoozed_until: '2026-08-25T20:00:00.000Z' }),
    ask('mine-later', '2026-08-24T18:00:00.000Z', { snoozed_until: '2026-08-25T20:00:00.000Z' }),
  ]
  const model = (viewer?: typeof OWNER) => buildDashboard({ items, boards: [], archived: [], activity: [], nowMs: NOW, liveSessionIds: [], ...(viewer ? { viewer } : {}) } as never)

  it('leaves another person\'s asks out of waiting and Later for the owner', () => {
    expect(ids(model(OWNER).waitingEntries)).toEqual(['mine'])
    expect(model(OWNER).signals.waiting).toBe(1)
    expect(model(OWNER).later).toBe(1)
    // with no reader, as before
    expect(ids(model().waitingEntries).sort()).toEqual(['mine', 'theirs'])
    expect(model().later).toBe(2)
  })
})
