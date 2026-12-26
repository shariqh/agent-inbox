// Home's activity card, agent time and tokens (#693), pinned on the stylesheet source: jsdom returns var() unresolved
// and never matches a container query.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')

const ruleBody = (selector: string, from = 0): string => {
  const found = new RegExp(`(^|\\n)\\s*${selector.replace(/[.]/g, '\\.')} \\{`).exec(css.slice(from))
  if (!found) return ''
  const at = from + found.index
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
}
const cardStart = css.indexOf('@container dash-activity (max-width: 520px) {')
const cardBlock = css.slice(cardStart, css.indexOf('\n}\n', cardStart))

describe("Home's activity card styles (#693)", () => {
  it('keeps exactly one width media rule', () => {
    expect([...css.matchAll(/@media \((?:max|min)-width/g)]).toHaveLength(1)
  })

  it('declares no order on the card or its ribbon', () => {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const ordered = rules.filter(([, selector, body]) => /dash-ribbon|dashboard-activity/.test(selector!) && /(^|[;\s])order\s*:/.test(body!))
    expect(ordered.map(([, selector]) => selector!.trim())).toEqual([])
  })

  it('makes the card its own container, the tooltip\'s anchor', () => {
    const card = ruleBody('.dashboard-activity')
    expect(card).toMatch(/container:\s*dash-activity \/ inline-size;/)
    expect(card).toMatch(/position:\s*relative;/)
  })

  it('ends each lane in a right-aligned tail column that the axis leaves room for', () => {
    const laneRule = ruleBody('.dash-ribbon-lane')
    expect(laneRule).toMatch(/grid-template-columns:[^;]*var\(--dash-tail\);/)
    expect(laneRule).toMatch(/grid-template-areas:\s*"name track tail";/)
    const tailRule = ruleBody('.dash-ribbon-tail')
    expect(tailRule).toMatch(/text-align:\s*right;/)
    expect(tailRule).toMatch(/font-variant-numeric:\s*tabular-nums;/)
    expect(ruleBody('.dash-ribbon-axis')).toMatch(/padding-right:[^;]*(--dash-tail|10\.5em)/)
  })

  it('gives the narrow card a name and tail line over a full-width track, and one tool a line', () => {
    expect(cardStart).toBeGreaterThan(0)
    expect(ruleBody('.dash-ribbon-lane', cardStart)).toMatch(/grid-template-areas:\s*"name tail" "track track";/)
    expect(ruleBody('.dash-ribbon-tools', cardStart)).toMatch(/flex-direction:\s*column;/)
    expect(cardBlock).not.toMatch(/\border\s*:/)
  })

  it('keeps a mark inside its track, so one at the now end does not stick out of a full-width track', () => {
    const mark = ruleBody('.dash-ribbon-mark')
    expect(mark).toMatch(/left:\s*clamp\(0\.6em,\s*var\(--at\),\s*calc\(100% - 0\.6em\)\);/)
    expect(mark).toMatch(/font-size:\s*var\(--fs-meta\);/)
    expect(mark).toMatch(/translate\(-50%, -50%\)/)
  })

  it('floats the block tooltip inside the card, without catching the pointer, and animates nothing', () => {
    const tip = ruleBody('.dash-ribbon-tip')
    expect(tip).toMatch(/position:\s*absolute;/)
    expect(tip).toMatch(/pointer-events:\s*none;/)
    expect(tip).toMatch(/max-width:\s*calc\(100% - 16px\);/)
    expect(tip).not.toMatch(/transition|animation/)
    expect(ruleBody('.dash-ribbon-bar')).not.toMatch(/transition/)
  })
})
