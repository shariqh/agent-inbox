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
import { lookBlocks, resolveVar } from './look-css.js'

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

// The suite palette as this app's variables carry it, in the stylesheet's own spelling.
const PALETTE = {
  light: {
    'app-bg': '#efefef', 'app-elevated': '#f6f6f6', 'app-surface': '#ffffff', 'app-soft': '#f6f6f6',
    'app-border': '#dddddd', 'app-border-strong': '#676767', 'app-outline': '#a5a5a5', 'app-code-border': '#676767',
    'app-text': '#1b1b1b', 'app-muted': '#525252', 'app-text-soft': '#676767',
    'app-accent': '#a63864', 'app-agent': '#07766a', 'app-success': '#2a7230', 'app-outcome': '#2a7230',
    'app-warning': '#8a5300', 'app-plan': '#8a5300', 'app-danger': '#b3261e', 'app-on-primary': '#ffffff',
  },
  dark: {
    'app-bg': '#181818', 'app-elevated': '#202020', 'app-surface': '#282828', 'app-soft': '#202020',
    'app-border': '#383838', 'app-border-strong': '#989898', 'app-outline': '#888888', 'app-code-border': '#989898',
    'app-text': '#f1f1f1', 'app-muted': '#b4b4b4', 'app-text-soft': '#989898',
    'app-accent': '#eb84bb', 'app-agent': '#38d6c0', 'app-success': '#7bc67e', 'app-outcome': '#7bc67e',
    'app-warning': '#f0b44c', 'app-plan': '#f0b44c', 'app-danger': '#ff8a7a', 'app-on-primary': '#181818',
  },
} as const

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
    // one accent: links, focus and "waits on you" are the accent, not a second pink
    for (const appearance of ['light', 'dark'] as const) {
      for (const name of ['app-attention', 'app-link', 'app-focus', 'app-action-secondary']) {
        expect(value(appearance, name), `${appearance} ${name}`).toBe(value(appearance, 'app-accent'))
      }
    }
  })

  it('keeps normal text at 4.5:1 and structural/interactive colors at 3:1', () => {
    const blocks = lookBlocks(css)
    for (const appearance of ['light', 'dark'] as const) {
      const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
      const grounds = ['app-bg', 'app-surface', 'app-elevated', 'app-soft'] as const
      for (const surface of grounds) {
        expect(contrast(token('app-text'), token(surface)), `${appearance} text on ${surface}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(token('app-muted'), token(surface)), `${appearance} muted on ${surface}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(token('app-text-soft'), token(surface)), `${appearance} soft text on ${surface}`).toBeGreaterThanOrEqual(4.5)
        for (const semantic of [
          'app-accent', 'app-attention', 'app-agent', 'app-plan', 'app-outcome',
          'app-success', 'app-danger', 'app-warning', 'app-link',
        ] as const) {
          expect(contrast(token(semantic), token(surface)), `${appearance} ${semantic} on ${surface}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      // a boundary that alone identifies a control keeps the 3:1 non-text floor
      expect(contrast(token('app-border-strong'), token('app-surface')), `${appearance} strong border`).toBeGreaterThanOrEqual(3)
      expect(contrast(token('app-border-strong'), token('app-bg')), `${appearance} strong border on ground`).toBeGreaterThanOrEqual(3)
      expect(contrast(token('app-code-border'), token('app-soft')), `${appearance} code control boundary`).toBeGreaterThanOrEqual(3)
      // the suite's outline is for edges the label already names (secondary buttons): MacMosh's own 2.4:1 floor
      expect(contrast(token('app-outline'), token('app-surface')), `${appearance} outline`).toBeGreaterThanOrEqual(2.4)
      // text on the primary fill, which is ink, and on the accent fill that remains for counts
      expect(contrast(token('app-on-primary'), token('app-text')), `${appearance} on-primary over ink`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(token('app-on-primary'), token('app-accent')), `${appearance} on-primary over accent`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(token('app-danger'), token('app-soft')), `${appearance} code error`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(token('app-success'), token('app-soft')), `${appearance} code success`).toBeGreaterThanOrEqual(4.5)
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
    expect(css).toMatch(/\.nrow\.selected \.nrow-title\s*\{[^}]*font-weight:\s*700/s)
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
    expect(rules).toContain('var(--app-soft)')
    expect(rules).toContain('var(--app-surface)')
    expect(rules).toContain('var(--app-text)')
    expect(rules).toContain('var(--app-success)')
    expect(rules).toContain('var(--app-code-border)')
    expect(rules).toContain('var(--app-danger)')
    expect(rules).toContain('var(--app-focus)')
    expect(rules).not.toMatch(/\b(?:Canvas|CanvasText|LinkText|seagreen|crimson)\b/)
  })
})
