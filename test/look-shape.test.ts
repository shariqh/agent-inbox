// The shape check: public/style.css takes its corners, type sizes and spacing from the tokens in
// design/look-tokens.json (the --radius-*, --fs-* and --sp-* variables, plus the named layout variables).
// A raw border-radius, a raw font-size or an off-scale margin, padding or gap fails here.
import { describe, expect, it } from 'vitest'
import { allRules, readLookFile, readRepo, scaleEntries, stripComments } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const look = readLookFile()

const DRAWN_LETTER = ['.project-disc'] // M31: the disc's 9 px letter, design 5's one size under the 11 px floor

/** A --radius-* or --fs-* use of a name the token file holds; no `g` flag, so `.test()` keeps no state. */
const RADIUS = new RegExp(`var\\(--radius-(?:${scaleEntries(look.corners).map(([name]) => name).join('|')})\\)`)
const SIZE = new RegExp(`var\\(--fs-(?:${scaleEntries(look.type).map(([name]) => name).join('|')})\\)`)
const withoutRadius = (value: string): string => value.replace(new RegExp(RADIUS, 'g'), '').replace(/\b0\b/g, '').replace(/50%/g, '').replace(/\s+/g, '')

/** Every declaration of the properties matching `property`, as `line: property: value`. */
function declarationsOf(property: RegExp): { line: number; name: string; value: string }[] {
  const out: { line: number; name: string; value: string }[] = []
  const pattern = new RegExp(`(?<![\\w-])(${property.source})\\s*:\\s*([^;{}]+)`, 'g')
  for (const match of css.matchAll(pattern)) {
    out.push({ line: css.slice(0, match.index).split('\n').length, name: match[1]!, value: match[2]!.trim() })
  }
  return out
}

/** The size a rule body ends on: the last `font-size` value or the `var(--fs-*)` inside the last `font` shorthand, whichever comes later; null when neither. */
function sizeOf(body: string): string | null {
  let found: string | null = null
  let at = -1
  for (const match of body.matchAll(/(?<![\w-])font-size\s*:\s*([^;{}]+)/g)) {
    if (match.index! > at) { at = match.index!; found = match[1]!.trim() }
  }
  for (const match of body.matchAll(/(?<![\w-])font\s*:\s*([^;{}]+)/g)) {
    const size = /var\(--fs-[\w-]+\)/.exec(match[1]!)
    if (size && match.index! > at) { at = match.index!; found = size[0] }
  }
  return found
}

const show = (found: { line: number; name: string; value: string }[]): string[] =>
  found.map((d) => `${d.line}: ${d.name}: ${d.value}`)

describe('corners', () => {
  it('every border-radius is a --radius-* token, 50% for dots and avatars, or 0 for a square join', () => {
    const bad = declarationsOf(/border(?:-[a-z]+)*-radius/).filter((d) => withoutRadius(d.value) !== '')
    expect(show(bad)).toEqual([])
  })

  it('a raw radius is caught', () => {
    const sample = 'a { border-radius: 7px; } b { border-radius: var(--radius-panel) } c { border-radius: 0 999px 999px 0; }'
    const raw = [...sample.matchAll(/border-radius:\s*([^;}]+)/g)].map((m) => m[1]!.trim())
      .filter((v) => withoutRadius(v) !== '')
    expect(raw).toEqual(['7px', '0 999px 999px 0'])
  })

  it('a radius or size name the token file does not hold is caught, the two removed corners among them', () => {
    expect(withoutRadius('var(--radius-gone)')).toBe('var(--radius-gone)')
    expect(withoutRadius('var(--radius-card)')).toBe('var(--radius-card)')
    expect(withoutRadius('var(--radius-window)')).toBe('var(--radius-window)')
    expect(withoutRadius('var(--radius-panel)')).toBe('')
    expect(SIZE.test('var(--fs-gone)')).toBe(false)
    expect(SIZE.test('var(--fs-ask-title)')).toBe(true)
  })
})

