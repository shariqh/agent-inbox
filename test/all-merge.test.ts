import { describe, expect, it } from 'vitest'
import { closeProject } from '../src/store.js'
import { MERGES, mergedTag } from '../src/all-merge.js'
import type { Half } from '../src/all-merge.js'
import { HUB, ask, body, freshDb, plan, session, viewerOf } from './all-fixtures.js'

type Rec = Record<string, any>
const OTHER = 'cd56ef78'

async function halves(path: string, laptop: ReturnType<typeof viewerOf>, hub: ReturnType<typeof viewerOf>): Promise<Half<unknown>[]> {
  return [{ mac: 'this', body: await body(laptop, path) }, { mac: HUB, body: await body(hub, path) }]
}

function twoMacs() {
  const laptopDb = freshDb('all-laptop-')
  const hubDb = freshDb('all-hub-')
  return { laptopDb, hubDb, laptop: () => viewerOf(laptopDb), hub: () => viewerOf(hubDb) }
}

describe('merge each release-1 list (all-merge)', () => {
  it('regroups one project from both Macs into one group, newest first', async () => {
    const macs = twoMacs()
    const mine = ask(macs.laptopDb, { project: 'garden', title: 'Laptop asks', at: '2026-12-01T10:00:00.000Z' })
    const theirs = ask(macs.hubDb, { project: 'garden', title: 'Studio asks', at: '2026-12-01T11:00:00.000Z' })
    ask(macs.hubDb, { project: 'kitchen', title: 'Studio cooks', at: '2026-12-01T09:00:00.000Z' })
    ask(macs.laptopDb, { project: 'orchard', title: 'Laptop notes', kind: 'note' })
    const merged = MERGES['/api/items'].merge(await halves('/api/items', macs.laptop(), macs.hub())) as Rec
    expect(MERGES['/api/items'].validate(merged)).toBe(true)
    expect(merged['needsYou'].map((group: Rec) => group['project'])).toEqual(['garden', 'kitchen'])
    expect(merged['needsYou'][0].items.map((item: Rec) => [item['id'], item['mac']])).toEqual([[`${HUB}_${theirs}`, HUB], [mine, 'this']])
    expect(merged['notes'].map((group: Rec) => group['items'][0].mac)).toEqual(['this'])
  })

  it('keeps two plans with one project and title apart, each with its Mac', async () => {
    const macs = twoMacs()
    const mine = plan(macs.laptopDb, { project: 'garden', title: 'Spring planting', rows: ['Dig'], at: '2026-12-01T10:00:00.000Z' })
    const theirs = plan(macs.hubDb, { project: 'garden', title: 'Spring planting', rows: ['Dig', 'Sow'], at: '2026-12-01T11:00:00.000Z' })
    const merged = MERGES['/api/boards'].merge(await halves('/api/boards', macs.laptop(), macs.hub())) as Rec[]
    expect(merged.map((board) => [board['id'], board['title'], board['mac'], board['rows'].length])).toEqual([
      [`${HUB}_${theirs}`, 'Spring planting', HUB, 2], [mine, 'Spring planting', 'this', 1],
    ])
    expect(merged[0]!['rows'].every((row: Rec) => row['mac'] === HUB && row['id'].startsWith(`${HUB}_`))).toBe(true)
  })

  it('sums history and keeps the later before', () => {
    const page = (history: Rec) => ({ needsYou: [], notes: [], done: [], history })
    const merged = MERGES['/api/items'].merge([
      { mac: 'this', body: page({ total: 60, loaded: 50, before: '2026-11-01T00:00:00.000Z', older: [
        { project: 'garden', agent: 'planter', items: 6, outcomes: 2, latest: '2026-10-01T00:00:00.000Z' },
        { project: 'orchard', agent: 'picker', items: 4, outcomes: 0, latest: null },
      ] }) },
      { mac: HUB, body: page({ total: 55, loaded: 50, before: '2026-11-05T00:00:00.000Z', older: [
        { project: 'garden', agent: 'planter', items: 5, outcomes: 1, latest: '2026-10-09T00:00:00.000Z' },
        { project: 'garden', agent: 'digger', items: 1, outcomes: 0, latest: null },
      ] }) },
    ]) as Rec
    expect(merged['history']).toEqual({
      total: 115, loaded: 100, before: '2026-11-05T00:00:00.000Z',
      older: [
        { project: 'garden', agent: 'digger', items: 1, outcomes: 0, latest: null },
        { project: 'garden', agent: 'planter', items: 11, outcomes: 3, latest: '2026-10-09T00:00:00.000Z' },
        { project: 'orchard', agent: 'picker', items: 4, outcomes: 0, latest: null },
      ],
    })
    const none = MERGES['/api/items'].merge([{ mac: 'this', body: page({ total: 50, loaded: 50, before: null, older: [] }) }, { mac: HUB, body: page({ total: 1, loaded: 1, before: null, older: [] }) }]) as Rec
    expect(none['history'].before).toBeNull()
  })

  it('gives a hub plan a tag that moves when the hub\'s tag moves, and the same tag in tags and plans', async () => {
    const macs = twoMacs()
    const mine = plan(macs.laptopDb, { project: 'garden', title: 'Spring planting', rows: ['Dig'] })
    const theirs = plan(macs.hubDb, { project: 'garden', title: 'Spring planting', rows: ['Dig'] })
    const read = async () => {
      const tags = MERGES['/api/boards/tags'].merge(await halves('/api/boards/tags', macs.laptop(), macs.hub())) as Rec
      const plans = MERGES['/api/boards/plans'].merge([
        { mac: 'this', body: await body(macs.laptop(), `/api/boards/plans?ids=${mine}`) },
        { mac: HUB, body: await body(macs.hub(), `/api/boards/plans?ids=${theirs}`) },
      ]) as Rec
      return { tags, plans }
    }
    const first = await read()
    const hubTag = (first.tags['plans'] as Rec[]).find((entry) => entry['id'] === `${HUB}_${theirs}`)!['tag']
    expect((first.plans['plans'] as Rec[]).map((entry) => [entry['plan'].id, entry['tag']])).toEqual([
      [mine, (first.tags['plans'] as Rec[]).find((entry) => entry['id'] === mine)!['tag']],
      [`${HUB}_${theirs}`, hubTag],
    ])
    const own = (await body(macs.hub(), '/api/boards/tags') as Rec)['plans'][0].tag
    expect(hubTag).toBe(mergedTag(HUB, own))
    expect(hubTag).not.toBe(own)
    plan(macs.hubDb, { project: 'garden', title: 'Spring planting', rows: ['Dig', 'Sow'] })
    const second = await read()
    const moved = (second.tags['plans'] as Rec[]).find((entry) => entry['id'] === `${HUB}_${theirs}`)!['tag']
    expect(moved).not.toBe(hubTag)
    expect((second.plans['plans'] as Rec[])[1]!['tag']).toBe(moved)
    expect((second.tags['plans'] as Rec[]).find((entry) => entry['id'] === mine)!['tag']).toBe((first.tags['plans'] as Rec[]).find((entry) => entry['id'] === mine)!['tag'])
  })

  it('keys a hub\'s closed project apart from the laptop\'s', async () => {
    const macs = twoMacs()
    closeProject(macs.hubDb, 'garden')
    closeProject(macs.laptopDb, 'orchard')
    expect(MERGES['/api/projects/closed'].merge(await halves('/api/projects/closed', macs.laptop(), macs.hub()))).toEqual([`${HUB}\u001fgarden`, 'orchard'])
  })

  it('sorts sessions as the activity route does, across Macs', async () => {
    const macs = twoMacs()
    session(macs.laptopDb, { session: 'l-work', project: 'garden', started: '2026-12-01T10:00:00.000Z' })
    session(macs.hubDb, { session: 'h-work', project: 'garden', started: '2026-12-01T09:00:00.000Z' })
    session(macs.laptopDb, { session: 'l-idle', project: 'garden', started: '2026-12-01T08:00:00.000Z', idle: true })
    session(macs.hubDb, { session: 'h-idle', project: 'garden', started: '2026-12-01T08:30:00.000Z', idle: true })
    const merged = MERGES['/api/activity'].merge(await halves('/api/activity', macs.laptop(), macs.hub())) as Rec[]
    expect(merged.map((row) => [row['session'], row['mac']])).toEqual([[`${HUB}_h-work`, HUB], ['l-work', 'this'], [`${HUB}_h-idle`, HUB], ['l-idle', 'this']])
  })

  it('dedupes a link both Macs hold', () => {
    const link = (fetched_at: string, extra: Rec = {}) => ({ repo: 'owner/garden', branch: 'feat/sow', head_repo: 'owner/garden', fetched_at, ...extra })
    const merged = MERGES['/api/links'].merge([
      { mac: 'this', body: [link('2026-12-01T10:00:00.000Z', { pr_number: 4 }), { repo: 'owner/kitchen', branch: 'main', head_repo: 'owner/kitchen', fetched_at: null }] },
      { mac: HUB, body: [link('2026-12-01T11:00:00.000Z', { pr_number: 5 })] },
    ]) as Rec[]
    expect(merged.map((entry) => [entry['repo'], entry['pr_number'] ?? null])).toEqual([['owner/garden', 5], ['owner/kitchen', null]])
    expect(merged.every((entry) => !('mac' in entry))).toBe(true)
  })

  const graph = (nodes: Rec[], extra: Rec = {}) => ({
    version: 1, nodes, edges: [], roots: [], aliases: {}, truncated: { roots: 0, ancestors: 0, children: 0, dependencies: 0, edges: 0 }, ...extra,
  })
  const node = (key: string, state: string, observed_at: string) => ({ key, state, observed_at })

  it('unions the issue graph', () => {
    const merged = MERGES['/api/issues'].merge([
      { mac: 'this', body: graph([node('owner/garden#1', 'open', 't1')], { edges: [{ kind: 'contains', from: 'owner/garden#1', to: 'owner/garden#2' }], roots: [{ key: 'owner/garden#1' }], aliases: { 'owner/old#1': 'owner/garden#1' } }) },
      { mac: HUB, body: graph([node('owner/garden#2', 'open', 't1'), node('owner/garden#1', 'open', 't1')], { edges: [{ kind: 'contains', from: 'owner/garden#1', to: 'owner/garden#2' }], roots: [{ key: 'owner/garden#1' }, { key: 'owner/garden#2' }] }) },
    ]) as Rec
    expect(MERGES['/api/issues'].validate(merged)).toBe(true)
    expect(merged['nodes'].map((entry: Rec) => entry['key'])).toEqual(['owner/garden#1', 'owner/garden#2'])
    expect(merged['edges']).toHaveLength(1)
    expect(merged['roots'].map((entry: Rec) => entry['key'])).toEqual(['owner/garden#1', 'owner/garden#2'])
    expect(merged['aliases']).toEqual({ 'owner/old#1': 'owner/garden#1' })
    expect(merged['version']).toBe(1)
  })

  it('keeps the later observed_at when both Macs hold one issue key in two states', () => {
    const merged = MERGES['/api/issues'].merge([
      { mac: 'this', body: graph([node('owner/garden#1', 'open', '2026-12-01T10:00:00.000Z'), node('owner/garden#3', 'open', '2026-12-01T10:00:00.000Z')]) },
      { mac: HUB, body: graph([node('owner/garden#1', 'closed', '2026-12-01T11:00:00.000Z'), node('owner/garden#3', 'closed', '2026-12-01T10:00:00.000Z')]) },
    ]) as Rec
    expect(merged['nodes'].map((entry: Rec) => [entry['key'], entry['state']])).toEqual([['owner/garden#1', 'closed'], ['owner/garden#3', 'open']])
  })

  it('sums truncated field by field', () => {
    const merged = MERGES['/api/issues'].merge([
      { mac: 'this', body: graph([], { truncated: { roots: 1, ancestors: 2, children: 3, dependencies: 4, edges: 5 } }) },
      { mac: HUB, body: graph([], { truncated: { roots: 10, ancestors: 20, children: 30, dependencies: 40, edges: 50 } }) },
    ]) as Rec
    expect(merged['truncated']).toEqual({ roots: 11, ancestors: 22, children: 33, dependencies: 44, edges: 55 })
  })

  it('trims closed messages to 100', () => {
    const closed = (prefix: string, start: number) => Array.from({ length: 100 }, (_, n) => ({
      id: `${prefix}${n}`, session: 's', text: 'hi', status: 'acknowledged', revision: 1, created_at: 't',
      closed_at: new Date(Date.UTC(2026, 11, 1, 0, start + n * 2)).toISOString(),
    }))
    const merged = MERGES['/api/messages'].merge([
      { mac: 'this', body: { open: [{ id: 'o2', session: 's', text: 'b', status: 'open', revision: 1, created_at: '2026-12-01T02:00:00.000Z' }], closed: closed('l', 0) } },
      { mac: HUB, body: { open: [{ id: 'o1', session: 's', text: 'a', status: 'open', revision: 1, created_at: '2026-12-01T01:00:00.000Z' }], closed: closed('h', 1) } },
    ]) as Rec
    expect(merged['closed']).toHaveLength(100)
    expect(merged['closed'][0].id).toBe(`${HUB}_h99`)
    expect(merged['closed'][1].id).toBe('l99')
    expect(merged['open'].map((entry: Rec) => [entry['id'], entry['session'], entry['mac']])).toEqual([[`${HUB}_o1`, `${HUB}_s`, HUB], ['o2', 's', 'this']])
  })

  it('refuses a hub body with a missing id or wrong shape', () => {
    for (const [route, merge] of Object.entries(MERGES)) {
      expect(merge.validate({}), `${route} {}`).toBe(false)
      expect(merge.validate([{ id: 1 }]), `${route} [{ id: 1 }]`).toBe(false)
    }
    const question = { id: 'i', title: 't', project: 'garden', agent: 'a', kind: 'question', status: 'open' }
    expect(MERGES['/api/items'].validate({ needsYou: [{ project: 'garden', items: [question] }], notes: [], done: [] })).toBe(true)
    expect(MERGES['/api/items'].validate({ needsYou: [{ project: 'garden', items: [{ ...question, session: 7 }] }], notes: [], done: [] })).toBe(false)
    expect(MERGES['/api/items'].validate({ needsYou: [{ project: 'garden', items: [{ ...question, id: undefined }] }], notes: [], done: [] })).toBe(false)
  })

  describe('chats', () => {
    const day = (n: number) => `2026-12-0${n}T10:00:00.000Z`
    const chat = (id: string, lastActiveAt: string | null, over: Rec = {}) => ({ id, tool: 'claude', title: id, project: 'garden', cwd: '/Users/owner/garden', lastActiveAt, live: false, hidden: [], ...over })
    const body = (chats: Rec[], over: Rec = {}) => ({
      chats, counts: { total: chats.length, hidden: 0, claude: chats.length, copilot: 0, live: 0 }, truncated: false, retention: { claudeDays: 30 }, ...over,
    })

    it('lists both Macs\' chats newest first', () => {
      const merged = MERGES['/api/chats'].merge([
        { mac: 'this', body: body([chat('a', day(1)), chat('c', day(3)), chat('z', null)]) },
        { mac: HUB, body: body([chat('b', day(2)), chat('d', day(4)), chat('y', null)]) },
      ]) as Rec
      expect(merged['chats'].map((entry: Rec) => [entry['id'], entry['mac']])).toEqual([
        [`${HUB}_d`, HUB], ['c', 'this'], [`${HUB}_b`, HUB], ['a', 'this'], [`${HUB}_y`, HUB], ['z', 'this'],
      ])
    })

    it('adds counts field by field, takes truncated from either Mac and claudeDays from This Mac', () => {
      const merged = MERGES['/api/chats'].merge([
        { mac: HUB, body: body([chat('b', day(2))], { counts: { total: 5, hidden: 2, claude: 3, copilot: 2, live: 1 }, truncated: true, retention: { claudeDays: 14 } }) },
        { mac: 'this', body: body([chat('a', day(1))], { counts: { total: 7, hidden: 1, claude: 6, copilot: 1, live: 0 }, retention: { claudeDays: 30 } }) },
      ]) as Rec
      expect(merged['counts']).toEqual({ total: 12, hidden: 3, claude: 9, copilot: 3, live: 1 })
      expect(merged['truncated']).toBe(true)
      expect(merged['retention']).toEqual({ claudeDays: 30 })
      const calm = MERGES['/api/chats'].merge([{ mac: 'this', body: body([]) }, { mac: HUB, body: body([]) }]) as Rec
      expect(calm['truncated']).toBe(false)
    })

    it('refuses a chats body with a chat that has no id', () => {
      const validate = MERGES['/api/chats'].validate
      expect(validate(body([chat('a', day(1))]))).toBe(true)
      expect(validate({ ...body([]), chats: [{ tool: 'claude' }] })).toBe(false)
      expect(validate({ ...body([]), chats: [{ id: 'a' }] })).toBe(false)
      expect(validate({ ...body([]), chats: [{ id: 'a', tool: 'claude', session: 7 }] })).toBe(false)
      expect(validate({ ...body([]), counts: { total: 0, hidden: 0, claude: 0, copilot: 0 } })).toBe(false)
      expect(validate({ ...body([]), truncated: 'no' })).toBe(false)
      expect(validate({ ...body([]), retention: {} })).toBe(false)
    })
  })

  it('merges three halves', async () => {
    const laptopDb = freshDb()
    const hubDb = freshDb()
    const otherDb = freshDb()
    ask(laptopDb, { project: 'garden', title: 'a', at: '2026-12-01T10:00:00.000Z' })
    ask(hubDb, { project: 'garden', title: 'b', at: '2026-12-01T11:00:00.000Z' })
    ask(otherDb, { project: 'garden', title: 'c', at: '2026-12-01T12:00:00.000Z' })
    plan(laptopDb, { project: 'garden', title: 'p', rows: ['x'], at: '2026-12-01T10:00:00.000Z' })
    plan(hubDb, { project: 'garden', title: 'p', rows: ['x'], at: '2026-12-01T12:00:00.000Z' })
    plan(otherDb, { project: 'garden', title: 'p', rows: ['x'], at: '2026-12-01T11:00:00.000Z' })
    const three = async (path: string) => [
      { mac: 'this', body: await body(viewerOf(laptopDb), path) },
      { mac: HUB, body: await body(viewerOf(hubDb), path) },
      { mac: OTHER, body: await body(viewerOf(otherDb), path) },
    ]
    const items = MERGES['/api/items'].merge(await three('/api/items')) as Rec
    expect(items['needsYou'][0].items.map((item: Rec) => [item['title'], item['mac']])).toEqual([['c', OTHER], ['b', HUB], ['a', 'this']])
    const boards = MERGES['/api/boards'].merge(await three('/api/boards')) as Rec[]
    expect(boards.map((board) => board['mac'])).toEqual([HUB, OTHER, 'this'])
    expect(boards[1]!['id'].startsWith(`${OTHER}_`)).toBe(true)
    const listed = (id: string, lastActiveAt: string, claude: number) => ({
      chats: [{ id, tool: 'claude', lastActiveAt }], counts: { total: claude, hidden: 0, claude, copilot: 0, live: 0 }, truncated: false, retention: { claudeDays: 30 },
    })
    const chats = MERGES['/api/chats'].merge([
      { mac: OTHER, body: listed('c', '2026-12-01T12:00:00.000Z', 3) },
      { mac: HUB, body: listed('b', '2026-12-01T11:00:00.000Z', 2) },
      { mac: 'this', body: listed('a', '2026-12-01T10:00:00.000Z', 1) },
    ]) as Rec
    expect(chats['chats'].map((entry: Rec) => entry['mac'])).toEqual([OTHER, HUB, 'this'])
    expect(chats['counts']['claude']).toBe(6)
  })
})
