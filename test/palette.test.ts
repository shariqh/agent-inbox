import { describe, expect, it } from 'vitest'
import { ACTIONS, NOT_BUILT, actionEntries } from '../public/palette.js'
import { launcherGroups } from '../public/launcher.js'
import type { ActionContext, ActionEntry, ActionRow } from '../public/palette.js'
import { GUEST_HIDDEN, guestWriteAllowed } from '../public/guest-view.js'
import { KEYBOARD_COMMANDS } from '../public/keys.js'
import { SETTINGS_INDEX } from '../public/settings-index.js'

// ── release 4: the action table ────────────────────────────────────────────

type Ctx = ActionContext
const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  view: 'this-mac',
  ask: null,
  unsent: null,
  plan: null,
  page: null,
  session: null,
  chat: null,
  card: null,
  projects: [],
  agents: [],
  macChoices: [],
  prefs: { theme: 'light', motion: 'full', groupPlans: false },
  canStart: false,
  drawn: [],
  ...over,
})

// The action table's id, name and kind columns, copied from the plan's table.
const NAMES: Array<[string, string, string]> = [
  ['act-01', 'Resolve', 'ask'],
  ['act-02', 'Dismiss', 'ask'],
  ['act-03', 'Note', 'ask'],
  ['act-04', 'Snooze 4h', 'ask'],
  ['act-05', 'Not now · 4h', 'ask'],
  ['act-06', 'Tomorrow', 'ask'],
  ['act-07', 'Next week', 'ask'],
  ['act-08', 'Pin for later', 'ask'],
  ['act-09', 'Pin', 'ask'],
  ['act-10', 'Needs clarification', 'ask'],
  ['act-11', 'Decline', 'ask'],
  ['act-12', 'I’ll take a while', 'ask'],
  ['act-13', 'I’ve done my part', 'ask'],
  ['act-14', 'Send', 'ask'],
  ['act-15', 'Answer with an option', 'ask'],
  ['act-16', 'Reply', 'ask'],
  ['act-17', 'Open ask', 'ask'],
  ['act-18', 'Show on Agents ›', 'ask'],
  ['act-19', 'Retry', 'ask'],
  ['act-20', 'Use this text', 'ask'],
  ['act-21', 'Discard', 'ask'],
  ['act-23', 'With the agent', 'ask'],
  ['act-24', 'Priority', 'ask'],
  ['act-25', 'Answer', 'plan'],
  ['act-26', 'Open plan', 'plan'],
  ['act-27', 'Plan flow', 'plan'],
  ['act-28', 'Archive', 'plan'],
  ['act-29', 'Archive all', 'plan'],
  ['act-30', 'Hide completed rows', 'plan'],
  ['act-31', 'Group by parent issue', 'plan'],
  ['act-32', 'Open', 'session'],
  ['act-33', 'Message', 'session'],
  ['act-34', 'New session…', 'session'],
  ['act-35', 'Take over in Terminal', 'session'],
  ['act-36', 'Resume in Terminal', 'session'],
  ['act-37', 'Open in Terminal', 'session'],
  ['act-38', 'Transcript', 'session'],
  ['act-39', 'Copy attach command', 'session'],
  ['act-40', 'Open desk', 'session'],
  ['act-41', 'Open in claude.ai', 'session'],
  ['act-42', 'Remove worktree…', 'session'],
  ['act-43', 'Forget…', 'session'],
  ['act-44', 'Resume', 'chat'],
  ['act-45', 'Copy resume', 'chat'],
  ['act-46', 'Continue here…', 'chat'],
  ['act-47', 'Show session', 'chat'],
  ['act-48', 'Jump to session', 'chat'],
  ['act-49', 'Go to Home', 'navigation'],
  ['act-50', 'Go to Needs you', 'navigation'],
  ['act-51', 'Go to Plans', 'navigation'],
  ['act-52', 'Go to Find', 'navigation'],
  ['act-53', 'Find: Notes', 'navigation'],
  ['act-54', 'Find: All', 'navigation'],
  ['act-55', 'Find: Chats', 'navigation'],
  ['act-56', 'Go to Agent cards', 'navigation'],
  ['act-57', 'Go to Settings', 'navigation'],
  ['act-58', 'Go to Agents', 'navigation'],
  ['act-59', 'Switch project', 'project'],
  ['act-60', 'Filter by agent', 'project'],
  ['act-61', 'Archive project', 'project'],
  ['act-62', 'Reopen project', 'project'],
  ['act-63', 'Show This Mac', 'mac'],
  ['act-64', 'Show studio', 'mac'],
  ['act-65', 'Show all Inboxes', 'mac'],
  ['act-66', 'Show keys', 'help'],
  ['act-67', 'Keyboard', 'help'],
  ['act-69', 'Agent Inbox Guide', 'help'],
  ['act-70', 'What agents are told', 'help'],
  ['act-71', 'Logs', 'help'],
  ['act-72', 'Switch to dark', 'setting'],
  ['act-73', 'Switch to light', 'setting'],
  ['act-74', 'Follow the system appearance', 'setting'],
  ['act-75', 'Turn on Calm motion', 'setting'],
  ['act-76', 'Connect Google Drive', 'setting'],
  ['act-77', 'Check for updates', 'app'],
  ['act-78', 'Download update', 'app'],
  ['act-79', 'Install and restart', 'app'],
  ['act-80', 'Set up agents', 'app'],
  ['act-81', 'Update agents', 'app'],
  ['act-82', 'Add a Mac', 'mac'],
  ['act-83', 'Connect to another Mac', 'mac'],
  ['act-84', 'Update studio', 'mac'],
  ['act-85', 'Check', 'agent-card'],
  ['act-86', 'Turn on', 'agent-card'],
  ['act-87', 'Turn off', 'agent-card'],
  ['act-88', 'Change server', 'agent-card'],
  ['act-89', 'Add by address', 'agent-card'],
  ['act-90', 'Add a server', 'agent-card'],
  ['act-91', 'Make it a server', 'agent-card'],
  ['act-92', 'Refresh', 'agent-card'],
]

