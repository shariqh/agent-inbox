// DESIGN.md states the look as built: every custom property it names is declared by
// public/style.css, and every colour, type and corner value it states is the one
// design/look-tokens.json holds.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readLookFile, readRepo } from './look-css.js'

const css = readRepo('public/style.css')
const design = readRepo('DESIGN.md')
const look = readLookFile()

/** The token key whose `vars` holds `name`, without its leading `--`. */
function keyOf(name: string): string | undefined {
  const bare = name.replace(/^--/, '')
  return Object.entries(look.tokens).find(([, token]) => token.vars.includes(bare))?.[0]
}

/** The text of `md` from the line `## <heading>` up to the next `## ` heading. */
function section(md: string, heading: string): string {
  const start = md.indexOf(`\n## ${heading}\n`)
  if (start < 0) return ''
  const end = md.indexOf('\n## ', start + 1)
  return md.slice(start, end < 0 ? undefined : end)
}

/** The table rows between `### Color` and the next `### ` whose first cell holds a backticked `--app-` name, with every `#RRGGBB` or `rgba(...)` of the second and third cells, upper-cased. */
function colourRows(md: string): { names: string[]; dark: string[]; light: string[] }[] {
  const start = md.indexOf('### Color')
  const end = md.indexOf('\n### ', start + 1)
  const section = md.slice(start, end < 0 ? undefined : end)
  const colours = (cell: string): string[] => [...cell.matchAll(/#[0-9a-fA-F]{6}\b|rgba\([^)]*\)/g)].map((m) => m[0].toUpperCase())
  const rows: { names: string[]; dark: string[]; light: string[] }[] = []
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue
    const [, first = '', dark = '', light = ''] = line.split('|')
    const names = [...first.matchAll(/`(--app-[\w-]+)`/g)].map((m) => m[1]!)
    if (names.length === 0) continue
    rows.push({ names, dark: colours(dark), light: colours(light) })
  }
  return rows
}

describe('DESIGN.md against the tokens', () => {
  it('names only custom properties public/style.css declares', () => {
    const declared = new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]!))
    const named = [...new Set([...design.matchAll(/`(--[a-z][\w-]*)`/g)].map((m) => m[1]!))]
    expect(named.filter((name) => !declared.has(name))).toEqual([])
  })
  it('states each colour row exactly as design/look-tokens.json holds it', () => {
    const rows = colourRows(design)
    expect(rows).toHaveLength(26) // 19 roles and 7 project slots
    for (const row of rows) {
      const keys = [...new Set(row.names.map((name) => keyOf(name)))]
      expect(keys, row.names.join()).not.toContain(undefined)
      expect(row.dark, row.names.join()).toEqual(keys.map((key) => look.tokens[key!]!.dark.toUpperCase()))
      expect(row.light, row.names.join()).toEqual(keys.map((key) => look.tokens[key!]!.light.toUpperCase()))
    }
  })
  it('states each type and corner row as design/look-tokens.json holds it', () => {
    const table = design.slice(design.indexOf('#### Type and spacing tokens'), design.indexOf('### Geometry and Depth'))
    const rows = table.split('\n').filter((line) => line.startsWith('| `--')).map((line) => line.split('|').map((cell) => cell.trim()))
    let checked = 0
    for (const [, first = '', value = ''] of rows) {
      const names = [...first.matchAll(/`--(fs|radius)-([\w-]+)`/g)]
      if (names.length === 0 || names.length !== first.match(/`--[\w-]+`/g)?.length || new Set(names.map((m) => m[1])).size !== 1) continue
      const scale = names[0]![1] === 'fs' ? look.type : look.corners
      const got = [...value.replace(/\([^)]*\)/g, '').matchAll(/\d+/g)].map((m) => Number(m[0]))
      expect(got, first).toEqual(names.map((m) => scale[m[2]!]))
      checked++
    }
    expect(checked).toBe(17) // 14 type rows, 3 corner rows
  })
})

