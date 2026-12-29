// Release 4: the launcher's pure model (K1 to K3, C7, C8, T1, T3). Ranking, groups, the empty state's tiles, the
// recent places and the tile pictures' markup. No DOM, storage or clock of its own: everything is passed in.
import { describe, expect, it, vi } from 'vitest'
import {
  KIND_ORDER,
  GROUP_SIZE,
  RESULT_LIMIT,
  RECENT_KEY,
  TILE_DISCS,
  TILE_LANES,
  TILE_BAR_STEPS,
  scoreEntry,
  projectQueryOf,
  goToEntries,
  launcherGroups,
  emptyState,
  readRecent,
  rememberRecent,
  tilePictures,
  type Entry,
} from '../public/launcher.js'
import { KEYBOARD_COMMANDS } from '../public/keys.js'
import type { StepState } from '../public/lanes.js'

const entry = (over: Partial<Entry> & Pick<Entry, 'kind' | 'title'>): Entry => ({
  id: `${over.kind}:${over.title}`,
  sub: '',
  keywords: [],
  project: null,
  weak: false,
  keys: '',
  guest: true,
  action: { type: 'go', id: 'dashboard' },
  ...over,
})

const project = (name: string): Entry => entry({
  id: `project:${name}`, kind: 'Project', title: name, sub: 'Project', keywords: [name], project: name,
  action: { type: 'project', name },
})
const archived = (name: string): Entry => entry({
  id: `archived:${name}`, kind: 'Archived project', title: name, sub: 'Archived · 2 waiting', keywords: [name],
  project: name, guest: false, action: { type: 'peek', name }, alt: { type: 'reopen', name },
})
// A record as the search gives it: it matched on a field the row does not show, so its words are only its title.
let nextAsk = 0
const ask = (title: string, projectName: string): Entry => {
  const targetId = `ask-${++nextAsk}`
  return entry({
    id: `item:${targetId}`, kind: 'Ask', title, sub: 'Ask', project: projectName, targetId,
    action: { type: 'ask', id: targetId },
  })
}
// Kind Setting, for scoring only: pull request 2 builds the real ones.
const setting = (label: string): Entry => entry({ kind: 'Setting', title: label, sub: 'Settings' })

describe('the constants', () => {
  it('hold the decisions\' numbers and the kind order', () => {
    expect(GROUP_SIZE).toBe(6)
    expect(RESULT_LIMIT).toBe(40)
    expect(RECENT_KEY).toBe('agent-inbox-launcher-recent')
    expect(TILE_DISCS).toBe(8)
    expect(TILE_LANES).toBe(3)
    expect(TILE_BAR_STEPS).toBe(16)
    expect(KIND_ORDER).toEqual(['Archived project', 'Project', 'Go to', 'Ask', 'Plan', 'Session', 'Setting',
      'Settings group', 'Action', 'Mac', 'Guide', 'Agent card', 'Chat', 'Note', 'Answer', 'Finished', 'Archived plan'])
    expect(Object.isFrozen(KIND_ORDER)).toBe(true)
  })
})

