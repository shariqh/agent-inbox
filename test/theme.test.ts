import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  THEME_STORAGE_KEY,
  createThemeController,
  readThemePreference,
  resolveTheme,
  saveThemePreference,
} from '../public/theme.js'
import { lookBlocks, readLookFile, resolveVar } from './look-css.js'

type Listener = (event: { matches: boolean }) => void

function media(initial = false) {
  const listeners = new Set<Listener>()
  return {
    matches: initial,
    addEventListener(_type: string, listener: Listener) { listeners.add(listener) },
    removeEventListener(_type: string, listener: Listener) { listeners.delete(listener) },
    set(matches: boolean) {
      this.matches = matches
      for (const listener of listeners) listener({ matches })
    },
  }
}

function store(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key: string) { return values.get(key) ?? null },
    setItem(key: string, value: string) { values.set(key, value) },
    value(key: string) { return values.get(key) ?? null },
  }
}

function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const channels = hex.match(/[0-9a-f]{2}/gi)?.map((part) => Number.parseInt(part, 16) / 255) ?? []
    const linear = channels.map((channel) => channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4)
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

// The palette as this app's variables carry it, in the stylesheet's own spelling. No leaving name is in it.
const PALETTE: { light: Record<string, string>; dark: Record<string, string> } = {
  light: {
    'app-bg': '#efefef', 'app-surface': '#ffffff', 'app-inset': '#f2f2f2', 'app-field': '#f6f6f6',
    'app-raise': '#ebebeb', 'app-hover': '#e6e6e6', 'app-border': '#e4e4e4', 'app-line2': '#e8e8e8',
    'app-edge': '#858585', 'app-field-edge': '#8a8a8a',
    'app-text': '#1b1b1b', 'app-muted': '#525252', 'app-text-soft': '#676767', 'app-figure-unit': '#707070',
    'app-primary': '#1b1b1b', 'app-on-primary': '#ffffff',
    'app-accent-mark': '#d0507f', 'app-accent': '#a63864', 'app-accent-soft': '#fcdfe9',
    'app-success': '#4d9351', 'app-success-soft': '#dbf3db', 'app-danger': '#a91610', 'app-on-mark': '#0c0c0d',
  },
  dark: {
    'app-bg': '#0a0a0a', 'app-surface': '#1a1a1a', 'app-inset': '#2a2a2a', 'app-field': '#0e0e0f',
    'app-raise': '#2d2d2d', 'app-hover': '#303030', 'app-border': '#2a2a2a', 'app-line2': '#383838',
    'app-edge': '#77777a', 'app-field-edge': '#666669',
    'app-text': '#f1f1f1', 'app-muted': '#b4b4b4', 'app-text-soft': '#989898', 'app-figure-unit': '#8a8a8a',
    'app-primary': '#f1f1f1', 'app-on-primary': '#181818',
    'app-accent-mark': '#eb84bb', 'app-accent': '#eb84bb', 'app-accent-soft': '#4f253c',
    'app-success': '#7bc27e', 'app-success-soft': '#1b381c', 'app-danger': '#f55f5e', 'app-on-mark': '#0c0c0d',
  },
}

// The tokens that carry a hue on purpose; every other token's literals must be neutral grey (design section 5).
const NOT_NEUTRAL: string[] = [
  'accent', 'accentMark', 'accentSoft', 'green', 'greenSoft', 'red', 'amber', 'agent',
  'slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6',
  'slot1Band', 'slot2Band', 'slot3Band', 'slot4Band', 'slot5Band', 'slot6Band',
]

