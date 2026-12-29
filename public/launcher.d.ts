// public/launcher.d.ts: the launcher's pure model (release 4).
import type { ActivityRow, Span } from './timeline.js'
import type { StepState } from './lanes.js'

/** What choosing an entry does, as plain data (never a function). Pull request 2 adds a setting, a Settings group, an
 * action, a Mac and an agent filter. */
export type Action = {
  type: 'go' | 'help' | 'ask' | 'item' | 'session' | 'project' | 'peek' | 'reopen' | 'chat' | 'card' | 'guide' | 'find'
    | 'setting' | 'group' | 'action' | 'mac' | 'agent'
  [key: string]: unknown
}

/** One row the launcher can list. Ids are fixed, since recents store them: `project:<name>`, `archived:<name>`,
 * `item:<targetId>`, `session:<session>`, `chat:<tool>:<id>`, `card:<key>`, `guide:<page id>` (and `guide:logs`,
 * `guide:told`), `go:<command id>` (and `go:help`). */
export interface Entry {
  id: string
  kind: string
  title: string
  sub: string
  keywords: string[]
  project: string | null
  weak: boolean
  keys: string
  guest: boolean
  action: Action
  /** The second action, run by ⌘Enter (an Archived project's Reopen). */
  alt?: Action
  /** The 14 px project disc; null draws a colourless one (the `unknown` project). */
  disc?: { slot: string, letter: string } | null
  /** A record's highlight, evidence line, Later chip and `data-search-target`, as the search gives them. */
  titleRanges?: number[]
  match?: { label: string, text: string, ranges: number[] } | null
  later?: boolean
  targetId?: string
  /** An Action row's target: its kind in the action table and the title its sub-line names (C65). */
  via?: { target: string, title: string }
}

export interface Group { kind: string, label: string, items: Entry[] }

export interface Tile {
  id: 'answer' | 'agents' | 'plan' | 'find'
  title: string
  sub: string
  keys: string
  action: Action
}

export interface RecentPlace { kind: string, id: string }

/** A Go to source row: a `KEYBOARD_COMMANDS` member. */
export interface GoCommand { id: string, label: string, display: string, prefix?: string }

/** A Working card for the agents picture: its session, its project (for the colour) and its activity row. */
export interface TileCard { session: string, project?: string | null, row?: ActivityRow | null }

export const KIND_ORDER: readonly string[]
export const GROUP_SIZE: 6
export const RESULT_LIMIT: 40
export const RECENT_KEY: 'agent-inbox-launcher-recent'
export const TILE_DISCS: 8
export const TILE_LANES: 3
export const TILE_BAR_STEPS: 16

export function scoreEntry(query: string, entry: Entry, projectQuery: string | null): number
export function projectQueryOf(query: string, projectNames: readonly string[]): string | null
export function goToEntries(commands: readonly GoCommand[], options: { cardsShown: boolean }): Entry[]
export function launcherGroups(
  query: string,
  input: { entries: readonly Entry[], records: readonly Entry[], findCount: number, group?: 'archived' | null },
): { groups: Group[], findCount: number }
export function emptyState(input: {
  queue: ReadonlyArray<{ id: string, project?: string | null }>
  working: number
  plans: ReadonlyArray<{ id: string, needs: boolean }>
  recent: ReadonlyArray<Entry | null>
}): { tiles: Tile[], recent: Entry[] }
export function readRecent(storage: Pick<Storage, 'getItem'>): RecentPlace[]
export function rememberRecent(storage: Pick<Storage, 'getItem' | 'setItem'>, place: RecentPlace): void
export function tilePictures(input: {
  queue: ReadonlyArray<{ id?: string, project?: string | null }>
  cards: readonly TileCard[]
  /** null while the activity history is not ready: no lanes are drawn. */
  spans: readonly Span[] | null
  plan: unknown
  nowMs: number
  slotOf: (project: string | null | undefined) => string
  planStates: (plan: any) => readonly StepState[]
}): { queue: string, lanes: string, steps: string }
