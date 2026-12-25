/** One surface of the app: the releases that change it, what its tests are found by, and the named test files. */
export type Surface = {
  surface: string
  /** Release numbers from the design's section 7 (`6b` is a sub-release). */
  releases: string[]
  selectors: string[]
  /** Helpers test/dom/harness.ts exports. */
  helpers: string[]
  /** Test-file name prefixes, matched against a file's base name. */
  tests?: string[]
}

export type SurfaceFile = { path: string; text: string }
/** `matched` is each selector found, each helper called as `name(`, and each named-test prefix. */
export type Row = { path: string; matched: string[] }
export type Pinning = { dom: Row[]; other: Row[] }

export const SURFACES_JSON: string
export const OUTPUT_FILE: string

/** The first class, id or attribute name of a selector, such as `opt-pill` for `.opt-pill`. */
export function nameOf(selector: string): string | null
export function loadSurfaces(file?: string): Surface[]
/** Every `*.test.ts` under `<repo>/test`, repo-relative with `/`, as { path, text }, sorted by path. */
export function readTestFiles(repo: string): SurfaceFile[]
/** A helper counts only in a test/dom file that imports it from ./harness and calls it; `look-proof-*` files are left out. */
export function filesPinning(surface: Surface, files: readonly SurfaceFile[]): Pinning
export function renderSurfaces(result: Array<{ surface: Surface } & Pinning>): string
/** The Markdown for every surface in surfaces.json against the repository's test files. */
export function surfacesMarkdown(repo: string): string
