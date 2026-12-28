// ⌘K actions (#307, Dashboard 2.0 phase 5): "answer…", "open plan…" and "jump
// to session…" in the workspace search. Pure: the caller hands in the targets
// (the attention set in rail order, active plans, working sessions) and the
// fuzzy engine; activation routes through the app's existing paths.
//
// A command is its full name followed by a space, so a plain search for "plan
// flow" stays a search. A prefix of a name or hint (two letters or more) only
// suggests the command, which fills the box with its full name.
import { createBoundedMatcher } from './search.js'

// Only the full name, then a space, is a command (`name`); a search that merely
// starts with "plan" or "session" stays a search. `hints` only suggest it.
const COMMANDS = [
  { id: 'answer', label: 'Answer…', kind: 'Answer', targets: 'asks', name: 'answer', hints: [] },
  { id: 'plan', label: 'Open plan…', kind: 'Open plan', targets: 'plans', name: 'open plan', hints: ['plan'] },
  { id: 'session', label: 'Jump to session…', kind: 'Jump to session', targets: 'sessions', name: 'jump to session', hints: ['session'] },
]
const SECTION = { section: 'actions', sectionLabel: 'Actions' }
const LIMIT = 8

function parse(query) {
  const text = String(query ?? '').replace(/^\s+/, '').toLowerCase()
  for (const command of COMMANDS) {
    if (text.startsWith(`${command.name} `)) return { command, rest: text.slice(command.name.length).trim() }
  }
  return { text: text.trim() }
}

function matched(targets, rest, searchFn) {
  if (!rest) return targets.slice(0, LIMIT)
  return (createBoundedMatcher(searchFn)(targets.map((target) => target.haystack), rest) ?? [])
    .map((match) => targets[match?.index])
    .filter(Boolean)
    .slice(0, LIMIT)
}

const result = (key, kind, title, context, action) =>
  ({ key, targetId: '', ...SECTION, kind, title, titleRanges: [], match: null, source: null, context, action })

/**
 * @param {string} query the raw search text
 * @param {{asks: any[], plans: any[], sessions: any[]}} targets each `{ key, title, context, haystack, action }`
 */
export function paletteResults(query, targets, searchFn) {
  const parsed = parse(query)
  if (parsed.command) {
    const { command, rest } = parsed
    return matched(targets?.[command.targets] ?? [], rest, searchFn)
      .map((target) => result(`${command.id}:${target.key}`, command.kind, target.title, target.context, target.action))
  }
  if (parsed.text.length < 2) return []
  return COMMANDS.filter((command) => [command.name, ...command.hints].some((phrase) => phrase.startsWith(parsed.text)))
    .map((command) => result(`command:${command.id}`, 'Action', command.label, 'Type to choose',
      { type: 'command', fill: `${command.name} ` }))
}

// ── Release 4: the action table ─────────────────────────────────────────────
// One row per action the launcher can list (C11). `run` is plain data, never a
// function: the page reads it and presses the control that is already drawn, or
// calls what today's key calls, so an action makes no write of its own. A row
// whose target is gone, or whose control is not drawn, is not listed at all.
// `writes` is set on guest rows only: the request the control sends, checked
// against what a guest's page may send (V1).

const intent = (name) => ({ type: 'intent', intent: name })
const press = (selector, text) => (text === undefined ? { type: 'press', selector } : { type: 'press', selector, text })
const fold = (into, id) => (id === undefined ? { type: 'fold', into } : { type: 'fold', into, id })
const pref = (name, value, within) => ({ type: 'pref', pref: name, value, within })