describe('scoreEntry and launcherGroups', () => {
  it('gar puts garden first, then its asks', () => {
    const entries = [project('garden'), project('kitchen')]
    const records = [ask('Pick pear 1', 'garden')]
    const out = launcherGroups('gar', { entries, records, findCount: 1 })
    expect(out.groups[0]).toMatchObject({ kind: 'Project', label: 'Project' })
    expect(out.groups[0]?.items).toHaveLength(1)
    expect(out.groups[0]?.items[0]?.title).toBe('garden')
    expect(out.groups[1]?.kind).toBe('Ask')
    expect(out.groups[1]?.items.map((e) => e.title)).toEqual(['Pick pear 1'])
    expect(out.groups).toHaveLength(2)
    expect(scoreEntry('gar', project('garden'), 'garden')).toBe(188)
    expect(projectQueryOf(' GAr ', ['kitchen', 'garden'])).toBe('garden')
    expect(projectQueryOf('g', ['garden'])).toBeNull()
    expect(projectQueryOf('pear', ['garden'])).toBeNull()
  })

  it('calm is not found inside mulch', () => {
    expect(scoreEntry('calm', { ...setting('Mulch the paths'), kind: 'Ask' }, null)).toBe(0)
    expect(scoreEntry('calm', setting('Motion: Calm'), null)).toBe(88)
  })

  it('count tok starts the title', () => {
    expect(scoreEntry('count tok', setting('Count tokens in chats'), null)).toBe(103)
    expect(scoreEntry('tok chats', setting('Count tokens in chats'), null)).toBe(65)
  })

  it('the ladder', () => {
    const water = entry({ kind: 'Ask', title: 'Water the orchard', sub: 'Ask · garden' })
    const cases: Array<[string, number]> = [
      ['water the orchard', 120], ['water', 100], ['orch', 85], ['ter the', 70], ['wto', 60], ['watr', 55],
      ['orchrd', 55], ['wtr', 30], ['gard', 45],
    ]
    for (const [query, score] of cases) expect([query, scoreEntry(query, water, null)]).toEqual([query, score])
    expect(scoreEntry('  Water ', water, null)).toBe(100)
    expect(scoreEntry('water', { ...water, weak: true }, null)).toBe(70)
    expect(scoreEntry('zzz', water, null)).toBe(0)
    expect(scoreEntry('zzz', { ...water, weak: true }, null)).toBe(0)
  })

  it('the kind and project boosts', () => {
    const t = 'Water the orchard'
    expect(scoreEntry('water', entry({ kind: 'Go to', title: t }), null)).toBe(108)
    expect(scoreEntry('water', entry({ kind: 'Settings group', title: t }), null)).toBe(103)
    expect(scoreEntry('water', entry({ kind: 'Answer', title: t }), null)).toBe(94)
    expect(scoreEntry('water', entry({ kind: 'Finished', title: t }), null)).toBe(94)
    for (const kind of ['Ask', 'Plan', 'Session']) {
      expect(scoreEntry('water', entry({ kind, title: t, project: 'garden' }), 'garden')).toBe(170)
    }
    expect(scoreEntry('water', entry({ kind: 'Note', title: t, project: 'garden' }), 'garden')).toBe(100)
    expect(scoreEntry('water', entry({ kind: 'Ask', title: t, project: 'kitchen' }), 'garden')).toBe(100)
    expect(scoreEntry('gar', project('garden'), null)).toBe(108)
    expect(scoreEntry('gar', project('garden'), 'gardens')).toBe(108)
  })

  it('6 a group, 40 in all', () => {
    const records = Array.from({ length: 10 }, (_, i) => ask(`Pick pear ${i + 1}`, 'garden'))
    const one = launcherGroups('pick', { entries: [], records, findCount: 10 })
    expect(one.groups).toHaveLength(1)
    expect(one.groups[0]?.kind).toBe('Ask')
    expect(one.groups[0]?.items.map((e) => e.title)).toEqual(records.slice(0, 6).map((e) => e.title))

    const kinds = ['Project', 'Go to', 'Session', 'Setting', 'Settings group', 'Action', 'Mac', 'Guide', 'Agent card']
    const entries = kinds.flatMap((kind) => Array.from({ length: 6 }, (_, i) => entry({ kind, title: `pick ${kind} ${i}` })))
    const many = launcherGroups('pick', { entries, records: [], findCount: 0 })
    expect(many.groups.flatMap((g) => g.items)).toHaveLength(40)
    expect(many.groups.every((g) => g.items.length <= 6)).toBe(true)
    expect(many.groups.at(-1)?.items).toHaveLength(4)
  })

  it('records keep the order given; groups lead by their best score, ties by the kind order', () => {
    const records = [
      entry({ kind: 'Plan', title: 'Mend the gate', id: 'item:p1', sub: 'Plan', keywords: ['pear'] }),
      entry({ kind: 'Plan', title: 'Pear harvest', id: 'item:p2', sub: 'Plan' }),
      entry({ kind: 'Note', title: 'Pear', id: 'item:n1', sub: 'Note' }),
      entry({ kind: 'Answer', title: 'Pear', id: 'item:a1', sub: 'Answer' }),
    ]
    const entries = [entry({ kind: 'Chat', title: 'pear jam', sub: 'Chat' }), entry({ kind: 'Guide', title: 'pears', sub: 'Guide' })]
    const out = launcherGroups('pear', { entries, records, findCount: 4 })
    // Note "Pear" 120; Answer "Pear" 114; Plan (best 100); Guide "pears" and Chat "pear jam" 100, Plan heads the tie.
    expect(out.groups.map((g) => g.kind)).toEqual(['Note', 'Answer', 'Plan', 'Guide', 'Chat'])
    expect(out.groups.map((g) => g.label)).toEqual(['Note', 'Answered before', 'Plan', 'Guide', 'Chat'])
    expect(out.groups[2]?.items.map((e) => e.id)).toEqual(['item:p1', 'item:p2'])
    const label = launcherGroups('gate', { entries: [], records: [entry({ kind: 'Archived plan', title: 'gate' })], findCount: 1 })
    expect(label.groups[0]?.label).toBe('Archived plans')
  })

  it('a group is placed by the best row it shows, never by one cut off by its size', () => {
    // Six asks that hold "pear" as a word (85 each), then a seventh titled "Pear" (120), which the group's six cut.
    const records = [
      ...Array.from({ length: 6 }, (_, i) => ask(`Pick pear ${i + 1}`, 'garden')),
      ask('Pear', 'garden'),
      entry({ kind: 'Note', title: 'Pear harvest', id: 'item:n1', sub: 'Note' }),
    ]
    const out = launcherGroups('pear', { entries: [], records, findCount: 8 })
    expect(out.groups.map((g) => g.kind)).toEqual(['Note', 'Ask'])
    expect(out.groups[1]?.items.map((e) => e.title)).toEqual(records.slice(0, 6).map((e) => e.title))
  })

  it('a lone archived group', () => {
    const two = launcherGroups('', { entries: [archived('orchard'), archived('kitchen'), project('garden')], records: [], findCount: 0, group: 'archived' })
    expect(two.groups).toHaveLength(1)
    expect(two.groups[0]).toMatchObject({ kind: 'Archived project', label: 'Archived projects (2)' })
    expect(two.groups[0]?.items.map((e) => e.title)).toEqual(['orchard', 'kitchen'])
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((c) => `${c}-orchard`)
    const seven = launcherGroups('  ', { entries: names.map(archived), records: [], findCount: 0, group: 'archived' })
    expect(seven.groups[0]?.items).toHaveLength(7)
    expect(seven.groups[0]?.label).toBe('Archived projects (7)')
    expect(launcherGroups('', { entries: [archived('orchard')], records: [], findCount: 3 })).toEqual({ groups: [], findCount: 0 })
  })

  it('archived only by name', () => {
    const entries = [archived('orchard'), archived('kitchen'), project('garden')]
    const orc = launcherGroups('orc', { entries, records: [], findCount: 0 })
    expect(orc.groups).toHaveLength(1)
    expect(orc.groups[0]).toMatchObject({ kind: 'Archived project', label: 'Archived projects (2)' })
    expect(orc.groups[0]?.items.map((e) => e.title)).toEqual(['orchard'])
    expect(launcherGroups('wait', { entries, records: [], findCount: 0 }).groups).toEqual([])
  })

  it('a name with a hyphen or an underscore is found typed whole (WC-1)', () => {
    // the archived row's title is the rail's narrow label, which writes '-' and '_' as spaces (plan ruling 23)
    const rose = { ...archived('rose-garden'), title: 'rose garden', keywords: ['rose-garden', 'rose-garden'] }
    const herb = { ...archived('herb_bed'), title: 'herb bed', keywords: ['herb_bed', 'herb_bed'] }
    for (const [typed, title] of [['rose-garden', 'rose garden'], ['rose-g', 'rose garden'], ['herb_bed', 'herb bed']] as const) {
      const out = launcherGroups(typed, { entries: [rose, herb], records: [], findCount: 0 })
      expect(out.groups[0]?.items.map((e) => e.title), typed).toEqual([title])
    }
    expect(scoreEntry('rose-garden', rose, null)).toBe(scoreEntry('rose garden', rose, null))
    // a session in that project, found by the project's name typed whole
    const session = entry({ kind: 'Session', title: 'Weeding the beds', sub: 'Session · rose-garden · working', keywords: ['rose-garden'], project: 'rose-garden' })
    expect(scoreEntry('rose-garden', session, null)).toBeGreaterThan(0)
    // a title that holds the hyphen itself keeps its exact match
    expect(scoreEntry('pear-tree', project('pear-tree'), null)).toBe(120 + 8)
  })

  it('the find count passes through', () => {
    expect(launcherGroups('pick', { entries: [], records: [ask('Pick pear 1', 'garden')], findCount: 7 }).findCount).toBe(7)
  })

  it('inputs are not changed', () => {
    const entries = Object.freeze([project('garden'), archived('orchard')].map((e) => Object.freeze(e)))
    const records = Object.freeze([Object.freeze(ask('Pick pear 1', 'garden'))])
    const before = structuredClone({ entries, records })
    launcherGroups('gar', { entries, records, findCount: 1 })
    expect({ entries, records }).toEqual(before)
  })
})

