// The token check: design/look-tokens.json is the Bundle suite's look for this app, and public/style.css
// (plus the two files that cannot read it) must carry exactly those values. Change a value in one place and
// this fails until the other agrees. test/look-stray.test.ts is the other half: no colour outside the tokens.
import { describe, expect, it } from 'vitest'
import {
  DARK_SELECTOR, LIGHT_SELECTOR, declarations, lookBlocks, normalise, readLookFile, readRepo, resolveVar,
  stripComments,
} from './look-css.js'

const look = readLookFile()
const css = readRepo('public/style.css')
const blocks = lookBlocks(css)
const APPEARANCES = ['light', 'dark'] as const

const px = (value: number | string): string => (typeof value === 'number' ? `${value}px` : value)
const entries = (section: Record<string, number | string>): [string, number | string][] =>
  Object.entries(section).filter(([name]) => name !== 'about')

/** The first `--name: value;` anywhere in the stylesheet, for layout sizes that live in their own rule. */
function firstDeclaration(name: string): string | undefined {
  return stripComments(css).match(new RegExp(`(?:^|[\\s{;])--${name}:\\s*([^;]+);`))?.[1]?.trim()
}

describe('design/look-tokens.json matches public/style.css', () => {
  it('has the two appearances and the suite sections', () => {
    expect(look).toMatchObject({ appearances: ['light', 'dark'] })
    for (const section of ['tokens', 'windowColours', 'corners', 'spacing', 'type', 'motion', 'layout']) {
      expect(look, section).toHaveProperty(section)
    }
  })

  it('carries every colour role in light and dark, with this app’s own roles marked', () => {
    for (const role of ['ink', 'ink2', 'ink3', 'ground', 'surface', 'surface2', 'hairline', 'cellOutline', 'accent', 'green', 'amber', 'red', 'onPrimary']) {
      expect(look.tokens[role], role).toBeDefined()
      expect(look.tokens[role]!.appOnly, role).toBeUndefined()
    }
    for (const [name, token] of Object.entries(look.tokens)) {
      expect(token.light, `${name} light`).toBeTruthy()
      expect(token.dark, `${name} dark`).toBeTruthy()
      expect(token.vars.length, `${name} vars`).toBeGreaterThan(0)
    }
    for (const role of ['agent', 'accentSoft', 'shade', 'scrim', 'shadow', 'shadowPopover', 'shadowOverlay']) {
      expect(look.tokens[role]?.appOnly, role).toBe(true)
    }
  })

  it('pins the colour roles the suite shares to the agreed values', () => {
    expect(Object.fromEntries(['ink', 'ink2', 'ink3', 'ground', 'surface', 'surface2', 'hairline', 'cellOutline', 'onPrimary']
      .map((role) => [role, [look.tokens[role]!.light, look.tokens[role]!.dark]]))).toEqual({
      ink: ['#1B1B1B', '#F1F1F1'],
      ink2: ['#525252', '#B4B4B4'],
      ink3: ['#676767', '#989898'],
      ground: ['#EFEFEF', '#181818'],
      surface: ['#FFFFFF', '#282828'],
      surface2: ['#F6F6F6', '#202020'],
      hairline: ['#DDDDDD', '#383838'],
      cellOutline: ['#A5A5A5', '#888888'],
      onPrimary: ['#FFFFFF', '#181818'],
    })
    expect([look.tokens.accent!.light, look.tokens.accent!.dark]).toEqual(['#A63864', '#EB84BB'])
    expect([look.tokens.green!.light, look.tokens.green!.dark]).toEqual(['#2A7230', '#7BC67E'])
    expect([look.tokens.amber!.light, look.tokens.amber!.dark]).toEqual(['#8A5300', '#F0B44C'])
    expect([look.tokens.red!.light, look.tokens.red!.dark]).toEqual(['#B3261E', '#FF8A7A'])
  })

  it('has every colour variable the JSON names, with the same value in both appearances', () => {
    for (const [role, token] of Object.entries(look.tokens)) {
      for (const name of token.vars) {
        for (const appearance of APPEARANCES) {
          const declared = resolveVar(blocks, appearance, `--${name}`)
          expect(normalise(declared), `--${name} (${role}, ${appearance})`).toBe(normalise(token[appearance]))
        }
      }
    }
  })

  it('declares no colour variable the JSON does not name', () => {
    const named = new Set(Object.values(look.tokens).flatMap((token) => token.vars.map((name) => `--${name}`)))
    const declaredColours = [...Object.keys(blocks.light), ...Object.keys(blocks.dark)]
      .filter((name) => name.startsWith('--app-'))
    for (const name of new Set(declaredColours)) expect(named.has(name), `${name} is not in design/look-tokens.json`).toBe(true)
  })

  it('has the corners, spacing, type and motion tokens, and no others', () => {
    for (const [section, prefix] of [['corners', '--radius-'], ['spacing', '--sp-'], ['type', '--fs-'], ['motion', '--motion-']] as const) {
      const expected = Object.fromEntries(entries(look[section]).map(([name, value]) => [`${prefix}${name}`, px(value)]))
      const declared = Object.fromEntries(Object.entries(blocks.light).filter(([name]) => name.startsWith(prefix)))
      expect(declared, section).toEqual(expected)
    }
  })

  it('keeps the dark block to colours', () => {
    for (const name of Object.keys(blocks.dark)) {
      expect(name.startsWith('--app-'), `${name} in the dark block`).toBe(true)
    }
  })

  it('has the layout sizes', () => {
    for (const [name, value] of entries(look.layout)) {
      expect(firstDeclaration(name), `--${name}`).toBe(px(value))
    }
  })

  it('uses the steps of the scales and nothing else', () => {
    expect(entries(look.spacing).map(([, value]) => value)).toEqual([4, 8, 12, 16, 24, 32])
    expect(entries(look.type).map(([, value]) => value)).toEqual([11, 12, 13, 15, 17, 22, 28])
    expect(entries(look.corners).map(([, value]) => value)).toEqual([8, 12, 16, 999])
    expect(entries(look.motion).slice(0, 3).map(([, value]) => value)).toEqual(['120ms', '150ms', '200ms'])
  })

  it('has declarations for both appearance blocks', () => {
    expect(Object.keys(declarations(css, LIGHT_SELECTOR)).length).toBeGreaterThan(40)
    expect(Object.keys(declarations(css, DARK_SELECTOR)).length).toBeGreaterThan(10)
  })
})