// [id, name, kind, key, guest, target, run, writes]
const ROWS = [
  ['act-01', 'Resolve', 'ask', 'E', false, 'ask', intent('resolve')],
  ['act-02', 'Dismiss', 'ask', 'X', false, 'ask', intent('dismiss')],
  ['act-03', 'Note', 'ask', '', true, 'ask', press('[data-note-item]'), '/api/items/i1/annotate'],
  ['act-04', 'Snooze 4h', 'ask', 'S', false, 'ask', press('[data-ask-action="snooze"]')],
  ['act-05', 'Not now · 4h', 'ask', '', false, 'ask', press('[data-press-control="snooze:Not now · 4h"]')],
  ['act-06', 'Tomorrow', 'ask', '', false, 'ask', press('[data-press-control="snooze:Tomorrow"]')],
  ['act-07', 'Next week', 'ask', '', false, 'ask', press('[data-press-control="snooze:Next week"]')],
  ['act-08', 'Pin for later', 'ask', '', false, 'ask', press('[data-press-control="pin"]')],
  ['act-09', 'Pin', 'ask', 'P', false, 'ask', press('[data-ask-action="pin"]')],
  ['act-10', 'Needs clarification', 'ask', '', false, 'ask', press('[data-press-control="clarify"]')],
  ['act-11', 'Decline', 'ask', '', false, 'ask', press('[data-press-control="decline"]')],
  ['act-12', 'I’ll take a while', 'ask', '', false, 'ask', press('details.wait-menu > summary')],
  ['act-13', 'I’ve done my part', 'ask', '', true, 'ask', press('[data-press-control="handled"]'), '/api/boards/b1/rows/r1/handled'],
  ['act-14', 'Send', 'ask', '', true, 'ask', press('[data-press-control="send"]'), '/api/items/i1/reply'],
  ['act-15', 'Answer with an option', 'ask', '', true, 'ask', intent('option'), '/api/items/i1/reply'],
  ['act-16', 'Reply', 'ask', 'R', true, 'ask', { type: 'focus', selector: 'textarea.reply-input:not(.reply-context-input):not([readonly])' }, null],
  ['act-17', 'Open ask', 'ask', '', true, null, fold('Ask')],
  ['act-18', 'Show on Agents ›', 'ask', '', false, 'ask', press('.nrow-show-agents')],
  ['act-19', 'Retry', 'ask', '', false, 'unsent', press('button', 'Retry')],
  ['act-20', 'Use this text', 'ask', '', false, 'unsent', press('button', 'Use this text')],
  ['act-21', 'Discard', 'ask', '', false, 'unsent', press('button', 'Discard')],
  ['act-25', 'Answer', 'plan', '', false, 'plan', press('tr.board-row.needs-answer')],
  ['act-26', 'Open plan', 'plan', '', true, null, fold('Plan')],
  ['act-27', 'Plan flow', 'plan', '', false, 'plan', press('.plan-flow-open')],
  ['act-28', 'Archive', 'plan', '', false, 'plan', press('[id^="plan-archive-"]')],
  ['act-29', 'Archive all', 'plan', '', false, 'page', press('#plans-archive-stalled')],
  ['act-30', 'Hide completed rows', 'plan', '', false, 'page', press('#plans-hide-done', 'Hide completed rows')],
  ['act-31', 'Group by parent issue', 'plan', '', false, null, pref('groupPlans', true, '#settings-group-inbox .plan-settings')],
  ['act-32', 'Open', 'session', '', true, null, fold('Session')],
  ['act-33', 'Message', 'session', '', false, 'session', press('.sc-action[data-ah-action="message"]')],
  ['act-34', 'New session…', 'session', '', false, null, { type: 'new-session' }],
  ['act-35', 'Take over in Terminal', 'session', '', false, 'session', press('.sc-action[data-ah-action="take-over"]', 'Take over in Terminal')],
  ['act-36', 'Resume in Terminal', 'session', '', false, 'session', press('.sc-action[data-ah-action="take-over"]', 'Resume in Terminal')],
  ['act-37', 'Open in Terminal', 'session', '', false, 'session', press('.sc-action[data-ah-action="open-worktree"]')],
  ['act-38', 'Transcript', 'session', '', false, 'session', press('.sc-action[data-ah-action="transcript"]', 'Transcript')],
  ['act-39', 'Copy attach command', 'session', '', false, 'session', press('.dash-focus-place-copy')],
  ['act-40', 'Open desk', 'session', '', false, 'session', press('.dash-focus-place-desk')],
  ['act-41', 'Open in claude.ai', 'session', '', false, 'session', press('.dash-focus-place a', 'Open in claude.ai')],
  ['act-42', 'Remove worktree…', 'session', '', false, 'session', press('.sc-action[data-ah-action="remove-worktree"]')],
  ['act-43', 'Forget…', 'session', '', false, 'session', press('.sc-action[data-ah-action="forget"]')],
  ['act-44', 'Resume', 'chat', '', false, 'chat', press('.chats-resume')],
  ['act-45', 'Copy resume', 'chat', '', false, 'chat', press('.chats-copy')],
  ['act-46', 'Continue here…', 'chat', '', false, 'chat', press('.chats-continue')],
  ['act-47', 'Show session', 'chat', '', false, 'chat', press('.chats-show')],
  ['act-48', 'Jump to session', 'chat', '', false, 'chat', press('.chats-jump')],
  ['act-49', 'Go to Home', 'navigation', '', true, null, fold('Go to', 'go:dashboard')],
  ['act-50', 'Go to Needs you', 'navigation', '', true, null, fold('Go to', 'go:needsYou')],
  ['act-51', 'Go to Plans', 'navigation', '', true, null, fold('Go to', 'go:boards')],
  ['act-52', 'Go to Find', 'navigation', '', true, null, fold('Go to', 'go:find')],
  ['act-53', 'Find: Notes', 'navigation', '', true, null, fold('Go to', 'go:findNotes')],
  ['act-54', 'Find: All', 'navigation', '', true, null, fold('Go to', 'go:findAll')],
  ['act-55', 'Find: Chats', 'navigation', '', true, null, fold('Go to', 'go:findChats')],
  ['act-56', 'Go to Agent cards', 'navigation', '', true, null, fold('Go to', 'go:cards')],
  ['act-57', 'Go to Settings', 'navigation', '', true, null, fold('Go to', 'go:setup')],
  ['act-58', 'Go to Sessions', 'navigation', '', true, null, fold('Go to', 'go:sessions')],
  ['act-59', 'Switch project', 'project', '', true, null, fold('Project')],
  ['act-60', 'Filter by agent', 'project', '', true, 'agent', { type: 'agent' }, null],
  ['act-61', 'Archive project', 'project', '', false, 'project', { type: 'archive-project' }],
  ['act-62', 'Reopen project', 'project', '', false, null, fold('Archived project')],
  ['act-63', 'Show This Mac', 'mac', '', false, 'mac', { type: 'mac', to: 'this' }],
  ['act-64', 'Show studio', 'mac', '', false, 'mac', { type: 'mac', to: 'hub' }],
  ['act-65', 'Show all Inboxes', 'mac', '', false, 'mac', { type: 'mac', to: 'all' }],
  ['act-66', 'Show keys', 'help', 'F', true, null, { type: 'hints' }, null],
  ['act-67', 'Keyboard', 'help', '', true, null, fold('Go to', 'go:help')],
  ['act-69', 'Agent Inbox Guide', 'help', '', true, null, { type: 'help', what: 'guide' }, null],
  ['act-70', 'What agents are told', 'help', '', false, null, fold('Guide', 'guide:told')],
  ['act-71', 'Logs', 'help', '', false, null, fold('Guide', 'guide:logs')],
  ['act-72', 'Switch to dark', 'setting', '', true, null, pref('theme', 'dark', '#settings-group-general .theme-picker'), null],
  ['act-73', 'Switch to light', 'setting', '', true, null, pref('theme', 'light', '#settings-group-general .theme-picker'), null],
  ['act-74', 'Follow the system appearance', 'setting', '', true, null, pref('theme', 'system', '#settings-group-general .theme-picker'), null],
  ['act-75', 'Turn on Calm motion', 'setting', '', true, null, pref('motion', 'calm', '#settings-group-general .motion-settings'), null],
  ['act-76', 'Connect Google Drive', 'setting', '', true, null, fold('Setting', 'setting:drive.connect')],
  ['act-77', 'Check for updates', 'app', '', false, null, { type: 'updates' }],
  ['act-78', 'Download update', 'app', '', true, null, fold('Setting', 'setting:updates.download')],
  ['act-79', 'Install and restart', 'app', '', true, null, fold('Setting', 'setting:updates.install')],
  ['act-80', 'Set up agents', 'app', '', true, null, fold('Setting', 'setting:agents.setup')],
  ['act-81', 'Update agents', 'app', '', false, null, { type: 'setting', id: 'agents.setup', control: '.agents-update-btn' }],
  ['act-82', 'Add a Mac', 'mac', '', true, null, fold('Setting', 'setting:macs.add-mac')],
  ['act-83', 'Connect to another Mac', 'mac', '', true, null, fold('Setting', 'setting:macs.connect')],
  ['act-84', 'Update studio', 'mac', '', false, null, { type: 'setting', id: 'macs.update' }],
  ['act-85', 'Check', 'agent-card', '', false, 'card', press('.ms-check, .ms-try', 'Check')],
  ['act-86', 'Turn on', 'agent-card', '', false, 'card', press('.ms-apply', 'Turn on')],
  ['act-87', 'Turn off', 'agent-card', '', false, 'card', press('.ms-off', 'Turn off')],
  ['act-88', 'Change server', 'agent-card', '', false, 'card', press('.ms-change, .ms-apply', 'Change server')],
  ['act-89', 'Add by address', 'agent-card', '', false, 'page', press('.ms-add-agent', 'Add by address')],
  ['act-90', 'Add a server', 'agent-card', '', false, 'page', press('.ms-add', 'Add a server')],
  ['act-91', 'Make it a server', 'agent-card', '', false, 'page', press('.ms-adopt', 'Make it a server')],
  ['act-92', 'Refresh', 'agent-card', '', false, 'page', press('.ma-refresh, .map-refresh', 'Refresh')],
]

