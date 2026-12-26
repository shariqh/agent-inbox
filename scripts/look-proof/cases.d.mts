import type { Allow, Pair, PairException } from './measure.mjs'

export type Theme = 'dark' | 'light'
export type Size = readonly [number, number]
export type View = 'this-mac' | 'other-mac' | 'guest'

export const THEMES: readonly Theme[]
export const SIZES: readonly Size[]
export const VIEWS: readonly View[]

export type RowStatus = 'done' | 'partial' | 'missing' | 'tracked' | 'na' | 'blocked'

export type SeedOp =
  | { op: 'status'; session: string; project: string; doing: string; agent?: 'claude-code' | 'copilot' }
  /** `next_step`, which the page shows as the row's headline, defaults to "Choose one option." */
  | { op: 'flag'; session: string; ref: string; title: string; options: string[]; next_step?: string }
  /** `status` defaults to blocked; only a blocked row takes `options` (2 to 4) and `action_owner`; `waits_on` names earlier rows of the board */
  | {
      op: 'row'
      session: string
      board: string
      label: string
      status?: RowStatus
      waits_on?: string[]
      action_owner?: 'decision' | 'approval'
      options?: string[]
    }
  /** Archives a board the same project's earlier rows made. */
  | { op: 'archive'; session: string; board: string }
  | { op: 'reply'; ref: string; text: string }
  | { op: 'age'; session: string; minutes: number }

export type Check = 'overlap' | 'clip' | 'contrast' | 'colours' | 'cvd'

type Limited = { views?: View[] }

export type Step = Limited &
  (
    | { do: 'press'; selector: string }
    | { do: 'hover'; selector: string }
    | { do: 'key'; key: string; meta?: boolean; ctrl?: boolean; shift?: boolean }
    | { do: 'type'; text: string }
    | { do: 'blur' }
    | { do: 'wait'; polls: number }
    | { do: 'picture'; name: string; vision?: 'protanopia' | 'deuteranopia' }
    | { do: 'measure'; scope: string; checks: Check[] }
    | { do: 'still'; selectors: string[]; polls: number; during: Step[] }
    | { do: 'see'; selector: string; text?: string; exact?: boolean }
    | { do: 'gone'; selector: string }
    | { do: 'count'; selector: string; equals: number }
    | ({ do: 'seed' } & SeedOp)
  )

export type Exception = { selector: string; reason: string }

export type Case = {
  name: string
  about: string
  views?: View[]
  /**
   * A page case: a repository-relative path to an .html file, opened as a file in the other-mac view only, with no
   * store, no viewer, no storage and no polls (so no wait, still or seed step).
   */
  page?: string
  storage?: Record<string, string>
  exceptions?: { contrast?: Exception[]; clip?: Exception[]; overlap?: Exception[]; colours?: Exception[]; cvd?: PairException[] }
  marks?: string[]
  /** For the colours check: the selectors where each family's colours may be painted, matched by closest. */
  allow?: Allow
  /** For the cvd check: the pairs of marks whose colours must stay apart in normal vision (`normal`) and under each simulation (`simulated`). */
  pairs?: Pair[]
  seed: SeedOp[]
  steps: Step[]
}

export type Combo = { case: Case; view: View; theme: Theme; width: number; height: number; id: string }

export function validateCase(json: unknown): string[]
export function expandCase(c: Case, filter?: { views?: readonly View[]; themes?: readonly Theme[]; sizes?: readonly Size[] }): Combo[]
export function stepsFor(c: Case, view: View): Step[]
export function fill(text: string, refs: Record<string, string>): string
export function loadCase(file: string): Case
