// The plan picture of the new look: step 25 gives every plan state a look, step 26 draws it.
import { describe, expect, it } from 'vitest'
import { readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const BAR = ':is(.plan-seg, .pl-bar > i, .sc-bar > span)'

describe('step 25: every state has a look (T25.4)', () => {
  it('draws not needed and missing as to do', () => {
    expect(rule(flat, `${BAR}:is([data-state="todo"], [data-state="na"], [data-state="missing"])`)).toBe('background: var(--app-border);')
  })
})
