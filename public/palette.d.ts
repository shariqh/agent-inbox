import type { Entry } from './launcher.js'

/** What an action acts on; null for an action that needs nothing. */
export type ActionTarget = null | 'ask' | 'unsent' | 'plan' | 'page' | 'session' | 'chat' | 'card' | 'project' | 'agent' | 'mac'

/** How an action runs: plain data the page reads, never a function. */
export type ActionRun =
  /** The calls today's runIntent makes for E, X and 1 to 4, on the captured ask. */
  | { type: 'intent'; intent: 'resolve' | 'dismiss' | 'option' }
  /** A click on the first control in the target's scope matching `selector` (and `text`, trimmed, when given). */
  | { type: 'press'; selector: string; text?: string }
  /** Focus on that control in the target's scope. */
  | { type: 'focus'; selector: string }
  /** A click on the Settings control under `within` that sets `value`, through its own change path. */
  | { type: 'pref'; pref: 'theme' | 'motion' | 'groupPlans'; value: string | boolean; within: string }
  /** Opens Settings at entry `id`; listed only while `control` (default: the entry's own selector) is drawn. */
  | { type: 'setting'; id: string; control?: string }
  /** Opens Settings at Updates and checks. */
  | { type: 'updates' }
  /** D3: Home's With the agent fold or Priority menu, reached from any page */
  | { type: 'queue'; what: 'with-agent' | 'priority' }
  | { type: 'new-session' }
  | { type: 'hints' }
  | { type: 'help'; what: 'guide' }
  | { type: 'archive-project' }
  | { type: 'agent' }
  | { type: 'mac'; to: 'this' | 'hub' | 'all' }
  /** Never listed: another launcher row (of kind `into`, with entry id `id` when it has a fixed one) is this action. */
  | { type: 'fold'; into: string; id?: string }

export interface ActionRow {
  id: string
  name: string
  kind: string
  /** The key the page answers for it, '' for none. */
  key: string
  /** Listed in a guest's view. */
  guest: boolean
  target: ActionTarget
  run: ActionRun
  /** Guest rows only: the write the control sends, or null for none. */
  writes?: string | null
}

export const ACTIONS: readonly ActionRow[]
export const NOT_BUILT: readonly { id: string; why: string }[]

export interface ActionTargetOf {
  id: string
  title: string | null
}

export interface AskTarget extends ActionTargetOf {
  /** An ask (not a plan row): Dismiss and the options need one. */
  item: boolean
  /** A launch ask: Resolve is not offered. */
  launch: boolean
  options: string[]
}

export interface ActionContext {
  view: 'this-mac' | 'all' | 'other-mac' | 'guest'
  ask: AskTarget | null
  unsent: ActionTargetOf | null
  plan: ActionTargetOf | null
  page: { title: null } | null
  session: ActionTargetOf | null
  chat: ActionTargetOf | null
  card: ActionTargetOf | null
  projects: string[]
  agents: { value: string; label: string; current: boolean }[]
  macChoices: { to: string | null; label: string; disabled: boolean; current: boolean }[]
  prefs: { theme: string | null; motion: string | null; groupPlans: boolean | null }
  canStart: boolean
  /** Ids of the probed rows whose control the page found. */
  drawn: string[]
}

/** A launcher entry from the action table: the launcher's own Entry (kind 'Action' or 'Mac'). */
export type ActionEntry = Entry

export function actionEntries(ctx: ActionContext): ActionEntry[]
