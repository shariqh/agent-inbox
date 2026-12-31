import type { Allow, Pair, PairException } from './measure.mjs'

export type Theme = 'dark' | 'light'
export type Size = readonly [number, number]
export type View = 'this-mac' | 'other-mac' | 'guest'

export const THEMES: readonly Theme[]
export const SIZES: readonly Size[]
export const VIEWS: readonly View[]

export type RowStatus = 'done' | 'partial' | 'missing' | 'tracked' | 'na' | 'blocked'
/** A seeded answer: its label, or its label and the detail drawn under it */
export type SeedOption = string | { label: string; detail: string }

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
      /** Release 7: makes the session's work folder a git checkout first, so its flags and rows record it as the project's folder. */
      git?: boolean
    }
  /**
   * `kind` defaults to question, which needs `ref` and 2 to 4 `options`; its `next_step`, which the page shows as the
   * row's headline, defaults to "Choose one option." A done or note flag takes no options, its `ref` is optional, and
   * its `next_step` defaults to "No action"; a done flag with any other next step is a handoff. A done flag with an
   * `outcome` is resolved with it by its agent, so it has landed and Just landed lists it.
   */
  | { op: 'flag'; session: string; kind?: 'question' | 'done' | 'note'; ref?: string; title: string; options?: SeedOption[]; next_step?: string; outcome?: string }
  /** `status` defaults to blocked; only a blocked row takes `action_owner` and `options` (2 to 4, none for a `task`); `waits_on` names earlier rows of the board */
  | {
      op: 'row'
      session: string
      board: string
      label: string
      status?: RowStatus
      waits_on?: string[]
      action_owner?: 'decision' | 'approval' | 'task'
      options?: SeedOption[]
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
  /**
   * Release 5, P1: one closed span by direct SQL, as `age` writes, since real calls cannot make old history. It ended
   * `ago` minutes before now (1 to 43 200) and ran `minutes` (1 to 600); its session is not a seeded one and needs no
   * status before it.
   */
  | { op: 'past'; session: string; project: string; agent?: 'claude-code' | 'copilot' | 'opencode'; doing: string; ago: number; minutes: number }
  /** Release 5, P1: a message to a seeded session through the viewer's own route, as the owner's page sends it. */
  | { op: 'message'; session: string; text: string }
  /**
   * Ruling C106: moves one seeded thing back `minutes` (1 to 29) by direct SQL, the second op that writes what no real
   * call can: the flag seeded as `ref` (an ask or a done note), with `answered` its answer too (1 to minutes - 1, after
   * the ask); the message with text `message` to `session`; or `session`'s blocked row `label` on `board` (its ask).
   */
  | { op: 'back'; ref: string; minutes: number; answered?: number }
  | { op: 'back'; session: string; message: string; minutes: number }
  | { op: 'back'; session: string; board: string; label: string; minutes: number }
  /**
   * Release 7: writes a picture of kind `picture` at `path` inside `session`'s work folder (a relative path, no hidden or
   * `..` segment, not there yet); a PNG is padded to at least `bytes` (1 to 300 000).
   */
  | { op: 'file'; session: string; path: string; picture: 'svg' | 'png' | 'ico'; bytes?: number }
  /** Release 7: picks a 64 px PNG as `project`'s picture through the viewer's own route, as the owner's Settings sends one. */
  | { op: 'pick'; project: string }
  /**
   * Release 7: reads the pictures list through the viewer's own route, as the owner's page does each poll, so the hub
   * searches a folder first recorded; a guest's page never starts that search.
   */
  | { op: 'icons' }

export type Check = 'overlap' | 'clip' | 'contrast' | 'colours' | 'cvd'

export type SizeName = '1440x900' | '1280x800' | '1000x700'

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
    /**
     * `boxed` (ruling C106): marks of the case every match of which must be measured; a match with no box is a problem.
     * Needs `contrast` and the pointer at rest.
     */
    | { do: 'measure'; scope: string; checks: Check[]; boxed?: string[] }
    | { do: 'still'; selectors: string[]; polls: number; during: Step[] }
    | { do: 'see'; selector: string; text?: string; exact?: boolean }
    | { do: 'gone'; selector: string }
    | { do: 'count'; selector: string; equals: number }
    /**
     * Reads what the page drew against its own routes (readback.mjs): the strip (`selector` defaults to `#agentSlot`),
     * the timeline's pills or rails (`#agentsTimeline`) or the Agents figures (`#agentsStats`).
     */
    | { do: 'readback'; mode: 'strip' | 'pills' | 'rails' | 'figures'; selector?: string }
    | ({ do: 'seed' } & SeedOp)
    /** How many writes (fetches that are not GET or HEAD) the page sent since the last writes step; each is timed from its press. */
    | { do: 'writes'; equals: number }
    /** The page does not scroll; in other-mac and guest the window is 36 px shorter first. Not inside a still step. */
    | { do: 'fit' }
    /** Loads the page again, keeping its storage, and waits for the new document's first round. Not inside a still step. */
    | { do: 'reload' }
  )

export type Exception = { selector: string; reason: string }

export type Case = {
  name: string
  about: string
  views?: View[]
  /** The sizes the case runs, in SIZES' order whatever order they are listed in; 1440x900 and 1000x700 when left out. */
  sizes?: SizeName[]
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