describe('an Action row listed through its target\'s title (C65)', () => {
  // An Action row as public/palette.js builds one on a target: its sub-line names the target, and `via` says which.
  const act = (n: number, title: string, target: string, targetTitle: string, keywords: string[] = []): Entry => entry({
    id: `action:act-${n}`, kind: 'Action', title, sub: `Action · ${targetTitle}`, keywords,
    via: { target, title: targetTitle }, action: { type: 'action', id: `act-${n}` },
  })
  const ASK = 'Pick pear 1'
  const askActs = () => [
    act(1, 'Resolve', 'ask', ASK), act(2, 'Dismiss', 'ask', ASK), act(3, 'Note', 'ask', ASK),
    act(5, 'Not now · 4h', 'ask', ASK), act(6, 'Tomorrow', 'ask', ASK), act(7, 'Next week', 'ask', ASK),
  ]
  const actionIds = (out: ReturnType<typeof launcherGroups>) =>
    out.groups.filter((g) => g.kind === 'Action').flatMap((g) => g.items.map((e) => e.id))

  it('the target\'s title lists two of its actions, the first two given', () => {
    const out = launcherGroups(ASK, { entries: askActs(), records: [ask(ASK, 'garden')], findCount: 1 })
    expect(out.groups.find((g) => g.kind === 'Ask')?.items.map((e) => e.title)).toEqual([ASK])
    expect(actionIds(out)).toEqual(['action:act-1', 'action:act-2'])
    // a word of the title alone does the same
    expect(actionIds(launcherGroups('pear', { entries: askActs(), records: [], findCount: 0 }))).toEqual(['action:act-1', 'action:act-2'])
  })

  it('an action its own words match is always listed', () => {
    expect(actionIds(launcherGroups('tomorrow', { entries: askActs(), records: [], findCount: 0 }))).toEqual(['action:act-6'])
    // keywords are its own words too
    const option = act(15, 'Answer with an option: Now', 'ask', ASK, ['Now'])
    expect(actionIds(launcherGroups('now', { entries: [...askActs(), option], records: [], findCount: 0 })))
      .toEqual(['action:act-5', 'action:act-15'])
  })

  it('a word in both an action\'s name and its target\'s title keeps the name\'s match, and two more through the title', () => {
    const title = 'Tomorrow or next week?'
    const acts = [
      act(1, 'Resolve', 'ask', title), act(2, 'Dismiss', 'ask', title), act(3, 'Note', 'ask', title),
      act(6, 'Tomorrow', 'ask', title), act(7, 'Next week', 'ask', title),
    ]
    const out = launcherGroups('tomorrow', { entries: acts, records: [], findCount: 0 })
    // Tomorrow's own name first (its exact title), then the first two through the title, in the order given
    expect(actionIds(out)).toEqual(['action:act-6', 'action:act-1', 'action:act-2'])
  })

  it('two a target: each target keeps its own first two', () => {
    const plan = 'Pear harvest'
    const acts = [
      ...askActs(),
      act(25, 'Answer', 'plan', plan), act(27, 'Plan flow', 'plan', plan), act(28, 'Archive', 'plan', plan),
    ]
    expect(actionIds(launcherGroups('pear', { entries: acts, records: [], findCount: 0 })))
      .toEqual(['action:act-1', 'action:act-2', 'action:act-25', 'action:act-27'])
  })

  it('a row with no target is never cut', () => {
    const plain = Array.from({ length: 4 }, (_, i) => entry({ kind: 'Action', title: `pear ${i}`, sub: 'Action' }))
    expect(launcherGroups('pear', { entries: plain, records: [], findCount: 0 }).groups[0]?.items).toHaveLength(4)
  })
})