const freeze = (value) => {
  if (value && typeof value === 'object') for (const inner of Object.values(value)) freeze(inner)
  return Object.freeze(value)
}

/** Every action the launcher can list, in id order: `{ id, name, kind, key, guest, target, run, writes? }`. */
export const ACTIONS = freeze(ROWS.map(([id, name, kind, key, guest, target, run, writes]) =>
  (guest ? { id, name, kind, key, guest, target, run, writes } : { id, name, kind, key, guest, target, run })))

/** The actions not built, and why: each waits for the release that changes its control. */
export const NOT_BUILT = freeze([
  { id: 'act-22', why: 'Review queue: release 6b removes the dialog' },
  { id: 'act-23', why: 'Handoffs: release 6b removes the dialog' },
  { id: 'act-24', why: 'Filter: release 6 turns it into the Priority menu' },
  { id: 'act-68', why: 'Collapse sidebar: release 2 removed the control' },
])

// The runs the page looks for a control of before it lists the row (`ctx.drawn`).
const PROBED = new Set(['press', 'focus', 'pref', 'setting', 'updates'])
// Targets the context holds as one object (an ask, a plan, the visible page...).
const ONE_TARGET = new Set(['ask', 'unsent', 'plan', 'page', 'session', 'chat', 'card'])
const MAC_VIEWS = new Set(['this-mac', 'all'])