describe('the window colours match the same roles', () => {
  const hex = (value: string): string => value.toLowerCase()

  it('gives Electron windows the ground colour', () => {
    const main = readRepo('electron/main.cjs')
    const block = main.match(/const THEME_BACKGROUND_COLORS = \{([^}]*)\}/)?.[1]
    expect(block, 'THEME_BACKGROUND_COLORS').toBeDefined()
    const ground = look.tokens[look.windowColours.electronBackground]!
    expect(block!.match(/light:\s*'(#[0-9a-fA-F]{6})'/)?.[1]).toBeDefined()
    expect(hex(block!.match(/light:\s*'(#[0-9a-fA-F]{6})'/)![1]!)).toBe(hex(ground.light))
    expect(hex(block!.match(/dark:\s*'(#[0-9a-fA-F]{6})'/)![1]!)).toBe(hex(ground.dark))
  })

  it('gives the offline page the same colours, light and by prefers-color-scheme dark', () => {
    const offline = readRepo('electron/remote-offline.css')
    const clean = stripComments(offline)
    const lightBody = clean.match(/:root\s*\{([^}]*)\}/)![1]!
    const darkBody = clean.match(/prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)![1]!
    const read = (body: string): Record<string, string> =>
      Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim().toLowerCase()]))
    const light = read(lightBody)
    const dark = read(darkBody)
    expect(Object.keys(light).sort()).toEqual(Object.keys(look.windowColours.offlinePage).sort())
    for (const [name, role] of Object.entries(look.windowColours.offlinePage)) {
      expect(light[name], `${name} light`).toBe(hex(look.tokens[role]!.light))
      expect(dark[name], `${name} dark`).toBe(hex(look.tokens[role]!.dark))
    }
  })
})

describe('the landing set', () => {
  it('freezes the landing set at the earlier values', () => {
    expect(look.landingPage.tokens).toEqual({
      ground: { light: '#EFEFEF', dark: '#181818' },
      surface: { light: '#FFFFFF', dark: '#282828' },
      surface2: { light: '#F6F6F6', dark: '#202020' },
      hairline: { light: '#DDDDDD', dark: '#383838' },
      cellOutline: { light: '#A5A5A5', dark: '#888888' },
      ink: { light: '#1B1B1B', dark: '#F1F1F1' },
      ink2: { light: '#525252', dark: '#B4B4B4' },
      ink3: { light: '#676767', dark: '#989898' },
      accent: { light: '#A63864', dark: '#EB84BB' },
      accentSoft: {
        light: 'color-mix(in srgb, var(--app-accent) 10%, transparent)',
        dark: 'color-mix(in srgb, var(--app-accent) 16%, transparent)',
      },
      onPrimary: { light: '#FFFFFF', dark: '#181818' },
      green: { light: '#2A7230', dark: '#7BC67E' },
      amber: { light: '#8A5300', dark: '#F0B44C' },
      shade: { light: '#000000', dark: '#000000' },
      shadow: {
        light: '0 1px 2px color-mix(in srgb, var(--app-shade) 12%, transparent)',
        dark: '0 1px 2px color-mix(in srgb, var(--app-shade) 36%, transparent)',
      },
    })
    expect(look.landingPage.corners).toEqual({ control: 8, card: 12, window: 16, pill: 999 })
    expect(look.landingPage.spacing).toEqual({ 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32 })
    expect(look.landingPage.type).toEqual({ tag: 11, meta: 12, body: 13, lead: 15, title: 17, page: 22, lane: 28 })
  })
})