describe('goToEntries', () => {
  it('every G command but G A and G O, Agent cards only when shown, then Keyboard shortcuts', () => {
    const shown = goToEntries(KEYBOARD_COMMANDS, { cardsShown: true })
    const ids = shown.map((e) => e.id)
    expect(ids).toEqual(['go:dashboard', 'go:needsYou', 'go:boards', 'go:find', 'go:findNotes', 'go:findAll',
      'go:findChats', 'go:cards', 'go:setup', 'go:sessions', 'go:help'])
    expect(shown[0]).toEqual({
      id: 'go:dashboard', kind: 'Go to', title: 'Home', sub: 'Go to', keywords: [], project: null, weak: false,
      keys: 'G D', guest: true, action: { type: 'go', id: 'dashboard' },
    })
    expect(shown.at(-1)).toEqual({
      id: 'go:help', kind: 'Go to', title: 'Keyboard shortcuts', sub: 'Go to', keywords: [], project: null,
      weak: false, keys: '?', guest: true, action: { type: 'help' },
    })
    expect(goToEntries(KEYBOARD_COMMANDS, { cardsShown: false }).map((e) => e.id)).not.toContain('go:cards')
  })
})

describe('emptyState', () => {
  const tileWords = (tiles: Array<{ title: string, sub: string }>) => tiles.map((t) => [t.title, t.sub])

  it('tiles at 0', () => {
    const { tiles, recent } = emptyState({ queue: [], working: 0, plans: [], recent: [] })
    expect(tileWords(tiles)).toEqual([
      ['Nothing to answer', 'All clear'],
      ['See what agents do', '0 working'],
      ['Open a plan', '0 active'],
      ['Find something old', 'Answers, notes, chats'],
    ])
    expect(tiles.map((t) => t.keys)).toEqual(['', '', 'G P', 'G F'])
    expect(tiles.map((t) => t.id)).toEqual(['answer', 'agents', 'plan', 'find'])
    expect(tiles.map((t) => t.action)).toEqual([
      { type: 'go', id: 'dashboard' }, { type: 'go', id: 'sessions' }, { type: 'go', id: 'boards' }, { type: 'go', id: 'find' },
    ])
    expect(recent).toEqual([])
  })

  it('tiles at n', () => {
    const queue = [{ id: 'q1', project: 'garden' }, { id: 'q2', project: 'garden' }, { id: 'q3', project: 'kitchen' }]
    const one = emptyState({ queue, working: 2, plans: [{ id: 'a', needs: false }, { id: 'b', needs: true }], recent: [] })
    expect(one.tiles[0]).toMatchObject({ title: 'Answer the next ask', sub: '3 waiting', action: { type: 'ask', id: 'q1' } })
    expect(one.tiles[1]?.sub).toBe('2 working')
    expect(one.tiles[2]).toMatchObject({ sub: '1 needs you', action: { type: 'item', id: 'b' } })
    const two = emptyState({ queue, working: 2, plans: [{ id: 'a', needs: true }, { id: 'b', needs: true }], recent: [] })
    expect(two.tiles[2]).toMatchObject({ sub: '2 need you', action: { type: 'item', id: 'a' } })
    const calm = emptyState({ queue, working: 2, plans: [{ id: 'a', needs: false }, { id: 'b', needs: false }], recent: [] })
    expect(calm.tiles[2]).toMatchObject({ sub: '2 active', action: { type: 'item', id: 'a' } })
  })

  it('recents skip the dead and write nothing', () => {
    const raw = JSON.stringify([{ kind: 'Project', id: 'project:garden' }, { kind: 'Plan', id: 'item:gone' }, 'junk', { kind: 'Chat' }])
    const storage = { getItem: vi.fn(() => raw), setItem: vi.fn() }
    expect(readRecent(storage)).toEqual([{ kind: 'Project', id: 'project:garden' }, { kind: 'Plan', id: 'item:gone' }])
    expect(storage.getItem).toHaveBeenCalledWith(RECENT_KEY)
    const garden = project('garden')
    expect(emptyState({ queue: [], working: 0, plans: [], recent: [garden, null] }).recent).toEqual([garden])
    expect(storage.setItem).not.toHaveBeenCalled()
    for (const bad of [null, '', 'not json', '{"kind":"Project"}', '42']) {
      expect(readRecent({ getItem: () => bad })).toEqual([])
    }
    expect(readRecent({ getItem: () => { throw new Error('denied') } })).toEqual([])
    const five = [1, 2, 3, 4, 5].map((n) => project(`p${n}`))
    expect(emptyState({ queue: [], working: 0, plans: [], recent: five }).recent).toEqual(five.slice(0, 4))
  })

  it('remembering puts a place first, once, 8 at most', () => {
    const store = new Map<string, string>()
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) } }
    for (let n = 1; n <= 10; n++) rememberRecent(storage, { kind: 'Project', id: `project:p${n}` })
    const stored = JSON.parse(store.get(RECENT_KEY) ?? '[]')
    expect(stored).toHaveLength(8)
    expect(stored.map((p: { id: string }) => p.id)).toEqual([10, 9, 8, 7, 6, 5, 4, 3].map((n) => `project:p${n}`))
    rememberRecent(storage, { kind: 'Project', id: 'project:p6' })
    const again = JSON.parse(store.get(RECENT_KEY) ?? '[]')
    expect(again.map((p: { id: string }) => p.id)).toEqual([6, 10, 9, 8, 7, 5, 4, 3].map((n) => `project:p${n}`))
    expect(again[0]).toEqual({ kind: 'Project', id: 'project:p6' })
    // a storage that refuses to write loses the place, never the choice
    expect(() => rememberRecent({ getItem: () => null, setItem: () => { throw new Error('full') } }, { kind: 'Chat', id: 'chat:x:1' })).not.toThrow()
  })
})