describe('type', () => {
  it('every font-size is a --fs-* token, inherit or 0, but the drawn letter', () => {
    const bad = declarationsOf(/font-size/).filter((d) => !new RegExp(`^(?:${SIZE.source}|inherit|0)$`).test(d.value))
    expect(bad.map((d) => d.value)).toEqual(DRAWN_LETTER.map(() => '9px'))
    for (const selector of DRAWN_LETTER) expect(allRules(css).find((r) => r.selector === selector)?.body).toMatch(/font-size: 9px;/)
  })

  it('the font shorthand takes its size from a token too', () => {
    const bad = declarationsOf(/font/).filter((d) => /\d(?:\.\d+)?(?:px|em|rem|pt)\b/.test(d.value.split(/[ /]/).filter((part) => !part.startsWith('var(')).join(' ').replace(/"[^"]*"/g, '')))
    expect(show(bad)).toEqual([])
  })

  it('nothing is below 11px', () => {
    for (const [name, size] of scaleEntries(look.type)) expect(Number(size), name).toBeGreaterThanOrEqual(11)
  })
})

type SmallKind = 'count' | 'count pill' | 'hint key' | 'mark' | 'picture axis' | 'picture line'
/**
 * The only rules whose text may be under 13 px (K19; design 5 "Below 13 only: the count, hint keys and count pills"), by what each holds.
 * Release 2 adds a fourth place (R19, the owner's answer): the rail mark that shows two characters, drawn at the count's size in its disc.
 * Release 5 adds the live picture's small text (design 5: below 13 only the live picture's small text, 11 to 12.5): its axes and mark words at the count's size, its hover-card lines at 12 px.
 */
const SMALL_TYPE: Record<string, SmallKind> = {
  '.board-table .row-num': 'count',
  // release 2: a place's count and a mark's count sit on the rail's 40 px buttons at the count's size (R5, R7)
  '.tab-count': 'count',
  '.rail-badge': 'count',
  '.rail-tab .project-disc[data-chars="2"]': 'mark',
  '.relay-count': 'count pill',
  '.sp-approval-count': 'count pill',
  '.sp-asks-count': 'count pill',
  '.plan-section-count': 'count pill',
  '.landed-count': 'count pill',
  '.floating-search-key': 'hint key',
  '[data-shortcut]::after, .keyboard-panel kbd': 'hint key',
  '.lb-shortcuts kbd': 'hint key',
  '.key-hint': 'hint key',
  // release 4: every key cap in the launcher (the field's esc, the foot's, a row's and a tile's) is this one rule
  '.launcher kbd': 'hint key',
  // release 5: the live picture's helper count, axes and mark words at the count's size, the hover card's lines at 12 px
  '.tl-helpers': 'count',
  '.tl-ticks': 'picture axis',
  '.tl-mark-words': 'picture axis',
  '.stat-axis': 'picture axis',
  '.tl-hover-line': 'picture line',
  '.tl-hover-meta': 'picture line',
  // release 6: Home's timeline under the ask (LP: the quiet button, the folded lanes and the band at 12 px, the band's axis at 11.5)
  '.tl[data-view="home"] .tl-quiet': 'picture line',
  '.ht-fold': 'picture line',
  '.hb-cap': 'picture line',
  '.hb-axis': 'picture axis',
}
const SMALL_SIZE: Record<SmallKind, string> = { count: 'var(--fs-count)', 'count pill': 'var(--fs-small)', 'hint key': 'var(--fs-small)', mark: 'var(--fs-count)', 'picture axis': 'var(--fs-count)', 'picture line': 'var(--fs-small)' }

describe('small type (K19)', () => {
  it('sizeOf reads the size a rule ends on', () => {
    expect(sizeOf('font: inherit; font-size: var(--fs-small);')).toBe('var(--fs-small)')
    expect(sizeOf('font: 550 var(--fs-small)/1.4 ui-monospace, monospace;')).toBe('var(--fs-small)')
    expect(sizeOf('font-size: var(--fs-meta); font: 600 var(--fs-count)/1.2 monospace;')).toBe('var(--fs-count)')
    expect(sizeOf('color: var(--app-text);')).toBeNull()
  })
  it('text is under 13px only on SMALL_TYPE, at the size its kind takes (K19)', () => {
    const small = allRules(css).filter((r) => /^var\(--fs-(?:count|small)\)$/.test(sizeOf(r.body) ?? ''))
    expect(small.filter((r) => !(r.selector in SMALL_TYPE)).map((r) => r.selector)).toEqual([])
    for (const r of small) expect(sizeOf(r.body), r.selector).toBe(SMALL_SIZE[SMALL_TYPE[r.selector]!])
  })
  it('every SMALL_TYPE selector is drawn at its size', () => {
    for (const [selector, kind] of Object.entries(SMALL_TYPE)) {
      expect(allRules(css).some((r) => r.selector === selector && sizeOf(r.body) === SMALL_SIZE[kind]), selector).toBe(true)
    }
  })
})

describe('spacing', () => {
  /** What is left of a spacing value once the allowed parts are taken out: the --sp-* steps, any other variable
      (a named layout size), 0, auto, 1px and -1px hairline offsets, calc() and env(). */
  const offScale = (value: string): string => {
    let rest = value.replace(/!important/g, ' ')
    // a named size with a zero fallback, such as the All view's strip, `var(--hub-strip-h, 0px)`, is still a named size
    for (let i = 0; i < 4; i++) rest = rest.replace(/var\(--[\w-]+(?:,\s*0px)?\)/g, ' ')
    return rest
      .replace(/\b(?:calc|env)\b/g, ' ').replace(/safe-area-inset-[a-z]+/g, ' ')
      .replace(/(?<![\w.])-?1px(?![\w.])/g, ' ').replace(/-1\s*\*/g, ' ')
      .replace(/(?<![\w.-])0(?![\w.%-])/g, ' ')
      .replace(/\bauto\b/g, ' ')
      // a share of the window places a box (the launcher sits 12vh down, K4); it is no spacing step
      .replace(/(?<![\w.])\d+v[hw](?![\w.])/g, ' ')
      .replace(/[()+*/-]|\s/g, '')
  }
  const spacing = (): { line: number; name: string; value: string }[] => declarationsOf(/margin(?:-[a-z]+)*|padding(?:-[a-z]+)*|(?:row-|column-)?gap|scroll-(?:margin|padding)(?:-[a-z]+)*/)

  it('every margin, padding and gap is 0, 1px or a spacing token, and the steps are the 4-pt scale', () => {
    expect(show(spacing().filter((d) => offScale(d.value) !== ''))).toEqual([])
    expect(spacing().length).toBeGreaterThan(500)
  })

  it('an off-scale value is caught', () => {
    expect(offScale('6px 10px')).not.toBe('')
    expect(offScale('0 var(--sp-2) 1px')).toBe('')
    expect(offScale('calc(-1 * var(--sp-1)) 0 var(--sp-2)')).toBe('')
    expect(offScale('0 0 .65em')).not.toBe('')
    expect(offScale('calc(var(--sp-3) + 2px)')).not.toBe('')
    expect(offScale('calc(var(--top-h) + var(--hub-strip-h, 0px))')).toBe('')
    expect(offScale('var(--hub-strip-h, 6px)')).not.toBe('')
    expect(offScale('12vh auto 0')).toBe('')
    expect(offScale('12vh 6px')).not.toBe('')
  })

  it('every layout size is a multiple of 4px, or a named text-relative size', () => {
    const layout = JSON.parse(readRepo('design/look-tokens.json')).layout as Record<string, number | string>
    for (const [name, value] of Object.entries(layout)) {
      if (name === 'about') continue
      if (typeof value === 'string') expect(value, name).toMatch(/^-?[\d.]+em$/)
      else expect(Math.abs(value) % 4, name).toBe(0)
    }
  })
})

describe('buttons', () => {
  it('a primary button is an ink fill with onPrimary text, never an accent fill', () => {
    const bad: string[] = []
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/color:\s*var\(--app-on-primary\)/.test(body!) && /(?:^|[;\s])background:\s*var\(--app-accent\)/.test(body!)) {
        const name = selector!.replace(/\s+/g, ' ').trim()
        // the waiting-on-you counts are accent fills with onPrimary text
        if (!/-count$|^\.queue-count$/.test(name)) bad.push(name)
      }
    }
    expect(bad).toEqual([])
  })

  it('a secondary button draws no visible outline, and no rule reads the outline token', () => {
    for (const selector of ['.secondary-btn', '.opt-pill', '.copy-btn', '.updates-actions button']) {
      const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule, selector).toMatch(/border(?:-color)?:[^;]*transparent/)
    }
    expect(css).not.toMatch(/--app-outline\b/)
  })
})

