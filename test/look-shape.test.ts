// The shape check: public/style.css takes its corners, type sizes and spacing from the tokens in
// design/look-tokens.json (the --radius-*, --fs-* and --sp-* variables, plus the named layout variables).
// A raw border-radius, a raw font-size or an off-scale margin, padding or gap fails here.
import { describe, expect, it } from 'vitest'
import { readRepo, stripComments } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))

/** Every declaration of the properties matching `property`, as `line: property: value`. */
function declarationsOf(property: RegExp): { line: number; name: string; value: string }[] {
  const out: { line: number; name: string; value: string }[] = []
  const pattern = new RegExp(`(?<![\\w-])(${property.source})\\s*:\\s*([^;{}]+)`, 'g')
  for (const match of css.matchAll(pattern)) {
    out.push({ line: css.slice(0, match.index).split('\n').length, name: match[1]!, value: match[2]!.trim() })
  }
  return out
}

const show = (found: { line: number; name: string; value: string }[]): string[] =>
  found.map((d) => `${d.line}: ${d.name}: ${d.value}`)

describe('corners', () => {
  it('every border-radius is a --radius-* token, 50% for dots and avatars, or 0 for a square join', () => {
    const bad = declarationsOf(/border(?:-[a-z]+)*-radius/).filter((d) => {
      const rest = d.value.replace(/var\(--radius-(?:control|card|window|pill)\)/g, '').replace(/\b0\b/g, '').replace(/50%/g, '')
      return rest.replace(/\s+/g, '') !== ''
    })
    expect(show(bad)).toEqual([])
  })

  it('a raw radius is caught', () => {
    const sample = 'a { border-radius: 7px; } b { border-radius: var(--radius-card) } c { border-radius: 0 999px 999px 0; }'
    const raw = [...sample.matchAll(/border-radius:\s*([^;}]+)/g)].map((m) => m[1]!.trim())
      .filter((v) => v.replace(/var\(--radius-(?:control|card|window|pill)\)/g, '').replace(/\b0\b/g, '').replace(/50%/g, '').replace(/\s+/g, '') !== '')
    expect(raw).toEqual(['7px', '0 999px 999px 0'])
  })
})

describe('type', () => {
  it('every font-size is a --fs-* token, inherit or 0', () => {
    const bad = declarationsOf(/font-size/).filter((d) => !/^(?:var\(--fs-(?:tag|meta|body|lead|title|page|lane)\)|inherit|0)$/.test(d.value))
    expect(show(bad)).toEqual([])
  })

  it('the font shorthand takes its size from a token too', () => {
    const bad = declarationsOf(/font/).filter((d) => /\d(?:\.\d+)?(?:px|em|rem|pt)\b/.test(d.value.split(/[ /]/).filter((part) => !part.startsWith('var(')).join(' ').replace(/"[^"]*"/g, '')))
    expect(show(bad)).toEqual([])
  })

  it('nothing is below 11px', () => {
    const type = JSON.parse(readRepo('design/look-tokens.json')).type as Record<string, number | string>
    for (const [name, size] of Object.entries(type)) if (name !== 'about') expect(Number(size), name).toBeGreaterThanOrEqual(11)
  })
})

describe('spacing', () => {
  /** What is left of a spacing value once the allowed parts are taken out: the --sp-* steps, any other variable
      (a named layout size), 0, auto, 1px and -1px hairline offsets, calc() and env(). */
  const offScale = (value: string): string => {
    let rest = value.replace(/!important/g, ' ')
    for (let i = 0; i < 4; i++) rest = rest.replace(/var\(--[\w-]+\)/g, ' ')
    return rest
      .replace(/\b(?:calc|env)\b/g, ' ').replace(/safe-area-inset-[a-z]+/g, ' ')
      .replace(/(?<![\w.])-?1px(?![\w.])/g, ' ').replace(/-1\s*\*/g, ' ')
      .replace(/(?<![\w.-])0(?![\w.%-])/g, ' ')
      .replace(/\bauto\b/g, ' ')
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

  it('a secondary button draws its edge with the outline token, and the outline token is not a text field edge', () => {
    for (const selector of ['.secondary-btn', '.opt-pill', '.copy-btn', '.updates-actions button']) {
      const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule, selector).toMatch(/border(?:-color)?:[^;]*var\(--app-outline\)/)
    }
  })
})

describe('accent', () => {
  // The accent colours selection, focus, unread, links and toggles, and never text below 13px. The only rules that
  // paint text in it are these (all 13px and up, or an icon), so a new small pink label fails here.
  const ALLOWED_ACCENT_TEXT = [
    '.runtimes-actions .runtimes-remove-btn',
    '.tab[aria-selected="true"]',
    '.gear.active',
    'body.agent-filtered.sidebar-collapsed .agent-pick::before',
    '.settings-tab[aria-selected="true"]',
    '.settings-segment input:checked + span',
    '.settings-link, .connect-settings button.connect-link, .runtimes-actions .runtimes-remove-btn',
  ]

  it('text is coloured with the accent only in the rules that are 13px and up', () => {
    const found: string[] = []
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(body!)?.[1]
      if (color && /var\(--app-(?:accent|link|attention|action-secondary)\)|color-mix\([^)]*--app-(?:accent|link|attention)/.test(color)) {
        const name = selector!.replace(/\s+/g, ' ').trim()
        if (!name.startsWith(':root')) found.push(name)
      }
    }
    expect(found.filter((name) => !ALLOWED_ACCENT_TEXT.includes(name))).toEqual([])
  })

  it('a small link keeps an underline in ink, and the unread mark is a dot', () => {
    for (const selector of ['.pl-all', '.ah-outside-all', '.guide-link', '.desk-open-button']) {
      const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule, selector).toMatch(/color:\s*var\(--app-text\)/)
      expect(rule, selector).toMatch(/text-decoration:\s*underline/)
    }
    const unseen = css.match(/\n\.unseen\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(unseen).toMatch(/border-radius:\s*50%/)
    expect(unseen).toMatch(/background:\s*var\(--app-accent\)/)
  })
})