describe('tilePictures', () => {
  const DAY = '2026-03-04'
  const at = (hm: string): number => Date.parse(`${DAY}T${hm.length === 5 ? `${hm}:00` : hm}Z`)
  const iso = (hm: string): string => new Date(at(hm)).toISOString()
  const nowMs = at('15:00')
  const slotOf = (name: string | null | undefined) => (name === 'garden' ? '1' : name === 'kitchen' ? '2' : '0')
  const count = (markup: string, needle: string) => markup.split(needle).length - 1
  const spans = [
    { id: 1, session: 's1', project: 'garden', agent: 'claude-code', started_at: iso('14:12'), last_active_at: iso('14:44'), ended_at: iso('14:48') },
    { id: 2, session: 's1', project: 'garden', agent: 'claude-code', started_at: iso('14:52'), last_active_at: iso('14:56'), ended_at: null },
    { id: 3, session: 's2', project: 'kitchen', agent: 'copilot', started_at: iso('14:40'), last_active_at: iso('14:59'), ended_at: null },
  ]
  const s1 = { session: 's1', project: 'garden', row: { session: 's1', host_tool_at: iso('14:58:30') } }
  const queueOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, project: i % 2 ? 'kitchen' : 'garden' }))
  const plan = { id: 'pl', states: [...Array(10).fill('done'), ...Array(5).fill('needs'), ...Array(5).fill('todo')] as StepState[] }
  const planStates = (p: unknown) => (p as typeof plan).states
  const base = { queue: [] as Array<{ id: string, project: string | null }>, cards: [] as Array<typeof s1>, spans, plan: null, nowMs, slotOf, planStates }

  it('the queue picture draws 8 discs of 10', () => {
    const { queue } = tilePictures({ ...base, queue: queueOf(10) })
    expect(queue.startsWith('<span class="tile-pic tile-pic-queue" aria-hidden="true">')).toBe(true)
    expect(count(queue, 'class="tile-disc"')).toBe(8)
    expect(queue).toContain('<span class="tile-disc" data-slot="1"></span><span class="tile-disc" data-slot="2"></span>')
    expect(count(tilePictures({ ...base, queue: queueOf(3) }).queue, 'class="tile-disc"')).toBe(3)
  })

  it('one lane and three lanes', () => {
    const one = tilePictures({ ...base, cards: [s1] }).lanes
    expect(one).toContain('<span class="tile-pic tile-pic-lanes" data-lanes="1" aria-hidden="true">')
    expect(count(one, 'class="tile-lane"')).toBe(1)
    expect(one).toContain('<span class="tile-lane" data-slot="1">')
    expect(one).toContain('<i style="left:0%;width:46.7%"></i>')
    expect(one).toContain('<i style="left:73.3%;width:26.7%"></i>')
    expect(count(one, '<i ')).toBe(2)
    const five = Array.from({ length: 5 }, (_, i) => ({ session: `s${i + 1}`, project: 'garden', row: { session: `s${i + 1}` } }))
    const three = tilePictures({ ...base, cards: five }).lanes
    expect(three).toContain('data-lanes="3"')
    expect(count(three, 'class="tile-lane"')).toBe(3)
  })

  it('no lanes before the history is ready', () => {
    const out = tilePictures({ ...base, queue: queueOf(2), cards: [s1], spans: null, plan })
    expect(out.lanes).toBe('')
    expect(out.queue).not.toBe('')
    expect(out.steps).not.toBe('')
  })

  it('the picture\'s plan is the one that needs you', () => {
    const { steps } = tilePictures({ ...base, plan })
    expect(steps.startsWith('<span class="tile-pic tile-pic-steps" aria-hidden="true">')).toBe(true)
    expect(count(steps, '<i ')).toBe(3)
    expect(steps).toContain('<i data-state="done" style="flex-grow:10"></i>')
    expect(steps).toContain('<i data-state="needs" style="flex-grow:5"></i>')
    const few = tilePictures({ ...base, plan: { states: ['done', 'needs', 'todo'] }, planStates: (p: unknown) => (p as { states: StepState[] }).states }).steps
    expect(count(few, '<i ')).toBe(3)
    expect(few).toContain('<i data-state="todo" style="flex-grow:1"></i>')
  })

  it('nothing to draw draws nothing', () => {
    expect(tilePictures({ ...base, cards: [] })).toEqual({ queue: '', lanes: '', steps: '' })
    expect(tilePictures({ ...base, plan: { states: ['na'] }, planStates: () => ['na'] as StepState[] }).steps).toBe('')
  })

  it('a slot is written as text, never as markup', () => {
    const { queue } = tilePictures({ ...base, queue: queueOf(1), slotOf: () => '"><b>' })
    expect(queue).toContain('data-slot="&quot;&gt;&lt;b&gt;"')
    expect(queue).not.toContain('<b>')
  })
})
