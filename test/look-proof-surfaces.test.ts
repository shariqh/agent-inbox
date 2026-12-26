// test/look-proof-surfaces.test.ts: the list of tests that pin each surface (scripts/look-proof/surfaces.mjs): which
// files count for a surface and why, the Markdown it makes, and that surfaces.json only names selectors the page has.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { filesPinning, loadSurfaces, nameOf, renderSurfaces, type Surface } from '../scripts/look-proof/surfaces.mjs'

const REPO = resolve(import.meta.dirname, '..')

const surface = (over: Partial<Surface>): Surface => ({ surface: 'Sample', releases: ['6'], selectors: [], helpers: [], ...over })

const DOM_FILE = `import { answerInput, bootApp } from './harness.js'\nit('x', () => { answerInput() })\n`

describe('filesPinning', () => {
  it('finds a literal selector and a helper call', () => {
    const found = filesPinning(surface({ selectors: ['.opt-pill'], helpers: ['answerInput'] }), [
      { path: 'test/a-pill.test.ts', text: `expect(page.querySelector('.opt-pill')).toBeNull()` },
      { path: 'test/dom/answer.test.ts', text: DOM_FILE },
      { path: 'test/other.test.ts', text: 'nothing here' },
    ])
    expect(found.other).toEqual([{ path: 'test/a-pill.test.ts', matched: ['.opt-pill'] }])
    expect(found.dom).toEqual([{ path: 'test/dom/answer.test.ts', matched: ['answerInput('] }])
  })

  it('a selector followed by more name characters does not count', () => {
    const s = surface({ selectors: ['#search'] })
    expect(filesPinning(s, [{ path: 'test/a.test.ts', text: `$('#searchResults')` }]).other).toEqual([])
    expect(filesPinning(s, [{ path: 'test/a.test.ts', text: `$('#searchResults'); $('#search')` }]).other).toHaveLength(1)
    expect(filesPinning(s, [{ path: 'test/a.test.ts', text: `$("#search")` }]).other).toHaveLength(1)
    expect(filesPinning(s, [{ path: 'test/a.test.ts', text: '#search' }]).other).toHaveLength(1)
  })

  it('a selector that ends in a dash is a prefix', () => {
    const s = surface({ selectors: ['settings-group-'] })
    expect(filesPinning(s, [{ path: 'test/a.test.ts', text: `'settings-group-theme'` }]).other).toHaveLength(1)
  })

  it('a helper inside another word does not count', () => {
    const files = [{ path: 'test/dom/a.test.ts', text: `import { row } from './harness.js'\nconst arrow = (x: number) => x\narrow(1)\nobj.row(2)\n$row(3)\n` }]
    expect(filesPinning(surface({ helpers: ['row'] }), files).dom).toEqual([])
    const called = [{ path: 'test/dom/a.test.ts', text: `import { row } from './harness'\nrow('x')\n` }]
    expect(filesPinning(surface({ helpers: ['row'] }), called).dom).toEqual([{ path: 'test/dom/a.test.ts', matched: ['row('] }])
  })

  it('a helper call outside test/dom does not count', () => {
    const files = [{ path: 'test/a.test.ts', text: DOM_FILE }]
    expect(filesPinning(surface({ helpers: ['answerInput'] }), files)).toEqual({ dom: [], other: [] })
  })

  it('a helper counts only when the file imports that name from ./harness', () => {
    // the file imports other helpers, and defines its own row and rows
    const own = `import { bootApp, answerInput } from './harness.js'\nfunction row(id: string) { return id }\nconst rows = () => []\nrow('x')\nrows()\n`
    expect(filesPinning(surface({ helpers: ['row', 'rows'] }), [{ path: 'test/dom/a.test.ts', text: own }]).dom).toEqual([])
    const imported = `import {\n  bootApp,\n  rows,\n} from './harness'\nrows()\nrow('x')\n`
    expect(filesPinning(surface({ helpers: ['row', 'rows'] }), [{ path: 'test/dom/a.test.ts', text: imported }]).dom)
      .toEqual([{ path: 'test/dom/a.test.ts', matched: ['rows('] }])
    // a type-only import is not a call; a helper named `type`, or one imported under another name, is
    const typeOnly = `import type { rows } from './harness.js'\nimport { type row } from './harness.js'\nrows()\nrow()\n`
    expect(filesPinning(surface({ helpers: ['row', 'rows'] }), [{ path: 'test/dom/a.test.ts', text: typeOnly }]).dom).toEqual([])
    const renamed = `import { type, rows as allRows } from './harness.js'\ntype('x')\nallRows()\n`
    expect(filesPinning(surface({ helpers: ['type', 'rows'] }), [{ path: 'test/dom/a.test.ts', text: renamed }]).dom)
      .toEqual([{ path: 'test/dom/a.test.ts', matched: ['type(', 'rows('] }])
  })

  it("leaves the proof tool's own tests out", () => {
    const s = surface({ selectors: ['.opt-pill'], tests: ['look-'] })
    const found = filesPinning(s, [
      { path: 'test/look-proof-cases.test.ts', text: '.opt-pill' },
      { path: 'test/dom/look-proof-x.test.ts', text: '.opt-pill' },
      { path: 'test/look-landing.test.ts', text: '' },
    ])
    expect(found).toEqual({ dom: [], other: [{ path: 'test/look-landing.test.ts', matched: ['look-'] }] })
  })

  it('a dom file that does not import the harness does not count for a helper', () => {
    const files = [{ path: 'test/dom/a.test.ts', text: `answerInput()` }]
    expect(filesPinning(surface({ helpers: ['answerInput'] }), files).dom).toEqual([])
  })

  it('a named test counts by its base name', () => {
    const s = surface({ tests: ['look-'] })
    const found = filesPinning(s, [
      { path: 'test/look-tokens.test.ts', text: '' },
      { path: 'test/dom/look-x.test.ts', text: '' },
      { path: 'test/dom/not-look-x.test.ts', text: '' },
      { path: 'test/unlook-x.test.ts', text: '' },
    ])
    expect(found.other).toEqual([{ path: 'test/look-tokens.test.ts', matched: ['look-'] }])
    expect(found.dom).toEqual([{ path: 'test/dom/look-x.test.ts', matched: ['look-'] }])
  })

  it('sorts by path', () => {
    const found = filesPinning(surface({ selectors: ['.x'] }), [
      { path: 'test/b.test.ts', text: '.x' },
      { path: 'test/a.test.ts', text: '.x' },
    ])
    expect(found.other.map((r) => r.path)).toEqual(['test/a.test.ts', 'test/b.test.ts'])
  })
})