describe('theme preference model', () => {
  it('defaults invalid, missing, and unreadable preferences to System', () => {
    expect(readThemePreference(store())).toBe('system')
    expect(readThemePreference(store({ [THEME_STORAGE_KEY]: 'sepia' }))).toBe('system')
    expect(readThemePreference({ getItem() { throw new Error('denied') } })).toBe('system')
  })

  it('persists only Light, Dark, or System', () => {
    const storage = store()
    expect(saveThemePreference(storage, 'dark')).toBe('dark')
    expect(storage.value(THEME_STORAGE_KEY)).toBe('dark')
    expect(saveThemePreference(storage, 'system')).toBe('system')
    expect(storage.value(THEME_STORAGE_KEY)).toBe('system')
    // @ts-expect-error deliberately exercising runtime validation
    expect(() => saveThemePreference(storage, 'sepia')).toThrow(/theme preference/i)
  })

  it('resolves System from OS appearance while explicit choices ignore it', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
  })

  it('reacts live to OS changes only while System is selected', () => {
    const storage = store({ [THEME_STORAGE_KEY]: 'system' })
    const root = { dataset: {} as Record<string, string> }
    const query = media(false)
    const changes: Array<[string, string]> = []
    const controller = createThemeController({
      storage,
      root,
      media: query,
      onChange: (preference, effective) => changes.push([preference, effective]),
    })

    expect(root.dataset).toMatchObject({ theme: 'light', themePreference: 'system' })
    query.set(true)
    expect(root.dataset.theme).toBe('dark')

    controller.setPreference('light')
    query.set(false)
    query.set(true)
    expect(root.dataset.theme).toBe('light')
    expect(changes).toEqual([
      ['system', 'light'],
      ['system', 'dark'],
      ['light', 'light'],
    ])
    controller.destroy()
  })

  it('keeps the active preference when persistence fails', () => {
    const query = media(false)
    const root = { dataset: {} as Record<string, string> }
    const controller = createThemeController({
      storage: {
        getItem: () => 'dark',
        setItem() { throw new Error('quota exceeded') },
      },
      root,
      media: query,
    })

    expect(() => controller.setPreference('light')).toThrow(/quota exceeded/)
    expect(controller.preference).toBe('dark')
    expect(root.dataset.theme).toBe('dark')
  })
})

