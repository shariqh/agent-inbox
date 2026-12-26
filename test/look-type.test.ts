// The type scale as the stylesheet applies it: which size each kind of text takes, and the boxes that
// were sized for the old sizes. Later tasks of the type plan add their own describes below.
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readLookFile, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

/** Every stylesheet, page and script the app ships: public/ and electron/. */
function sheetsOf(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = []
  for (const dir of ['public', 'electron']) {
    const names = readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((name) => /\.(css|html|js)$/.test(name))
    for (const name of names) out.push({ path: `${dir}/${name}`, text: readRepo(`${dir}/${name}`) })
  }
  return out
}

describe('the type scale applied (K14, K15, K19)', () => {
  it('reads --fs-tag nowhere, and the token is gone', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/--fs-tag\b/)
    expect(readLookFile().type).not.toHaveProperty('tag')
    expect(readLookFile().type.leaving ?? {}).not.toHaveProperty('tag')
  })
  it.each(['.nrow-glyph', '.chip', '.dash-ribbon-mark', '.mac-chip, .project-label-chip', '.lb-shortcuts', '.rec-tag'])('%s is meta', (selector) => {
    expect(rule(flat, selector)).toMatch(/font-size: var\(--fs-meta\);/)
  })
  it('gives the boxes sized for 11px text the room 13px needs', () => {
    expect(rule(flat, '.dashboard-outcome-list')).toMatch(/grid-auto-rows: 64px;/)
    expect(rule(flat, '.dashboard-activity')).toMatch(/--dash-tail: 152px;/)
  })
})
