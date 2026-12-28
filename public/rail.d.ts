export interface RailProjected {
  project?: string
}

export interface RailActivity {
  session?: string
  project?: string
}

export interface RailSources {
  items?: RailProjected[]
  boards?: RailProjected[]
  archived?: RailProjected[]
  activity?: RailActivity[]
  /** closed-history groups the paged item snapshot omitted (#184) */
  older?: RailProjected[]
}

export interface RailEntry {
  key: string
  label: string
  total: number
  escalated: number
  unknown: boolean
  /** the letters a mark draws (R19); archived rows carry none */
  mark?: string
}

export function railProjects(sources?: RailSources): string[]
export function railEntries(
  projects: string[],
  counts: Map<string, { total: number; escalated: number }>,
): RailEntry[]
/** a mark's text: the disc letter, plus the next letter or digit when another of `keys` shares the letter */
export function markText(key: string, keys: readonly string[]): string

export type ClosedProjects = Set<string> | readonly string[]

export function splitClosed(
  projects: string[],
  closed?: ClosedProjects,
): { open: string[]; closed: string[] }
export function closedRailEntries(
  closed: string[],
  counts: Map<string, { total: number; escalated: number }>,
): RailEntry[]
export function suppressedTotal(entries?: readonly RailEntry[]): number
