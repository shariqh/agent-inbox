import type { Allow, Pair, PairException } from './measure.mjs'

export type Theme = 'dark' | 'light'
export type Size = readonly [number, number]
export type View = 'this-mac' | 'other-mac' | 'guest'

export const THEMES: readonly Theme[]
export const SIZES: readonly Size[]
export const VIEWS: readonly View[]

export type RowStatus = 'done' | 'partial' | 'missing' | 'tracked' | 'na' | 'blocked'

export type SeedOp =
  /**
   * A claim, as the MCP status tool takes it: `doing` is needed unless `done` is true; `detail` is one sentence and
   * `children` 1 to 32 helpers. With `done` the seeder sends `{ done: true }` only, and the claim reads 'open' after it.
   */
  | {
      op: 'status'
      session: string
      project: string
      doing?: string
      detail?: string
      children?: { name: string; doing: string; state?: string }[]
      done?: boolean
      agent?: 'claude-code' | 'copilot' | 'opencode'
    }
  /**
   * `kind` defaults to question, which needs `ref` and 2 to 4 `options`; its `next_step`, which the page shows as the
   * row's headline, defaults to "Choose one option." A done or note flag takes no options, its `ref` is optional, and
   * its `next_step` defaults to "No action"; a done flag with any other next step is a handoff. A done flag with an
   * `outcome` is resolved with it by its agent, so it has landed and Just landed lists it.
   */
  | { op: 'flag'; session: string; kind?: 'question' | 'done' | 'note'; ref?: string; title: string; options?: string[]; next_step?: string; outcome?: string }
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
  /** Moves a claim's start and last call back `minutes`; `silent` also moves its open span's last activity, so it reads as quiet since then. */
  | { op: 'age'; session: string; minutes: number; silent?: boolean }
  /** Closes a project an earlier session worked in, through the viewer's route; no flag or row may follow in it. */
  | { op: 'close'; project: string }
  /** Turns the mesh on once: writes mesh.json with one agent into the Mac's mesh folder and waits for the viewer to read it. */
  | { op: 'mesh' }

export type Check = 'overlap' | 'clip' | 'contrast' | 'colours' | 'cvd'

export type SizeName = '1440x900' | '1000x700'

type Limited = { views?: View[]; sizes?: SizeName[] }

export type Step = Limited &
  (
    | { do: 'press'; selector: string }
    | { do: 'hover'; selector: string }
    /** A real mouse wheel of `dy` CSS px (a whole number other than 0, down when positive) at the element's centre in the window. */
    | { do: 'scroll'; selector: string; dy: number }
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
    /** Reads the strip in the page against its own routes (readback.mjs); `selector` defaults to `#agentSlot`. */
    | { do: 'readback'; mode: 'strip'; selector?: string }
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
  /**
   * Stand-in bridges by view (views.mjs bridgeSource): `launch` lists the views whose page gets the stand-in for the
   * app's launch bridge (launchBridge), which a hub page never has, so only `this-mac` is accepted. Not in a page case.
   */
  bridges?: { launch?: ['this-mac'] }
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

/** `forced` is there, and true, only in a forced run (proof.mjs forcedTwin). */
export type Combo = { case: Case; view: View; theme: Theme; width: number; height: number; id: string; forced?: true }

export function validateCase(json: unknown): string[]
export function expandCase(c: Case, filter?: { views?: readonly View[]; themes?: readonly Theme[]; sizes?: readonly Size[] }): Combo[]
export function stepsFor(c: Case, view: View, size?: SizeName): Step[]
export function fill(text: string, refs: Record<string, string>): string
export function loadCase(file: string): Case