describe('DESIGN.md rules of the new look', () => {
  it('keeps the live-picture rule and drops the first-run, gradient and agent-colour words', () => {
    expect(design).toMatch(/The live picture draws only the records/)
    expect(design).not.toMatch(/first-run appearance/)
    expect(design).not.toMatch(/^- No gradients\.$/m)
    expect(design).not.toMatch(/agent colou?r/i)
    expect(design).toMatch(/No gradient as a surface fill, wash or glow/)
  })
  it('names the six plan looks and the 16px step mark the stylesheet draws', () => {
    expect(design).toMatch(/16px step mark/)
    expect(css).toMatch(/\.step-mark \{[^}]*width: 16px;/)
    for (const state of ['done', 'progress', 'needs', 'todo', 'na', 'missing']) expect(css).toContain(`[data-state="${state}"]`)
  })
  it('describes the release 2 frame', () => {
    const ia = section(design, 'Information Architecture')
    expect(ia).toMatch(/64 px rail/); expect(ia).toMatch(/60 px top bar/); expect(ia).toMatch(/48 px/)
    expect(ia).toMatch(/second (letter|character)/) // R19
    expect(ia).not.toMatch(/72px icon rail|collapse/i)
    const rc = section(design, 'Responsive Contract')
    expect(rc).toMatch(/900/); expect(rc).toMatch(/1180/); expect(rc).toMatch(/two rows/)
  })
  it('describes Agents, the session page and the strip (release 5)', () => {
    const ia = section(design, 'Information Architecture')
    expect(ia).toMatch(/Home, Plans, Agents, Find/)
    expect(ia).toMatch(/The bottom slot holds the strip on every page/)
    expect(design).toMatch(/The session page: a session opens as a page in Agents/)
    expect(design).not.toMatch(/session\s+panel/)
    expect(design).not.toMatch(/\.dash-split|splits the lanes/)
    expect(readRepo('PRODUCT.md')).toMatch(/^- \*\*Agents\.\*\* /m)
  })
  it('describes the live picture on Agents and the session page (release 5, PR 2)', () => {
    expect(design).toMatch(/then the last 30 minutes as a timeline \(one lane per session/)
    expect(design).toMatch(/three tiles \(Agent time, Tokens and Sessions now\) with charts over the Period, and agent time by project and by tool/)
    expect(design).toMatch(/Under the facts, the session's last 30 minutes: its lane, a waiting line while it asks you, and a log/)
    expect(readRepo('PRODUCT.md')).toMatch(/Home and Agents show each session's claimed work over the last 30 minutes\./)
  })

  it('describes the ask in front and its queue (release 6)', () => {
    const home = section(design, 'Home')
    expect(home).toMatch(/While any ask waits, one is in front, at every width/)
    expect(home).toMatch(/There is no ✕, and Esc never closes it/)
    expect(home).toMatch(/\*\*Priority\*\*, at the head's right/)
    expect(home).toMatch(/Space on an answer opens Details/)
    expect(home).toMatch(/Home is calm: "Nothing needs you", one lead line, the folds, the timeline at full size with the last 24 hours on This Mac under it/)
    expect(home).toMatch(/In the reply field Enter sends and Shift-Enter makes a new line/)
    expect(home).toMatch(/Esc closes Priority, then More, then Details, never the ask/)
    expect(home).toMatch(/While anything waits the lanes are hidden/)
    expect(home).toMatch(/The card is 720px wide beside the 280px queue/)
    expect(home).not.toMatch(/\*\*Filter\*\*|Review queue rest|nothing opens by itself|\(1280px and wider\)/)
    const act = section(design, 'Action Surfaces')
    expect(act).toMatch(/there is no phone sheet and no close control/)
    expect(act).toMatch(/detail's first sentence/)
    expect(act).not.toMatch(/a real close control|full-viewport fixed surface|desktop inspector/)
    const rc = section(design, 'Responsive Contract')
    expect(rc).toMatch(/1180px and narrower, Home/)
    expect(rc).toMatch(/the ask in front, 720px, and the 280px queue at its right/)
    expect(rc).toMatch(/the card up to 760px wide/)
    expect(rc).not.toMatch(/full-viewport action card|inline queue detail|resizable/)
  })

  it('gives the developer guide the keys of the ask in front (release 6)', () => {
    const dev = readFileSync(join(process.cwd(), 'docs/dev/README.md'), 'utf8')
    expect(dev).toContain('| `T` | Go back to the first ask |')
    expect(dev).toContain('| `E` / `X` | Resolve / dismiss the ask in front |')
    expect(dev).toContain('| `Enter` / `Shift Enter` | On Home: send the ask’s answer / make a new line. Elsewhere `Cmd/Ctrl Enter` sends and plain Enter adds a line |')
    expect(dev).not.toMatch(/Open the review queue|undo window for dismiss|desktop inspector|Move through the queue and expand/)
  })

  it('describes Home’s timeline and calm Home, and no Plans in progress (release 6)', () => {
    const design = readRepo('DESIGN.md')
    expect(design).not.toMatch(/Plans in progress/)
    expect(design).toMatch(/\*\*Agents, last 30 minutes\*\*/)
    expect(design).toMatch(/calm Home may scroll/)
    expect(readRepo('PRODUCT.md')).toMatch(/Home and Agents show each session's claimed work over the last 30 minutes\./)
    expect(readRepo('docs/architecture/viewer-dashboard-and-shell.md')).not.toMatch(/plans-lane|Plans in progress/)
    expect(readRepo('docs/dev/README.md')).not.toMatch(/Plans in progress/)
    expect(readRepo('docs/guide/get-started.md')).toMatch(/Under the ask, a picture shows what your agents did in the last 30 minutes\./)
  })

  it('describes the hold under the Undo line (release 6)', () => {
    const home = section(design, 'Home')
    expect(home).toMatch(/\*\*Undo\.\*\* Every way of handling an ask waits 5 seconds/)
    expect(home).toMatch(/Z or ⌘Z/)
    expect(home).toMatch(/The Dock badge still counts a held ask/)
    expect(home).toMatch(/Once it is sent, the answered ask shows in its fold/)
  })

  it('gives the developer guide Z (release 6)', () => {
    const dev = readFileSync(join(process.cwd(), 'docs/dev/README.md'), 'utf8')
    expect(dev).toContain('| `Z` / `Cmd/Ctrl Z` | Undo the newest held action under the Undo line |')
  })
})

describe('the Guide pages', () => {
  it('teaches no colour the look took away', () => {
    for (const name of readdirSync(new URL('../docs/guide/', import.meta.url)).filter((file) => file.endsWith('.md'))) {
      expect(readRepo(`docs/guide/${name}`), name).not.toMatch(/turns red|colou?red dot|pink/i)
    }
    expect(readRepo('docs/guide/inbox.md')).toContain('It stays grey')
    expect(readRepo('docs/guide/agent-cards.md')).toContain('Each card has a dot and a word')
  })
})