const macRowTo = { 'act-63': (to) => to === null, 'act-64': (to) => to !== null && to !== 'all', 'act-65': (to) => to === 'all' }
const hubChoice = (ctx) => (ctx.macChoices ?? []).find((choice) => choice.to !== null && choice.to !== 'all') ?? null

function entry(row, ctx, over = {}) {
  const target = ONE_TARGET.has(row.target) ? ctx[row.target] : null
  return {
    id: `action:${row.id}`,
    kind: 'Action',
    title: row.name,
    sub: target?.title ? `Action · ${target.title}` : 'Action',
    keywords: [],
    project: null,
    weak: false,
    keys: row.key,
    guest: row.guest,
    action: { type: 'action', id: row.id },
    ...over,
  }
}

function rowEntries(row, ctx) {
  const drawn = () => (ctx.drawn ?? []).includes(row.id)
  if (ONE_TARGET.has(row.target) && !ctx[row.target]) return []
  if (PROBED.has(row.run.type) && !drawn()) return []
  if (row.run.type === 'pref' && ctx.prefs?.[row.run.pref] === row.run.value) return []
  switch (row.id) {
    case 'act-01': return ctx.ask.item && !ctx.ask.launch ? [entry(row, ctx)] : []
    case 'act-02': return ctx.ask.item ? [entry(row, ctx)] : []
    case 'act-15':
      return ctx.ask.item
        ? ctx.ask.options.map((label, index) => entry(row, ctx, {
          id: `action:act-15:${index}`, title: `Answer with an option: ${label}`, keywords: [label],
          keys: String(index + 1), action: { type: 'action', id: 'act-15', index },
        }))
        : []
    case 'act-34': return ctx.canStart ? [entry(row, ctx)] : []
    case 'act-60':
      return (ctx.agents ?? []).filter((agent) => !agent.current).map(({ value, label }) => entry(row, ctx, {
        id: `action:act-60:${value === '' ? 'all' : value}`,
        title: value === '' ? 'Show every agent' : `Filter by agent: ${label}`,
        keywords: [label, 'agent'], action: { type: 'agent', value },
      }))
    case 'act-61':
      if (ctx.view === 'guest') return []
      return (ctx.projects ?? []).map((name) => entry(row, ctx, {
        id: `action:act-61:${name}`, title: `Archive ${name}`, keywords: [name, 'project'],
        action: { type: 'action', id: 'act-61', name },
      }))
    case 'act-63': case 'act-64': case 'act-65': {
      if (!MAC_VIEWS.has(ctx.view)) return []
      const choice = (ctx.macChoices ?? []).find((c) => macRowTo[row.id](c.to))
      if (!choice || choice.current || choice.disabled) return []
      return [entry(row, ctx, {
        kind: 'Mac', sub: 'Mac', title: row.id === 'act-64' ? `Show ${choice.label}` : row.name,
        action: { type: 'mac', to: choice.to },
      })]
    }
    case 'act-69': return [entry(row, ctx, { sub: 'Help' })]
    case 'act-84': {
      const hub = hubChoice(ctx)
      return hub ? [entry(row, ctx, { title: `Update ${hub.label}` })] : []
    }
    default: return [entry(row, ctx)]
  }
}

/**
 * The launcher entries the action table gives in this context, in table order. Pure: the page
 * captures the targets and looks for each probed row's control; this only decides what is listed.
 * @param {import('./palette.js').ActionContext} ctx
 */
export function actionEntries(ctx) {
  const notBuilt = new Set(NOT_BUILT.map((row) => row.id))
  return ACTIONS
    .filter((row) => !notBuilt.has(row.id) && row.run.type !== 'fold')
    .flatMap((row) => rowEntries(row, ctx))
}