describe('early theme bootstrap and palette', () => {
  const root = resolve(process.cwd())
  const html = readFileSync(resolve(root, 'public/index.html'), 'utf8')
  const bootstrap = readFileSync(resolve(root, 'public/theme-bootstrap.js'), 'utf8')
  const css = readFileSync(resolve(root, 'public/style.css'), 'utf8')

  it('runs the theme bootstrap before loading the stylesheet', () => {
    expect(html.indexOf('/theme-bootstrap.js')).toBeGreaterThan(0)
    expect(html.indexOf('/theme-bootstrap.js')).toBeLessThan(html.indexOf('/style.css'))
  })

  it('applies a saved Dark preference synchronously before paint', () => {
    const document = { documentElement: { dataset: {} as Record<string, string> } }
    const localStorage = { getItem: () => 'dark' }
    const window = { matchMedia: () => ({ matches: false }) }
    new Function('window', 'document', 'localStorage', bootstrap)(window, document, localStorage)
    expect(document.documentElement.dataset).toMatchObject({
      theme: 'dark',
      themePreference: 'dark',
    })
  })

  it('follows the system appearance before paint when nothing is saved', () => {
    for (const [systemDark, theme] of [[true, 'dark'], [false, 'light']] as const) {
      const document = { documentElement: { dataset: {} as Record<string, string> } }
      const localStorage = { getItem: () => null }
      const window = { matchMedia: () => ({ matches: systemDark }) }
      new Function('window', 'document', 'localStorage', bootstrap)(window, document, localStorage)
      expect(document.documentElement.dataset).toMatchObject({ theme, themePreference: 'system' })
    }
  })

  it('carries the suite palette in both appearances', () => {
    const blocks = lookBlocks(css)
    const value = (appearance: 'light' | 'dark', name: string) => resolveVar(blocks, appearance, `--${name}`)

    expect(Object.fromEntries(Object.keys(PALETTE.light).map((name) => [name, value('light', name)]))).toEqual(PALETTE.light)
    expect(Object.fromEntries(Object.keys(PALETTE.dark).map((name) => [name, value('dark', name)]))).toEqual(PALETTE.dark)
    // one accent: only "waits on you" keeps the pink; links and focus are ink
    for (const appearance of ['light', 'dark'] as const) {
      for (const name of ['app-link', 'app-focus']) {
        expect(value(appearance, name), `${appearance} ${name}`).toBe(value(appearance, 'app-text'))
      }
      expect(value(appearance, 'app-attention'), `${appearance} app-attention`).toBe(value(appearance, 'app-accent'))
    }
    expect(value('light', 'app-accent-mark'), 'light accent mark').not.toBe(value('light', 'app-accent'))
  })

  it('keeps marks at 3 to 1 on card and page, and letters at 4.5 to 1', () => {
    const blocks = lookBlocks(css)
    const slots = ['app-p1', 'app-p2', 'app-p3', 'app-p4', 'app-p5', 'app-p6', 'app-p-stone']
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const ground of ['app-surface', 'app-bg']) {
        for (const mark of ['app-success', 'app-accent-mark', ...slots]) {
          expect(contrast(token(mark), token(ground)), `${appearance} ${mark} on ${ground}`).toBeGreaterThanOrEqual(3)
        }
      }
      expect(contrast(token('app-on-mark'), token('app-accent-mark')), `${appearance} on-mark over accent mark`).toBeGreaterThanOrEqual(4.5)
      for (const slot of slots) {
        expect(contrast(token(`${slot}-letter`), token(slot)), `${appearance} ${slot}-letter on ${slot}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps the plan marks at 3 to 1 on the inset and the selected row, and Missing at 4.5', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const ground of ['app-inset', 'app-row-selected', 'app-row-hover']) {
        for (const mark of ['app-success', 'app-accent-mark', 'app-edge', 'app-danger']) {
          expect(contrast(token(mark), token(ground)), `${appearance} ${mark} on ${ground}`).toBeGreaterThanOrEqual(3)
        }
      }
      for (const ground of ['app-bg', 'app-surface', 'app-inset', 'app-row-selected']) {
        expect(contrast(token('app-danger'), token(ground)), `${appearance} Missing on ${ground}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps words at 4.5 to 1 on the soft pills, and red words on card and inset', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const [ink, ground] of [
        ['app-text', 'app-accent-soft'], ['app-text', 'app-success-soft'],
        ['app-danger', 'app-surface'], ['app-danger', 'app-inset'],
      ] as const) {
        expect(contrast(token(ink), token(ground)), `${appearance} ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps ink, ink2 and ink3 at 4.5 to 1 on every grey step', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const step of ['app-bg', 'app-surface', 'app-inset', 'app-field', 'app-raise', 'app-hover']) {
        for (const ink of ['app-text', 'app-muted', 'app-text-soft']) {
          expect(contrast(token(ink), token(step)), `${appearance} ${ink} on ${step}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      expect(contrast(token('app-figure-unit'), token('app-surface')), `${appearance} figure unit on card`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(token('app-on-primary'), token('app-primary')), `${appearance} on-primary over primary`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps the three tool steps at 3 to 1 on card and page', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const ground of ['app-surface', 'app-bg']) {
        for (const mark of ['app-tool-cc', 'app-tool-cp', 'app-tool-oc']) {
          expect(contrast(token(mark), token(ground)), `${appearance} ${mark} on ${ground}`).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it('keeps ink2 at 4.5 to 1 on the answer, step, launcher and count fills', () => {
    const blocks = lookBlocks(css)
    const fills = [
      'app-tile', 'app-tile-hover', 'app-tile-rec', 'app-tile-rec-hover',
      'app-step-answer', 'app-step-answer-hover', 'app-step-answer-rec', 'app-step-answer-rec-hover',
      'app-launcher-tile', 'app-launcher-tile-hover', 'app-launcher-row', 'app-count',
    ]
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const fill of fills) {
        expect(contrast(token('app-muted'), token(fill)), `${appearance} ink2 on ${fill}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps ink3 at 4.5 to 1 on the launcher tile in light', () => {
    const blocks = lookBlocks(css)
    const token = (name: string) => resolveVar(blocks, 'light', `--${name}`)
    expect(contrast(token('app-text-soft'), token('app-launcher-tile')), 'light ink3 on the launcher tile').toBeGreaterThanOrEqual(4.5)
  })

  it('keeps the chosen launcher tile and the recommended key cap readable', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      for (const ink of ['app-launcher-chosen-ink', 'app-launcher-chosen-sub']) {
        expect(contrast(token(ink), token('app-launcher-chosen')), `${appearance} ${ink} on the chosen tile`).toBeGreaterThanOrEqual(4.5)
      }
      // the two end stops of the recommended key cap's gradient
      const stops = token('app-key-rec').match(/#[0-9a-f]{6}\b/gi) ?? []
      expect(stops.length, `${appearance} key cap stops`).toBeGreaterThanOrEqual(2)
      for (const stop of [stops[0]!, stops[stops.length - 1]!]) {
        expect(contrast(token('app-key-rec-ink'), stop), `${appearance} key cap ink on ${stop}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps edges at 3 to 1', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      expect(contrast(token('app-edge'), token('app-surface')), `${appearance} edge on card`).toBeGreaterThanOrEqual(3)
      expect(contrast(token('app-edge'), token('app-bg')), `${appearance} edge on page`).toBeGreaterThanOrEqual(3)
      expect(contrast(token('app-field-edge'), token('app-field')), `${appearance} field edge on field`).toBeGreaterThanOrEqual(3)
    }
  })

  // Design section 9's known exceptions, decorative and not asserted here: the light chosen launcher tile
  // and row sit under 3 to 1 against the panel, and a quiet bar's band, the quiet tail's hatch and the
  // chart fills carry no text or boundary of their own.
  it('every surface, line and shadow colour is a neutral grey', () => {
    const literal = /#([0-9a-f]{6})\b|rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi
    for (const [key, token] of Object.entries(readLookFile().tokens)) {
      if (NOT_NEUTRAL.includes(key)) continue
      for (const value of [token.light, token.dark]) {
        for (const match of value.matchAll(literal)) {
          const channels = match[1]
            ? (match[1].match(/../g) ?? []).map((part) => Number.parseInt(part, 16))
            : [match[2], match[3], match[4]].map(Number)
          expect(Math.max(...channels) - Math.min(...channels), `${key}: ${match[0]}`).toBeLessThanOrEqual(3)
        }
      }
    }
  })

  it('never draws a text field or a code control with the outline token', () => {
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    for (const [, selector, body] of rules) {
      if (/var\(--app-outline\)/.test(body!)) {
        expect(selector, 'a rule that uses --app-outline').not.toMatch(/\b(?:input|textarea|select)\b|structured-code|msg-input|search-box/)
      }
    }
  })

  it('keeps important states distinguishable by more than color', () => {
    expect(css).toMatch(/\.nrow\.answered\s*\{[^}]*opacity:/s)
    // release 6: the line in front is a weight step above its neighbours, not only a lighter fill (dark has no ring)
    expect(css).toMatch(/\.queue-list \.nrow\.selected \.nrow-title, \.queue-list \.nrow\[data-open="1"\] \.nrow-title\s*\{[^}]*font-weight:\s*500/s)
    expect(css).toMatch(/button:disabled\s*\{[^}]*cursor:[^}]*opacity:/s)
    expect(css).toMatch(/tr:has\(\.blocked\) \.row-label\s*\{[^}]*font-weight:/s)
    expect(css).toMatch(/\.outcome-label\s*\{[^}]*text-transform:/s)
  })

  it('themes fenced commands only through the semantic palette', () => {
    const start = css.indexOf('.structured-code {')
    const end = css.indexOf('.card-meta', start)
    const rules = css.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    expect(rules).toContain('var(--app-inset)')
    expect(rules).not.toContain('var(--app-soft)')
    expect(rules).toContain('var(--app-surface)')
    expect(rules).toContain('var(--app-text)')
    expect(rules).toContain('var(--app-quiet-hover)')
    expect(rules).not.toContain('var(--app-code-border)')
    expect(rules).toContain('var(--app-danger)')
    expect(rules).toContain('var(--app-focus)')
    expect(rules).not.toMatch(/\b(?:Canvas|CanvasText|LinkText|seagreen|crimson)\b/)
  })
})