describe('accent', () => {
  // The accent colours selection, focus, unread, links and toggles, and never text below 13px. The only rules that
  // paint text in it are these (all 13px and up, or an icon), so a new small pink label fails here.
  const ALLOWED_ACCENT_TEXT: string[] = []

  it('text is coloured with the accent only in the rules that are 13px and up', () => {
    const found: string[] = []
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(body!)?.[1]
      if (color && /var\(--app-(?:accent|attention)\)|color-mix\([^)]*--app-(?:accent|attention)\b(?!-)/.test(color)) {
        const name = selector!.replace(/\s+/g, ' ').trim()
        if (!name.startsWith(':root')) found.push(name)
      }
    }
    expect(found.filter((name) => !ALLOWED_ACCENT_TEXT.includes(name))).toEqual([])
  })

  const TOKEN_BLOCKS = [':root', ':root[data-theme="dark"]'] // only the two token blocks, never :root[data-motion=...] or :root:not(...)
  it('no rule outside the token blocks reads --app-accent or --app-attention (K11)', () => {
    const readers: string[] = []
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const name = selector!.replace(/\s+/g, ' ').trim()
      if (!TOKEN_BLOCKS.includes(name) && /var\(--app-(?:accent|attention)\)/.test(body!)) readers.push(name)
    }
    expect(readers).toEqual([])
  })

  it('a small link keeps an underline in ink, and the unread mark is a dot', () => {
    for (const selector of ['.ah-outside-all', '.guide-link', '.desk-open-button']) {
      const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule, selector).toMatch(/color:\s*var\(--app-text\)/)
      expect(rule, selector).toMatch(/text-decoration:\s*underline/)
    }
    const unseen = css.match(/\n\.unseen\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(unseen).toMatch(/border-radius:\s*50%/)
    expect(unseen).toMatch(/background:\s*var\(--app-muted\)/)
  })
})