describe('renderSurfaces', () => {
  it('lists dom files before other files', () => {
    const s = surface({ selectors: ['.opt-pill'], helpers: ['answerInput'] })
    const text = renderSurfaces([{ surface: s, dom: [{ path: 'test/dom/d.test.ts', matched: ['answerInput('] }], other: [{ path: 'test/o.test.ts', matched: ['.opt-pill'] }] }])
    expect(text.indexOf('test/dom/d.test.ts')).toBeGreaterThan(-1)
    expect(text.indexOf('test/dom/d.test.ts')).toBeLessThan(text.indexOf('test/o.test.ts'))
    expect(text).toContain('## Sample')
    expect(text).toContain('`test/o.test.ts`: `.opt-pill`')
  })

  it('heads the list with a line saying it is a snapshot that each release writes again, with no date', () => {
    const text = renderSurfaces([{ surface: surface({}), dom: [], other: [] }])
    const [title, blank, first] = text.split('\n')
    expect([title, blank]).toEqual(['# Tests by surface', ''])
    expect(first).toBe('A snapshot written by `node scripts/look-proof/proof.mjs surfaces --write`, to be written again by the plan of each release.')
    expect(text).not.toMatch(/\b20\d\d-\d\d-\d\d\b/)
  })

  it('says how it was made and how a file counts', () => {
    const text = renderSurfaces([{ surface: surface({}), dom: [], other: [] }])
    expect(text).toContain('node scripts/look-proof/proof.mjs surfaces --write')
    expect(text).toContain('grep -rlF')
    expect(text).toMatch(/helper/)
    expect(text.endsWith('\n')).toBe(true)
  })
})

describe('surfaces.json', () => {
  const surfaces = loadSurfaces()

  it('has the shape the tool reads', () => {
    expect(surfaces.length).toBeGreaterThan(0)
    for (const s of surfaces) {
      expect(typeof s.surface).toBe('string')
      expect(s.releases.length).toBeGreaterThan(0)
      expect(Array.isArray(s.selectors)).toBe(true)
      expect(Array.isArray(s.helpers)).toBe(true)
    }
  })

  it('names only selectors found in public/', () => {
    const pub = join(REPO, 'public')
    const page = ['index.html', ...readdirSync(pub).filter((f) => f.endsWith('.js'))].map((f) => readFileSync(join(pub, f), 'utf8')).join('\n')
    const missing: string[] = []
    for (const s of surfaces) {
      for (const selector of s.selectors) {
        const name = nameOf(selector)
        if (name === null || !page.includes(name)) missing.push(`${s.surface}: ${selector}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('names only helpers test/dom/harness.ts exports', () => {
    const harness = readFileSync(join(REPO, 'test', 'dom', 'harness.ts'), 'utf8')
    const missing = surfaces.flatMap((s) => s.helpers.filter((h) => !new RegExp(`export (async )?function ${h}\\b`).test(harness)))
    expect(missing).toEqual([])
  })

  it('nameOf reads the first class, id or attribute name', () => {
    expect(nameOf('.opt-pill')).toBe('opt-pill')
    expect(nameOf('data-press-control')).toBe('data-press-control')
    expect(nameOf('#tabs')).toBe('tabs')
    expect(nameOf('.tab[data-tab=')).toBe('tab')
    expect(nameOf('data-tab="cards"')).toBe('data-tab')
    expect(nameOf('...')).toBeNull()
  })
})
