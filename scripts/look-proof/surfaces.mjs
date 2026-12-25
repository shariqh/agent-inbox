// scripts/look-proof/surfaces.mjs: which tests pin each surface of the app. A release that changes one surface
// reads its list first: those tests name its selectors or helpers, so they are the ones the change can break.
// The data is surfaces.json; the list it makes is design/one-at-a-time/tests-by-surface.md, a snapshot written by
// `node scripts/look-proof/proof.mjs surfaces --write` and written again by the plan of each release. It imports
// nothing from src/.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SURFACES_JSON = join(HERE, 'surfaces.json')
export const OUTPUT_FILE = resolve(HERE, '..', '..', 'design', 'one-at-a-time', 'tests-by-surface.md')

const NAME_CHAR = /[A-Za-z0-9_-]/
const DOM_DIR = 'test/dom/'
// the proof tool's own tests name selectors and helpers as fixtures, not as pins on the app
const OWN_TESTS = 'look-proof-'
// `import { a, b as c } from './harness'`; `import type { ... }` is not a call
const HARNESS_IMPORTS = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]\.\/harness(?:\.js)?['"]/g

/** The helpers a file imports from ./harness, each with the name the file calls it by. */
function harnessImports(text) {
  const names = new Map()
  for (const [, typeOnly, list] of text.matchAll(HARNESS_IMPORTS)) {
    if (typeOnly) continue
    for (const spec of list.split(',')) {
      const words = spec.trim().split(/\s+/).filter(Boolean)
      // `type X` imports a type only; a helper may itself be named `type` (`type`, `type as t`)
      if (words[0] === 'type' && words.length > 1 && words[1] !== 'as') continue
      const [name, as, local] = words
      if (!name) continue
      names.set(name, as === 'as' && local ? local : name)
    }
  }
  return names
}

/** The first class, id or attribute name of a selector, such as `opt-pill` for `.opt-pill`; null when it has none. */
export function nameOf(selector) {
  return /[A-Za-z_][A-Za-z0-9_-]*/.exec(selector)?.[0] ?? null
}

export function loadSurfaces(file = SURFACES_JSON) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Every `*.test.ts` under <repo>/test, as repo-relative paths with `/`, sorted. */
export function readTestFiles(repo) {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.test.ts')) found.push(full)
    }
  }
  walk(join(repo, 'test'))
  return found
    .map((full) => relative(repo, full).split(sep).join('/'))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(repo, path), 'utf8') }))
}

// a selector counts when the character after it cannot continue its name, so `#search` is not `#searchResults`;
// one that ends in `-` is a prefix (`settings-group-`) and counts whatever follows
function hasSelector(text, selector) {
  const prefix = selector.endsWith('-')
  for (let at = text.indexOf(selector); at !== -1; at = text.indexOf(selector, at + 1)) {
    const next = text[at + selector.length]
    if (prefix || next === undefined || !NAME_CHAR.test(next)) return true
  }
  return false
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const callOf = (name) => new RegExp(`(?<![\\w.$])${escapeRegExp(name)}\\(`)

/**
 * The test files that pin `surface`, those under test/dom first apart, each sorted by path with what matched. A
 * helper counts in a test/dom file that imports it from ./harness and calls it; the tool's own tests are left out.
 */
export function filesPinning(surface, files) {
  const dom = []
  const other = []
  for (const { path, text } of files) {
    const base = path.slice(path.lastIndexOf('/') + 1)
    if (base.startsWith(OWN_TESTS)) continue
    const isDom = path.startsWith(DOM_DIR)
    const matched = []
    for (const selector of surface.selectors) if (hasSelector(text, selector)) matched.push(selector)
    if (isDom) {
      const imported = harnessImports(text)
      for (const helper of surface.helpers) {
        const local = imported.get(helper)
        if (local !== undefined && callOf(local).test(text)) matched.push(`${helper}(`)
      }
    }
    for (const prefix of surface.tests ?? []) if (base.startsWith(prefix)) matched.push(prefix)
    if (matched.length > 0) (isDom ? dom : other).push({ path, matched })
  }
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { dom: dom.sort(byPath), other: other.sort(byPath) }
}

const code = (s) => `\`${s}\``
const list = (rows) => (rows.length === 0 ? ['None.'] : rows.map((r) => `- ${code(r.path)}: ${r.matched.map(code).join(', ')}`))

/** The generated Markdown for `result`, one { surface, dom, other } per surface. */
export function renderSurfaces(result) {
  const lines = [
    '# Tests by surface',
    '',
    'A snapshot written by `node scripts/look-proof/proof.mjs surfaces --write`, to be written again by the plan of each release.',
    'Do not edit it by hand: change `scripts/look-proof/surfaces.json` and write it again.',
    '',
    'A test file counts for a surface when it contains one of the surface\'s selectors followed by a character that',
    'cannot continue a name, when a `test/dom` file imports one of its helpers from `./harness` and calls it, or when',
    'its name starts with one of the surface\'s named tests. The list is therefore wider than a plain `grep -rlF` of',
    'the selectors: it also finds a helper call, and it leaves out `#searchResults` for `#search`. The proof tool\'s',
    'own tests (`look-proof-*`) are left out. After each file come the selectors, helper calls (as `name(`) and test',
    'names that matched.',
    '',
  ]
  for (const { surface, dom, other } of result) {
    lines.push(`## ${surface.surface}`, '')
    lines.push(`Releases: ${surface.releases.join(', ')}`, '')
    lines.push(`Selectors: ${surface.selectors.length === 0 ? 'none' : surface.selectors.map(code).join(', ')}`, '')
    if (surface.helpers.length > 0) lines.push(`Helpers: ${surface.helpers.map(code).join(', ')}`, '')
    lines.push('DOM tests (`test/dom`):', '', ...list(dom), '', 'Other tests:', '', ...list(other), '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** The Markdown for every surface in surfaces.json against the repository's test files. */
export function surfacesMarkdown(repo) {
  const files = readTestFiles(repo)
  return renderSurfaces(loadSurfaces().map((surface) => ({ surface, ...filesPinning(surface, files) })))
}