const ALL_IDS = Array.from({ length: 92 }, (_, i) => `act-${String(i + 1).padStart(2, '0')}`)
const isFold = (row: ActionRow) => row.run.type === 'fold'
const row = (id: string): ActionRow => {
  const found = ACTIONS.find((a) => a.id === id)
  if (!found) throw new Error(`no row ${id}`)
  return found
}
// The act id an entry stands for: `action:act-15:0` is act-15's.
const actOf = (entry: ActionEntry): string => entry.id.split(':')[1] ?? ''
const ids = (entries: ActionEntry[]) => entries.map(actOf)
const titles = (entries: ActionEntry[]) => entries.map((entry) => entry.title)
const ask = { id: 'i1', title: 'Which soil for the raised beds?', item: true, launch: false, options: ['Loam', 'Compost mix'] }

describe('the action table (release 4)', () => {
  it('every action id is in ACTIONS or NOT_BUILT, once', () => {
    const actions = ACTIONS.map((a) => a.id)
    const notBuilt = NOT_BUILT.map((a) => a.id)
    expect(new Set(actions).size).toBe(actions.length)
    expect(actions.filter((id) => notBuilt.includes(id))).toEqual([])
    expect([...actions, ...notBuilt].sort()).toEqual(ALL_IDS)
    expect(NOT_BUILT).toEqual([
      { id: 'act-22', why: 'Review queue: Home is the review queue since release 6' },
      { id: 'act-68', why: 'Collapse sidebar: release 2 removed the control' },
    ])
    expect(Object.isFrozen(ACTIONS)).toBe(true)
    expect(ACTIONS.every((a) => Object.isFrozen(a))).toBe(true)
  })

  it('names and kinds are the table’s', () => {
    expect(ACTIONS.map((a) => [a.id, a.name, a.kind])).toEqual(NAMES)
  })

  it('keys are unique', () => {
    const keys = [...ACTIONS.filter((a) => !isFold(a) && a.key !== '').map((a) => a.key), '1', '2', '3', '4']
    expect(new Set(keys).size).toBe(keys.length)
    expect(ACTIONS.filter((a) => a.key !== '').map((a) => [a.id, a.key])).toEqual([
      ['act-01', 'E'], ['act-02', 'X'], ['act-04', 'S'], ['act-09', 'P'], ['act-16', 'R'], ['act-66', 'F'],
    ])
    for (const id of ['act-14', 'act-15', 'act-61', 'act-62']) expect(row(id).key, id).toBe('')
  })

  it('guest rows write only what a guest may', () => {
    const guestRows = ACTIONS.filter((a) => a.guest && !isFold(a))
    expect(guestRows.length).toBeGreaterThan(0)
    for (const a of guestRows) {
      expect(a.writes, a.id).not.toBeUndefined()
      expect(a.writes === null || guestWriteAllowed(a.writes as string), a.id).toBe(true)
    }
    for (const a of ACTIONS.filter((a) => !a.guest)) expect('writes' in a, a.id).toBe(false)
    for (const a of guestRows) {
      if (a.run.type !== 'press' && a.run.type !== 'focus') continue
      const selector = a.run.selector
      for (const hidden of GUEST_HIDDEN) {
        expect(selector.includes(hidden) || hidden.includes(selector), `${a.id} ${hidden}`).toBe(false)
      }
    }
  })

  it('target actions need a target', () => {
    const TARGETED = ['ask', 'unsent', 'plan', 'page', 'session', 'chat', 'card', 'project', 'agent', 'mac']
    const bare = actionEntries(ctx({ drawn: ALL_IDS }))
    for (const entry of bare) expect(TARGETED.includes(row(actOf(entry)).target as string), entry.id).toBe(false)

    const withAsk = actionEntries(ctx({ ask, drawn: ALL_IDS })).filter((entry) => row(actOf(entry)).target === 'ask')
    expect(ids(withAsk)).toEqual([
      'act-01', 'act-02', 'act-03', 'act-04', 'act-05', 'act-06', 'act-07', 'act-08', 'act-09', 'act-10',
      'act-11', 'act-12', 'act-13', 'act-14', 'act-15', 'act-15', 'act-16', 'act-18',
    ])
    for (const entry of withAsk) expect(entry.sub, entry.id).toBe('Action · Which soil for the raised beds?')
    const options = withAsk.filter((entry) => actOf(entry) === 'act-15')
    expect(options.map((entry) => [entry.id, entry.title, entry.keys, entry.keywords])).toEqual([
      ['action:act-15:0', 'Answer with an option: Loam', '1', ['Loam']],
      ['action:act-15:1', 'Answer with an option: Compost mix', '2', ['Compost mix']],
    ])
    expect(options.map((entry) => entry.action)).toEqual([
      { type: 'action', id: 'act-15', index: 0 },
      { type: 'action', id: 'act-15', index: 1 },
    ])
    expect(withAsk[0]).toMatchObject({ id: 'action:act-01', kind: 'Action', title: 'Resolve', keys: 'E', guest: false, project: null, weak: false, action: { type: 'action', id: 'act-01' } })

    const launch = ids(actionEntries(ctx({ ask: { ...ask, launch: true }, drawn: ALL_IDS })))
    expect(launch).not.toContain('act-01')
    expect(launch).toContain('act-02')
    const notItem = ids(actionEntries(ctx({ ask: { ...ask, item: false }, drawn: ALL_IDS })))
    for (const id of ['act-01', 'act-02', 'act-15']) expect(notItem).not.toContain(id)
    expect(notItem).toContain('act-03')

    const unsent = actionEntries(ctx({ unsent: { id: 'u1', title: 'unsent response' }, drawn: ALL_IDS }))
      .filter((entry) => row(actOf(entry)).target === 'unsent')
    expect(ids(unsent)).toEqual(['act-19', 'act-20', 'act-21'])
    for (const entry of unsent) expect(entry.sub).toBe('Action · unsent response')

    const page = actionEntries(ctx({ page: { title: null }, drawn: ALL_IDS })).filter((entry) => row(actOf(entry)).target === 'page')
    expect(ids(page)).toEqual(['act-29', 'act-30', 'act-89', 'act-90', 'act-91', 'act-92'])
    for (const entry of page) expect(entry.sub).toBe('Action')

    const target = { id: 't1', title: 'Pear harvest' }
    const of = (key: 'plan' | 'session' | 'chat' | 'card') =>
      ids(actionEntries(ctx({ [key]: target, drawn: ALL_IDS })).filter((entry) => row(actOf(entry)).target === key))
    expect(of('plan')).toEqual(['act-25', 'act-27', 'act-28'])
    expect(of('session')).toEqual(['act-33', 'act-35', 'act-36', 'act-37', 'act-38', 'act-39', 'act-40', 'act-41', 'act-42', 'act-43'])
    expect(of('chat')).toEqual(['act-44', 'act-45', 'act-46', 'act-47', 'act-48'])
    expect(of('card')).toEqual(['act-85', 'act-86', 'act-87', 'act-88'])
  })

  it('a row on a target names it in `via`, so the launcher lists two a target through its title (C65)', () => {
    const all = actionEntries(ctx({ ask, plan: { id: 'p1', title: 'Spring planting' }, page: { title: null }, drawn: ALL_IDS }))
    for (const entry of all) {
      const target = row(actOf(entry)).target
      if (target === 'ask') expect(entry.via, entry.id).toEqual({ target: 'ask', title: ask.title })
      else if (target === 'plan') expect(entry.via, entry.id).toEqual({ target: 'plan', title: 'Spring planting' })
      else expect(entry.via, entry.id).toBeUndefined()
    }
    const actionsFor = (query: string) => launcherGroups(query, { entries: all, records: [], findCount: 0 }).groups
      .filter((g) => g.kind === 'Action').flatMap((g) => g.items.map(actOf))
    expect(actionsFor('raised beds')).toEqual(['act-01', 'act-02'])
    expect(actionsFor('spring planting')).toEqual(['act-25', 'act-27'])
    expect(actionsFor('tomorrow')).toEqual(['act-06'])
    // every other target that lends its title to its rows' sub-line
    const firstTwo = (key: 'unsent' | 'session' | 'chat' | 'card', title: string) => {
      const entries = actionEntries(ctx({ [key]: { id: 't1', title }, drawn: ALL_IDS }))
      return launcherGroups(title, { entries, records: [], findCount: 0 }).groups
        .filter((g) => g.kind === 'Action').flatMap((g) => g.items.map(actOf))
    }
    expect(firstTwo('unsent', 'unsent response')).toEqual(['act-19', 'act-20'])
    expect(firstTwo('session', 'Weeding the beds')).toEqual(['act-33', 'act-35'])
    expect(firstTwo('chat', 'Fix the parser')).toEqual(['act-44', 'act-45'])
    expect(firstTwo('card', 'unslop-code')).toEqual(['act-85', 'act-86'])
  })

  it('a probed action needs its control', () => {
    const listed = actionEntries(ctx({ ask, drawn: [] })).filter((entry) => row(actOf(entry)).target === 'ask')
    expect(ids(listed)).toEqual(['act-01', 'act-02', 'act-15', 'act-15'])
    expect(ids(actionEntries(ctx({ ask, drawn: ['act-09'] })))).toContain('act-09')
    expect(ids(actionEntries(ctx({ plan: { id: 'b1', title: 'Orchard' }, drawn: [] })))).not.toContain('act-28')
  })

  it('folded actions are listed by other rows', () => {
    const everything = ctx({
      ask, unsent: { id: 'u1', title: 'unsent response' }, plan: { id: 'b1', title: 'Orchard' }, page: { title: null },
      session: { id: 's1', title: 'Pear' }, chat: { id: 'c1', title: 'Kitchen' }, card: { id: 'm1', title: 'Garden' },
      projects: ['garden'], agents: [{ value: '', label: 'All agents', current: true }, { value: 'copilot', label: 'copilot', current: false }],
      macChoices: [{ to: null, label: 'This Mac', disabled: false, current: false }, { to: 'abcd0123', label: 'studio', disabled: false, current: false }, { to: 'all', label: 'All', disabled: false, current: false }],
      prefs: { theme: null, motion: null, groupPlans: null }, canStart: true, drawn: ALL_IDS,
    })
    const listed = new Set(ids(actionEntries(everything)))
    const folds = ACTIONS.filter(isFold)
    expect(folds.length).toBe(24)
    for (const a of folds) expect(listed.has(a.id), a.id).toBe(false)
    // every row that is not a fold is listed in some context: here, all of them
    for (const a of ACTIONS.filter((a) => !isFold(a))) expect(listed.has(a.id), a.id).toBe(true)

    const goIds = new Set(['go:help', ...KEYBOARD_COMMANDS.filter((c) => c.prefix === 'g').map((c) => `go:${c.id}`)])
    const settings = new Map(SETTINGS_INDEX.map((entry) => [`setting:${entry.id}`, entry.label]))
    for (const a of folds) {
      if (a.run.type !== 'fold') continue
      const { into, id } = a.run
      if (id?.startsWith('go:')) expect(goIds.has(id), `${a.id} ${id}`).toBe(true)
      if (into === 'Setting') expect(settings.get(id ?? ''), a.id).toBe(a.name)
      if (into === 'Go to') expect(id, a.id).toMatch(/^go:/)
      if (into === 'Guide') expect(id, a.id).toMatch(/^guide:/)
    }
    expect(folds.filter((a) => a.run.type === 'fold' && a.run.into === 'Setting').map((a) => a.id))
      .toEqual(['act-76', 'act-78', 'act-79', 'act-80', 'act-82', 'act-83'])
  })

  it('connect, download, install and add actions open Settings', () => {
    for (const id of ['act-76', 'act-78', 'act-79', 'act-80', 'act-81', 'act-82', 'act-83', 'act-84']) {
      const run = row(id).run
      expect(run.type === 'setting' || (run.type === 'fold' && run.into === 'Setting'), id).toBe(true)
    }
    expect(row('act-81').run).toEqual({ type: 'setting', id: 'agents.setup', control: '.agents-update-btn' })
    expect(row('act-84').run).toEqual({ type: 'setting', id: 'macs.update' })
    const inSettings = ['#settings-', '#remote-', '#connect-', '#relay-', '.updates-', '.agents-', '[data-shared-focus']
    for (const a of ACTIONS) {
      if (a.run.type !== 'press') continue
      const selector = a.run.selector
      for (const start of inSettings) expect(selector.startsWith(start), `${a.id} ${selector}`).toBe(false)
    }
  })

  it('appearance rows show the choices not made', () => {
    const drawn = ['act-72', 'act-73', 'act-74', 'act-75', 'act-31']
    const light = titles(actionEntries(ctx({ drawn })))
    expect(light).toEqual(expect.arrayContaining(['Switch to dark', 'Follow the system appearance', 'Turn on Calm motion']))
    expect(light).not.toContain('Switch to light')
    const dark = titles(actionEntries(ctx({ drawn, prefs: { theme: 'dark', motion: 'full', groupPlans: false } })))
    expect(dark).toEqual(expect.arrayContaining(['Switch to light', 'Follow the system appearance']))
    expect(dark).not.toContain('Switch to dark')
    const calm = ids(actionEntries(ctx({ drawn, prefs: { theme: 'light', motion: 'calm', groupPlans: false } })))
    expect(calm).not.toContain('act-75')
    expect(light).toContain('Group by parent issue')
    expect(titles(actionEntries(ctx({ drawn, prefs: { theme: 'light', motion: 'full', groupPlans: true } })))).not.toContain('Group by parent issue')
    // a pref row is probed: not drawn, not listed
    expect(titles(actionEntries(ctx()))).not.toContain('Switch to dark')
    expect(row('act-72').run).toEqual({ type: 'pref', pref: 'theme', value: 'dark', within: '#settings-group-general .theme-picker' })
    expect(row('act-75').guest).toBe(true)
  })

  it('agent rows', () => {
    const agents = [{ value: '', label: 'All agents', current: true }, { value: 'copilot', label: 'copilot', current: false }]
    const listed = actionEntries(ctx({ agents })).filter((entry) => actOf(entry) === 'act-60')
    expect(listed).toEqual([{
      id: 'action:act-60:copilot', kind: 'Action', title: 'Filter by agent: copilot', sub: 'Action', keywords: ['copilot', 'agent'],
      project: null, weak: false, keys: '', guest: true, action: { type: 'agent', value: 'copilot' },
    }])
    const filtered = actionEntries(ctx({ agents: [{ ...agents[0]!, current: false }, { ...agents[1]!, current: true }] }))
      .filter((entry) => actOf(entry) === 'act-60')
    expect(filtered.map((entry) => [entry.id, entry.title, entry.action])).toEqual([
      ['action:act-60:all', 'Show every agent', { type: 'agent', value: '' }],
    ])
  })

  it('Mac rows only as the strip offers them', () => {
    const macChoices = [
      { to: null, label: 'This Mac', disabled: false, current: true },
      { to: 'abcd0123', label: 'studio', disabled: false, current: false },
      { to: 'all', label: 'All', disabled: true, current: false },
    ]
    const macs = actionEntries(ctx({ macChoices })).filter((entry) => entry.kind === 'Mac')
    expect(macs).toEqual([{
      id: 'action:act-64', kind: 'Mac', title: 'Show studio', sub: 'Mac', keywords: [], project: null, weak: false,
      keys: '', guest: false, action: { type: 'mac', to: 'abcd0123' },
    }])
    expect(titles(actionEntries(ctx({ view: 'all', macChoices: [{ ...macChoices[0]!, current: false }, macChoices[1]!, { ...macChoices[2]!, disabled: false, current: true }] }))
      .filter((entry) => entry.kind === 'Mac'))).toEqual(['Show This Mac', 'Show studio'])
    expect(actionEntries(ctx({ macChoices, view: 'other-mac' })).filter((entry) => entry.kind === 'Mac')).toEqual([])
    expect(actionEntries(ctx({ macChoices, view: 'guest' })).filter((entry) => entry.kind === 'Mac')).toEqual([])
    const update = actionEntries(ctx({ macChoices, drawn: ['act-84'] })).filter((entry) => actOf(entry) === 'act-84')
    expect(update.map((entry) => [entry.title, entry.action])).toEqual([['Update studio', { type: 'action', id: 'act-84' }]])
    expect(ids(actionEntries(ctx({ drawn: ['act-84'] })))).not.toContain('act-84')
  })

  it('project rows', () => {
    const listed = actionEntries(ctx({ projects: ['garden', 'kitchen'] })).filter((entry) => actOf(entry) === 'act-61')
    expect(listed.map((entry) => [entry.id, entry.title, entry.sub, entry.keywords])).toEqual([
      ['action:act-61:garden', 'Archive garden', 'Action', ['garden', 'project']],
      ['action:act-61:kitchen', 'Archive kitchen', 'Action', ['kitchen', 'project']],
    ])
    expect(listed[0]!.action).toEqual({ type: 'action', id: 'act-61', name: 'garden' })
    expect(actionEntries(ctx({ projects: ['garden', 'kitchen'], view: 'guest' })).filter((entry) => actOf(entry) === 'act-61')).toEqual([])
  })

  it('the rest', () => {
    expect(ids(actionEntries(ctx()))).not.toContain('act-34')
    expect(ids(actionEntries(ctx({ canStart: true })))).toContain('act-34')
    const always = actionEntries(ctx())
    expect(always.map((entry) => entry.id)).toEqual(['action:act-66', 'action:act-69'])
    expect(always[0]).toMatchObject({ title: 'Show keys', keys: 'F', guest: true, kind: 'Action', sub: 'Action' })
    expect(always[1]).toMatchObject({ title: 'Agent Inbox Guide', kind: 'Action', sub: 'Help', action: { type: 'action', id: 'act-69' } })
    expect(ids(actionEntries(ctx({ drawn: ['act-77'] })))).toContain('act-77')
    const drawn = actionEntries(ctx({ drawn: ['act-81', 'act-84'], macChoices: [{ to: 'abcd0123', label: 'studio', disabled: false, current: false }] }))
    expect(drawn.find((entry) => actOf(entry) === 'act-81')?.action).toEqual({ type: 'action', id: 'act-81' })
    expect(drawn.find((entry) => actOf(entry) === 'act-84')?.action).toEqual({ type: 'action', id: 'act-84' })
    const everything = actionEntries(ctx({ ask, page: { title: null }, projects: ['garden'], canStart: true, drawn: ALL_IDS }))
    expect(everything.filter((entry) => (entry.kind as string) === 'Guide')).toEqual([])
  })

  it('entries are data', () => {
    const entries = actionEntries(ctx({
      ask, projects: ['garden'], agents: [{ value: '', label: 'All agents', current: false }, { value: 'copilot', label: 'copilot', current: true }],
      macChoices: [{ to: null, label: 'This Mac', disabled: false, current: false }, { to: 'abcd0123', label: 'studio', disabled: false, current: true }],
      canStart: true, drawn: ALL_IDS,
    }))
    expect(entries.length).toBeGreaterThan(20)
    for (const entry of entries) expect(JSON.parse(JSON.stringify(entry.action)), entry.id).toEqual(entry.action)
    for (const a of ACTIONS) expect(JSON.parse(JSON.stringify(a.run)), a.id).toEqual(a.run)
  })

  it('With the agent and Priority are rows of their own, drawn only with their control, found by the old names (D3)', () => {
    expect(row('act-23')).toMatchObject({ name: 'With the agent', kind: 'ask', key: '', guest: true, target: null, run: { type: 'queue', what: 'with-agent' }, writes: null })
    expect(row('act-24')).toMatchObject({ name: 'Priority', kind: 'ask', key: '', guest: true, target: null, run: { type: 'queue', what: 'priority' }, writes: null })
    // probed: nothing is listed while Home draws neither control
    expect(ids(actionEntries(ctx()))).not.toContain('act-23')
    expect(ids(actionEntries(ctx()))).not.toContain('act-24')
    const queue = actionEntries(ctx({ drawn: ['act-23', 'act-24'] })).filter((entry) => ['act-23', 'act-24'].includes(actOf(entry)))
    expect(queue.map((entry) => [entry.id, entry.title, entry.keywords, entry.sub, entry.keys, entry.guest, entry.action])).toEqual([
      ['action:act-23', 'With the agent', ['Handoffs'], 'Action', '', true, { type: 'action', id: 'act-23' }],
      ['action:act-24', 'Priority', ['Filter', 'Sort'], 'Action', '', true, { type: 'action', id: 'act-24' }],
    ])
    // Review queue has no row: Home is the review queue (D3)
    expect(ACTIONS.some((a) => a.id === 'act-22')).toBe(false)
  })
})
